// 唤醒提示词三族模块的直测（2026-12-18 拆分后补）
// 为什么要有：wake-prompt-self / wake-memory / wake-learning 是从 bridge-wake-prompt.js
// 整族搬出来的，搬的时候靠逐行对拍证明了「一个字没改」，但搬完之后它们自己没有任何断言，
// 以后再动就只有「跑一遍不报错」这一层保护。这里只测行为边界，不测文案。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createWakeMemoryLines } from '../src/wake/wake-memory.js';
import { createWakeLearningLines } from '../src/wake/wake-learning.js';
import { createWakeSelfLines } from '../src/wake/wake-prompt-self.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'wake-sec-'));

function makeDeps(dir, over = {}) {
  const base = {
    STATE_DIR: dir,
    EPISODE_DIR: '',
    path,
    fs,
    cfg: {},
    // 遗忘：默认关，要测就显式打开
    resolveForgetConfig: () => ({ enabled: false }),
    decayTopics: () => false,
    decayImpressions: () => false,
    reinforceMemory: () => false,
    topImpressions: () => [],
    isImpressionDueForReinforcement: () => false,
    MEMORY_TOPIC_FRESH_MS: 6 * 3600 * 1000,
    saveSocialV2State: () => {},
    formatMemoryV2: () => '',
    emotionStore: { get: () => null },
    emotionKeyOf: (k) => k,
    resolveEmotionConfig: () => ({}),
    readViewed: () => [],
    relativeAgeText: (ts, now) => {
      const ms = now - Number(ts);
      if (!Number.isFinite(ms) || ms < 0) return '刚';
      const h = Math.floor(ms / 3600000);
      return h >= 24 ? `${Math.floor(h / 24)} 天前` : `${h} 小时前`;
    },
    // 学习
    resolveExperienceConfig: () => ({}),
    learnNudgeAt: new Map(),
    effectiveMaxItems: () => 0,
    loadExperiences: () => ({ items: [] }),
    createExperienceInject: () => async () => '',
    resolveLearningConfig: () => ({}),
    recallLearning: () => [],
    buildLearningBlock: () => '',
    // 自我
    resolveSelfConfig: () => ({ enabled: true }),
    renderSelfBlock: () => '',
    promoteHabits: () => {},
    checkDrift: () => {},
    readUsage: () => ({}),
    getLastSelfSweepAt: () => Date.now(),
    setLastSelfSweepAt: () => {},
    noteMoodSample: () => {},
    moodBaseline: () => ({ clause: '' }),
    buildSelfSaidNudge: () => null,
  };
  const merged = { ...base, ...over };
  return new Proxy(merged, {
    get(t, k) {
      if (k in t) return t[k];
      if (typeof k === 'symbol') return undefined;
      const v = () => '';
      t[k] = v;
      return v;
    },
  });
}

// ── 记忆族 ────────────────────────────────────────────────────────────────
test('沉淀记忆：有数据就注入，并标出「多久以前」', () => {
  const dir = tmp();
  fs.mkdirSync(path.join(dir, 'memory-library'), { recursive: true });
  const now = Date.now();
  fs.writeFileSync(path.join(dir, 'memory-library', 'by-key.json'), JSON.stringify({
    'private:1': [{ essence: '那天聊了搬家的事', title: '搬家', createdAt: now - 3 * 3600 * 1000 }],
  }), 'utf8');
  const build = createWakeMemoryLines(makeDeps(dir));
  const out = build({ key: 'private:1', st: {} });
  assert.match(out.recallLine, /【长期记忆库·历史背景】/);
  assert.match(out.recallLine, /聊了搬家的事/);
  assert.match(out.recallLine, /3 小时前/, '每条都要标相对时间，否则模型会把旧事当刚说的');
  assert.equal(out.imageRecallLine, '', '没有看图记录就整段为空');
});

test('空壳摘要与噪声摘要一律不进提示词', () => {
  const dir = tmp();
  fs.mkdirSync(path.join(dir, 'memory-library'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'memory-library', 'by-key.json'), JSON.stringify({
    'private:1': [
      { essence: '（无可见正文，多为系统/空会话）', title: 'x' },
      { essence: '   ', title: 'y' },
    ],
  }), 'utf8');
  const build = createWakeMemoryLines(makeDeps(dir));
  assert.equal(build({ key: 'private:1', st: {} }).recallLine, '', '全被过滤掉就该是空串，不能留个空壳标题');
});

test('别人的 key 不会串台', () => {
  const dir = tmp();
  fs.mkdirSync(path.join(dir, 'memory-library'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'memory-library', 'by-key.json'), JSON.stringify({
    'private:1': [{ essence: '一号的私事', createdAt: Date.now() }],
  }), 'utf8');
  const build = createWakeMemoryLines(makeDeps(dir));
  assert.equal(build({ key: 'private:2', st: {} }).recallLine, '');
});

test('遗忘开启且有改动才落盘（saveSocialV2State 不是每轮都调）', () => {
  const dir = tmp();
  let saved = 0;
  const st = { activeTopics: [], memberImpressions: {} };
  const deps = makeDeps(dir, {
    resolveForgetConfig: () => ({ enabled: true, topicHalfLifeMs: 1, impressionHalfLifeMs: 1, reinforceOnWake: 0.25 }),
    decayTopics: () => false,
    decayImpressions: () => false,
    saveSocialV2State: () => { saved += 1; },
  });
  createWakeMemoryLines(deps)({ key: 'private:1', st });
  assert.equal(saved, 0, '没有任何衰减就不该写盘');

  const deps2 = makeDeps(dir, {
    resolveForgetConfig: () => ({ enabled: true, topicHalfLifeMs: 1, impressionHalfLifeMs: 1, reinforceOnWake: 0.25 }),
    decayTopics: () => true,
    saveSocialV2State: () => { saved += 1; },
  });
  createWakeMemoryLines(deps2)({ key: 'private:1', st });
  assert.equal(saved, 1, '有衰减就必须落盘，否则遗忘永远不生效');
});

test('看图记忆：开关关掉时一个字都不进', () => {
  const dir = tmp();
  const deps = makeDeps(dir, {
    cfg: { socialV2: { media: { rememberViewedImages: false } } },
    readViewed: () => [{ ts: Date.now(), describe: '一只橘猫趴在键盘上' }],
  });
  assert.equal(createWakeMemoryLines(deps)({ key: 'private:1', st: {} }).imageRecallLine, '');
});

test('看图记忆：开着的时只取最近 2 条、窗口外的丢掉', () => {
  const dir = tmp();
  const now = Date.now();
  const deps = makeDeps(dir, {
    cfg: { socialV2: { media: { rememberViewedImages: true } } },
    readViewed: () => [
      { ts: now - 5 * 3600 * 1000, describe: '五小时前的旧图' },
      { ts: now - 3 * 60 * 1000, describe: '三分钟前' },
      { ts: now - 2 * 60 * 1000, describe: '两分钟前' },
      { ts: now - 60 * 1000, describe: '一分钟前' },
    ],
  });
  const out = createWakeMemoryLines(deps)({ key: 'private:1', st: {} }).imageRecallLine;
  assert.match(out, /【你刚看过的图】/);
  assert.doesNotMatch(out, /五小时前的旧图/, '2 小时窗口外的不算「刚看过」');
  assert.doesNotMatch(out, /三分钟前/, '最多 2 条，更早的让位');
  assert.match(out, /一分钟前/);
});

// ── 学习族 ────────────────────────────────────────────────────────────────
test('自省提示：概率 0 就永不出现', async () => {
  const dir = tmp();
  const deps = makeDeps(dir, { resolveExperienceConfig: () => ({ enabled: true, selfReflectProbability: 0 }) });
  const out = await createWakeLearningLines(deps).buildLearnAndExperience({
    key: 'private:1', st: {}, reason: 'message', memoryLine: '', personaLine: '', selfLine: '',
  });
  assert.equal(out.learnNudgeLine, '');
});

test('自省提示：概率 1 第一次出现，冷却期内不重复', async () => {
  const dir = tmp();
  const deps = makeDeps(dir, {
    resolveExperienceConfig: () => ({ enabled: true, selfReflectProbability: 1, selfReflectMinGapMs: 60000 }),
  });
  const build = createWakeLearningLines(deps);
  const args = { key: 'private:9', st: {}, reason: 'message', memoryLine: '', personaLine: '', selfLine: '' };
  const first = await build.buildLearnAndExperience(args);
  assert.match(first.learnNudgeLine, /qq_learn/, '第一次该提一句');
  const second = await build.buildLearnAndExperience(args);
  assert.equal(second.learnNudgeLine, '', '冷却期内不许连着提');
});

test('自省提示：bootstrap 轮不出现（新本子别打扰）', async () => {
  const dir = tmp();
  const deps = makeDeps(dir, { resolveExperienceConfig: () => ({ enabled: true, selfReflectProbability: 1 }) });
  const out = await createWakeLearningLines(deps).buildLearnAndExperience({
    key: 'private:1', st: {}, reason: 'bootstrap', memoryLine: '', personaLine: '', selfLine: '',
  });
  assert.equal(out.learnNudgeLine, '');
});

test('学到的本事：没召回就整段为空', () => {
  const dir = tmp();
  const build = createWakeLearningLines(makeDeps(dir));
  assert.equal(build.buildLearningLine({ personaLine: '我是小鲸鱼', emotionLine: '' }), '');
});

test('学到的本事：关掉后即使有命中也不注入', () => {
  const dir = tmp();
  const build = createWakeLearningLines(makeDeps(dir, {
    resolveLearningConfig: () => ({ enabled: false }),
    recallLearning: () => [{ title: '不该出现' }],
    buildLearningBlock: () => '【学到的】不该出现',
  }));
  assert.equal(build.buildLearningLine({ personaLine: 'p', emotionLine: '' }), '');
});

// ── 自我族 ────────────────────────────────────────────────────────────────
test('她自己写的那份：开关关掉就为空', () => {
  const dir = tmp();
  const build = createWakeSelfLines(makeDeps(dir, {
    resolveSelfConfig: () => ({ enabled: false }),
    renderSelfBlock: () => '【最近的我】不该出现',
  }));
  assert.equal(build.buildSelfLine({}), '');
});

test('她自己写的那份：开着就原样带出', () => {
  const dir = tmp();
  const build = createWakeSelfLines(makeDeps(dir, { renderSelfBlock: () => '【最近的我】今天在修桥。' }));
  assert.match(build.buildSelfLine({}), /今天在修桥/);
});

test('心情基调：没有记录就为空，有就带一句', () => {
  const dir = tmp();
  const off = createWakeSelfLines(makeDeps(dir));
  assert.equal(off.buildSelfMoodLine('private:1'), '', 'emotionStore 没记录时不许硬造');

  const on = createWakeSelfLines(makeDeps(dir, {
    emotionStore: { get: () => ({ emotions: { joy: 0.8 } }) },
    moodBaseline: () => ({ clause: '这几天心情偏亮' }),
  }));
  assert.match(on.buildSelfMoodLine('private:1'), /这几天心情偏亮/);
});

test('本轮已说过的原话：不足 2 条就为空（零成本）', () => {
  const dir = tmp();
  const build = createWakeSelfLines(makeDeps(dir));
  assert.equal(build.buildSelfSaidLine({ recentSelfSent: [] }), '');
  assert.equal(build.buildSelfSaidLine({ recentSelfSent: ['就一句'] }), '');
});

test('本轮已说过的原话：够了就出提示，且带换行断开', () => {
  const dir = tmp();
  const now = Date.now();
  const build = createWakeSelfLines(makeDeps(dir, {
    buildSelfSaidNudge: () => ({ text: '【换个说法】刚才那句已经用过了' }),
  }));
  const out = build.buildSelfSaidLine({
    recentSelfSent: [
      { text: '你来不来', ts: now - 30000 },
      { text: '我等好久', ts: now - 60000 },
    ],
    recentMessages: [{ text: '真过来挺好的', isSelf: false }],
  });
  assert.match(out, /换个说法/);
  assert.ok(out.endsWith('\n\n'), '提示行后面要留空行，否则会和下一段黏在一起');
});