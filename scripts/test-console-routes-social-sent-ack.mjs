// #151 旁路回流记账端点单测：deps 全 stub，只测鉴权顺序与记账副作用。
import { createSentAckRoute } from '../src/console-routes/console-routes-social-sent-ack.js';
import { noteSelfSent, resetSelfSentDedupe } from '../src/social/self-sent-dedupe.js';

let pass = 0, fail = 0;
const fails = [];
function ok(name, cond, extra) { if (cond) { pass++; return; } fail++; fails.push(`${name}${extra ? ' — ' + extra : ''}`); }
function eq(name, actual, expected) { ok(name, JSON.stringify(actual) === JSON.stringify(expected), `期望 ${JSON.stringify(expected)}，实得 ${JSON.stringify(actual)}`); }

const URL = { pathname: '/api/socialV2/sent-ack' };
const post = (extra) => ({ method: 'POST', headers: { 'x-agent-token': 'tok' }, ...(extra || {}) });

function mkDeps(over) {
  const calls = { recorded: [], saved: 0, serve: 0, speech: 0, presence: 0, activity: [], logs: [] };
  const st = { lastAiReplyAt: 0, lastActionAt: 0, wakeConfig: { noActionCount: 3 }, sendTimes: [] };
  const deps = {
    readBody: async () => ({ key: 'private:<qq-id>', messages: ['一句回流'] }),
    sendJson: (o, code) => sent.push({ o, code }),
    cfg: { socialV2: {} },
    log: (m) => calls.logs.push(m),
    getSocialV2State: () => st,
    saveSocialV2State: () => { calls.saved++; },
    recordSentMessagesV2: (key, list) => calls.recorded.push(list),
    recordServeSuccessFor: () => { calls.serve++; },
    appendActivity: (s) => calls.activity.push(s),
    tokenCanSendTo: () => true,
    v2SessionAllowed: () => true,
    currentMode: 'reserved2',
    modeAllowed: () => true,
    shouldBlockSilentReply: () => false,
    identityTokenOk: () => false,
    noteSelfSpeech: () => { calls.speech++; },
    noteSelfPresence: () => { calls.presence++; },
  };
  return { deps: { ...deps, ...(over || {}) }, st, calls, sent: (() => { sent.length = 0; return sent; })() };
}
let sent = [];

async function run() {
  // 1 路由未命中
  {
    const { deps } = mkDeps();
    const h = createSentAckRoute(deps);
    eq('GET 不处理', await h({ method: 'GET', headers: {} }, URL), false);
    eq('别的路径不处理', await h(post(), { pathname: '/api/socialV2/send-message' }), false);
  }

  // 2 鉴权：token 无效 / 会话不允许 / 模式 / 缺票 / key 格式 / modeAllowed / 静默
  {
    const a = mkDeps({ tokenCanSendTo: () => false });
    await createSentAckRoute(a.deps)(post(), URL);
    eq('token 403', a.sent[0].o.error, 'agent token 无效');

    const b = mkDeps({ v2SessionAllowed: () => false });
    await createSentAckRoute(b.deps)(post(), URL);
    eq('会话 403', b.sent[0].o.error, '目标不在当前模式允许范围内');

    const c = mkDeps({ currentMode: 'legacy' });
    await createSentAckRoute(c.deps)(post(), URL);
    eq('非 reserved2 403', c.sent[0].code, 403);

    const d = mkDeps();
    await createSentAckRoute(d.deps)(post({ headers: {} }), URL);
    eq('缺 token 403', d.sent[0].o.error, 'reserved2 模式回写必须携带 agent token');

    const e = mkDeps({ readBody: async () => ({ key: 'group-1', messages: ['一'] }) });
    await createSentAckRoute(e.deps)(post(), URL);
    eq('key 格式 400', e.sent[0].o.error, 'key 格式应为 group:群号 或 private:QQ号');

    const ek = mkDeps({ readBody: async () => ({ key: '', messages: ['一'] }) });
    await createSentAckRoute(ek.deps)(post(), URL);
    eq('空 key 400', ek.sent[0].o.error, 'key 格式应为 group:群号 或 private:QQ号');

    const f = mkDeps({ modeAllowed: () => false });
    await createSentAckRoute(f.deps)(post(), URL);
    eq('modeAllowed 403', f.sent[0].o.error, '目标不在当前模式允许范围内');

    const g = mkDeps({ shouldBlockSilentReply: () => true });
    await createSentAckRoute(g.deps)(post(), URL);
    eq('静默 403', g.sent[0].o.error, '静默模式已开启，当前不允许记账');
  }

  // 3 身份票豁免模式闸（legacy 也放行）
  {
    const a = mkDeps({ currentMode: 'legacy', identityTokenOk: () => true });
    await createSentAckRoute(a.deps)(post(), URL);
    eq('身份票 legacy 豁免', a.sent[0]?.o?.ok === true, true);
  }

  // 4 空 messages 400
  {
    const a = mkDeps({ readBody: async () => ({ key: 'private:1', messages: ['  '] }) });
    await createSentAckRoute(a.deps)(post(), URL);
    eq('空 messages 400', a.sent[0].o.error, 'key 和 messages 不能为空');
  }

  // 5 正常路径：记账副作用齐全
  {
    const a = mkDeps();
    await createSentAckRoute(a.deps)(post(), URL);
    eq('ok', a.sent[0].o.ok, true);
    eq('recorded 1', a.sent[0].o.recorded, 1);
    eq('落账调用', a.calls.recorded, [['一句回流']]);
    ok('lastAiReplyAt 刷新', a.st.lastAiReplyAt > 0);
    eq('noActionCount 归零', a.st.wakeConfig.noActionCount, 0);
    eq('成功打点', a.calls.serve, 1);
    eq('noteSelfSpeech', a.calls.speech, 1);
    eq('noteSelfPresence', a.calls.presence, 1);
    eq('活动日志', a.calls.activity.length, 1);
    eq('落盘 ≥1', a.calls.saved >= 1, true);
  }

  // 6 多条消息全量记账
  {
    const a = mkDeps({ readBody: async () => ({ key: 'group:<group-id>', messages: ['一', '二', '三'] }) });
    await createSentAckRoute(a.deps)(post(), URL);
    eq('recorded 3', a.sent[0].o.recorded, 3);
    eq('落账三条', a.calls.recorded, [['一', '二', '三']]);
  }

  // 7 重复回执：不落账、不重复打档位成功点，但活跃状态照常刷新
  {
    resetSelfSentDedupe();
    const LINE = '一句回流的完整内容长度足够参与去重';
    noteSelfSent('private:<qq-id>', LINE);
    const a = mkDeps({ readBody: async () => ({ key: 'private:<qq-id>', messages: [LINE] }) });
    await createSentAckRoute(a.deps)(post(), URL);
    eq('重复回执 recorded 0', a.sent[0].o.recorded, 0);
    eq('重复回执 skipped 1', a.sent[0].o.skipped, 1);
    eq('不落账调用', a.calls.recorded, []);
    eq('不重复打档位成功点', a.calls.serve, 0);
    eq('活跃在场标记', a.calls.speech, 1);
    eq('在场presence', a.calls.presence, 1);
    ok('lastAiReplyAt 仍刷新', a.st.lastAiReplyAt > 0);
    ok('活动日志记重复回执', /重复回执/.test(a.calls.activity.join(' ')));
  }

  // 8 指纹口径对齐：含已知令牌的长消息，脱敏+截断后两侧指纹一致，判为已记
  {
    resetSelfSentDedupe();
    const redactStub = (t) => String(t).replace(/TOK/g, '***');
    const long = 'A'.repeat(180) + 'TOK' + 'B'.repeat(180);
    // 模拟桥接自记侧：存的是脱敏+截断后的指纹串
    noteSelfSent('private:1', redactStub(long).slice(0, 200));
    const a = mkDeps({
      readBody: async () => ({ key: 'private:1', messages: [long] }),
      redactKnownTokensOnly: redactStub,
    });
    await createSentAckRoute(a.deps)(post(), URL);
    eq('长串含令牌判重 skipped', a.sent[0].o.skipped, 1);
    eq('长串含令牌不落账', a.calls.recorded, []);
  }
}

await run();
console.log(`\n${pass} 通过 / ${fail} 失败`);
if (fail) { for (const f of fails) console.log('  ✖ ' + f); process.exit(1); }
