# 备份恢复演练报告

- 时间：2026-11-28T09:37:43.606Z
- 源数据库：`/workspace/ddblog-main/data/blog.sqlite`
- 在线备份：`/workspace/.drill-2026-11-28T09-37-43/source.sqlite`
- 恢复库：`/workspace/.drill-2026-11-28T09-37-43/restore.sqlite`
- 备份条目：22
- 安装状态：1
- 源文章：Hello 5iblog（cid=1）
- 恢复文章：Hello 5iblog（cid=1）
- 恢复后用户（重置前）：admin（密码哈希=false，2FA=false）
- 重置管理员：密码校验 通过，2FA 已关闭：true
- 结论：**PASS**

> 演练使用 SQLite 在线备份副本与独立空库，未修改线上数据库。备份已确认会剔除密码哈希与 2FA 密钥；换机恢复后需通过 `/admin/reset`（配置 `ADMIN_RESET_TOKEN`）或本地 `scripts/reset-password.mjs` 重置密码。
