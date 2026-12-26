// 第十五刀：POST /api/socialV2/config（212 行，控制台「保存二代仿真配置」）整段搬出的行为证明。
//
// 这个端点的风险不在算数，在「落盘时把没提交的字段写歪」：
// 历史事故是 config.json 里没有 socialV2 段 → current={} → 一次保存就把默认关闭的
// setStickerRemark / sendVoice 静默打开。断言全部围着「兜底值从哪来」写。
import assert from 'node:assert/strict';
import pathMod from 'node:path';
import { createSocialConfigRoute, normalizeWake, normalizeProactive, normalizeSticker, normalizeEmotion, normalizeSend, normalizeFeedback } from '../src/console-routes/console-routes-social-config.js';

let pass = 0;
let fail = 0;
async function ta(name, fn) {
  try { await fn(); pass++; console.log('  ✓ ' + name); }
  catch (e) { fail++; console.log('  ✗ ' + name + '\n      ' + (e && e.message)); }
}

function harness(opts = {}) {
  const sent = [];
  const writes = [];
  const logs = [];
  const refreshes = [];
  const deps = {
    readBody: async () => (opts.body || {}),
    path: pathMod,
    ROOT: 'D:/qq-bridge',
    readConfigObject: () => (opts.file || {}),
    cfg: opts.cfg || {},
    atomicWriteJson: (f, data) => writes.push({ f, data: JSON.parse(JSON.stringify(data)) }),
    refreshAllDefaultWakeConfigsV2: () => refreshes.push(Date.now()),
    log: (...a) => logs.push(a.join(' ')),
    sendJson: (b, s) => sent.push({ body: b, status: s || 200 }),
  };
  const route = createSocialConfigRoute(deps);
  const run = (req = { method: 'POST', headers: {}, url: '/api/socialV2/config' }, url = { pathname: '/api/socialV2/config', searchParams: new URLSearchParams() }) => route(req, url);
  return { run, sent, writes, logs, refreshes };
}

console.log('【路由守卫】');
await ta('GET 同路径不处理 → false', async () => {
  const h = harness();
  assert.equal(await h.run({ method: 'GET', headers: {}, url: '/api/socialV2/config' }), false);
  assert.equal(h.writes.length, 0);
});
await ta('POST 别的路径不处理 → false', async () => {
  const h = harness();
  assert.equal(await h.run({ method: 'POST', headers: {}, url: '/api/socialV2/x' }, { pathname: '/api/socialV2/x', searchParams: new URLSearchParams() }), false);
  assert.equal(h.writes.length, 0);
});

console.log('【核心坑：兜底值不能把默认关闭的工具打开】');
await ta('文件里没有 socialV2 段：用 cfg.socialV2 兜底，setStickerRemark/sendVoice 仍是 false', async () => {
  const h = harness({
    file: {}, // 关键：config.json 里压根没有 socialV2
    cfg: { socialV2: { tools: { setStickerRemark: false, sendVoice: false, reply: true } } },
    body: { tools: {} },
  });
  await h.run();
  const saved = h.writes[0].data.socialV2;
  assert.equal(saved.tools.setStickerRemark, false, '风险操作开关被静默打开了');
  assert.equal(saved.tools.sendVoice, false, '语音开关被静默打开了');
  assert.equal(saved.tools.reply, true);
});
await ta('body 只提交一个字段：其余字段保持不变，不是被清空', async () => {
  const h = harness({
    file: { socialV2: { mode: 'batch', tools: { reply: true, sendVoice: false } } },
    body: { mode: 'instant' },
  });
  await h.run();
  const saved = h.writes[0].data.socialV2;
  assert.equal(saved.mode, 'instant');
  assert.equal(saved.tools.reply, true);
  assert.equal(saved.tools.sendVoice, false);
});
await ta('body 显式把 sendVoice 打开 → 落盘为 true', async () => {
  const h = harness({ file: { socialV2: { tools: { sendVoice: false } } }, body: { tools: { sendVoice: true } } });
  await h.run();
  assert.equal(h.writes[0].data.socialV2.tools.sendVoice, true);
});

console.log('【数值归一化】');
await ta('autoReplyCheckMs 传 500 被抬到下限 1000', async () => {
  const h = harness({ body: { autoReplyCheckMs: 500 } });
  await h.run();
  assert.equal(h.writes[0].data.socialV2.autoReplyCheckMs, 1000);
});
await ta('autoReplyCheckMs 传非数字 → 回落当前值', async () => {
  const h = harness({ file: { socialV2: { autoReplyCheckMs: 45000 } }, body: { autoReplyCheckMs: 'abc' } });
  await h.run();
  assert.equal(h.writes[0].data.socialV2.autoReplyCheckMs, 45000);
});
await ta('wake.recommendedProbability 传 2 被 clamp 到 1', async () => {
  const h = harness({ body: { wake: { recommendedProbability: 2 } } });
  await h.run();
  assert.equal(h.writes[0].data.socialV2.wake.recommendedProbability, 1);
});
await ta('wake 毫秒字段取整且不为负', async () => {
  const h = harness({ body: { wake: { sleepMinMs: -30.7 } } });
  await h.run();
  assert.equal(h.writes[0].data.socialV2.wake.sleepMinMs, 0);
});

console.log('【落盘与回包】');
await ta('写一次 config.json，写的是含 socialV2 的完整对象', async () => {
  const h = harness({ file: { other: 1 }, body: { mode: 'batch' } });
  await h.run();
  assert.equal(h.writes.length, 1);
  assert.ok(h.writes[0].f.endsWith('config.json'));
  assert.equal(typeof h.writes[0].data.socialV2, 'object');
  assert.equal(h.writes[0].data.other, 1, '别的配置段不能被带丢');
});
await ta('回包是 { ok:true, config: cfg.socialV2 }', async () => {
  const cfg = { socialV2: { mode: 'batch' } };
  const h = harness({ cfg, body: { mode: 'batch' } });
  await h.run();
  assert.equal(h.sent[0].body.ok, true);
  assert.deepEqual(h.sent[0].body.config, cfg.socialV2);
});
await ta('动了 wake 默认值 → 触发一次 refreshAllDefaultWakeConfigsV2', async () => {
  const h = harness({ body: { wake: { defaultMode: 'infinite' } } });
  await h.run();
  assert.equal(h.refreshes.length, 1);
});
await ta('没动 wake 默认值 → 不触发刷新', async () => {
  const h = harness({ body: { mode: 'batch' } });
  await h.run();
  assert.equal(h.refreshes.length, 0);
});

console.log('【浅合并：只提交一部分，不能把没提交的子段清掉】');
await ta('body.emotion 只带一个子段 → 原有子段（outreach）仍在', async () => {
  const h = harness({
    file: { socialV2: { emotion: { outreach: { enabled: true }, tone: 'warm' } } },
    body: { emotion: { tone: 'cool' } },
  });
  await h.run();
  const e = h.writes[0].data.socialV2.emotion;
  assert.equal(e.tone, 'cool');
  assert.deepEqual(e.outreach, { enabled: true }, '没提交的子段被清掉了');
});
await ta('body.tools 是合法对象时不会被「保留当前值」逻辑顶掉', async () => {
  const h = harness({ file: { socialV2: { tools: { reply: false } } }, body: { tools: { reply: true } } });
  await h.run();
  assert.equal(h.writes[0].data.socialV2.tools.reply, true, '提交被丢弃了');
});

console.log('【布尔/字符串归一】');
await ta('preSleepWaitEnabled 传非布尔 "yes" → 归一成 false', async () => {
  const h = harness({ body: { wake: { preSleepWaitEnabled: 'yes' } } });
  await h.run();
  assert.equal(h.writes[0].data.socialV2.wake.preSleepWaitEnabled, false);
});
await ta('recommendedHint 传数字 123 → 归一成字符串 "123"', async () => {
  const h = harness({ body: { wake: { recommendedHint: 123 } } });
  await h.run();
  assert.equal(h.writes[0].data.socialV2.wake.recommendedHint, '123');
});

await ta('body.context 是浅合并：提交的字段在、没提交的旧字段也还在', async () => {
  const h = harness({ file: { socialV2: { context: { keep: 1 } } }, body: { context: { fresh: 2 } } });
  await h.run();
  const c = h.writes[0].data.socialV2.context;
  assert.equal(c.fresh, 2);
  assert.equal(c.keep, 1, '没提交的旧字段被清掉了');
});

console.log('【其余归一化分支】');
await ta('send.longGapProbability 传 0.55 → 保留小数，不被取整成 1', async () => {
  const h = harness({ body: { send: { longGapProbability: 0.55 } } });
  await h.run();
  assert.equal(h.writes[0].data.socialV2.send.longGapProbability, 0.55);
});
await ta('wait.defaultMs 传负数 → 归一成 0', async () => {
  const h = harness({ body: { wait: { defaultMs: -5 } } });
  await h.run();
  assert.equal(h.writes[0].data.socialV2.wait.defaultMs, 0);
});
await ta('proactive.probability 传 0.6 → 保留 0.6', async () => {
  const h = harness({ body: { proactive: { probability: 0.6 } } });
  await h.run();
  assert.equal(h.writes[0].data.socialV2.proactive.probability, 0.6);
});

await ta('context.inlineWakeMessages 传非布尔 "yes" → 归一成 false', async () => {
  const h = harness({ body: { context: { inlineWakeMessages: 'yes' } } });
  await h.run();
  assert.equal(h.writes[0].data.socialV2.context.inlineWakeMessages, false);
});

// ── 变异防护：每条对应一个采样到的运算符，写清「改错了会怎样」。──
console.log('【变异防护：类型守卫与归一化分支】');

await ta('body.tools 传字符串 → 整个 tools 段不归一化，也不能被展开成数字键', async () => {
  // `body.tools && typeof body.tools === 'object'` 写成 `||`：字符串会进归一化，
  // `{...'oops'}` 展开出 0/1/2/3 四个键，且 36 个开关全被写成 true。
  const h = harness({ file: { socialV2: { tools: { reply: true } } }, body: { tools: 'oops' } });
  await h.run();
  assert.deepEqual(h.writes[0].data.socialV2.tools, { reply: true });
});

await ta('body.send 传字符串 → send 段保持当前值，不出现数字键', async () => {
  const h = harness({ file: { socialV2: { send: { maxSendPerMinute: 10 } } }, body: { send: 'oops' } });
  await h.run();
  assert.deepEqual(h.writes[0].data.socialV2.send, { maxSendPerMinute: 10 });
});

await ta('wake.recommendedKeywords 传逗号串 → 切成数组', async () => {
  const h = harness({ body: { wake: { recommendedKeywords: '啊，哦,嗯' } } });
  await h.run();
  assert.deepEqual(h.writes[0].data.socialV2.wake.recommendedKeywords, ['啊', '哦', '嗯']);
});

await ta('send.recommendedHint 传数字 456 → 归一成字符串', async () => {
  const h = harness({ body: { send: { recommendedHint: 456 } } });
  await h.run();
  assert.equal(h.writes[0].data.socialV2.send.recommendedHint, '456');
});

await ta('proactive.enabled 传 "yes" → 归一成 false（不能把字符串当开启落盘）', async () => {
  const h = harness({ body: { proactive: { enabled: 'yes' } } });
  await h.run();
  assert.equal(h.writes[0].data.socialV2.proactive.enabled, false);
});

await ta('sticker.maxListCount 传 999 → 夹到上限 500', async () => {
  const h = harness({ body: { sticker: { maxListCount: 999 } } });
  await h.run();
  assert.equal(h.writes[0].data.socialV2.sticker.maxListCount, 500);
});

await ta('sticker.collect.maxPerMinute 传 -3 → 归一成 0', async () => {
  const h = harness({ body: { sticker: { collect: { maxPerMinute: -3 } } } });
  await h.run();
  assert.equal(h.writes[0].data.socialV2.sticker.collect.maxPerMinute, 0);
});

await ta('context.recentLimit 传 -5 → 抬到下限 1', async () => {
  const h = harness({ body: { context: { recentLimit: -5 } } });
  await h.run();
  assert.equal(h.writes[0].data.socialV2.context.recentLimit, 1);
});

await ta('文件里 socialV2 写成了数组 → 仍用 cfg 兜底，默认关闭的工具不能被打成 true', async () => {
  // `file.socialV2 && typeof … === 'object' && !Array.isArray(…)` 的第二个 && 写成 ||，
  // 数组会绕过 !Array.isArray 那一段，fileV2 从「无」变成 []，cfg 兜底失效——
  // 这正是历史事故（一次保存把默认关闭的开关全打开）的入口。
  const h = harness({
    file: { socialV2: [] },
    cfg: { socialV2: { tools: { setStickerRemark: false, sendVoice: false } } },
    body: { tools: {} },
  });
  await h.run();
  const t = h.writes[0].data.socialV2.tools;
  assert.equal(t.setStickerRemark, false, 'cfg 兜底失效，风险操作开关被打开');
  assert.equal(t.sendVoice, false);
});

console.log('【归一化函数直测（2026-12-14 导出后补）】');
// 这七个 normalize* 是 handler 内联逻辑拆出来的，之前只能靠整段路由间接覆盖，
// 于是「只在畸形输入上才分叉」的分支（非对象、数组、false、越界）一个都没被咬住。

await ta('resident 传字符串 → 不合并，回落 current 原值', async () => {
  const current = { wake: { resident: { maxSent: 99, private: { maxSent: 7 } } } };
  const merged = { wake: { ...current.wake, resident: 'abc' } }; // 模拟浅合并后的脏值
  normalizeWake(merged, current, { wake: { resident: 'abc' } });
  assert.equal(merged.wake.resident.maxSent, 99, '不能被字符串污染');
  assert.equal(merged.wake.resident.private.maxSent, 7);
});

await ta('resident 传数组 → 同样不合并', async () => {
  const current = { wake: { resident: { maxSent: 12 } } };
  const merged = { wake: { ...current.wake, resident: [1, 2] } };
  normalizeWake(merged, current, { wake: { resident: [1, 2] } });
  assert.equal(merged.wake.resident.maxSent, 12);
});

await ta('resident 给了 private 段就必须保留（不能被 scopeResident 抹掉）', async () => {
  const merged = { wake: {} };
  normalizeWake(merged, {}, { wake: { resident: { maxSent: 50, private: { maxSent: 5 } } } });
  assert.ok(merged.wake.resident.private, 'private 段必须保留');
  assert.equal(merged.wake.resident.private.maxSent, 5);
  assert.equal(merged.wake.resident.maxSent, 50);
  assert.equal(merged.wake.resident.maxIncoming, 300, '未给的字段走兜底');
});

await ta('proactive 毫秒类字段负值归一成 0（undefined 才跳过归一化）', async () => {
  const merged = { proactive: {} };
  normalizeProactive(merged, {}, { proactive: { checkIntervalMinMs: -5 } });
  assert.equal(merged.proactive.checkIntervalMinMs, 0);
});

await ta('sticker.collect 传字符串 → 回落 current，不写成字符索引对象', async () => {
  const current = { sticker: { collect: { maxPerMinute: 9 } } };
  const merged = { sticker: { ...current.sticker, collect: 'xy' } };
  normalizeSticker(merged, current, { sticker: { collect: 'xy' } });
  assert.equal(merged.sticker.collect.maxPerMinute, 9);
  // 关键：字符串不能被展开成 {0:'x',1:'y'} —— 只看 maxPerMinute 的话多出来的键看不出来
  assert.deepEqual(Object.keys(merged.sticker.collect), ['maxPerMinute']);
});

await ta('sticker.collect.enabled 传非布尔（"yes"）→ 归一成 false', async () => {
  const merged = { sticker: {} };
  normalizeSticker(merged, {}, { sticker: { collect: { enabled: 'yes' } } });
  assert.equal(merged.sticker.collect.enabled, false);
});

await ta('sticker.collect.enabled=false 保持 false', async () => {
  const merged = { sticker: {} };
  normalizeSticker(merged, {}, { sticker: { collect: { enabled: false } } });
  assert.equal(merged.sticker.collect.enabled, false);
});

await ta('emotion 段传数组 → 不展开成索引键，保留 current', async () => {
  const current = { emotion: { outreach: { x: 1 } } };
  const merged = { emotion: { ...current.emotion } };
  normalizeEmotion(merged, current, { emotion: ['a', 'b'] });
  assert.deepEqual(merged.emotion, { outreach: { x: 1 } });
});

await ta('current.emotion 是数组时也不当对象用', async () => {
  const current = { emotion: ['junk'] };
  const merged = { emotion: ['junk'] };
  normalizeEmotion(merged, current, { emotion: { replyMaxChars: 120 } });
  assert.deepEqual(merged.emotion, { replyMaxChars: 120 });
});

await ta('resident 传字符串时回落要原样保留，不能被顺手归一（9999 不能变 500）', async () => {
  // 上一版这条只用了合法值，等于没测：回落路径"不归一化"才是它和正常路径的唯一区别。
  const current = { wake: { resident: { maxSent: 9999 } } };
  const merged = { wake: { ...current.wake, resident: 'abc' } };
  normalizeWake(merged, current, { wake: { resident: 'abc' } });
  assert.equal(merged.wake.resident.maxSent, 9999, '回落就是原样，不许 clamp');
});

await ta('send.burstEnabled 传 "yes" 归一成 false（只认 === true）', async () => {
  const merged = { send: {} };
  normalizeSend(merged, {}, { send: { burstEnabled: 'yes' } });
  assert.equal(merged.send.burstEnabled, false);
});

await ta('feedback.maxLength 传非数字回落 500（不能把字符串存进配置）', async () => {
  const merged = { feedback: {} };
  normalizeFeedback(merged, {}, { feedback: { maxLength: 'abc' } });
  assert.equal(merged.feedback.maxLength, 500);
});

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
if (fail) process.exitCode = 1;