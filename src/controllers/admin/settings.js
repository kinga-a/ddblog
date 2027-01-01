import { CONFIG } from '../../config.js';
import { escapeHtml as esc } from '../../render/markdown.js';
import { adminLayout } from './layout.js';
import { json, redirect, flashNotice, html, onOffSelect, MSG } from './shared.js';
import { BLOG_DEFAULTS, normalizeBirthday } from '../../render/theme-defaults.js';
import { clearWeatherCache } from '../../weather.js';

export async function settingsPage(ctx) {
  const o = ctx.options;
  const theme = { ...BLOG_DEFAULTS, ...(o.blog || {}) };
  const body = `${MSG(ctx)}
  <h1>站点设置</h1>
  <div class="card settings-card">
  <form method="post" action="/admin/settings" class="settings-form" id="settings-form">
    <div class="settings-columns">
    <div class="settings-col">
    <section class="settings-panel">
      <h2 class="settings-panel__head">站点基础</h2>
      <div class="settings-panel__body">
    <div class="settings-grid">
      <div class="item"><label>站点名称</label><input type="text" name="title" value="${esc(o.title || '')}"></div>
      <div class="item"><label>站点描述</label><input type="text" name="description" value="${esc(o.description || '')}"></div>
      <div class="item"><label>导航最多显示页面数</label><input type="number" name="j_JNavMaxNum" value="${esc(theme.JNavMaxNum || '6')}" min="1" max="20"></div>
      <div class="item"><label>顶置文章IDs（逗号分隔）</label><input type="text" name="j_JStickPosts" value="${esc(theme.JStickPosts || '')}" placeholder="例如：1,2,3"></div>
      <div class="item"><label>每页文章数</label><input type="number" name="pageSize" value="${o.pageSize || 10}" min="1" max="50"></div>
      <div class="item"><label>建站日期（运行时间）</label><input type="text" name="j_JBirthDay" value="${esc(theme.JBirthDay || '')}" placeholder="2024/01/01（可省略时间）"></div>
      <div class="item"><label>SEO 关键词</label><input type="text" name="keywords" value="${esc(o.keywords || '')}"></div>
      <div class="item"><label>Logo 图片 URL</label><input type="text" name="j_JLogo" value="${esc(theme.JLogo || '')}" placeholder="默认 ${esc(BLOG_DEFAULTS.JLogo)}"></div>
      <div class="item"><label>头像源</label><select name="j_JAvatarSource">
        <option value="weavatar" ${theme.JAvatarSource === 'weavatar' ? 'selected' : ''}>WeAvatar (weavatar.com)</option>
        <option value="cravatar" ${theme.JAvatarSource === 'cravatar' ? 'selected' : ''}>Cravatar (cravatar.cn)</option>
        <option value="gravatar" ${theme.JAvatarSource === 'gravatar' ? 'selected' : ''}>Gravatar (gravatar.com)</option>
      </select></div>
      <div class="item"><label>Favicon URL</label><input type="text" name="j_JFavicon" value="${esc(theme.JFavicon || '')}" placeholder="默认 ${esc(BLOG_DEFAULTS.JFavicon)}"></div>
      <div class="item"><label>ICP 备案号</label><input type="text" name="j_JICP" value="${esc(theme.JICP || '')}"></div>
      <div class="item"><label>页脚自定义内容</label><input type="text" name="j_JFooter_Custom" value="${esc(theme.JFooter_Custom || '')}"></div>
    </div>
    <div class="settings-subhead settings-subhead--fill">其他</div>
    <div class="settings-grid settings-grid--4">
      <div class="item"><label>传统分页</label>${onOffSelect('j_Pagination_Mode', theme.Pagination_Mode || 'off')}</div>
      <div class="item"><label>阅读进度条</label>${onOffSelect('j_Progress_Bar', theme.Progress_Bar || 'on')}</div>
      <div class="item"><label>评论功能</label>${onOffSelect('j_JCommentStatus', theme.JCommentStatus)}</div>
      <div class="item"><label>评论默认状态</label><select name="commentStatus">
        <option value="approved" ${o.commentStatus !== 'waiting' ? 'selected' : ''}>直接发布</option>
        <option value="waiting" ${o.commentStatus === 'waiting' ? 'selected' : ''}>先审核后发布</option>
      </select></div>
    </div>
    <p class="hint">传统分页：开启后显示 1/2/3 分页，点击翻页；关闭则显示「查看更多」，点击追加下一页，全部加载后按钮消失。阅读进度条：开启后文章页顶部显示阅读进度。</p>
      </div>
    </section>
    </div>
    <div class="settings-col">
    <section class="settings-panel">
      <h2 class="settings-panel__head">侧边栏</h2>
      <div class="settings-panel__body">
    <div class="settings-grid">
      <div class="item"><label>侧栏博主昵称</label><input type="text" name="j_JAside_Author_Nick" value="${esc(theme.JAside_Author_Nick || '')}"></div>
      <div class="item"><label>侧栏博主链接</label><input type="text" name="j_JAside_Author_Link" value="${esc(theme.JAside_Author_Link || '')}"></div>
      <div class="item"><label>侧栏博主头像 URL</label><input type="text" name="j_JAside_Author_Avatar" value="${esc(theme.JAside_Author_Avatar || '')}" placeholder="默认 weavatar"></div>
      <div class="item"><label>博主栏 / 侧边栏壁纸 URL</label><input type="text" name="j_JAside_Author_Image" value="${esc(theme.JAside_Author_Image || '')}" placeholder="默认 ${esc(BLOG_DEFAULTS.JAside_Author_Image)}"></div>
      <div class="item"><label>博主头像悬停图 URL</label><input type="text" name="j_JAside_Author_Hover" value="${esc(theme.JAside_Author_Hover || '')}" placeholder="默认 ${esc(BLOG_DEFAULTS.JAside_Author_Hover)}"></div>
      <div class="item"><label>博主格言（Motto）</label><input type="text" name="j_JAside_Author_Motto" value="${esc(theme.JAside_Author_Motto || '')}" placeholder="默认 ${esc(BLOG_DEFAULTS.JAside_Author_Motto)}"></div>
    </div>
    <div class="settings-subhead">天气板块</div>
    <div class="settings-grid">
      <div class="item">
        <div class="item-head">
          <label for="j_JWeather_City">天气城市 / 地区代码</label>
          ${onOffSelect('j_JWeather_Status', theme.JWeather_Status, '天气侧栏')}
        </div>
        <div class="weather-loc">
          <input type="text" id="j_JWeather_City" name="j_JWeather_City" value="${esc(theme.JWeather_City || '')}" placeholder="北京 或 110000"${theme.JWeather_Mode === 'manual' ? '' : ' disabled'}>
          <span class="seg" role="radiogroup" aria-label="位置获取方式">
            <label class="seg__btn"><input type="radio" name="j_JWeather_Mode" value="auto"${theme.JWeather_Mode === 'manual' ? '' : ' checked'}><span>自动</span></label>
            <label class="seg__btn"><input type="radio" name="j_JWeather_Mode" value="manual"${theme.JWeather_Mode === 'manual' ? ' checked' : ''}><span>手动</span></label>
          </span>
        </div>
      </div>
      <div class="item"><label>天气预报天数</label><input type="number" name="j_JWeather_Days" value="${esc(theme.JWeather_Days || '5')}" min="1" max="7"></div>
      <div class="item"><label>天气接口 URL</label><input type="text" name="j_JWeather_Api" value="${esc(theme.JWeather_Api || '')}" placeholder="默认 ${esc(BLOG_DEFAULTS.JWeather_Api)}"></div>
      <div class="item"><label>天气接口 API Key（可选）</label><input type="password" name="j_JWeather_Key" value="${esc(theme.JWeather_Key || '')}" autocomplete="new-password"></div>
    </div>
    <p class="hint">自动模式按访客 IP 定位（失败回退服务器 IP），手动模式填城市名或 6 位地区代码。默认使用 UApiPro 免费接口，自定义接口需返回 weather、temperature、forecast 字段；缓存 10 分钟，失败自动隐藏。</p>
    <div class="settings-subhead">侧边栏模块</div>
    <div class="settings-grid settings-grid--4">
      <div class="item"><label>人生倒计时侧栏</label>${onOffSelect('j_JAside_Timelife_Status', theme.JAside_Timelife_Status)}</div>
      <div class="item"><label>最新回复侧栏</label>${onOffSelect('j_JAside_Newreply_Status', theme.JAside_Newreply_Status)}</div>
      <div class="item"><label>舔狗日记侧栏</label>${onOffSelect('j_JAside_Flatterer', theme.JAside_Flatterer)}</div>
      <div class="item"><label>热门文章侧栏数量</label><input type="number" name="j_JAside_Hot_Num" value="${esc(theme.JAside_Hot_Num || '5')}" min="0" max="10"></div>
    </div>
      </div>
    </section>
    </div>
    </div>
    <section class="settings-panel">
      <h2 class="settings-panel__head">轮播与广告</h2>
      <div class="settings-panel__body">
    <div class="home-module-grid">
      <section class="home-module">
        <div class="home-module__head">
          <strong>首页轮播</strong>
          ${onOffSelect('j_JIndex_Carousel_Status', theme.JIndex_Carousel_Status, '首页轮播')}
        </div>
        <div class="item">
          <label>轮播图数据</label>
          <textarea name="j_JIndex_Carousel" rows="9" class="code-area" placeholder="https://example.com/1.jpg || https://baidu.com || 百度一下">${esc(theme.JIndex_Carousel || '')}</textarea>
          <p class="hint">用于显示首页轮播图，请务必填写正确的格式<br>格式：图片地址 || 跳转链接 || 标题（中间使用两个竖杠分隔）<br>其他：一行一个，一行代表一个轮播图</p>
        </div>
      </section>
      <section class="home-module">
        <div class="home-module__head">
          <strong>首页广告</strong>
          ${onOffSelect('j_JIndex_Ad_Status', theme.JIndex_Ad_Status, '首页广告')}
        </div>
        <div class="item">
          <label>广告位数据</label>
          <textarea name="j_JIndex_Ad" rows="7" class="code-area" placeholder="https://example.com/ad.jpg || https://baidu.com">${esc(theme.JIndex_Ad || '')}</textarea>
          <p class="hint">请务必填写正确的格式<br>格式：广告图片 || 广告链接（中间使用两个竖杠分隔）<br>其他：一行一个，最多 8 个；桌面一排最多 4 个，手机一排 2 个</p>
        </div>
      </section>
    </div>
      </div>
    </section>
  </form>
  </div>
  <div class="settings-actions">
    <span class="settings-actions__hint">修改完成后点击保存生效</span>
    <div class="settings-actions__btns">
      <button class="btn" type="reset" form="settings-form">重置更改</button>
      <button class="btn primary" type="submit" form="settings-form"><i class="fa fa-check" aria-hidden="true"></i>保存设置</button>
    </div>
  </div>
  <script>(function(){var f=document.getElementById('settings-form');if(!f)return;var city=f.querySelector('input[name="j_JWeather_City"]');var modes=f.querySelectorAll('input[name="j_JWeather_Mode"]');if(!city||!modes.length)return;function sync(){var checked=f.querySelector('input[name="j_JWeather_Mode"]:checked');var auto=!checked||checked.value==='auto';city.disabled=auto;var item=city.closest('.item');if(item)item.classList.toggle('is-auto',auto);}for(var i=0;i<modes.length;i++)modes[i].addEventListener('change',sync);sync();})();</script>`;
  return html(adminLayout(ctx, { title: '站点设置', active: 'settings', body }));
}

export async function saveSettings(ctx) {
  const { db, url } = ctx;
  const form = await ctx.request.formData();
  const siteKeys = ['title', 'description', 'keywords', 'commentStatus'];
  for (const k of siteKeys) {
    if (form.has(k)) await db.setOption(k, String(form.get(k)));
  }
  if (form.has('pageSize')) await db.setOption('pageSize', Math.max(1, parseInt(form.get('pageSize'), 10) || 10));

  // 5iblog 主题配置合并
  const theme = { ...BLOG_DEFAULTS, ...(((await db.getOption('theme:5iblog')) || (await db.getOption('theme:joe'))) || {}) };
  for (const [key, val] of form.entries()) {
    if (!key.startsWith('j_')) continue;
    const name = key.slice(2);
    if (name === 'JBirthDay') {
      // 建站日期允许省略时间，保存时统一成前端脚本认识的格式
      theme[name] = normalizeBirthday(String(val));
    } else if (name === 'JIndex_Carousel' || name === 'JIndex_Ad') {
      // 多行配置统一换行，保留一行一条
      theme[name] = String(val).replace(/\r\n?/g, '\n').trim();
    } else if (name === 'JWeather_Mode') {
      theme[name] = String(val) === 'manual' ? 'manual' : 'auto';
    } else if (name === 'JWeather_City' || name === 'JWeather_Api' || name === 'JWeather_Key') {
      theme[name] = String(val).trim();
    } else if (name === 'JWeather_Days') {
      const days = parseInt(val, 10);
      theme[name] = String(Math.min(7, Math.max(1, Number.isFinite(days) ? days : 5)));
    } else {
      theme[name] = String(val);
    }
  }
  await db.setOption('theme:5iblog', theme);
  if (['j_JWeather_Status', 'j_JWeather_Mode', 'j_JWeather_City', 'j_JWeather_Api', 'j_JWeather_Key', 'j_JWeather_Days'].some((k) => form.has(k))) {
    await clearWeatherCache(db);
  }
  return redirect(url, '/admin/settings', { msg: 'saved' });
}

