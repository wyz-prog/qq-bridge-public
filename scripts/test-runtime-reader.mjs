// 阶段 2 判据：补读者——四个场所都读同一份「此刻」（2026-12-06）。
//
// 背景：阶段 1 补齐了写者（runtime-event-bridge），但只有 QQ 一侧把「此刻的她」
// 拼进了提示词。阶段 2 要让家会话（DSH 侧 dsh-world）、微信（共用 DSH world
// prompt 层）、QQ（bridge.js）、独处（view 投影）四处读到同一份 state.json，
// 且文案由同一纯函数决定、venue 一致、坏文件降级不崩。
//
// 纪律：TDD 先红 → 实现 → 反向验证（拆接线判据必须红）→ 全套回归。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  makeInitialState, saveState, loadState, applyEvent, renderRuntimeLine, VENUES
} from '../src/shared-runtime-state-lib.js';
import { DEAD_WINDOW_JOBS } from './dsh-restart-scripts.mjs';
import { buildRuntimeStateBlock } from '../src/dsh/dsh-our-memory.js';
import { buildView } from '../src/autonomous/autonomous-view-lib.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let pass = 0, fail = 0;
function test(name, fn) {
  try { fn(); console.log('ok   ' + name); pass += 1; }
  catch (e) { console.error('not ok   ' + name + '\n     ' + (e && e.message)); fail += 1; }
}
function tmpState() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-reader-'));
  return path.join(dir, 'runtime.json');
}

// ── R1-R4 通用注入块：四处共用同一纯函数，venue 一致 ──────────────────
test('R1 通用注入块四个 venue 文案一致且都带「此刻的她」', () => {
  const f = tmpState();
  for (const v of VENUES) {
    let s = makeInitialState();
    s = applyEvent(s, { type: 'venue-enter', venue: v, at: s.updatedAt + 1 });
    saveState(f, s);
    const block = buildRuntimeStateBlock(f);
    assert.ok(block.includes('【此刻的她】'), `${v} 必须有块头：${block}`);
    assert.ok(block.includes(renderRuntimeLine(s)), `${v} 文案必须由单一纯函数渲染`);
    assert.ok(block.includes('这是「现在」，不是记忆里的旧事'), `${v} 必须标明是「现在」`);
  }
});

test('R2 注入块读真是同一份 state：改 state 文案立刻跟着变（无缓存）', () => {
  const f = tmpState();
  let s = makeInitialState();
  saveState(f, s);
  const b1 = buildRuntimeStateBlock(f);
  s = applyEvent(s, { type: 'venue-enter', venue: 'playground', at: s.updatedAt + 1 });
  saveState(f, s);
  const b2 = buildRuntimeStateBlock(f);
  assert.notEqual(b1, b2, '场所切换后注入文案必须变化');
  assert.ok(b2.includes('在电脑里'), 'playground 渲染成「在电脑里」（验收词）');
  assert.ok(!b2.includes('在家'));
});

test('R3 注入失败降级：坏文件/缺文件都不崩（缺文件返回空串，坏文件渲染初始态）', () => {
  const f = tmpState();
  assert.doesNotThrow(() => buildRuntimeStateBlock(f), '缺文件不抛');
  assert.equal(buildRuntimeStateBlock(f), '', '缺文件返回空串（与接线前行为一致，不注入旧态）');
  fs.writeFileSync(f, '{bad json');
  assert.doesNotThrow(() => buildRuntimeStateBlock(f), '坏文件不抛');
  assert.ok(buildRuntimeStateBlock(f).includes('此刻的她'), '坏文件降级渲染初始态');
});

test('R4 单一源纪律：注入块只依赖纯函数模块，不带 60s 缓存', () => {
  const src = fs.readFileSync(path.join(ROOT, 'src', 'dsh/dsh-our-memory.js'), 'utf8');
  const sig = src.slice(src.indexOf('export function buildRuntimeStateBlock'), src.indexOf('export function ourMemoryPath'));
  assert.ok(/loadRuntimeState|renderRuntimeLine/.test(sig), '注入块必须走单一源纯函数');
  assert.ok(!/cache|TTL|setTimeout/.test(sig), '注入块不得进缓存（实时性）');
});

// ── R5-R8 家会话 patch：幂等 + 锚点 + 注入单一源 ──────────────────────
const PATCH = path.join(ROOT, 'scripts', 'patch-dsh-world-runtime.mjs');
const WORLD_PS = path.join(
  process.env.USERPROFILE || '/home/user', '.dsh', 'profiles', 'desktop',
  'node_modules', 'dsh-world', 'lib', 'promptSection.js'
);

test('R5 家会话 patch 脚本存在且幂等（重复跑状态 already）', () => {
  assert.ok(fs.existsSync(PATCH), '必须存在 patch-dsh-world-runtime.mjs');
  const src = fs.readFileSync(PATCH, 'utf8');
  // S2（2026-12-06）：幂等标记从第三人称 [runtime-now-patch] 升到第一人称 [identity-anchor-patch]。
  assert.ok(/\[identity-anchor-patch\]/.test(src), 'patch 必须有第一人称幂等标记');
  assert.ok(/includes\(MARK\)/.test(src), 'patch 必须先查标记再写');
});

test('R6 家会话 patch dry-run 能在真实 promptSection.js 找到锚点', () => {
  assert.ok(fs.existsSync(WORLD_PS), `DSH world promptSection.js 不存在：${WORLD_PS}`);
  const src = fs.readFileSync(WORLD_PS, 'utf8');
  assert.ok(src.includes('function render(agent, entry)'), 'render 锚点必须存在');
  assert.ok(src.includes('const body = renderWorldPrompt'), 'body 锚点必须存在');
});

test('R7 patch 注入走单一源：import 第一人称锚点模块，不复制文案', () => {
  const src = fs.readFileSync(PATCH, 'utf8');
  // S2（2026-12-06）：单一源从 shared-runtime-state-lib.js 的第三人称渲染，
  // 升到 identity-anchor.mjs 的第一人称渲染（representation → enactment）。
  assert.ok(/identity-anchor\.mjs/.test(src), 'patch 必须 import 第一人称锚点单一源模块');
  assert.ok(/renderIdentityAnchorFromFile/.test(src), 'patch 必须用现成第一人称渲染函数，不重写文案');
  // 锁死真实调用：注入块必须用 __idAnchorFromFile(file) 逐字渲染，不许硬编码 venue 文案。
  // 反向验证拆掉这行改硬编码时，此条必须红。
  assert.ok(/__idAnchorFromFile\(file\)/.test(src), '注入块必须调 __idAnchorFromFile(file)，不许写死文案');
  // 旧第三人称渲染不得残留（否则同一 patch 里两套口径并存）。
  assert.ok(!/__rtLine\(__rtLoad\(file\)\)/.test(src), '不得残留旧第三人称渲染调用');
});

test('R8 源码级接线：patch 挂在 restart 链的清理清单里（升级覆盖后自动重打）', () => {
  // 2026-12-28 修：原判据是「在 restart-dsh-when-idle.mjs 里 grep 到 patch 文件名」，
  // 但重启链后来重构成清单驱动（scripts/dsh-restart-scripts.mjs 的 DEAD_WINDOW_JOBS），
  // 文件名搬进了清单，restart 脚本只剩 runDeadWindowJobs(...) —— 判据没跟着搬，于是长期假红。
  // 现在直接 import 清单常量断言数据，不再抓源码文本；只剩「清单真被调用」这条必须读源码。
  const job = DEAD_WINDOW_JOBS.find((j) => j.node === 'patch-dsh-world-runtime.mjs');
  assert.ok(job, 'restart 清单里必须有指向 patch-dsh-world-runtime.mjs 的项');
  assert.equal(job.group, 'pre', '必须是 pre 组：重启后、DSH 起来之前重打（post 组已经在跑了，补丁来不及）');
  const runner = fs.readFileSync(path.join(ROOT, 'scripts', 'restart-dsh-when-idle.mjs'), 'utf8');
  assert.ok(/runDeadWindowJobs/.test(runner), 'restart 脚本必须调用 runDeadWindowJobs，否则清单存在也没人跑');
});

// ── R9-R10 独处 view 投影：读同一份 state ─────────────────────────────
test('R9 独处 view 带「此刻的她」，且由单一源渲染', () => {
  const src = fs.readFileSync(path.join(ROOT, 'src', 'autonomous', 'autonomous-view-lib.js'), 'utf8');
  assert.ok(/import \{ buildRuntimeStateBlock \}/.test(src), 'view 必须 import 注入块');
  // 锁死真实接线表达式：buildView 返回值里必须真的调 buildRuntimeStateBlock(stateDir/...)，
  // 不能只写个 runtimeNow 字样（反向验证靠这条）。
  assert.ok(/runtimeNow:\s*buildRuntimeStateBlock\(/.test(src), 'runtimeNow 必须由 buildRuntimeStateBlock 产出，不许赋空/写死');
});

test('R10 buildView 真跑：runtimeNow 文案与 state 一致', () => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-view-'));
  // 往这个 stateDir 写一份真实 state：home → qq 切换，验证 buildView 读同一份文件
  let s = makeInitialState();
  s = applyEvent(s, { type: 'venue-enter', venue: 'qq', at: s.updatedAt + 1 });
  saveState(path.join(stateDir, 'shared-runtime-state.json'), s);
  const expect = buildRuntimeStateBlock(path.join(stateDir, 'shared-runtime-state.json'));
  assert.ok(expect.includes('【此刻的她】') && expect.includes('在 QQ'));
  let view;
  assert.doesNotThrow(() => { view = buildView(stateDir); }, 'buildView 不得崩');
  assert.equal(view.runtimeNow, expect, 'view.runtimeNow 必须与单一源渲染逐字一致');
  // 坏文件降级：不崩、绝不抛
  fs.writeFileSync(path.join(stateDir, 'shared-runtime-state.json'), '{bad');
  assert.doesNotThrow(() => buildView(stateDir), '坏 state 时 buildView 不得崩');
});

// ── R11 微信共用 DSH world 层：同一 patch 覆盖（源码级说明） ──────────
test('R11 微信注入点与家会话共用 DSH world prompt 层', () => {
  // 微信不是 bridge.js 的独立入口（sessions.json 只有 private:/group:），
  // 它和家会话一样是 DSH world session —— 同一 patch 覆盖，不另造第二套。
  const sessions = JSON.parse(fs.readFileSync(path.join(ROOT, 'state', 'sessions.json'), 'utf8'));
  const keys = Object.keys(sessions.sessions || {});
  assert.ok(keys.every((k) => /^(private|group):/.test(k)), '当前会话都是 QQ key，无独立 wechat: 通道');
  const patch = fs.readFileSync(PATCH, 'utf8');
  assert.ok(/家会话|world session|微信/.test(patch), 'patch 注释须说明微信与家共用 world 层');
});

console.log(`\n# tests ${pass + fail}\n# pass ${pass}\n# fail ${fail}`);
process.exitCode = fail ? 1 : 0;
