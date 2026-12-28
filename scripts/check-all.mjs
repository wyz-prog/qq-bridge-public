#!/usr/bin/env node
// 仓库体检总入口：一次跑完所有「机器能判的纪律项」。
//
// 为什么有它：单个 check-*.mjs 写了不跑 = 和没写一样（2026-12-15 的教训：regress 声明了
// 回归但没人跑，7 条真红潜伏很久）。所以给一个固定入口，收工前一条命令就能全跑。
//
// 用法：node scripts/check-all.mjs [根目录]
// 退出码：0 全过 / 1 有红
import { spawnSync } from 'child_process';
import path from 'path';

const ROOT = process.argv[2] || process.cwd();
const CHECKS = [
  ['裸系统命令（走 PATH 会 ENOENT）', 'check-bare-exe.mjs'],
  ['陈旧引用（代码搬家后没跟着改）', 'check-stale-test-refs.mjs'],
  ['ESM 里用 require（语法合法、运行时才炸）', 'check-esm-require.mjs'],
  ['相对导入断链（搬家/改名没改路径）', 'check-import-resolution.mjs'],
  ['目录约定（新代码不许再平铺 src/ 根）', 'check-placement.mjs'],
  // 2026-12-20 新增：她"看得见的工具"里有多少会在执行期被 QQ 白名单拒。
  // 事由：私聊里她把话写了四轮，全被 guard 拒（"qq_say 不在白名单内"），而插件没报错、
  // 工具也确实出现在 schema 里 —— 只有执行期一句话被拒。改插件名/合并工具时必然复发，
  // 因为白名单是逐个名字列的。这个闸门拿真实会话的工具清单对账，缺一个必需工具就红。
  ['工具白名单覆盖率（她能看见却被拒）', 'check-tool-whitelist-coverage.mjs'],
  // 12-20 新增：有些档不打结构化 tool_calls，只把调用写成正文（<tool_call>…）。
  // 这种档一上链，她就「张嘴不动手」。判据只认实测台账，本项只读台账 + config，秒级。
  // 12-20 新增：闸1 静态工具名对账——提示词/preset 文本里点名的工具名，对上现役放行清单。
  // 事由：换代后旧外挂名残留在注入文案/preset，模型照旧名调、清单里找不到就零出站。
  // 默认只报告不拦（存量随 #87/#88 清完）；--strict 才把退役红判成失败。
  ['工具名一致性（提示词引用下线/未注册工具）', 'check-tool-prompt-consistency.mjs'],
  ['链上有没有「只说不做」的模型', 'check-chain-tool-calling.mjs'],
  ['裸空 catch（无注释/无日志吞错）', 'check-empty-catch.mjs'],
  ['子目录 ROOT 落点（少跳一级落到 src/）', 'check-root-paths.mjs'],
  ['子进程收口（shell:true / 缺 windowsHide）', 'check-spawn-usage.mjs'],
  ['硬编码 node 路径（非标准版本目录兜底）', 'check-hardcoded-node.mjs'],
  // 12-20 新增：租约粒度体检——目录级宽锁会挡住本该并发的会话；只读台账，默认报告，--strict 才拦。
  ['租约粒度（目录级宽锁/锚点已死）', 'check-lease-granularity.mjs'],
  // 12-22 新增：钩子执行位。现场：post-commit 在索引里一直是 100644，而它正是审查/CI 的点火器。
  // Windows 的 core.fileMode=false 让这个问题完全隐身（本机照跑），但在 Linux/macOS、CI、
  // 任何人 clone 的库上，644 的钩子会被 git 直接忽略 —— 等于「闸装好了，永远不执行」。
  // 复发机制是结构性的：Windows 上任何一次 git add 都会把它打回 644，所以只能靠闸守。
  ['钩子执行位（100644 的钩子在 Linux 上不执行）', 'hooks-exec-check.mjs'],
  ['提交闸失败必须自报家门（否则现场看不到是谁拦的）', 'precommit-attrib-check.mjs'],
  // 12-24 新增：日志污染 + 测试遗留子进程。
  // 事由：12-24 00:47 现场，一次 harness 测试在台上留下 7 个 workbuddy-checkin + 2 个 modelscope --warm
  // + 5 个 web_checkin ≈ 770MB，测试进程自己退了、子进程继续跑，本机可用内存从 3.8GB 掉到 3.1GB；
  // 这类浪费只有"事后数进程"能发现。同时把 ② 假场所判据从「末 2000 行」改成时间窗——
  // 行数不是时间，事件量大时 2000 行横跨两天，会把 12-21 已停止的残留天天报红（狼来了）。
  ['日志污染与测试遗留子进程（测试写脏真账本 / 测试退出后仍在跑的签到子进程）', 'check-bridge-log-pollution.mjs'],
  // 12-27 新增：脚本文件关联 + 自发布包 bin 的 shebang。
  // 事由：跑一次 npx privacy-scan 弹一次 Trae —— bin 没有 shebang，cmd-shim 就写成「直接执行 .mjs」，
  // 而 .mjs 不在 PATHEXT，cmd 把它交 ShellExecute，本机 .mjs 当时正登记给 Trae CN。
  // 只读注册表与发布源，判据在 check-script-file-assoc.mjs 头部。
  ['脚本文件关联（.mjs 被交出去落到编辑器 / bin 缺 shebang）', 'check-script-file-assoc.mjs'],
  // 12-28 新增：主体人格（subject/identity.md）重复段体检。
  // 事由：家会话的 persona-prefix 每轮整份注入，这份文件里 5 组段落在不同场所段落里逐字重复
  // （「这是我自己的屋子…」x6 等），实测多花 1,760 字 ≈ 959 token/轮，家与 QQ 每轮各付一遍。
  // 段落在别处还会被拼回去，所以留这道闸防复发；要清理用 --fix（写前整份备份）。
  ['主体人格重复段（每轮注入的 identity.md 同一句话重复多遍）', 'check-identity-dedupe.mjs'],
  // 12-28 新增：会话日志里 developer/message 的 turn/step 必须落在当时开着的 step 上。
  // 事由：注入剪枝早期版本挂在 agent/pre-step 上，在 step/start 之前追加退休事件，
  // 把 QQ 私聊（25fb1c0a）、群（596c1b95）、家（4d1ec5a6）、遗留（2c46021e）四份日志写坏，
  // 报「developer/message does not match an open turn and step」，会话直接 resume 不起来。
  // 任何「往会话里补消息」的新机制都可能复发，所以留这道闸；--fix 就地修。
  ['会话日志 turn/step 合法性（补消息落在没有 step 的位置）', 'check-session-logs.mjs'],
];

let failed = 0;
for (const [label, script] of CHECKS) {
  const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', script), ROOT], { encoding: 'utf8' });
  const out = `${r.stdout || ''}${r.stderr || ''}`.trim().split('\n');
  const head = out[0] || '(无输出)';
  const bad = r.status !== 0;
  if (bad) failed += 1;
  console.log(`${bad ? '✗' : '✓'} ${label}：${head}`);
  if (bad) {
    // 2026-12-20：崩在 import 期时，第一行只是 `file:///.../x.mjs:24` 这种栈帧，
    // 光看它不知道错在哪（CI 上就这么被卡了一轮）。把真正的错误行挑出来一起打。
    // `↳` 前缀是给 verify 用的：它只把这行（连同 ✗ 行）带进摘要，详情才到得了人眼前。
    const errLines = out.filter((l) => /(^|\s)(Error|TypeError|SyntaxError|ERR_[A-Z_]+)\b|\berror:/.test(l)).slice(0, 2);
    for (const line of errLines) console.log(`    ↳ ${line.trim()}`);
    for (const line of out.slice(1, 5)) if (!errLines.includes(line)) console.log(`    ${line}`);
  }
}
console.log(failed ? `\n${failed}/${CHECKS.length} 项未过` : `\n${CHECKS.length}/${CHECKS.length} 全过`);
process.exit(failed ? 1 : 0);
