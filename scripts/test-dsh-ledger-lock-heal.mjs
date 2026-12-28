// src/dsh-ledger-lock-heal.js 单测：只验节流与重入，绝不真跑 heal 脚本。
// 做法：nodePath 指向一个不存在的可执行文件 —— spawn 必然 ENOENT，走的是同一条
// 'error' 回调（running 置回 false、log 记一行），所以既测到了状态机，又不会
// 真的去删任何锁文件。2026-12-13（第二十刀期间，该模块进 CI 时缺测试挡了 module-gate R3）。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { makeLedgerLockHealer } from '../src/dsh/dsh-ledger-lock-heal.js';

let pass = 0, fail = 0;
const fails = [];
function ok(name, cond, extra) {
  if (cond) { pass++; return; }
  fail++; fails.push(`${name}${extra ? ' — ' + extra : ''}`);
}
function eq(name, actual, expected) {
  ok(name, actual === expected, `期望 ${JSON.stringify(expected)}，实得 ${JSON.stringify(actual)}`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-heal-'));
// 2026-12-20：healer 起子进程前会先判 scripts/heal-ledger-lock.mjs 是否存在（干净检出/沙箱
// 里 ROOT 可能是临时目录）。本测试的意图是「让 spawn 必然失败」，所以脚本要造出来，
// 让失败发生在 nodePath 那一端，而不是被守卫提前跳过。
fs.mkdirSync(path.join(tmp, 'scripts'), { recursive: true });
fs.writeFileSync(path.join(tmp, 'scripts', 'heal-ledger-lock.mjs'), '// stub');
const logs = [];
const healer = makeLedgerLockHealer({
  root: tmp,
  nodePath: path.join(tmp, 'no-such-node-binary'), // 保证 spawn 必然失败
  log: (...a) => logs.push(a.join(' ')),
});

ok('导出的是函数', typeof healer === 'function');

// 一个 ENOENT 子进程会同时触发 'error' 和 'close' 两个回调（都 log 一行），
// 所以"起了几次子进程"要按「启动失败」出现的次数数，不能数日志总行数。
const started = () => logs.filter((l) => /启动失败/.test(l)).length;

// 1 同步连续两次：第二次必须被 running 挡住（第一次还没收到 error 回调）
healer('掉线');
healer('掉线');
await sleep(150);
eq('重入只起一个子进程', started(), 1);
ok('日志能对上触发原因', logs.some((l) => /掉线/.test(l)), logs.join(' | '));

// 2 30 秒节流：error 之后 running 已复位，但 lastAt 还在 30s 窗口内
healer('掉线');
await sleep(150);
eq('30s 内不重复触发', started(), 1);

// 3 默认 reason：不传参数也要能跑
healer();
await sleep(150);
eq('空 reason 也不额外触发（仍在 30s 窗口）', started(), 1);

// 4 传个不是字符串的 reason 也不能炸
let threw = null;
try { healer(12345); } catch (e) { threw = e; }
ok('reason 类型奇怪也不抛', threw === null, String(threw));

fs.rmSync(tmp, { recursive: true, force: true });

console.log(`\n${pass} 通过 / ${fail} 失败`);
if (fail) { for (const f of fails) console.log('  ✖ ' + f); process.exit(1); }