#!/usr/bin/env node
/**
 * 工具台账每日巡逻 —— 台账闸本身只是「读快照 + 判三条红线」，毫秒级，
 * 但快照要有人重扫才会更新。这道巡逻就是那个「有人」：每天扫一次、判一次，
 * 红了留报警文件，不靠谁记得手动跑 --scan。
 *
 * 为什么不能只在 pre-commit 里判：常驻名单是跟着提交改的，没提交的日子就没人看。
 * 而工具面是会「自己变多」的（装个插件就多一批），等下次提交才发现已经胖了。
 *
 * 用法：node scripts/tool-ledger-patrol.mjs
 * 计划任务：schtasks /TN "qq-bridge-tool-ledger-patrol"（每天 04:10，StartWhenAvailable）
 *
 * 结果去哪看：
 *   state/tool-ledger-patrol.log   每次追加一行（OK / WARN / RED + 尾部输出），只追加不改
 *   state/TOOL-LEDGER-ALERT.md     红了才写，绿了自动删除
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeFileAtomic } from '../src/atomic-write.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const STATE = path.join(ROOT, 'state');
const LOG = path.join(STATE, 'tool-ledger-patrol.log');
const ALERT = path.join(STATE, 'TOOL-LEDGER-ALERT.md');
const SNAPSHOT = path.join(STATE, 'tool-ledger-snapshot.json');

const pad = (n) => String(n).padStart(2, '0');
const now = new Date();
const stamp = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} `
  + `${pad(now.getHours())}:${pad(now.getMinutes())}`;

fs.mkdirSync(STATE, { recursive: true });

const run = (args) => spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'tool-ledger-gate.mjs'), ...args], {
  cwd: ROOT,
  encoding: 'utf8',
  maxBuffer: 64 * 1024 * 1024,
  windowsHide: true, // 计划任务经 hidden-run.vbs 起，父进程无控制台；不带的子进程会弹黑窗
});

// spawn 失败时 stdout/stderr 可能都是空的（比如 node 根本起不来），错误只在 .error 里。
// 不并进 out 的话，报警文件里就是「(没有任何输出)」，等于什么都没留。
const collect = (r) => `${r.stdout || ''}${r.stderr || ''}${r.error ? `[spawn error] ${r.error.message}` : ''}`.trim();

// ① 重扫：没有这一步，闸永远读的是上一次的快照，等于巡逻巡的是旧账
const scan = run(['--scan']);
if (scan.status !== 0) {
  const out = collect(scan);
  fs.appendFileSync(LOG, `${stamp}  RED  --scan 跑不动 exit=${scan.status}\n${out.split(/\r?\n/).slice(-14).join('\n')}\n`, 'utf8');
  await writeFileAtomic(ALERT, [
    '# 工具台账巡逻报警：连扫都扫不动',
    `- 时间：${stamp}`,
    `- 现象：\`node scripts/tool-ledger-gate.mjs --scan\` exit=${scan.status}`,
    '- 含义：闸坏了或 DSH 目录读不到。**这是「量不到就不报绿」，不是通过。**',
    '- 处置：先手动跑同一条命令看报错；确认 DSH_HOME 指得对，再重跑 patrol。',
    '## 原始输出（尾部 14 行）',
    '```',
    out.split(/\r?\n/).slice(-14).join('\n') || '(没有任何输出)',
    '```',
    '',
  ].join('\n'), {});
  console.error(`[tool-ledger-patrol] ${stamp} RED —— --scan 失败`);
  process.exit(1);
}

// ② 判：读刚写的快照走三条红线
const check = run([]);
const out = collect(check);
const tail = out.split(/\r?\n/).filter(Boolean).slice(-16).join('\n');

// ③ 迁移进度（不判红）：还有会话在真调老 snowluma MCP = 摘不掉它，值得每天看一眼
// 口径（2026-12-27 改）：只认 snap.mcpMigration —— 它由 --scan 按 tool/call 事件的确切时间算，
// 即「近 7 天活跃、且近 3 天真的调用过 mcp__snowluma__*」。旧口径看 sessionShapes 里的工具表名字，
// 那是会话当时存下来的历史快照，MCP 关了也不会变，于是天天报 9/28 的假警报。
let migration = '';
try {
  const snap = JSON.parse(fs.readFileSync(SNAPSHOT, 'utf8'));
  const mig = snap?.mcpMigration;
  if (!mig) {
    migration = '快照是旧口径（没有 tool/call 统计），重跑一次 --scan 才能判摘 MCP 的进度';
  } else if (mig.stillSnowlumaCount > 0) {
    migration = `近 24 小时仍尝试调 snowluma 旧名的会话 ${mig.stillSnowlumaCount}/${mig.activeSessions}（MCP 已下线，这些调用走 unknown 自愈；是旧预设/旧记忆残留，不是依赖）：${mig.stillSnowluma.join(', ')}`;
  }
} catch {
  // 快照解析不了不挡巡逻 —— 上一段闸已经会红
}

if (check.status === 0) {
  fs.appendFileSync(LOG, `${stamp}  ${migration ? 'WARN' : 'OK '}${migration ? `  ${migration}` : ''}\n`, 'utf8');
  fs.rmSync(ALERT, { force: true });
  // 不在这里复述红线是什么：判据归闸，巡逻只报「闸 exit 0」+ 闸自己吐的最后一条说明。
  // 否则哪天闸加了一条红线，这句写死的话就会跟闸对不上，读日志的人反被误导。
  const gateNote = out.split(/\r?\n/).filter((l) => l.startsWith('·')).find((l) => l.includes('常驻名单'))?.replace(/^·\s*/, '') ?? '闸 exit 0';
  console.log(`[tool-ledger-patrol] ${stamp} OK —— ${gateNote}${migration ? `；${migration}` : ''}`);
  process.exit(0);
}

const reason = check.status === 2 ? '闸自己跑不动（量不到就不报绿）' : '常驻名单踩了红线';
fs.appendFileSync(LOG, `${stamp}  RED  exit=${check.status}${migration ? `  ${migration}` : ''}\n${tail}\n`, 'utf8');
await writeFileAtomic(ALERT, [
  '# 工具台账巡逻报警',
  '',
  `- 时间：${stamp}`,
  `- 结论：${reason}（exit ${check.status}）`,
  '- 含义：常驻名单是**每轮必发**的东西，红一条就是每轮白付一份 token；超上限等于把「按需」做回「全量」',
  '- 处置：',
  '  1. 看下面红线条目，名字是不是「已退役却还挂在常驻」→ 从 `config/tool-scope-rules.json` 的 `alwaysOn` 摘掉',
  '  2. 名字台账里查不到 → 查是不是拼错，或工具早没了（`--shapes` 看哪个会话出现过）',
  '  3. 确认要退役的，加进 `scripts/lib/tool-ledger-retired.mjs` 的 `KNOWN_RETIRED`，单一真源',
  '- 恢复：处理完手动跑一次 `node scripts/tool-ledger-patrol.mjs`，绿了这个文件会自动删掉',
  '',
  '## 原始输出（尾部 16 行）',
  '',
  '```',
  tail || '(没有任何输出)',
  '```',
  '',
].join('\n'), {});

console.error(`[tool-ledger-patrol] ${stamp} RED exit=${check.status} —— ${reason}`);
console.error(tail);
process.exit(1);