/**
 * privacy-scan 的中英文案表（2026-12-27）。
 *
 * 为什么单独一层：Show HN / npm 的读者第一句就是 `--help` 或第一次跑，
 * 输出全是中文等于「装了看不懂」。但默认不能改成英文——仓里 7 条断言和
 * 几十处闸调用吃的是中文输出，一改全红。所以默认中文不变，加 `--lang=en`
 * 或环境变量 `PRIVACY_SCAN_LANG=en` 才切英文。
 *
 * 边界：这里只翻「给人看的控制台文案」与规则显示名。
 * 规则里的 `name` 字段本身不翻 —— privacy-scan 的指纹是「规则名 + 模式」算的
 * （2026-12-24 实测：改规则串就报新增 394 处），翻 name 会冲掉所有基线。
 */

import { makePickLang } from './cli-lang.mjs';

// 判定逻辑统一在 lib/cli-lang.mjs，这里只绑本包的环境变量名（2026-12-27 抽出）。
export const pickLang = makePickLang('PRIVACY_SCAN_LANG');

/** 规则显示名的英译。key 是 DEFAULT_RULES / machine-rules 里的原中文名。 */
const RULE_EN = {
  '本机绝对路径（Windows 用户目录）': 'Local absolute path (Windows user directory)',
  '本机绝对路径（非系统盘的顶层目录）': 'Local absolute path (top-level dir on a non-system drive)',
  'QQ 号/群号（9-10 位连续数字）': 'QQ / group number (9-10 consecutive digits)',
  '疑似令牌/密钥（高熵串）': 'Suspected token / key (high-entropy string)',
  '疑似凭据赋值（有实际值）': 'Suspected credential assignment (real value)',
  '私钥头': 'Private key header',
  '带凭据的 URL': 'URL with embedded credentials'
};

// 三条机器规则的名字里嵌了动态值（用户名前两位、路径形态），按前缀认
const RULE_EN_PREFIX = [
  ['本机用户名（', (name) => name.replace('本机用户名（', 'Local username (')],
  ['本机用户目录（正/反斜杠', () => 'Local user directory (either slash style)'],
  ['本机用户目录（Git Bash', () => 'Local user directory (Git Bash /c/Users form)']
];

export function ruleLabel(name, lang) {
  if (lang !== 'en') return name;
  if (RULE_EN[name]) return RULE_EN[name];
  for (const [prefix, fn] of RULE_EN_PREFIX) if (String(name).startsWith(prefix)) return fn(String(name));
  return name;
}

const ZH = {
  help: [
    'privacy-scan —— 提交/发布前扫本机私料（零配置：规则从运行环境自动推断）',
    '',
    '用法',
    '  privacy-scan                         扫全库跟踪文件',
    '  privacy-scan --staged                只扫本笔暂存（提交闸里用；别会话的改动不算你的）',
    '  privacy-scan --tracked-only          同上，显式写法',
    '  privacy-scan --baseline=<文件>       放行存量、只拦新增',
    '  privacy-scan --update-baseline=<文件>  重算存量指纹',
    '  privacy-scan --root=<目录>           扫别的目录（典型：公开副本的实物）',
    '  privacy-scan --rules=<文件>          用你自己的规则/放行表（默认读包内 privacy-rules.json）',
    '  privacy-scan --lang=en               输出英文（默认中文）',
    '  privacy-scan --help | -h             打这段，什么都不做',
    '',
    '退出码',
    '  0 = 干净（暂存为空也算 0，会提示「跳过」）；1 = 有命中；2 = 拿不到文件清单'
  ],
  unknownArgs: (bad) => `privacy-scan：不认识这些参数 → ${bad}`,
  usageLine: '用法：privacy-scan [--staged|--tracked-only] [--baseline=<文件>] [--update-baseline=<文件>] [--root=<目录>] [--rules=<文件>] [--json] [--help] [--lang=en]',
  ownRoot: (root) => [
    `[privacy-scan] ✗ 搜索根是本包自身：${root}`,
    '[privacy-scan]   这通常是 npm 安装后用「脚本相对位置」当默认根（= node_modules/privacy-scan），扫它等于什么都没查。',
    '[privacy-scan]   请在你要检查的仓库里运行，或显式给 --root=<目录>。'
  ],
  rulesSource: (fromFile) => `[privacy-scan] 规则来源：${fromFile ? 'scripts/privacy-rules.json + 内置默认' : '仅内置默认（建议补 privacy-rules.json）'}`,
  scanned: (n, via) => `[privacy-scan] 扫描文件数：${n}（来源：${via}）`,
  stockOver: (stock, max) => `[privacy-scan] ❌ 存量 ${stock} 条指纹 超过棘轮 maxStock=${max}（已被判定为可放行的东西又涨回来了）`,
  stockOk: (n, fps) => `[privacy-scan] 存量 ${n} 处 / ${fps} 条指纹（已在基线里，不再判红；要清就逐条脱敏后跑 --update-baseline）`,
  clean: '[privacy-scan] ✅ 没有新增敏感信息。',
  freshHead: (n) => `[privacy-scan] ❌ 新增 ${n} 处问题：`,
  hit: (kind, rule, file, masked) => `   - [${kind}] ${rule} → ${file}${masked ? `  （命中片段：${masked}）` : ''}`,
  how: [
    '[privacy-scan] 处理方式：① 真实数据删掉/换占位符；② 该文件本就该忽略 → 加进 .gitignore；',
    '[privacy-scan] ③ 脱敏模板/测试夹具的误报 → privacy-rules.json 的 allowPaths / allowPatterns。',
    '[privacy-scan] ⚠️ 已经提交过的内容光删文件没用：还要清历史（git filter-repo）或干脆新建仓库。'
  ],
  incompleteHead: (n) => `[privacy-scan] ❌ ${n} 个「文件×规则」扫不完，结论不完整（按失败处理，基线不能放行）：`,
  incompleteMore: (n) => `   …还有 ${n} 个`,
  incompleteWarn: (file, rule, why) => `[privacy-scan] ⚠️ ${file} 的「${rule}」${why}，按"结论不完整"判红`,
  skipEmpty: '[privacy-scan] 本笔暂存没有文件（ACMR 为空），跳过',
  noFiles: '[privacy-scan] 没有拿到任何文件（目录遍历失败或仓库为空）',
  baselineWritten: (file, stock, max) => `[privacy-scan] 已写基线 → ${file}（${stock} 条指纹，棘轮 maxStock=${max}）`,
  baselineUnread: (file, why) => `[privacy-scan] 基线读不动（${file}）：${why}，按"无基线"处理`,
  rulesParse: (file, why) => `[privacy-scan] 无法解析 ${file}：${why}`,
  badAllowPattern: (p, why) => `[privacy-scan] allowPatterns 正则非法：${p}（${why}）`,
  badRule: (name, why) => `[privacy-scan] 规则「${name}」正则非法：${why}`
};

const EN = {
  help: [
    'privacy-scan — scan a repo for machine-local private data before you commit or publish',
    '               (zero config: rules are inferred from your runtime)',
    '',
    'Usage',
    '  privacy-scan                         scan all tracked files',
    '  privacy-scan --staged                scan only what is staged (for pre-commit hooks)',
    '  privacy-scan --tracked-only          same as --staged, explicit form',
    '  privacy-scan --baseline=<file>       allow existing hits, report only new ones',
    '  privacy-scan --update-baseline=<file>  recompute the baseline fingerprints',
    '  privacy-scan --root=<dir>            scan another directory (e.g. a published copy)',
    '  privacy-scan --rules=<file>          use your own rules/allow-list (default: bundled privacy-rules.json)',
    '  privacy-scan --lang=en               English output (Chinese by default)',
    '  privacy-scan --help | -h             print this, do nothing else',
    '',
    'Exit codes',
    '  0 = clean (an empty stage also exits 0, with a "skipped" notice); 1 = hits found; 2 = could not list files'
  ],
  unknownArgs: (bad) => `privacy-scan: unknown arguments -> ${bad}`,
  usageLine: 'Usage: privacy-scan [--staged|--tracked-only] [--baseline=<file>] [--update-baseline=<file>] [--root=<dir>] [--rules=<file>] [--json] [--help] [--lang=en]',
  ownRoot: (root) => [
    `[privacy-scan] ✗ The scan root is this package itself: ${root}`,
    '[privacy-scan]   That usually means the default root was derived from the script location',
    '[privacy-scan]   (= node_modules/privacy-scan) instead of your repo, so nothing was actually scanned.',
    '[privacy-scan]   Run it inside the repo you want to check, or pass --root=<dir> explicitly.'
  ],
  rulesSource: (fromFile) => `[privacy-scan] Rules: ${fromFile ? 'scripts/privacy-rules.json + built-in defaults' : 'built-in defaults only (consider adding privacy-rules.json)'}`,
  scanned: (n, via) => `[privacy-scan] Files scanned: ${n} (source: ${via})`,
  stockOver: (stock, max) => `[privacy-scan] ❌ Baseline holds ${stock} fingerprints, above the ratchet maxStock=${max} (things you already allowed have come back)`,
  stockOk: (n, fps) => `[privacy-scan] Baseline: ${n} hit(s) / ${fps} fingerprint(s) — already allowed, not a failure; de-sensitize them and re-run --update-baseline to clear`,
  clean: '[privacy-scan] ✅ No new sensitive data found.',
  freshHead: (n) => `[privacy-scan] ❌ ${n} new problem(s):`,
  hit: (kind, rule, file, masked) => `   - [${kind}] ${rule} -> ${file}${masked ? `  (matched: ${masked})` : ''}`,
  how: [
    '[privacy-scan] What to do: 1) real data — delete it or replace with a placeholder;',
    '[privacy-scan]   2) the file should never be tracked — add it to .gitignore;',
    '[privacy-scan]   3) false positive on a redacted template or fixture — allowPaths / allowPatterns in privacy-rules.json.',
    '[privacy-scan] ⚠️ Deleting the file is not enough once it is committed: rewrite history (git filter-repo) or start a fresh repo.'
  ],
  incompleteHead: (n) => `[privacy-scan] ❌ ${n} file x rule pair(s) could not be scanned to completion (treated as failure; a baseline cannot excuse it):`,
  incompleteMore: (n) => `   ...and ${n} more`,
  incompleteWarn: (file, rule, why) => `[privacy-scan] ⚠️ ${file}: rule "${rule}" ${why} — reported as incomplete, treated as failure`,
  skipEmpty: '[privacy-scan] Nothing staged (ACMR is empty), skipped',
  noFiles: '[privacy-scan] No files found (directory walk failed, or the repo is empty)',
  baselineWritten: (file, stock, max) => `[privacy-scan] Baseline written -> ${file} (${stock} fingerprints, ratchet maxStock=${max})`,
  baselineUnread: (file, why) => `[privacy-scan] Could not read the baseline (${file}): ${why} — treating as "no baseline"`,
  rulesParse: (file, why) => `[privacy-scan] Could not parse ${file}: ${why}`,
  badAllowPattern: (p, why) => `[privacy-scan] allowPatterns: invalid regex ${p} (${why})`,
  badRule: (name, why) => `[privacy-scan] Rule "${name}": invalid regex (${why})`
};

export const MSG = { zh: ZH, en: EN };
