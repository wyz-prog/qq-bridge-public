#!/usr/bin/env node
// 任务归因判据测试（2026-12-12，N22）
// 为什么要有：按任务归因最容易出的错不是"算错单价"，而是"少算一条/把没映射的悄悄丢掉"。
// 所以判据不只看分成几堆，还要对总账：分组之和必须等于总账（守恒），未映射必须显式进 unattributed。
// 用例：
//   ① bind 两次把 s1/s2 绑到同一单
//   ② 报表守恒：分组之和 = 总账（与 token-ledger.summary 的合计一致）
//   ③ 一单两会话合计 = 两会话各自成本之和
//   ④ 未映射会话进 unattributed，不被丢掉
//   ⑤ unbind 后该会话回到 unattributed
//   ⑥ 账本不存在时 exit 0 且 missing=true（不把"没数据"判成红）
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'task-attr-'));
const LEDGER = path.join(tmp, 'token-usage.jsonl');
const MAP = path.join(tmp, 'session-task.json');
let pass = 0;
let fail = 0;
const ok = (label, cond, extra = '') => {
  if (cond) { pass++; console.log(`  ✓ ${label}`); } else { fail++; console.log(`  ✗ ${label} ${extra}`); }
};

const PRICE_TABLE = {
  version: 'attr-test',
  currency: 'CNY',
  symbol: '¥',
  unit: 1e6,
  peakMultiplier: 1,
  peakWindows: [],
  peakWeekdays: [],
  holidays: [],
  fallbackModel: 'm',
  models: { m: { label: 'm', off: { cacheHit: 1, cacheMiss: 1, cacheWrite: 1, output: 1 } } },
};
const T0 = Date.UTC(2026, 11, 7, 4, 0, 0);
const NOW = T0 + 3 * 3600 * 1000;
const usage = (i, o) => ({ inputTokens: i, outputTokens: o });

const { createTokenLedger } = await import(pathToFileURL(path.join(ROOT, 'src', 'token/token-ledger.js')).href);
process.env.SESSION_TASK_FILE = MAP; // 账本创建时按它挂归因器（测试不碰仓库 state/）
const ledger = createTokenLedger({
  file: LEDGER,
  log: () => {},
  now: () => NOW,
  priceTable: PRICE_TABLE,
  resolveKey: (sid) => ({ s1: 'k1', s2: 'k2', s3: 'k3' })[sid],
});
const ev = (seq, turn, u) => ({ seq, time: T0 + seq * 1000, type: 'assistant/message', data: { turn, step: 1, model: 'm', usage: u } });
ledger.ingestEvent({ sessionId: 's1', event: ev(1, 1, usage(1000, 100)) });
ledger.ingestEvent({ sessionId: 's1', event: ev(2, 2, usage(2000, 200)) });
ledger.ingestEvent({ sessionId: 's2', event: ev(3, 1, usage(500, 50)) });
ledger.ingestEvent({ sessionId: 's3', event: ev(4, 1, usage(300, 30)) });
const summary = ledger.summary();
const convCost = (k) => (summary.conversations.find((c) => c.key === k) || {}).cost || 0;

const attrCli = (args) => spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'task-attribution.mjs'), ...args], {
  encoding: 'utf8',
  env: { ...process.env, SESSION_TASK_FILE: MAP },
});
const reportCli = (args) => spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'token-by-task.mjs'), '--file', LEDGER, '--map', MAP, ...args], {
  encoding: 'utf8',
  env: { ...process.env, SESSION_TASK_FILE: MAP, TOKEN_USAGE_FILE: LEDGER },
});
const reportOf = (r) => {
  try { return JSON.parse(r.stdout); } catch { return null; }
};

console.log('\n【任务归因判据】');

// ① bind
const b1 = attrCli(['bind', '--session', 's1', '--task', 't-demo']);
const b2 = attrCli(['bind', '--session', 's2', '--task', 't-demo']);
ok('bind s1/s2 → t-demo 成功', b1.status === 0 && b2.status === 0, `${b1.stdout}${b2.stdout}`);
const mapJson = JSON.parse(fs.readFileSync(MAP, 'utf8'));
ok('映射文件两个会话都在', mapJson.sessions.s1 === 't-demo' && mapJson.sessions.s2 === 't-demo', JSON.stringify(mapJson));

// ②③④ 归因（直接用账本的 byTask，与 summary 同一套口径）
const bt1 = ledger.byTask();
const demo = bt1.tasks.find((t) => t.taskId === 't-demo');
ok('一单两会话：t-demo 覆盖 2 会话 / 3 次', demo && demo.sessions === 2 && demo.turns === 3, JSON.stringify(bt1.tasks));
ok('守恒：byTask 合计 = summary 合计', Math.abs(bt1.total - summary.totals.cost) < 1e-9, `${bt1.total} vs ${summary.totals.cost}`);
ok('一单合计 = 两会话各自成本之和', demo && Math.abs(demo.cost - (convCost('k1') + convCost('k2'))) < 1e-9, `demo=${demo?.cost} conv=${convCost('k1') + convCost('k2')}`);
ok('未映射 s3 进 unattributed（未丢）', bt1.unattributed.sessions === 1 && Math.abs(bt1.unattributed.cost - convCost('k3')) < 1e-9, JSON.stringify(bt1.unattributed));

// ⑤ unbind
const u1 = attrCli(['unbind', '--session', 's1']);
const bt2 = ledger.byTask();
const demo2 = bt2.tasks.find((t) => t.taskId === 't-demo');
ok('unbind 后 s1 回到 unattributed', u1.status === 0 && demo2?.sessions === 1 && bt2.unattributed.sessions === 2, JSON.stringify(bt2.tasks));

// ⑥ CLI 冒烟 + 账本不存在
const rc = reportCli(['--json']);
const jc = reportOf(rc);
ok('CLI 报表 exit 0 且守恒', rc.status === 0 && jc?.conserved === true && jc?.missing === false, rc.stdout.slice(0, 200));
const r3 = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'token-by-task.mjs'), '--file', path.join(tmp, 'nope.jsonl'), '--map', MAP, '--json'], { encoding: 'utf8' });
const j3 = reportOf(r3);
ok('账本不存在 exit 0 且 missing=true', r3.status === 0 && j3?.missing === true, r3.stdout.slice(0, 200));

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`\n${fail ? '✗' : '✓'} 任务归因 ${pass}/${pass + fail} 通过`);
process.exit(fail ? 1 : 0);
