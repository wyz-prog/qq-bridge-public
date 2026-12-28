/**
 * 启动期「ROOT 下一定有这样的脚本」假设的守卫（2026-12-20）。
 *
 * 为什么单独立一条判据：bridge 启动时有三处会拿 `ROOT/scripts/xxx.mjs` 直接起子进程
 * （备份 tick、DSH 会话目录清扫、dsh-world 补丁重打）。生产上 ROOT 就是仓库，脚本一定在；
 * 但**测试沙箱与干净检出里 ROOT 指向临时目录**，脚本不在 → 子进程起不来，打出的是
 * `Cannot find module` 一类噪声，而噪声会把真故障一起埋掉，覆盖率白盒批也因此不稳。
 *
 * 判据口径：ROOT 下没有脚本时**跳过并不起子进程**，日志明确写「属测试沙箱/干净检出」；
 * 有脚本时行为不变（仍会起子进程）。这里用假 deps 直测工厂，不真起 bridge。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createBackupTick } from '../src/bridge-backup-tick.js';
import { createSessionSweepTick } from '../src/bridge-session-sweep-tick.js';

const mkRoot = () => fs.mkdtempSync(path.join(os.tmpdir(), 'qq-root-guard-'));

test('备份 tick：ROOT 下没有 scripts/backup.mjs 时只跳过、不起子进程', () => {
  const root = mkRoot();
  const logs = [];
  const spawned = [];
  const tick = createBackupTick({
    path,
    newestBackupMtime: () => 0, // 0 = 从没备份过，正常会触发一次 full
    spawn: (...args) => { spawned.push(args); return { stderr: { on() {} }, on() {} }; },
    log: (m) => logs.push(String(m)),
    cfg: { backup: {} },
    ROOT: root,
    scriptExists: (p) => fs.existsSync(p),
    setBackupBusy() {},
    getBackupBusy: () => false,
  });
  tick();
  assert.equal(spawned.length, 0, 'ROOT 下没有备份脚本时不许起子进程（否则就是 MODULE_NOT_FOUND 噪声）');
  assert.ok(logs.some((l) => l.includes('跳过') && l.includes('backup.mjs')), `要留下可读的跳过原因，实际：${logs.join(' | ')}`);
});

test('备份 tick：ROOT 下有 scripts/backup.mjs 时照旧起子进程（守卫不放水）', () => {
  const root = mkRoot();
  fs.mkdirSync(path.join(root, 'scripts'), { recursive: true });
  fs.writeFileSync(path.join(root, 'scripts', 'backup.mjs'), '// fixture\n');
  const spawned = [];
  const tick = createBackupTick({
    path,
    newestBackupMtime: () => 0,
    spawn: (...args) => { spawned.push(args); return { stderr: { on() {} }, on() {} }; },
    log: () => {},
    cfg: { backup: {} },
    ROOT: root,
    scriptExists: (p) => fs.existsSync(p),
    setBackupBusy() {},
    getBackupBusy: () => false,
  });
  tick();
  assert.equal(spawned.length, 1, '脚本在就必须真跑，别把守卫写成「一律跳过」');
  assert.ok(String(spawned[0][1][0]).endsWith(path.join('scripts', 'backup.mjs')), '起的必须是 ROOT 下那个脚本');
});

test('会话清扫 tick：ROOT 下没有 prune-dsh-sessions.mjs 时跳过清扫脚本、不起子进程', () => {
  const root = mkRoot();
  const logs = [];
  const execs = [];
  const tick = createSessionSweepTick({
    path,
    execFile: (...args) => { execs.push(args[1]); },
    log: (m) => logs.push(String(m)),
    sessionSweepCfg: () => ({ enabled: true }),
    ROOT: root,
    scriptExists: (p) => fs.existsSync(p),
    getDshReady: () => false, // DSH 不可达：后面的清扫会自己早退，这里只验清扫脚本那一段
    getLastSessionPruneDay: () => '',
    setLastSessionPruneDay: () => {},
    getSessionSweepRunning: () => false,
    setSessionSweepRunning: () => {},
    sweepSupersededBridgeSessions: async () => ({ count: 0 }),
    reconcileSessionTitles: async () => {},
    sweepOrphanMachineSessions: async () => {},
  });
  return tick().then(() => {
    assert.equal(execs.length, 0, 'ROOT 下没有清扫脚本时不许起子进程');
    assert.ok(logs.some((l) => l.includes('跳过') && l.includes('prune-dsh-sessions.mjs')), `要留下跳过原因，实际：${logs.join(' | ')}`);
  });
});
