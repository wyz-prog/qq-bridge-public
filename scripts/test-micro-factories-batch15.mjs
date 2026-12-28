// 微型搬运工厂批量直测（第 15 批）：10 个单函数模块。
import assert from 'node:assert/strict';

import { createSelfIdentityTextV2 } from '../src/bridge-self-identity-text-v2.js';
import { createIsDuplicateInbound } from '../src/bridge-is-duplicate-inbound.js';
import { createRecordToolCallAxis } from '../src/bridge-record-tool-call-axis.js';
import { createClampKindCeiling } from '../src/bridge-clamp-kind-ceiling.js';
import { createRecordIntimacyChangeV2 } from '../src/bridge-record-intimacy-change-v2.js';
import { createBuildQzoneNudge } from '../src/bridge-build-qzone-nudge.js';
import { createProbeLingxiOnce } from '../src/bridge-probe-lingxi-once.js';
import { createOnebotDeleteMessage } from '../src/bridge-onebot-delete-message.js';
import { createRefreshEmotionTierV2 } from '../src/bridge-refresh-emotion-tier-v2.js';
import { createBuildFaceNudge } from '../src/bridge-build-face-nudge.js';

let n = 0;
const ok = (m) => { n += 1; console.log(`  ✓ ${m}`); };

// 1) selfIdentityTextV2
{
  const full = createSelfIdentityTextV2({ selfDisplayName: ' 小曦 ', selfUserId: ' 12345 ' });
  const t = full();
  assert.match(t, /昵称是「小曦」（QQ 12345）/);
  assert.match(t, /@小曦/);
  assert.match(t, /你的真身永远只有一个：小曦/);
  assert.match(t, /群名片可能与昵称不同/);
  const idOnly = createSelfIdentityTextV2({ selfDisplayName: '', selfUserId: '999' });
  const t2 = idOnly();
  assert.match(t2, /昵称是（昵称未取到）（QQ 999）/);
  assert.match(t2, /被 @、被叫到你的昵称/);
  assert.match(t2, /你的真身只有一个（见上方昵称）/);
  const nameOnly = createSelfIdentityTextV2({ selfDisplayName: '阿曦', selfUserId: '' });
  const t3 = nameOnly();
  assert.match(t3, /昵称是「阿曦」。/, '没 QQ 号就不带号码段');
  assert.match(t3, /at\/引用段里带你的 QQ 号就是在叫你/);
  const empty = createSelfIdentityTextV2({ selfDisplayName: '  ', selfUserId: null });
  assert.equal(empty(), '', '昵称和号都没有就别出力');
  ok('selfIdentityTextV2：全有/只有号/只有名/全无四种形态');
}

// 2) isDuplicateInbound
{
  const seen = new Map();
  const f = createIsDuplicateInbound({ inboundSeen: seen, INBOUND_SEEN_TTL_MS: 1000, INBOUND_SEEN_MAX: 3 });
  assert.equal(f('g1', ''), false, '没 id 不算重复也不记');
  assert.equal(seen.size, 0);
  assert.equal(f('g1', 100), false);
  assert.equal(f('g1', 100), true, '同 key 同 id 是重复');
  assert.equal(f('g2', 100), false, '换会话不算重复');
  assert.equal(f('g1', ' 100 '), true, 'trim 后等价');
  // TTL 过期清掉
  seen.set('old|1', Date.now() - 5000);
  f('g3', 1);
  assert.equal(seen.has('old|1'), false, '过期条目被清');
  // 上限裁剪：记住最新的
  f('g4', 1);
  f('g4', 2);
  assert.ok(seen.size <= 3, `超过上限要裁到 ${seen.size}`);
  assert.equal(seen.has('g4|2'), true, '最新的必须还在');
  ok('isDuplicateInbound：TTL 清理 + 上限裁剪 + key 隔离');
}

// 3) recordToolCallAxis
{
  const turnSeq = new Map([['s1', 4]]);
  const stepSeq = new Map();
  const axis = new Map();
  const f = createRecordToolCallAxis({ toolTurnSeq: turnSeq, toolTurnStep: stepSeq, toolCallAxis: axis });
  assert.deepEqual(f('s1', 'c1'), { turn: 4, step: 1 });
  assert.deepEqual(f('s1', 'c2'), { turn: 4, step: 2 });
  assert.deepEqual(axis.get('s1').get('c2'), { turn: 4, step: 2 });
  assert.deepEqual(f('s2', null), { turn: 0, step: 1 }, '没有 turn 会话说 0，callId 空就不记轴');
  assert.equal(axis.has('s2'), false);
  // 200 上限
  for (let i = 0; i < 205; i += 1) f('s1', `x${i}`);
  assert.equal(axis.get('s1').size, 200, '一轮超 200 个调用丢最早的');
  assert.equal(axis.get('s1').has('x0'), false);
  assert.equal(axis.get('s1').has('x204'), true);
  ok('recordToolCallAxis：turn/step 递增、callId 落轴、200 上限');
}

// 4) clampKindCeiling
{
  const chain = [
    { provider: 'p', model: 'm0' },
    { provider: 'p', model: 'm1' },
    { provider: 'p', model: 'm2' },
    { provider: 'pay', model: 'm3' },
  ];
  const mk = (ceil, blocked = [], win = {}) => createClampKindCeiling({
    kindCeilingOf: () => ceil,
    resolveModelChain: () => chain,
    isTierBlocked: (t) => blocked.includes(t),
    modelWindowOf: (p, m) => win[`${p}/${m}`] ?? 100,
  });
  assert.equal(mk(2)('g', 1), 1, '没越界原样返回');
  assert.equal(mk(2)('g', 2), 2, '正好在天花板上也算没越界');
  assert.equal(mk(2)('g', 9), 0, '越界退到窗口最大的免费档（第一批全 100 取靠前的）');
  assert.equal(mk(1, ['p/m0'], { 'p/m1': 500 })('g', 9), 1, '被隔离的跳过');
  assert.equal(mk(1, ['p/m0', 'p/m1'])('g', 9), 1, '免费段全被隔离就停在天花板，不付费');
  assert.equal(mk(Infinity)('g', 3), 3, '天花板无穷 = 整条链可用');
  assert.equal(mk(Infinity)('g', 99), 0, '无穷时越界按链长兜住');
  const winPicked = mk(2, [], { 'p/m2': 900 })('g', 9);
  assert.equal(winPicked, 2, '窗口最大的那档胜出');
  ok('clampKindCeiling：越界回退、隔离跳过、全隔离停在免费天花板');
}

// 5) recordIntimacyChangeV2
{
  const store = { data: '' };
  const fs = {
    appendFileSync: (p, s) => { assert.equal(p, 'H.jsonl'); store.data += s; },
    readFileSync: () => store.data,
    writeFileSync: (p, s) => { store.data = s; },
  };
  const f = createRecordIntimacyChangeV2({ fs, INTIMACY_HISTORY_FILE: 'H.jsonl' });
  f({ displayName: '小曦' }, 'group:1', 10, 10.01, 50);
  assert.equal(store.data, '', '变化小于 0.1 不记');
  f({ displayName: '小曦' }, 'group:1', 10, 12.34, 50);
  const rec = JSON.parse(store.data.trim().split('\n')[0]);
  assert.equal(rec.key, 'group:1');
  assert.equal(rec.name, '小曦');
  assert.equal(rec.from, 10);
  assert.equal(rec.to, 12.3);
  assert.equal(rec.d, 2.3);
  assert.equal(rec.target, 50);
  f(null, '', 5, 9, NaN);
  const rec2 = JSON.parse(store.data.trim().split('\n').pop());
  assert.equal(rec2.name, '', '没会话也没显示名就空着');
  assert.equal(rec2.target, null, 'target 非数字会被 JSON 写成 null（现状，不是 0）');
  // 超 500 行裁剪
  store.data = Array.from({ length: 510 }, (_, i) => JSON.stringify({ i })).join('\n') + '\n';
  f({ displayName: 'x' }, 'k', 1, 2, 3);
  const lines = store.data.trim().split('\n');
  assert.equal(lines.length, 500, '超 500 行裁到 500');
  assert.equal(JSON.parse(lines[499]).key, 'k', '最新一条在末尾');
  const boom = createRecordIntimacyChangeV2({ fs: { appendFileSync: () => { throw new Error('盘满'); } }, INTIMACY_HISTORY_FILE: 'H.jsonl' });
  boom({}, 'k', 1, 2, 3); // 不抛就算过
  ok('recordIntimacyChangeV2：小于 0.1 不记、字段四舍五入、500 行裁剪、异常吞掉');
}

// 6) buildQzoneNudge
{
  const cfg = { socialV2: { qzone: { remindAfterMs: 3600_000 } } };
  const on = createBuildQzoneNudge({ qzoneEnabled: () => true, lastQzonePostAt: () => Date.now() - 2 * 3600_000, cfg });
  const t = on();
  assert.match(t, /上一次往空间写东西是 2 小时前了/);
  assert.match(t, /qq_post_qzone/);
  assert.match(t, /没人的地方|没人点赞也正常/);
  const fresh = createBuildQzoneNudge({ qzoneEnabled: () => true, lastQzonePostAt: () => Date.now(), cfg });
  assert.equal(fresh(), '', '刚发过就不催');
  const never = createBuildQzoneNudge({ qzoneEnabled: () => true, lastQzonePostAt: () => 0, cfg });
  assert.match(never(), /你的空间还空着/, '从没发过按空着说');
  const off = createBuildQzoneNudge({ qzoneEnabled: () => false, lastQzonePostAt: () => 0, cfg });
  assert.equal(off(), '', '没开空间就不提');
  const zero = createBuildQzoneNudge({ qzoneEnabled: () => true, lastQzonePostAt: () => 0, cfg: { socialV2: { qzone: { remindAfterMs: 0 } } } });
  assert.equal(zero(), '', '间隔 0 表示关掉提醒');
  const dflt = createBuildQzoneNudge({ qzoneEnabled: () => true, lastQzonePostAt: () => Date.now() - 21 * 3600_000, cfg: {} });
  assert.match(dflt(), /21 小时前/, '默认 20 小时');
  ok('buildQzoneNudge：开关/间隔/从没发过三种形态 + 默认 20h 阈值');
}

// 7) probeLingxiOnce
{
  const mk = (cands, results) => createProbeLingxiOnce({
    lingxiCookieCandidates: () => cands,
    probeLingxiWithCookie: async (cookie, model) => {
      assert.equal(model, 'lingxi');
      return { ...results[cookie] };
    },
  });
  assert.deepEqual(await mk([], {}) ('lingxi'), { kind: 'skip', detail: '灵犀 vault 里没有登录态（插件未登录）' });
  const r1 = await mk([{ id: 'a', cookie: 'ca' }, { id: 'b', cookie: 'cb' }], {
    ca: { kind: 'hard', detail: '401 未授权' },
    cb: { kind: 'ok', detail: '通' },
  })('lingxi');
  assert.equal(r1.kind, 'ok');
  assert.equal(r1.detail, '通（用 b，跳过 a 401 未授权）');
  const r2 = await mk([{ id: 'a', cookie: 'ca' }], { ca: { kind: 'quota', detail: '额度满' } })('lingxi');
  assert.equal(r2.kind, 'quota');
  assert.equal(r2.detail, '额度满', '单号就命中，不加跳过说明');
  const r3 = await mk([{ id: 'a', cookie: 'ca' }], { ca: { kind: 'fail', detail: '网络炸' } })('lingxi');
  assert.equal(r3.kind, 'fail', '非鉴权错原样回报');
  const r4 = await mk([{ id: 'a', cookie: 'ca' }, { id: 'b', cookie: 'cb' }], {
    ca: { kind: 'hard', detail: '401' },
    cb: { kind: 'hard', detail: '403' },
  })('lingxi');
  assert.equal(r4.kind, 'hard');
  assert.equal(r4.detail, '灵犀各号对话均被拒：a 401 / b 403');
  ok('probeLingxiOnce：无号跳过、鉴权错换号、额度/限流直接采纳、全拒汇总');
}

// 8) onebotDeleteMessage
{
  const realFetch = globalThis.fetch;
  const calls = [];
  try {
    const mk = (cfg, impl) => {
      globalThis.fetch = async (url, opt) => { calls.push({ url, opt }); return impl(); };
      return createOnebotDeleteMessage({ cfg });
    };
    await assert.rejects(() => mk({}, () => ({ ok: true }))('  '), /缺少 message_id/);
    let f = mk({ snowluma: { httpUrl: 'http://127.0.0.1:3000///', accessToken: 'tk' } }, () => ({ ok: true, json: async () => ({ status: 'ok', retcode: 0 }) }));
    assert.equal(await f('123'), true);
    assert.equal(calls[0].url, 'http://127.0.0.1:3000/delete_msg', '尾部斜杠要削干净');
    assert.equal(calls[0].opt.headers.authorization, 'Bearer tk');
    assert.equal(JSON.parse(calls[0].opt.body).message_id, 123, '纯数字转 Number');
    assert.ok(calls[0].opt.signal, '必须带超时信号');
    f = mk({}, () => ({ ok: true, json: async () => ({ status: 'ok', retcode: 0 }) }));
    await f('abc');
    assert.equal(calls[1].url, 'http://127.0.0.1:3000/delete_msg', '默认 httpUrl');
    assert.equal(calls[1].opt.headers.authorization, undefined, '没 token 就不带 header');
    assert.equal(JSON.parse(calls[1].opt.body).message_id, 'abc', '非数字保留字符串');
    f = mk({}, () => ({ ok: true, json: async () => { throw new Error('不是 json'); } }));
    await assert.rejects(() => f('1'), /OneBot delete_msg 失败: undefined/);
    f = mk({}, () => ({ ok: false, status: 500, json: async () => ({ retcode: 100, wording: '风控' }) }));
    await assert.rejects(() => f('1'), /OneBot delete_msg 失败: 风控/);
    f = mk({}, () => ({ ok: true, json: async () => ({ status: 'failed', retcode: 1 }) }));
    await assert.rejects(() => f('1'), /失败: 1/);
  } finally {
    globalThis.fetch = realFetch;
  }
  ok('onebotDeleteMessage：空 id 拒绝、URL 归一、id 数字/字符串、三类失败文案');
}

// 9) refreshEmotionTierV2
{
  const calls = [];
  let snap = { effective: { fatigue: 0.4 }, fatigueLoad: 7 };
  const cfg = { socialV2: { wake: { emotionCheckMs: 60000 } } };
  const f = createRefreshEmotionTierV2({
    fatigueTierV2: (k, st) => { calls.push(k); return `tier:${st.emotionFatigue}`; },
    cfg,
    peopleEmotion: { snapshot: () => snap },
  });
  assert.equal(f('group:1', null), null, '没会话直接 null');
  assert.equal(f('private:2', {}), null, '私聊不刷情绪档');
  assert.equal(f('weird:9', {}), null, '未知场所键不刷情绪档');
  const st = {};
  assert.equal(f('group:1', st), 'tier:0.4');
  assert.equal(st.emotionLoad, 7);
  assert.ok(st.emotionCheckedAt > 0);
  assert.equal(f('group:1', st), 'tier:0.4', '冷却内直接算档不再采样');
  st.emotionCheckedAt = Date.now() - 120000;
  snap = { effective: {}, fatigueLoad: null };
  assert.equal(f('group:1', st), 'tier:0');
  assert.equal(st.emotionLoad, 0, '缺字段按 0');
  st.emotionCheckedAt = 0;
  snap = null;
  const boom = createRefreshEmotionTierV2({
    fatigueTierV2: () => 'x', cfg, peopleEmotion: { snapshot: () => { throw new Error('情绪库没了'); } },
  });
  const st2 = {};
  assert.equal(boom('group:9', st2), 'x');
  assert.equal(st2.emotionFatigue, 0, '采样炸了归零不抛');
  assert.equal(st2.emotionLoad, 0);
  ok('refreshEmotionTierV2：群聊才刷、冷却内复用、采样异常归零');
}

// 10) buildFaceNudge
{
  const faces = Array.from({ length: 10 }, (_, i) => ({ name: `f${i}` }));
  let cursor = 0;
  const f = createBuildFaceNudge({
    getFaceTable: () => ({ faces }),
    getFaceNudgeCursor: () => cursor,
    setFaceNudgeCursor: (v) => { cursor = v; },
    FACE_MAX_PER_MSG: 3,
  });
  const t = f();
  assert.match(t, /\[\[face:名字\]\]/);
  assert.match(t, /一条最多 3 个/);
  assert.match(t, /本轮可试 f0、f7、f4/, '步长 37 取模 10 等于 +7/+6 取模');
  assert.equal(cursor, 3, '游标前进 3');
  const t2 = f();
  assert.match(t2, /本轮可试 f3、f0、f7/);
  assert.equal(cursor, 6);
  const empty = createBuildFaceNudge({
    getFaceTable: () => null, getFaceNudgeCursor: () => 0, setFaceNudgeCursor: () => {}, FACE_MAX_PER_MSG: 3,
  });
  assert.equal(empty(), '', '没表情表就不提');
  const noName = createBuildFaceNudge({
    getFaceTable: () => ({ faces: [{}, {}, {}] }),
    getFaceNudgeCursor: () => 0,
    setFaceNudgeCursor: () => {},
    FACE_MAX_PER_MSG: 3,
  });
  assert.equal(noName(), '', '表里都没名字也算没得推');
  ok('buildFaceNudge：轮换步长 37、游标前进 3、空表/无名不出力');
}

console.log(`\n${n} 条全绿`);

