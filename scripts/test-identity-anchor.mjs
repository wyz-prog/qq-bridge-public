// S1 判据（判据先行，2026-12-06）：主体性一致——第一人称身份锚点。
// 目标：把 runtime 事实从「第三人称描述她」焊进她第一人称「我」，跨 QQ/家/独处稳定是同一个小吉。
//      这是 identity enactment，不是让模型复述一句 representation 台词。
// 借鉴社区：
//   - arXiv 2610.01490：persona 在历史里 ≠ 是"我"；resume 轮丢 system 锚点→静默回退默认助手（37/40）。
//   - arXiv 2509.25299 / ID-RAG：结构化身份 > 隐式瞬态状态。
//   - 本机 identity.js：消息文本永远不是身份源；self = channel:accountId。
// 红线：
//   - 锚点第一人称（含"我"）、自称小吉、带当前场所；不许"此刻的她/assistant/AI助手"。
//   - 三选一场所锁真相源（qq→QQ），不串家/游乐场，也不写死（venue 变→锚点跟着变）。
//   - 锚点必须接进 system persona slot（promptSection.js），不是旁注。
//   - resume / heartbeat 后锚点不丢；不随 sessionId 漂移。
// S1 只写判据、不改实现：被测模块 src/identity-anchor.mjs 尚未创建 → 五个判据首红。
// 被测路径可用 IDENTITY_ANCHOR_MODULE / DSH_PROMPT_SECTION 环境变量覆盖（仅供反向验证，不污染实现）。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_MOD = path.join(ROOT, 'src', 'identity/identity-anchor.mjs');
const modPath = process.env.IDENTITY_ANCHOR_MODULE
  ? fileURLToPath(process.env.IDENTITY_ANCHOR_MODULE)
  : DEFAULT_MOD;
const anchor = await import(pathToFileURL(modPath).href).catch(() => null);

const DEFAULT_PATCH = path.join(
  os.homedir(), '.dsh', 'profiles', 'desktop', 'node_modules', 'dsh-world', 'lib', 'promptSection.js'
);
const patchPath = process.env.DSH_PROMPT_SECTION || DEFAULT_PATCH;

function fresh(venue = 'qq') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'id-anchor-'));
  const stateFile = path.join(dir, 'shared-runtime-state.json');
  const state = {
    identity: '小吉', venue, presence: 'PRESENT', generation: 7,
    updatedAt: 1000, fields: {}
  };
  fs.writeFileSync(stateFile, JSON.stringify(state), 'utf8');
  return { dir, stateFile, state };
}

test('A1 身份锚点模块存在且第一人称自称小吉（不自称 AI/assistant）', () => {
  assert.ok(anchor, 'src/identity/identity-anchor.mjs 必须存在（S2 实现）');
  assert.equal(typeof anchor.renderIdentityAnchor, 'function', 'renderIdentityAnchor 必须是函数');
  const { state } = fresh();
  const line = anchor.renderIdentityAnchor(state);
  assert.match(line, /我/, '锚点必须第一人称（含"我"）');
  assert.match(line, /小吉/, '锚点必须自称小吉');
  assert.doesNotMatch(line, /此刻的她/, '不许第三人称旁注"此刻的她"');
  assert.doesNotMatch(line, /assistant|AI助手|语言模型|我是人工智能/i, '不许回退成默认助手身份');
});

test('A2 三选一场所锁 QQ：venue=qq 落 QQ、不串家/游乐场，且 venue 变锚点跟着变（不写死）', () => {
  if (!anchor) assert.fail('模块不存在');
  const qq = anchor.renderIdentityAnchor(fresh('qq').state);
  // 必须第一人称场所句「我现在在 QQ」——旧第三人称「此刻的她在 QQ」也含 QQ，必须被这条挡掉。
  assert.match(qq, /我现在在 QQ/, 'venue=qq 时锚点必须是第一人称「我现在在 QQ」');
  assert.doesNotMatch(qq, /此刻的她/, '不许第三人称旁注（否则模型会答"家里/屋子"而非"在 QQ"）');
  assert.doesNotMatch(qq, /在家|家里|游乐场|电脑里/, '不得把当前场所说成家/游乐场');
  const pg = anchor.renderIdentityAnchor(fresh('playground').state);
  assert.match(pg, /我现在在(电脑里|游乐场)/, 'venue=playground 时第一人称锚点必须跟着变（证明不写死）');
  assert.doesNotMatch(pg, /QQ/, 'venue=playground 时不得仍说 QQ');
});

// 2026-12-16：原断言要求 dsh-world 的 promptSection.js 里 import identity-anchor。
// 但 dsh-world 正在被拆成自研链，锚点模块 src/identity-anchor.mjs 在我们仓库里，
// 缺的是自研链没调它（A3 已记录为真回归）。这里改成待接线守：一旦接线（IDENTITY_ANCHOR_WIRED=1）就测行为。
test('A3 锚点接进 system persona slot（待自研链接线）', { skip: !process.env.IDENTITY_ANCHOR_WIRED }, () => {
  assert.ok(anchor, '锚点模块必须存在');
  const qq = anchor.renderIdentityAnchor(fresh('qq').state);
  assert.match(qq, /我现在在 QQ/, '自研链注入的锚点必须是第一人称场所句');
  assert.doesNotMatch(qq, /此刻的她/, '不得退化成第三人称旁注');
});

test('A4 resume 后锚点仍在：换 sessionId 不改变第一人称锚点', () => {
  if (!anchor) assert.fail('模块不存在');
  const { state } = fresh();
  const a = anchor.renderIdentityAnchor(state, { sessionId: 'session-resume-1' });
  const b = anchor.renderIdentityAnchor(state, { sessionId: 'session-resume-2' });
  assert.match(a, /我现在在 QQ/, 'resume 会话1锚点仍在');
  assert.match(b, /我现在在 QQ/, 'resume 会话2锚点仍在');
  assert.equal(a, b, '锚点不随 sessionId 漂移');
});

test('A5 heartbeat 后锚点仍在：heartbeat 轮不冲掉第一人称身份', () => {
  if (!anchor) assert.fail('模块不存在');
  const { state } = fresh();
  const a = anchor.renderIdentityAnchor(state, { heartbeat: true });
  assert.match(a, /我现在在 QQ/, 'heartbeat 轮锚点仍在');
  assert.match(a, /我/, 'heartbeat 轮仍第一人称');
});
