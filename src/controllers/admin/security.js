import { CONFIG } from '../../config.js';
import { listSecurityEvents, clearSecurityEvents, readSecurityConfig, resolveClientIp } from '../../security.js';
import { escapeHtml as esc } from '../../render/markdown.js';
import { adminLayout } from './layout.js';
import { json, redirect, flashNotice, html, onOffSelect, MSG } from './shared.js';
import { generateTotpSecret, verifyTotp, verifyTotpCounter, otpauthUri, totpQrSvg } from '../../auth/totp.js';
import {
  mcpClientExample,
  loadMcpServers,
  saveMcpServers,
  mcpTokenFields,
  sha256Hex,
  MCP_PERMISSION_GROUPS,
  MCP_READ_TOOL_NAMES,
  getMcpPermissions,
} from '../../mcp.js';

export async function securityPage(ctx) {
  const { db, user, url } = ctx;
  const step = url.searchParams.get('step');
  const events = await listSecurityEvents(db);
  const secConfig = readSecurityConfig(ctx.env);

  let totpSection;
  if (user.totpEnabled) {
    totpSection = `<div class="msg ok">两步验证已开启</div>
    <form method="post" action="/admin/security">
      <input type="hidden" name="op" value="disable">
      <div class="item"><label>输入当前动态码以关闭两步验证</label><input type="text" name="totp" pattern="\\d{6}" required autocomplete="one-time-code"></div>
      <div class="form-actions">
        <button class="btn danger" type="submit">关闭两步验证</button>
      </div>
    </form>`;
  } else if (step === 'bind') {
    // 生成新密钥并展示二维码
    const secret = generateTotpSecret();
    await db.setOption(`totpPending:${user.uid}`, secret);
    const uri = otpauthUri(secret, user.mail || user.name, ctx.options.title || '5iblog');
    const qr = totpQrSvg(uri);
    totpSection = `<h2 class="card__title">第一步：扫描二维码</h2>
    <div class="qr-box">${qr.replace('<svg', '<svg width="200" height="200"')}</div>
    <p class="hint qr-hint">使用 Google Authenticator / Microsoft Authenticator / 微信小程序「腾讯身份验证器」等扫描</p>
    <p class="hint qr-hint">无法扫码？手动输入密钥：<code class="qr-secret">${secret}</code></p>
    <h2 class="card__title qr-title">第二步：输入动态码确认绑定</h2>
    <form method="post" action="/admin/security">
      <input type="hidden" name="op" value="enable">
      <div class="item"><label>6 位动态码</label><input type="text" name="totp" pattern="\\d{6}" required autofocus autocomplete="one-time-code"></div>
      <div class="form-actions">
        <button class="btn primary" type="submit">确认开启</button>
      </div>
    </form>`;
  } else {
    totpSection = `<p class="card__intro">
      开启后，登录时除密码外还需输入动态验证码（TOTP，RFC 6238），<br>即使密码泄露也无法登录后台。</p>
    <div class="form-actions form-actions--start">
      <a class="btn primary" href="/admin/security?step=bind">开启两步验证</a>
    </div>`;
  }

  const mcpServers = await loadMcpServers(db);
  const mcpEndpoint = `${url.protocol}//${url.host}`;
  const mcpEnabledCount = mcpServers.filter((server) => server.enabled !== false).length;

  // 一次性新令牌展示：新增/重新生成时明文只暂存 KV（10 分钟、读后即删），
  // 重定向 URL 只带随机 id——令牌不进地址栏，也不再明文存库。
  let revealBanner = '';
  const revealId = url.searchParams.get('reveal');
  if (revealId) {
    const stash = await db.kv.getJSON(`mcpreveal:${revealId}`);
    await db.kv.delete(`mcpreveal:${revealId}`);
    if (stash && stash.exp > Date.now() && stash.token) {
      revealBanner = `<div class="msg ok">新令牌（只显示这一次，请立即复制保存）：<code data-token="${esc(stash.token)}">${esc(stash.token)}</code> <button type="button" class="btn sm" data-copy="${esc(stash.token)}">复制</button></div>`;
    }
  }

  /** 令牌掩码：前 8 位 + 圆点 + 后 4 位 */
  const maskToken = (token) => {
    if (!token) return '未设置令牌';
    if (token.length <= 16) return token.slice(0, 6) + '••••••••';
    return `${token.slice(0, 8)}${'•'.repeat(12)}${token.slice(-4)}`;
  };

  const permissionSummary = (server) => {
    const permissions = getMcpPermissions(server);
    if (permissions.includes('*')) return '全部权限';
    if (!permissions.length) return '无工具权限';
    const readOnly = permissions.every((name) => MCP_READ_TOOL_NAMES.includes(name));
    return `${readOnly ? '只读权限' : '自定义权限'} · ${permissions.length} 项`;
  };

  const permissionFields = (server) => {
    const permissions = getMcpPermissions(server);
    const all = permissions.includes('*');
    const selected = new Set(all ? MCP_PERMISSION_GROUPS.flatMap((group) => group.tools.map((tool) => tool.name)) : permissions);
    const selectedCount = all ? selected.size : permissions.length;
    const accessText = { read: '读', write: '写', danger: '危险' };

    return `<div class="mcp-perms" data-mcp-perms>
      <input type="hidden" name="perms_present" value="1">
      <div class="mcp-perms__modes" role="radiogroup" aria-label="权限模式">
        <label class="mcp-perm-mode">
          <input type="radio" name="perm_mode" value="all"${all ? ' checked' : ''}>
          <span><strong>全部权限</strong><small>可调用所有 MCP 工具，包含后续新增工具</small></span>
        </label>
        <label class="mcp-perm-mode">
          <input type="radio" name="perm_mode" value="custom"${all ? '' : ' checked'}>
          <span><strong>自定义权限</strong><small>按模块和单个工具授权，未勾选的工具不会暴露给客户端</small></span>
        </label>
      </div>
      <fieldset class="mcp-perms__panel" data-mcp-perm-panel${all ? ' disabled' : ''}>
        <div class="mcp-perms__toolbar">
          <span class="mcp-perms__count" data-mcp-selected-count>已选 ${selectedCount} 项</span>
          <div class="mcp-perms__presets">
            <button type="button" class="btn sm" data-mcp-preset="read">只读</button>
            <button type="button" class="btn sm" data-mcp-preset="all">全选</button>
            <button type="button" class="btn sm" data-mcp-preset="none">清空</button>
          </div>
        </div>
        <div class="mcp-perm-groups">
          ${MCP_PERMISSION_GROUPS.map((group) => {
            const groupSelected = group.tools.filter((tool) => selected.has(tool.name)).length;
            return `<section class="mcp-perm-group" data-mcp-group>
              <header class="mcp-perm-group__head">
                <label>
                  <input type="checkbox" data-mcp-group-all aria-label="全选${esc(group.name)}">
                  <strong>${esc(group.name)}</strong>
                </label>
                <span data-mcp-group-count>${groupSelected}/${group.tools.length}</span>
              </header>
              <div class="mcp-perm-tools">
                ${group.tools.map((tool) => `
                  <label class="mcp-perm-tool">
                    <input type="checkbox" name="perms" value="${esc(tool.name)}"${selected.has(tool.name) ? ' checked' : ''} data-access="${esc(tool.access)}">
                    <span class="mcp-perm-tool__label">${esc(tool.label)}</span>
                    <em class="mcp-perm-access is-${esc(tool.access)}">${accessText[tool.access] || '权限'}</em>
                  </label>`).join('')}
              </div>
            </section>`;
          }).join('')}
        </div>
      </fieldset>
    </div>`;
  };

  const permissionScript = `<script>
  (function () {
    function toolsIn(group) {
      return Array.prototype.slice.call(group.querySelectorAll('input[name="perms"]'));
    }
    function syncGroup(group) {
      var tools = toolsIn(group);
      var master = group.querySelector('[data-mcp-group-all]');
      var count = group.querySelector('[data-mcp-group-count]');
      var checked = tools.filter(function (input) { return input.checked; });
      if (master) {
        master.checked = checked.length === tools.length;
        master.indeterminate = checked.length > 0 && checked.length < tools.length;
      }
      if (count) count.textContent = checked.length + '/' + tools.length;
    }
    function syncForm(form) {
      var panel = form.querySelector('[data-mcp-perm-panel]');
      var custom = form.querySelector('input[name="perm_mode"][value="custom"]');
      var count = form.querySelector('[data-mcp-selected-count]');
      if (panel && custom) panel.disabled = !custom.checked;
      form.querySelectorAll('[data-mcp-group]').forEach(syncGroup);
      if (count) {
        var selected = form.querySelectorAll('input[name="perms"]:checked').length;
        count.textContent = '已选 ' + selected + ' 项';
      }
    }
    document.addEventListener('change', function (event) {
      var form = event.target.closest && event.target.closest('form');
      if (!form || !form.querySelector('[data-mcp-perms]')) return;
      if (event.target.matches('[data-mcp-group-all]')) {
        var group = event.target.closest('[data-mcp-group]');
        if (group) toolsIn(group).forEach(function (input) { input.checked = event.target.checked; });
      }
      syncForm(form);
    });
    document.addEventListener('click', function (event) {
      var button = event.target.closest && event.target.closest('[data-mcp-preset]');
      if (!button) return;
      var form = button.closest('form');
      if (!form) return;
      var custom = form.querySelector('input[name="perm_mode"][value="custom"]');
      if (custom) custom.checked = true;
      var preset = button.getAttribute('data-mcp-preset');
      form.querySelectorAll('input[name="perms"]').forEach(function (input) {
        input.checked = preset === 'all' || (preset === 'read' && input.getAttribute('data-access') === 'read');
      });
      syncForm(form);
    });
    document.querySelectorAll('[data-mcp-perms]').forEach(function (box) {
      var form = box.closest('form');
      if (form) syncForm(form);
    });
  })();
  </script>`;

  const serverCard = (server) => {
    const enabled = server.enabled !== false;
    const token = server.token || ''; // 旧版明文令牌（升级为哈希后不再有此字段）
    const hasHash = !!server.tokenHash;
    const masked = token
      ? maskToken(token)
      : hasHash
        ? `${server.tokenHead || ''}${'•'.repeat(12)}${server.tokenTail || ''}`
        : '未设置令牌';
    const tokenLen = token ? token.length : server.tokenLen || 0;
    return `<div class="mcp-card${enabled ? '' : ' is-off'}">
    <div class="mcp-card__top">
      <div class="mcp-card__name">
        <span class="mcp-dot${enabled ? '' : ' is-off'}" aria-hidden="true"></span>
        <span class="mcp-card__title" title="${esc(server.name || '')}">${esc(server.name || 'MCP 服务')}</span>
        ${server.id === 'legacy' ? '<span class="mcp-tag">旧版迁移</span>' : ''}
      </div>
      <span class="badge ${enabled ? 'green' : 'yellow'}">${enabled ? '启用中' : '已停用'}</span>
    </div>
    <p class="mcp-card__remark">${esc(server.remark || '未填写备注')}</p>
    <div class="mcp-card__perm">权限：${esc(permissionSummary(server))}</div>
    <div class="mcp-token">
      <code data-token="${esc(token)}" data-mask="${esc(masked)}">${esc(masked)}</code>
      <button type="button" class="btn sm" data-mcp-reveal${token ? '' : ' disabled'}>显示</button>
      <button type="button" class="btn sm" data-copy="${esc(token)}"${token ? '' : ' disabled'}>复制</button>
    </div>
    <div class="mcp-card__foot">
      <span>${server.createdAt ? new Date(server.createdAt * 1000).toLocaleString('zh-CN') : '旧版令牌'}</span>
      <span>${tokenLen ? `${tokenLen} 位` : '无令牌'}${hasHash ? ' · 已加密存储' : ''}</span>
    </div>
    <details class="mcp-edit">
      <summary>编辑配置</summary>
      <form method="post" action="/admin/security">
        <input type="hidden" name="op" value="mcp-update">
        <input type="hidden" name="id" value="${esc(server.id)}">
        <div class="item"><label>名称</label><input type="text" name="name" value="${esc(server.name || '')}" maxlength="40"></div>
        <div class="item"><label>备注</label><input type="text" name="remark" value="${esc(server.remark || '')}" maxlength="80" placeholder="例如：给 Cursor 用"></div>
        <div class="item"><label>状态</label>${onOffSelect('enabled', server.enabled === false ? 'off' : 'on')}</div>
        <div class="item"><label>访问令牌</label><input type="text" name="token" value="${esc(token)}" autocomplete="off" ${hasHash ? 'placeholder="已加密存储，留空表示不修改"' : ''}></div>
        <div class="item mcp-perm-item">
          <label>MCP 权限</label>
          ${permissionFields(server)}
        </div>
        <div class="form-actions form-actions--start"><button class="btn primary" type="submit">保存修改</button></div>
      </form>
      <div class="mcp-card__ops">
        <form method="post" action="/admin/security" data-confirm="重新生成后旧令牌立即失效，确定继续？"><input type="hidden" name="op" value="mcp-generate"><input type="hidden" name="id" value="${esc(server.id)}"><button class="btn sm" type="submit">重新生成</button></form>
        <form method="post" action="/admin/security" data-confirm="确定删除这个 MCP 令牌？"><input type="hidden" name="op" value="mcp-delete"><input type="hidden" name="id" value="${esc(server.id)}"><button class="btn sm danger" type="submit">删除</button></form>
      </div>
    </details>
  </div>`;
  };

  const addPanel = `<div class="mcp-add" id="mcp-add-form"${mcpServers.length ? ' hidden' : ''}>
    <form method="post" action="/admin/security">
      <input type="hidden" name="op" value="mcp-add">
      <div class="mcp-add__grid">
        <div class="item"><label>名称</label><input type="text" name="name" maxlength="40" placeholder="例如：Claude Desktop"></div>
        <div class="item"><label>备注</label><input type="text" name="remark" maxlength="80" placeholder="用途说明，可留空"></div>
        <div class="item"><label>状态</label>${onOffSelect('enabled', 'on')}</div>
      </div>
      <div class="item"><label>令牌</label><input type="text" name="token" autocomplete="off" placeholder="留空自动生成 mcp_..."></div>
      <div class="item mcp-perm-item">
        <label>MCP 权限</label>
        ${permissionFields({ permissions: MCP_READ_TOOL_NAMES })}
      </div>
      <div class="form-actions form-actions--start"><button class="btn primary" type="submit">创建令牌</button></div>
    </form>
  </div>`;

  const mcpSection = `<div class="card mcp-panel">
    ${revealBanner}
    <div class="mcp-head">
      <div>
        <h2 class="card__title">MCP 服务</h2>
        <p class="card__intro">为不同客户端创建独立令牌，任一启用令牌都可访问同一端点。</p>
      </div>
      <span class="mcp-count">${mcpServers.length} 个令牌 · ${mcpEnabledCount} 个启用</span>
    </div>
    <div class="mcp-endpoint">
      <div class="mcp-endpoint__main">
        <span class="mcp-endpoint__label">端点</span>
        <code>${esc(mcpEndpoint)}/mcp</code>
      </div>
      <div class="mcp-endpoint__ops">
        <button type="button" class="btn sm" data-copy="${esc(mcpEndpoint)}/mcp">复制</button>
        <button type="button" class="btn sm primary" data-mcp-add>新增令牌</button>
      </div>
    </div>
    ${addPanel}
    <div class="mcp-grid">
      ${mcpServers.map(serverCard).join('')}
    </div>
    <details class="mcp-example">
      <summary>客户端接入配置</summary>
      <pre>${esc(mcpClientExample(mcpEndpoint))}</pre>
    </details>
    ${permissionScript}
  </div>`;

  const totpCard = step === 'bind'
    ? `<div class="card">
    ${totpSection}
  </div>`
    : `<div class="card">
    <div class="mcp-head">
      <h2 class="card__title">两步验证</h2>
      <span class="badge ${user.totpEnabled ? 'green' : 'yellow'}">${user.totpEnabled ? '已开启' : '未开启'}</span>
    </div>
    ${totpSection}
  </div>`;

  const eventLabel = { honeypot: '蜜罐命中', duplicate: '重复内容', rate: '频率超限' };
  const eventRows = events
    .slice(0, 10)
    .map((ev) => `<tr>
      <td data-label="类型"><span class="badge ${ev.type === 'rate' ? 'yellow' : 'green'}">${eventLabel[ev.type] || esc(ev.type || '未知')}</span></td>
      <td data-label="文章">${ev.cid ? `<a href="/archives/${ev.cid}/" target="_blank" rel="noopener">#${ev.cid}</a>` : '-'}</td>
      <td data-label="指纹"><code>${esc(ev.ipHash || '-')}</code> / <code>${esc(ev.uaHash || '-')}</code></td>
      <td data-label="时间">${ev.at ? new Date(ev.at).toLocaleString('zh-CN') : '-'}</td>
    </tr>`)
    .join('');

  const securityCard = `<div class="card">
    <div class="mcp-head">
      <div>
        <h2 class="card__title">评论防护</h2>
        <p class="card__intro">蜜罐、内容去重与频率限制；管理员与文章作者不受去重和限流影响。</p>
      </div>
      <span class="mcp-count">${secConfig.rateLimit} 条 / ${Math.round(secConfig.rateWindow / 60)} 分钟</span>
    </div>
    ${events.length ? `<table><thead><tr><th scope="col">类型</th><th scope="col">文章</th><th scope="col">指纹</th><th scope="col">时间</th></tr></thead><tbody>${eventRows}</tbody></table>
      <form method="post" action="/admin/security" data-confirm="确定清空全部拦截记录？">
        <input type="hidden" name="op" value="clear-security-events">
        <button class="btn sm danger" type="submit">清空记录</button>
      </form>` : '<p class="hint">最近没有拦截记录。</p>'}
  </div>`;

  const body = `${MSG(ctx)}
  <h1>安全设置</h1>
  ${securityCard}
  ${totpCard}
  <div class="card">
    <h2 class="card__title">修改密码</h2>
    <form method="post" action="/admin/security">
      <input type="hidden" name="op" value="password">
      <div class="pwd-grid">
        <div class="item"><label>当前密码</label><input type="password" name="old" required autocomplete="current-password"></div>
        <div class="item"><label>新密码（至少 8 位）</label><input type="password" name="password" required minlength="8" autocomplete="new-password"></div>
        <div class="item"><label>确认新密码</label><input type="password" name="password2" required minlength="8" autocomplete="new-password"></div>
      </div>
      <div class="form-actions">
        <button class="btn primary" type="submit">修改密码</button>
      </div>
    </form>
  </div>
  ${mcpSection}`;
  return html(adminLayout(ctx, { title: '安全设置', active: 'security', body }));
}


