// dsh-world 升级后别被版本门禁静默拦掉 —— 启动前校验并补豁免。
//
// 为什么要有它
// ------------
// DSH 的插件门禁：`engines.dsh` 存在时它**单独**决定放行与否，不匹配的版本直接拒绝加载，
// 而且**不报 failed to import**（entry 压根不进树，日志里连 LOADING 都没有）。
// 官方唯一的豁免入口是 profile 自己的 `compatibility.json`：把精确的 `包名@版本`
// 映射到「允许它运行的 DSH 运行时版本列表」（写豁免不改依赖清单、不改包选择、不改 patch 层）。
//
// 2026-12-28 现场：dsh-world 从 0.8.9 升到 0.8.11，0.8.11 的 engines.dsh 收窄到
// `0.3.0-rc.1 || 0.3.0-rc.2`，漏了 rc.3。于是整个世界插件（生活线、闹钟、日程、
// 活动流水、世界提示词、身份锚）全线不加载 —— 外人看到的就是「她呆呆的、一天在空转」。
// 而 boot 日志一切正常（286/286 全激活），只是那 286 个里面没有 dsh-world。
// 这条坑极难发现，所以必须在启动链上放一道确定性检查，别再靠人肉想起来。
//
// 判什么
// ------
// 1. 读实际安装的 dsh-world 版本；
// 2. 读 compatibility.json，看有没有 `dsh-world@<该版本>` 的条目；
// 3. 没有就补一条（值给 0.3.x 的 rc 集合，覆盖当前宿主可能落在的版本）；
// 4. 已经有就不动，打印 ok。
//
// 用法
// ----
//   node scripts/ensure-dsh-world-compat.mjs            # exit 0 已就绪/已补齐
//   node scripts/ensure-dsh-world-compat.mjs --check    # 只查不写，缺了就 exit 1
//   node scripts/ensure-dsh-world-compat.mjs --profile-dir=<dir>
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * 原子写（2026-12-28 审查建议）：先写同目录临时文件再 rename。
 * 直接 writeFileSync 中途断电/被杀会留下半截 JSON，宿主读不动这份豁免就等于世界插件又不加载 —— 代价太大。
 */
function writeFileAtomic(file, text) {
  const tmp = `${file}.tmp-${process.pid}`;
  writeFileSync(tmp, text, 'utf8');
  renameSync(tmp, file);
}

const args = process.argv.slice(2);
const checkOnly = args.includes('--check');
// 两种写法都认（2026-12-28 审查建议：与 patch-dsh-world-identity-anchor.mjs 统一）
const profileArgIndex = args.indexOf('--profile-dir');
const profileDir =
  args.find((a) => a.startsWith('--profile-dir='))?.slice('--profile-dir='.length) ||
  (profileArgIndex >= 0 ? args[profileArgIndex + 1] : '') ||
  'D:/agent-data/.dsh/profiles/desktop';

/** 当前宿主可能落在的 0.3.x 运行时版本。豁免是白名单，多写几个不会放宽到别的版本线。 */
const RUNTIME_VERSIONS = ['0.3.0-rc.1', '0.3.0-rc.2', '0.3.0-rc.3'];

function fail(reason, code = 1) {
  process.stdout.write(`[dsh-world-compat] ${reason}\n`);
  process.exit(code);
}

const worldPkg = join(profileDir, 'node_modules', 'dsh-world', 'package.json');
if (!existsSync(worldPkg)) fail(`找不到 dsh-world 包：${worldPkg}`);

let version;
let enginesRange;
try {
  const pkg = JSON.parse(readFileSync(worldPkg, 'utf8'));
  version = pkg.version;
  enginesRange = pkg.engines?.dsh ?? '';
} catch (error) {
  fail(`dsh-world 的 package.json 读不出来：${error.message}`);
}
if (!version) fail('dsh-world 的 package.json 里没有 version');

const compatPath = join(profileDir, 'compatibility.json');
if (!existsSync(compatPath)) fail(`找不到 compatibility.json：${compatPath}`);

let compat;
try {
  compat = JSON.parse(readFileSync(compatPath, 'utf8'));
} catch (error) {
  fail(`compatibility.json 不是合法 JSON，先手工修好再重启：${error.message}`);
}

const key = `dsh-world@${version}`;

if (Array.isArray(compat[key])) {
  process.stdout.write(
    `[dsh-world-compat] ok  已有豁免 ${key} -> ${compat[key].join(', ')}（engines.dsh = ${enginesRange || '未声明'}）\n`,
  );
  process.exit(0);
}

if (checkOnly) {
  fail(`缺豁免 ${key}（engines.dsh = ${enginesRange || '未声明'}）—— 这会导致整个世界插件不加载`, 1);
}

compat[key] = [...RUNTIME_VERSIONS];
writeFileAtomic(compatPath, JSON.stringify(compat, null, 2) + '\n');
process.stdout.write(
  `[dsh-world-compat] patched  给 ${key} 补了豁免 -> ${RUNTIME_VERSIONS.join(', ')}（engines.dsh = ${enginesRange || '未声明'}）\n`,
);
process.exit(0);
