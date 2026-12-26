#!/usr/bin/env node
/**
 * 守护心跳判定专项（零副作用）：判活 / 僵锁 / 无锁 / PID 复用 / 批量 / 描述 / CLI。
 *
 * 用临时目录造 lock 文件 + 注入 aliveFn/cmdFn 桩，不碰真实 state/、不重启任何守护。
 * 用法：node scripts/test-heartbeat-lib.mjs [--json]
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  checkGuardian, auditHeartbeats, describeHeartbeat, processAlive, DEFAULT_GUARDS,
} from '../src/heartbeat-lib.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const results = [];
const check = (name, ok, detail = '') => results.push({ name, ok: !!ok, detail: String(detail).slice(0, 200) });
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qq-heartbeat-'));
const NOW = 1_700_000_000_000;
const g = { id: 'x-guard', label: '测试守卫', lock: 'x-guard.lock', script: 'x-guard.mjs' };

function putLock(pid, ageSec = 10) {
  const p = path.join(tmp, g.lock);
  fs.writeFileSync(p, String(pid), 'utf8');
  const t = NOW - ageSec * 1000;
  fs.utimesSync(p, t / 1000, t / 1000);
  return p;
}

try {
  // ── processAlive 判活语义（ESRCH 死 / EPERM 活 / 其它保守活）────────────
  check('process.kill 桩=真→活', processAlive(123, () => true) === true);
  check('process.kill 桩=假→死', processAlive(123, () => false) === false);
  check('非正整数 PID→死', processAlive(0, () => true) === false && processAlive(-1, () => true) === false);
  check('非整数 PID→死', processAlive('x', () => true) === false);
  const realDead = (() => { try { return processAlive(2_147_483_647, undefined) === false; } catch { return true; } })();
  check('真实死 PID 判死', realDead, 'ESRCH 场景');

  // ── 正常存活 ──────────────────────────────────────────────────────────
  putLock(4242);
  const alive = checkGuardian(g, { stateDir: tmp, now: NOW, aliveFn: () => true, cmdFn: () => 'node x-guard.mjs' });
  check('锁+PID活→alive', alive.alive === true, JSON.stringify(alive));
  check('锁+PID活→PID 正确', alive.pid === 4242);
  check('锁年龄计算', Math.abs(alive.lockAgeSec - 10) <= 1, `lockAgeSec=${alive.lockAgeSec}`);
  check('交叉验证同名→不可疑', alive.suspicious === false);

  // ── 僵锁（PID 已死）───────────────────────────────────────────────────
  const dead = checkGuardian(g, { stateDir: tmp, now: NOW, aliveFn: () => false, cmdFn: () => '' });
  check('僵锁→死', dead.alive === false);
  check('僵锁给死因', /已不存在|僵锁/.test(dead.reason), dead.reason);

  // ── 无锁文件 ──────────────────────────────────────────────────────────
  fs.unlinkSync(path.join(tmp, g.lock));
  const noLock = checkGuardian(g, { stateDir: tmp, now: NOW, aliveFn: () => true });
  check('无锁→死+原因', noLock.alive === false && /无锁文件/.test(noLock.reason), noLock.reason);
  check('无锁→pid=0', noLock.pid === 0);

  // ── 非法锁内容 ────────────────────────────────────────────────────────
  fs.writeFileSync(path.join(tmp, g.lock), 'not-a-pid', 'utf8');
  const badLock = checkGuardian(g, { stateDir: tmp, now: NOW, aliveFn: () => true });
  check('非法锁→死+原因', badLock.alive === false && /非 PID/.test(badLock.reason), badLock.reason);

  // ── PID 复用软校验 ────────────────────────────────────────────────────
  putLock(5555);
  const reused = checkGuardian(g, { stateDir: tmp, now: NOW, aliveFn: () => true, cmdFn: () => 'node totally-other.mjs' });
  check('命令行不含脚本→可疑', reused.suspicious === true, reused.reason);
  check('可疑仍算 alive（软报）', reused.alive === true);
  const cmdReadFail = checkGuardian(g, { stateDir: tmp, now: NOW, aliveFn: () => true, cmdFn: () => '' });
  check('读不到命令行→跳过校验不误报', cmdReadFail.suspicious === false && cmdReadFail.alive === true);
  const verifyOff = checkGuardian(g, { stateDir: tmp, now: NOW, aliveFn: () => true, cmdFn: () => 'node other.mjs', verifyCmd: false });
  check('verifyCmd=false→不校验', verifyOff.suspicious === false);

  // ── 批量聚合 ──────────────────────────────────────────────────────────
  const guards = [
    { ...g, id: 'a', lock: 'a.lock' },
    { ...g, id: 'b', lock: 'b.lock' },
    { ...g, id: 'c', lock: 'c.lock' },
  ];
  const aliveMap = { 101: true, 102: false, 103: true };
  for (const [i, pid] of [101, 102, 103].entries()) fs.writeFileSync(path.join(tmp, guards[i].lock), String(pid), 'utf8');
  const batch = auditHeartbeats(guards, {
    stateDir: tmp, now: NOW, aliveFn: (pid) => aliveMap[pid] === true, cmdFn: () => '',
  });
  check('批量 total', batch.summary.total === 3, JSON.stringify(batch.summary));
  check('批量 dead 识别', batch.summary.dead === 1 && batch.deadIds[0] === 'b', batch.deadIds.join(','));
  check('批量 allAlive=false', batch.allAlive === false);
  const allGood = auditHeartbeats(guards, { stateDir: tmp, now: NOW, aliveFn: () => true, cmdFn: () => '' });
  check('批量全活 allAlive=true', allGood.allAlive === true);

  // ── 描述文案 ──────────────────────────────────────────────────────────
  check('描述含计数', /守护心跳 3\/3/.test(describeHeartbeat(allGood)), describeHeartbeat(allGood));
  check('描述含死项', /已死：b/.test(describeHeartbeat(batch)), describeHeartbeat(batch));
  check('描述含全部存活', /全部存活/.test(describeHeartbeat(allGood)));

  // ── CLI 输出（真读 state，只读）───────────────────────────────────────
  // 必须用 spawnSync 而不是 execFileSync：CLI 末尾是 `process.exitCode = audit.allAlive ? 0 : 1`，
  // 只要此刻有守护没活就返回 1，execFileSync 会把非 0 当异常直抛，整条测试断在第 25 项、只剩一条
  // 「测试执行未抛异常」——11-24 批量回归那条 25 PASS / 1 FAIL 就是这么来的（当时有守护在抖），
  // 跟本文件要验的东西无关。改成「结构照断言、退出码语义单独成项」，两种处境都能给出准确原因。
  const runCli = (...args) => spawnSync(
    process.execPath, [path.join(ROOT, 'src/heartbeat-lib.js'), ...args],
    { encoding: 'utf8', timeout: 12_000 },
  );
  const cliAt = Date.now();
  const cliRun = runCli('--json');
  const cliMs = Date.now() - cliAt;
  let cli = {};
  try { cli = JSON.parse(cliRun.stdout || ''); } catch { /* 解析失败按缺项判红，detail 里带原因 */ }
  const cliItems = Array.isArray(cli.items) ? cli.items : [];
  const cliWhy = `耗时 ${cliMs}ms status=${cliRun.status}`
    + `${cliRun.signal ? ` signal=${cliRun.signal}` : ''}`
    + `${cliRun.error ? ` error=${cliRun.error.code}` : ''}`
    + `${cliRun.stderr ? ` stderr=${String(cliRun.stderr).trim().slice(0, 120)}` : ''}`;
  check('CLI JSON 结构', cliItems.length === DEFAULT_GUARDS.length,
    `items=${cliItems.length} 期望=${DEFAULT_GUARDS.length}；${cliWhy}`);
  check('CLI 每项有 id/alive', cliItems.every((x) => typeof x.id === 'string' && typeof x.alive === 'boolean'), cliWhy);
  // 退出码语义：全活→0、有死→1。独立成项，与「守护是否恰好活着」解耦，不许再让它把整条测试带走。
  check('CLI 退出码随 allAlive', cliRun.status === (cli.allAlive ? 0 : 1),
    `status=${cliRun.status} allAlive=${cli.allAlive} 死项=${(cli.deadIds || []).join(',') || '无'}`);
  const cliTextRun = runCli();
  check('CLI 人读含摘要', /守护心跳 \d+\/\d+/.test(String(cliTextRun.stdout || '')),
    String(cliTextRun.stdout || '').split('\n')[0] || `status=${cliTextRun.status}`);

  // ── butler 接线静态断言（防「改了没接上」）────────────────────────────
  const butlerSrc = fs.readFileSync(path.join(ROOT, 'scripts/butler.mjs'), 'utf8');
  check('butler import 心跳库', /import \{ auditHeartbeats, describeHeartbeat \}.*heartbeat-lib\.js/.test(butlerSrc));
  check('butler 注册巡检段', /\['heartbeat', \(\) => inspectHeartbeats\(\)\]/.test(butlerSrc));
  check('butler 死守护进 L3', /need\('guard-dead'/.test(butlerSrc));
  check('butler 记录 raw.heartbeat', /ctx\.raw\.heartbeat = audit/.test(butlerSrc));
} catch (e) {
  check('测试执行未抛异常', false, e?.stack || String(e));
} finally {
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
}

const pass = results.filter((r) => r.ok).length;
const fail = results.length - pass;
if (process.argv.includes('--json')) {
  console.log(JSON.stringify({ pass, fail, results }, null, 2));
} else {
  for (const r of results) if (!r.ok) console.log(`FAIL ${r.name} ${r.detail}`);
  console.log(`heartbeat-lib 专项：${pass} PASS / ${fail} FAIL`);
}
process.exitCode = fail ? 1 : 0;
