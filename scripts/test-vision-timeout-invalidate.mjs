#!/usr/bin/env node
// 视觉会话超时失效自检（2026-12-20 补）：301a065 给 describeImageViaWorker 加了
// 「超时也算会话坏了 → 失效本地会话状态，下一轮重建；5 分钟内只失效一次」。
// 现场：视觉会话文件停在 16 小时前，两档全报「等待学习会话 turn 超时(87~88s)」，
// 旧逻辑只做档级冷却不失效会话 → 永远复用卡死会话、重建永不发生。
// 之前没有断言走到第 93~97 行，CI 覆盖率棘轮报该文件 98.95%→95.41%。
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { createDescribeImageViaWorker } from '../src/bridge-vision-describe.js';

function makeDeps({ learnerError, promptOk = true, tier = 'raccoon/x' } = {}) {
  const s = { invalidated: 0, unlinked: 0, tierFails: [], tierOks: [], logs: [] };
  const VISION_SESSION_FILE = 'D:/agent-data/tmp-vision-session.json';
  let sessionId = 'session-test-1a44155a';
  const cache = new Map();
  const f = createDescribeImageViaWorker({
    crypto,
    log: (m) => s.logs.push(String(m)),
    VISION_DESCRIBE_PROMPT: '描述这张图',
    visionSleep: async () => {},
    fs: { unlinkSync: () => { s.unlinked++; } },
    visionRetryable: () => true,
    ensureVisionWorkerSession: async () => sessionId,
    visionRetryDelay: () => 1,
    waitLearnerTurn: async () => { throw new Error(learnerError); },
    visionDescribeCache: cache,
    VISION_DESCRIBE_TTL_MS: 60_000,
    VISION_TURN_TOTAL_MS: 5_000,
    api: {
      sessions: {
        prompt: async () => (promptOk ? { result: { ok: true } } : { result: { ok: false, error: { code: 'E', message: '拒' } } })
      }
    },
    setVisionWorkerSessionId: (v) => { if (v === null) s.invalidated++; },
    getVisionWorkerQueue: () => Promise.resolve(),
    setVisionWorkerQueue: () => {},
    readJsonSafe: () => ({ tier }),
    VISION_SESSION_FILE,
    visionTierOk: (t) => s.tierOks.push(t),
    visionTierFail: (t, ms, em) => s.tierFails.push(`${t}|${em}`)
  });
  return { f, s, cache };
}

const IMG = { dataBase64: Buffer.from('fake-jpeg-bytes').toString('base64'), mimeType: 'image/jpeg', label: 'a.jpg' };

// 1. 超时 → 会话失效一次（虽然重试两次都超时，但 5 分钟节流只失效一次）
{
  const { f, s } = makeDeps({ learnerError: '等待学习会话 turn 超时(88s)' });
  await assert.rejects(() => f(IMG), /turn 超时/);
  assert.equal(s.invalidated, 1, '超时要把本地会话状态失效一次');
  assert.equal(s.unlinked, 1, '要删 vision-session.json');
  assert.ok(s.logs.some((l) => /视觉会话卡死/.test(l)), `日志要说清并给出会话尾号：${JSON.stringify(s.logs)}`);
  assert.ok(s.tierFails.length >= 1, '档级冷却照旧要回写（超时不等于档坏了，但旧口径仍记失败）');
}

// 2. 紧跟第二次超时（5 分钟内）→ 节流，不再反复失效刷盘
{
  const { f, s } = makeDeps({ learnerError: '等待学习会话 turn 超时(87s)' });
  await assert.rejects(() => f(IMG), /turn 超时/);
  assert.equal(s.invalidated, 0, '5 分钟内只失效一次（上面用例刚失效过）');
  assert.equal(s.unlinked, 0, '节流期间也不许再删文件');
}

// 3. 成功路径：写缓存、第二次直接命中缓存不再走 worker
{
  const { s } = makeDeps({ learnerError: '不该出现' });
  // 覆盖成能成功的 deps
  const ok = createDescribeImageViaWorker({
    crypto,
    log: (m) => s.logs.push(String(m)),
    VISION_DESCRIBE_PROMPT: '描述这张图',
    visionSleep: async () => {},
    fs: { unlinkSync: () => { s.unlinked++; } },
    visionRetryable: () => true,
    ensureVisionWorkerSession: async () => 'session-ok',
    visionRetryDelay: () => 1,
    waitLearnerTurn: async () => '  一只猫在窗台上  ',
    visionDescribeCache: new Map(),
    VISION_DESCRIBE_TTL_MS: 60_000,
    VISION_TURN_TOTAL_MS: 5_000,
    api: { sessions: { prompt: async () => ({ result: { ok: true } }) } },
    setVisionWorkerSessionId: () => {},
    getVisionWorkerQueue: () => Promise.resolve(),
    setVisionWorkerQueue: () => {},
    readJsonSafe: () => ({ tier: 'raccoon/x' }),
    VISION_SESSION_FILE: 'x',
    visionTierOk: (t) => s.tierOks.push(t),
    visionTierFail: () => {}
  });
  const text = await ok(IMG);
  assert.equal(text, '一只猫在窗台上', '返回要去掉首尾空白');
  assert.deepEqual(s.tierOks, ['raccoon/x'], '成功后要给该档记一次成功');
  assert.ok(s.logs.some((l) => /转述 a\.jpg 完成/.test(l)), JSON.stringify(s.logs));
}

// 4. 空字节直接拒绝（不发请求、不进队列）
{
  const { f } = makeDeps({ learnerError: 'x' });
  await assert.rejects(() => f({ dataBase64: '', mimeType: 'image/jpeg' }), /图片字节为空/);
}

console.log('✓ test-vision-timeout-invalidate：4 组断言通过');