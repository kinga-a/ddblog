import { CONFIG } from '../../config.js';
import { escapeHtml as esc } from '../../render/markdown.js';
import { adminLayout } from './layout.js';
import { json, redirect, flashNotice, html, MSG, onOffSelect } from './shared.js';
import { exportBackup, importBackup, isBackupKey, backupFileName } from '../../backup.js';
import { gzipBytes, gunzipBytes, isGzip } from '../../backup-gzip.js';
import { encryptBackup, decryptBackup, isEncryptedBackup } from '../../backup-crypto.js';
import { normalizeConfig, listBackups, getBackup, deleteBackup, testConnection, directoryUrl } from '../../webdav.js';
import { loadBackupSettings, runWebdavBackup, STATE_OPTION } from '../../backup-runner.js';
import { normalizeSchedule, nextRunAt, formatInTz } from '../../backup-schedule.js';
import { credentialSecret, encryptSecret } from '../../backup-secrets.js';
import { scheduleNotification } from '../../notifications.js';

/** 文件大小友好显示（与后台其它页一致） */
function formatBytes(n) {
  const num = Number(n) || 0;
  if (num < 1024) return `${num} B`;
  if (num < 1024 * 1024) return `${(num / 1024).toFixed(1)} KB`;
  return `${(num / 1024 / 1024).toFixed(2)} MB`;
}

export async function backupPage(ctx) {
  const { db, url } = ctx;

  // 直接下载备份文件（Content-Disposition，不经过页面渲染）
  if (url.searchParams.get('export') === '1') {
    const backup = await exportBackup(db, {
      title: ctx.options.title,
      description: ctx.options.description,
      primaryUrl: ctx.siteUrl,
    });
    return new Response(JSON.stringify(backup, null, 2), {
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Disposition': `attachment; filename="${backupFileName()}"`,
        'Cache-Control': 'no-store',
      },
    });
  }

  const settings = await loadBackupSettings(db, ctx.env);
  const cfg = settings ? settings.conn : null;
  const tzOffset = Number(await db.getOption('timezone', '8')) || 8;
  const schedule = settings ? settings.schedule : normalizeSchedule({}, tzOffset);
  // 服务端先按当前频率隐藏不相关字段，避免加载闪烁（前端 JS 再联动）
  const schedHide = (k) => {
    const f = schedule.frequency;
    const hidden = k === 'time' ? f === 'interval' : k === 'weekday' ? f !== 'weekly' : k === 'monthDay' ? f !== 'monthly' : f !== 'interval';
    return hidden ? ' style="display:none"' : '';
  };
  // 时间用原生 time 控件：单框显示 HH:MM + 时钟图标，点开是时/分两列滚动选择
  const autoState = (await db.getOption(STATE_OPTION)) || {};
  const allKeys = await db.kv.listKeys();
  const keyCount = allKeys.filter(isBackupKey).length;
  const postTotal = (await db.listContentsIndex({ type: 'post', pageSize: 1, allStatus: true })).total;
  const pageTotal = (await db.listContentsIndex({ type: 'page', pageSize: 1, allStatus: true })).total;
  const cmtIdx = await db.kv.getJSON('idx:cmts');
  const commentTotal = Array.isArray(cmtIdx) ? cmtIdx.length : 0;

  let files = [];
  let listErr = '';
  if (cfg) {
    try {
      files = await listBackups(cfg);
    } catch (e) {
      listErr = e && e.message ? e.message : String(e);
    }
  }

  const stats = [
    ['数据键', keyCount],
    ['文章', postTotal],
    ['页面', pageTotal],
    ['评论', commentTotal],
  ]
    .map(([label, num]) => `<div class="stat"><div class="num">${num}</div><div class="label">${label}</div></div>`)
    .join('');

  const fileRows = files
    .map((f) => {
      const sub = `${formatBytes(f.size)}${f.modified ? ` · ${esc(f.modified)}` : ''}`;
      return (
        '<li><div class="meta"><div class="name">' + esc(f.name) + '</div><div class="sub">' + sub + '</div></div>' +
        '<div class="ops">' +
        '<form method="post" action="/admin/backup" data-confirm="恢复会用该备份改写现有数据，确定继续？">' +
        '<input type="hidden" name="op" value="webdav-restore"><input type="hidden" name="file" value="' + esc(f.name) + '">' +
        '<select name="mode"><option value="merge">合并</option><option value="replace">覆盖</option></select>' +
        '<button class="btn sm" type="submit">恢复</button></form>' +
        '<form method="post" action="/admin/backup" data-confirm="确定删除该备份？">' +
        '<input type="hidden" name="op" value="webdav-delete"><input type="hidden" name="file" value="' + esc(f.name) + '">' +
        '<button class="btn sm danger-ghost" type="submit">删除</button></form>' +
        '</div></li>'
      );
    })
    .join('');

  const body = `${flashNotice(ctx)}
  <h1>备份恢复</h1>

  <div class="card">
    <h3 class="card__title">整体备份</h3>
    <p class="card__intro">导出站点数据为 JSON 文件，可用于迁移或灾难恢复。</p>
    <div class="backup-stats">${stats}</div>
    <form method="post" action="/admin/backup?export=1" data-download>
      <div class="row">
        <div class="item"><label>加密密码（可选）</label><input type="password" name="password" autocomplete="new-password" placeholder="至少 6 位；留空导出未加密 JSON"></div>
      </div>
      <div class="form-actions form-actions--split">
        <div class="form-actions__lead">
          <label class="check-inline"><input type="checkbox" name="compress" value="1" checked> gzip 压缩（推荐，备份更小、导入更快）</label>
        </div>
        <div class="form-actions__btns">
          <button class="btn primary" type="submit"><i class="fa fa-download" aria-hidden="true"></i>下载备份</button>
        </div>
      </div>
      <p class="hint">填写密码会导出 AES-256-GCM 加密备份，恢复时需要同一密码。包含文章正文、页面、分类、标签、评论、索引、站点配置与用户；不含附件二进制、会话、密码哈希、2FA 密钥与 WebDAV 密码。恢复后凭据沿用本机；换机恢复时，本地可运行 <code>node --experimental-sqlite scripts/reset-password.mjs --user admin</code>，Edge 部署请在环境中设置 <code>ADMIN_RESET_TOKEN</code> 后访问 <code>/admin/reset</code> 重置密码。</p>
    </form>
  </div>

  <div class="card">
    <h3 class="card__title">从文件恢复</h3>
    <form method="post" action="/admin/backup" enctype="multipart/form-data" data-backup-import>
      <input type="hidden" name="op" value="import">
      <div class="row">
        <div class="item"><label>备份文件（.json / .json.gz，≤ 950KB）</label><input type="file" name="file" accept=".json,.json.gz,.gz,application/json,application/gzip" required></div>
        <div class="item"><label>恢复方式</label><select name="mode">
          <option value="merge">合并：覆盖同名数据，保留其它内容</option>
          <option value="replace">覆盖：先写入新数据，成功后再清理旧内容</option>
        </select></div>
      </div>
      <p class="hint" data-backup-file>选择文件后会显示大小</p>
      <div class="item"><label>备份密码（加密备份必填）</label><input type="password" name="password" autocomplete="off" placeholder="未加密备份可留空"></div>
      <div class="form-actions form-actions--split">
        <div class="form-actions__lead">
          <label class="check-inline"><input type="checkbox" name="confirm" value="1" required> 我已知晓恢复会修改现有数据</label>
        </div>
        <div class="form-actions__btns">
          <button class="btn primary" type="submit"><i class="fa fa-upload" aria-hidden="true"></i>开始恢复</button>
        </div>
      </div>
      <p class="hint">推荐导出时勾选 gzip；压缩后仍超过 950KB 请使用 WebDAV 恢复。恢复失败会尽量回滚，不会先清空现有数据。</p>
    </form>
    <script>
      (function () {
        var form = document.querySelector('form[data-backup-import]');
        if (!form) return;
        var fileInput = form.querySelector('input[type="file"][name="file"]');
        var fileTip = form.querySelector('[data-backup-file]');
        var restoring = false;

        function fmtSize(n) {
          if (!n) return '0 B';
          if (n < 1024) return n + ' B';
          if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
          return (n / 1024 / 1024).toFixed(2) + ' MB';
        }
        if (fileInput && fileTip) {
          fileInput.addEventListener('change', function () {
            if (fileInput.files && fileInput.files.length) fileTip.textContent = '已选择：' + fileInput.files[0].name + '（' + fmtSize(fileInput.files[0].size) + '）';
            else fileTip.textContent = '选择文件后会显示大小';
          });
        }

        function guard(e) {
          if (!restoring) return;
          e.preventDefault();
          e.returnValue = '';
        }
        function setStatus(mask, text) {
          var el = mask.querySelector('.backup-restore-status');
          if (el) el.textContent = text;
        }
        function lock(on) {
          var els = form.querySelectorAll('input,select,button');
          for (var i = 0; i < els.length; i++) els[i].disabled = on;
        }
        function decodeMsg(v) {
          try { return decodeURIComponent(String(v).split('+').join(' ')); } catch (e) { return v; }
        }
        function showError(mask, msg) {
          restoring = false;
          window.removeEventListener('beforeunload', guard);
          var spinner = mask.querySelector('.backup-restore-spinner');
          if (spinner) spinner.style.display = 'none';
          var title = mask.querySelector('.backup-restore-title');
          if (title) title.textContent = '恢复失败';
          setStatus(mask, msg);
          var bar = mask.querySelector('.backup-restore-bar');
          if (bar) bar.style.display = 'none';
          var hint = mask.querySelector('.backup-restore-hint');
          if (hint) hint.textContent = '可以关闭窗口检查日志后重试';
          var btn = document.createElement('button');
          btn.className = 'btn sm';
          btn.textContent = '关闭';
          btn.addEventListener('click', function () {
            mask.remove();
            lock(false);
          });
          mask.querySelector('.backup-restore-dialog').appendChild(btn);
        }

        form.addEventListener('submit', function (e) {
          e.preventDefault();
          if (restoring) return;
          if (!fileInput || !fileInput.files || !fileInput.files.length) return;
          var file = fileInput.files[0];
          var password = form.querySelector('input[name="password"]').value || '';
          var mode = form.querySelector('select[name="mode"]').value || 'merge';
          var confirmed = form.querySelector('input[name="confirm"]').checked;
          if (!confirmed) return;

          restoring = true;
          window.addEventListener('beforeunload', guard);
          var mask = document.createElement('div');
          mask.className = 'backup-restore-mask';
          mask.innerHTML = '<div class="backup-restore-dialog" role="dialog" aria-modal="true" aria-live="polite">' +
            '<div class="backup-restore-spinner"></div>' +
            '<div class="backup-restore-title">正在恢复备份</div>' +
            '<div class="backup-restore-status">准备中…</div>' +
            '<div class="backup-restore-bar"><i></i></div>' +
            '<div class="backup-restore-hint">请勿关闭页面或刷新浏览器</div>' +
            '</div>';
          document.body.appendChild(mask);
          lock(true);
          setStatus(mask, '正在读取备份文件…');

          if (file.size > 950 * 1024) {
            showError(mask, '文件超过 950KB，请使用 WebDAV 恢复或先导出 gzip 压缩备份');
            return;
          }
          var fd = new FormData();
          fd.append('op', 'import');
          fd.append('file', file);
          fd.append('password', password);
          fd.append('mode', mode);
          fd.append('confirm', confirmed ? '1' : '0');
          setStatus(mask, '正在上传并写入数据…');
          fetch('/admin/backup', {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'X-Requested-With': 'fetch' },
            body: fd,
          }).then(function (res) {
            if (!res.ok) throw new Error('HTTP ' + res.status);
            var url = res.url || '/admin/backup';
            var err = url.match(/[?&]err=([^&]*)/);
            if (err) { showError(mask, decodeMsg(err[1])); return; }
            setStatus(mask, '恢复成功，正在刷新…');
            restoring = false;
            window.removeEventListener('beforeunload', guard);
            setTimeout(function () { window.location.href = url; }, 500);
          }).catch(function (err) {
            showError(mask, err && err.message ? err.message : '恢复请求失败，请检查网络或日志');
          });
        });
      })();
    </script>
  </div>

  <div class="card">
    <h3 class="card__title">维护</h3>
    <div class="inline-card-row">
      <div class="inline-card-row__body">
        <p class="card__intro">重建文章索引，清理删除/恢复中断后留下的幽灵条目；只重建 idx:posts，不会删除正文。</p>
        <p class="hint">文章较多时可能需要几秒，请勿重复提交。评论索引和分类计数不在本次重建范围内。</p>
      </div>
      <div class="inline-card-row__action">
        <form method="post" action="/admin/backup" data-confirm="将扫描所有正文并重建文章索引，确定继续？">
          <input type="hidden" name="op" value="rebuild-index">
          <button class="btn" type="submit"><i class="fa fa-refresh" aria-hidden="true"></i>重建文章索引</button>
        </form>
      </div>
    </div>
  </div>

  <div class="card">
    <h3 class="card__title">WebDAV 备份</h3>
    <p class="card__intro">支持 Nextcloud、坚果云、群晖、Alist 等 WebDAV 服务，备份以 JSON 文件存放在 WebDAV 地址对应的目录，可选用备份密码加密。本地长驻部署默认按计划自动执行，云端可用外部定时器唤醒。</p>
    ${settings && settings.secretError ? `<div class="msg err">${esc(settings.secretError)}</div>` : ''}
    ${autoBackupStatus(autoState, schedule, tzOffset)}
    <form method="post" action="/admin/backup">
      <div class="row">
        <div class="item"><label>WebDAV 地址（含备份目录）</label><input type="url" name="url" value="${esc(cfg ? directoryUrl(cfg) : '')}" placeholder="https://dav.example.com/remote.php/dav/files/user/backups/5iblog" required></div>
        <div class="item"><label>用户名</label><input type="text" name="username" value="${esc(cfg ? cfg.username : '')}" autocomplete="username"></div>
        <div class="item"><label>密码 / 应用密码</label><input type="password" name="password" value="" placeholder="${settings && settings.hasPassword ? '已保存，留空保持不变' : '输入密码'}" autocomplete="current-password"></div>
      </div>
      <p class="hint">直接填写到备份文件夹的完整地址（该目录需已在网盘创建），备份文件会放在此目录；不再单独设置远程子目录。</p>
      <div class="row backup-keep-row">
        <div class="item backup-keep-item"><label>保留份数</label><input type="number" name="keep" min="1" max="50" value="${cfg ? cfg.keep : 30}"></div>
        <div class="item"><label>备份加密密码（可选）</label><input type="password" name="backupPassword" value="" autocomplete="new-password" placeholder="${settings && settings.hasBackupPassword ? '已保存，留空保持不变' : '留空则保存明文备份'}"></div>
      </div>
      <h4 class="card__subtitle">自动备份</h4>
      <div class="backup-auto-panel">
        <div class="backup-switch-row">
          <div class="item"><label>启用自动备份</label>${onOffSelect('autoEnabled', schedule.enabled ? 'on' : 'off', '启用自动备份')}</div>
          <div class="item"><label>自动清理旧备份</label>${onOffSelect('cleanupEnabled', settings && !settings.cleanupEnabled ? 'off' : 'on', '自动清理旧备份')}</div>
        </div>
        <div class="backup-sched-grid">
          <div class="item"><label>频率</label><select name="frequency" data-sched-frequency>
            <option value="daily" ${schedule.frequency === 'daily' ? 'selected' : ''}>每天</option>
            <option value="weekly" ${schedule.frequency === 'weekly' ? 'selected' : ''}>每周</option>
            <option value="monthly" ${schedule.frequency === 'monthly' ? 'selected' : ''}>每月</option>
            <option value="interval" ${schedule.frequency === 'interval' ? 'selected' : ''}>间隔小时</option>
          </select></div>
          <div class="item" data-sched-field="time"${schedHide('time')}><label>时间（站点时区 UTC${tzOffset >= 0 ? '+' : ''}${tzOffset}）</label>
            <input type="time" name="time" value="${esc(schedule.time)}" aria-label="备份时间">
          </div>
          <div class="item" data-sched-field="weekday"${schedHide('weekday')}><label>周几</label><select name="weekday">
            ${[1, 2, 3, 4, 5, 6, 7].map((d) => `<option value="${d}" ${schedule.weekday === d ? 'selected' : ''}>周${'一二三四五六日'[d - 1]}</option>`).join('')}
          </select></div>
          <div class="item" data-sched-field="monthDay"${schedHide('monthDay')}><label>每月日期（1–28）</label><input type="number" name="monthDay" min="1" max="28" value="${schedule.monthDay}"></div>
          <div class="item" data-sched-field="intervalHours"${schedHide('intervalHours')}><label>间隔小时</label><input type="number" name="intervalHours" min="1" max="720" value="${schedule.intervalHours}"></div>
        </div>
      </div>
      <div class="form-actions form-actions--split">
        <span class="form-actions__lead">${cfg ? '' : '先保存配置，才能一键备份或从 WebDAV 恢复。'}</span>
        <div class="form-actions__btns form-actions__btns--natural">
          <button class="btn" type="submit" name="op" value="webdav-test">测试连接</button>
          <button class="btn" type="submit" name="op" value="webdav-put" ${cfg ? '' : 'disabled'}>立即备份到 WebDAV</button>
          <button class="btn primary" type="submit" name="op" value="webdav-save"><i class="fa fa-check" aria-hidden="true"></i>保存配置</button>
        </div>
      </div>
      ${credentialSecret(ctx.env) ? '' : '<p class="hint">建议在环境变量中配置 <code>BACKUP_CREDENTIAL_SECRET</code>（32+ 位随机串），保存的 WebDAV 密码与备份密码将加密存储；未配置时按明文保存。</p>'}
      <p class="hint">自动清理只删除本程序生成的备份文件（5iblog-/ddblog- 时间戳命名），目录里其它 JSON 不受影响。备份加密密码请自行牢记：忘记后历史加密备份无法解密。</p>
    </form>
    <details class="cron-help">
      <summary>外部定时器（Cron）配置说明</summary>
      <div class="cron-help__body">
        <p>自动备份需要外部定时器定期唤醒检查接口，是否真正执行由上面的周期设置决定：</p>
        <pre>URL: ${esc(ctx.siteUrl)}/internal/backup
Method: POST
Header: x-cron-token: &lt;INTERNAL_CRON_TOKEN&gt;
Body: {}
频率: 每 5–15 分钟
超时: 25 秒（或平台允许的最大值）
失败重试: 0 次（由服务端 15 分钟退避接管）</pre>
        <p class="hint">先在环境变量中设置 <code>INTERNAL_CRON_TOKEN</code>（建议 <code>openssl rand -hex 32</code>），未设置时接口返回 404。立即强制执行可发送 <code>{"force":true}</code>。返回 <code>skipped</code>（disabled / before_time / already_run / retry_backoff / interval_wait / locked）表示检查成功、本次无需执行，不是错误。</p>
      </div>
    </details>
    <script>
      (function () {
        var sel = document.querySelector('[data-sched-frequency]');
        if (sel) {
          var sync = function () {
            var f = sel.value;
            var map = { time: f !== 'interval', weekday: f === 'weekly', monthDay: f === 'monthly', intervalHours: f === 'interval' };
            var fields = document.querySelectorAll('[data-sched-field]');
            for (var i = 0; i < fields.length; i++) {
              var key = fields[i].getAttribute('data-sched-field');
              fields[i].style.display = map[key] ? '' : 'none';
            }
          };
          sel.addEventListener('change', sync);
          sync();
        }
      })();
    </script>
    ${listErr ? `<div class="msg err" data-webdav-list-error>读取 WebDAV 目录失败：${esc(listErr)}</div>` : ''}
    ${cfg ? (fileRows ? `<ul class="backup-files">${fileRows}</ul>` : '<p class="hint">目录里还没有备份文件。</p>') : ''}
  </div>`;

  return html(adminLayout(ctx, { title: '备份恢复', active: 'backup', body }));
}

export async function backupAction(ctx) {
  const { db, url } = ctx;
  const contentType = String(ctx.request.headers.get('content-type') || '');
  let form = null;
  let json = null;
  try {
    if (contentType.includes('application/json')) json = await ctx.request.json();
    else form = await ctx.request.formData();
  } catch (e) {
    console.error('backup request parse failed', e);
    return redirect(url, '/admin/backup', { err: '请求解析失败，请重试' });
  }
  const op = String((json && json.op) || (form && form.get('op')) || '');

  const fail = (message) => redirect(url, '/admin/backup', { err: String(message).slice(0, 120) });
  const done = (message) => redirect(url, '/admin/backup', { ok: String(message).slice(0, 120) });

  // 带密码的导出走 POST，密码不进入 URL
  if (url.searchParams.get('export') === '1') {
    if (!form) return fail('导出请求格式不正确');
    const backup = await exportBackup(db, {
      title: ctx.options.title,
      description: ctx.options.description,
      primaryUrl: ctx.siteUrl,
    });
    const password = String(form.get('password') || '');
    const payload = password ? await encryptBackup(backup, password) : backup;
    const text = JSON.stringify(payload, null, 2);
    const compress = String(form.get('compress') || '') === '1';
    if (compress) {
      try {
        const gz = await gzipBytes(new TextEncoder().encode(text));
        return new Response(gz, {
          headers: {
            'Content-Type': 'application/gzip',
            'Content-Disposition': `attachment; filename="${backupFileName().replace(/\.json$/, '.json.gz')}"`,
            'Cache-Control': 'no-store',
          },
        });
      } catch {
        // 运行时不支持 gzip 时回退明文 JSON，不影响导出
      }
    }
    return new Response(text, {
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Disposition': `attachment; filename="${backupFileName()}"`,
        'Cache-Control': 'no-store',
      },
    });
  }

  try {
    const prev = await db.getOption('backup:webdav');

    if (op === 'import') {
      let raw = '';
      let password = '';
      let mode = 'merge';
      let confirm = '';
      if (json) {
        raw = String(json.data || '');
        password = String(json.password || '');
        mode = json.mode === 'replace' ? 'replace' : 'merge';
        confirm = json.confirm;
      } else {
        const file = form.get('file');
        if (!file || typeof file === 'string') return fail('请选择备份文件');
        if (file.size > 950 * 1024) return fail('文件超过 950KB，请使用 WebDAV 恢复');
        const bytes = new Uint8Array(await file.arrayBuffer());
        try {
          raw = isGzip(bytes)
            ? new TextDecoder().decode(await gunzipBytes(bytes))
            : new TextDecoder().decode(bytes);
        } catch {
          return fail('备份解压失败，请确认是有效的 .json.gz 文件');
        }
        password = String(form.get('password') || '');
        mode = form.get('mode') === 'replace' ? 'replace' : 'merge';
        confirm = form.get('confirm');
      }
      if (raw.length > 40 * 1024 * 1024) return fail('备份解压后超过 40MB，请使用 WebDAV 恢复');
      if (!(confirm === true || confirm === '1' || confirm === 'true')) return fail('请先勾选确认');
      let obj;
      try {
        obj = JSON.parse(raw);
      } catch {
        return fail('备份文件不是合法 JSON');
      }
      if (isEncryptedBackup(obj)) {
        try {
          obj = await decryptBackup(obj, password);
        } catch {
          return fail('备份解密失败，请检查密码');
        }
      }
      const { written } = await importBackup(db, obj, { mode });
      scheduleNotification(ctx, 'backup_restore', { source: '文件', mode, written });
      return done(`已恢复 ${written} 项数据`);
    }

    if (op === 'rebuild-index') {
      const count = await db.rebuildContentIndex();
      return done(`文章索引已重建，共 ${count} 条`);
    }

    if (op === 'webdav-save') {
      const tzOffset = Number(await db.getOption('timezone', '8')) || 8;
      const cfg = await configFromForm(form, prev, ctx.env, tzOffset);
      await db.setOption('backup:webdav', cfg);
      // 保存后按新周期校准 nextRunAt，避免后台显示旧计划
      const st = await db.getOption(STATE_OPTION);
      const state = st && typeof st === 'object' ? st : {};
      await db.setOption(STATE_OPTION, {
        ...state,
        nextRunAt: nextRunAt(cfg.schedule, Date.now(), state.lastSuccessAt || 0),
      });
      // 配置变更通知（默认关闭）；只带主机名/目录等非敏感字段，不含密码
      let host = '';
      try { host = new URL(cfg.url).host; } catch { /* URL 非法时忽略 */ }
      scheduleNotification(ctx, 'webdav_config_changed', {
        host,
        dir: cfg.dir || '',
        keep: cfg.keep,
        enabled: !!(cfg.schedule && cfg.schedule.enabled),
      });
      return done('WebDAV 配置已保存');
    }

    if (op === 'webdav-test') {
      const tzOffset = Number(await db.getOption('timezone', '8')) || 8;
      const cfg = await configFromForm(form, prev, ctx.env, tzOffset);
      // 表单密码留空时用已保存（解密后）的密码测试；仅内存使用，不落库
      const passwordInput = String(form.get('password') || '');
      if (passwordInput) {
        cfg.password = passwordInput;
      } else {
        const saved = await loadBackupSettings(db, ctx.env);
        if (saved && saved.secretError) return fail(saved.secretError);
        cfg.password = saved ? saved.conn.password : '';
      }
      const result = await testConnection(cfg);
      return done(result && result.created ? '连接成功，已自动创建备份目录' : '连接成功，目录可访问');
    }

    if (op === 'webdav-put') {
      const tzOffset = Number(await db.getOption('timezone', '8')) || 8;
      const cfg = await configFromForm(form, prev, ctx.env, tzOffset);
      await db.setOption('backup:webdav', cfg);
      // 与外部 Cron 共用执行服务：同一把锁、同一状态、同一清理规则
      const result = await runWebdavBackup({
        db,
        env: ctx.env,
        meta: { title: ctx.options.title, description: ctx.options.description, primaryUrl: ctx.siteUrl },
        reason: 'manual',
        force: true,
      });
      if (result.ok && result.skipped === 'locked') return fail('已有一次备份正在执行，请稍后再试');
      if (!result.ok) return fail(result.error || '备份失败');
      if (result.stateWarning) return done(result.stateWarning);
      return done(`已备份到 WebDAV：${result.fileName}${result.cleanupError ? '（清理旧文件失败）' : ''}`);
    }

    if (op === 'webdav-restore') {
      const cfg = await loadWebdavConfig(db, ctx.env);
      if (!cfg) return fail('请先保存 WebDAV 配置');
      const name = String(form.get('file') || '');
      if (!name) return fail('缺少备份文件名');
      let obj = await getBackup(cfg, name);
      if (isEncryptedBackup(obj)) {
        if (!cfg.backupPassword) return fail('该备份已加密，请先在 WebDAV 配置中填写备份密码');
        obj = await decryptBackup(obj, cfg.backupPassword);
      }
      const mode = form.get('mode') === 'replace' ? 'replace' : 'merge';
      const { written } = await importBackup(db, obj, { mode });
      scheduleNotification(ctx, 'backup_restore', { source: 'WebDAV', mode, written, fileName: name });
      return done(`已从 ${name} 恢复 ${written} 项数据`);
    }

    if (op === 'webdav-delete') {
      const cfg = await loadWebdavConfig(db, ctx.env);
      if (!cfg) return fail('请先保存 WebDAV 配置');
      const name = String(form.get('file') || '');
      if (!name) return fail('缺少备份文件名');
      await deleteBackup(cfg, name);
      return done(`已删除备份：${name}`);
    }

    return redirect(url, '/admin/backup');
  } catch (e) {
    console.error('backup action failed', e);
    return fail(e && e.message ? e.message : '操作失败');
  }
}


async function loadWebdavConfig(db, env) {
  const settings = await loadBackupSettings(db, env);
  return settings ? settings.conn : null;
}

/** 自动备份状态行：上次结果 / 下次计划 / 锁 / 清理 */
function autoBackupStatus(state, schedule, tzOffset) {
  if (!state || (!state.lastStatus && !state.nextRunAt && !state.lock)) {
    return '<p class="hint" data-auto-backup-status>自动备份还没有运行记录；保存配置并开启后，由外部 Cron 唤醒执行。</p>';
  }
  const rows = [];
  const lockExp = state.lock ? Number(state.lock.expiresAt) || Date.parse(state.lock.expiresAt) || 0 : 0;
  if (state.lock && lockExp > Date.now()) {
    rows.push(`<div><dt>当前状态</dt><dd><span class="badge yellow">正在执行</span>（锁到期 ${esc(formatInTz(lockExp, tzOffset))}）</dd></div>`);
  } else if (state.lastStatus === 'ok') {
    rows.push(`<div><dt>上次备份</dt><dd><span class="badge green">成功</span> ${esc(formatInTz(state.lastSuccessAt, tzOffset))}${state.lastFileName ? ` · ${esc(state.lastFileName)}` : ''}</dd></div>`);
  } else if (state.lastStatus === 'error') {
    rows.push(`<div><dt>上次备份</dt><dd><span class="badge red">失败</span> ${esc(formatInTz(state.lastAttemptAt, tzOffset))} · ${esc(state.lastError || '未知错误')}</dd></div>`);
    if (state.nextRetryAt > Date.now()) {
      rows.push(`<div><dt>下次重试</dt><dd>${esc(formatInTz(state.nextRetryAt, tzOffset))}</dd></div>`);
    }
  }
  if (schedule.enabled && state.nextRunAt) {
    rows.push(`<div><dt>下次计划</dt><dd>${esc(formatInTz(state.nextRunAt, tzOffset))}</dd></div>`);
  }
  if (state.lastCleanup && state.lastCleanup.error) {
    rows.push(`<div><dt>清理提示</dt><dd>备份已上传，但清理旧文件失败：${esc(state.lastCleanup.error)}</dd></div>`);
  }
  return `<dl class="dash-overview backup-auto-status" data-auto-backup-status>${rows.join('')}</dl>`;
}

/**
 * 表单 → 存储配置。密码留空沿用旧值；配置了 BACKUP_CREDENTIAL_SECRET 时
 * 新密码写成 enc:v1 密文，同时保留旧密文字段语义。
 */
async function configFromForm(form, prevRaw, env, tzOffset) {
  const prev = prevRaw && typeof prevRaw === 'object' ? prevRaw : {};
  const secret = credentialSecret(env);
  const passwordInput = String(form.get('password') || '');
  const backupPasswordInput = String(form.get('backupPassword') || '');

  const out = {
    url: String(form.get('url') || '').trim(),
    username: String(form.get('username') || '').trim(),
    dir: String(form.get('dir') || ''),
    keep: form.get('keep'),
    cleanupEnabled: form.getAll('cleanupEnabled').pop() !== 'off',
    schedule: normalizeSchedule(
      {
        enabled: form.getAll('autoEnabled').pop() === 'on',
        frequency: form.get('frequency'),
        time: form.get('time'),
        weekday: form.get('weekday'),
        monthDay: form.get('monthDay'),
        intervalHours: form.get('intervalHours'),
        tzOffset: prev.schedule && prev.schedule.tzOffset,
      },
      tzOffset
    ),
  };

  if (passwordInput) {
    if (secret) out.passwordEnc = await encryptSecret(passwordInput, secret);
    else out.password = passwordInput;
  } else if (prev.passwordEnc) {
    out.passwordEnc = prev.passwordEnc;
  } else if (prev.password) {
    // 已配置根密钥时顺手把旧明文升级为密文
    if (secret) out.passwordEnc = await encryptSecret(prev.password, secret);
    else out.password = prev.password;
  }

  if (backupPasswordInput) {
    if (secret) out.backupPasswordEnc = await encryptSecret(backupPasswordInput, secret);
    else out.backupPassword = backupPasswordInput;
  } else if (prev.backupPasswordEnc) {
    out.backupPasswordEnc = prev.backupPasswordEnc;
  } else if (prev.backupPassword) {
    if (secret) out.backupPasswordEnc = await encryptSecret(prev.backupPassword, secret);
    else out.backupPassword = prev.backupPassword;
  }

  // 校验连接字段（密码用占位值即可，normalizeConfig 只校验 URL/目录/份数）
  const conn = normalizeConfig({ ...out, password: 'x', backupPassword: '' });
  out.url = conn.url;
  out.dir = conn.dir;
  out.keep = conn.keep;
  return out;
}
