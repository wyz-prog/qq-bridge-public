// 微型搬运工厂批量直测（第 17 批）：10 个单函数模块。
import assert from 'node:assert/strict';
import EventEmitter from 'node:events';
import nodePath from 'node:path';

import { createSanitizeToolArgs } from '../src/bridge-sanitize-tool-args.js';
import { createAuditAndSend } from '../src/bridge-audit-and-send.js';
import { createResidentRulesActive } from '../src/bridge-resident-rules-active.js';
import { createLiveCreditOf } from '../src/bridge-live-credit-of.js';
import { createResolveFilePathForOperator } from '../src/bridge-resolve-file-path-for-operator.js';
import { createNotePendingWakeV2 } from '../src/bridge-note-pending-wake-v2.js';
import { createProbeDshPort } from '../src/bridge-probe-dsh-port.js';
import { createEnterActive } from '../src/bridge-enter-active.js';
import { createBuildDiaryNightPrompt } from '../src/bridge-build-diary-night-prompt.js';
import { createBuildAffinityNudgeLine } from '../src/bridge-build-affinity-nudge-line.js';

let n = 0;
const ok = (m) => { n += 1; console.log(`  ✓ ${m}`); };

// 1) sanitizeToolArgs
{
  const f = createSanitizeToolArgs({
    truncateText: (t, max) => t.slice(0, max),
    redactSensitive: (v) => (typeof v === 'object' && v && 'token' in v ? { ...v, token: '***' } : v),
  });
  assert.equal(f(undefined), null);
  assert.equal(f(null), null);
  assert.equal(f({ a: 1 }), '{"a":1}');
  assert.equal(f('{"a":1}'), '{"a":1}', 'JSON 字符串会被解析再序列化');
  assert.equal(f({ token: 'abc' }), '{"token":"***"}');
  assert.equal(f('not json'), '"not json"', '解析不了的字符串当值处理');
  assert.equal(f('"{\\"token\\":\\"abc\\"}"'), '{"token":"***"}', '双层转义也能拆开脱敏');
  const deep = JSON.stringify(JSON.stringify(JSON.stringify('{"token":"x"}')));
  assert.equal(f(deep), '{"token":"***"}', '三层引号也能一层层拆到对象');
  const big = f({ s: 'z'.repeat(3000) });
  assert.equal(big.endsWith('…(truncated)'), true, '超 2000 字截断并打标');
  assert.ok(big.length <= 2000 + 12);
  const circ = {};
  circ.self = circ;
  const cyc = f(circ);
  assert.equal(cyc, '[object Object]', '循环引用退化成 String');
  ok('sanitizeToolArgs：null 直返、逐层拆 JSON、脱敏、2000 字截断、循环引用兜底');
}

// 2) auditAndSend
{
  const logs = [];
  const acts = [];
  const notified = [];
  const sent = [];
  const mk = (guard, cleaner) => createAuditAndSend({
    sanitizeOutbound: cleaner,
    log: (m) => logs.push(m),
    describeHits: (hits) => (hits || []).join(','),
    outboundOptions: () => guard,
    shouldAuditKey: (k) => k !== 'private:skip',
    notifyOwnerOutboundBlocked: async (k, hits) => { notified.push({ k, hits }); },
    sendToQQ: async (k, t) => { sent.push({ k, t }); },
    appendActivity: (m) => acts.push(m),
  });
  const pass = mk({ enabled: true }, (t) => ({ blocked: false, text: t }));
  assert.equal(await pass('group:1', 'hi'), true);
  assert.deepEqual(sent[0], { k: 'group:1', t: 'hi' });
  const blocked = mk({ enabled: true }, () => ({ blocked: true, hits: ['手机号', '身份证'] }));
  assert.equal(await blocked('group:2', 'x'), false);
  assert.match(logs[0], /回复被拦下（净化后仍疑似敏感）\(group:2\)：手机号,身份证/);
  assert.match(acts[0], /group:2 agent 回复净化后仍疑似敏感，未发送/);
  assert.deepEqual(notified[0], { k: 'group:2', hits: ['手机号', '身份证'] });
  assert.equal(sent.length, 1, '拦下的不能发出去');
  const off = mk({ enabled: false }, () => { throw new Error('没开就别净化'); });
  assert.equal(await off('group:3', 'y'), true);
  const skipKey = mk({ enabled: true }, () => { throw new Error('这个 key 不该审'); });
  assert.equal(await skipKey('private:skip', 'z'), true);
  const noHits = mk({ enabled: true }, () => ({ blocked: true }));
  await noHits('group:4', 'w');
  assert.match(logs[1], /未识别/, '没 hits 就打未识别');
  ok('auditAndSend：开关/key 白名单、拦下不发+记账+通知主人');
}

// 3) residentRulesActive
{
  const cfg = { socialV2: { wake: { residentRules: true } } };
  const files = {};
  const probe = { at: 0, value: false, mtime: 0 };
  const mk = (o = {}) => createResidentRulesActive({
    path: nodePath,
    fs: {
      statSync: (p) => { if (o.missing) throw new Error('ENOENT'); return { mtimeMs: files.mtime ?? 100 }; },
      readFileSync: () => (o.noMarker ? 'nothing' : 'x RESIDENT_MARKER y'),
    },
    RESIDENT_RULES_MARKER: 'RESIDENT_MARKER',
    cfg: o.cfg ?? cfg,
    getResidentRulesProbe: () => probe,
    setResidentRulesProbe: (v) => Object.assign(probe, v),
    ROOT: 'D:/qq-bridge',
  });
  assert.equal(mk()({ presetBootAt: 200 }), true, 'probe 读到标记且 preset 比 mtime 新');
  assert.equal(probe.mtime, 100);
  assert.equal(mk()({ presetBootAt: 50 }), false, 'preset 比补丁旧 = 规则没进这次启动');
  assert.equal(mk()({ presetBootAt: undefined }), false, '没有 presetBootAt 就当没生效');
  probe.at = Date.now();
  assert.equal(mk()({ presetBootAt: 0 }), false, '60s 内直接用缓存');
  const offCfg = mk({ cfg: { socialV2: { wake: { residentRules: false } } } });
  assert.equal(offCfg({ presetBootAt: 999 }), false, '开关关掉直接 false');
  probe.at = 0;
  const noMarker = mk({ noMarker: true });
  assert.equal(noMarker({ presetBootAt: 999 }), false, '补丁里没标记 = 没生效');
  assert.equal(probe.value, false);
  probe.at = 0;
  const missing = mk({ missing: true });
  assert.equal(missing({ presetBootAt: 999 }), false, '补丁文件不存在 = 没生效');
  assert.equal(probe.mtime, 0);
  ok('residentRulesActive：开关、60s 缓存、标记比对、presetBootAt 新鲜度');
}

// 4) liveCreditOf
{
  const mk = (o = {}) => createLiveCreditOf({
    readDumateCredits: o.dumate ?? (() => null),
    quotaMonitorState: o.state ?? { tiers: {} },
  });
  const dm = mk({ dumate: () => ({ balance: 123, live: true, at: 1 }) });
  assert.deepEqual(dm('dumate'), { balance: 123, live: true, at: 1 }, '搭子插件优先');
  const dmNull = mk({ dumate: () => null, state: { tiers: { 'dumate/m': { balance: 9, balanceLive: true } } } });
  assert.equal(dmNull('dumate').balance, 9, '插件没数就退回台账');
  const now = Date.now();
  const st = {
    tiers: {
      'p/fresh': { balance: 10, balanceCacheAt: now - 1000 },
      'p/stale': { balance: 20, balanceCacheAt: now - 7 * 3600_000 },
      'p/live': { balance: 30, balanceLive: true, at: 5, balanceExpireAt: 'E', balanceBatches: [{ id: 1 }] },
      'q/other': { balance: 99, balanceLive: true },
      'p/nan': { balance: 'x', balanceLive: true },
      'p/noat': { balance: 40 },
    },
  };
  const f = mk({ state: st });
  const best = f('p');
  assert.equal(best.balance, 30, '实时值压过缓存值');
  assert.equal(best.expireAt, 'E');
  assert.deepEqual(best.batches, [{ id: 1 }]);
  const staleOnly = mk({ state: { tiers: { 'p/stale': { balance: 20, balanceCacheAt: now - 7 * 3600_000 } } } });
  assert.equal(staleOnly('p'), null, '超过 6 小时的缓存不当实时');
  const twoLive = mk({ state: { tiers: { 'p/a': { balance: 1, balanceLive: true, at: 5 }, 'p/b': { balance: 2, balanceLive: true, at: 9 } } } });
  assert.equal(twoLive('p').balance, 2, '都是实时就取更新的');
  const noBatches = mk({ state: { tiers: { 'p/a': { balance: 1, balanceLive: true, balanceBatches: 'nope' } } } });
  assert.equal(noBatches('p').batches, null, '批量结构不对按 null');
  assert.equal(mk({ state: { tiers: [] } })('p'), null, '没有 tiers 也返回 null');
  ok('liveCreditOf：搭子优先、实时压缓存、6 小时过期、最新的赢');
}

// 5) resolveFilePathForOperator
{
  const exists = new Set(['C:\\ok\\a.png', '/home/user/a.png']);
  const fc = { dir: 'C:\\lib', maxBytes: 1000, allowExt: ['.png'] };
  const mk = (o = {}) => createResolveFilePathForOperator({
    path: nodePath,
    normalizeLocalFilePath: (p) => p.replace(/^~/, '/home/user').replace(/^file:\/\//i, ''),
    fs: { existsSync: (p) => exists.has(p) },
    fileLibraryLookup: (cfg, raw) => {
      if (o.libThrows) throw new Error('库炸了');
      if (cfg.dir === 'C:\\lib' && raw === 'a.png') return 'C:\\lib\\a.png';
      if (cfg.dir === process.cwd() && raw === 'b.png') return 'C:\\cwd\\b.png';
      return null;
    },
    fileCfg: () => fc,
  });
  const f = mk();
  assert.throws(() => f('  '), /缺少文件路径/);
  assert.throws(() => f('base64://xx'), /不接受 base64/);
  assert.throws(() => f('https://x/y.png'), /不接受 base64/);
  assert.throws(() => f('data:image/png;base64,aa'), /不接受 base64/);
  assert.deepEqual(f('C:\\ok\\a.png'), { path: 'C:\\ok\\a.png', via: 'absolute', resolvedFrom: 'C:\\ok\\a.png' });
  assert.throws(() => f('C:\\no\\missing.png'), /找不到文件：missing\.png/);
  assert.deepEqual(f('file://C:\\ok\\a.png'), { path: 'C:\\ok\\a.png', via: 'absolute', resolvedFrom: 'file://C:\\ok\\a.png' }, 'file:// 也算绝对路径');
  assert.deepEqual(f('~/a.png').path, '/home/user/a.png', '~ 走归一化');
  assert.deepEqual(f('a.png'), { path: 'C:\\lib\\a.png', via: 'file-dir-safe', resolvedFrom: 'a.png' });
  assert.deepEqual(f('b.png'), { path: 'C:\\cwd\\b.png', via: 'cwd', resolvedFrom: 'b.png' });
  assert.throws(() => f('nope.png'), /找不到文件「nope\.png」（文件库与当前目录都没有）/);
  ok('resolveFilePathForOperator：空/远程拒绝、绝对/file:///~、库→cwd→报错三级');
}

// 6) notePendingWakeV2
{
  const logs = [];
  const enq = [];
  const armed = [];
  const store = new Map();
  const f = createNotePendingWakeV2({
    pendingWakeLogState: store,
    log: (m) => logs.push(m),
    enqueuePendingWakeReasonV2: (st, reason, seq) => enq.push({ st, reason, seq }),
    armPendingWakeDrainV2: (k, st) => armed.push({ k, st }),
    busyReasonV2: () => 'in_turn',
    PENDING_WAKE_LOG_WINDOW_MS: 60000,
  });
  const st = {};
  f('group:1', st, 'message', 1);
  assert.equal(enq.length, 1);
  assert.equal(armed.length, 1, '每次暂存都要挂/复核排水定时器');
  assert.match(logs[0], /会话繁忙，暂存唤醒原因 group:1（message@seq1，原因=in_turn）/);
  f('group:1', st, 'poke', 2);
  assert.equal(logs.length, 1, '窗口内第二条不打日志');
  assert.equal(store.get('group:1').count, 2);
  assert.deepEqual([...store.get('group:1').reasons], ['message', 'poke']);
  // 窗口过期后补一条汇总
  store.get('group:1').at = Date.now() - 120000;
  f('group:1', st, 'wake', 3);
  assert.equal(logs.length, 3);
  assert.match(logs[1], /会话繁忙，期间共暂存 2 条唤醒原因 group:1（message\/poke）/);
  assert.equal(store.get('group:1').count, 1, '汇总后重新计数');
  // 窗口过期但只暂存过 1 条：不打汇总
  store.set('group:2', { at: Date.now() - 120000, count: 1, reasons: new Set(['a']) });
  f('group:2', st, 'b', 4);
  assert.equal(logs.length, 4, 'count=1 不刷汇总');
  ok('notePendingWakeV2：每条都挂排水定时器、窗口内合并计数、窗口外补汇总');
}

// 7) probeDshPort
{
  const mkHttp = (behavior) => ({
    request: (opt, cb) => {
      const req = new EventEmitter();
      req.destroy = () => { req.destroyed = true; };
      req.end = () => {
        if (behavior.kind === 'alive') {
          const res = new EventEmitter();
          res.statusCode = 200;
          res.resume = () => { res.resumed = true; };
          cb(res);
        } else if (behavior.kind === 'timeout') {
          setTimeout(() => req.emit('timeout'), 0);
        } else {
          setTimeout(() => { const e = new Error('boom'); e.code = behavior.code; req.emit('error', e); }, 0);
        }
      };
      req.__opt = opt;
      return req;
    },
  });
  const mk = (api, behavior) => createProbeDshPort({ DSH_PORT_PROBE_MS: 500, api, http: mkHttp(behavior) });
  assert.deepEqual(await mk({ baseUrl: '::bad::' }, { kind: 'alive' })(), { kind: 'closed', detail: 'baseUrl 不可解析' });
  assert.deepEqual(await mk({ baseUrl: 'http://127.0.0.1:3001' }, { kind: 'alive' })(), { kind: 'alive', detail: 'HTTP 200' });
  assert.deepEqual(await mk({ baseUrl: 'http://127.0.0.1:3001' }, { kind: 'timeout' })(), { kind: 'silent', detail: 'TCP 已连上，但 500ms 内无 HTTP 响应' });
  for (const code of ['ECONNREFUSED', 'ECONNRESET', 'EHOSTUNREACH', 'ENOTFOUND']) {
    const r = await mk({ baseUrl: 'http://127.0.0.1:3001' }, { kind: 'error', code })();
    assert.deepEqual(r, { kind: 'closed', detail: code });
  }
  assert.deepEqual(await mk({ baseUrl: 'http://127.0.0.1:3001' }, { kind: 'error', code: 'EPIPE' })(), { kind: 'silent', detail: 'EPIPE' });
  const noCode = await mk({ baseUrl: 'http://127.0.0.1:3001' }, { kind: 'error', code: '' })();
  assert.equal(noCode.kind, 'silent');
  assert.equal(noCode.detail, 'boom', '没 code 就用 message');
  const dflt = await mk({}, { kind: 'alive' })();
  assert.equal(dflt.kind, 'alive', 'baseUrl 缺省也能跑');
  ok('probeDshPort：不可解析/存活/超时/四类拒绝码/其它错');
}

// 8) enterActive
{
  const mk = (cfg, rand = (a, b) => a) => createEnterActive({ randInt: rand, socialState: () => st, cfg });
  const st = {};
  const f = mk({ social: { activeCheckMinMs: 1000, activeCheckMaxMs: 2000, activeDurationMinMs: 5000, activeDurationMaxMs: 9000 } }, (a, b) => b);
  f('group:1');
  assert.equal(st.phase, 'active');
  assert.ok(st.lastCheckAt > 0);
  assert.equal(st.nextCheckAt - st.lastCheckAt, 2000, '检查间隔取上界');
  assert.equal(st.activeDeadlineAt - st.activeEnteredAt, 9000, '群聊有最长活跃时长');
  assert.equal(st.probeDeadline, 0);
  assert.equal(st.activeExitAt, 0);
  f('private:1');
  assert.equal(st.activeDeadlineAt, 0, '私聊不退场');
  f('weird:9');
  assert.equal(st.activeDeadlineAt, 0, '未知场所键不退场');
  const off = createEnterActive({
    randInt: (a) => a,
    socialState: () => st,
    cfg: { social: { activeDurationEnabled: false } },
  });
  off('group:2');
  assert.equal(st.activeDeadlineAt, 0, '总开关关掉就没有截止');
  const dflt = createEnterActive({ randInt: (a) => a, socialState: () => st, cfg: {} });
  dflt('group:3');
  assert.equal(st.nextCheckAt - st.lastCheckAt, 20000, '默认检查 20s');
  assert.equal(st.activeDeadlineAt - st.activeEnteredAt, 15 * 60 * 1000, '默认活跃 15min');
  ok('enterActive：阶段/检查间隔/群聊截止/私聊无截止');
}

// 9) buildDiaryNightPrompt
{
  const mk = (material) => createBuildDiaryNightPrompt({
    diaryTodaySH: () => '2026-12-18',
    buildDayMaterial: (day) => { if (day === 'BOOM') throw new Error('日档炸'); return material; },
    redactKnownTokensOnly: (s) => s.replace(/tk=[^ ]+/g, 'tk=***'),
  });
  const t = mk('[M1] speaker=对方 今天好累')();
  assert.match(t, /睡前·把今天的日记写完/);
  assert.match(t, /一本日记/);
  assert.match(t, /200–500 字/);
  assert.match(t, /\[M1\] speaker=对方 今天好累/);
  assert.match(t, /这一轮不要发 QQ 消息/);
  const empty = mk('')();
  assert.match(empty, /桥接这边没落下聊天日档/);
  assert.match(empty, /qq_day_timeline/);
  const redacted = mk('tk=abcdef')();
  assert.match(redacted, /tk=\*\*\*/, '素材要先脱敏');
  assert.throws(() => mk('x')('k', 'BOOM'), /日档炸/, '日档炸了要现形，不静默');
  ok('buildDiaryNightPrompt：日记口径、素材注入、无素材兜底、脱敏');
}

// 10) buildAffinityNudgeLine
{
  const logs = [];
  const mk = (o = {}) => createBuildAffinityNudgeLine({
    resolveAffinityConfig: () => o.acfg ?? { enabled: true },
    pickRoastProbe: () => o.roast ?? null,
    buildGrudgeNudge: (arg) => (o.nudge === undefined ? `记仇:${arg.sender}:${arg.score}` : o.nudge),
    log: (m) => logs.push(m),
    cfg: o.cfg ?? {},
    affinityStore: { displayOf: () => o.score ?? 30 },
  });
  const recent = [{ sender: '老王', text: '哼', time: 1 }];
  assert.equal(mk({ acfg: { enabled: false } })('group:1', { recentMessages: recent }), '', '好感功能关掉就空');
  assert.equal(mk({ roast: { why: 'x' } })('group:1', { recentMessages: recent }), '', '烤问接管时不重复注入');
  assert.equal(mk()('group:1', { recentMessages: recent }), '记仇:老王:30');
  assert.match(logs[0], /\[好感\] group:1 「老王」好感 30，注入记仇提示 8 字/);
  assert.equal(mk()('group:1', { recentMessages: [] }), '', '没别人说话就不提');
  assert.equal(mk()('group:1', { recentMessages: [{ isSelf: true, sender: '我' }] }), '', '自己说的不算');
  assert.equal(mk()('group:1', {}), '', 'recentMessages 缺失当空');
  assert.equal(mk({ nudge: '' })('group:1', { recentMessages: recent }), '', '没生成提示就不打日志');
  assert.equal(logs.length, 1);
  const roastOff = mk({ cfg: { socialV2: { roast: { enabled: false } } } });
  assert.equal(roastOff('group:1', { recentMessages: recent }), '记仇:老王:30', '烤问关了照常记仇');
  ok('buildAffinityNudgeLine：开关/烤问让位/取最后一个别人说的话');
}

console.log(`\n${n} 条全绿`);