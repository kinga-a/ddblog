# 5iblog

> 运行在腾讯 EdgeOne Makers（Edge Functions + KV + Blob）上的博客系统，同一份代码也支持本地 Node + SQLite 部署。

[![EdgeOne](https://img.shields.io/badge/EdgeOne-边缘函数%20%2B%20KV%20%2B%20Blob-0052d9)](https://edgeone.ai)
![version](https://img.shields.io/badge/version-1.11.4-5b6ee1)
![node](https://img.shields.io/badge/node-%3E%3D22.5-339933)

包含安装向导、后台管理、5iblog 主题、评论、天气、附件、消息通知、备份恢复、TOTP、MCP 接口与索引维护。

---

## 亮点

- **零服务器**：全部逻辑运行在 EdgeOne 边缘函数，不需要 PHP / MySQL
- **多存储后端**：EdgeOne KV + Blob、本地 SQLite，或 EdgeOne Makers PostgreSQL（KV 兼容文档层）
- **5iblog 主题复刻**：复用原主题 CSS/JS/表情/字体图标，灯箱、代码高亮、点赞、浏览量、Owo 表情、画图评论、暗色模式
- **文章自定义路径**：`/archives/<slug>/`，同时保留 `/archives/<cid>/` 旧链接
- **安装向导**：首次访问自动进入 `/install`，创建管理员
- **安全**：PBKDF2 密码哈希、TOTP、登录失败 3 次后 SVG 验证码、会话版本吊销、登录/评论限流、评论蜜罐、CSP 报告
- **MCP**：24 个工具，支持文章/分类/标签/评论/站点/媒体/回收站/索引修复
- **消息通知**：内容与评论、安全与登录、备份三类共 14 个事件（应急密码重置、备份失败/恢复默认开启），支持通用 Webhook 与 Bark
- **备份恢复**：AES-256-GCM 加密、gzip 压缩、凭据脱敏、失败回滚、WebDAV、自动备份（本地进程内置调度，云端可用外部 Cron 唤醒）
- **维护入口**：后台一键重建文章索引，清理幽灵条目
- **插件系统**：JS 钩子与 `/action/<name>` 自定义路由

## 命名与兼容

- 品牌/主题目录：`5iblog`、`usr/themes/5iblog`
- CSS 类名：`.blog_*`；JS 全局：`window.Blog`
- 配置键：`theme:5iblog`；前台 API：`/5iblog/api`
- 兼容旧实例：`theme:joe` 配置回退、`/joe/api` 别名、旧 `/usr/themes/joe/*` 重定向、旧备份格式、旧 `<joe-*>` 短代码

---

## 路由与地址

| 路径 | 说明 |
|---|---|
| `/` | 首页（支持分页/筛选） |
| `/archives/<cid>/` | 文章（兼容旧 ID 链接） |
| `/archives/<slug>/` | 文章自定义路径 |
| `/category/<slug>/`、`/tag/<slug>/`、`/author/<uid>/` | 分类 / 标签 / 作者归档 |
| `/search?s=关键词`、`/search/<关键词>/` | 搜索 |
| `/<slug>/` | 独立页面（如 `/about/`、`/links/`） |
| `/page/<n>/` | 首页第 n 页；`/page/1/` 301 回 `/`，超出总页数 404 |
| `/guestbook/` | 留言板 |
| `/about/` | 关于页 |
| `/feed/`、`/sitemap.xml`、`/robots.txt` | RSS / 站点地图 / 爬虫规则 |
| `/upload/<文件>` | 附件访问 |
| `/comment/<cid>` | 评论提交 |
| `/5iblog/api` | 前台 Blog API（`/joe/api` 为旧别名） |
| `/admin` | 后台 |
| `/install` | 安装向导（已安装后 403） |
| `/admin/reset` | 管理员重置（需 `ADMIN_RESET_TOKEN`） |
| `/internal/backup` | 自动备份检查（POST，需 `INTERNAL_CRON_TOKEN`） |
| `/mcp` | MCP（JSON-RPC over HTTP） |
| `/action/<name>` | 插件自定义 action |

---

## 快速开始（本地 SQLite）

要求 **Node.js >= 22.5**（使用实验性的 `node:sqlite`）。

```bash
npm install
npm start
# 打开 http://127.0.0.1:5173
```

首次访问进入 `/install`，创建管理员后数据写入 `data/blog.sqlite`。

常用命令：

```bash
npm start          # 默认 127.0.0.1:5173（HOST/PORT 可改）
npm run start:prod # 0.0.0.0:8080
npm run build      # 生成 edge-functions/ 与 public/
npm test           # 全量测试（含 Playwright E2E）
npm run test:sqlite
npm run build:theme
npm run release    # 版本化打包，输出到 ../releases
```

Docker：

```bash
docker compose up -d --build
# http://localhost:8080，数据持久化到 ./data/blog.sqlite
```

### 本地环境变量

| 变量 | 默认值 | 说明 |
|---|---|---|
| `PORT` | `5173` | 监听端口 |
| `HOST` | `0.0.0.0` | 监听地址 |
| `DB_PATH` | `data/blog.sqlite` | SQLite 路径（相对项目根或绝对路径） |
| `STORAGE_DRIVER` | `auto` | 可选 `auto`、`postgres`、`kv`、`sqlite`。本地 `auto` 检测到完整 PG 配置时用 PostgreSQL，否则用 SQLite；显式指定驱动时缺配置会直接报错 |
| `STORAGE_FALLBACK` | 自动 | Edge `auto` 模式下 PG 初始化失败默认回退 KV；设为 `0` 关闭回退。其他模式设为 `1` 可显式允许回退 |
| `MY_PG_URL` / `MY_PG_SECRET_KEY` | 空 | EdgeOne Makers PostgreSQL Data API 地址与服务端密钥；也支持 `PG_BINDING_ALIAS` 指定其他前缀 |
| `PG_POSTS_READ` | `1` | PG 模式下是否优先使用 `posts` 投影查询；设为 `0` 可关闭 |
| `PG_POSTS_LIST` | `1` | PG 模式下首页/分类/标签/归档等列表是否走 SQL 投影查询（需执行 `0003_posts_list.sql`）；浏览/点赞排序走 `0004_post_stat_list.sql`；设为 `0` 回退 KV 索引 |
| `PG_COMMENTS_READ` | `1` | PG 模式下文章评论/后台评论管理/最新回复是否走 `comments` 投影（需执行 `0005_comments.sql`）；设为 `0` 回退 `idx:cmts` |
| `PG_METAS_READ` | `1` | PG 模式下分类/标签列表与查询是否走 `metas` 投影（需执行 `0006_metas_users.sql`）；设为 `0` 回退 `idx:metas` |
| `PG_USERS_READ` | `1` | PG 模式下后台用户列表是否走 `users` 投影（同上迁移）；设为 `0` 回退 KV。登录链路始终走 KV 点查，不受此开关影响 |
| `PG_LOOKUP_CACHE_TTL_MS` | `5000` | PG 模式下用户、分类标签投影的实例内短缓存毫秒数，合并同请求重复查询并承接短时间连续访问；写入时当前实例主动失效，其他边缘节点靠 TTL 过期。设为 `0` 关闭。文章、评论、点赞/浏览统计不使用该缓存 |
| `STORAGE_TIMING` | `0` | 设为 `1` 时在请求 JSON 日志中输出存储调用次数与累计耗时；`LOG_LEVEL=debug` 时也会自动开启 |
| `MAX_BODY_BYTES` | `26214400`（25 MB） | 单请求体上限 |
| `MAX_UPLOAD_BYTES` | 本地 20 MB / 平台 950 KB | 单附件上限 |
| `COMMENT_RATE_LIMIT` | `5` | 评论频率上限（1–100） |
| `COMMENT_RATE_WINDOW` | `600` | 评论限流窗口（秒） |
| `COMMENT_DUP_WINDOW` | `600` | 重复评论去重窗口（秒） |
| `ADMIN_ALLOW_IPS` | 空 | `/admin`、`/mcp` IP 白名单，逗号分隔，支持 `1.2.3.*` |
| `ADMIN_TRUST_PROXY` | `0` | 为 `1` 时信任 `X-Forwarded-For` / `CF-Connecting-IP` |
| `PASSWORD_ITERATIONS` | `100000` | PBKDF2 迭代次数（本地可调；Edge 固定 100k） |
| `ADMIN_RESET_TOKEN` | 空 | 非空时启用 `/admin/reset` |
| `INSTALL_TOKEN` | 空 | 非空时安装接口要求 `x-install-token` |
| `CAPTCHA_SECRET` | 空 | 登录验证码 HMAC 密钥；未设置时用 KV 自动生成（建议配置 32+ 位） |
| `INTERNAL_CRON_TOKEN` | 空 | 非空时启用 `POST /internal/backup` 自动备份检查接口 |
| `BACKUP_INTERNAL_SCHEDULER` | `on` | 本地长驻进程内置备份调度，每 60s 自检；设为 `off/0/false/no` 关闭 |
| `SITE_URL` | 空 | 站点对外根地址（如 `https://blog.example.com`），供内置调度生成备份元信息/通知链接；缺省用本机地址 |
| `BACKUP_CREDENTIAL_SECRET` | 空 | WebDAV 密码/备份密码静态加密根密钥；未设置时按明文保存 |

> frp TCP 模式下所有访客 IP 都是 `127.0.0.1`，开启 `ADMIN_ALLOW_IPS` 前必须改用反代或 PROXY protocol。

---

## 部署到 EdgeOne Makers

### 1. 推送与创建项目

1. 把源码推到 GitHub
2. EdgeOne Pages 控制台 → 创建项目 → 导入 Git 仓库
3. 构建配置（`edgeone.json` 已配置）：
   - 构建命令：`npm run build`
   - 输出目录：`./public`
   - 边缘函数目录：`edge-functions/`

### 2. 绑定 KV（使用 PostgreSQL 时可选）

默认部署需要 KV：

- 控制台「存储 → KV」开通并创建命名空间
- 项目设置 → KV 存储 → 绑定
- **运行时变量名必须是 `BLOG_KV`**（见 `src/config.js`）
- 重新部署使绑定生效

`STORAGE_DRIVER=auto` 时，Edge 会优先使用完整的 PostgreSQL 配置，否则使用 `BLOG_KV`；显式设置 `STORAGE_DRIVER=kv` 后不会尝试 PostgreSQL。未配置 PostgreSQL 且未绑定 KV 时，页面会返回 500 并提示。

### 3. Blob（可选，附件上传）

- 依赖已包含 `@edgeone/pages-blob`
- 首次上传自动创建 `5iblog-uploads`
- 不支持 Blob 时降级 KV（单文件 ≤ 25 MB）
- Edge Functions 请求体上限 **1 MB**，经函数上传的附件实际约 ≤ 950 KB

### 4. 可选：使用 PostgreSQL 替代 KV 文档存储

项目提供 PostgreSQL KV 兼容层，适合在 EdgeOne Makers 中测试托管 PostgreSQL：

1. 绑定 PostgreSQL 后，确保云函数可读取 `MY_PG_URL` 与 `MY_PG_SECRET_KEY`（密钥只能在服务端使用）。
2. 生产部署会通过 `edgeone.json` 的 `integrations.postgres.migrations` 自动按序执行 `db/migrations/` 下的幂等 SQL；预览部署会跳过迁移，也可在 SQL 控制台手动执行同一目录中的脚本。
3. `0001_kv.sql` 创建 `kv`、`blobs` 表和 `kv_increment()` 原子自增函数；`0002_posts_relation.sql` 创建文章关系投影表 `posts`，由 `kv` 触发器同步并回填历史文章。
4. 重新部署；`STORAGE_DRIVER=auto` 且检测到完整 PG 配置时会使用 PostgreSQL，后台「存储后端」显示为 `PostgreSQL`。也可显式设置 `STORAGE_DRIVER=postgres`，此时缺少配置或初始化失败会直接报错，不会静默切到 KV。
5. 从旧 KV/SQLite 迁移时，可先在旧后台导出备份，再在新 PG 实例的后台导入；备份格式仍保持 `5iblog-backup` 不变。

当前 `public.kv` 仍是权威文档存储，统一存储工厂负责选择 PostgreSQL、Edge KV 或 SQLite 驱动，PG/SQLite/KV 均对齐同一套 `get/put/delete/list/increment` 文档契约，业务层和备份恢复无需分叉。关系投影已覆盖四类实体：`posts`（按 slug/cid 点查 + 列表筛选排序分页 + 浏览/点赞排序）、`comments`（文章评论、后台评论管理、最新回复）、`metas`（分类/标签列表、按 slug 查询、批量读取）、`users`（后台用户列表；登录链路保持 KV 点查）。所有投影由触发器从 kv 同步，读路径异常或投影缺失时自动回退 KV 索引，可用 `PG_POSTS_READ` / `PG_POSTS_LIST` / `PG_COMMENTS_READ` / `PG_METAS_READ` / `PG_USERS_READ` 分别关闭。Edge `auto` 模式下若 PG 初始化失败且存在 `BLOG_KV`，默认回退 KV；设置 `STORAGE_FALLBACK=0` 可关闭该兜底。

匿名访客的前台 HTML 有一层 60 秒快照缓存，任何内容/评论/分类/设置变更都会让快照整表换代，登录用户与带文章密码 cookie 的请求始终绕过。PostgreSQL 模式下快照写入 EdgeOne 边缘函数独立缓存（命名空间 `ddblog-snap`），命中后不再访问 PG；Edge KV 与 SQLite 模式沿用各自的 KV 快照。

### 5. 安装

1. 访问域名 → `/install`
2. 填写站点名称、管理员用户名/邮箱/密码
3. 完成后访问 `/admin` 登录

### 6. EdgeOne 环境变量

| 变量 | 说明 |
|---|---|
| `ADMIN_RESET_TOKEN` | 启用 `/admin/reset` 管理员重置入口；未设置时返回 404 |
| `INSTALL_TOKEN` | 可选，限制公网首次安装（请求头 `x-install-token`） |
| `CAPTCHA_SECRET` | 建议配置 32+ 位随机串；未设置时用 KV 自动生成，首次并发可能不一致 |
| `ADMIN_TRUST_PROXY` | 为 `1` 时信任代理 IP 头；需确认边缘会覆写这些头 |
| `ADMIN_ALLOW_IPS` | 可选后台/MCP IP 白名单 |
| `STORAGE_DRIVER` | 可选 `auto`（默认）、`postgres`、`kv`、`sqlite`；Edge 不支持 `sqlite` |
| `STORAGE_FALLBACK` | Edge `auto` 下 PG 失败默认回退 KV；设为 `0` 关闭，其他模式设为 `1` 显式允许 |
| `MY_PG_URL` / `MY_PG_SECRET_KEY` | 可选 PostgreSQL Data API 配置；`auto` 下完整配置优先于 KV |
| `PG_BINDING_ALIAS` | 可选 PG 变量前缀，默认 `MY_PG` |
| `PG_POSTS_READ` | PostgreSQL 下是否优先读 `posts` 投影；默认 `1`，设为 `0` 回退纯 KV 索引读路径 |
| `PG_POSTS_LIST` | PostgreSQL 下列表查询是否走 `ddblog_post_list` RPC；默认 `1`，设为 `0` 回退 KV 索引。浏览/点赞排序走 `ddblog_post_list_by_stat`（0004），置顶文章始终走原路径 |
| `PG_COMMENTS_READ` / `PG_METAS_READ` / `PG_USERS_READ` | 评论、分类标签、用户列表的投影读开关；默认 `1`，设为 `0` 各自回退 KV 索引。登录链路不受影响 |
| `STORAGE_TIMING` | 设为 `1` 时在请求日志增加 `storage` 汇总；`LOG_LEVEL=debug` 时默认开启 |
| `LOG_SINK_URL` / `LOG_SINK_TOKEN` | 可选日志中转（见 `docs/edgeone-logging.md`） |
| `INTERNAL_CRON_TOKEN` | 自动备份 Cron 接口鉴权令牌；建议 `openssl rand -hex 32`，未设置时 `/internal/backup` 返回 404 |
| `BACKUP_CREDENTIAL_SECRET` | 建议 `openssl rand -hex 32`；配置后 WebDAV 密码与备份密码以 AES-256-GCM 密文存入 KV。**请妥善保存：更换该值后已存密码需重新填写** |

> EdgeOne Functions CPU 为 200ms。密码哈希默认已降到 **100k** 次 PBKDF2，适配边缘限制；本地可设 `PASSWORD_ITERATIONS=600000` 提高强度。

---

## 后台功能

进入 `/admin`：

| 页面 | 功能 |
|---|---|
| 仪表盘 | 内容统计、快捷入口、MCP 状态 |
| 文章/页面 | Markdown、摘要、密码、自定义路径、分类/标签、置顶、隐藏 |
| 分类/标签 | 增删改、文章计数 |
| 评论 | 通过 / 待审 / 垃圾 / 删除；留言板模式 |
| 附件 | Blob 上传、删除（回收站） |
| 消息通知 | 事件开关、Webhook/Bark 渠道、发送测试、启停与编辑弹窗 |
| 备份恢复 | 加密/gzip 导出、JSON/.json.gz 导入、WebDAV、**维护 → 重建文章索引** |
| 安全设置 | 改密、TOTP、MCP 令牌、评论防护、安全事件 |
| 站点设置 | 站点信息 + 主题配置（Logo、侧栏、首页模块、天气、阅读进度条等） |

### 一键重建文章索引

后台 → **备份恢复 → 维护 → 重建文章索引**：

- 二次确认 + 提交 loading
- 扫描所有 `post:*` 正文键，重建 `idx:posts`
- 清理“正文已删除但索引仍存在”的幽灵文章
- 不删除正文；评论索引与分类计数不在范围内
- 也可通过 MCP `rebuild_index` 调用

### 主题配置

后台「站点设置」分卡片管理：

- **站点基础**：标题、描述、关键词、每页数量、Logo、Favicon
- **侧边栏**：博主昵称/链接/头像/壁纸/头像悬停图/格言、导航、侧栏模块
- **首页**：首屏文案、统计、轮播、推荐/热门模块
- **其他**：传统分页、**阅读进度条**、评论开关、评论默认状态
- **天气**：自动（优先 EdgeOne 访客 GEO，缺失时回退服务端出口 IP，IP 库可能偏差或定位失败）/ 手动城市或地区码（个人博客建议固定博主城市）、接口 URL、天数（默认 5 天）；浏览器缓存按「模式 + 城市 + 天数」隔离，切换城市即时生效，接口失败仅用 1 小时内旧数据兜底
- **页脚**：备案号、版权、自定义内容

留空的 URL 会回退到主题默认值；例如头像留空使用 weavatar，Logo 留空使用内置 `logo.gif`。

### 消息通知

后台 → **消息通知** 可配置事件与渠道，事件按「内容与评论 / 安全与登录 / 备份」三组展示：

- **内容与评论**：待审评论（默认开）、新评论/留言（自动通过或留言本便签墙时，默认关；管理员与作者本人不触发）、内容发布（默认开）、内容下架/删除（默认关）。
- **安全与登录**：登录保护、安全设置变更、应急密码重置（`/admin/reset` 重置成功，均默认开）；登录成功、评论异常拦截（蜜罐/重复/限流，默认关，机器人可能频繁触发）。
- **备份**：备份失败、备份恢复（文件或 WebDAV 恢复，默认开）；备份成功、WebDAV 配置变更（默认关）。备份只在实际执行时通知，周期判断跳过（`skipped`）不发，自动备份失败按退避策略重试。
- 渠道类型包括通用 JSON Webhook 与 Bark；每个渠道可独立启停、测试、编辑或删除。
- 新增或保存渠道时先发送测试消息，测试通过后才写入配置；也可对已保存渠道重复发送测试。
- 通知通过 `waitUntil` / 任务集合异步发送，渠道超时或失败不会阻断评论、登录、备份和内容操作。
- Webhook 使用 HMAC-SHA256 签名，请求头包含 `X-Ddblog-Event`、`X-Ddblog-Timestamp` 和 `X-Ddblog-Signature`；签名原文为 `时间戳.原始 JSON Body`。
- URL 经过 SSRF 校验；通知不携带密码、Cookie、访问令牌、评论者邮箱等敏感字段，登录/重置来源仅保留短哈希。备份导出会脱敏 Webhook Secret 与 Bark Device Key，恢复时按渠道保留本机密钥。

---

## MCP 接口

MCP 用于把站点内容暴露给 AI 客户端（Claude Desktop、Cursor 等）。

### 开启与连接

1. 后台 → 安全设置 → MCP 服务 → 新增令牌
2. 复制令牌（只显示一次；KV 中保存 SHA-256 哈希）
3. Endpoint：`https://你的域名/mcp`
4. 请求头：`Authorization: Bearer <TOKEN>` 或 `X-MCP-Token: <TOKEN>`
5. 协议：JSON-RPC 2.0，`initialize` / `tools/list` / `tools/call`

示例：

```bash
curl -X POST https://你的域名/mcp \
  -H 'Content-Type: application/json' \
  -H 'Authorization: Bearer <TOKEN>' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
```

```json
{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"create_post","arguments":{"title":"标题","text":"正文","status":"publish"}}}
```

### 工具（24 个）

| 分类 | 工具 |
|---|---|
| 内容 | `list_posts` `get_post` `create_post` `update_post` `delete_post` `rebuild_index` |
| 分类 | `list_categories` `create_category` `update_category` `delete_category` |
| 标签 | `list_tags` `create_tag` `update_tag` `delete_tag` |
| 评论 | `list_comments` `set_comment_status` `delete_comment` |
| 站点 | `get_site_info` `update_site_info` |
| 媒体 | `list_media` `delete_media` |
| 回收站 | `list_trash` `restore_trash` `empty_trash` |

说明：

- `delete_*` **移入回收站**，可恢复；`empty_trash` 才是永久删除
- `delete_post` 删除正文、关联评论并更新索引；EdgeOne KV 报错时会继续清理索引
- 令牌是管理员级权限，可创建/删除内容，请勿泄露；可随时在后台停用/重建

---

## 插件与钩子

在 `src/plugins-builtin/<name>.js` 导出 `register(api)`，并在 `src/plugins.js` 的 `loadBuiltinPlugins` 注册：

- `api.registerHook('themeInit', fn)`
- `api.registerHook('renderContent', fn)`
- `api.registerHook('commentSubmit', fn)`
- `api.registerHook('commentPost', fn)`
- `api.registerHook('route', fn)`
- `api.registerHook('response', fn)`
- `api.registerAction('name', handler)` → `/action/name`

内置示例：

- `hello-world`：评论 hello 替换 + `/action/hello`
- `links-cache`：友链页（正文每行 `名称||URL||头像||描述||颜色`，页面字段 `mode=links`）

## 数据模型（KV 键）

| 前缀 | 内容 |
|---|---|
| `opt:` | 站点配置、主题配置、MCP、安全配置 |
| `post:` | 文章 / 页面 / 附件元数据 |
| `meta:` | 分类 / 标签 |
| `cmt:` | 评论 |
| `idx:` | 文章、评论索引 |
| `user:` / `usern:` / `userm:` | 用户、用户名索引、邮箱索引 |
| `sess:` | 会话 |
| `trash:` | 回收站快照 |
| `stat:` | 浏览/点赞统计 |
| `seq:` | 本地 SQLite ID 序列 |
| `file:meta:` | 附件元数据 |

附件二进制在 Blob（本地为 `blobs` 表），不写入上述 KV 键。

---

## 备份与恢复

### 导出

- 后台 → 备份恢复 → 填写密码 → 导出
- 默认勾选 **gzip 压缩**，生成 `.json.gz`；可取消勾选导出明文 `.json`
- 有密码：AES-256-GCM 加密 JSON（再 gzip）；无密码：明文 JSON
- 包含：文章、页面、分类、标签、评论、索引、站点配置、用户
- **不包含**：附件二进制、会话、密码哈希、2FA 密钥、WebDAV 密码

### 恢复

- 支持 `.json.gz` 与明文 `.json`（自动按 gzip magic 识别），或 WebDAV
- 上传走 **multipart/form-data**；压缩包请求体 ≤ 950 KB，解压后 ≤ 40 MB
- `merge`：覆盖同名数据，保留其它内容
- `replace`：先写入新数据，成功后再清理旧键；失败会尽量回滚
- 字符串值统一按 JSON 写回，避免 `opt:title/theme` 变成裸文本导致全站 500
- 压缩后仍超过 950 KB 的备份，请使用 WebDAV 恢复

### WebDAV 自动备份

后台 → 备份恢复 → WebDAV 备份卡片内开启「自动备份」，默认 **每天 03:30（站点时区，默认北京时间 +8）**、保留 **30** 份，支持每天 / 每周 / 每月（1–28 日）/ 间隔小时四种频率。

**WebDAV 地址直接填写到备份文件夹的完整 URL**（例如 `https://dav.example.com/remote.php/dav/files/user/backups/5iblog`），备份文件就放在该目录，不再单独填写“远程目录”；该目录需事先在网盘创建。旧版本保存过的主机地址 + 子目录会在打开设置时自动拼接回完整地址，保存后平滑合并，历史备份路径不变（底层仍兼容 `dir` 字段与旧调用）。

自动备份的“是否到期、失败退避、并发锁、通知”都在服务端判断，区别只在由谁定时唤醒。

#### 本地 / 容器长驻部署：内置调度（默认开启）

用 `npm start`（或 `node server.mjs`、pm2、systemd、Docker 常驻）运行时，进程启动后每 **60 秒**自检一次，**无需再配置系统 Cron 或 `INTERNAL_CRON_TOKEN`**：

1. 后台保存 WebDAV 配置并开启自动备份即可；启动日志会打印 `内置自动备份调度已启用`。
2. 如需关闭，设置环境变量 `BACKUP_INTERNAL_SCHEDULER=off`（`0/false/no/disabled` 同义）。
3. 可选 `SITE_URL=https://你的域名`，让备份元信息与通知链接使用对外地址；缺省回退为 `http://127.0.0.1:端口`。

行为边界：

- 进程在计划时间未运行（关机、重启、容器停止）期间不会备份；恢复后会补最近一个到期点，但不会回溯补齐历史上的每一天。需要 7×24 不遗漏，可用系统定时任务或下方外部 Cron 兜底——它们与内置调度共用同一把持久化锁，不会重复上传。
- 内置调度只挂在长驻 Node 入口 `server.mjs`；EdgeOne / Serverless 实例可能被平台冻结，云端请使用外部 Cron。

#### EdgeOne / Serverless / 外部定时器

云端部署，或希望由外部定时器统一唤醒时，使用 `POST /internal/backup`：

1. 环境变量设置 `INTERNAL_CRON_TOKEN`（建议 `openssl rand -hex 32`），重新部署生效
2. 后台保存 WebDAV 配置并开启自动备份
3. 任选一个外部定时器（腾讯云函数定时触发、cron-job.org、NAS/系统 crontab 等）按下表调用：

| 项 | 值 |
|---|---|
| URL | `https://你的域名/internal/backup` |
| Method | `POST` |
| Header | `x-cron-token: <INTERNAL_CRON_TOKEN>`（兼容 `Authorization: Bearer`） |
| Body | `{}`；强制执行用 `{"force":true}` |
| 频率 | 每 5–15 分钟一次（只是唤醒检查，是否备份由服务端周期决定） |
| 超时 | 25 秒（或平台允许的最大值） |
| 失败重试 | **0 次**（服务端自带 15 分钟失败退避，平台重试只会添乱） |

响应约定（全部 JSON）：

- `200 {ok:true, skipped:"disabled|before_time|already_run|retry_backoff|interval_wait|locked"}`：检查成功、本次无需执行，**不是错误**
- `200 {ok:true, fileName, nextRunAt}`：备份成功
- `401` Token 错误；`404` 未配置 `INTERNAL_CRON_TOKEN`（接口关闭）；`400` 未配置 WebDAV；`422` 执行失败（含中文原因）

行为细节：

- 同一计划时间成功后不重复执行；当天把时间**改晚**会按新时间补跑，改早不重复
- 手动「立即备份」、内置调度与外部 Cron 共用同一把持久化锁（TTL 5 分钟）与同一份运行状态，后台可见上次结果 / 失败原因 / 下次计划
- 文件名带随机后缀（`5iblog-YYYYMMDD-HHMMSS-xxxxxxxx.json`），同秒并发不互相覆盖
- 自动清理**只删除本程序生成的备份文件**，目录里其它 JSON 不受影响；清理失败不影响备份结果
- 配置 `BACKUP_CREDENTIAL_SECRET` 后，WebDAV 密码与备份密码以 `enc:v1` AES-256-GCM 密文存入 KV；旧明文配置继续可读，下次保存自动升级为密文
- 自动备份配置与运行状态**不进入备份导出**；恢复永远由用户在后台选择文件确认，不做自动恢复

### 备份加密密码 vs 凭据密钥（BACKUP_CREDENTIAL_SECRET）

两个密码保护的对象不同，别混淆：

| | 备份加密密码（后台填写） | `BACKUP_CREDENTIAL_SECRET`（环境变量，可选） |
|---|---|---|
| 保护什么 | 上传到网盘的**备份文件内容** | KV 里保存的 **WebDAV 密码 + 备份密码本身** |
| 备份 / 恢复用哪个 | 备份加密、恢复解密都用它 | 不直接参与，仅用于解开 KV 里存的密码 |
| 是否必需 | 可选（留空则明文备份） | 可选（不配置则密码明文存 KV，功能完全不受影响） |

- **备份和恢复始终走「备份加密密码」**。WebDAV 一键恢复会自动取已保存的备份密码解密；「从文件恢复」则手动输入备份密码。
- 不能用备份密码反过来当根密钥加密 KV 里的凭据：无人值守 Cron 需要备份密码，它本身也得存在 KV，用它加密等于钥匙和锁放同一个抽屉，没有实际保护。根密钥必须放在 KV 之外（环境变量）。
- **丢失或更换 `BACKUP_CREDENTIAL_SECRET` 会怎样**：备份文件本身不受影响（只认备份密码）；但自动备份 / Cron 暂停、WebDAV 文件列表与一键恢复不可用（取不到已存密码）。此时「从文件恢复」手动上传备份 + 输入备份密码仍可恢复数据。
- **恢复自动链路**：把原值填回环境变量即可全部复原；或在后台重新填写 WebDAV 密码与备份密码再保存（建议两个都重填）。

### 换机后登录

备份已剔除密码哈希与 2FA：

- **本地**：`node --experimental-sqlite scripts/reset-password.mjs --user admin`（支持 `--create`、`--list`）
- **Edge**：设置 `ADMIN_RESET_TOKEN` 后访问 `/admin/reset`，输入令牌、用户名、新密码
- 重置会关闭 2FA、递增会话版本并注销旧会话

恢复演练：`node --experimental-sqlite tools/backup-restore-drill.mjs`，报告见 `docs/security/backup-restore-drill.md`。

---

## 安全

- **密码**：PBKDF2-SHA256；默认 100k（适配 Edge 200ms CPU）；登录时自动升级旧哈希
- **TOTP**：RFC 6238，绑定/登录动态码，失败次数限制与旧码重放保护
- **会话**：`sessionVersion`，改密/启停 2FA 自动吊销旧会话；Cookie HttpOnly+Secure+SameSite
- **登录限流**：IP+用户名 5 次锁定，用户名维度 50 次阈值；连续失败 3 次后要求 4 位 SVG 验证码（HMAC token，5 分钟，答案不落 KV）；默认不信任客户端代理头
- **评论防护**：蜜罐、去重、频率限制、安全事件记录
- **输出编码**：分类名、页面 slug、归档标题、MCP/API 数据与主题前端统一转义
- **上传**：附件走 Blob/独立 `/upload/`，响应带 `nosniff`；建议额外加魔数校验
- **响应头**：`nosniff`、`Referrer-Policy`、`X-Frame-Options`、`Permissions-Policy`、`CSP-Report-Only`
- **后台/MCP**：支持 IP 白名单；MCP 令牌哈希存储

> CSP 目前是 Report-Only；强制模式需要先清理模板内联脚本。

---

## EdgeOne 限制与适配

| 限制 | 值 | 项目适配 |
|---|---|---|
| 代码包 | 5 MB | 构建产物约 420 KB |
| 请求体 | 1 MB | 附件 950 KB；备份导出 gzip，导入压缩包 ≤ 950 KB、解压后 ≤ 40 MB；超大走 WebDAV |
| CPU | 200 ms | 密码迭代默认 100k；避免单请求重计算 |
| KV | 1 GB / 单值 25 MB / 最终一致最长 60s | 删除/恢复避免依赖立即回读；失败可重建索引 |
| Blob | 1 GB / 单值 25 MB | 附件上传 |

**最终一致性**意味着写入/删除后短时间可能读到旧值。项目已尽量避免“写完立即断言”的流程；后台维护页提供索引重建兜底。

---

## 目录结构

```text
5iblog/
├── src/
│   ├── main.js                 # 路由入口
│   ├── db.js                   # KV 文档数据层、索引、回收站
│   ├── mcp.js                  # MCP JSON-RPC 与 24 个工具
│   ├── backup.js               # 导出/导入/脱敏/回滚
│   ├── backup-crypto.js        # AES-256-GCM
│   ├── security.js             # 限流、IP 解析、安全头、SSRF 校验
│   ├── auth/                   # 密码、会话、TOTP、重置
│   ├── storage/                # 统一存储工厂、KV / PostgreSQL / SQLite / Blob
│   ├── render/                 # Markdown + 5iblog 主题
│   ├── controllers/            # 前台/后台/安装/API/重置
│   └── plugins-builtin/
├── usr/themes/5iblog/assets/   # 主题静态资源
├── scripts/                    # reset-password、package-release
├── tools/                      # 构建、Edge 检查、恢复演练
├── docs/                       # 部署、天气、日志、安全报告
├── edge-functions/             # 构建产物
├── public/                     # 静态输出（构建生成）
├── server.mjs                  # 本地 Node/SQLite 服务
├── build.mjs                   # esbuild
├── edgeone.json
└── Dockerfile / docker-compose.yml
```

---

## 版本与发布

当前版本 **1.11.4**。

```bash
npm run release -- --note "本次改动"
```

- 自动执行 `build:theme` + `build`
- 输出到 `../releases/ddblog-main-v<版本>-<时间>.zip`
- 追加 `releases.json`、`SHA256SUMS.txt`、`RELEASES.md`
- 同版本重复打包会标记为“重新打包”，不覆盖历史
- 排除 `node_modules/`、`data/`

---

## 测试

```bash
npm test
npm run test:sqlite
node tools/edge-runtime-check.mjs
node tools/edge-install-check.mjs
node --experimental-sqlite tools/backup-restore-drill.mjs
```

覆盖：路由、后台、主题、评论、安全、MCP、备份恢复、SQLite、Edge 运行时/安装、E2E。

---

## 日志与观测

- 每个请求输出一行 JSON（`LOG_LEVEL=info`；`error` 只输出异常；`off` 关闭）
- Makers 日志分析不收集 Edge Functions；可用 `cloud-functions/log-ingest.js` 中转
- 配置 `LOG_SINK_URL` 与 `LOG_SINK_TOKEN`（两侧一致）后，在控制台「日志分析 → Cloud Functions」按 `requestId` / `status` / `path` 检索
- 未配置时不转发；转发失败静默，不阻塞请求
- 详见 `docs/edgeone-logging.md`

## 部署检查清单

- [ ] KV 命名空间已创建并绑定为 `BLOG_KV`
- [ ] 构建命令 `npm run build`、输出目录 `./public`、函数目录 `edge-functions/`
- [ ] 需要时绑定 Blob（`5iblog-uploads`）
- [ ] 站点使用 HTTPS，后台/MCP 不裸 HTTP 暴露
- [ ] 设置强随机 `ADMIN_RESET_TOKEN`（不需要时移除）
- [ ] 配置 `CAPTCHA_SECRET`（建议 32+ 位随机串）
- [ ] 确认 EdgeOne 是否注入可信 `x-real-ip`，再决定 `ADMIN_TRUST_PROXY`
- [ ] 备份恢复演练通过；换机恢复后能重置管理员
- [ ] 部署后访问 `/install`、`/admin`、`/mcp` 做一次冒烟检查

---

## 常见问题

**1. `POST /install` 500**

EdgeOne CPU 200ms 下，PBKDF2 600k 可能超时。当前默认 100k；本地可调 `PASSWORD_ITERATIONS`。旧哈希需要重置密码。

**2. 恢复备份后 500 / 全站 500**

旧版把 JSON 字符串写成裸文本，`opt:title/theme` 解析失败。1.7.36+ 已修复；请使用新版本并通过 JSON 上传恢复。若数据已损坏，重新导入或清理 `opt:installed` 重装。

**3. 列表有文章但点开 404（幽灵文章）**

正文已删、索引残留。后台「备份恢复 → 维护 → 重建文章索引」或 MCP `rebuild_index`。

**4. `KvStore Delete failed: system_error_111`**

EdgeOne KV 偶发错误/最终一致性。1.7.37+ 会继续清理索引；若状态仍不一致，用 `rebuild_index` 修复或稍后重试。

**5. Logo 不显示**

旧版 Logo 为空时输出空 `data-src`。1.7.34+ 自动回退 `logo.gif`；也可在站点设置填 Logo URL。

**6. 头像不是 weavatar**

数据库保存了 `JAside_Author_Avatar`（如 `tx.gif`）会覆盖默认。清空该设置才使用 weavatar。

**7. 上传大文件失败**

Edge Functions 请求体 1 MB；经函数上传约 ≤ 950 KB。更大文件需客户端直传 Blob。

**8. 后台被锁**

`ADMIN_ALLOW_IPS` 与 frp/NAT 下 IP 全是 127.0.0.1 时会锁死；改用反代/ PROXY protocol 或先关闭白名单。

---

## 已知差异

- 评论邮件通知（SMTP）未实现；已支持 Webhook 与 Bark 消息通知
- Pingback / XML-RPC 未移植
- 主题配置为 5iblog 常用子集，其余可改 `BLOG_DEFAULTS` 或页脚自定义
- 百度收录检测默认返回未收录占位（第三方接口）
- CSP 仍为 Report-Only
- 后台一键修复目前只重建文章索引，不含评论索引/分类计数

## 致谢

- 腾讯 EdgeOne Pages 提供的边缘运行环境与存储能力
- 5iblog 原主题的视觉与交互设计