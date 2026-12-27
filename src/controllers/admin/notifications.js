import { escapeHtml as esc } from '../../render/markdown.js';
import { adminLayout } from './layout.js';
import { MSG, flashNotice, html, redirect, onOffSelect } from './shared.js';
import {
  NOTIFY_EVENTS,
  NOTIFY_CHANNEL_LIMIT,
  loadNotificationConfig,
  saveNotificationConfig,
  validateNotificationUrl,
  buildNotificationMessage,
  sendToChannel,
  randomId,
} from '../../notifications.js';

function maskCredential(value) {
  return value ? '已保存，留空表示不修改' : '请填写';
}

function channelSummary(channel) {
  if (channel.type === 'bark') {
    return channel.server ? `${channel.server.replace(/^https?:\/\//, '')} · Device Key 已保存` : 'Bark 官方服务 · Device Key 已保存';
  }
  try {
    const u = new URL(channel.url);
    return `${u.host}${u.pathname === '/' ? '' : u.pathname}`;
  } catch {
    return channel.url || '未配置 Webhook 地址';
  }
}

function channelForm(channel, { isNew = false } = {}) {
  const type = channel.type === 'bark' ? 'bark' : 'webhook';
  const barkFields = `<div class="notify-fields notify-fields--two" data-fields="bark"${type === 'bark' ? '' : ' hidden'}>
      <div class="item">
        <label>Bark 服务地址（可选）</label>
        <input type="url" name="server" value="${esc(channel.server || '')}" placeholder="https://api.day.app">
        <p class="hint">使用官方服务可留空；自建 Bark 服务填写根地址。</p>
      </div>
      <div class="item">
        <label>Device Key${isNew ? '' : '（留空不修改）'}</label>
        <input type="password" name="deviceKey" autocomplete="new-password" placeholder="${isNew ? 'Bark App 中的设备 Key' : maskCredential(channel.deviceKey)}">
        <p class="hint">保存后可直接点击“${isNew ? '添加并测试' : '保存并测试'}”验证推送。</p>
      </div>
    </div>`;
  const webhookFields = `<div class="notify-fields notify-fields--two" data-fields="webhook"${type === 'webhook' ? '' : ' hidden'}>
      <div class="item notify-field--wide">
        <label>Webhook URL</label>
        <input type="url" name="url" value="${esc(channel.url || '')}" placeholder="https://example.com/hook">
        <p class="hint">将以 JSON POST 发送，并在配置签名密钥时附带 HMAC 签名。</p>
      </div>
      <div class="item notify-field--wide">
        <label>签名密钥（可选，${isNew ? '可选' : '留空不修改'}）</label>
        <input type="password" name="secret" autocomplete="new-password" placeholder="${isNew ? '用于 X-Ddblog-Signature' : maskCredential(channel.secret)}">
      </div>
    </div>`;

  const typeSelect = isNew
    ? `<div class="item">
        <label>渠道类型</label>
        <select name="type" data-notify-type-select>
          <option value="webhook"${type === 'webhook' ? ' selected' : ''}>通用 Webhook</option>
          <option value="bark"${type === 'bark' ? ' selected' : ''}>Bark</option>
        </select>
      </div>`
    : `<input type="hidden" name="type" value="${esc(type)}">`;

  const submitLabel = isNew ? '添加渠道' : '保存修改';
  const testLabel = isNew ? '添加并测试' : '保存并测试';

  return `<form method="post" action="/admin/notifications" class="notify-channel-form">
    <input type="hidden" name="op" value="${isNew ? 'channel-save' : 'channel-update'}">
    ${isNew ? '' : `<input type="hidden" name="id" value="${esc(channel.id)}">`}
    <div class="notify-form-grid">
      <div class="item">
        <label>渠道名称</label>
        <input type="text" name="name" maxlength="40" value="${esc(channel.name || '')}" placeholder="例如：我的 Bark">
      </div>
      ${typeSelect}
      <div class="item notify-enabled">
        <label>启用渠道</label>
        ${onOffSelect('enabled', channel.enabled === false ? 'off' : 'on', '启用渠道')}
      </div>
    </div>
    ${webhookFields}
    ${barkFields}
    <div class="form-actions form-actions--start notify-form-actions">
      <button class="btn primary" type="submit" name="intent" value="save">${submitLabel}</button>
      <button class="btn" type="submit" name="intent" value="save-test">${testLabel}</button>
    </div>
  </form>`;
}

export async function notificationsPage(ctx) {
  const config = await loadNotificationConfig(ctx.db);

  const eventRows = NOTIFY_EVENTS.map((event) => `<div class="notify-event">
    <div class="notify-event__text">
      <strong>${esc(event.label)}</strong>
      <span>${esc(event.description)}</span>
    </div>
    ${onOffSelect(`event_${event.key}`, config.events[event.key] ? 'on' : 'off', event.label)}
  </div>`).join('');

  const channels = config.channels.map((channel) => {
    const typeLabel = channel.type === 'bark' ? 'Bark' : 'Webhook';
    return `<article class="card notify-channel${channel.enabled === false ? ' is-off' : ''}">
      <div class="notify-channel__head">
        <div class="notify-channel__title-wrap">
          <h2 class="card__title">${esc(channel.name)}</h2>
          <div class="notify-channel__meta">
            <span class="notify-type-tag">${esc(typeLabel)}</span>
            <span>${esc(channelSummary(channel))}</span>
          </div>
        </div>
        <span class="badge ${channel.enabled === false ? 'yellow' : 'green'}">${channel.enabled === false ? '已停用' : '启用中'}</span>
      </div>
      <details class="notify-edit">
        <summary>编辑配置</summary>
        ${channelForm(channel)}
      </details>
      <div class="notify-channel__ops">
        <form method="post" action="/admin/notifications">
          <input type="hidden" name="op" value="test">
          <input type="hidden" name="id" value="${esc(channel.id)}">
          <button class="btn sm" type="submit">发送测试</button>
        </form>
        <form method="post" action="/admin/notifications" data-confirm="确定删除这个通知渠道？">
          <input type="hidden" name="op" value="channel-delete">
          <input type="hidden" name="id" value="${esc(channel.id)}">
          <button class="btn sm danger" type="submit">删除</button>
        </form>
      </div>
    </article>`;
  }).join('');

  const canAdd = config.channels.length < NOTIFY_CHANNEL_LIMIT;
  const addPanel = canAdd
    ? `<section class="card notify-add">
        <h2 class="card__title">添加渠道</h2>
        ${channelForm({ type: 'webhook', enabled: true }, { isNew: true })}
      </section>`
    : `<p class="hint">最多配置 ${NOTIFY_CHANNEL_LIMIT} 个渠道。</p>`;

  const body = `${MSG(ctx)}${flashNotice(ctx)}
  <h1>消息通知</h1>

  <section class="card notify-overview">
    <form method="post" action="/admin/notifications">
      <input type="hidden" name="op" value="settings-save">
      <div class="notify-overview__head">
        <div>
          <h2 class="card__title">启用消息通知</h2>
          <p class="card__intro">关闭总开关后，所有事件都不会外发；开启后仅发送下方勾选的事件。</p>
        </div>
        ${onOffSelect('enabled', config.enabled ? 'on' : 'off', '启用消息通知')}
      </div>
      <div class="notify-events">${eventRows}</div>
      <div class="form-actions form-actions--start">
        <button class="btn primary" type="submit">保存事件设置</button>
      </div>
    </form>
  </section>

  <div class="notify-section-head">
    <h2>通知渠道</h2>
    <span class="hint">${config.channels.length} / ${NOTIFY_CHANNEL_LIMIT}</span>
  </div>
  <div class="notify-channel-grid">${channels}</div>
  ${addPanel}

  <section class="card notify-help">
    <h2 class="card__title">发送说明</h2>
    <ul>
      <li>通知在评论入库、登录保护或内容状态变更后异步发送，渠道超时或失败不会阻断后台操作。</li>
      <li>Webhook 请求包含 <code>X-Ddblog-Event</code>、<code>X-Ddblog-Timestamp</code> 和可选的 <code>X-Ddblog-Signature</code>。</li>
      <li>默认不发送密码、Cookie、访问令牌、评论者邮箱等敏感字段；登录来源仅保留短哈希。</li>
      <li>普通编辑保存不会通知，只有发布、下架、删除等状态变化会进入事件规则。</li>
    </ul>
  </section>

  <script>
  (function(){
    function sync(select){
      var form=select.closest('form');
      if(!form) return;
      var type=select.value==='bark'?'bark':'webhook';
      var boxes=form.querySelectorAll('[data-fields]');
      for(var i=0;i<boxes.length;i++){
        boxes[i].hidden=boxes[i].getAttribute('data-fields')!==type;
      }
    }
    document.addEventListener('change',function(event){
      if(event.target && event.target.matches && event.target.matches('[data-notify-type-select]')){
        sync(event.target);
      }
    });
    document.querySelectorAll('[data-notify-type-select]').forEach(sync);
  })();
  </script>`;

  return html(adminLayout(ctx, { title: '消息通知', active: 'notifications', body }));
}

function checked(form, name) {
  return form.getAll(name).pop() === 'on';
}

async function saveEventSettings(ctx, form) {
  const config = await loadNotificationConfig(ctx.db);
  const events = {};
  for (const event of NOTIFY_EVENTS) {
    events[event.key] = checked(form, `event_${event.key}`);
  }
  await saveNotificationConfig(ctx.db, {
    ...config,
    enabled: checked(form, 'enabled'),
    events,
  });
  return redirect(ctx.url, '/admin/notifications', { msg: 'saved' });
}

function readChannelInput(form, existing = null, env = {}) {
  const type = existing?.type === 'bark' || form.get('type') === 'bark' ? 'bark' : 'webhook';
  const name = String(form.get('name') || '').trim().slice(0, 40) || (type === 'bark' ? 'Bark' : 'Webhook');
  const enabled = checked(form, 'enabled');

  if (type === 'bark') {
    const server = String(form.get('server') || '').trim().replace(/\/+$/, '');
    if (server) validateNotificationUrl(server, 'Bark 服务地址', env);
    const inputKey = String(form.get('deviceKey') || '').trim();
    const deviceKey = inputKey || existing?.deviceKey || '';
    if (!deviceKey) throw new Error('请填写 Bark Device Key');
    return {
      ...(existing || {}),
      type,
      name,
      enabled,
      server,
      deviceKey,
    };
  }

  const url = String(form.get('url') || existing?.url || '').trim();
  if (!url) throw new Error('请填写 Webhook URL');
  validateNotificationUrl(url, 'Webhook URL', env);
  const inputSecret = String(form.get('secret') || '');
  const secret = inputSecret || existing?.secret || '';
  return {
    ...(existing || {}),
    type,
    name,
    enabled,
    url,
    secret,
  };
}

async function saveChannel(ctx, form, { isNew }) {
  const config = await loadNotificationConfig(ctx.db);
  if (isNew && config.channels.length >= NOTIFY_CHANNEL_LIMIT) {
    throw new Error('通知渠道数量已达上限');
  }

  const id = String(form.get('id') || '').trim();
  const index = id ? config.channels.findIndex((channel) => channel.id === id) : -1;
  const existing = index >= 0 ? config.channels[index] : null;
  if (id && !existing) throw new Error('渠道不存在或已被删除');

  const channel = {
    ...readChannelInput(form, existing, ctx.env),
    id: existing?.id || `notify_${randomId()}`,
    createdAt: existing?.createdAt || Math.floor(Date.now() / 1000),
  };

  if (index >= 0) config.channels[index] = channel;
  else config.channels.push(channel);
  await saveNotificationConfig(ctx.db, config);
  return channel;
}

async function deleteChannel(ctx, form) {
  const id = String(form.get('id') || '');
  const config = await loadNotificationConfig(ctx.db);
  config.channels = config.channels.filter((channel) => channel.id !== id);
  await saveNotificationConfig(ctx.db, config);
  return redirect(ctx.url, '/admin/notifications', { msg: 'ok' });
}

async function sendChannelTest(ctx, channel) {
  const message = buildNotificationMessage('test', {}, {
    siteName: ctx.options?.title,
    siteUrl: ctx.siteUrl,
  });
  const result = await sendToChannel(channel, 'test', message, {
    env: ctx.env,
    timeoutMs: 5000,
  });
  if (!result.ok) {
    return redirect(ctx.url, '/admin/notifications', {
      err: `渠道已保存，但测试发送失败：${result.error || '未知错误'}`.slice(0, 160),
    });
  }
  return redirect(ctx.url, '/admin/notifications', { ok: `测试消息已发送至「${channel.name}」` });
}

async function testChannel(ctx, form) {
  const id = String(form.get('id') || '');
  const config = await loadNotificationConfig(ctx.db);
  const channel = config.channels.find((item) => item.id === id);
  if (!channel) throw new Error('渠道不存在或已被删除');
  return sendChannelTest(ctx, channel);
}

export async function notificationAction(ctx) {
  const form = await ctx.request.formData();
  const op = String(form.get('op') || '');
  try {
    if (op === 'settings-save') return await saveEventSettings(ctx, form);
    if (op === 'channel-save' || op === 'channel-update') {
      const isNew = op === 'channel-save';
      const channel = await saveChannel(ctx, form, { isNew });
      if (form.get('intent') === 'save-test') return await sendChannelTest(ctx, channel);
      return redirect(ctx.url, '/admin/notifications', { msg: 'saved' });
    }
    if (op === 'channel-delete') return await deleteChannel(ctx, form);
    if (op === 'test') return await testChannel(ctx, form);
    return redirect(ctx.url, '/admin/notifications');
  } catch (error) {
    return redirect(ctx.url, '/admin/notifications', {
      err: String(error?.message || '保存失败').slice(0, 160),
    });
  }
}
