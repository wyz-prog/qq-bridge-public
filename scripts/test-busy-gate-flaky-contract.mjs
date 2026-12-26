#!/usr/bin/env node
// test-busy-gate-flaky-contract.mjs — busy-gate 全套并发 flaky 根修判据（2026-12-05）
//
// 现象：全套跑时 test-busy-gate.mjs 偶发红：
//   「全量 1796465944287.0671 < 旧口径 1796465965114.7368」（差 20.8s），单跑必绿。
// 根因：第三判据对**实时写入**的 ~/.dsh/sessions 做了三次独立遍历（all / bridgeOnly /
//   newestSessionMtime），每次之间隔几十毫秒到几十秒；qq-bridge 会话在 t2 被写入后，
//   t2 的旧口径就超过 t1 的全量 —— 比较的不是同一份快照。产品代码没问题，是测试基建竞态。
// 根修：newestSessionMtime(rootDir = SESSIONS_ROOT) 支持注入；测试用临时离线夹具，
//   在同一份固定快照上比较，彻底不读实时会话目录。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { newestSessionMtime } from './lib-busy.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LIB = fs.readFileSync(path.join(ROOT, 'scripts', 'lib-busy.mjs'), 'utf8');
const TEST = fs.readFileSync(path.join(ROOT, 'scripts', 'test-busy-gate.mjs'), 'utf8');

let pass = 0, fail = 0;
const check = (name, fn) => {
  try { fn(); pass += 1; console.log('  ✓ ' + name); }
  catch (e) { fail += 1; console.error('  ✗ ' + name + '：' + e.message); }
};

// —— 源码形状判据：守住「注入口 + 测试不再直读实时目录」——
check('① newestSessionMtime 支持 rootDir 注入（默认参数）', () => {
  assert.match(LIB, /export function newestSessionMtime\s*\(\s*\w+\s*=\s*\w+\s*\)/,
    '须有 export function newestSessionMtime(rootDir = SESSIONS_ROOT)');
});

check('② 默认 root 仍是 SESSIONS_ROOT（生产调用行为不变）', () => {
  assert.match(LIB, /newestSessionMtime\s*\(\s*rootDir\s*=\s*SESSIONS_ROOT\s*\)/);
});

check('③ 库函数内部用注入的 rootDir，不再硬编码 SESSIONS_ROOT', () => {
  const start = LIB.indexOf('export function newestSessionMtime');
  const body = LIB.slice(start, LIB.indexOf('\n}', start));
  assert.match(body, /readdirSync\(\s*rootDir\s*,/);
});

check('④ 测试第三判据不再直读实时 SESSIONS_ROOT', () => {
  const at = TEST.indexOf("check('全量口径");
  assert.ok(at >= 0, '须保留第三判据');
  assert.doesNotMatch(TEST.slice(at), /SESSIONS_ROOT/,
    '判据函数体内不得读实时会话目录');
});

check('⑤ 测试改用临时离线夹具目录', () => {
  assert.match(TEST, /mkdtempSync/);
  assert.match(TEST, /tmpdir\(\)/);
  assert.match(TEST, /rmSync/, '夹具要能清理');
});

check('⑥ 夹具构造家会话目录（名字不含 qq-bridge）', () => {
  assert.match(TEST, /家会话|home-session|C-Users/);
});

check('⑦ 前两条源码静态判据仍在（不牺牲原有覆盖）', () => {
  assert.match(TEST, /判定覆盖所有 DSH 会话目录/);
  assert.match(TEST, /restart-dsh-when-idle\.mjs 的副本判定/);
});

// —— 行为判据：直接验证注入后的函数语义 ——
const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'busy-gate-fix-'));
const OLD = 1700000000000;
const HOME = OLD + 60000; // 家会话比 qq-bridge 会话新 60 秒
const mkSession = (name, ms) => {
  const file = path.join(fixture, name, 's1', 'session.v4.jsonl.zstd');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, 'fixture');
  fs.utimesSync(file, new Date(ms), new Date(ms));
};
mkSession('D-qq-bridge-old', OLD);
mkSession('C-Users-user-home', HOME);

check('⑧ 注入夹具后函数读到真实夹具时间（不是现场目录）', () => {
  assert.equal(newestSessionMtime(fixture), HOME);
});

check('⑨ 全量口径 >= 旧口径，且能看见家会话那条', () => {
  const all = newestSessionMtime(fixture);
  const bridgeOnly = (() => {
    let newest = 0;
    for (const d of fs.readdirSync(fixture, { withFileTypes: true }).filter((x) => x.isDirectory())) {
      if (!d.name.includes('qq-bridge')) continue;
      const dir = path.join(fixture, d.name);
      for (const s of fs.readdirSync(dir, { withFileTypes: true }).filter((x) => x.isDirectory())) {
        try {
          const m = fs.statSync(path.join(dir, s.name, 'session.v4.jsonl.zstd')).mtimeMs;
          if (m > newest) newest = m;
        } catch {}
      }
    }
    return newest;
  })();
  assert.equal(bridgeOnly, OLD);
  assert.ok(all >= bridgeOnly, `全量 ${all} < 旧口径 ${bridgeOnly}`);
  assert.ok(all > bridgeOnly, '夹具里家会话更新，全量必须能看到它');
});

check('⑩ 空目录 / 不存在的 root 返回 0（不抛错）', () => {
  const empty = path.join(fixture, 'empty-root');
  fs.mkdirSync(empty, { recursive: true });
  assert.equal(newestSessionMtime(empty), 0);
  assert.equal(newestSessionMtime(path.join(fixture, 'nope')), 0);
});

check('⑪ 同一夹具重复读 50 次结果一致（离线快照无竞态）', () => {
  const seen = new Set();
  for (let i = 0; i < 50; i += 1) seen.add(newestSessionMtime(fixture));
  assert.equal(seen.size, 1, '出现多个值 = 夹具被外部写入或读取不稳定');
});

fs.rmSync(fixture, { recursive: true, force: true });

console.log(`\n${pass} PASS / ${fail} FAIL`);
process.exit(fail ? 1 : 0);
