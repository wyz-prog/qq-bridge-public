// 英文资源层：npm description 的英文一句 + 各包的英文 README。
//
// 2026-12-27 从 scripts/oss-export.mjs 迁出。原因是 oss-export.mjs 当时已涨到 1198 行，
// 而 file-cap-gate 对 scripts/ 的硬上限是 1200 —— 再往里加一份英文页就会直接红。
// 分离后 oss-export 只负责「怎么拼包」，这里只管「英文怎么说」，两件事本来就不同。
//
// 放进来的判据（来自 npm 官方 docs）：搜索索引匹配的是 title / description / readme / keywords，
// 而 npm 页真正发布出去的是 package.json 的 description 与包内 README —— README.en.md 只进
// 公开仓、不进 npm 包，所以英文 README 服务的是 GitHub 访客与 awesome 维护者，不服务 npm 搜索。
// 真正进 npm 索引的是 DESC_EN。

export const DESC_EN = {
  'privacy-scan': 'Scan for your own personal data and credential-shaped strings before they reach a remote. Zero config.',
  'git-guards': 'Five pre-commit gates in one command: line endings, JSON validity, net-zero additions, change traceability, file size.',
  'coverage-ratchet': 'Coverage ratchet that only lets coverage go up, measured per test script.',
  'json-parse-gate': 'Fail the build on any malformed JSON in the tree, with file and line. Zero dependencies.',
  'spawn-safety': 'Find child-process calls that pop console windows or spawn a shell, before they ship.',
  'test-teeth': 'Mutation smoke test: inject small mutants and check whether your tests actually kill them.',
};

// 六页共用的两段正文（套件表 / 输出语言声明）。必须先定义再用：模块求值时模板串立即展开，
// 定义放文件末尾会让上面的页撞 TDZ。2026-12-27 审查建议（82ddf5c）把重复段落收在这里。
const SUITE_TABLE_EN = `| package | what it blocks |
|---|---|
| privacy-scan | your own personal data |
| git-guards | five pre-commit gates: line endings, JSON validity, net-zero additions, change traceability, file size |
| coverage-ratchet | coverage regressions, only for code you actually changed |
| test-teeth | tests that pass even when the code under test is broken |
| json-parse-gate | malformed JSON in config and manifests |
| spawn-safety | unsafe child-process dispatch |

They compose (\`npx git-guards\` runs five at once) but none of them requires the others.`;

const OUTPUT_LANG_EN = `**The tool currently prints in Chinese.** An English output mode is on the roadmap — it will land
before this project goes after an international audience. The verdicts are exit codes, so automation
never depends on the language.`;

// git-guards 是六个包里受众最宽的一个（pre-commit 是 Node 生态最常见的关键词），第二个出英文页。
// 其余四个等输出语言支持（--lang=en）之后再做：现在批量出同质化英文页，只会做出四份
// 「页面是英文、输出是中文」的尴尬说明，不如先把最可能被搜到的两个做透。
export const GIT_GUARDS_README_EN = `# git-guards

[![npm](https://img.shields.io/npm/v/git-guards.svg?label=npm)](https://www.npmjs.com/package/git-guards)

> 中文版说明见 [README.md](./README.md)

Five deterministic checks that run in the \`pre-commit\` hook, in one command. The exit code decides —
no human reads logs.

\`\`\`bash
npx git-guards          # run all five against the staged changes
npx git-guards --help   # list what each gate looks at
\`\`\`

## The five gates

| gate | what it refuses to let through |
|---|---|
| eol | mixed line endings; rewrites them to LF and re-adds the file |
| json | any staged \`.json\` that does not parse, reported with file and line |
| net-zero | new code with no matching removal or explicit justification |
| change-risk | a change with no stated why/how a reviewer can click through |
| file-cap | a file that grew past its size budget |

## Who it's for

- Small teams without CI for every rule, who still want the obvious mistakes stopped locally.
- Anyone whose history contains "fix line endings" commits.
- Anyone who has argued with a reviewer about why a 900-line function appeared.

## Output

${OUTPUT_LANG_EN}

- 0 — clean
- 1 — at least one gate rejected something
- 2 — could not determine (usually: no staged changes, or not a git repo)

## How it differs from husky / lint-staged

husky decides *when* to run, lint-staged decides *which files* to pick. Neither decides what counts
as a failure — that is what this package does. Typical wiring: run \`npx git-guards\` inside husky's
\`pre-commit\`.

## The rest of the suite

Six zero-config gates, each usable on its own: \`privacy-scan\`, \`coverage-ratchet\`, \`test-teeth\`,
\`json-parse-gate\`, \`spawn-safety\`. They compose but none requires the others.

MIT licensed.
`;


// 2026-12-27 从 oss-export.mjs 迁入（审查建议 1d722dc2：「英文资源只在一处」）。
// 原来这份常量留在 oss-export 里，新文件的表头却说「这里只管英文怎么说」，名不副实。
// 2026-12-27：给 privacy-scan 单独出一份英文 README。受众不是使用者，而是「判断要不要收录我们」
// 的国际维护者——awesome-nodejs-security 的 CONTRIBUTING 原文要求「Suggested READMEs should be
// beautiful or stand out in some way」，中文页面他们没法判断。
// 所以这份 README 的第一屏就把「输出目前是中文」写在明处：英文页面配中文输出、又不声明，读者装完
// 一跑会以为被骗。先诚实，收录与否交给维护者判断，比先骗进来再流失划算。
// 其余五个包的英文版等输出语言支持做完再跟——现在批量出英文页只会制造六份同样尴尬的说明书。
export const PRIVACY_SCAN_README_EN = `# privacy-scan

[![npm](https://img.shields.io/npm/v/privacy-scan.svg?label=npm)](https://www.npmjs.com/package/privacy-scan)
[![CI](https://github.com/wyz-prog/qq-bridge-toolkit/actions/workflows/ci.yml/badge.svg)](https://github.com/wyz-prog/qq-bridge-toolkit/actions/workflows/ci.yml)

> 中文版说明见 [README.md](./README.md)

Scan a repository for **your own** personal data before it reaches a remote — your username, your home
directory, group numbers, and anything shaped like a credential. Zero configuration: the rules are
inferred from the machine it runs on, so there is no rules file to write and no CI to set up.

![demo](https://github.com/wyz-prog/qq-bridge-toolkit/raw/main/packages/privacy-scan/demo.svg)

*Real output (messages are in Chinese — see "Output language" below).*

## Who it's for

- People who publish repositories on GitHub without a security team behind them.
- Anyone who pasted a home-directory path into a README or a config file while recording a demo.
- Anyone who left a group number as a placeholder in sample code and forgot to replace it.
- Anyone who copied a \`curl\` command with a live token into a doc while debugging.

## Usage

\`\`\`bash
npx privacy-scan                        # scan every tracked file
npx privacy-scan --staged               # only this commit's staged changes (what a pre-commit hook wants)
npx privacy-scan --root=some/dir        # scan a different directory
npx privacy-scan --baseline=.scan-base  # let existing hits through, block only new ones
\`\`\`

Exit code 0 means clean, 1 means hits, 2 means it could not get a file list (usually: not a git repo).

## Output language

${OUTPUT_LANG_EN}

The scan itself is language-agnostic — it looks at file contents, not at your code's syntax.

## What it catches

| kind | example |
|---|---|
| this machine's username | \`%USERPROFILE%\\...\` showing up in a file |
| this machine's home directory | \`$HOME/...\` written into a config or README |
| group / chat numbers | a QQ group id left in a sample |
| credential-shaped strings | \`api_key=...\`, \`Bearer eyJ...\` |

Rules are derived from the running environment, so it recognises *this* machine's identifiers
without you telling it what they are. It never uploads anything and does no encryption — it reads
files locally and prints a verdict.

## How it differs from gitleaks / truffleHog

gitleaks and truffleHog guard **company secrets** — access keys, private keys, tokens. They need a
rules file, a CI integration, and a working knowledge of their config syntax.

privacy-scan guards **your own information** — your username, your home directory, your group
numbers. Zero config, and it knows *your* machine out of the box.

These are two different problems. The first stops company assets leaking. The second stops you
doxxing yourself. Use either, or both — nothing here conflicts with a secrets scanner.

## What it doesn't do

- It is not a replacement for gitleaks / truffleHog. It covers personal data and common credential
  shapes, not every secret format in existence.
- It uploads nothing and encrypts nothing. Every decision is made locally.

## The rest of the suite

Six zero-config gates, each usable on its own:

${SUITE_TABLE_EN}

MIT licensed.
`;

// 2026-12-27：剩下四个包的英文页。与上面两页同一口径——页面英文，但「输出目前是中文」
// 写在明处（§Output language），不靠读者装完才发现。理由见 privacy-scan 那段注释：
// 英文页配中文输出、又不声明的，是骗进来再流失；先诚实，收录与否交给维护者判断。
// 四份都只写 manifest.json 里已有的事实（cli / exitCodes / notFor / contrast），不添功能描述。
export const JSON_PARSE_GATE_README_EN = `# json-parse-gate

[![npm](https://img.shields.io/npm/v/json-parse-gate.svg?label=npm)](https://www.npmjs.com/package/json-parse-gate)

> 中文版说明见 [README.md](./README.md)

Scan a whole tree of \`.json\` files and fail on the first one that does not parse — naming the file and
the line, and deciding by exit code. Zero dependencies, so it drops into CI as one step.

\`\`\`bash
npx json-parse-gate                 # only the JSON files staged in this commit
npx json-parse-gate --root=.        # whole-tree mode: every .json under the directory
npx json-parse-gate --root=. --list # report the count only, never fail (exit 0)
\`\`\`

Real output (messages are in Chinese — see "Output language" below):

\`\`\`text
$ json-parse-gate --root=demo
json-gate: ✗ 1 处问题（坏的东西会一路坏到用户手里才炸）
  - package.json：Expected ',' or '}' after property value in JSON at position 17 (line 1 column 18)（第 1 行第 18 列）
\`\`\`

Exit code 0 means everything parses, 1 means a bad file, 2 means it could not even decide whether the
directory is a git repository.

## Beyond parsing

For \`plugins/<name>/manifest.json\` it also checks the semantics a packager needs: \`version\`, \`entry\`
and a \`files\` map must exist, every file named in \`files\` must be on disk (or staged), and \`entry\`
must be one of them. Those mistakes only surface at packaging time otherwise.

In \`--root\` mode, if the directory has \`examples/\` next to \`packages/\`, it cross-checks that each package
has a matching example script and that \`examples/README.md\` links to all of them.

## Who it's for

- Anyone who hand-edits config and has lost an hour to "Unexpected token } in JSON".
- Anyone who wants "the JSON in this commit must parse" in CI without pulling in a dependency tree.
- Anyone whose repo has hundreds of \`.json\` files and no one can say whether all of them are valid.

## How it differs from jsonlint / jq

jsonlint and jq validate a single file or a stream. This walks a tree and aggregates a single verdict,
and it also checks the manifest semantics above. For one file you do not need it; for a repository-wide
check it is cheaper than a loop.

## What it doesn't do

- No formatting and no auto-fix: it tells you the line and column and stops there.
- Not a JSON Schema validator: it does not judge types, ranges or required fields.
- It does not understand JSON5 / JSONC (comments, trailing commas) and will report them as errors.

## Output language

${OUTPUT_LANG_EN}

## The rest of the suite

${SUITE_TABLE_EN}

MIT licensed.
`;

export const COVERAGE_RATCHET_README_EN = `# coverage-ratchet

[![npm](https://img.shields.io/npm/v/coverage-ratchet.svg?label=npm)](https://www.npmjs.com/package/coverage-ratchet)

> 中文版说明见 [README.md](./README.md)

Coverage that is only allowed to go up. It runs each test script on its own, records the number per
file, and fails when this run is below the last recorded one.

\`\`\`bash
npx coverage-ratchet --tests=a.mjs,b.mjs   # run these test scripts, compare to the recorded baseline
npx coverage-ratchet --root=.              # where the repo root is (defaults to the script's repo)
npx coverage-ratchet --update              # reset the baseline — run once when adopting it
npx coverage-ratchet --json                # print a machine-readable verdict on the last line
\`\`\`

Exit code 0 means at or above the floor, 1 means at least one file regressed, 2 means the arguments or
the environment are wrong.

## How it differs from nyc / c8

nyc and c8 **compute** coverage and show it to you. coverage-ratchet **remembers** the last number and
refuses to let it drop. It does not reimplement a coverage engine — it reads the numbers your test
runner already reports. Without a ratchet, coverage is a report; with one, it is a gate.

## Who it's for

- Anyone whose coverage slid from 40% to 39% and nobody noticed for six months.
- Anyone whose CI prints a coverage line and never fails on it.
- Anyone who added code, watched coverage quietly dip, and heard nothing in review.

## What it doesn't do

- It does not produce coverage reports — use your test framework's own.
- It is not a "number goes up" scoreboard: the floor only rises. Renaming a file makes it a new file
  with a fresh floor, which is the honest thing to do rather than pretending it is the same file.

## Output language

${OUTPUT_LANG_EN}

## The rest of the suite

${SUITE_TABLE_EN}

MIT licensed.
`;

export const SPAWN_SAFETY_README_EN = `# spawn-safety

[![npm](https://img.shields.io/npm/v/spawn-safety.svg?label=npm)](https://www.npmjs.com/package/spawn-safety)

> 中文版说明见 [README.md](./README.md)

Find the child-process calls that will flash a console window at runtime or start an extra shell, plus
scripts that would \`git push\` but cannot even answer \`--help\`. One command, one verdict, zero
dependencies.

\`\`\`bash
npx spawn-safety .            # scan <dir>/src, report shell:true and new calls missing windowsHide
npx spawn-safety --json       # machine-readable, including the outbound list
npx spawn-safety --update     # record the current windowsHide-less call sites as the baseline
\`\`\`

Real output (messages are in Chinese — see "Output language" below):

\`\`\`text
$ spawn-safety .
[check-spawn-usage] src 子进程调用 1 处；shell:true 1；缺隐藏基线内 0
  ✗ 1 处 shell:true（运行期不该起 shell）：
    src/run.mjs:2  spawn
\`\`\`

Exit code 0 means it passed (possibly with notes), 1 means something is red.

## How it differs from eslint's no-child-process

A lint rule like \`no-child-process\` decides **whether you may use** child processes at all — a blanket
ban. spawn-safety assumes you will use them and checks **whether the call is buttoned up**: did it start
a shell, is the window hidden, does a script with a dangerous default action have a way out that never
leaves the machine. The former forbids the pattern; the latter puts a seatbelt on it.

## Who it's for

- Anyone running a Node service on Windows who sees a console window blink and cannot find who opened it.
- Anyone who wrote an ops script that pushes or deletes and worries about one fat-fingered command.
- Anyone building code with an AI assistant, accumulating \`spawn\` calls nobody ever reviewed for
  \`windowsHide\`.
- Anyone who wants "no shell" as a hard CI constraint without adopting a big framework.

## What it doesn't do

- Not a code audit: it looks at the options passed to child processes and at a script's own command-line
  exits, not at your business logic.
- It will not edit your code or add \`windowsHide\` for you — it names the call site and stops.

## Output language

${OUTPUT_LANG_EN}

## The rest of the suite

${SUITE_TABLE_EN}

MIT licensed.
`;

export const TEST_TEETH_README_EN = `# test-teeth

[![npm](https://img.shields.io/npm/v/test-teeth.svg?label=npm)](https://www.npmjs.com/package/test-teeth)

> 中文版说明见 [README.md](./README.md)

A mutation smoke test: pick a few targets, inject a small mutant into each, and see whether your tests
kill it. A mutant that survives means the tests have no teeth. Supports a whitelist for known-equivalent
mutants and re-runs a surviving target on its own to rule out cross-talk inside a batch.

\`\`\`bash
npx test-teeth                  # every target
npx test-teeth --only=<target>  # one target
npx test-teeth --json           # machine-readable
npx test-teeth --update         # reset the baseline
\`\`\`

Exit code 0 means every injected mutant was killed, 1 means at least one survived (your tests cannot
notice broken code), 2 means the environment is incomplete.

## How it differs from running your tests

Your tests ask "is the result correct". test-teeth asks a different question: **if the code were
deliberately broken, would the tests notice**. It does not measure coverage (that is coverage-ratchet's
job) and does not judge style. It answers one thing: are these tests load-bearing.

## Who it's for

- Anyone whose suite is green, who broke a line on purpose, and watched it stay green.
- Anyone who wrote many assertions that all amount to "it did not throw".
- Anyone asking an AI to write more tests and worried it will write tests that pass by pretending.

## What it doesn't do

- No coverage numbers — that is coverage-ratchet.
- No style judgements. Only "can the tests see broken code".
- It does not bundle a JS parser: with \`espree\` missing it reports the gap and exits 2. It does not
  guess and does not degrade into a fake green.

## Output language

${OUTPUT_LANG_EN}

## The rest of the suite

${SUITE_TABLE_EN}

MIT licensed.
`;

// 哪些包有英文页、内容是什么，一张表说完；oss-export 只负责按表写文件。
export const README_EN = {
  'privacy-scan': PRIVACY_SCAN_README_EN,
  'git-guards': GIT_GUARDS_README_EN,
  'json-parse-gate': JSON_PARSE_GATE_README_EN,
  'coverage-ratchet': COVERAGE_RATCHET_README_EN,
  'spawn-safety': SPAWN_SAFETY_README_EN,
  'test-teeth': TEST_TEETH_README_EN,
};
