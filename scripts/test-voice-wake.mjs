// 语音消息要能自己触发唤醒（2026-10-31）
//
// 老毛病：群里发语音时她经常整条漏掉——语音自己不产生任何唤醒原因，只能等**别的文字消息**
// 顺带把她叫醒，才在快照里看到那条语音（老大原话：「语音不会主动触发唤醒」）。
//
// 修法：新增 triggers.voice（默认开）。判定只看 OneBot 的 `record` 段类型，**不看转写结果**
// ——「有人特地开口说了话」是事实，与 ASR 成功与否无关（线上出现过 ENOENT/4294966146，
// 转写一挂就又退回老毛病）。排在 probability 之前、受情绪闸门与批量窗口约束。

import assert from 'node:assert';
import { readAllSrc } from './_src-all.mjs';

let pass = 0;
let fail = 0;
function check(name, fn) {
  try {
    fn();
    pass++;
    console.log(`  ✓ ${name}`);
  } catch (e) {
    fail++;
    console.log(`  ✗ ${name}\n      ${e.message}`);
  }
}

// 2026-12-16：触发器白名单与默认唤醒配置已搬到 src/social-wake-*.js（recommendedVoice 在
// social-wake-config.js），只读 bridge.js 会红「voice 默认开」。结构断言扫全 src。
const src = readAllSrc();

function sliceFunction(source, signature) {
  const start = source.indexOf(signature);
  assert.ok(start > 0, `源码里找不到 ${signature}`);
  let depth = 0;
  let end = -1;
  for (let i = source.indexOf('{', start); i < source.length; i++) {
    if (source[i] === '{') depth++;
    else if (source[i] === '}') {
      depth--;
      if (depth === 0) { end = i + 1; break; }
    }
  }
  assert.ok(end > 0, `${signature} 大括号不配对`);
  return source.slice(start, end);
}

// evaluateWakeTriggerV2 的外部依赖全部注入假实现，跑的是真源码。
const deps = [
  sliceFunction(src, 'function hasVoiceSegment(event)'),
  // 2026-11-18 补 muteStatusText：evaluateWakeTriggerV2 里读禁言状态文案
  // （`const muteText = muteStatusText(mute);`），
  // 不切进来就是 'muteStatusText is not defined' → 整套唤醒断言假红。
  // 这个函数是纯展示（把 mute 对象拼成「你被禁言到几点」），自带完整实现、无外部依赖。
  sliceFunction(src, 'function muteStatusText(mute)'),
  sliceFunction(src, 'function evaluateWakeTriggerV2(key, st, event, kind, textContent, plainContent, quoteTargetIsSelf)')
].join('\n');
// 2026-11-18 补 refreshGroupMuteV2：evaluateWakeTriggerV2 现在会调它刷新群禁言状态
// （bridge.js 里 `refreshGroupMuteV2(key).catch(() => null)`），不注入就是
// 'refreshGroupMuteV2 is not defined' → 全部 11 条唤醒断言假红。
// 这里给一个空实现桩：它只影响「刷新禁言缓存」这一个副作用，与唤醒判定本身无关。
const REFRESH_GROUP_MUTE_STUB = 'const refreshGroupMuteV2 = () => Promise.resolve(null);';
const makeEval = new Function(
  'cfg', 'log', 'peopleEmotion', 'groupBudgetOf', 'wakeThrottle', 'isDirectedAtAi', 'selfNickname',
  `${REFRESH_GROUP_MUTE_STUB}\n${deps}\nreturn { evaluateWakeTriggerV2, hasVoiceSegment };`
);

const CFG = { socialV2: { wake: { recommendedKeywords: ['大肥鱼'] } } };
const noReluctance = { reluctance: () => ({ reluctant: false }) };
const evalOf = (opts = {}) => makeEval(
  CFG,
  () => {},
  opts.peopleEmotion ?? noReluctance,
  () => null,
  () => ({ anyMessageFactor: 1, probabilityFactor: 1 }),
  (t) => /[?？]/.test(String(t ?? '')),
  opts.selfNickname ?? '小吉'
);

const voiceEvent = (extra = []) => ({
  self_id: '12345',
  user_id: '67890',
  message: [{ type: 'record', data: { file: 'a.amr' } }, ...extra]
});
const textEvent = (text) => ({ self_id: '12345', user_id: '67890', message: [{ type: 'text', data: { text } }] });

// 只开 voice，其余触发全关，避免随机/概率干扰判定
const stOnlyVoice = (extra = {}) => ({
  wakeConfig: { triggers: { atMention: false, nameMention: false, keywords: [], question: false, anyMessage: false, probability: 0, ...extra } }
});

console.log('\n[1] 语音自己就能唤醒（不用等文字消息顺带）');
check('群语音（转写成功）→ reason = voice', () => {
  const r = evalOf().evaluateWakeTriggerV2('group:1', stOnlyVoice(), voiceEvent(), 'group', '（语音）「在吗」', '（语音）「在吗」', false);
  assert.strictEqual(r, 'voice');
});
check('群语音**转写失败**（文本只剩 [语音]）→ 照样唤醒', () => {
  // 关键：判定只看段类型。ASR 挂了不代表没人在说话。
  const r = evalOf().evaluateWakeTriggerV2('group:1', stOnlyVoice(), voiceEvent(), 'group', '[语音]', '[语音]', false);
  assert.strictEqual(r, 'voice');
});
check('triggers 里没配 voice（存量会话）→ 默认开', () => {
  const st = { wakeConfig: { triggers: { probability: 0 } } };
  assert.strictEqual(evalOf().evaluateWakeTriggerV2('group:1', st, voiceEvent(), 'group', '[语音]', '[语音]', false), 'voice');
});
check('triggers.voice = false → 不因语音唤醒', () => {
  const r = evalOf().evaluateWakeTriggerV2('group:1', stOnlyVoice({ voice: false }), voiceEvent(), 'group', '[语音]', '[语音]', false);
  assert.strictEqual(r, null);
});
check('普通文字（无其它触发）→ 不唤醒（对照组）', () => {
  const r = evalOf().evaluateWakeTriggerV2('group:1', stOnlyVoice(), textEvent('今天天气不错'), 'group', '今天天气不错', '今天天气不错', false);
  assert.strictEqual(r, null);
});

console.log('\n[2] 强指向优先于 voice（别把 @ 降级成「有人发语音」）');
check('语音里 @ 了她 → atMention', () => {
  const ev = voiceEvent([{ type: 'at', data: { qq: '12345' } }]);
  const st = stOnlyVoice({ atMention: true });
  assert.strictEqual(evalOf().evaluateWakeTriggerV2('group:1', st, ev, 'group', '[语音]', '[语音]', false), 'atMention');
});
check('引用她自己 + 语音 → atMention', () => {
  const st = stOnlyVoice({ atMention: true });
  assert.strictEqual(evalOf().evaluateWakeTriggerV2('group:1', st, voiceEvent(), 'group', '[语音]', '[语音]', true), 'atMention');
});
check('语音转写内容命中关键词 → keyword（比 voice 更明确）', () => {
  const st = stOnlyVoice({ keywords: ['大肥鱼'] });
  const txt = '（语音）「大肥鱼你在不在」';
  assert.strictEqual(evalOf().evaluateWakeTriggerV2('group:1', st, voiceEvent(), 'group', txt, txt, false), 'keyword:大肥鱼');
});
check('语音里是提问 → question', () => {
  const st = stOnlyVoice({ question: true });
  const txt = '（语音）「你在干嘛？」';
  assert.strictEqual(evalOf().evaluateWakeTriggerV2('group:1', st, voiceEvent(), 'group', txt, txt, false), 'question');
});

console.log('\n[3] 状态闸门与私聊');
check('困/烦到不想接话 → 语音也可以不接', () => {
  const tired = { reluctance: () => ({ reluctant: true, reason: '困' }) };
  const r = evalOf({ peopleEmotion: tired }).evaluateWakeTriggerV2('group:1', stOnlyVoice(), voiceEvent(), 'group', '[语音]', '[语音]', false);
  assert.strictEqual(r, null, '闸门关着时不该被语音拽起来');
});
check('@ 不受闸门约束（困了也得回）', () => {
  const tired = { reluctance: () => ({ reluctant: true, reason: '困' }) };
  const ev = voiceEvent([{ type: 'at', data: { qq: '12345' } }]);
  const st = stOnlyVoice({ atMention: true });
  assert.strictEqual(evalOf({ peopleEmotion: tired }).evaluateWakeTriggerV2('group:1', st, ev, 'group', '[语音]', '[语音]', false), 'atMention');
});
check('私聊语音 → private（私聊本来就每条都回）', () => {
  assert.strictEqual(evalOf().evaluateWakeTriggerV2('private:1', stOnlyVoice(), voiceEvent(), 'private', '[语音]', '[语音]', false), 'private');
});

console.log('\n[4] 段类型判定与接线');
check('hasVoiceSegment 只认 record 段', () => {
  const { hasVoiceSegment } = evalOf();
  assert.strictEqual(hasVoiceSegment({ message: [{ type: 'record' }] }), true);
  assert.strictEqual(hasVoiceSegment({ message: [{ type: 'text', data: { text: '[语音]' } }] }), false, '文字里写着「[语音]」不算');
  assert.strictEqual(hasVoiceSegment({}), false);
  assert.strictEqual(hasVoiceSegment({ message: [] }), false);
});
check('voice 进了触发器白名单（否则会被 pickWakeTriggersV2 丢掉）', () => {
  assert.ok(/WAKE_TRIGGER_KEYS[\s\S]{0,200}'voice'/.test(src), 'WAKE_TRIGGER_KEYS 应包含 voice');
});
check('默认唤醒配置里 voice 默认开', () => {
  assert.ok(/voice: w\.recommendedVoice !== false/.test(src), '默认应开（recommendedVoice !== false）');
});
check('唤醒优先级表里有 voice，且低于 keyword / 高于 anyMessage', () => {
  const m = src.match(/keyword: 60,[\s\S]{0,160}?voice: 55,/);
  assert.ok(m, 'voice 应排在 keyword 之后');
  assert.ok(/voice: 55,[\s\S]{0,80}?anyMessage: 50,/.test(src), 'voice 应高于 anyMessage');
});
check('唤醒提示里有 voice 的中文说明（别显示英文 reason）', () => {
  assert.ok(/if \(reason === 'voice'\)/.test(src), '缺少 voice 的唤醒文案分支');
  assert.ok(/发了?一条?语音|发的是语音|有人发了语音/.test(src), '文案应说清是语音');
});

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
