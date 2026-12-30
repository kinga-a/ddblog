import { CONFIG } from '../../config.js';
import { escapeHtml as esc } from '../../render/markdown.js';
import { adminLayout } from './layout.js';
import { json, redirect, flashNotice, html, MSG } from './shared.js';
import { exportBackup, importBackup, isBackupKey, backupFileName } from '../../backup.js';
import { gzipBytes, gunzipBytes, isGzip } from '../../backup-gzip.js';
import { encryptBackup, decryptBackup, isEncryptedBackup } from '../../backup-crypto.js';
import { normalizeConfig, listBackups, putBackup, getBackup, deleteBackup, testConnection } from '../../webdav.js';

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

  const cfg = await loadWebdavConfig(db);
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
        '<button class="btn sm danger" type="submit">删除</button></form>' +
        '</div></li>'
      );
    })
    .join('');

  const body = `${flashNotice(ctx)}
  <div class="page-head"><h1>备份恢复</h1></div>

  <div class="card">
    <h3 class="card__title">整体备份</h3>
    <p class="card__intro">导出站点数据为 JSON 文件，可用于迁移或灾难恢复。</p>
    <div class="backup-stats">${stats}</div>
    <form method="post" action="/admin/backup?export=1" data-download>
      <div class="row">
        <div class="item"><label>加密密码（可选）</label><input type="password" name="password" autocomplete="new-password" placeholder="至少 6 位；留空导出未加密 JSON"></div>
      </div>
      <div class="item"><label class="check-inline"><input type="checkbox" name="compress" value="1" checked> gzip 压缩（推荐，备份更小、导入更快）</label></div>
      <div class="form-actions form-actions--start">
        <button class="btn primary" type="submit">下载备份文件</button>
      </div>
      <p class="hint">填写密码会导出 AES-256-GCM 加密备份，恢复时需要同一密码。包含文章正文、页面、分类、标签、评论、索引、站点配置与用户；不含附件二进制、会话、密码哈希、2FA 密钥与 WebDAV 密码。恢复后凭据沿用本机；换机恢复时，本地可运行 <code>node --experimental-sqlite scripts/reset-password.mjs --user admin</code>，Edge 部署请在环境中设置 <code>ADMIN_RESET_TOKEN</code> 后访问 <code>/admin/reset</code> 重置密码。</p>
    </form>
  </div>

  <div class="card backup-danger">
    <div class="backup-danger__head">
      <span class="backup-danger__icon" aria-hidden="true"><i class="fa fa-exclamation-triangle"></i></span>
      <div>
        <h3 class="card__title">从文件恢复</h3>
        <p class="card__intro">恢复会覆盖同名数据；选择「覆盖」时影响范围更大，请确认备份文件正确。</p>
      </div>
    </div>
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
      <div class="backup-danger__confirm">
        <label class="check-inline"><input type="checkbox" name="confirm" value="1" required> 我已知晓恢复会修改现有数据</label>
      </div>
      <div class="form-actions form-actions--start">
        <button class="btn danger backup-danger__submit" type="submit">开始恢复</button>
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
    <p class="card__intro">重建文章索引，清理删除/恢复中断后留下的幽灵条目；只重建 idx:posts，不会删除正文。</p>
    <form method="post" action="/admin/backup" data-confirm="将扫描所有正文并重建文章索引，确定继续？">
      <input type="hidden" name="op" value="rebuild-index">
      <button class="btn" type="submit">重建文章索引</button>
    </form>
    <p class="hint">文章较多时可能需要几秒，请勿重复提交。评论索引和分类计数不在本次重建范围内。</p>
  </div>

  <div class="card">
    <h3 class="card__title">WebDAV 备份</h3>
    <p class="card__intro">支持 Nextcloud、坚果云、群晖、Alist 等 WebDAV 服务，备份以 JSON 文件存放在指定目录，可选用备份密码加密。</p>
    <form method="post" action="/admin/backup">
      <div class="row">
        <div class="item"><label>WebDAV 地址</label><input type="url" name="url" value="${esc(cfg ? cfg.url : '')}" placeholder="https://dav.example.com/remote.php/dav/files/user" required></div>
        <div class="item"><label>用户名</label><input type="text" name="username" value="${esc(cfg ? cfg.username : '')}" autocomplete="username"></div>
        <div class="item"><label>密码 / 应用密码</label><input type="password" name="password" value="" placeholder="${cfg && cfg.password ? '已保存，留空保持不变' : '输入密码'}" autocomplete="current-password"></div>
      </div>
      <div class="row">
        <div class="item"><label>远程目录</label><input type="text" name="dir" value="${esc(cfg ? cfg.dir : 'backups/5iblog')}" placeholder="backups/5iblog"></div>
        <div class="item"><label>保留份数</label><input type="number" name="keep" min="1" max="50" value="${cfg ? cfg.keep : 10}"></div>
      </div>
      <div class="row">
        <div class="item"><label>备份加密密码（可选）</label><input type="password" name="backupPassword" value="" autocomplete="new-password" placeholder="${cfg && cfg.backupPassword ? '已保存，留空保持不变' : '留空则保存明文备份'}"></div>
      </div>
      <div class="form-actions form-actions--start">
        <button class="btn primary" type="submit" name="op" value="webdav-save">保存配置</button>
        <button class="btn" type="submit" name="op" value="webdav-test">测试连接</button>
        <button class="btn" type="submit" name="op" value="webdav-put" ${cfg ? '' : 'disabled'}>立即备份到 WebDAV</button>
      </div>
      ${cfg ? '' : '<p class="hint">先保存配置，才能一键备份或从 WebDAV 恢复。</p>'}
    </form>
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
      return done(`已恢复 ${written} 项数据`);
    }

    if (op === 'rebuild-index') {
      const count = await db.rebuildContentIndex();
      return done(`文章索引已重建，共 ${count} 条`);
    }

    if (op === 'webdav-save') {
      await db.setOption('backup:webdav', configFromForm(form, prev));
      return done('WebDAV 配置已保存');
    }

    if (op === 'webdav-test') {
      const result = await testConnection(configFromForm(form, prev));
      return done(result && result.created ? '连接成功，已自动创建备份目录' : '连接成功，目录可访问');
    }

    if (op === 'webdav-put') {
      const cfg = configFromForm(form, prev);
      await db.setOption('backup:webdav', cfg);
      const backup = await exportBackup(db, {
        title: ctx.options.title,
        description: ctx.options.description,
        primaryUrl: ctx.siteUrl,
      });
      const name = backupFileName();
      const payload = cfg.backupPassword ? await encryptBackup(backup, cfg.backupPassword) : backup;
      await putBackup(cfg, name, JSON.stringify(payload));
      // 只保留最近 keep 份，清理失败不影响本次备份
      try {
        const files = await listBackups(cfg);
        for (const f of files.slice(cfg.keep)) await deleteBackup(cfg, f.name);
      } catch {
        // ignore
      }
      return done(`已备份到 WebDAV：${name}`);
    }

    if (op === 'webdav-restore') {
      const cfg = await loadWebdavConfig(db);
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
      return done(`已从 ${name} 恢复 ${written} 项数据`);
    }

    if (op === 'webdav-delete') {
      const cfg = await loadWebdavConfig(db);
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


async function loadWebdavConfig(db) {
  const raw = await db.getOption('backup:webdav');
  if (!raw) return null;
  try {
    return normalizeConfig(raw);
  } catch {
    return null;
  }
}

function configFromForm(form, prev) {
  const password = String(form.get('password') || '');
  const backupPassword = String(form.get('backupPassword') || '');
  return normalizeConfig({
    url: form.get('url'),
    username: form.get('username'),
    password: password || (prev && prev.password) || '',
    backupPassword: backupPassword || (prev && prev.backupPassword) || '',
    dir: form.get('dir'),
    keep: form.get('keep'),
  });
}
