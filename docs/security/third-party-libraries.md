# 第三方前端库清单与清理记录

统计时间：2026-11-27
范围：`usr/themes/5iblog/assets/lib/`（主题内置库），引用扫描覆盖 `src/` 与 `usr/themes/`（排除库目录自身与 `public/` 部署副本）。

## 清单

| 库 | 版本 | 大小 | 引用 | 用途 | 风险与建议 |
|---|---|---|---|---|---|
| jquery | 3.6.1 | 92K | 是 | 主题脚本基础 | 3.6.1 已修复已知原型污染问题；保持当前版本，避免大版本升级破坏插件 |
| swiper | 5.4.5 | 160K | 是 | 首页轮播/卡片滑动 | 版本较旧，历史版本存在 HTML 注入与原型污染问题；升级 11 需改 API，建议后续单独评估 |
| fancybox | 3.5.7 | 88K | 是 | 图片灯箱 | 旧版对 caption 使用 HTML 渲染，存在 DOM XSS 面；建议后续升级并改造调用点 |
| APlayer | 1.10.1 | 80K | 是 | 音乐播放器 | 元数据通过 innerHTML 渲染，存在 XSS 面；建议后续升级 |
| animate.css | 4.1.1 | 64K | 是 | 动画类 | 纯 CSS，风险低 |
| font-awesome | 4.7.0 | 1.1M | 是 | 图标字体 | 版本老旧、体积大；可后续替换为按需 SVG 图标 |
| prism | 内置 | 508K | 是 | 代码高亮 | 纯静态高亮，风险低；体积较大 |
| echarts | 5.4.0 | 1004K | 是 | 统计页图表 | 5.4.0 较旧，建议按官方公告核对 CVE；仅统计页加载 |
| easymde | 2.18.0 | 340K | 是 | 后台 Markdown 编辑器 | 预览依赖服务端渲染结果，需保持输出转义 |
| clipboard | 2.0.11 | 16K | 是 | 复制按钮 | 风险低 |
| draggabilly | 3.0.0 | 16K | 是 | 留言便签拖拽 | 依赖 jQuery Bridget，深层合并有原型污染面；仅用于拖拽 |
| lazysizes | 5.3.2 | 12K | 是 | 图片懒加载 | data-src 写入前建议做协议白名单（已有 URL 来自服务端转义） |
| qmsg | 内置 | 20K | 是 | 消息提示 | 文本提示，风险低 |
| scroll | 内置 | 12K | 是 | 平滑滚动 | 会覆盖全局方法，注意与其他脚本冲突 |
| smooth | 内置 | 12K | 是 | 平滑滚轮 | 风险低 |
| sketchpad | 内置 | 12K | 是 | 画板组件 | 画布尺寸由前端控制，建议限幅 |
| wowjs | 1.1.3 | 16K | 是 | 滚动动画 | 版本标注为 1.1.3（文件头 v1.1.2），建议统一版本 |
| extend | 内置 | 8K | 是 | 工具函数 | 风险低 |
| 3dtag | 内置 | 12K | 否 | 3D 标签云 | **已移除**（全项目无引用） |
| tagcanvas@latest | latest | 8K | 否 | 标签云画布 | **已移除**（全项目无引用，且 `@latest` 不利于版本治理） |

## 本次清理

- 删除 `usr/themes/5iblog/assets/lib/3dtag/`
- 删除 `usr/themes/5iblog/assets/lib/tagcanvas@latest/`
- 未升级任何库：Swiper/fancybox/APlayer 的大版本升级会改变 API，需同步改造主题脚本，风险高于本次安全修复范围。

## 后续建议

1. 主题前端脚本的 DOM XSS 出口已统一处理：`5iblog.video`、`wallpaper`、`live`、`census`、`search`、`global`（OωO 面板）、`post_page`、`leaving`、`short` 对第三方/接口数据做了 HTML 编码，并对图片、链接、iframe 地址做 http/https 协议白名单。
2. 仍需注意的设计性风险：文章正文与短代码 `_temp` 内容允许作者原始 HTML（作者权限内），不属于访客可控输入；短代码自定义元素目前在 `constructor` 中写子节点，Chrome 会抛 “result must not have children”，导致组件不渲染，后续应改为 `connectedCallback()`（转义逻辑已就位）。
3. Swiper 5、fancybox 3、APlayer 1.10.1 建议按独立迭代升级，并在升级后回归轮播、灯箱、播放器。
4. 静态资源可考虑加 SRI（本地同源资源收益有限，外链资源优先）。
5. 新增库时固定精确版本，避免 `@latest`。