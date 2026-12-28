#!/usr/bin/env node
/**
 * test-dsh-restart-scripts.mjs — 死透窗口作业清单直测（WP2.2）。
 *
 * 抽出清单前先锁行为，防止重构时把顺序/参数/超时抄错，或把特殊作业误塞进同构循环：
 *   1. 清单条数与顺序（id 序列）对齐主流程原始先后；
 *   2. 每条 node 脚本真实存在，无悬空引用；
 *   3. 特殊作业（ps1 锁清扫 / python patch.py / 条件钉模型）不在 node 清单里；
 *   4. 只有 room-prune 用 spawnSync（容忍 exit 3）；
 *   5. 超时/参数对齐现状（cookie-guard 45s、两个 asar 60s、其余 20/30s）；
 *   6. 执行器按序调用、stdout 逐行留痕；某作业抛错只跳过不中断。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEAD_WINDOW_JOBS, runDeadWindowJobs } from './dsh-restart-scripts.mjs';

const SELF = fileURLToPath(import.meta.url);
const SCRIPTS = path.dirname(SELF);
const ROOT = path.resolve(SCRIPTS, '..');

let pass = 0, fail = 0;
function ok(name, cond, extra = '') {
  if (cond) { pass++; console.log(`  PASS  ${name}${extra ? '  ' + extra : ''}`); }
  else { fail++; console.log(`  FAIL  ${name}${extra ? '  ' + extra : ''}`); }
}

const EXPECTED_IDS = [
  'registry-clean', 'room-prune', 'kill-stale-watch', 'cookie-guard', 'profile-guard',
  'world-qq', 'world-runtime', 'world-guard', 'plugin-engines',
  'album-qq', 'model-window-names', 'pet-watch-surface',
  'asar-default-model', 'asar-effort',
];

console.log('死透窗口作业清单直测\n' + '='.repeat(60));

// 1. 条数与顺序
ok('清单 14 条', DEAD_WINDOW_JOBS.length === EXPECTED_IDS.length, `n=${DEAD_WINDOW_JOBS.length}`);
ok('id 顺序对齐主流程', DEAD_WINDOW_JOBS.map((j) => j.id).join(',') === EXPECTED_IDS.join(','));

// 2. 脚本真实存在
let missing = [];
for (const j of DEAD_WINDOW_JOBS) {
  if (!fs.existsSync(path.join(SCRIPTS, j.node))) missing.push(j.node);
}
ok('每条 node 脚本存在', missing.length === 0, missing.join(', '));

// 3. 特殊作业不得混进 node 清单
const allNodes = DEAD_WINDOW_JOBS.map((j) => j.node).join('|');
ok('不含 ps1 锁清扫', !allNodes.includes('lock-sweep'));
ok('不含 python patch.py', !allNodes.includes('patch.py'));
ok('不含条件钉模型脚本', !allNodes.includes('pin-dsh-default-model'));
ok('清单 args 不带 --provider', !DEAD_WINDOW_JOBS.some((j) => j.args.includes('--provider')));

// 4. spawnSync 仅 room-prune
const spawnSyncJobs = DEAD_WINDOW_JOBS.filter((j) => j.spawnSync).map((j) => j.id);
ok('仅 room-prune 走 spawnSync', spawnSyncJobs.length === 1 && spawnSyncJobs[0] === 'room-prune', spawnSyncJobs.join(','));

// 4b. 分组：pre 9 条在 python 补丁前，post 5 条在其后
const preIds = DEAD_WINDOW_JOBS.filter((j) => j.group === 'pre').map((j) => j.id);
const postIds = DEAD_WINDOW_JOBS.filter((j) => j.group === 'post').map((j) => j.id);
ok('pre 组 9 条', preIds.length === 9, preIds.join(','));
ok('post 组 5 条', postIds.length === 5, postIds.join(','));
ok('pre 末位是 plugin-engines', preIds[preIds.length - 1] === 'plugin-engines');
ok('post 首位是 album-qq', postIds[0] === 'album-qq');

// 5. 超时对齐现状
const byId = Object.fromEntries(DEAD_WINDOW_JOBS.map((j) => [j.id, j]));
ok('cookie-guard 超时 45000', byId['cookie-guard'].timeout === 45000);
ok('asar-default-model 超时 60000', byId['asar-default-model'].timeout === 60000);
ok('asar-effort 超时 60000', byId['asar-effort'].timeout === 60000);
ok('cookie-guard 带 --keep 3 --wait-ms 30000',
  JSON.stringify(byId['cookie-guard'].args) === JSON.stringify(['--keep', '3', '--wait-ms', '30000']));
ok('两个 asar 带 --apply',
  byId['asar-default-model'].args.includes('--apply') && byId['asar-effort'].args.includes('--apply'));

// 6. 执行器：按序调用、stdout 逐行留痕
const calls = [];
const logs = [];
runDeadWindowJobs({
  ROOT,
  log: (l) => logs.push(l),
  runner: (job, args, opts) => {
    calls.push({ id: job.id, args, timeout: opts.timeout });
    return `line-a\nline-b`;
  },
});
ok('执行器按清单顺序调用', calls.map((c) => c.id).join(',') === EXPECTED_IDS.join(','));
ok('每次调用带脚本路径+参数', calls.every((c) => c.args[0] === path.join(ROOT, 'scripts', DEAD_WINDOW_JOBS.find((j) => j.id === c.id).node)));
ok('stdout 逐行留痕', logs.filter((l) => l.includes('line-a')).length === EXPECTED_IDS.length &&
  logs.filter((l) => l.includes('line-b')).length === EXPECTED_IDS.length);

// 6b. group 过滤：只跑 pre 组
const callsPre = [];
runDeadWindowJobs({ ROOT, group: 'pre', runner: (job) => { callsPre.push(job.id); return ''; } });
ok('group=pre 只调 pre 组', callsPre.join(',') === preIds.join(','), callsPre.join(','));

// 7. 某作业抛错：跳过不中断，后续作业仍跑
const calls2 = [];
const logs2 = [];
runDeadWindowJobs({
  ROOT,
  log: (l) => logs2.push(l),
  runner: (job) => {
    calls2.push(job.id);
    if (job.id === 'world-qq') throw new Error('boom world-qq');
    return '';
  },
});
ok('抛错后后续作业仍跑', calls2[calls2.length - 1] === 'asar-effort', `最后=${calls2[calls2.length - 1]}`);
ok('抛错记跳过行', logs2.some((l) => l.includes('world-qq') && l.includes('跳过') && l.includes('boom world-qq')));

console.log(`\n结果：${pass} PASS / ${fail} FAIL`);
process.exit(fail ? 1 : 0);
