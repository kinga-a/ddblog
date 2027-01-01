import { securityPage } from './admin/security.js';
import { backupPage, backupAction } from './admin/backup.js';
import { settingsPage, saveSettings } from './admin/settings.js';
import { notificationsPage, notificationAction } from './admin/notifications.js';
import { postsList, pagesList, pageOrderAction, postEditor, savePost, deletePost } from './admin/content.js';
import { loginSuccess, loginPage, doLogin, completeTotpLogin, startPasswordLogin } from './admin/auth.js';
import { adminLayout } from './admin/layout.js';
import { MSG, hashKey, clientIp, loginThrottleKeys, throttleExpired, checkLoginLocked, bumpThrottle, recordLoginFailure, clearLoginFailures, redirect, json, flashNotice, LOGIN_MAX_ATTEMPTS, LOGIN_LOCK_MS, LOGIN_WINDOW_MS, CAPTCHA_RATE_WINDOW_MS, CAPTCHA_RATE_MAX, CAPTCHA_RATE, PENDING_TOTP_TTL_MS, LOGIN_USER_MAX_ATTEMPTS, html, ADMIN_LIST_PAGE_SIZE, ADMIN_COMMENT_PAGE_SIZE, ADMIN_ATTACHMENT_PAGE_SIZE } from './admin/shared.js';
/**
 * 后台管理 —— /admin
 * 包含：登录（密码 + TOTP 两步验证）、仪表盘、文章/页面管理、
 *       分类/标签、评论管理、附件上传（Blob）、站点与主题设置、安全设置（TOTP）
 */
import { verifyPassword, hashPassword, randomHex, passwordNeedsUpgrade } from '../auth/password.js';
import { createCaptcha, verifyCaptcha, CAPTCHA_AFTER_FAILURES } from '../auth/captcha.js';
import { currentUser, sessionCookie, clearSessionCookie, sameOrigin } from '../auth/session.js';
import { CONFIG } from '../config.js';
import { escapeHtml as esc, plainExcerpt, renderMarkdown } from '../render/markdown.js';
import { avatarUrl } from '../render/html.js';
import { generateTotpSecret, verifyTotp, verifyTotpCounter, otpauthUri, totpQrSvg } from '../auth/totp.js';
import { BLOG_DEFAULTS, normalizeBirthday } from '../render/theme-defaults.js';
import { clearWeatherCache } from '../weather.js';
import {
  readSecurityConfig,
  resolveClientIp,
  listSecurityEvents,
  clearSecurityEvents,
} from '../security.js';
import {
  mcpClientExample,
  loadMcpServers,
  saveMcpServers,
  mcpTokenFields,
  sha256Hex,
  normalizeMcpPermissions,
} from '../mcp.js';
import { exportBackup, importBackup, isBackupKey, backupFileName } from '../backup.js';
import { gzipBytes, gunzipBytes, isGzip } from '../backup-gzip.js';
import { encryptBackup, decryptBackup, isEncryptedBackup } from '../backup-crypto.js';
import { scheduleNotification } from '../notifications.js';
import {
  normalizeConfig,
  listBackups,
  putBackup,
  getBackup,
  deleteBackup,
  testConnection,
} from '../webdav.js';

/**
 * 登录失败限流 —— 按「IP」和「用户名」两个维度分别计数。
 * 连续失败达到阈值后锁定一段时间，防止在线爆破；
 * 达到验证码阈值后，登录页开始要求图形验证码。
 */
/** 验证码刷新限流：同一 IP 10 秒最多 20 次，防止匿名刷接口消耗 CPU/KV */
/** 密码通过后进入 TOTP 二次验证的待办会话有效期 */
/** 上传文件大小上限（默认按平台请求体 1MB 留出 multipart 余量；本地可用 MAX_UPLOAD_BYTES 放宽） */
const MAX_UPLOAD_BYTES =
  Number(globalThis.process?.env?.MAX_UPLOAD_BYTES) || 950 * 1024;
const MIN_PASSWORD_LENGTH = 8;

/** 用户名维度阈值更高，防止攻击者换 IP 分布式爆破；同时避免轻易被反向锁定 */









/** 302 重定向；query 合并到 URL 查询参数 */

/** 登录成功：建会话、记录最后登录时间、下发 Cookie */

const ADMIN_POST_ROUTES = new Map([
  ['post', savePost],
  ['delete', deletePost],
  ['page-order', pageOrderAction],
  ['meta', saveMeta],
  ['meta-delete', deleteMeta],
  ['comment', commentAction],
  ['comment-moderation', commentModerationAction],
  ['upload', uploadFile],
  ['upload-image', uploadImageJson],
  ['preview', previewMarkdownAction],
  ['settings', saveSettings],
  ['notifications', notificationAction],
  ['backup', backupAction],
  ['trash', trashAction],
  ['security', securityAction],
]);

const ADMIN_GET_ROUTES = new Map([
  ['', dashboard],
  ['posts', postsList],
  ['post', (ctx) => postEditor(ctx, 'post')],
  ['pages', pagesList],
  ['page', (ctx) => postEditor(ctx, 'page')],
  ['metas', metasPage],
  ['comments', commentsPage],
  ['uploads', uploadsPage],
  ['settings', settingsPage],
  ['notifications', notificationsPage],
  ['backup', backupPage],
  ['trash', trashPage],
  ['security', securityPage],
]);

export async function handleAdmin(ctx) {
  const { db, request, url, path } = ctx;
  const sub = path.slice('/admin'.length).replace(/^\/+|\/+$/g, '') || '';

  // ---- 未安装 ----
  if (!(await db.isInstalled())) {
    return redirect(url, '/install');
  }

  // ---- 图形验证码（登录失败后刷新） ----
  if (sub === 'captcha' && request.method === 'GET') {
    const ip = resolveClientIp(request, readSecurityConfig(ctx.env)) || 'unknown';
    const now = Date.now();
    const rec = CAPTCHA_RATE.get(ip);
    if (rec && now - rec.at < CAPTCHA_RATE_WINDOW_MS && rec.count >= CAPTCHA_RATE_MAX) {
      return json({ ok: 0, msg: '请求过于频繁，请稍后再试' }, 429);
    }
    if (!rec || now - rec.at >= CAPTCHA_RATE_WINDOW_MS) CAPTCHA_RATE.set(ip, { count: 1, at: now });
    else rec.count += 1;
    if (CAPTCHA_RATE.size > 2000) {
      for (const [key, value] of CAPTCHA_RATE) {
        if (now - value.at > CAPTCHA_RATE_WINDOW_MS) CAPTCHA_RATE.delete(key);
      }
    }
    const captcha = await createCaptcha(ctx.env, db);
    return new Response(JSON.stringify({ ok: 1, svg: captcha.svg, token: captcha.token }), {
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
      },
    });
  }

  // ---- 登录/登出 ----
  if (sub === 'login') {
    if (request.method === 'POST') {
      // 登录同样校验同源：防止第三方站点诱导用户以攻击者账号登录（login CSRF）
      if (!sameOrigin(request)) return json({ ok: 0, msg: '非法来源' }, 403);
      return doLogin(ctx);
    }
    const throttle = await checkLoginLocked(db, request, '', ctx.env);
    const captcha =
      throttle.ipCount >= CAPTCHA_AFTER_FAILURES ? await createCaptcha(ctx.env, db) : null;
    return loginPage(ctx, { captcha });
  }
  if (sub === 'logout') {
    const auth = await currentUser(db, request);
    if (auth) await db.deleteSession(auth.token);
    return new Response(null, { status: 302, headers: { Location: '/admin/login', 'Set-Cookie': clearSessionCookie() } });
  }

  // ---- 以下均需登录 ----
  const auth = await currentUser(db, request);
  if (!auth) {
    return redirect(url, '/admin/login');
  }
  const user = auth.user;
  ctx.user = user;

  if (request.method === 'POST') {
    if (!sameOrigin(request)) return json({ ok: 0, msg: '非法来源' }, 403);
    const handler = ADMIN_POST_ROUTES.get(sub);
    if (handler) return handler(ctx);
  }

  const view = ADMIN_GET_ROUTES.get(sub);
  if (view) return view(ctx);
  return redirect(url, '/admin');
}

/* ==================== 登录 ==================== */



/** 第二步：校验 TOTP 动态码 */

/** 第一步：用户名 + 密码（失败限流，成功后按需进入 TOTP） */

/* ==================== 布局 ==================== */




/* ==================== 仪表盘 ==================== */

async function dashboard(ctx) {
  const { db, user } = ctx;
  const [posts, pages, attachments, comments, waiting, cats, tags] = await Promise.all([
    db.listContentsIndex({ type: 'post', pageSize: 1, allStatus: true }),
    db.listContentsIndex({ type: 'page', pageSize: 1, allStatus: true }),
    db.listContentsIndex({ type: 'attachment', pageSize: 1, allStatus: true }),
    db.listAllComments({ pageSize: 1 }),
    db.listAllComments({ status: 'waiting', pageSize: 1 }),
    db.listMetas('category'),
    db.listMetas('tag'),
  ]);

  const [recentPosts, hotPosts, recentComments, waitingComments] = await Promise.all([
    db.listContentsIndex({ type: 'post', pageSize: 5, allStatus: true }),
    db.listContentsIndex({ type: 'post', pageSize: 5, order: 'views' }),
    db.listAllComments({ pageSize: 5 }),
    db.listAllComments({ status: 'waiting', pageSize: 5 }),
  ]);

  const cids = [...new Set([...recentPosts.items, ...hotPosts.items].map((p) => p.cid))];
  const statsMap = cids.length ? await db.getStatsBatch(cids) : new Map();
  const [viewTotal, agreeTotal, mcpServers] = await Promise.all([
    db.sumStat('views'),
    db.sumStat('agree'),
    loadMcpServers(db),
  ]);
  const mcpEnabledCount = mcpServers.filter((server) => server.enabled !== false).length;

  const birthday = normalizeBirthday(ctx.options.blog?.JBirthDay);
  const runDays = birthday ? Math.max(0, Math.floor((Date.now() - new Date(birthday).getTime()) / 86400000)) : 0;
  const fmt = (ts) => new Date(ts * 1000).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
  const statusBadge = (status) =>
    status === 'publish'
      ? '<span class="badge green">公开</span>'
      : status === 'hidden'
        ? '<span class="badge yellow">隐藏</span>'
        : `<span class="badge">${esc(status)}</span>`;
  const commentBadge = (status) =>
    status === 'approved'
      ? '<span class="badge green">已通过</span>'
      : status === 'waiting'
        ? '<span class="badge yellow">待审核</span>'
        : `<span class="badge">${esc(status)}</span>`;
  const editUrl = (p) => (p.type === 'page' ? `/admin/page?cid=${p.cid}` : `/admin/post?cid=${p.cid}`);
  const viewsOf = (p) => statsMap.get(p.cid)?.views || 0;
  const empty = (text) => `<p class="dash-empty">${text}</p>`;

  const statCard = (href, icon, label, num, meta) => `<a class="stat" href="${href}">
      <div class="stat__top"><span class="stat__icon"><i class="fa ${icon}" aria-hidden="true"></i></span><span class="stat__label">${label}</span></div>
      <div class="num">${num}</div>
      <div class="stat__meta">${meta}</div>
    </a>`;

  const recentPostRows = recentPosts.items
    .map(
      (p) => `<li class="dash-list__item">
      <div class="dash-list__body">
        <a class="dash-list__title" href="${editUrl(p)}">${esc(p.title)}</a>
        <div class="dash-list__meta">${statusBadge(p.status)}<span>${p.commentsNum || 0} 评论</span><span>${viewsOf(p)} 阅读</span></div>
      </div>
      <time class="dash-list__time">${fmt(p.created)}</time>
    </li>`
    )
    .join('');

  const hotRows = hotPosts.items
    .map(
      (p, i) => `<li class="dash-hot">
      <i class="dash-hot__rank">${i + 1}</i>
      <a class="dash-hot__title" href="${editUrl(p)}">${esc(p.title)}</a>
      <span class="dash-hot__views">${viewsOf(p)} 阅读</span>
    </li>`
    )
    .join('');

  const commentRow = (c) => `<li class="dash-list__item">
      <div class="dash-list__body">
        <div class="dash-list__meta"><strong>${esc(c.author)}</strong><span>评论于</span><a href="/archives/${c.cid}/#comment-${c.coid}" target="_blank">文章 #${c.cid}</a>${commentBadge(c.status)}</div>
        <a class="dash-quote" href="/archives/${c.cid}/#comment-${c.coid}" target="_blank">${esc(plainExcerpt(c.text, 70))}</a>
      </div>
      <time class="dash-list__time">${fmt(c.created)}</time>
    </li>`;

  const waitingRows = waitingComments.items
    .map(
      (c) => `<li class="dash-list__item">
      <div class="dash-list__body">
        <div class="dash-list__meta"><strong>${esc(c.author)}</strong><a href="/archives/${c.cid}/#comment-${c.coid}" target="_blank">文章 #${c.cid}</a></div>
        <p class="dash-quote">${esc(plainExcerpt(c.text, 90))}</p>
      </div>
      <div class="dash-actions">
        <form method="post" action="/admin/comment"><input type="hidden" name="op" value="approve"><input type="hidden" name="coid" value="${c.coid}"><button class="btn mini" type="submit">通过</button></form>
        <form method="post" action="/admin/comment" data-confirm="删除这条评论？"><input type="hidden" name="op" value="delete"><input type="hidden" name="coid" value="${c.coid}"><button class="btn mini danger-ghost" type="submit">删除</button></form>
      </div>
    </li>`
    )
    .join('');

  const maxCat = Math.max(1, ...cats.map((c) => c.count || 0));
  const catBars = cats
    .map(
      (c) => `<div class="dash-bar">
      <span class="dash-bar__name">${esc(c.name)}</span>
      <span class="dash-bar__track"><i style="width:${Math.round(((c.count || 0) / maxCat) * 100)}%"></i></span>
      <span class="dash-bar__num">${c.count || 0}</span>
    </div>`
    )
    .join('');

  const storageLabel = ctx.db.storageMode === 'sqlite'
    ? 'SQLite'
    : ctx.db.storageMode === 'postgres'
      ? 'PostgreSQL'
      : 'KV + Blob';
  const runtimeLabel = ctx.db.storageMode === 'kv' ? 'EdgeOne 边缘函数' : '持久化数据库';
  const overview = `<dl class="dash-overview">
      <div><dt>站点主题</dt><dd>5iblog</dd></div>
      <div><dt>程序版本</dt><dd>v${CONFIG.VERSION}</dd></div>
      <div><dt>建站时长</dt><dd>${runDays} 天</dd></div>
      <div><dt>两步验证</dt><dd>${user.totpEnabled ? '<span class="badge green">已开启</span>' : '<span class="badge yellow">未开启</span>'}</dd></div>
      <div><dt>MCP 服务</dt><dd>${mcpEnabledCount ? `<span class="badge green">${mcpEnabledCount} 个已开启</span>` : '<span class="badge yellow">未开启</span>'}</dd></div>
      <div><dt>存储后端</dt><dd><span class="badge ${ctx.db.storageMode === 'kv' ? 'green' : 'yellow'}">${storageLabel}</span></dd></div>
      <div><dt>运行环境</dt><dd>${runtimeLabel}</dd></div>
      <div><dt>项目仓库</dt><dd><a class="dash-repo" href="https://github.com/kinga-a/ddblog" target="_blank" rel="noopener"><i class="fa fa-github" aria-hidden="true"></i> kinga-a/ddblog</a></dd></div>
    </dl>`;

  const body = `${MSG(ctx)}
  <div class="dash-hero">
    <div class="dash-hero__main">
      <h1>欢迎回来，${esc(user.screenName || user.name)}</h1>
      <p>${esc(ctx.options.title)} · 已运行 ${runDays} 天 · 今天是 ${new Date().toLocaleDateString('zh-CN')}</p>
    </div>
    <div class="dash-hero__actions">
      <a class="btn primary" href="/admin/post?type=post"><i class="fa fa-pencil" aria-hidden="true"></i> 写文章</a>
      <a class="btn" href="/admin/settings"><i class="fa fa-cog" aria-hidden="true"></i> 站点设置</a>
      <a class="btn" href="/" target="_blank"><i class="fa fa-external-link" aria-hidden="true"></i> 查看站点</a>
    </div>
  </div>

  <div class="dash-stats">
    ${statCard('/admin/posts', 'fa-file-text', '文章', posts.total, '公开内容总数')}
    ${statCard('/admin/pages', 'fa-files-o', '页面', pages.total, '独立页面')}
    ${statCard('/admin/comments', 'fa-comments', '评论', comments.total, `待审核 ${waiting.total} 条`)}
    ${statCard('/admin/uploads', 'fa-image', '附件', attachments.total, '图片与文件')}
    ${statCard('/admin/metas', 'fa-folder', '分类', cats.length, '内容分类')}
    ${statCard('/admin/metas', 'fa-tags', '标签', tags.length, '内容标签')}
    ${statCard('/admin/posts', 'fa-eye', '总阅读', viewTotal, '全站累计')}
    ${statCard('/admin/posts', 'fa-thumbs-up', '总点赞', agreeTotal, '全站累计')}
  </div>

  <div class="card dash-quickbar">
    <div class="dash-card__head"><h3>快捷操作</h3><span class="dash-more">常用入口</span></div>
    <div class="dash-quick">
      <a class="dash-quick__item" href="/admin/post?type=post"><i class="fa fa-pencil" aria-hidden="true"></i><span>撰写文章</span></a>
      <a class="dash-quick__item" href="/admin/page"><i class="fa fa-plus" aria-hidden="true"></i><span>创建页面</span></a>
      <a class="dash-quick__item" href="/admin/metas"><i class="fa fa-folder" aria-hidden="true"></i><span>分类标签</span></a>
      <a class="dash-quick__item" href="/admin/comments"><i class="fa fa-comments" aria-hidden="true"></i><span>评论管理</span>${waiting.total ? `<em>${waiting.total}</em>` : ''}</a>
      <a class="dash-quick__item" href="/admin/uploads"><i class="fa fa-upload" aria-hidden="true"></i><span>上传附件</span></a>
      <a class="dash-quick__item" href="/admin/security"><i class="fa fa-shield" aria-hidden="true"></i><span>安全设置</span></a>
    </div>
  </div>

  <div class="dash-grid">
    <div class="dash-col-8">
      <div class="card dash-card">
        <div class="dash-card__head"><h3>最近文章</h3><a class="dash-more" href="/admin/posts">查看全部 →</a></div>
        ${recentPosts.items.length ? `<ul class="dash-list">${recentPostRows}</ul>` : empty('还没有文章，去写第一篇吧。')}
      </div>
    </div>
    <div class="dash-col-4">
      <div class="card dash-card">
        <div class="dash-card__head"><h3>站点概览</h3></div>
        ${overview}
      </div>
    </div>

    <div class="dash-col-6">
      <div class="card dash-card">
        <div class="dash-card__head"><h3>待审核评论 ${waiting.total ? `<span class="badge yellow">${waiting.total}</span>` : ''}</h3><a class="dash-more" href="/admin/comments">全部 →</a></div>
        ${waitingComments.items.length ? `<ul class="dash-list">${waitingRows}</ul>` : empty('没有待审核评论，很好。')}
        ${waitingComments.items.length ? `<div class="dash-card__foot">待审 ${waiting.total} 条 · 通过或删除后自动从列表移除</div>` : ''}
      </div>
    </div>
    <div class="dash-col-6">
      <div class="card dash-card">
        <div class="dash-card__head"><h3>热门文章</h3><a class="dash-more" href="/admin/posts">全部 →</a></div>
        ${hotPosts.items.length ? `<ol class="dash-hot-list">${hotRows}</ol>` : empty('暂无阅读数据。')}
      </div>
    </div>

    <div class="dash-col-6">
      <div class="card dash-card">
        <div class="dash-card__head"><h3>最新评论</h3><a class="dash-more" href="/admin/comments">全部 →</a></div>
        ${recentComments.items.length ? `<ul class="dash-list">${recentComments.items.map(commentRow).join('')}</ul>` : empty('还没有评论。')}
      </div>
    </div>
    <div class="dash-col-6">
      <div class="card dash-card">
        <div class="dash-card__head"><h3>分类分布</h3><a class="dash-more" href="/admin/metas">管理 →</a></div>
        ${cats.length ? `<div class="dash-bars">${catBars}</div>` : empty('还没有分类。')}
      </div>
    </div>
  </div>`;
  return html(adminLayout(ctx, { title: '仪表盘', active: '', body }));
}

/* ==================== 文章/页面 ==================== */



/** 页面排序：按当前顺序上下移动，保存时统一归一化为 1..n */


/** 标签输入框初始值：按文章 tags 的顺序取名称（缺失的 meta 渲染为空） */

/** 分类复选框列表 */


/** 解析逗号分隔的标签名，按需创建，返回 mid 列表 */

/** 合并自定义字段：表单提供则覆盖，留空则删除 */



/* ==================== 分类/标签 ==================== */

async function metasPage(ctx) {
  const { db } = ctx;
  const cats = await db.listMetas('category');
  const tags = await db.listMetas('tag');
  const metaTable = (list, type) => `<table><thead><tr><th scope="col">名称</th><th scope="col">缩略名</th><th scope="col">文章数</th><th class="col-act col-actions" scope="col">操作</th></tr></thead><tbody>
    ${list.map((m) => `<tr>
      <td class="cell-strong" data-label="名称">${esc(m.name)}</td><td data-label="缩略名"><code>${esc(m.slug)}</code></td><td data-label="文章数">${m.count}</td>
      <td class="col-actions">
        <div class="meta-ops">
          <form method="post" action="/admin/meta">
            <input type="hidden" name="mid" value="${m.mid}">
            <input type="hidden" name="type" value="${type}">
            <input class="meta-input" type="text" name="name" value="${esc(m.name)}" aria-label="${type === 'tag' ? '标签名称' : '分类名称'}">
            <button class="btn sm" type="submit">改名</button>
          </form>
          <form method="post" action="/admin/meta-delete" data-confirm="确定删除？文章将解除关联">
            <input type="hidden" name="mid" value="${m.mid}">
            <button class="btn sm danger-ghost" type="submit">删除</button>
          </form>
        </div>
      </td>
    </tr>`).join('') || `<tr><td colspan="4" class="empty-cell">暂无</td></tr>`}
  </tbody></table>`;

  const body = `${MSG(ctx)}
  <h1>分类 / 标签</h1>
  <div class="metas">
    <section class="card">
      <div class="metas__head">
        <h2>新建</h2>
        <button class="btn sm primary" type="submit" form="meta-create-form"><i class="fa fa-plus" aria-hidden="true"></i>创建</button>
      </div>
      <div class="metas__body">
        <form id="meta-create-form" class="meta-create" method="post" action="/admin/meta">
          <div class="item"><label>类型</label><select name="type"><option value="category">分类</option><option value="tag">标签</option></select></div>
          <div class="item"><label>名称</label><input type="text" name="name" required></div>
          <div class="item"><label>缩略名（可选）</label><input type="text" name="slug"></div>
        </form>
      </div>
    </section>
    <section class="card tabs-card">
      <input class="tabs-radio" type="radio" name="metas-tab" id="metas-tab-cat" checked>
      <input class="tabs-radio" type="radio" name="metas-tab" id="metas-tab-tag">
      <div class="tabs-bar">
        <label class="tabs-tab" for="metas-tab-cat">分类<span class="metas__count">${cats.length}</span></label>
        <label class="tabs-tab" for="metas-tab-tag">标签<span class="metas__count">${tags.length}</span></label>
      </div>
      <section class="tab-panel tab-panel--cat"><div class="metas__scroll">${metaTable(cats, 'category')}</div></section>
      <section class="tab-panel tab-panel--tag"><div class="metas__scroll">${metaTable(tags, 'tag')}</div></section>
    </section>
  </div>`;
  return html(adminLayout(ctx, { title: '分类标签', active: 'metas', body }));
}

async function saveMeta(ctx) {
  const { db, url } = ctx;
  const form = await ctx.request.formData();
  const mid = parseInt(form.get('mid') || '0', 10);
  const name = String(form.get('name') || '').trim();
  const type = form.get('type') === 'tag' ? 'tag' : 'category';
  if (!name || name.length > 60 || /[<>"'`\u0000-\u001f]/.test(name)) {
    return redirect(url, '/admin/metas', { msg: 'err' });
  }
  if (mid) {
    await db.updateMeta(mid, { name });
  } else {
    let slug = String(form.get('slug') || '').trim() || name;
    slug = slug.replace(/[^\p{L}\p{N}_-]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 60);
    if (!slug) return redirect(url, '/admin/metas', { msg: 'err' });
    await db.createMeta({ name, slug, type });
  }
  return redirect(url, '/admin/metas', { msg: 'saved' });
}

async function deleteMeta(ctx) {
  const { db, url } = ctx;
  const form = await ctx.request.formData();
  const mid = parseInt(form.get('mid') || '0', 10);
  if (mid) await db.trashMeta(mid, 'admin');
  return redirect(url, '/admin/metas', { msg: 'ok' });
}

/* ==================== 评论管理 ==================== */

async function commentsPage(ctx) {
  const { db, url } = ctx;
  const status = url.searchParams.get('status') || '';
  const page = parseInt(url.searchParams.get('page') || '1', 10);
  const list = await db.listAllComments({ status: status || undefined, page, pageSize: ADMIN_COMMENT_PAGE_SIZE });
  const totalPages = Math.max(1, list.pages || Math.ceil((list.total || 0) / ADMIN_COMMENT_PAGE_SIZE));
  const curPage = Math.max(1, list.page || page);
  const statusQuery = status ? `&status=${encodeURIComponent(status)}` : '';
  const tabs = `<div class="comments-tabs" role="tablist" aria-label="评论筛选">
    <a class="tabs-tab${!status ? ' is-active' : ''}" href="/admin/comments">全部</a>
    <a class="tabs-tab${status === 'approved' ? ' is-active' : ''}" href="/admin/comments?status=approved">已通过</a>
    <a class="tabs-tab${status === 'waiting' ? ' is-active' : ''}" href="/admin/comments?status=waiting">待审核</a>
  </div>`;
  const pager = totalPages > 1
    ? `<nav class="pager" aria-label="分页">
      <span class="pager__info">第 ${curPage} / ${totalPages} 页 · 共 ${list.total} 条</span>
      <div class="pager__ops">
        ${curPage > 1 ? `<a class="btn sm" href="?page=${curPage - 1}${statusQuery}"><i class="fa fa-angle-left" aria-hidden="true"></i>上一页</a>` : '<button class="btn sm" type="button" disabled><i class="fa fa-angle-left" aria-hidden="true"></i>上一页</button>'}
        ${curPage < totalPages ? `<a class="btn sm" href="?page=${curPage + 1}${statusQuery}">下一页<i class="fa fa-angle-right" aria-hidden="true"></i></a>` : '<button class="btn sm" type="button" disabled>下一页<i class="fa fa-angle-right" aria-hidden="true"></i></button>'}
      </div>
    </nav>`
    : '';
  const rows = list.items
    .map(
      (c) => `<tr>
    <td data-label="ID">${c.coid}</td>
    <td data-label="作者">${esc(c.author)}<br><span class="hint">${esc(c.mail)}</span></td>
    <td data-label="内容" class="col-excerpt">${esc(plainExcerpt(c.text, 80))}</td>
    <td data-label="文章"><a href="/archives/${c.cid}/#comment-${c.coid}" target="_blank">#${c.cid}</a></td>
    <td data-label="状态"><span class="badge ${c.status === 'approved' ? 'green' : 'yellow'}">${c.status === 'approved' ? '已通过' : '待审核'}</span></td>
    <td data-label="时间">${new Date(c.created * 1000).toLocaleString('zh-CN')}</td>
    <td data-label="操作" class="col-actions">
      <div class="row-actions">
        ${c.status === 'waiting' ? `<form method="post" action="/admin/comment"><input type="hidden" name="coid" value="${c.coid}"><input type="hidden" name="op" value="approve"><button class="btn sm" type="submit">通过</button></form>` : `<form method="post" action="/admin/comment"><input type="hidden" name="coid" value="${c.coid}"><input type="hidden" name="op" value="waiting"><button class="btn sm" type="submit">转为待审</button></form>`}
        <form method="post" action="/admin/comment" data-confirm="确定删除该评论？"><input type="hidden" name="coid" value="${c.coid}"><input type="hidden" name="op" value="delete"><button class="btn sm danger-ghost" type="submit">删除</button></form>
      </div>
    </td>
  </tr>`
    )
    .join('');
  const body = `${MSG(ctx)}
  <h1>评论管理（${list.total}）</h1>
  <div class="card comments-card">
    <div class="comments-card__head">
      ${tabs}
      <form method="post" action="/admin/comment-moderation" class="comments-moderation" title="开启后新评论需审核通过才会在前台显示，与站点设置里的「评论默认状态」同步">
        <span class="comments-moderation__label">评论审核</span>
        <span class="switch"><input type="hidden" name="moderation" value="off"><input type="checkbox" name="moderation" value="on" aria-label="评论审核" ${ctx.options.commentStatus === 'waiting' ? 'checked' : ''} onchange="this.form.submit()"><i class="switch__ui" aria-hidden="true"></i></span>
      </form>
    </div>
    <table><thead><tr><th scope="col">ID</th><th scope="col">作者</th><th scope="col">内容</th><th scope="col">文章</th><th scope="col">状态</th><th scope="col">时间</th><th class="col-actions" scope="col">操作</th></tr></thead>
    <tbody>${rows || '<tr><td colspan="7" class="empty-cell">暂无评论</td></tr>'}</tbody></table>
    ${pager}
  </div>`;
  return html(adminLayout(ctx, { title: '评论管理', active: 'comments', body }));
}

async function commentAction(ctx) {
  const { db, url } = ctx;
  const form = await ctx.request.formData();
  const coid = parseInt(form.get('coid') || '0', 10);
  const op = form.get('op');
  if (!coid) return redirect(url, '/admin/comments', { msg: 'err' });
  if (op === 'approve') await db.updateComment(coid, { status: 'approved' });
  else if (op === 'waiting') await db.updateComment(coid, { status: 'waiting' });
  else if (op === 'delete') await db.trashComment(coid, 'admin');
  return redirect(url, '/admin/comments', { msg: 'ok' });
}

/** 评论管理页的「评论审核」开关：与站点设置的 commentStatus 是同一选项 */
async function commentModerationAction(ctx) {
  const { db, url } = ctx;
  const form = await ctx.request.formData();
  // 开关组件按浏览器顺序提交 [off] 或 [off, on]，取最后一个为准
  const on = form.getAll('moderation').pop() === 'on';
  await db.setOption('commentStatus', on ? 'waiting' : 'approved');
  return redirect(url, '/admin/comments', { msg: 'ok' });
}

/* ==================== 附件 ==================== */

async function uploadsPage(ctx) {
  const { db } = ctx;
  const files = (await db.listContentsIndex({ type: 'attachment', pageSize: ADMIN_ATTACHMENT_PAGE_SIZE, allStatus: true })).items;
  const rows = files
    .map(
      (f) => `<tr>
    <td data-label="ID">${f.cid}</td>
    <td data-label="类型">${f.attCt || f.fields?.contentType || 'file'}</td>
    <td data-label="文件名"><a href="/upload/${encodeURIComponent(f.slug)}" target="_blank">${esc(f.slug)}</a></td>
    <td data-label="大小">${(((f.attSize ?? f.fields?.size) || 0) / 1024).toFixed(1)} KB</td>
    <td data-label="时间">${new Date(f.created * 1000).toLocaleString('zh-CN')}</td>
    <td data-label="地址"><code>/upload/${esc(f.slug)}</code></td>
    <td data-label="操作" class="col-actions">
      <div class="row-actions">
        <form method="post" action="/admin/delete" data-confirm="删除附件？">
          <input type="hidden" name="cid" value="${f.cid}">
          <button class="btn sm danger-ghost" type="submit">删除</button>
        </form>
      </div>
    </td>
  </tr>`
    )
    .join('');
  const body = `${MSG(ctx)}
  <h1>附件管理（${files.length}）</h1>
  <div class="card">
    <form class="upload-bar" method="post" action="/admin/upload" enctype="multipart/form-data" data-compress-upload>
      <div class="item"><label>上传文件（存入 Blob 存储）</label><input type="file" name="file" required></div>
      <button class="btn primary upload-bar__btn" type="submit"><i class="fa fa-upload" aria-hidden="true"></i>上传</button>
    </form>
    <table><thead><tr><th scope="col">ID</th><th scope="col">类型</th><th scope="col">文件名</th><th scope="col">大小</th><th scope="col">时间</th><th scope="col">引用地址</th><th class="col-actions" scope="col">操作</th></tr></thead>
    <tbody>${rows || '<tr><td colspan="7">暂无附件</td></tr>'}</tbody></table>
    <p class="hint">Markdown 中引用：<code>![图片](/upload/xxx.png)</code></p>
  </div>`;
  return html(adminLayout(ctx, { title: '附件管理', active: 'uploads', body }));
}

/** 上传落盘共用逻辑：校验（拒 SVG/HTML、大小上限）→ 存 Blob → 建附件记录。成功返回 { name }，失败返回 null */
async function storeUploadedFile(ctx, file) {
  const { db } = ctx;
  if (!file || typeof file === 'string') return null;
  const originalName = String(file.name || '');
  if (/\.(svg|html?|xhtml)$/i.test(originalName) || /svg|html|xhtml/i.test(file.type || '')) {
    // SVG/HTML 可在本站源下执行脚本，直接拒绝
    return null;
  }
  const name = `${Date.now().toString(36)}-${originalName.replace(/[^\w.\-]+/g, '_')}`;
  const buf = await file.arrayBuffer();
  if (buf.byteLength > MAX_UPLOAD_BYTES) return null;
  await db.blob.set(name, buf, file.type);
  await db.createContent({
    title: file.name,
    slug: name,
    type: 'attachment',
    text: '',
    authorId: ctx.user.uid,
    fields: { contentType: file.type, size: buf.byteLength },
  });
  return { name };
}

async function uploadFile(ctx) {
  const { url } = ctx;
  const form = await ctx.request.formData();
  const stored = await storeUploadedFile(ctx, form.get('file'));
  return redirect(url, '/admin/uploads', { msg: stored ? 'ok' : 'err' });
}

/** 编辑器图片上传（EasyMDE 粘贴/拖放/图片按钮）：同一套落盘逻辑，返回 JSON 地址 */
async function uploadImageJson(ctx) {
  const form = await ctx.request.formData();
  const stored = await storeUploadedFile(ctx, form.get('file'));
  if (!stored) return json({ ok: 0, msg: '上传失败' }, 400);
  return json({ ok: 1, url: `/upload/${encodeURIComponent(stored.name)}` });
}

/** 编辑器分屏预览：用站点自己的渲染器出 HTML，预览与发布效果一致（短代码、画廊等都认） */
async function previewMarkdownAction(ctx) {
  const form = await ctx.request.formData();
  const text = String(form.get('text') || '');
  return new Response(renderMarkdown(text), {
    headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

/* ==================== 站点设置 ==================== */

/** 开关型下拉（开启/关闭），统一后台设置项的输出结构 */
/**
 * 开关（原为「开启/关闭」下拉）：隐藏域先落 off、复选框再落 on，
 * 保存端按 form.entries() 顺序合并，后出现的值胜出，语义与旧下拉完全一致。
 */



/* ==================== 安全设置（TOTP） ==================== */


async function enableTotp(ctx, form) {
  const { db, url, user } = ctx;
  const secret = await db.getOption(`totpPending:${user.uid}`);
  const code = String(form.get('totp') || '');
  if (!secret || !(await verifyTotp(secret, code))) {
    return redirect(url, '/admin/security', { step: 'bind', msg: 'err' });
  }
  await db.updateUser(user.uid, { totpEnabled: true, totpSecret: secret, sessionVersion: (Number(user.sessionVersion) || 0) + 1 });
  await db.setOption(`totpPending:${user.uid}`, null);
  scheduleNotification(ctx, 'security_changed', { item: '开启两步验证' });
  return redirect(url, '/admin/security', { msg: 'saved' });
}

async function disableTotp(ctx, form) {
  const { db, url, user } = ctx;
  const code = String(form.get('totp') || '');
  if (!(await verifyTotp(user.totpSecret, code))) {
    return redirect(url, '/admin/security', { msg: 'err' });
  }
  await db.updateUser(user.uid, { totpEnabled: false, totpSecret: null, sessionVersion: (Number(user.sessionVersion) || 0) + 1 });
  scheduleNotification(ctx, 'security_changed', { item: '关闭两步验证' });
  return redirect(url, '/admin/security', { msg: 'ok' });
}

async function changePassword(ctx, form) {
  const { db, url, user } = ctx;
  const old = String(form.get('old') || '');
  const p1 = String(form.get('password') || '');
  const p2 = String(form.get('password2') || '');
  if (!(await verifyPassword(old, user.passwordHash)) || p1.length < MIN_PASSWORD_LENGTH || p1 !== p2) {
    return redirect(url, '/admin/security', { msg: 'err' });
  }
  const { hashPassword } = await import('../auth/password.js');
  const sessionVersion = (Number(user.sessionVersion) || 0) + 1;
  await db.updateUser(user.uid, { passwordHash: await hashPassword(p1), sessionVersion });
  scheduleNotification(ctx, 'security_changed', { item: '管理员密码' });
  return redirect(url, '/admin/login', { msg: 'relogin' });
}

const MCP_TOKEN_MIN_LENGTH = 24;
const isValidMcpToken = (token) => token.length >= MCP_TOKEN_MIN_LENGTH && new Set(token).size >= 8;
const newMcpToken = () => `mcp_${randomHex(24)}`;
const tokenTaken = async (servers, token, exceptId = '') => {
  const hash = await sha256Hex(token);
  return servers.some(
    (server) => server.id !== exceptId && (server.token === token || server.tokenHash === hash)
  );
};

/** 新令牌一次性展示：明文暂存 KV 10 分钟，URL 只带随机 id，页面读后即删 */
async function stashMcpReveal(db, token) {
  const id = randomHex(16);
  await db.kv.putJSON(`mcpreveal:${id}`, { token, exp: Date.now() + 10 * 60 * 1000 });
  return id;
}

function readMcpPermissions(form, fallback) {
  // 旧表单/脚本没有 perms_present：新增按全部权限兼容，编辑保留原权限。
  if (!form.has('perms_present')) return fallback;
  if (form.get('perm_mode') === 'all') return ['*'];
  return normalizeMcpPermissions(form.getAll('perms'));
}

async function addMcpServer(ctx, form) {
  const { db, url } = ctx;
  const servers = await loadMcpServers(db);
  const permissions = readMcpPermissions(form, ['*']);
  let token = String(form.get('token') || '').trim();
  if (!token) token = newMcpToken();
  if (!isValidMcpToken(token) || (await tokenTaken(servers, token))) {
    return redirect(url, '/admin/security', { msg: 'err' });
  }
  servers.push({
    id: `mcp_${randomHex(6)}`,
    name: String(form.get('name') || '').trim() || `MCP ${servers.length + 1}`,
    remark: String(form.get('remark') || '').trim(),
    permissions,
    ...(await mcpTokenFields(token)),
    enabled: form.getAll('enabled').pop() === 'on',
    createdAt: Math.floor(Date.now() / 1000),
  });
  await saveMcpServers(db, servers);
  scheduleNotification(ctx, 'security_changed', { item: `新增 MCP 令牌：${servers[servers.length - 1]?.name || ''}` });
  return redirect(url, '/admin/security', { msg: 'saved', reveal: await stashMcpReveal(db, token) });
}

async function updateMcpServer(ctx, form) {
  const { db, url } = ctx;
  const id = String(form.get('id') || '');
  const servers = await loadMcpServers(db);
  const index = servers.findIndex((server) => server.id === id);
  if (index < 0) return redirect(url, '/admin/security', { msg: 'err' });
  const current = servers[index];
  const formToken = String(form.get('token') || '').trim();
  const permissions = readMcpPermissions(
    form,
    normalizeMcpPermissions(current.permissions, { legacy: true })
  );
  let cred;
  if (formToken) {
    if (!isValidMcpToken(formToken) || (await tokenTaken(servers, formToken, id))) {
      return redirect(url, '/admin/security', { msg: 'err' });
    }
    cred = await mcpTokenFields(formToken);
  } else if (current.token) {
    // 没改令牌：把旧版明文顺手升级为哈希存储
    cred = await mcpTokenFields(current.token);
  } else {
    cred = {
      tokenHash: current.tokenHash,
      tokenHead: current.tokenHead,
      tokenTail: current.tokenTail,
      tokenLen: current.tokenLen,
    };
  }
  const { token: _legacyDrop, ...rest } = current;
  servers[index] = {
    ...rest,
    name: String(form.get('name') || '').trim() || current.name,
    remark: String(form.get('remark') || '').trim(),
    permissions,
    ...cred,
    enabled: form.getAll('enabled').pop() === 'on',
  };
  await saveMcpServers(db, servers);
  scheduleNotification(ctx, 'security_changed', { item: `更新 MCP 令牌：${servers[index]?.name || ''}` });
  return redirect(url, '/admin/security', { msg: 'saved' });
}

async function deleteMcpServer(ctx, form) {
  const { db, url } = ctx;
  const id = String(form.get('id') || '');
  const current = (await loadMcpServers(db)).find((server) => server.id === id);
  const servers = (await loadMcpServers(db)).filter((server) => server.id !== id);
  await saveMcpServers(db, servers);
  scheduleNotification(ctx, 'security_changed', { item: `删除 MCP 令牌：${current?.name || id}` });
  return redirect(url, '/admin/security', { msg: 'ok' });
}

async function generateMcpTokenFor(ctx, form) {
  const { db, url } = ctx;
  const id = String(form.get('id') || '');
  const servers = await loadMcpServers(db);
  const index = servers.findIndex((server) => server.id === id);
  if (index < 0) return redirect(url, '/admin/security', { msg: 'err' });
  let token = newMcpToken();
  while (await tokenTaken(servers, token)) token = newMcpToken();
  const { token: _legacyDrop, ...rest } = servers[index];
  servers[index] = { ...rest, ...(await mcpTokenFields(token)) };
  await saveMcpServers(db, servers);
  scheduleNotification(ctx, 'security_changed', { item: `重置 MCP 令牌：${servers[index]?.name || ''}` });
  return redirect(url, '/admin/security', { msg: 'token', reveal: await stashMcpReveal(db, token) });
}

/** 清空评论防护拦截记录 */
async function clearSecurityEventsAction(ctx) {
  await clearSecurityEvents(ctx.db);
  return redirect(ctx.url, '/admin/security', { msg: 'ok' });
}


/* ==================== 备份恢复 ==================== */

/** 备份页提示条：允许任意文本，统一转义后再输出 */

function formatBytes(n) {
  const num = Number(n) || 0;
  if (num < 1024) return `${num} B`;
  if (num < 1024 * 1024) return `${(num / 1024).toFixed(1)} KB`;
  return `${(num / 1024 / 1024).toFixed(2)} MB`;
}





/* ==================== 回收站 ==================== */

const TRASH_LABELS = {
  post: '文章',
  page: '页面',
  attachment: '附件',
  comment: '评论',
  category: '分类',
  tag: '标签',
};

async function trashPage(ctx) {
  const { db } = ctx;
  const items = await db.listTrash();

  const rows = items
    .map((it) => {
      const label = TRASH_LABELS[it.type] || it.type;
      const time = it.deletedAt ? new Date(it.deletedAt * 1000).toLocaleString('zh-CN') : '';
      const sub = `${time}${it.actor === 'mcp' ? ' · 来自 MCP' : ' · 后台删除'}`;
      return (
        '<li><div class="meta"><div class="name">[' + esc(label) + '] ' + esc(it.title || String(it.id)) + '</div>' +
        '<div class="sub">' + esc(sub) + '</div></div>' +
        '<div class="ops">' +
        '<form method="post" action="/admin/trash">' +
        '<input type="hidden" name="op" value="restore"><input type="hidden" name="key" value="' + esc(it.key) + '">' +
        '<button class="btn sm" type="submit">恢复</button></form>' +
        '<form method="post" action="/admin/trash" data-confirm="永久删除后不可恢复，确定？">' +
        '<input type="hidden" name="op" value="purge"><input type="hidden" name="key" value="' + esc(it.key) + '">' +
        '<button class="btn sm danger-ghost" type="submit">彻底删除</button></form>' +
        '</div></li>'
      );
    })
    .join('');

  const body = `${flashNotice(ctx)}
  <div class="page-head">
    <h1>回收站</h1>
    ${
      items.length
        ? `<div class="page-head__actions">
      <form method="post" action="/admin/trash" data-confirm="确定清空回收站？该操作不可恢复，附件文件也会被删除。">
        <input type="hidden" name="op" value="empty">
        <button class="btn danger-ghost" type="submit"><i class="fa fa-trash-o" aria-hidden="true"></i>清空回收站</button>
      </form>
    </div>`
        : ''
    }
  </div>
  <div class="card">
    <div class="mcp-head">
      <div>
        <h3 class="card__title">已删除内容</h3>
        <p class="card__intro">后台与 MCP 的删除会先进入回收站，可恢复或永久删除；清空回收站会同时删除附件文件。</p>
      </div>
      <span class="mcp-count">${items.length} 项</span>
    </div>
    ${items.length ? `<ul class="backup-files">${rows}</ul>` : '<p class="hint">回收站是空的。</p>'}
  </div>`;

  return html(adminLayout(ctx, { title: '回收站', active: 'trash', body }));
}

async function trashAction(ctx) {
  const { db, url } = ctx;
  const form = await ctx.request.formData();
  const op = String(form.get('op') || '');
  const key = String(form.get('key') || '');

  const fail = (message) => redirect(url, '/admin/trash', { err: String(message).slice(0, 120) });
  const done = (message) => redirect(url, '/admin/trash', { ok: String(message).slice(0, 120) });

  try {
    if (op === 'restore') {
      if (!key.startsWith('trash:')) return fail('无效的回收站条目');
      await db.restoreTrash(key);
      return done('已恢复');
    }
    if (op === 'purge') {
      if (!key.startsWith('trash:')) return fail('无效的回收站条目');
      await db.purgeTrash(key);
      return done('已彻底删除');
    }
    if (op === 'empty') {
      const n = await db.emptyTrash();
      return done(`已清空 ${n} 项`);
    }
    return redirect(url, '/admin/trash');
  } catch (e) {
    return fail(e && e.message ? e.message : '操作失败');
  }
}




async function securityAction(ctx) {
  const form = await ctx.request.formData();
  const handler = SECURITY_ACTIONS.get(form.get('op'));
  if (handler) return handler(ctx, form);
  return redirect(ctx.url, '/admin/security');
}

const SECURITY_ACTIONS = new Map([
  ['enable', enableTotp],
  ['disable', disableTotp],
  ['password', changePassword],
  ['mcp-add', addMcpServer],
  ['mcp-update', updateMcpServer],
  ['mcp-generate', generateMcpTokenFor],
  ['mcp-delete', deleteMcpServer],
  ['clear-security-events', clearSecurityEventsAction],
]);
