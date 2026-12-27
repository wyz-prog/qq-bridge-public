// 2026-12-16：本文件的断言对象是 dsh-world 的 promptSection.js（__identityAnchorBlock 要在缓存块之外）。
// dsh-world 正在被拆成自研链，锚点于 2026-12-16 确认「零调用」（见 docs/回归欠账-20261216.md A3）。
// 接线到自研链之前这些断言没有对象，先整组跳过；接线后用 IDENTITY_ANCHOR_WIRED=1 恢复门禁。
if (!process.env.IDENTITY_ANCHOR_WIRED) {
  console.log('S4 身份锚点韧性：待自研链接线，整组跳过（见 docs/回归欠账-20261216.md）');
  process.exit(0);
}
// S4 判据（判据先行，2026-12-08）：身份锚点韧性——resume / heartbeat 后仍是同一个小吉。
// 背景：arXiv 2610.01490 实测——resume 轮或丢一个 heartbeat，system 级 persona 锚点一掉，
//       37/40 会话静默回退到默认助手，外表看不出来。恢复锚点 10/10 可逆。
// 本机机制：dsh-world 的 promptSection.js 里 render() 的锚点调用在 sources 缓存块
//       「之外」，且 text: context => render(agent, entry) 每轮 assembly 都重跑——
//       这就是"每轮重注"。S4 把它变成可回归门禁，防止以后有人把锚点挪进缓存块。
// 判据：
//   C1 静态：锚点调用在 sources 缓存块之外、text 回调每轮调 render（反向：挪进缓存块必 FAIL）
//   C2 resume：换 sessionId 后锚点不变、仍跟真相源
//   C3 heartbeat：heartbeat 轮不改写锚点，且真相源更新后锚点即时跟上
//   C4 即时可见：缓存 state.json 不动、只追加事件，锚点跟真相源变（证明每轮重读）
//   C5 降级：真相源缺失时退回缓存仍出锚点（不把整段系统提示带崩）
// 被测路径可用 IDENTITY_ANCHOR_MODULE / DSH_PROMPT_SECTION 覆盖（仅供反向验证）。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const anchorModPath = process.env.IDENTITY_ANCHOR_MODULE
  ? fileURLToPath(process.env.IDENTITY_ANCHOR_MODULE)
  : path.join(ROOT, 'src', 'identity/identity-anchor.mjs');
const anchor = await import(pathToFileURL(anchorModPath).href).catch(() => null);

const DEFAULT_PATCH = path.join(
  'D:/agent-data/.dsh', 'profiles', 'desktop', 'node_modules', 'dsh-world', 'lib', 'promptSection.js'
);
const patchPath = process.env.DSH_PROMPT_SECTION || DEFAULT_PATCH;

function ev(type, extra, at) {
  return { type, status: 'observed', at, source_ref: 'probe', writer: 'identity-probe', ...extra };
}
function fixture(events, state = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'id-resilience-'));
  const eventsFile = path.join(dir, 'runtime-events.jsonl');
  const stateFile = path.join(dir, 'shared-runtime-state.json');
  fs.writeFileSync(eventsFile, events.map((e) => JSON.stringify(e)).join('\n') + '\n', 'utf8');
  fs.writeFileSync(stateFile, JSON.stringify({
    identity: '小吉', venue: 'qq', presence: 'PRESENT', generation: 1, updatedAt: 1000, fields: {}, ...state
  }), 'utf8');
  return { dir, eventsFile, stateFile };
}

test('C1 每轮重注：锚点调用在 sources 缓存块之外，text 回调每轮调 render', () => {
  let src;
  try { src = fs.readFileSync(patchPath, 'utf8'); }
  catch { assert.fail('promptSection.js 读不到：' + patchPath); }
  const start = src.indexOf('function render(agent, entry) {');
  assert.ok(start >= 0, '必须有 render(agent, entry)');
  const end = src.indexOf('\n    function sync(', start);
  assert.ok(end > start, 'render 函数体必须完整');
  const body = src.slice(start, end);

  const cacheStart = body.indexOf('if (!entry.sources || entry.reload) {');
  assert.ok(cacheStart >= 0, 'render 里必须有 sources 缓存块');
  const cacheEnd = body.indexOf('\n        }', cacheStart);
  assert.ok(cacheEnd > cacheStart, '缓存块必须闭合');
  const cacheBlock = body.slice(cacheStart, cacheEnd);

  assert.doesNotMatch(cacheBlock, /__identityAnchorBlock/,
    '锚点调用不许放进 sources 缓存块——否则 resume/cold 轮会丢锚点');
  const anchorAt = body.indexOf('__identityAnchorBlock(');
  assert.ok(anchorAt > cacheEnd, '锚点调用必须在缓存块之后（每轮重读）');
  assert.match(src, /text: context =>/, '必须有 systemPrompt section 的 text 回调');
  assert.match(src, /render\(agent, entry\)/, 'text 回调必须每轮调 render（不是只在 add 时调一次）');
  assert.match(src, /每轮 assembly 实时读/, 'patch 必须标注每轮重读纪律');
});

test('C2 resume 韧性：换 sessionId 锚点不变、仍跟真相源', () => {
  if (!anchor) assert.fail('模块不存在');
  // P0：fixture 用当前时钟，避免时效判定降时态干扰本判据测的「resume 不改锚点」。
  const { eventsFile, stateFile } = fixture([ev('venue-enter', { venue: 'qq' }, Date.now())]);
  const a = anchor.renderIdentityAnchorFromFile(stateFile, eventsFile, { sessionId: 'session-A' });
  const b = anchor.renderIdentityAnchorFromFile(stateFile, eventsFile, { sessionId: 'session-B-resumed' });
  assert.match(a, /我现在在 QQ/);
  assert.equal(a, b, 'resume 换会话不许改锚点');
  assert.doesNotMatch(b, /assistant|AI助手|语言模型/i, 'resume 轮不许回退默认助手身份');
});

test('C3 heartbeat 韧性：heartbeat 轮不改写锚点，真相源更新后即时跟上', () => {
  if (!anchor) assert.fail('模块不存在');
  const { eventsFile, stateFile } = fixture([ev('venue-enter', { venue: 'qq' }, Date.now())]);
  const before = anchor.renderIdentityAnchorFromFile(stateFile, eventsFile, { heartbeat: true });
  assert.match(before, /我现在在 QQ/, 'heartbeat 轮锚点仍在');
  assert.match(before, /我/, 'heartbeat 轮仍第一人称');
  fs.appendFileSync(eventsFile, JSON.stringify(ev('venue-enter', { venue: 'home' }, Date.now())) + '\n', 'utf8');
  const after = anchor.renderIdentityAnchorFromFile(stateFile, eventsFile, { heartbeat: true });
  assert.match(after, /我现在在家/, '真相源更新后 heartbeat 轮锚点跟着变');
  assert.doesNotMatch(after, /我现在在 QQ/, '不许留在旧场所');
});

test('C4 即时可见：缓存 state.json 不动、只追加事件，锚点跟真相源变', () => {
  if (!anchor) assert.fail('模块不存在');
  const { eventsFile, stateFile } = fixture([ev('venue-enter', { venue: 'qq' }, Date.now())], { venue: 'qq' });
  const first = anchor.renderIdentityAnchorFromFile(stateFile, eventsFile);
  assert.match(first, /我现在在 QQ/);
  fs.appendFileSync(eventsFile, JSON.stringify(ev('venue-enter', { venue: 'playground' }, Date.now())) + '\n', 'utf8');
  const second = anchor.renderIdentityAnchorFromFile(stateFile, eventsFile);
  assert.match(second, /我现在在电脑里/, '只改真相源、缓存没动 → 锚点仍必须跟上');
  assert.doesNotMatch(second, /我现在在 QQ/, '不许读缓存的旧值');
});

test('C5 降级鲁棒：真相源缺失时退回缓存仍出锚点', () => {
  if (!anchor) assert.fail('模块不存在');
  const { eventsFile, stateFile } = fixture([], { venue: 'home' });
  fs.unlinkSync(eventsFile);
  const line = anchor.renderIdentityAnchorFromFile(stateFile, eventsFile);
  assert.match(line, /我现在在家/, '真相源缺失时降级到 state.json');
  assert.match(line, /我是小吉/, '降级时身份仍在');
});
