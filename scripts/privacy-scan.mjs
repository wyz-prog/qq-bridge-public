#!/usr/bin/env node
// 发布前隐私与敏感信息扫描（**离线、只读、不联网**）。
//
// 2026-12-27：首行必须是上面那行 shebang。它是 npm 包 `privacy-scan` 的 bin 本体，
// npm 的 cmd-shim 靠首行 `#!` 决定 Windows 上的 .cmd/.ps1 shim 要不要带 node；
// 没有 shebang 时生成的 shim 会直接执行 `privacy-scan.mjs` 本身，而 .mjs 不在 PATHEXT 里，
// cmd 就把它交给 ShellExecute（本机当时落到 Trae）——表现是每跑一次 `npx privacy-scan`
// 弹一次编辑器，脚本还什么都没干。别删这行。
//
// 为什么需要它：这个项目在一台真实机器上跑过，工作树里散落着真实 QQ 号、群号、本机绝对路径、
// 令牌、以及个人化的人格卡内容。任何一次"忘了 gitignore 就直接推"都会把这些永久写进公开仓库历史
// ——而 Git 历史里的东西删提交是删不掉的（还会被 fork 保留）。
//
// 工作方式：扫描**将要被提交的内容**（`git ls-files` 的文件 + 未跟踪但没被 ignore 的文件），
// 逐条匹配规则；命中即失败（退出码 1），并只打印**脱敏后的片段**（绝不回显凭据本身）。
//
// 用法：
//   node scripts/privacy-scan.mjs                # 扫描当前工作树（推荐：提交前/发布前）
//   node scripts/privacy-scan.mjs --tracked-only # 只扫 git 已跟踪文件
//   node scripts/privacy-scan.mjs --staged        # 只扫本笔暂存（提交闸里用，别会话的改动不算你的）
//   node scripts/privacy-scan.mjs --json         # 机读输出
//
// 规则来源：`scripts/privacy-rules.json`（可自己加；里面的值是**你机器上的真实标识**，不入库）。

import fs from 'node:fs';
import { gitBin, repoRootOr, pkgNameOf } from './lib/git-bin.mjs';
import { pickLang, MSG, ruleLabel } from './lib/privacy-lang.mjs';
import { machineRules } from './lib/machine-rules.mjs';
const GIT_BIN = gitBin();
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const argvOf = (n, d = null) => {
  const a = process.argv.slice(2).find((x) => x.startsWith(`--${n}=`));
  return a ? path.resolve(a.split('=').slice(1).join('=')) : d;
};
// 默认搜索根：主仓内沿用脚本相对位置（行为不变），装成 npm 包后改问「当前目录属于哪个仓」。
// 2026-12-27 实测：原写法装成包后是 node_modules/privacy-scan —— 扫包自己，
// 干净目录里放一行 `-----BEGIN … PRIVATE KEY-----` 也报「扫描 8 个文件 / ✅ 没有新增敏感信息 / exit 0」。
// 8 个文件正是这个包自己的 src+README+action.yml+demo.svg。git-guards 五道闸踩的是同一个坑，
// 解在 lib/git-bin.mjs 的 repoRootOr() 里，三个发布包共用同一处，别再各自实现。
const ROOT = argvOf('root', repoRootOr(path.resolve(__dirname, '..')));
// 显式 --root 是「我就要扫这里」（发布闸 publish-guard.mjs 就是这么扫包目录的），
// 这种正当用途不能被下面那条防复发判据拦；只有默认推导出来的根才判。
const ROOT_EXPLICIT = argvOf('root', null) !== null;

// 输出语言：默认中文（仓内 7 条断言与各道闸吃的是中文），--lang=en / PRIVACY_SCAN_LANG=en 才切英文。
const LANG = pickLang();
const M = MSG[LANG];
const label = (n) => ruleLabel(n, LANG);

// 防复发判据：万一以后有人在默认值上又退回「脚本相对位置」，当搜索根恰好是包自身时必须红。
// 判据用 package.json 的 name === 本包名，比按路径猜 node_modules 稳（pnpm/yarn 布局各不相同）。
function looksLikeOwnPackage(dir) {
  return pkgNameOf(dir) === 'privacy-scan';
}
const RULES_FILE = argvOf('rules', path.join(__dirname, 'privacy-rules.json'));
// 口子基线（2026-13）：老泄漏已经公开、删不掉历史，也不该让闸门永远红。
// 记一份"截至今天已知的命中指纹"，之后只拦**新增**；存量单独报一行数，不当失败。
const BASELINE_FILE = argvOf('baseline');
const UPDATE_BASELINE = argvOf('update-baseline');
const args = process.argv.slice(2);
// 对外包的 bin 就是这个入口：--help 只打用法并 exit 0。不碰任何文件，也不是"跑一遍默认逻辑"。
// 2026-12-25 补：之前没有这个分支，外部用户敲 --help 会静默什么都不做、exit 0——第一句问用法就吃个哑巴。
if (args.includes('--help') || args.includes('-h')) {
  console.log(M.help.join('\n'));
  process.exit(0);
}
const trackedOnly = args.includes('--tracked-only');
// 2026-12-24 补：--staged 只扫本笔暂存（提交闸里用，避免把别会话的未提交改动算成本笔失败）。
const stagedOnly = args.includes('--staged');
const asJson = args.includes('--json');

// 2026-12-25：认不出来的参数一律报错退出，不许静默按默认逻辑跑。
// 为什么：默认行为就是「扫全库」，用户敲错一个字母（比如 --stage、--base=）时静默忽略，
// 结果要么白扫一遍要么根本没扫到他以为的范围——同样的事故在运维脚本上已经把全量推出去过。
{
  const KNOWN = ['--help', '-h', '--staged', '--tracked-only', '--json'];
  // 2026-12-28 补 --rules=：RULES_FILE 一直支持它（第 60 行），但白名单没列，外部用户想给
  // 自己的放行表就被"不认识这些参数"挡回去，只能改包内文件（= 改了下次 npm i 就没）。
  const KNOWN_PREFIX = ['--baseline=', '--update-baseline=', '--root=', '--lang=', '--rules='];
  const bad = args.filter((a) => a.startsWith('-') && !KNOWN.includes(a) && !KNOWN_PREFIX.some((p) => a.startsWith(p)));
  if (bad.length) {
    console.error(M.unknownArgs(bad.join(' ')));
    console.error(M.usageLine);
    process.exit(2);
  }
}

// 搜索根指向包自身 = 这一跑什么都没查（详见 ROOT 定义处 2026-12-27 的实测）。宁可红，不许静默绿。
if (!ROOT_EXPLICIT && looksLikeOwnPackage(ROOT)) {
  for (const line of M.ownRoot(ROOT)) console.error(line);
  process.exit(2);
}

// 带凭据的 URL / 连接串认哪些协议（2026-12-28 补）。
// 现场：只写 `https?://` 时，mysql / postgres / mongodb 的『用户:口令@主机』形态连接串
// 全部漏报——它们在 .env.example、docker-compose、ORM 配置里比 http 带凭据还常见，
// 漏掉等于这道规则只保护了一半。
// 注意：这段注释本身会进公开包并被本规则扫一遍，所以这里只能写占位形态，不能写带真口令的示例。
const CRED_URL_SCHEMES = 'https?|ftps?|sftp|mysql|mariadb|postgres(?:ql)?|mongodb(?:\\+srv)?|rediss?|amqps?|mssql|sqlserver|clickhouse|kafka|ldaps?|smtps?|imaps?';
const CRED_URL_RE = `(?:${CRED_URL_SCHEMES})://[^/\\s:@]+:[^/\\s:@]+@`;
const CRED_URL_PREFIX_RE = new RegExp(`^(?:${CRED_URL_SCHEMES})://`, 'i');
const CRED_URL_USER_RE = new RegExp(`^(?:${CRED_URL_SCHEMES})://([^/\\s:@]+):([^/\\s:@]+)@`, 'i');

// 默认规则：即使没有 privacy-rules.json 也能挡住最常见的一类泄漏。
const DEFAULT_RULES = {
  comment: '默认规则。请把 privacy-rules.json 加进 .gitignore（它含你的真实 QQ 号/路径），本文件是脱敏模板。',
  deny: [
    { name: '本机绝对路径（Windows 用户目录）', pattern: '[A-Za-z]:\\\\Users\\\\[^\\\\\\s"\'`]{2,}', flags: 'i' },
    { name: '本机绝对路径（非系统盘的顶层目录）', pattern: '(?<![A-Za-z0-9])(?!C:)[A-Za-z]:\\\\[^\\\\\\s"\'`|<>]{2,}\\\\', flags: 'i' },
    // 2026-13 修正：QQ 号就是纯数字，而 isNoise 把纯数字当噪音 ⇒ 这条规则以前**永远不生效**。
    // 但裸数字在源码里遍地（604800000 这种 9 位常量会把闸门冲垮），所以改成"带上下文才算"：
    // 命中值前 24 个字符里必须出现「群/QQ/号/账号」这类提示词。
    { name: 'QQ 号/群号（9-10 位连续数字）', pattern: '(?<![0-9])[1-9][0-9]{8,9}(?![0-9])', flags: '', needsContext: '(?:群|QQ|qq|号|账号|uin|private|group)', allowPlainDigits: true },
    // 真实凭据是**高熵**的；`dea3ce8c408a...` 这种 40 位全 hex 是 git commit SHA，
    // 报它属于纯粹的噪音（会让整个扫描被无视）。所以只报"含非 hex 字符的长串"。
    { name: '疑似令牌/密钥（高熵串）', pattern: '(?<![0-9a-zA-Z])[0-9a-zA-Z_-]{32,}(?![0-9a-zA-Z])', flags: '', requireNonHex: true },
    // 凭据赋值：**空值/占位符不算**（`accessToken: ''` 是模板常态，报它只会制造噪音）。
    // 2026-12-19 补：右侧是**函数调用**（`apiKey = readCredential('X')`）也不算——那不是字面量密钥，
    // 是"从凭据库读"。负向前瞻放在值起点，只跳过"标识符后紧跟左括号"这一种形态。
    { name: '疑似凭据赋值（有实际值）', pattern: '(?:access[_-]?token|api[_-]?key|password|passwd|secret)["\']?\\s*[:=]\\s*["\']?(?![A-Za-z_$][\\w$]*\\()[A-Za-z0-9_\\-./+=]{12,}', flags: 'i' },
    { name: '私钥头', pattern: '-----BEGIN [A-Z ]*PRIVATE KEY-----', flags: '' },
    { name: '带凭据的 URL', pattern: CRED_URL_RE, flags: 'i' },
  ],
  // 这些文件本来就不该进公开仓库；出现即失败（无论内容）。
  denyFiles: ['config.json', 'state/', 'audio/', '*.log', '*.bak', '*.bak-*', 'roles/*.md.bak*'],
  // 值级放行（2026-12-13 补，解决旧版 allowPaths"按文件粒度放行 = 整文件不再检查"的粗口子）：
  // 只对**这个命中值本身**匹配，命中就跳过，不放过同文件里别的句子。
  allowPatterns: [
    // 项目自身的固定目录：README/指南里写 `/srv/qq-bridge\…` 是部署路径约定，不是本机私料。
    '^[A-Za-z]:\\\\(qq-bridge|agent-data|memory-kernel|kb-library|workbuddy)\\\\',
    // 本机软件/工作目录（2026-13 补）：DSH 装 `/srv/DSH-Desktop`、豆包 `/srv/Doubao`、node `/srv/tools\node`、
    // 备份 `/srv/backups`、临时 `/srv/tmp`、对照源 `/srv/dsh-world-src`、工作树 `/srv/qq-bridge-wt`。
    // 这些只说明"装在 D 盘"，不含用户名/账号/内容，按公开口径不算私料。
    '^[A-Za-z]:\\\\(qq-bridge(?:-wt|-studio)?|tools|DSH-Desktop|Doubao|backups|tmp|dsh-world-src|path|edge-[a-z0-9-]+)(?:\\\\|$)',
    // 依赖锁里的 integrity 基64 是公开校验和，不是密钥。
    '^sha512-',
    // 审计用的常量名/文件名（如 AUDIT_FILE_MARK、AUDIT_2026-10-18_MEDIA_AND_WATERMARK.md）
    '^AUDIT_[A-Za-z0-9._-]+$',
    // DSH 会话目录的编码名（`--D-qq-bridge-state-slang-agent--`）：这是把路径压成目录名的约定，不是路径泄露
    '^--[A-Za-z]-',
    // 字段引用（`d.access_token` / `o.accessToken` / `record.payload.secret`）：没有值，只有属性链
    '^[A-Za-z_$][\\w$]*(?:\\.\\w+)+$',
    // 键 = 属性引用（`access_token: d.access_token` / `secret = record.payload.secret`）：
    // 值必须是**带点的属性链**才算引用；像 `password: hunter2` 这种真值是裸串，不被放行。
    '^(?:access[_-]?token|refresh[_-]?token|api[_-]?key|password|passwd|secret|accessToken)\\s*[:=]\\s*[A-Za-z_$][\\w$]*(?:\\.\\w+)+$',
    // 占位写法：讲脱敏规则的文档必然要举例 `/home/user\`，这是模板不是私料。
    '^[A-Za-z]:\\\\Users\\\\<',
    // 2026-12-23 补：省略号写法 `/srv/...\audio\xxx.mp3`（示例路径，真实路径不会有一个叫 `...` 的目录）。
    // 导出物自检时它是唯一一处红，属文档举例；不放过它会让公开仓永远发布不出去。
    '^[A-Za-z]:\\\\\\.\\.\\.\\\\',
    // ── 以下四条 2026-12-19 补（v5.120）：高熵/赋值规则的**结构性误报**，命中值本身是标识符或文件名 ──
    // 证据：镜像出口闸一次报 57 条新命中，逐条看下来 19 处去重里，这几类全不是凭据：
    //   ① `createEnqueuePendingWakeReasonV2` 这种 camelCase 函数名（32 字符、含大写与数字）；
    //   ② `test-commit-msg-…` 这种 kebab 文件名（纯小写 + 连字符）；
    //   ③ `config…-…` 这种带日期后缀的备份名（连字符 + 大写 + 数字混排）；
    //   ④ `const apiKey = readCredential('ZHIPU_API_KEY')` —— 右侧是函数调用，不是字面量密钥。
    // 风险说清：①②③ 都要求"结构像标识符/文件名"（多段驼峰 / ≥4 段 kebab / 同时含连字符+大写+数字），
    // 随机密钥撞上这些形态的概率极低；即便漏了还有 secret-scan 自带的 gitleaks 一级兜底。
    // 真私料（本机盘符路径、QQ 号）不在此列，本轮是逐行改成占位，没走放行。
    '^[a-z][a-z0-9]*(?:[A-Z][a-z0-9]*){2,}$',
    '^[a-z][a-z0-9]*(?:-[a-z0-9]+){3,}$',
    '^(?=.*-)(?=.*[A-Z])(?=.*\\d)[A-Za-z0-9-]{20,}$',
    // PowerShell cmdlet 名（`动词-大驼峰名词`，如 Get-DeliveryOptimizationPerfSnap）：
    // 结构是「大写动词起手 + 连字符分段」，不是密钥；随机令牌不会是这个分段连字符形态。
    '^[A-Z][a-z]+(?:-[A-Za-z0-9]+)+$',
  ],
  // 路径/整行匹配到这些就跳过（脱敏模板、示例、测试夹具、已声明含占位符的文档）。
  // 注意：这是**误报白名单**，不是"这些文件不用检查"——加入前先确认里面确实只有占位数据。
  allowPaths: [
    'scripts/privacy-', 'config.example.json', 'package-lock.json', 'src/sensitive.js',
    // 2026-12-24：privacy-scan 自己的脱壳产物（plugins/privacy-scan/pkg/）。
    // 里面全是规则文本——QQ 号正则、Windows 用户目录正则——被自己判成私料是结构性的误报。
    // ⚠️ 代价：这个目录以后整体不再被扫。若哪天往里写了真实本机路径，闸不会报。
    // 判据：这个目录只放源码与文档，不放任何本机数据文件；加文件前先想这一点。
    'plugins/privacy-scan/pkg/',
    // 2026-12-23 补：`package-lock.json` 只锚定根目录，子包的锁文件（src/mcp-stardew/package-lock.json）
    // 一直被判成"高熵串"泄漏。锁文件的 integrity/base64 校验和是公开值，不是凭据。
    'src/mcp-stardew/package-lock.json',
    // 构建产物（压缩后的前端包）：一片 32+ 的长串，属结构性噪音，逐条看没有意义。
    // 代价：该文件整份不再检查——它不进公开导出（export 白名单只有各插件 .mjs），所以只影响私有仓。
    'public/console.html',
    // 测试夹具/回归脚本：里面是刻意构造的假 ID 与假凭据
    'scripts/test-', 'scripts/console-ui-', 'scripts/fixtures/', 'scripts/audit-bridge-harness.mjs',
    'scripts/check-onebot-status.mjs', 'scripts/send-test-group.mjs', 'scripts/send-voice.mjs',
    'scripts/setup-dsh.mjs', 'scripts/patch-', 'scripts/verify-', 'scripts/probe-',
    // ── 以下三项来自一次独立复核：在**全新克隆**里扫描会报 15 条命中，全部是误报，
    //    但它们此前只写在本地 privacy-rules.json（不入库）里，所以对外部验证者而言
    //    这道闸门永远是红的。把误报放进来，闸门才是可用的。
    //    逐条依据：docs/guides/PRIVACY.md 是**讲解脱敏规则**的文档，里面的
    //    `/home/user\…` / `https://user:pass@host` / `-----BEGIN … PRIVATE KEY-----`
    //    就是它要举例的占位符；src/bridge.js:1706 是注释里的示例 `/srv/...\audio\xxx.mp3`；
    //    src/bridge.js 的 `accessToken:` 与 src/dsh-client.js 的 `secret =` 命中的都是
    //    **运行时从配置/凭据文件读取**的赋值，源码里没有任何凭据字面量。
    //    ⚠️ 代价必须说清：allowPaths 是**按文件**粒度放行的，所以 bridge.js / dsh-client.js
    //    今后新增的真实泄漏不会被扫出来。要收紧，正确做法是给扫描器加
    //    「文件 + 规则名」粒度（或让凭据规则只认高熵字面量），而不是继续往这里加文件。
    'docs/guides/PRIVACY.md', 'src/bridge.js', 'src/dsh/dsh-client.js',
  ],
};

// 2026-12-23 补（出口闸空转的根因）：本机标识规则不再指望手写的 privacy-rules.json。
// 现场证据：那个文件被 .gitignore 且从没生成过 ⇒ 闸门只剩默认规则；探针文件同时写
// `const KEY = 'private:<QQ号>'` 与 `/home/user/.dsh`，扫描器照样报"没有新增敏感信息"、exit 0。
// 因为纯数字用户名被 isNoise 的"文件名/数字噪音"分支吃掉、正斜杠用户目录不匹配反斜杠规则。
// 现在改成从运行环境自动推：新增插件/新增文件只要写了本机用户名或用户目录就会被拦，不靠人记得配 json。
// 2026-12-24：实现搬到 scripts/lib/machine-rules.mjs，入库口 commit-own.mjs 也 import 同一份，
// 脱敏判据与这里不再各写一遍（口径漂移会导致「入库放行、出口照拦」）。
// 规则说明见 lib 里那段注释：① 用户目录路径 ② 裸用户名。

function loadRules() {
  const machine = machineRules();
  if (!fs.existsSync(RULES_FILE)) return { ...DEFAULT_RULES, deny: [...machine, ...DEFAULT_RULES.deny], fromFile: false };
  try {
    const raw = JSON.parse(fs.readFileSync(RULES_FILE, 'utf8').replace(/^\uFEFF/, ''));
    return {
      ...DEFAULT_RULES,
      ...raw,
      deny: [...machine, ...(raw.deny ?? []), ...DEFAULT_RULES.deny],
      denyFiles: [...(raw.denyFiles ?? []), ...DEFAULT_RULES.denyFiles],
      allowPaths: [...(raw.allowPaths ?? []), ...DEFAULT_RULES.allowPaths],
      allowPatterns: [...(raw.allowPatterns ?? []), ...DEFAULT_RULES.allowPatterns],
      fromFile: true,
    };
  } catch (error) {
    console.error(M.rulesParse(RULES_FILE, error?.message ?? error));
    process.exit(2);
  }
}

/** 收集候选文件：git 已跟踪 + 未跟踪但未被 ignore 的。git 不可用时退化为目录遍历。 */
function listFiles() {
  const git = (a) => {
    const res = spawnSync(GIT_BIN, a, { cwd: ROOT, encoding: 'utf8', timeout: 60000, windowsHide: true });
    if (res.error || res.status !== 0) return null;
    return (res.stdout ?? '').split('\n').map((s) => s.trim()).filter(Boolean);
  };
  const tracked = git(['ls-files']);
  if (tracked) {
    // 2026-12-24 补（0.1.1，接进 pre-commit 时暴露的真缺口）：钩子里若扫全工作树，
    // 别的会话改了没提交的文件也会算到本笔头上，「✘ 闸失败」指着一个你根本没碰的文件，
    // 人只会去关闸。--staged 只看本笔要提交的路径（--cached --name-only --diff-filter=ACMR，
    // 删掉的 A/D 里 D 不该再读、A/C/M/R 才是要进快照的内容），与「提交前拦新增私料」语义一致。
    if (stagedOnly) {
      const staged = git(['diff', '--cached', '--name-only', '--diff-filter=ACMR']);
      if (staged) return { files: staged, via: 'git diff --cached --name-only --diff-filter=ACMR' };
      // 拿不到暂存清单（如无索引的精简环境）时退回全量，不当成「没有文件要扫」而假绿。
    }
    if (trackedOnly) return { files: tracked, via: 'git ls-files' };
    const others = git(['ls-files', '--others', '--exclude-standard']) ?? [];
    return { files: [...new Set([...tracked, ...others])], via: 'git ls-files' };
  }
  // git 不可用（沙箱禁止 spawn / 没装 git / 不是仓库）：退化为目录遍历 + 读 .gitignore。
  // 这样脚本在任何环境下都能给出**有意义的**结果，而不是一句"拿不到文件列表"。
  const ignores = readGitignorePatterns();
  const out = [];
  const seen = new Set();
  const MAX_DEPTH = 24;
  const MAX_FILE_BYTES = 8 * 1024 * 1024;
  const walk = (dir, rel, depth) => {
    if (depth > MAX_DEPTH) return;
    // 真实存在的坑：本仓库里 `state/setup-dsh-test-home/plugins/qq-mode-console` 是一个
    // **junction**，指回仓库自身 ⇒ 朴素遍历会无限递归。所以必须显式跳过所有 reparse point
    // （junction / 符号链接）。Windows 上 Node 的 Dirent.isSymbolicLink() 对 junction 不可靠，
    // 因此这里直接看 lstat 的 ReparsePoint 属性，再用 realpath 去重兜底。
    let real;
    try { real = fs.realpathSync(dir); } catch { return; }
    if (seen.has(real)) return;
    seen.add(real);
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const childRel = rel ? `${rel}/${e.name}` : e.name;
      if (SKIP_DIRS.has(e.name) || SKIP_DIRS.has(childRel)) continue;
      if (ignores.some((re) => re.test(childRel) || re.test(`${childRel}/`))) continue;
      const abs = path.join(dir, e.name);
      let st = null;
      try { st = fs.lstatSync(abs); } catch { continue; }
      if (st.isSymbolicLink() || (st.attributes !== undefined && (st.attributes & 0x400) !== 0)) {
        // 0x400 = FILE_ATTRIBUTE_REPARSE_POINT
        continue;
      }
      if (st.isDirectory()) walk(abs, childRel, depth + 1);
      else if (st.isFile()) {
        if (st.size > MAX_FILE_BYTES) continue;
        out.push(childRel);
      }
    }
  };
  walk(ROOT, '', 0);
  return { files: out, via: `目录遍历（git 不可用，已尽力套用 .gitignore；跳过 ${seen.size} 个真实目录）` };
}

// 永远跳过的目录：依赖、缓存、git 元数据、以及**用户数据**（后者的处理方式是"出现即报错"，
// 见 denyFiles，不需要进去扫内容）。少跳一个目录就可能让扫描去读几十万行依赖代码。
const SKIP_DIRS = new Set([
  '.git', 'node_modules', '.npm-cache', '.cache', 'dist', 'build', 'coverage',
  'state', 'audio', 'assets/vendor',
]);

/** 把 .gitignore 里"简单形态"的规则转成正则（够用即可：目录名、文件名、*.ext、/path）。 */
function readGitignorePatterns() {
  let text = '';
  try { text = fs.readFileSync(path.join(ROOT, '.gitignore'), 'utf8'); } catch { return []; }
  const out = [];
  for (let line of text.split('\n')) {
    line = line.trim();
    if (!line || line.startsWith('#') || line.startsWith('!')) continue;
    const p = line.replace(/^\//, '').replace(/\/$/, '');
    if (!p) continue;
    // 关键点：`*.log` 这类"只有 basename 通配"的规则要匹配**任意目录下**的同名文件，
    // 而不是拼成 `^*\.log`（那是个非法正则）。含 `/` 的规则按路径前缀匹配。
    const hasSlash = p.includes('/');
    const base = hasSlash ? p : path.basename(p);
    const baseRe = globToRe(hasSlash ? p : base).source;
    try {
      out.push(hasSlash
        ? new RegExp(`(?:^|/)${baseRe}(?:/|$)`)
        : new RegExp(`(?:^|/)${baseRe}$`));
    } catch { /* 忽略无法解析的规则 */ }
  }
  return out;
}

const BINARY_EXT = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.mp4', '.webm', '.wav', '.mp3', '.ico', '.zip', '.tgz', '.exe', '.dll', '.node', '.woff', '.woff2', '.ttf', '.zstd']);

function looksBinary(buf) {
  const n = Math.min(buf.length, 4096);
  for (let i = 0; i < n; i++) if (buf[i] === 0) return true;
  return false;
}

function mask(snippet) {
  // 只保留头尾，中间打码——报告本身不能成为泄漏源。
  const s = String(snippet).replace(/[\r\n]+/g, ' ').trim();
  if (s.length <= 12) return s.replace(/./g, '*');
  return `${s.slice(0, 6)}…${s.slice(-4)}`;
}

function globToRe(glob) {
  const esc = glob.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*\*/g, '\u0000').replace(/\*/g, '[^/]*').replace(/\u0000/g, '.*');
  return new RegExp(`^${esc}$`);
}

const rules = loadRules();
if (process.env.QQ_BRIDGE_PRIVACY_DEBUG) console.error('[privacy-scan:debug] rules loaded');
const listed = listFiles();
if (process.env.QQ_BRIDGE_PRIVACY_DEBUG) console.error(`[privacy-scan:debug] listed ${listed.files.length} files via ${listed.via}`);
const files = listed.files;
if (!files.length) {
  // 2026-12-24 补：--staged 且本笔暂存为空，是「这次没东西要提交」，不是扫描失败——
  // 若也判 2，钩子里任何一笔暂存为空的提交都会被闸挡住（实测踩到：暂存 0 文件时 exit 2）。
  if (stagedOnly && listed.via.startsWith('git diff --cached')) {
    console.error(M.skipEmpty);
    process.exit(0);
  }
  console.error(M.noFiles);
  process.exit(2);
}

const allowRe = rules.allowPaths.map((p) => (p.includes('*') ? globToRe(p) : new RegExp(`^${p.replace(/[.+^${}()|[\]\\]/g, '\\$&')}`)));
const allowValueRes = (rules.allowPatterns ?? []).map((p) => {
  try { return new RegExp(p); } catch (error) { console.error(M.badAllowPattern(p, error.message)); return null; }
}).filter(Boolean);
const denyFileRes = rules.denyFiles.map((p) => ({ glob: p, re: globToRe(p) }));

const findings = [];
// 2026-12-24 审查挑出的高（243492e9，privacy-scan.mjs:180）：「闸读工作树、提交的是 index」会假绿——
// --staged 只给出了文件名，内容却 still 用 fs.readFileSync 读工作树；把 index 里的脏版本 git add 进
// 去、再在工作树改干净，闸报绿而历史里已经带私料。所以 --staged 下内容必须读**暂存快照**
// （git cat-file -p :<path>），与 json-gate 同口径。
const STAGED_BLOB = listed.via.startsWith('git diff --cached');
const readStagedBlob = (rel) => {
  const res = spawnSync(GIT_BIN, ['cat-file', '-p', `:${rel}`], { cwd: ROOT, maxBuffer: 1 << 28, windowsHide: true });
  if (res.error || res.status !== 0) return null;
  return res.stdout;
};
// 扫不完的「文件×规则」（2026-12-23 补）：以前碰到病态正则或超大文件就只打一行警告然后继续，
// 结论照样显示"没有新增敏感信息"——对大文件来说等于闭着眼放行。截断 = 不确定，不确定就必须红，
// 且**不受基线放行**（否则它会像存量一样被登记成"已知"，漏检就永久化了）。
const incomplete = [];
for (const rel of files) {
  const normalized = rel.split(path.sep).join('/');
  // ① 文件级：本来就不该出现的文件
  for (const { glob, re } of denyFileRes) {
    if (re.test(normalized)) findings.push({ kind: 'file', rule: `不应入库的文件（${glob}）`, file: normalized, masked: '' });
  }
  if (allowRe.some((re) => re.test(normalized))) continue;
  if (BINARY_EXT.has(path.extname(normalized).toLowerCase())) continue;
  const abs = path.join(ROOT, rel);
  let buf;
  if (STAGED_BLOB) {
    buf = readStagedBlob(rel);
    if (!buf) continue; // 暂存里取不到（被删/子模块）：不判，别把「读不到」说成「干净」
  } else {
    try { buf = fs.readFileSync(abs); } catch { continue; }
  }
  if (looksBinary(buf)) continue;
  const text = buf.toString('utf8');
  // ② 内容级：一个文件里同一规则最多报 3 处（带行号），方便直接定位；不要把整文件刷屏。
  for (const rule of rules.deny) {
    let re;
    // 必须强制带 g：下面靠 re.lastIndex 推进，没有 g 时 exec 永远返回同一处、lastIndex 无效，
    // 会变成"同一处匹配被反复取到直到撞上时间上限"——看起来在扫，实际每文件每规则只看了第一个命中。
    const ruleFlags = (rule.flags ?? '').includes('g') ? rule.flags : `${rule.flags ?? ''}g`;
    try { re = new RegExp(rule.pattern, ruleFlags); }
    catch (error) { console.error(M.badRule(rule.name, error.message)); continue; }
    re.lastIndex = 0;
    let m;
    let hits = 0;       // 已上报的命中数（上限 50，防刷屏；超了记 incomplete，不沉默）
    let total = 0;      // 通过所有过滤的**真实命中总数**（不受上报上限影响）
    let attempts = 0;   // 正则**总迭代次数**（含被过滤掉的），只用于报错信息
    const started = Date.now();
    // 唯一的中断条件是**时间**（15s）：它只可能由病态正则/超大文件触发，触发即"没扫完"，必须红。
    // 这里不设迭代次数阀 —— 带 g 之后 lastIndex 正常前进，次数阀拦不住任何真问题，只会制造
    // 「静默截断但仍报绿」的口子（这正是上一版被审出来的高危缺陷）。
    // swept 用显式标志，不用"总耗时>=15s"反推：正常扫完的大文件也可能耗时超过 15s，
    // 那会被误判成"没扫完"→ 假红（审查回执里的可选改进 1 就是这个）。
    // 2026-12-24 补（审查建议 e0c15d6，收中）：只按 15s 超时判「没扫完」不够——正则回溯
    // 爆炸时 exec 次数会先炸到几万次而时钟还没走完，那种情况同样扫不完，也必须判红。
    let swept = true;
    for (;;) {
      if (Date.now() - started >= 15000 || attempts >= 50000) { swept = false; break; }
      m = re.exec(text);
      if (m === null) break;
      attempts += 1;
      const value = m[0];
      if (m.index === re.lastIndex) re.lastIndex += 1; // 空匹配保护
      if (rule.needsContext) {
        const before = text.slice(Math.max(0, m.index - 24), m.index);
        let ctx = null;
        try { ctx = new RegExp(rule.needsContext, 'i'); } catch { ctx = null; }
        if (ctx && !ctx.test(before)) continue;
      }
      if (isNoise(value, rule)) continue;
      if (allowValueRes.some((ar) => ar.test(value))) continue;
      total += 1;
      if (hits >= 50) continue; // 只限制"打印/登记条数"，不停止扫描
      hits += 1;
      const line = text.slice(0, m.index).split('\n').length;
      // 指纹只进 --json/基线文件，不印到屏幕：用来认"同一条老泄漏"而不是"新泄漏"。
      const fp = crypto.createHash('sha1').update(`${normalized}|${rule.name}|${value}`).digest('hex').slice(0, 12);
      findings.push({ kind: 'content', rule: rule.name, file: normalized, line, masked: mask(value), fp });
    }
    // 两种"结论不完整"都必须红，且基线不能放行（否则漏检会被登记成"已知"永久化）：
    //   ① 时间到还没扫完 —— 这条规则对这个文件跑不动；
    //   ② 命中超过上报上限 —— 剩下的命中没被登记，等于没看。
    const timedOut = !swept;
    const overflow = total > 50;
    if (timedOut || overflow) {
      const why = timedOut ? `${attempts} 次尝试 / ${Date.now() - started}ms 未扫完` : `命中 ${total} 处，超过上报上限 50`;
      incomplete.push({ rule: rule.name, file: normalized, attempts, ms: Date.now() - started, total, reason: timedOut ? 'timeout' : 'overflow' });
      console.error(M.incompleteWarn(normalized, label(rule.name), why));
    }
  }
}

/**
 * 噪音过滤：把**明显不是秘密**的命中挡掉。
 *
 * 为什么必须做：一个"什么都报"的扫描器等于没有扫描器——用户看两眼就不看了。
 * 这里挡掉的三类是实测出来的主要噪音源：
 *   - 全 hex 的长串：git commit SHA（`dea3ce8c408a…`）而不是密钥；
 *   - 全大写下划线的长串：环境变量名 / 常量名（`PLAYWRIGHT_MODULE`）；
 *   - 连字符/点号分隔的小写长串：文件名/包名/路径片段（`bridge.js.bak-20260821-1722-currentRoleHint`）。
 * 真凭据是**混合大小写 + 数字**的高熵串，因此下面要求"同时含小写与大写与数字"。
 */
function isNoise(value, rule) {
  // 本机标识（用户名/用户目录）是确定性私料，不走噪音判定——纯数字用户名会被下面的"路径片段"分支吃掉。
  if (rule.machineId) return false;
  // 规则源码/模板：命中值本身带正则结构（`[^/\s:@]+` 这类），不可能是一个真的带凭据 URL。
  // 现场：scripts/privacy-scan.mjs 被导出到公开仓时，"带凭据的 URL"规则命中它自己的正则字面量 3 次。
  if (CRED_URL_PREFIX_RE.test(value) && /[[\](){}^$\\*+]/.test(value)) return true;
  // 占位示例：文档里必然写 `https://user:pass@host` 模板。用户名段是 user/token 这类通名时，
  // 只有口令段也是占位/低熵才吞；口令段若是混大小写+数字的高熵真凭据，不能按占位噪音放掉。
  // 2026-12-28：协议前缀改用与规则同一份 CRED_URL_SCHEMES，否则 `mysql://user:pass@host`
  // 这类占位示例会绕过"通名用户名"判断，变成新的假红。
  const credUser = value.match(CRED_URL_USER_RE);
  if (credUser && /^(?:user|username|usr|login|token|key|your[-_]?\w+)$/i.test(credUser[1])) {
    const pw = credUser[2];
    // 纯长 hex 串也是常见 API key 形态（32 位 hex token），不算占位；其余要求混大小写+数字高熵。
    const hexLong = /^[0-9a-f]{16,}$/i.test(pw);
    const realLike = hexLong || (/[a-z]/.test(pw) && /[A-Z]/.test(pw) && /[0-9]/.test(pw) && pw.length >= 8);
    if (!realLike) return true;
  }
  // QQ/群号规则要的正是纯数字，别按"纯数字噪音"挡掉（上下文已在调用处卡过）。
  if (rule.allowPlainDigits && /^[1-9][0-9]{8,9}$/.test(value)) return false;
  if (rule.requireNonHex && /^[0-9a-f]+$/i.test(value)) return true;
  if (/^[A-Z0-9_]+$/.test(value)) return true;                       // 环境变量名/常量
  if (/^[a-z0-9._-]+$/.test(value)) return true;                     // 文件名/包名/路径片段
  if (/^[A-Za-z0-9]+$/.test(value) && !(/[a-z]/.test(value) && /[A-Z]/.test(value) && /[0-9]/.test(value))) return true;
  return false;
}

// ── 基线分流（2026-13）：老泄漏已经公开、删历史代价大，也不该让闸门天天红。
// 做法同 arch-baseline 那套：记指纹，之后只拦**新增**；存量只报一行数，不判失败。
// 存量棘轮（2026-13 第三轮）：基线里带 `maxStock` 就直接判——存量超过它算红。
// 清零后写进 0，谁再往里加一条"被放行"的东西都得先改这个数，是有意识的动作，不是悄悄涨。
let maxStock = null;
const baselineSet = (() => {
  if (!BASELINE_FILE) return null;
  if (!fs.existsSync(BASELINE_FILE)) return null;
  try {
    const raw = JSON.parse(fs.readFileSync(BASELINE_FILE, 'utf8').replace(/^\uFEFF/, ''));
    if (Number.isFinite(raw.maxStock)) maxStock = raw.maxStock;
    return new Set(Object.keys(raw.entries ?? {}));
  } catch (error) {
    console.error(M.baselineUnread(BASELINE_FILE, error?.message ?? error));
    return null;
  }
})();
let knownCount = 0;
if (baselineSet) {
  for (const f of findings) if (f.fp && baselineSet.has(f.fp)) { f.known = true; knownCount += 1; }
}
let fresh = findings.filter((f) => !f.known);

if (UPDATE_BASELINE) {
  const entries = {};
  for (const f of findings) if (f.fp) entries[f.fp] = 1;
  const stock = Object.keys(entries).length;
  fs.writeFileSync(UPDATE_BASELINE, JSON.stringify({ gen: new Date().toISOString(), scanned: files.length, count: stock, maxStock: stock, entries }, null, 2) + '\n', 'utf8');
  console.log(M.baselineWritten(UPDATE_BASELINE, stock, stock));
  fresh = [];
  maxStock = stock; // 同进程内也要跟上新基线，否则刚写完就被自己判"存量超棘轮"
}
// 存量棘轮：基线声明了 maxStock 就照它判（清零后被加回来直接红）。
// 2026-12-23 修口径：maxStock 数的是**指纹**（entries 的 key 数），旧实现拿"命中处数"去比，
// 一个文件多处命中就让 knownCount 虚高（实测 696 处 vs 232 指纹）⇒ 永远判超棘轮、闸门天天红。
const knownFps = new Set(findings.filter((f) => f.known && f.fp).map((f) => f.fp));
const overStock = Number.isFinite(maxStock) && knownFps.size > maxStock;

if (asJson) {
  console.log(JSON.stringify({ rulesFromFile: rules.fromFile, source: listed.via, scanned: files.length, known: knownCount, fresh: fresh.length, incomplete, findings }, null, 2));
} else {
  console.log(M.rulesSource(rules.fromFile));
  console.log(M.scanned(files.length, listed.via));
  if (knownCount) {
    if (overStock) console.log(M.stockOver(knownFps.size, maxStock));
    else console.log(M.stockOk(knownCount, knownFps.size));
  }
  if (!fresh.length && !overStock && !incomplete.length) {
    console.log(M.clean);
  } else if (fresh.length) {
    console.log(M.freshHead(fresh.length));
    for (const f of fresh) {
      console.log(M.hit(f.kind, label(f.rule), f.file, f.masked));
    }
    for (const line of M.how) console.log(line);
  }
  if (incomplete.length) {
    console.log(M.incompleteHead(incomplete.length));
    for (const x of incomplete.slice(0, 8)) console.log(`   - ${label(x.rule)} → ${x.file}`);
    if (incomplete.length > 8) console.log(M.incompleteMore(incomplete.length - 8));
  }
}
process.exitCode = fresh.length || overStock || incomplete.length ? 1 : 0;
