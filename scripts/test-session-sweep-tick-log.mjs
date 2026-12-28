// sessionSweepTick 的 prune 日志取值闸（2026-12-27）
//
// 为什么需要：prune 脚本输出多行，最后一行是「清理隔离区：node scripts/… --empty-trash」这类提示语。
// 老代码 pop() 取最后一行当结果写日志，实测写出「每日会话目录清理：清理隔离区：node scripts/…」，
// 看起来像什么都没清 —— 真清掉 1369 个文件也看不出来。可观测性错了，下次出问题还是看不出来。
//
// 零污染：全用假 execFile / 假 ROOT，不起子进程、不碰真实 DSH 目录。

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createSessionSweepTick } from '../src/bridge-session-sweep-tick.js';

let pass = 0;
let fail = 0;
const out = [];
function check(name, ok, detail) {
  if (ok) { pass += 1; out.push(`  ✓ ${name}`); }
  else { fail += 1; out.push(`  ✗ ${name}${detail ? `：${detail}` : ''}`); }
}

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'sweep-log-test-'));
fs.mkdirSync(path.join(ROOT, 'scripts'), { recursive: true });
fs.writeFileSync(path.join(ROOT, 'scripts', 'prune-dsh-sessions.mjs'), '// stub');

async function runTick(stdout) {
  const logs = [];
  const calls = [];
  let idsExistedAtApply = null;
  const idsPath = path.join(ROOT, 'state', 'dsh-session-ids.json');
  try { fs.rmSync(idsPath, { force: true }); } catch { /* 每次跑前清掉，才能证明是这一轮写的 */ }
  // execFile 桩：第一次（prune --apply）回放给定 stdout，第二次（--empty-trash）回空。
  const execFile = (cmd, argv, opts, cb) => {
    calls.push(argv.join(' '));
    if (argv.includes('--empty-trash')) { cb(null, ''); return; }
    // 审查建议 2026-12-27：在 --apply 真正被调起的那一刻检查清单在不在。
    // 原来是 tick 跑完之后才 existsSync —— 那只证明「跑完有文件」，证明不了「先落盘再 prune」。
    // 路径也不硬编码：直接从这次调用的 --ids=<path> 取，断言对象就是被 prune 真正读的那个文件。
    if (argv.includes('--apply')) {
      const idsArg = argv.find((a) => String(a).startsWith('--ids=')) || '';
      const idsPathOfCall = idsArg ? String(idsArg).slice('--ids='.length) : idsPath;
      idsExistedAtApply = fs.existsSync(idsPathOfCall);
    }
    cb(null, stdout);
  };
  const tick = createSessionSweepTick({
    path, execFile, log: (m) => logs.push(m),
    sessionSweepCfg: () => ({ enabled: true, minAgeMs: 1, limit: 1 }),
    sweepSupersededBridgeSessions: async () => ({ count: 0 }),
    reconcileSessionTitles: async () => ({ ok: true, checked: 0, renamed: 0, ids: ['session-aaa'] }),
    sweepOrphanMachineSessions: async () => ({ count: 0 }),
    setLastSessionPruneDay: () => {},
    setSessionSweepRunning: () => {},
    ROOT, scriptExists: (p) => fs.existsSync(p),
    writeSessionIds: (p, text) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, text, 'utf8'); },
    getDshReady: () => true,
    getLastSessionPruneDay: () => '1970-01-01',
    getSessionSweepRunning: () => false,
  });
  await tick();
  return { logs, calls, idsExistedAtApply };
}

// ── 用例 1：两行都有时优先取「已搬入」——真搬了东西的实证行，信息量比 dry 摘要大
// （审查建议 2026-12-27：原来是「命中 || 已搬入」，把已搬入那行的实证挤掉了）
{
  const stdout = [
    '执行：命中 1369 个可清项，约 243MB（阈值 14 天未写，白名单 186 条）',
    '  newRoot  总2529 引用978 白名单186 主会话5 太新182 加锁0 候选1369',
    '    session-004ed331-e82b-4a39-a1de-50ad63cd9eb4 2026-12-13 184KB',
    '已搬入隔离区：1369 个（失败 0），约 243MB',
    '清理隔离区：node scripts/prune-dsh-sessions.mjs --empty-trash（默认保留 7 天）',
  ].join('\n');
  const { logs } = await runTick(stdout);
  const line = logs.find((l) => l.startsWith('每日会话目录清理：')) || '';
  check('两行都有时取「已搬入隔离区：1369 个」', line.includes('已搬入隔离区：1369 个'), line);
  check('日志里不出现 --empty-trash 提示语', !line.includes('--empty-trash'), line);
}

// ── 用例 1b：只有「命中」没有「已搬入」时回退到命中行
{
  const { logs } = await runTick('执行：命中 12 个可清项，约 3MB\n清理隔离区：node scripts/x --empty-trash\n');
  const line = logs.find((l) => l.startsWith('每日会话目录清理：')) || '';
  check('没有「已搬入」时回退取「命中」行', line.includes('命中 12 个可清项'), line);
}

// ── 用例 2：只有提示语时回退到最后一行，不崩
{
  const { logs } = await runTick('清理隔离区：node scripts/prune-dsh-sessions.mjs --empty-trash\n');
  const line = logs.find((l) => l.startsWith('每日会话目录清理：')) || '';
  check('输出只有提示语时回退取最后一行、不崩', line.startsWith('每日会话目录清理：清理隔离区'), line);
}

// ── 用例 3：prune 调用带上了 --ids 与 --days=14（架构判据不许退化）
{
  const { calls, idsExistedAtApply } = await runTick('执行：命中 0 个可清项，约 0MB\n');
  const pruneCall = calls.find((c) => c.includes('--apply')) || '';
  check('prune 调用带 --ids=<白名单路径>', pruneCall.includes('--ids='), pruneCall);
  check('prune 阈值是 --days=14', pruneCall.includes('--days=14'), pruneCall);
  check('--apply 被调起的那一刻清单已落盘（先 reconcile 后 prune）', idsExistedAtApply === true, String(idsExistedAtApply));
  check('跑完后清单仍在', fs.existsSync(path.join(ROOT, 'state', 'dsh-session-ids.json')));
}

console.log(out.join('\n'));
console.log(`\n${pass} 通过 / ${fail} 失败`);
fs.rmSync(ROOT, { recursive: true, force: true });
process.exit(fail === 0 ? 0 : 1);
