import { hashPassword } from '../../auth/password.js';
import { CONFIG } from '../../config.js';
import { escapeHtml as esc } from '../../render/markdown.js';
import { adminLayout } from './layout.js';
import { json, redirect, flashNotice, ADMIN_LIST_PAGE_SIZE, ADMIN_COMMENT_PAGE_SIZE, ADMIN_ATTACHMENT_PAGE_SIZE, html, MSG } from './shared.js';
import { scheduleNotification } from '../../notifications.js';

export async function postsList(ctx) {
  const { db, url } = ctx;
  const page = parseInt(url.searchParams.get('page') || '1', 10);
  const list = await db.listContentsIndex({ type: 'post', page, pageSize: ADMIN_LIST_PAGE_SIZE, allStatus: true });
  const rows = list.items
    .map(
      (p) => `<tr>
    <td data-label="ID">${p.cid}</td>
    <td data-label="标题"><a href="/archives/${p.cid}/" target="_blank">${esc(p.title)}</a></td>
    <td data-label="状态"><span class="badge ${p.status === 'publish' ? 'green' : p.status === 'hidden' ? 'yellow' : ''}">${p.status === 'publish' ? '公开' : p.status === 'hidden' ? '隐藏' : p.status}</span></td>
    <td data-label="评论">${p.commentsNum || 0}</td>
    <td data-label="时间">${new Date(p.created * 1000).toLocaleString('zh-CN')}</td>
    <td data-label="操作" class="col-actions">
      <div class="row-actions">
        <a class="btn sm" href="/admin/post?cid=${p.cid}">编辑</a>
        <form method="post" action="/admin/delete" data-confirm="确定删除该文章？">
          <input type="hidden" name="cid" value="${p.cid}">
          <button class="btn sm danger-ghost" type="submit">删除</button>
        </form>
      </div>
    </td>
  </tr>`
    )
    .join('');
  const pager = list.pages > 1
    ? `<nav class="pager" aria-label="分页">
      <span class="pager__info">第 ${list.page} / ${list.pages} 页 · 共 ${list.total} 篇</span>
      <div class="pager__ops">
        ${list.page > 1 ? `<a class="btn sm" href="?page=${list.page - 1}"><i class="fa fa-angle-left" aria-hidden="true"></i>上一页</a>` : '<button class="btn sm" type="button" disabled><i class="fa fa-angle-left" aria-hidden="true"></i>上一页</button>'}
        ${list.page < list.pages ? `<a class="btn sm" href="?page=${list.page + 1}">下一页<i class="fa fa-angle-right" aria-hidden="true"></i></a>` : '<button class="btn sm" type="button" disabled>下一页<i class="fa fa-angle-right" aria-hidden="true"></i></button>'}
      </div>
    </nav>`
    : '';
  const body = `${MSG(ctx)}
  <div class="page-head"><h1>管理文章（${list.total}）</h1><div class="page-head__actions"><a class="btn primary" href="/admin/post?type=post"><i class="fa fa-pencil" aria-hidden="true"></i>撰写文章</a></div></div>
  <div class="card">
    <table><thead><tr><th scope="col">ID</th><th scope="col">标题</th><th scope="col">状态</th><th scope="col">评论</th><th scope="col">发布时间</th><th scope="col" class="col-actions">操作</th></tr></thead>
    <tbody>${rows || '<tr><td colspan="6">暂无文章</td></tr>'}</tbody></table>
    ${pager}
  </div>`;
  return html(adminLayout(ctx, { title: '管理文章', active: 'posts', body }));
}

export async function pagesList(ctx) {
  const { db } = ctx;
  const list = await db.listContentsIndex({ type: 'page', pageSize: 100, allStatus: true, order: 'order' });
  const total = list.items.length;
  const rows = list.items
    .map(
      (p, i) => `<tr>
    <td data-label="ID">${p.cid}</td>
    <td data-label="标题"><a href="/${encodeURIComponent(p.slug)}/" target="_blank">${esc(p.title)}</a></td>
    <td data-label="路径"><code>/${esc(p.slug)}/</code></td>
    <td data-label="状态"><span class="badge ${p.status === 'publish' ? 'green' : ''}">${p.status === 'publish' ? '公开' : p.status}</span></td>
    <td data-label="排序"><span class="order-pos">${i + 1}</span></td>
    <td data-label="操作" class="page-ops col-actions">
      <div class="row-actions">
        <span class="btn-group" role="group" aria-label="排序">
          <form method="post" action="/admin/page-order">
            <input type="hidden" name="cid" value="${p.cid}">
            <input type="hidden" name="direction" value="up">
            <button class="btn sm" type="submit" title="上移" aria-label="上移" ${i === 0 ? 'disabled' : ''}>↑</button>
          </form>
          <form method="post" action="/admin/page-order">
            <input type="hidden" name="cid" value="${p.cid}">
            <input type="hidden" name="direction" value="down">
            <button class="btn sm" type="submit" title="下移" aria-label="下移" ${i === total - 1 ? 'disabled' : ''}>↓</button>
          </form>
        </span>
        <a class="btn sm" href="/admin/page?cid=${p.cid}">编辑</a>
        <form method="post" action="/admin/delete" data-confirm="确定删除该页面？">
          <input type="hidden" name="cid" value="${p.cid}">
          <button class="btn sm danger-ghost" type="submit">删除</button>
        </form>
      </div>
    </td>
  </tr>`
    )
    .join('');
  const body = `${MSG(ctx)}
  <div class="page-head"><h1>管理页面（${list.total}）</h1><div class="page-head__actions"><a class="btn primary" href="/admin/page"><i class="fa fa-plus" aria-hidden="true"></i>创建页面</a></div></div>
  <div class="card">
    <table><thead><tr><th scope="col">ID</th><th scope="col">标题</th><th scope="col">路径</th><th scope="col">状态</th><th scope="col">排序</th><th scope="col" class="col-actions">操作</th></tr></thead>
    <tbody>${rows || '<tr><td colspan="6">暂无页面</td></tr>'}</tbody></table>
  </div>`;
  return html(adminLayout(ctx, { title: '管理页面', active: 'pages', body }));
}

export async function pageOrderAction(ctx) {
  const { db, url } = ctx;
  const form = await ctx.request.formData();
  const cid = parseInt(form.get('cid') || '0', 10);
  const direction = form.get('direction') === 'up' ? -1 : 1;
  const list = await db.listContentsIndex({ type: 'page', pageSize: 1000, allStatus: true, order: 'order' });
  const items = [...list.items];
  const index = items.findIndex((p) => p.cid === cid);
  const target = index + direction;
  if (index < 0 || target < 0 || target >= items.length) {
    return redirect(url, '/admin/pages', { msg: 'ok' });
  }
  const [moved] = items.splice(index, 1);
  items.splice(target, 0, moved);
  for (let i = 0; i < items.length; i += 1) {
    await db.updateContent(items[i].cid, { order: i + 1 });
  }
  return redirect(url, '/admin/pages', { msg: 'ok' });
}

export async function postTagNames(db, post) {
  if (!post || !(post.tags || []).length) return '';
  const byMid = new Map((await db.getMetasBatch(post.tags)).map((m) => [m.mid, m]));
  return post.tags.map((mid) => byMid.get(mid)?.name).join(',');
}

export function categoryChecks(cats, selected = []) {
  return cats
    .map(
      (c) => `<label class="cat-chip">
      <input type="checkbox" name="categories" value="${c.mid}" ${selected.includes(c.mid) ? 'checked' : ''}><span>${esc(c.name)}</span></label>`
    )
    .join('');
}

export async function postEditor(ctx, kind) {
  const { db, url, user } = ctx;
  const cid = parseInt(url.searchParams.get('cid') || '0', 10);
  let post = null;
  if (cid) post = await db.getContent(cid);
  const isNew = !post;
  const isPage = kind === 'page' || post?.type === 'page';
  const cats = await db.listMetas('category');
  const tagNames = await postTagNames(db, post);
  const slugValue = post?.slug && String(post.slug) !== String(post.cid) ? post.slug : '';
  const catChecks = categoryChecks(cats, post?.categories || []);
  const modeValue = post?.fields?.mode || '';
  const modeOptions = ['', 'links', 'guestbook', 'about', 'archive'];
  if (modeValue && !modeOptions.includes(modeValue)) modeOptions.push(modeValue);
  const modeLabels = {
    '': '普通内容',
    links: 'links（友链卡片）',
    guestbook: 'guestbook（便签留言墙）',
    about: 'about（关于介绍页）',
    archive: 'archive（文章归档页）',
  };

  const body = `${MSG(ctx)}
  <div class="page-head">
    <h1>${isNew ? (isPage ? '创建页面' : '撰写文章') : `编辑：${esc(post.title)}`}</h1>
    <div class="page-head__actions">
      <a class="btn" href="/admin/${isPage ? 'pages' : 'posts'}">返回列表</a>
      <button class="btn primary" type="submit" form="post-form"><i class="fa fa-check" aria-hidden="true"></i>${isNew ? '发布' : '保存修改'}</button>
    </div>
  </div>
  <div class="card">
  <form id="post-form" method="post" action="/admin/post">
    ${cid ? `<input type="hidden" name="cid" value="${cid}">` : ''}
    <input type="hidden" name="type" value="${isPage ? 'page' : 'post'}">
    ${isPage
      ? `<div class="row">
        <div class="item" style="flex:2 1 320px"><label>标题</label><input type="text" name="title" value="${esc(post?.title || '')}" required></div>
        <div class="item" style="flex:1 1 280px"><label>缩略名（URL 路径）</label>
          <div class="slug-input"><span>/</span><input type="text" name="slug" value="${esc(post?.slug || '')}" placeholder="about" pattern="[a-zA-Z0-9_-]+"></div>
          <div class="hint">访问路径 /缩略名/，留空自动生成</div>
        </div>
      </div>`
      : `<div class="row">
        <div class="item" style="flex:2 1 320px"><label>标题</label><input type="text" name="title" value="${esc(post?.title || '')}" required></div>
        <div class="item" style="flex:1 1 240px"><label>自定义路径（可选）</label>
          <div class="slug-input"><span>/archives/</span><input type="text" name="slug" value="${esc(slugValue)}" maxlength="60" placeholder="留空使用文章 ID"></div>
          <div class="hint">仅字母、数字、-、_ 或中文；留空自动使用文章 ID</div>
        </div>
      </div>`}
    <div class="item"><label>内容（支持 Markdown，<!--more--> 之前为摘要）</label>
      <textarea name="text" id="blog-md-text" class="md-textarea" aria-label="内容（支持 Markdown）" style="min-height:320px">${esc(post?.text || '')}</textarea></div>
    <div class="mode-help" data-mode-help hidden>
      <div data-help-for="links" hidden>
        <strong>友链填写格式</strong>
        <p>一行一条友链，字段用两个竖线 || 分隔：名称 || 链接 || 头像 || 描述 || 背景色</p>
        <pre>5i博客||https://example.com||https://example.com/avatar.png||记录技术与生活||#4C83FF
张三的博客||https://zhangsan.example.com||https://zhangsan.example.com/logo.jpg||前端开发 / 摄影爱好者||#F072B6</pre>
        <p>头像、描述、背景色均可留空；头像为空时自动生成，背景色需 #RRGGBB；行首不要加 - 等列表符号。</p>
      </div>
      <div data-help-for="guestbook" hidden>
        <strong>留言墙模式</strong>
        <p>整页会渲染为便签留言墙，正文内容作为留言板介绍展示在标题下方。</p>
      </div>
      <div data-help-for="about" hidden>
        <strong>关于介绍页模式</strong>
        <p>用于展示博客或博主自我介绍，正文按普通页面排版；可使用任意缩略名，也可按页面设置开启评论。</p>
      </div>
      <div data-help-for="archive" hidden>
        <strong>文章归档模式</strong>
        <p>整页复用归档时间线与分类/标签筛选，可使用任意缩略名；归档页不展示普通评论区。</p>
      </div>
    </div>
    <div class="row">
      <div class="item"><label>状态</label>
        <select name="status">
          <option value="publish" ${post?.status !== 'hidden' ? 'selected' : ''}>公开</option>
          <option value="hidden" ${post?.status === 'hidden' ? 'selected' : ''}>隐藏</option>
        </select></div>
      ${isPage ? '' : `<div class="item"><label>访问密码（可选）</label>
        <input type="password" name="password" autocomplete="new-password" placeholder="${post?.password ? '已设置，留空表示保留' : '留空表示不加密'}">
        ${post?.password ? '<label class="pw-clear"><input type="checkbox" name="clearPassword" value="1"> 清除访问密码</label>' : ''}
        <div class="hint">${post?.password ? '填写新密码会替换旧密码；勾选「清除访问密码」可关闭密码访问' : '留空表示不加密'}</div>
      </div>`}
      <div class="item"><label>允许评论</label>
        <select name="allowComment">
          <option value="1" ${post?.allowComment !== false ? 'selected' : ''}>允许</option>
          <option value="0" ${post?.allowComment === false ? 'selected' : ''}>禁止</option>
        </select></div>
    </div>
    ${isPage ? '' : `<div class="item"><label>所属分类</label><div>${catChecks || '<span class="hint">暂无分类，可先在「分类/标签」中创建</span>'}</div></div>
    <div class="item"><label>标签（逗号分隔，自动创建）</label><input type="text" name="tags" value="${esc(tagNames)}" placeholder="生活, 技术"></div>`}
    <div class="item"><label>自定义字段</label>
      <div class="fields-grid">
        <div class="item"><input type="text" name="field_thumb" value="${esc(post?.fields?.thumb || '')}" placeholder="缩略图 URL（thumb）"></div>
        <div class="item"><input type="text" name="field_abstract" value="${esc(post?.fields?.abstract || '')}" placeholder="摘要（abstract）"></div>
        <div class="item"><select name="field_mode" aria-label="特殊模式" title="特殊模式">${modeOptions.map((m) => `<option value="${esc(m)}"${modeValue === m ? ' selected' : ''}>${esc(modeLabels[m] || m)}</option>`).join('')}</select></div>
        <div class="item"><input type="text" name="field_keywords" value="${esc(post?.fields?.keywords || '')}" placeholder="SEO 关键词（keywords，逗号分隔）"></div>
        <div class="item"><input type="text" name="field_description" value="${esc(post?.fields?.description || '')}" placeholder="SEO 描述（description）"></div>
      </div>
      <div class="hint">5iblog 主题扩展字段：thumb=封面图、abstract=列表摘要、keywords/description=SEO；mode=links 渲染友链卡片，mode=guestbook 渲染留言墙，mode=about 渲染关于介绍页，mode=archive 渲染文章归档。about/archive/guestbook 建议用于独立页面。</div>
    </div>
    <div class="form-actions form-actions--split">
      <span class="form-actions__lead">支持 Markdown 语法，页面顶部按钮也可随时保存。</span>
      <div class="form-actions__btns">
        <a class="btn" href="/admin/${isPage ? 'pages' : 'posts'}">返回列表</a>
        <button class="btn primary" type="submit"><i class="fa fa-check" aria-hidden="true"></i>${isNew ? '发布' : '保存修改'}</button>
      </div>
    </div>
  </form>
  </div>
  <link rel="stylesheet" href="/usr/themes/5iblog/assets/lib/easymde@2.18.0/easymde.min.css">
  <script>(function(){
    var f=document.querySelector('form[action="/admin/post"]');
    if(!f)return;
    var s=f.querySelector('select[name="field_mode"]');
    var h=f.querySelector('[data-mode-help]');
    if(!s||!h)return;
    function sync(){
      var v=s.value, active=null;
      h.querySelectorAll('[data-help-for]').forEach(function(el){
        var on=el.getAttribute('data-help-for')===v;
        el.hidden=!on;
        if(on)active=el;
      });
      h.hidden=!active;
    }
    s.addEventListener('change',sync);
    sync();
    if(${isNew && isPage ? 'true' : 'false'}){
      var presets={
        about:{title:'关于本站',slug:'about'},
        archive:{title:'归档',slug:'archive'}
      };
      s.addEventListener('change',function(){
        var p=presets[s.value];
        if(!p)return;
        var title=f.querySelector('input[name="title"]');
        var slug=f.querySelector('input[name="slug"]');
        if(title&&!title.value.trim())title.value=p.title;
        if(slug&&!slug.value.trim())slug.value=p.slug;
      });
    }
  })();</script>
  <script src="/usr/themes/5iblog/assets/js/5iblog.admin-editor.min.js?v=${CONFIG.VERSION}" defer></script>`;
  return html(adminLayout(ctx, { title: isNew ? '撰写' : '编辑', active: isPage ? 'page' : 'post', body }));
}

export async function resolveTagIds(db, rawTags) {
  const names = String(rawTags || '')
    .split(/[,，]/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (!names.length) return [];
  const existing = new Map((await db.listMetas('tag')).map((t) => [t.name, t]));
  const ids = [];
  for (const name of names) {
    let tag = existing.get(name);
    if (!tag) {
      tag = await db.createMeta({ name, slug: name, type: 'tag' });
      existing.set(name, tag);
    }
    ids.push(tag.mid);
  }
  return ids;
}

export function parsePostFields(form, existing = {}) {
  const fields = { ...existing };
  for (const k of ['thumb', 'abstract', 'mode', 'keywords', 'description']) {
    const v = String(form.get(`field_${k}`) || '').trim();
    if (v) fields[k] = v;
    else delete fields[k];
  }
  return fields;
}

export async function savePost(ctx) {
  const { db, user, url } = ctx;
  const form = await ctx.request.formData();
  const cid = parseInt(form.get('cid') || '0', 10);
  const type = form.get('type') === 'page' ? 'page' : 'post';
  const title = String(form.get('title') || '').trim() || '未命名';
  const text = String(form.get('text') || '');
  let slug = String(form.get('slug') || '').trim().replace(/^\/+|\/+$/g, '');
  const existing = cid ? await db.getContent(cid) : null;
  let slugNotice = '';
  if (type === 'page') {
    if (!slug) slug = 'page-' + Date.now().toString(36);
    // 页面 slug 同样只允许安全字符，避免输出到 URL/HTML 时形成注入
    else if (!/^[\p{L}\p{N}_-]{1,60}$/u.test(slug)) slug = 'page-' + Date.now().toString(36);
  } else if (!slug) {
    // 留空：沿用文章 ID
    slug = cid ? String(cid) : '';
  } else {
    const valid = /^[\p{L}\p{N}_-]{1,60}$/u.test(slug) && !/^\d+$/u.test(slug);
    const hit = await db.getContentBySlug(slug, 'post');
    if (!valid || (hit && hit.cid !== cid)) {
      slugNotice = valid ? 'slug-taken' : 'slug-invalid';
      slug = cid ? String(existing?.slug || cid) : '';
    }
  }
  const categories = form.getAll('categories').map(Number).filter(Boolean);
  const tags = await resolveTagIds(db, form.get('tags'));
  const fields = parsePostFields(form, existing?.fields || {});

  // 访问密码不落明文。留空 = 不修改（编辑时沿用旧值）；改造前写下的明文，
  // 在这篇文章下次被保存时自动转成 PBKDF2。
  const rawPassword = String(form.get('password') || '');
  const clearPassword = form.get('clearPassword') === '1';
  let password = '';
  if (clearPassword) {
    password = '';
  } else if (rawPassword) {
    password = await hashPassword(rawPassword);
  } else if (existing) {
    password = existing.password || '';
  }

  const data = {
    title,
    slug,
    text,
    type,
    status: form.get('status') === 'hidden' ? 'hidden' : 'publish',
    password,
    allowComment: form.get('allowComment') === '1',
    categories,
    tags,
    fields,
    authorId: user.uid,
  };

  const oldStatus = existing?.status || '';
  let saved;
  if (cid) {
    saved = await db.updateContent(cid, data);
  } else {
    saved = await db.createContent(data);
  }

  const contentPayload = {
    cid: saved?.cid || cid,
    title,
    type,
    slug,
    status: data.status,
  };
  if (data.status === 'publish' && (!existing || oldStatus !== 'publish')) {
    scheduleNotification(ctx, 'content_published', contentPayload);
  } else if (oldStatus === 'publish' && data.status === 'hidden') {
    scheduleNotification(ctx, 'content_unpublished', contentPayload);
  }

  return redirect(url, type === 'page' ? '/admin/pages' : '/admin/posts', { msg: slugNotice || 'saved' });
}

export async function deletePost(ctx) {
  const { db, url } = ctx;
  const form = await ctx.request.formData();
  const cid = parseInt(form.get('cid') || '0', 10);
  // 附件和文章共用这个入口，删完要回各自的列表
  let back = '/admin/posts';
  if (cid) {
    const row = await db.getContent(cid);
    if (row && row.type === 'attachment') back = '/admin/uploads';
    else if (row && row.type === 'page') back = '/admin/pages';
    await db.trashContent(cid, 'admin');
    if (row && (row.type === 'post' || row.type === 'page')) {
      scheduleNotification(ctx, 'content_deleted', {
        cid,
        id: cid,
        title: row.title || row.slug || String(cid),
        type: row.type,
        slug: row.slug || '',
      });
    }
  }
  return redirect(url, back, { msg: 'ok' });
}
