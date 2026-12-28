#!/usr/bin/env node
/**
 * 杂项管家「触发链路 + 自愈根因」的行为级回归（零副作用）。
 *
 * 为什么用临时目录里的假 butler.mjs：真跑 butler 会覆盖 state/butler/latest.*、
 * 写 runs 留痕、甚至改 config.json；回归脚本宣称「纯读无副作用」，不能破这个契约。
 * 这里用 execFile 真起子进程验证 spawn / 回调 / 日志 / 节流，但子进程只打印一行。
 * 真项目里的接线用静态断言守（防止「同一个东西两份」的老毛病复发），
 * config 基线修复也用源码断言守住那两行关键语句。
 *
 * 用法：node scripts/test-butler-trigger.mjs [--json]
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnButlerAuto, BUTLER_THROTTLE_MS } from '../src/butler-trigger.js';
import { bridgeSource } from './lib/bridge-source.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const results = [];
const add = (name, ok, detail = '') => results.push({ name, ok: !!ok, detail: String(detail).slice(0, 220) });

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qq-butler-trigger-'));
try {
  fs.mkdirSync(path.join(tmp, 'scripts'), { recursive: true });
  // 假脚本把收到的 argv 打印出来，便于断言「触发源是否透传」。
  fs.writeFileSync(path.join(tmp, 'scripts', 'butler.mjs'), "console.log('[butler] argv ' + process.argv.slice(2).join(' '));\n", 'utf8');
  const logs = [];
  let done = 0;
  const kick = (opts = {}) => spawnButlerAuto({
    root: tmp, log: (s) => logs.push(s), onDone: () => { done += 1; }, ...opts,
  });

  const a = kick({ reason: '回归-启动巡检', trigger: 'startup', force: true });
  add('首次触发真的拉起子进程', a.spawned === true && !!a.child, `spawned=${a.spawned}`);
  if (a.child) await new Promise((res) => a.child.on('close', res));
  add('子进程完成后日志与 onDone 都到位',
    done === 1 && logs.some((x) => x.includes('回归-启动巡检') && x.includes('argv --auto --trigger startup')), logs.join(' | '));

  const p = kick({ reason: '回归-端口对齐', trigger: 'portalign', force: true, throttleMs: 0 });
  if (p.child) await new Promise((res) => p.child.on('close', res));
  add('端口对齐触发源透传 --trigger portalign',
    p.spawned === true && logs.some((x) => x.includes('--trigger portalign')), logs.join(' | '));

  const b = kick({ reason: '回归-端口对齐' });
  add('60 秒内第二次触发被节流（不重复 spawn）',
    b.spawned === false && b.reason === 'throttled', JSON.stringify(b));

  const c = kick({ reason: '回归-强制', force: true, throttleMs: 0 });
  add('节流窗口设为 0 时仍可再次触发', c.spawned === true);
  if (c.child) await new Promise((res) => c.child.on('close', res));
  // done 累计：a（启动）+ p（端口对齐）+ c（强制）= 3；b 被节流、d 未启用，不计入。
  add('onDone 按实际 spawn 次数累计', done === 3, `done=${done}`);

  const d = spawnButlerAuto({ root: tmp, enabled: false });
  add('enabled=false 时完全不拉起', d.spawned === false && d.reason === 'disabled');
  add('默认节流窗口为 60 秒', BUTLER_THROTTLE_MS === 60_000, String(BUTLER_THROTTLE_MS));

  const src = bridgeSource();
  const butler = fs.readFileSync(path.join(ROOT, 'scripts', 'butler.mjs'), 'utf8');
  add('bridge.js 从统一模块引入触发函数',
    /import \{ spawnButlerAuto \} from '\.\/butler-trigger\.js'/.test(src));
  const calls = (src.match(/spawnButlerAuto\(\{/g) || []).length;
  add('启动与端口对齐共用同一实现（≥2 处调用）', calls >= 2, `calls=${calls}`);
  add('旧的手写 spawn 副本已删除', !/\[butlerScript, '--auto'\]/.test(src));
  add('端口对齐只在 config 落盘成功后触发',
    /if \(portPersisted[\s\S]{0,400}spawnButlerAuto/.test(src));
  add('butler 有并发互斥锁且入口会检查',
    /function acquireLock\(\)/.test(butler) && /if \(!acquireLock\(\)\)/.test(butler));
  add('config 补回后用补回后的键集合刷新基线',
    /keys = Object\.keys\(back\)/.test(butler));
  add('config 检查文案按最终磁盘状态重算',
    /const finalCfg = readJson\(CONFIG\)/.test(butler));
  add('控制台会把 skipped 结果透传给用户',
    /r && r\.skipped/.test(fs.readFileSync(path.join(ROOT, 'public', 'console.html'), 'utf8')));
} finally {
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
}

const fail = results.filter((r) => !r.ok).length;
if (process.argv.includes('--json')) {
  console.log(JSON.stringify({ pass: results.length - fail, fail, results }, null, 2));
} else {
  for (const r of results) console.log(`${r.ok ? '✓' : '✗'} ${r.name}${r.detail ? ' — ' + r.detail : ''}`);
  console.log(`结论：${results.length - fail} PASS / ${fail} FAIL`);
}
process.exitCode = fail ? 1 : 0;
