/**
 * 5iblog 主题默认配置与日期工具 —— 从 theme-5iblog.js 拆出的稳定基础层。
 * 后台设置页、渲染层都只依赖这里，不再依赖 1600 行的渲染模板。
 */
/** 建站日期输入容错：支持 2024/1/1、2024-01-01、2024/01/01 08:30 等写法 */
export function normalizeBirthday(value) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  const m = raw.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[ T](\d{1,2}):(\d{1,2})(?::(\d{1,2}))?)?$/);
  if (!m) return '';
  const [, y, mo, d, h = '0', mi = '0', sec = '0'] = m;
  const p2 = (n) => String(n).padStart(2, '0');
  return `${y}/${p2(mo)}/${p2(d)} ${p2(h)}:${p2(mi)}:${p2(sec)}`;
}

/** 5iblog 主题配置默认值（后台可改，存于 option theme:5iblog） */
export const BLOG_DEFAULTS = {
  JFavicon: '/usr/themes/5iblog/assets/img/favicon.ico',
  JLogo: '/usr/themes/5iblog/assets/img/logo.gif',
  JBirthDay: '',
  JDocumentTitle: '',
  JAside_Author_Image: '/usr/themes/5iblog/assets/img/aside_author_image.jpg',
  JAside_Author_Avatar: '',
  JAside_Author_Hover: '/usr/themes/5iblog/assets/img/aside-author-hover.gif',
  JAside_Author_Nick: '',
  JAside_Author_Link: '#',
  JAside_Author_Motto: 'https://v1.jinrishici.com/rensheng.txt',
  JAside_Author_Nav: 'on',
  JAside_Hot_Num: '5',
  JAside_Newreply_Status: 'on',
  JAside_Timelife_Status: 'on',
  JAside_Flatterer: 'on',
  JWeather_Status: 'off',
  JWeather_Mode: 'auto',
  JWeather_City: '北京',
  JWeather_Api: 'https://uapis.cn/api/v1/misc/weather?city={city}&lang=zh&extended=true&forecast=true',
  JWeather_Key: '',
  JWeather_Days: '5',
  JCommentStatus: 'on',
  Progress_Bar: 'on',
  JIndex_Hot: 'off',
  JIndex_Carousel_Status: 'off',
  JIndex_Carousel: '',
  JIndex_Recommend: '',
  JIndex_Ad_Status: 'off',
  JIndex_Ad: '',
  Pagination_Mode: 'off',
  JIndex_Notice: '',
  JList_Animate: 'off',
  JOverdue: 'off',
  JNavMaxNum: '6',
  JFooter_Custom: '',
  JICP: '',
  JAssetsURL: '',
  JAvatarSource: 'weavatar',
  JStickPosts: '',
};
