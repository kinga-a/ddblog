import { escapeHtml as esc } from '../../render/markdown.js';
import { adminLayout } from './layout.js';
import { MSG, flashNotice, html, redirect, onOffSelect } from './shared.js';
import {
  NOTIFY_EVENTS,
  NOTIFY_GROUPS,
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
  const barkFields = `<div class="notify-fields" data-fields="bark"${type === 'bark' ? '' : ' hidden'}>
      <div class="item">
        <label>Bark 服务地址（可选）</label>
        <input type="url" name="server" value="${esc(channel.server || '')}" placeholder="https://api.day.app">
        <p class="hint">使用官方服务可留空；自建 Bark 服务填写根地址。</p>
      </div>
      <div class="item">
        <label>Device Key${isNew ? '' : '（留空不修改）'}</label>
        <input type="password" name="deviceKey" autocomplete="new-password" placeholder="${isNew ? 'Bark App 中的设备 Key' : maskCredential(channel.deviceKey)}">
        <p class="hint">先发送测试消息，验证通过后才会保存${isNew ? '新渠道' : '本次修改'}。</p>
      </div>
    </div>`;
  const webhookFields = `<div class="notify-fields notify-fields--webhook" data-fields="webhook"${type === 'webhook' ? '' : ' hidden'}>
      <div class="item">
        <label>Webhook URL</label>
        <input type="url" name="url" value="${esc(channel.url || '')}" placeholder="https://example.com/hook">
        <p class="hint">JSON POST，配置密钥时附带 HMAC 签名。</p>
      </div>
      <div class="item">
        <label>签名密钥（可选${isNew ? '' : '，留空不修改'}）</label>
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

  return `<form method="post" action="/admin/notifications" class="notify-channel-form" data-notify-channel-form>
    <input type="hidden" name="op" value="${isNew ? 'channel-save' : 'channel-update'}">
    ${isNew ? '<input type="hidden" name="enabled" value="on">' : `<input type="hidden" name="id" value="${esc(channel.id)}">`}
    <div class="notify-form-grid${isNew ? '' : ' notify-form-grid--single'}">
      <div class="item">
        <label>渠道名称</label>
        <input type="text" name="name" maxlength="40" value="${esc(channel.name || '')}" placeholder="例如：我的 Bark">
      </div>
      ${typeSelect}
    </div>
    ${webhookFields}
    ${barkFields}
    <div class="notify-form-footer">
      <div class="notify-form-actions">
        <button class="btn notify-modal-cancel" type="button" data-notify-close>取消</button>
        <button class="btn primary" type="submit" name="intent" value="test-save">${submitLabel}</button>
      </div>
      <p class="hint notify-form-note">点击后先发送测试消息，验证通过才会${isNew ? '创建渠道' : '保存修改'}。</p>
    </div>
  </form>`;
}

function channelDialog(channel, { isNew = false, error = '' } = {}) {
  const type = channel.type === 'bark' ? 'bark' : 'webhook';
  const typeLabel = type === 'bark' ? 'Bark' : 'Webhook';
  const dialogId = isNew ? 'new' : channel.id;
  const title = isNew ? '添加通知渠道' : `编辑${typeLabel}渠道`;
  const description = isNew
    ? '新渠道默认启用；测试通过后保存，之后可在渠道卡片上随时停用。'
    : '修改密钥时留空表示保留原密钥。';
  const errorHtml = error
    ? `<div class="notify-dialog-error" role="alert">
        <i class="fa fa-exclamation-circle" aria-hidden="true"></i>
        <span>${esc(error)}</span>
      </div>`
    : '';

  return `<dialog class="notify-modal" data-notify-dialog="${esc(dialogId)}" aria-labelledby="notify-dialog-title-${esc(dialogId)}">
    <div class="notify-modal__panel">
      <div class="notify-modal__grip" aria-hidden="true"></div>
      <div class="notify-modal__head">
        <div>
          <h2 class="card__title" id="notify-dialog-title-${esc(dialogId)}">${title}</h2>
          <p class="hint">${description}</p>
        </div>
        <button class="notify-modal__close" type="button" data-notify-close aria-label="关闭窗口">
          <i class="fa fa-times" aria-hidden="true"></i>
        </button>
      </div>
      ${errorHtml}
      ${channelForm(channel, { isNew })}
    </div>
  </dialog>`;
}

export async function notificationsPage(ctx) {
  const config = await loadNotificationConfig(ctx.db);
  const queryParams = ctx.url?.searchParams;
  const dialogError = queryParams?.get('err') || '';
  const reopenAdd = queryParams?.get('add') === '1';
  const editDialogId = queryParams?.get('edit') || '';

  const renderEvent = (event) => `<div class="notify-event">
    <div class="notify-event__text">
      <strong>${esc(event.label)}</strong>
      <span>${esc(event.description)}</span>
    </div>
    ${onOffSelect(`event_${event.key}`, config.events[event.key] ? 'on' : 'off', event.label)}
  </div>`;
  const groupsHtml = NOTIFY_GROUPS.map((group) => {
    const rows = NOTIFY_EVENTS.filter((event) => event.group === group.key).map(renderEvent).join('');
    if (!rows) return '';
    return `<div class="notify-events-group">
      <h3 class="notify-events-group__title"><i class="fa ${group.icon}" aria-hidden="true"></i> ${esc(group.label)}</h3>
      <div class="notify-events">${rows}</div>
    </div>`;
  }).join('');

  const channels = config.channels.map((channel) => {
    const isBark = channel.type === 'bark';
    const typeLabel = isBark ? 'Bark' : 'Webhook';
    const enabled = channel.enabled !== false;
    const icon = isBark ? 'fa-mobile' : 'fa-globe';
    return `<article class="card notify-channel${enabled ? '' : ' is-off'}">
      <div class="notify-channel__head">
        <div class="notify-channel__identity">
          <span class="notify-channel__icon notify-channel__icon--${isBark ? 'bark' : 'webhook'}">
            <i class="fa ${icon}" aria-hidden="true"></i>
          </span>
          <div class="notify-channel__title-wrap">
            <h2 class="card__title">${esc(channel.name)}</h2>
            <div class="notify-channel__meta">
              <span class="notify-type-tag">${esc(typeLabel)}</span>
              <span>${esc(channelSummary(channel))}</span>
            </div>
          </div>
        </div>
        <form method="post" action="/admin/notifications" class="notify-switch" data-notify-switch-form>
          <input type="hidden" name="op" value="channel-toggle">
          <input type="hidden" name="id" value="${esc(channel.id)}">
          <span class="notify-switch__state">${enabled ? '启用中' : '已停用'}</span>
          <label class="switch" title="${enabled ? '点击停用' : '点击启用'}">
            <input type="checkbox" name="enabled" value="on" data-notify-toggle${enabled ? ' checked' : ''} aria-label="${enabled ? '停用渠道' : '启用渠道'}">
            <span class="switch__ui"></span>
          </label>
        </form>
      </div>
      <div class="notify-channel__footer">
        <div class="notify-channel__ops">
          <form method="post" action="/admin/notifications">
            <input type="hidden" name="op" value="test">
            <input type="hidden" name="id" value="${esc(channel.id)}">
            <button class="btn sm" type="submit"><i class="fa fa-paper-plane-o" aria-hidden="true"></i>发送测试</button>
          </form>
          <button class="btn sm" type="button" data-notify-open="${esc(channel.id)}">
            <i class="fa fa-pencil" aria-hidden="true"></i>
            编辑配置
          </button>
        </div>
        <form method="post" action="/admin/notifications" data-confirm="确定删除这个通知渠道？">
          <input type="hidden" name="op" value="channel-delete">
          <input type="hidden" name="id" value="${esc(channel.id)}">
          <button class="btn sm danger-ghost" type="submit">删除</button>
        </form>
      </div>
    </article>
    ${channelDialog(channel, { error: editDialogId === channel.id ? dialogError : '' })}`;
  }).join('');

  const canAdd = config.channels.length < NOTIFY_CHANNEL_LIMIT;
  const addButton = canAdd
    ? `<button class="btn primary notify-add-button" type="button" data-notify-open="new">
        <i class="fa fa-plus" aria-hidden="true"></i>
        添加渠道
      </button>`
    : `<span class="notify-limit-hint">最多 ${NOTIFY_CHANNEL_LIMIT} 个</span>`;
  const addError = reopenAdd && canAdd ? dialogError : '';
  const editErrorChannel = editDialogId
    ? config.channels.find((channel) => channel.id === editDialogId)
    : null;
  const editError = editErrorChannel ? dialogError : '';
  const addDialog = canAdd
    ? channelDialog({ type: 'webhook', enabled: true }, { isNew: true, error: addError })
    : '';
  const hasDialogError = Boolean(addError || editError);
  const pageNotice = hasDialogError ? MSG(ctx) : `${MSG(ctx)}${flashNotice(ctx)}`;

  const body = `${pageNotice}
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
      ${groupsHtml}
      <div class="form-actions">
        <button class="btn primary" type="submit">保存事件设置</button>
      </div>
    </form>
  </section>

  <div class="notify-section-head">
    <div>
      <h2>通知渠道</h2>
      <p class="hint">测试消息、启停和渠道配置都在这里管理。</p>
    </div>
    <div class="notify-section-actions">
      <span class="notify-count">${config.channels.length} / ${NOTIFY_CHANNEL_LIMIT}</span>
      ${addButton}
    </div>
  </div>
  ${config.channels.length ? `<div class="notify-channel-grid">${channels}</div>` : `<div class="notify-empty">还没有通知渠道，点击右上角「添加渠道」配置 Webhook 或 Bark。</div>`}
  ${addDialog}

  <section class="card notify-help">
    <h2 class="card__title">发送说明</h2>
    <ul>
      <li>通知在评论入库、登录、安全设置变更、内容状态变更或备份执行后异步发送，渠道超时或失败不会阻断后台操作。</li>
      <li>应急密码重置、备份恢复默认开启（低频高敏感）；新评论/留言、评论异常拦截、登录成功、WebDAV 配置变更默认关闭，按需开启——其中评论异常与登录成功可能较频繁。</li>
      <li>备份通知只在实际执行备份时发送：周期判断跳过（skipped）不发通知，自动备份失败会按退避策略重试。</li>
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
    function closeDialog(dialog){
      if(dialog && dialog.open) dialog.close();
    }
    function openDialog(id){
      var dialog=document.querySelector('[data-notify-dialog="'+CSS.escape(id)+'"]');
      if(dialog && !dialog.open && typeof dialog.showModal==='function') dialog.showModal();
    }

    document.addEventListener('change',function(event){
      var target=event.target;
      if(!target || !target.matches) return;
      if(target.matches('[data-notify-type-select]')){
        sync(target);
        return;
      }
      if(target.matches('[data-notify-toggle]')){
        var form=target.closest('[data-notify-switch-form]');
        if(form) {
          if(form.requestSubmit) form.requestSubmit();
          else form.submit();
        }
      }
    });

    document.addEventListener('click',function(event){
      var target=event.target;
      if(!target || !target.closest) return;
      var opener=target.closest('[data-notify-open]');
      if(opener){
        openDialog(opener.getAttribute('data-notify-open'));
        return;
      }
      var closer=target.closest('[data-notify-close]');
      if(closer){
        closeDialog(closer.closest('dialog'));
        return;
      }
      var dialog=target.closest('dialog[data-notify-dialog]');
      if(dialog && event.target===dialog) closeDialog(dialog);
    });

    document.querySelectorAll('[data-notify-type-select]').forEach(sync);

    var params=new URLSearchParams(window.location.search);
    if(params.get('add')==='1') openDialog('new');
    var editId=params.get('edit');
    if(editId) openDialog(editId);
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
  // 新增渠道默认启用；编辑弹窗不展示启停开关，未提交该字段时保留卡片开关状态。
  const enabled = existing ? existing.enabled !== false : true;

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

async function prepareChannel(ctx, form, { isNew }) {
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

  return { config, index, existing, channel };
}

async function commitChannel(db, prepared) {
  const { config, index, channel } = prepared;
  if (index >= 0) config.channels[index] = channel;
  else config.channels.push(channel);
  await saveNotificationConfig(db, config);
  return channel;
}

async function saveChannel(ctx, form, { isNew }) {
  const prepared = await prepareChannel(ctx, form, { isNew });
  return commitChannel(ctx.db, prepared);
}

async function toggleChannel(ctx, form) {
  const id = String(form.get('id') || '');
  const enabled = checked(form, 'enabled');
  const config = await loadNotificationConfig(ctx.db);
  const channel = config.channels.find((item) => item.id === id);
  if (!channel) throw new Error('渠道不存在或已被删除');
  channel.enabled = enabled;
  await saveNotificationConfig(ctx.db, config);
  return redirect(ctx.url, '/admin/notifications', {
    ok: `「${channel.name}」已${enabled ? '启用' : '停用'}`,
  });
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
  return sendToChannel(channel, 'test', message, {
    env: ctx.env,
    timeoutMs: 5000,
  });
}

function testResultRedirect(ctx, channel, result, { persisted = true, editId = '', reopenAdd = false } = {}) {
  if (!result.ok) {
    const prefix = persisted ? '渠道已保存，但测试发送失败：' : '测试未通过，渠道尚未保存：';
    const query = { err: `${prefix}${result.error || '未知错误'}`.slice(0, 160) };
    if (editId) query.edit = editId;
    if (reopenAdd) query.add = '1';
    return redirect(ctx.url, '/admin/notifications', query);
  }
  return redirect(ctx.url, '/admin/notifications', { ok: `测试消息已发送至「${channel.name}」` });
}

async function testChannel(ctx, form) {
  const id = String(form.get('id') || '');
  const config = await loadNotificationConfig(ctx.db);
  const channel = config.channels.find((item) => item.id === id);
  if (!channel) throw new Error('渠道不存在或已被删除');
  const result = await sendChannelTest(ctx, channel);
  return testResultRedirect(ctx, channel, result, { persisted: true });
}

export async function notificationAction(ctx) {
  const form = await ctx.request.formData();
  const op = String(form.get('op') || '');
  try {
    if (op === 'settings-save') return await saveEventSettings(ctx, form);
    if (op === 'channel-save' || op === 'channel-update') {
      const isNew = op === 'channel-save';
      const intent = String(form.get('intent') || 'save');
      const prepared = await prepareChannel(ctx, form, { isNew });

      if (intent === 'test-save' || intent === 'save-test') {
        const result = await sendChannelTest(ctx, prepared.channel);
        if (!result.ok) {
          return testResultRedirect(ctx, prepared.channel, result, {
            persisted: false,
            editId: isNew ? '' : prepared.channel.id,
            reopenAdd: isNew,
          });
        }
        const channel = await commitChannel(ctx.db, prepared);
        return redirect(ctx.url, '/admin/notifications', {
          ok: `测试通过，「${channel.name}」已${isNew ? '添加' : '保存'}`,
        });
      }

      const channel = await commitChannel(ctx.db, prepared);
      return redirect(ctx.url, '/admin/notifications', { msg: 'saved' });
    }
    if (op === 'channel-toggle') return await toggleChannel(ctx, form);
    if (op === 'channel-delete') return await deleteChannel(ctx, form);
    if (op === 'test') return await testChannel(ctx, form);
    return redirect(ctx.url, '/admin/notifications');
  } catch (error) {
    const query = { err: String(error?.message || '保存失败').slice(0, 160) };
    if (op === 'channel-save') {
      query.add = '1';
    }
    if (op === 'channel-update') {
      const editId = String(form.get('id') || '').trim();
      if (editId) query.edit = editId;
    }
    return redirect(ctx.url, '/admin/notifications', query);
  }
}
