#!/usr/bin/env node
/**
 * 版本化打包：每次生成独立 zip，不覆盖历史版本，并持续追加发布清单。
 *
 * 用法：
 *   node scripts/package-release.mjs
 *   node scripts/package-release.mjs --note "本次改动说明"
 *   node scripts/package-release.mjs --no-build          # 跳过构建（使用现有产物）
 *   node scripts/package-release.mjs --no-test           # 跳过本地验收（不推荐）
 *   node scripts/package-release.mjs --version 1.7.21   # 仅覆盖文件名版本，不修改源码
 *
 * 默认流程：构建 → 本地 SQLite 验收 → 全量测试 → 打包。任一验收失败立即中止，不产出 zip。
 *
 * 输出目录：默认 ../releases（可用 RELEASES_DIR 覆盖），包含：
 *   ddblog-main-v<version>-<YYYYMMDD-HHmmss>.zip
 *   releases.json        发布历史（新版本在前）
 *   SHA256SUMS.txt       所有版本的校验和（追加）
 *   RELEASES.md          人类可读的发布记录
 *
 * 约束：zip 排除 node_modules/ 与 data/（避免泄露数据库、会话与依赖目录）。
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const projectDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const workspaceDir = resolve(projectDir, '..');
const releasesDir = process.env.RELEASES_DIR || resolve(workspaceDir, 'releases');
const args = process.argv.slice(2);
const has = (name) => args.includes(`--${name}`);
const valueOf = (name) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};

const pkg = JSON.parse(readFileSync(resolve(projectDir, 'package.json'), 'utf8'));
const configVersion = (readFileSync(resolve(projectDir, 'src/config.js'), 'utf8').match(/VERSION:\s*'([^']+)'/) || [])[1];
const version = String(valueOf('version') || pkg.version || configVersion || '0.0.0').trim();

if (configVersion && configVersion !== version) {
  console.warn(`⚠ package.json(${version}) 与 src/config.js(${configVersion}) 版本不一致，请先统一版本号`);
}

if (!has('no-build')) {
  console.log('▶ 构建主题压缩产物与边缘函数…');
  execFileSync('npm', ['run', 'build:theme'], { cwd: projectDir, stdio: 'inherit' });
  execFileSync('npm', ['run', 'build'], { cwd: projectDir, stdio: 'inherit' });
}

if (!has('no-test')) {
  console.log('▶ 本地验收：SQLite 数据层…');
  execFileSync('npm', ['run', 'test:sqlite'], { cwd: projectDir, stdio: 'inherit' });
  console.log('▶ 本地验收：全量测试…');
  execFileSync('npm', ['test'], { cwd: projectDir, stdio: 'inherit' });
  console.log('✓ 本地验收全部通过');
}

mkdirSync(releasesDir, { recursive: true });
const now = new Date();
const pad = (n) => String(n).padStart(2, '0');
const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
const fileName = `ddblog-main-v${version}-${stamp}.zip`;
const outFile = resolve(releasesDir, fileName);

console.log(`▶ 打包 ${fileName} …`);
execFileSync(
  'zip',
  ['-r', '-q', outFile, basename(projectDir), '-x', `${basename(projectDir)}/node_modules/*`, `${basename(projectDir)}/data/*`],
  { cwd: workspaceDir, stdio: 'inherit' }
);

const bytes = statSync(outFile).size;
const sha256 = createHash('sha256').update(readFileSync(outFile)).digest('hex');
const note = valueOf('note') || '';

const historyFile = resolve(releasesDir, 'releases.json');
const history = existsSync(historyFile) ? JSON.parse(readFileSync(historyFile, 'utf8')) : [];
const rebuild = history.some((item) => item.version === version);
history.unshift({
  version,
  file: fileName,
  bytes,
  sha256,
  createdAt: now.toISOString(),
  kind: rebuild ? 'rebuild' : 'release',
  note,
});
writeFileSync(historyFile, `${JSON.stringify(history, null, 2)}\n`);

appendFileSync(resolve(releasesDir, 'SHA256SUMS.txt'), `${sha256}  ${fileName}\n`);

const md = [
  '# 发布记录',
  '',
  `输出目录：\`${releasesDir}\``,
  '',
  '| 版本 | 类型 | 时间 | 大小 | SHA256 | 文件 | 说明 |',
  '|---|---|---|---|---|---|---|',
  ...history.map((item) =>
    `| v${item.version} | ${item.kind === 'rebuild' ? '重新打包' : '发布'} | ${item.createdAt.replace('T', ' ').slice(0, 19)} | ${(item.bytes / 1024 / 1024).toFixed(2)} MB | \`${item.sha256}\` | \`${item.file}\` | ${item.note || '-'} |`
  ),
  '',
].join('\n');
writeFileSync(resolve(releasesDir, 'RELEASES.md'), md);

console.log('');
console.log(`✓ 版本：v${version}${rebuild ? '（同版本重新打包）' : ''}`);
console.log(`✓ 文件：${outFile}`);
console.log(`✓ 大小：${(bytes / 1024 / 1024).toFixed(2)} MB`);
console.log(`✓ SHA256：${sha256}`);
console.log(`✓ 清单：${resolve(releasesDir, 'releases.json')}`);
console.log(`✓ 记录：${resolve(releasesDir, 'RELEASES.md')}`);