// gate API 边界可见性判据：只读检查 bridge.js 的 gate handler 是否暴露新开关与边界状态。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { listSourceFiles } from './lib/bridge-source.mjs';

// 2026-12-16：端点已拆到 src/console-routes-autonomous.js（大文件第 N 刀），
// 再按 bridge.js 原地切片会 indexOf=-1 → 空串 → interest/scheduler 断言全线假红。
// 改成按「真源文件」切：先找哪个 src 文件里有这个端点，再取其后 2200 字符。
const _SRC_DIR = path.join(process.cwd(), 'src');
const ENDPOINT = '/api/autonomous/gate';
const owner = listSourceFiles()
  .filter((p) => p.endsWith('.js'))
  .map((p) => ({ f: path.basename(p), text: fs.readFileSync(p, 'utf8') }))
  .find((x) => x.text.includes(ENDPOINT));
assert.ok(owner, `找不到 ${ENDPOINT} 的实现文件（端点被改名或删除？）`);
const src = owner.text;
// 窗口从 2200 放宽到「到下一个 /api 路由为止」：拆出来的文件里端点前面还有一段路由表。
const handler = (() => {
  const i = src.indexOf(ENDPOINT);
  const next = src.indexOf("'/api/", i + ENDPOINT.length);
  const end = next > i ? next : Math.min(src.length, i + 6000);
  return src.slice(i, end);
})();

test('G① gate handler 暴露 interest 状态', () => {
  assert.match(handler, /interest:\s*\{/, '必须含 interest 对象');
  assert.match(handler, /weightSource:/, '必须报权重源');
  assert.match(handler, /weightDriven:/, '必须报权重驱动开关');
});

test('G② gate handler 暴露 scheduler 状态', () => {
  assert.match(handler, /scheduler:\s*\{/, '必须含 scheduler 对象');
  assert.match(handler, /heartbeatMs:/, '必须报心跳周期');
});

test('G③ gate handler 暴露 boundary 边界状态', () => {
  assert.match(handler, /boundary:\s*\{/, '必须含 boundary 对象');
  assert.match(handler, /playground:/, '必须报写盘根');
  assert.match(handler, /whitelistRoots:/, '必须报白名单');
  assert.match(handler, /egress:/, '必须报 egress');
});

test('G④ gate 仍是只读（不写审计、不触发动作）', () => {
  assert.match(handler, /GET/);
  assert.doesNotMatch(handler, /appendAudit|runOnce|writeFileSync\(audit/);
});
