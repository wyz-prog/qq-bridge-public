// 第 107~110 刀直测：pluginSessionChat / resolveVoicePathForV2 / startDiaryNightWake / tryFollowUp
import assert from 'node:assert/strict';
import path from 'node:path';
import { createPluginSessionChat } from '../src/bridge-plugin-session-chat.js';
import { createResolveVoicePathForV2 } from '../src/bridge-voice-path.js';
import { createStartDiaryNightWake } from '../src/bridge-diary-wake.js';
import { createTryFollowUp } from '../src/bridge-followup.js';

let pass = 0;
async function ok(name, fn) {
  await fn();
  pass += 1;
  console.log(`  ✓ ${name}`);
}

console.log('pluginSessionChat');

function mkChat(over = {}) {
  const logs = [];
  const calls = { create: 0, follow: [], selectModel: [], prompt: [], markOk: [], markFail: [], deleted: [] };
  const sessions = over.sessions ?? new Map();
  const waiters = new Map();
  const fn = createPluginSessionChat({
    pluginProxySessions: sessions,
    unwrap: (v) => v,
    log: (m) => logs.push(m),
    pluginProxyWaiters: {
      set: (sid, cb) => {
        waiters.set(sid, cb);
        // 模拟主泵：prompt 之后立刻推一条正文 + 结束
        if (over.event !== false) {
          setTimeout(() => {
            cb({ type: 'assistant/message', data: { time: Date.now(), message: { content: [{ type: 'text', text: over.reply ?? '好的' }] } } });
            cb({ type: 'turn/end', data: {} });
          }, 0);
        }
      },
      delete: (sid) => waiters.delete(sid),
    },
    flattenPrompt: (p) => String(p),
    pluginProxyHealthState: () => ({ demotedUntil: over.demoteUntil ?? 0, fails: over.fails ?? 0 }),
    pluginProxyWorkspace: async () => 'ws-1',
    pluginProxyMarkOk: (p) => calls.markOk.push(p),
    pluginProxyMarkFail: (p, why) => calls.markFail.push({ p, why }),
    api: {
      sessions: {
        create: async (arg) => { calls.create += 1; return { sessionId: `s${calls.create}` }; },
        selectModel: async (arg) => { calls.selectModel.push(arg); return {}; },
        prompt: async (arg) => { calls.prompt.push(arg); if (over.promptThrows) throw new Error('prompt 挂了'); return {}; },
      },
      events: { follow: (sid) => calls.follow.push(sid) },
    },
    cfg: { agentPreset: 'qq-chat' },
  });
  return { fn, logs, calls, sessions };
}

await ok('健康降级期内直接返回原因，不建会话', async () => {
  const { fn, calls } = mkChat({ demoteUntil: Date.now() + 600000, fails: 3 });
  const r = await fn('qoder', 'm', 'ping');
  assert.match(r.why, /连续失败 3 次，临时降级还剩 10 分钟/);
  assert.equal(calls.create, 0);
});

await ok('首次建会话必须带 agentPreset 且 follow，再回正文', async () => {
  const { fn, calls, logs } = mkChat({});
  const r = await fn('qoder', 'm', 'ping');
  assert.equal(r.text, '好的');
  assert.ok(r.ms >= 0);
  assert.equal(calls.create, 1);
  assert.equal(calls.follow.length, 1);
  assert.equal(calls.selectModel.length, 1);
  assert.equal(calls.markOk.length, 1);
  assert.ok(logs.some((m) => /建立内部会话 s1/.test(m)));
});

await ok('同档已建过会话就复用，不再 create', async () => {
  const sessions = new Map([['qoder', { sessionId: 'keep', model: 'm', lastUsedAt: 0 }]]);
  const { fn, calls } = mkChat({ sessions });
  await fn('qoder', 'm', 'ping');
  assert.equal(calls.create, 0);
  assert.equal(calls.follow.length, 0);
  assert.equal(calls.selectModel.length, 0, '模型没变不重选');
});

await ok('回合结束但无正文：返回原因，第二次 attempt 才记失败', async () => {
  const { fn, calls } = mkChat({ reply: '', event: true });
  const r = await fn('qoder', 'm', 'ping');
  assert.match(r.why, /回合结束但无正文（finished=true）/);
  assert.equal(calls.markFail.length, 0, '第一次空正文不记失败，直接回原因');
  assert.equal(calls.create, 1, '空正文也不重建会话');
});

await ok('prompt 抛错：删会话、重建重试，两次都挂才 markFail', async () => {
  const { fn, calls } = mkChat({ promptThrows: true });
  const r = await fn('qoder', 'm', 'ping');
  assert.equal(r.text, undefined, '失败出口没有正文');
  assert.equal(r.why, 'prompt 挂了');
  assert.equal(calls.markFail.length, 1);
  assert.equal(calls.create, 2, '第一次失败后重建会话再试');
});

console.log('resolveVoicePathForV2');

const AUDIO_EXTS = ['.mp3', '.wav', '.m4a'];
function mkVoice(over = {}) {
  return createResolveVoicePathForV2({
    path,
    resolveAudioSource: (raw) => ({ path: over.absPath ? over.absPath : '/lib/a.mp3', via: 'raw' }),
    voicePathInsideLibrary: () => over.confined ?? null,
    safeJoinLibrary: (dir, name) => (over.escapes && /\.\./.test(name) ? null : `${dir}/${name}`),
    fs: {
      existsSync: (p) => (over.existing || []).includes(p),
      statSync: () => ({ isFile: () => true }),
    },
    AUDIO_EXTS,
    voiceCfg: () => ({ dir: 'D:/lib' }),
    voiceLibrary: () => over.library ?? [{ name: 'a.mp3' }],
  });
}

await ok('空输入直接抛，提示看 qq_list_voices', () => {
  assert.throws(() => mkVoice({})(''), /缺少音频/);
});

await ok('base64/data/http 来源一律拒（模型不能用这些绕库）', () => {
  for (const raw of ['base64://abc', 'data:audio/mp3;base64,xx', 'https://x/a.mp3']) {
    assert.throws(() => mkVoice({})(raw), /只接受语音库里的本地文件/);
  }
});

await ok('库内相对文件名正常解析（via=voice-dir-safe）', () => {
  const r = mkVoice({ existing: ['D:/lib/a.mp3'] })('a.mp3');
  assert.equal(r.path, 'D:/lib/a.mp3');
  assert.equal(r.via, 'voice-dir-safe');
});

await ok('省略扩展名时逐个补后缀', () => {
  const r = mkVoice({ existing: ['D:/lib/a.wav'] })('a');
  assert.equal(r.path, 'D:/lib/a.wav');
  assert.equal(r.via, 'voice-dir-safe+ext');
});

await ok('绝对路径落在库内 → 收敛后放行', () => {
  const r = mkVoice({ confined: 'D:/lib/x.mp3' })('D:/lib/x.mp3');
  assert.equal(r.via, 'raw+library-confined');
});

await ok('绝对路径在库外 → 抛错且只报目录名，不泄露绝对路径', () => {
  assert.throws(() => mkVoice({ confined: null })('D:/secret/x.mp3'), (e) => {
    assert.match(e.message, /语音库目录：lib/);
    assert.equal(//srv//secret/.test(e.message), false);
    return true;
  });
});

await ok('相对路径里的 .. 被 safeJoin 拦下并明确说要防库外读取', () => {
  assert.throws(() => mkVoice({ escapes: true })('../../secret.mp3'), /「\.\.」或绝对路径，已拒绝/);
});

await ok('库内找不到时给模糊提示，只列库内名字', () => {
  assert.throws(() => mkVoice({ existing: [] })('b.mp3'), /语音库里现有：a\.mp3/);
});

console.log('startDiaryNightWake');

function mkDiary(over = {}) {
  const logs = [];
  const delivered = [];
  const audits = [];
  const timers = [];
  const fn = createStartDiaryNightWake({
    diaryTodaySH: () => over.day ?? '2026-12-15',
    log: (m) => logs.push(m),
    readChatDay: () => over.rows ?? [],
    readSceneDay: () => over.scene ?? '',
    isSessionAllowedInCurrentMode: () => over.allowed !== false,
    deliverPrompt: async (key, prompt, opts) => { delivered.push({ key, prompt, opts }); return over.deliverResult ?? { ok: true }; },
    buildDiaryNightPrompt: (key, day) => `prompt:${key}:${day}`,
    scheduleDiaryAudit: (arg) => audits.push(arg),
    cfg: over.cfg ?? { ownerQQ: '2002', socialV2: { diaryNight: { at: '23:15', minMessages: 2 } } },
    dshReady: over.dshReady !== false,
    socialV2: over.socialV2 ?? { paused: false, conversations: new Map() },
    currentMode: over.mode ?? 'reserved2',
  });
  const prev = globalThis.setInterval;
  globalThis.setInterval = (cb, ms) => { timers.push({ cb, ms }); return { unref() {} }; };
  const stop = () => { globalThis.setInterval = prev; };
  return { fn, logs, delivered, audits, timers, stop };
}
function atHourMin(h, m) {
  const real = Date;
  const now = new RealDateLike(h, m);
  class FakeDate extends Date {
    constructor(...args) { if (args.length === 0) super(now.ts); else super(...args); }
  }
  globalThis.Date = FakeDate;
  return () => { globalThis.Date = real; };
}
class RealDateLike {
  constructor(h, m) {
    const d = new Date();
    d.setHours(h, m, 0, 0);
    this.ts = d.getTime();
  }
}

await ok('挂的是 60 秒一跳的定时器，且启动日志写明时间', () => {
  const ctx = mkDiary({});
  try {
    ctx.fn();
    assert.equal(ctx.timers.length, 1);
    assert.equal(ctx.timers[0].ms, 60000);
    assert.ok(ctx.logs.some((m) => /睡前本人写日记已挂上：每天 23:15/.test(m)));
  } finally { ctx.stop(); }
});

await ok('不在 23:15~23:45 窗口内：什么都不做', async () => {
  const ctx = mkDiary({});
  const restore = atHourMin(20, 0);
  try {
    ctx.fn();
    ctx.timers[0].cb();
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(ctx.delivered.length, 0);
  } finally { restore(); ctx.stop(); }
});

await ok('到点但桥接没就绪：不叫，只记一条（且 5 分钟内不重复刷）', async () => {
  const ctx = mkDiary({ dshReady: false });
  const restore = atHourMin(23, 16);
  try {
    ctx.fn();
    ctx.timers[0].cb();
    ctx.timers[0].cb();
    assert.equal(ctx.delivered.length, 0);
    assert.equal(ctx.logs.filter((m) => /30 分钟窗口内好了会补/.test(m)).length, 1);
  } finally { restore(); ctx.stop(); }
});

await ok('窗口内正常叫醒话最多的窗口，并带 silent', async () => {
  const conv = new Map([
    ['private:2002', { lastIncomingAt: Date.now(), lastActionAt: Date.now() }],
    ['group:9', { lastIncomingAt: Date.now(), lastActionAt: Date.now() }],
  ]);
  const ctx = mkDiary({
    socialV2: { paused: false, conversations: conv },
    rows: [
      ...Array.from({ length: 5 }, () => ({ key: 'private:2002', who: 'owner' })),
      ...Array.from({ length: 2 }, () => ({ key: 'group:9', who: 'other' })),
    ],
  });
  const restore = atHourMin(23, 20);
  try {
    ctx.fn();
    ctx.timers[0].cb();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(ctx.delivered.length, 1);
    assert.equal(ctx.delivered[0].key, 'private:2002', '老大私聊优先');
    assert.deepEqual(ctx.delivered[0].opts, { silent: true });
    assert.equal(ctx.audits.length, 1);
  } finally { restore(); ctx.stop(); }
});

await ok('同一时间槽只叫一次（重复 tick 不重复投递）', async () => {
  const conv = new Map([['private:2002', { lastIncomingAt: Date.now() }]]);
  const ctx = mkDiary({ socialV2: { paused: false, conversations: conv }, rows: Array.from({ length: 5 }, () => ({ key: 'private:2002' })) });
  const restore = atHourMin(23, 20);
  try {
    ctx.fn();
    ctx.timers[0].cb();
    await new Promise((r) => setTimeout(r, 20));
    ctx.timers[0].cb();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(ctx.delivered.length, 1);
  } finally { restore(); ctx.stop(); }
});

await ok('今天没有够分量的窗口：安静跳过并记数', async () => {
  const conv = new Map([['private:2002', { lastIncomingAt: Date.now() }]]);
  const ctx = mkDiary({ socialV2: { paused: false, conversations: conv }, rows: [{ key: 'private:2002', who: 'owner' }] });
  const restore = atHourMin(23, 20);
  try {
    ctx.fn();
    ctx.timers[0].cb();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(ctx.delivered.length, 0);
    assert.ok(ctx.logs.some((m) => /今天没有够分量的 QQ 窗口（安静跳过 1 个）/.test(m)));
  } finally { restore(); ctx.stop(); }
});

console.log('tryFollowUp');

function mkFollow(over = {}) {
  const logs = [];
  const records = [];
  const scheduled = [];
  const entered = [];
  return {
    logs, records, scheduled, entered,
    fn: createTryFollowUp({
      buildFollowupPlan: () => over.plan ?? { shouldFollowUp: true, viable: true, bestTopic: { topic: '那只猫后来怎么样了' }, reason: '隔了 40 分钟', urgency: 2, quietMs: 2400000 },
      recordFollowUpShadow: (r) => records.push(r),
      log: (m) => logs.push(m),
      buildFollowUpPrompt: (k, t) => `问：${t}`,
      followupConfig: () => over.fcfg ?? { enabled: true, mode: 'live', cooldownMs: 6 * 3600000 },
      pendingTopicsFor: () => [{ topic: '那只猫' }],
      enterActive: (k) => entered.push(k),
      scheduleSocialReply: (k, p) => scheduled.push({ k, p }),
      cfg: {},
    }),
  };
}

await ok('关闭时不做事', () => {
  const { fn, records } = mkFollow({ fcfg: { enabled: false } });
  fn('private:1', {}, Date.now());
  assert.equal(records.length, 0);
});

await ok('会话正在活跃 → 不打扰', () => {
  const { fn, records } = mkFollow({});
  fn('private:1', { phase: 'active' }, Date.now());
  assert.equal(records.length, 0);
});

await ok('方案说不该回访 → 不记影子', () => {
  const { fn, records } = mkFollow({ plan: { shouldFollowUp: false } });
  fn('private:1', {}, Date.now());
  assert.equal(records.length, 0);
});

await ok('冷却期内（上次回访太近）→ 直接返回', () => {
  const { fn, records } = mkFollow({});
  const now = Date.now();
  fn('private:1', { lastFollowUpAt: now - 60_000 }, now);
  assert.equal(records.length, 0);
});

await ok('shadow 模式只记影子 + 一条日志，不发', () => {
  const { fn, records, logs, scheduled } = mkFollow({ fcfg: { enabled: true, mode: 'shadow', cooldownMs: 1000 } });
  fn('private:1', {}, Date.now());
  assert.equal(records.length, 1);
  assert.equal(records[0].mode, 'shadow');
  assert.equal(records[0].viable, true);
  assert.equal(scheduled.length, 0);
  assert.ok(logs.some((m) => /影子：本可以回去问「那只猫后来怎么样了」/.test(m)));
});

await ok('live 模式：置回访/主动时间戳，进活跃并排一条回复', () => {
  const { fn, records, scheduled, entered } = mkFollow({});
  const st = {};
  const now = Date.now();
  fn('private:1', st, now);
  assert.equal(records.length, 1);
  assert.equal(st.lastFollowUpAt, now);
  assert.equal(st.lastProactiveAt, now);
  assert.equal(st.proactiveAwaitingSince, now);
  assert.deepEqual(entered, ['private:1']);
  assert.equal(scheduled[0].p, '问：那只猫后来怎么样了');
});

await ok('不可行（viable=false）时记影子但不发', () => {
  const { fn, records, scheduled } = mkFollow({ plan: { shouldFollowUp: true, viable: false, bestTopic: { topic: 'x' }, reason: 'r' } });
  fn('private:1', {}, Date.now());
  assert.equal(records.length, 1);
  assert.equal(scheduled.length, 0);
});

console.log(`\n✓ ${pass} 条断言全部通过`);