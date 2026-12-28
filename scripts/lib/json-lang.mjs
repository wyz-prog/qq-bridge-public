/**
 * json-parse-gate 的中英文案表（2026-12-27）。
 *
 * 同一套口径：默认中文逐字不变（test-json-gate-nonrepo.mjs 有 7 条中文断言），
 * `--lang=en` 或 `JSON_GATE_LANG=en` 才切英文。git-guards 调它时不传 --lang，
 * 所以本地 hook 里仍是原来的中文。
 */
import { makePickLang } from './cli-lang.mjs';

export const pickLang = makePickLang('JSON_GATE_LANG');

export const MSG = {
  zh: {
    help: `json-parse-gate —— 扫一棵树里的 JSON，坏一个就点名到行列并按退出码判红（零依赖）

用法
  json-parse-gate                        只查 git 暂存区里改动的 JSON（提交前一步）
  json-parse-gate --root=<目录>           全仓模式：扫该目录下所有 .json
  json-parse-gate --root=<目录> --list    只报数量，不判红（退出码恒 0）
  json-parse-gate --help | -h            打这段用法

（在主仓里等价的完整写法是 node scripts/json-gate.mjs，参数一模一样。）

判据
  能 JSON.parse 通过（带 BOM 也算通过）
  plugins/<名>/manifest.json 额外查语义：必须有 version / entry / files，
  且 files 点名的源文件真实存在、entry 在 files 的源路径里（这类错只在打包时才现形）
  --root 模式下若该目录有 examples/，顺带核对 examples 与 packages 是否一一对应

退出码
  0 = 全都能解析；1 = 有坏 JSON；2 = 连「当前目录是不是 git 仓库」都判断不了`,
    unknownArgs: (a) => `✗ 不认识的参数：${a}。可用：--root=<目录>、--list、--help`,
    notGit: (why) => `✗ json-gate：无法判断当前目录是不是 git 仓库：${why}`,
    gitFail: 'git 调用失败',
    notGitHint: '  git 没装或不在 PATH 就先把 git 修好；dubious ownership 按 git 提示加 safe.directory。',
    notInRepo: '✗ json-gate：当前目录不在 git 仓库里，没有「暂存」可查。',
    notInRepoHint: '  cd 到仓库里再跑，或改用 --root=<目录> 走全仓模式。',
    noStagedList: (err) => `✗ json-gate：拿不到暂存清单（git 不可用？）：${err}`,
    count: (checked, scope, exTail, badTail) => `json-gate: ${checked} 个 JSON 文件${scope}${exTail}${badTail}`,
    scopeStaged: '（本笔暂存）',
    scopeRoot: (r) => `（全仓 ${r}）`,
    exTailShort: (n) => `，examples ${n} 个 .sh`,
    exTailFull: (n) => `、examples ${n} 个 .sh 与包一一对应`,
    badTail: (n) => `，${n} 处问题`,
    skipped: 'json-gate: 本笔没有 JSON 文件，跳过',
    ok: (checked, exTail) => `json-gate: ✓ ${checked} 个 JSON 文件都能解析${exTail}`,
    badHeader: (n) => `json-gate: ✗ ${n} 处问题（坏的东西会一路坏到用户手里才炸）`,
    badItem: (b) => `  - ${b}`,
    fixJson: '修 JSON：按报的行列补/删逗号或引号；在 git 仓库里还能用 `git diff --cached -- <文件>` 确认暂存里也是修好的。',
    fixExamples: '修 examples：以 packages/ 与各包 usage 为准重跑 `node scripts/oss-export.mjs --out=<临时目录>`，别手改生成物。',
  },
  en: {
    help: `json-parse-gate — scan a tree of JSON files, name the file and line/column of every broken one, fail by exit code (zero deps)

Usage
  json-parse-gate                        check only the JSON changed in the git index (the pre-commit step)
  json-parse-gate --root=<dir>           whole-tree mode: scan every .json under that dir
  json-parse-gate --root=<dir> --list    count only, never fail (always exit 0)
  json-parse-gate --lang=en              English output (Chinese by default)
  json-parse-gate --help | -h            print this

(inside this repo the equivalent full form is node scripts/json-gate.mjs, same flags.)

Rules
  must pass JSON.parse (a BOM is fine)
  plugins/<name>/manifest.json also gets semantic checks: version / entry / files are required,
  every source path listed in files must exist, and entry must point at one of them (these only
  blow up at packaging time, which is why they are checked here)
  in --root mode, if the dir has examples/, examples and packages are cross-checked one-to-one

Exit codes
  0 = everything parses; 1 = at least one broken JSON; 2 = cannot even tell whether this is a git repo`,
    unknownArgs: (a) => `x unknown argument: ${a}. Use --root=<dir>, --list or --help`,
    notGit: (why) => `x json-gate: cannot tell whether this dir is a git repo: ${why}`,
    gitFail: 'git call failed',
    notGitHint: '  fix git first if it is missing or not on PATH; for dubious ownership add safe.directory as git suggests.',
    notInRepo: 'x json-gate: this dir is not inside a git repo, so there is no index to check.',
    notInRepoHint: '  cd into the repo, or use --root=<dir> for whole-tree mode.',
    noStagedList: (err) => `x json-gate: cannot get the staged file list (git unavailable?): ${err}`,
    count: (checked, scope, exTail, badTail) => `json-gate: ${checked} JSON file(s)${scope}${exTail}${badTail}`,
    scopeStaged: ' (this commit\'s index)',
    scopeRoot: (r) => ` (whole tree ${r})`,
    exTailShort: (n) => `, examples ${n} .sh file(s)`,
    exTailFull: (n) => `, examples ${n} .sh file(s) match packages`,
    badTail: (n) => `, ${n} problem(s)`,
    skipped: 'json-gate: no JSON file in this commit, skipped',
    ok: (checked, exTail) => `json-gate: ok ${checked} JSON file(s) all parse${exTail}`,
    badHeader: (n) => `json-gate: x ${n} problem(s) (a broken JSON only blows up in the user's hands)`,
    badItem: (b) => `  - ${b}`,
    fixJson: 'Fixing JSON: follow the reported line/column and add or drop the comma/quote; inside a git repo `git diff --cached -- <file>` confirms the staged copy is the fixed one.',
    fixExamples: 'Fixing examples: regenerate with `node scripts/oss-export.mjs --out=<tmp>` and treat packages/ plus each package usage as the source of truth; never hand-edit generated files.',
  },
};
