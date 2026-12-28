/**
 * 定向探针（2026-12-03）：验证「唤醒自己去学 + 分享」三处改动。
 * 用真实 mind-lib 源码 + 临时目录隔离，不碰线上 state。
 * 跑法：node scripts/test-selfstudy-probe.mjs
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createMindStore, resolveMindConfig } from '../src/mind/mind-lib.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'selfstudy-'));
const file = path.join(tmp, 'mind.json');
const store = createMindStore(file, { log: () => {} });
const cfg = { socialV2: { mind: { enabled: true, includeInPrompt: true, webSearch: { enabled: true, threshold: 50 } } } };
const mcfg = resolveMindConfig(cfg);
const KEY = 'private:test';
let pass = 0, fail = 0;
function t(name, fn) {
  try { fn(); pass++; console.log(`[PASS] ${name}`); }
  catch (e) { fail++; console.log(`[FAIL] ${name}: ${e.message}`); }
}

// 1. 自生题目：能种、去重、隐私词拒绝
t('seedStudyQuestion 能种一道新题', () => {
  const s = store.seedStudyQuestion(KEY, '量子计算', mcfg);
  assert.equal(s, '量子计算');
});
t('seedStudyQuestion 同词去重', () => {
  const s = store.seedStudyQuestion(KEY, '量子计算', mcfg);
  assert.equal(s, null);
});
t('seedStudyQuestion 拒绝纯数字（隐私词过滤在 pickStudySeed 层）', () => {
  const s = store.seedStudyQuestion(KEY, '123456', mcfg);
  assert.equal(s, null);
});
t('seedStudyQuestion 拒绝过短词', () => {
  assert.equal(store.seedStudyQuestion(KEY, 'a', mcfg), null);
});

// 2. 查到的答案能被注入并标记（分享回路）
t('buildLine 注入 webAnswer 且标记 recalledAt', () => {
  // 手动造一条已查到、未提起的题
  store.recordWebAnswer; // 确保接口存在
  const raw = store.raw();
  raw.conversations[KEY].questions.push({
    id: 'qtest1', subject: '傅里叶变换', createdAt: Date.now() - 3600_000,
    tries: 0, lastAskAt: 0, answer: '', learnedAt: 0, recalledAt: 0,
    webTries: 1, webLastAt: Date.now() - 3600_000,
    webAnswer: '把信号分解成频率成分的方法', webLearnedAt: Date.now() - 1800_000,
    webSource: 'baike', webConfidence: 'multi', selfSeeded: true
  });
  store.flush();
  const line = store.buildLine(KEY, { mcfg, full: false });
  assert.ok(line.includes('自己查到的'), `line 未含注入段：${line}`);
  assert.ok(line.includes('傅里叶变换'), 'line 未含题目');
});
t('注入后 recalledAt 被标记，不再重复注入', () => {
  const raw = store.raw();
  const q = raw.conversations[KEY].questions.find((x) => x.id === 'qtest1');
  assert.ok(q.recalledAt > 0, 'recalledAt 未标记');
  const line2 = store.buildLine(KEY, { mcfg, full: false });
  assert.ok(!line2.includes('傅里叶变换'), 'recalled 后仍然重复注入');
});

// 3. pendingWebSearch 能取到自生的题
t('pendingWebSearch 能取到自生的新题', () => {
  // 清掉旧题的 webAnswer，只留自生未查的
  const raw = store.raw();
  const rec = raw.conversations[KEY];
  rec.curiosity.v = 80;
  rec.curiosity.webToday = 0;
  store.seedStudyQuestion(KEY, '黑洞', mcfg);
  store.flush();
  const subj = store.pendingWebSearch(KEY, mcfg);
  assert.ok(subj, 'pendingWebSearch 返回空');
});

console.log(`\n结论：${pass} PASS / ${fail} FAIL`);
fs.rmSync(tmp, { recursive: true, force: true });
process.exit(fail ? 1 : 0);
