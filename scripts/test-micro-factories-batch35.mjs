// batch35：控制台端点 + 生活注入 + 视频/识图选档的「桩依赖 + 真跑」直测。
// 目标：console-routes-restart / identity-guard / console-routes-whitelist / life-slice /
//       home-life / console-routes-social-state / daily-digest / console-routes-test-send /
//       bridge-video-gif-modal / bridge-vision-tier-picker
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { buildRestartAudit, createRestartRoute } from '../src/console-routes/console-routes-restart.js';
import { parseIdentity, conversationKey } from '../src/identity/identity-guard.js';
import { createWhitelistRoutes } from '../src/console-routes/console-routes-whitelist.js';
import { buildLifeSlice } from '../src/life/life-slice.js';
import { buildHomeLifeBlock, worldDir, resetHomeLifeCache } from '../src/home-life.js';
import { createStateRoutes } from '../src/console-routes/console-routes-social-state.js';
import { dayOf, normalizeDay, readDigestDays, appendDigest, digestFile, DIGEST_MAX_CHARS } from '../src/daily-digest.js';
import { createTestSendRoutes } from '../src/console-routes/console-routes-test-send.js';
import { createGenerateVideoGifViaModal } from '../src/bridge-video-gif-modal.js';
import { createPickVisionTier } from '../src/bridge-vision-tier-picker.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'batch35-'));
let n = 0;
const ok = (msg) => { n += 1; console.log(`  ✓ ${msg}`); };

// ── 1. console-routes-restart：重启审计与收尾 ────────────────────
{
  const audit = buildRestartAudit({
    socket: { remoteAddress: '127.0.0.1', remotePort: 51234 },
    headers: {
      'x-restart-source': 'agent',
      'x-restart-reason': encodeURIComponent('改完配置重启'),
      'x-restart-session': encodeURIComponent('s-1'),
      'user-agent': 'node-test',
    },
  });
  assert.equal(audit.ip, '127.0.0.1');
  assert.equal(audit.port, 51234);
  assert.equal(audit.source, 'agent');
  assert.equal(audit.reason, '改完配置重启', '中文原因要解回可读文本');
  assert.equal(audit.session, 's-1');
  assert.equal(audit.ua, 'node-test');
  const bare = buildRestartAudit({ headers: {} });
  assert.equal(bare.source, 'unknown', '没带头就记 unknown，便于事后归因');
  assert.equal(bare.reason, '');
  assert.equal(bare.session, '');
  const bad = buildRestartAudit({ headers: { 'x-restart-reason': '%E4%B8', 'x-restart-session': '%' } });
  assert.equal(bad.reason, '%E4%B8', '解不开就原样截断，不抛');
  assert.equal(bad.session, '%');

  const realSetTimeout = globalThis.setTimeout;
  const realExit = process.exit;
  const calls = [];
  const stateDir = path.join(tmp, 'restart');
  fs.mkdirSync(stateDir, { recursive: true });
  const route = createRestartRoute({
    sendJson: (json) => calls.push(['json', json]),
    log: (...a) => calls.push(['log', a.join(' ')]),
    stateDir,
    saveState: () => calls.push(['saveState']),
    saveSocialV2State: () => calls.push(['saveSocial']),
    disposeAllSync: () => ({ errors: [{ name: 'x', error: 'y' }] }),
    releaseLock: () => calls.push(['release']),
  });
  try {
    assert.equal(await route({ req: { method: 'GET', headers: {} }, url: { pathname: '/api/restart' } }), false, 'GET 不处理');
    assert.equal(await route({ req: { method: 'POST', headers: {} }, url: { pathname: '/api/other' } }), false, '别的路径不处理');

    let timer = null;
    globalThis.setTimeout = (fn, ms) => { timer = { fn, ms }; return 1; };
    const handled = await route({ req: { method: 'POST', socket: {}, headers: {} }, url: { pathname: '/api/restart' } });
    assert.equal(handled, true);
    assert.equal(timer.ms, 150, '150ms 就够响应送达，端口空窗越短越好');
    const auditLine = fs.readFileSync(path.join(stateDir, 'restart-audit.jsonl'), 'utf8').trim();
    assert.equal(JSON.parse(auditLine).source, 'unknown');
    assert.match(calls.map((c) => c[1]).join('\n'), /⚠️ 无来源头/);
    assert.deepEqual(calls.find((c) => c[0] === 'json')[1].ok, true);

    process.exit = (code) => { calls.push(['exit', code]); };
    timer.fn();
    const names = calls.map((c) => c[0]).filter((x) => x !== 'log');
    assert.deepEqual(names.slice(-4), ['saveState', 'saveSocial', 'release', 'exit'], '退出前必须落盘 + 清资源 + 放锁');
    assert.match(calls.filter((c) => c[0] === 'log').map((c) => c[1]).join('\n'), /重启前清理有错误/);

    const bad = createRestartRoute({
      sendJson: () => {},
      log: () => {},
      stateDir: path.join(tmp, 'no-such-dir'),
      saveState: () => { throw new Error('存不下'); },
      saveSocialV2State: () => { throw new Error('也存不下'); },
      disposeAllSync: () => { throw new Error('清不动'); },
      releaseLock: () => {},
    });
    globalThis.setTimeout = (fn) => { timer = { fn }; return 1; };
    await bad({ req: { method: 'POST', socket: {}, headers: {} }, url: { pathname: '/api/restart' } });
    timer.fn();
    assert.ok(true, '收尾全炸也不能卡住退出');
  } finally {
    globalThis.setTimeout = realSetTimeout;
    process.exit = realExit;
  }
  ok('console-routes-restart：审计解码头/BOM 容错、未知来源告警、退出前落盘清资源放锁、收尾异常不阻断');
}

// ── 2. identity-guard：身份结构化校验 ──────────────────────────
{
  const good = parseIdentity({
    channel: 'qq', accountId: '1001', conversationId: '2002', speakerId: 'qq:1001',
    speakerName: '小吉', conversationName: '一群', platformMessageId: 'm1',
    conversationType: 'group', mentionIds: ['qq:1001'],
  });
  assert.equal(good.channel, 'qq');
  assert.deepEqual(good.mentionIds, ['qq:1001']);
  assert.equal(conversationKey(good), JSON.stringify(['qq', '1001', 'group', '2002']));
  assert.equal(conversationKey({ channel: 'qq', accountId: '1', conversationId: '2' }), JSON.stringify(['qq', '1', 'private', '2']), '没写类型默认私聊');

  assert.throws(() => parseIdentity(null), /invalid identity/);
  assert.throws(() => parseIdentity([]), /invalid identity/);
  assert.throws(() => parseIdentity({}), /invalid channel/);
  assert.throws(() => parseIdentity({ channel: 'qq', accountId: '1', conversationId: '2', speakerId: 'x' }), /invalid speakerId namespace/);
  assert.throws(() => parseIdentity({ channel: 'qq', accountId: '1', conversationId: '2', speakerId: 'qq:' }), /invalid speakerId namespace/);
  assert.throws(() => parseIdentity({ channel: 'QQ', accountId: '1', conversationId: '2', speakerId: 'QQ:1' }), /invalid channel/);
  assert.throws(() => parseIdentity({ channel: 'qq', accountId: '1\u0000', conversationId: '2', speakerId: 'qq:1' }), /invalid accountId/, '控制字符一律拒');
  assert.throws(() => parseIdentity({ channel: 'qq', accountId: '1', conversationId: '2', speakerId: 'qq:1', conversationType: 'channel' }), /invalid conversationType/);
  assert.throws(() => parseIdentity({ channel: 'qq', accountId: '1', conversationId: '2', speakerId: 'qq:1', mentionIds: ['1'] }), /invalid mentionIds/);
  assert.throws(() => parseIdentity({ channel: 'qq', accountId: '1', conversationId: '2', speakerId: 'qq:1', mentionIds: Array(65).fill('qq:1') }), /invalid mentionIds/);
  ok('identity-guard：四个必填字段校验、speakerId 必须带命名空间、可选字段白名单、非法一律抛');
}

// ── 3. console-routes-whitelist：白名单读写 ────────────────────
{
  const dir = path.join(tmp, 'wl');
  fs.mkdirSync(dir, { recursive: true });
  const configFile = path.join(dir, 'config.json');
  fs.writeFileSync(configFile, JSON.stringify({ allow: { private: [1], groups: [] }, deny: { private: [], groups: [2] }, other: 'keep' }), 'utf8');
  const mk = (o = {}) => {
    const sent = [];
    const logs = [];
    let reconciled = 0;
    const cfg = { allow: { private: [1], groups: [] }, deny: { private: [], groups: [2] }, ownerQQ: 9, ...(o.cfg ?? {}) };
    const handler = createWhitelistRoutes({
      sendJson: (json, status) => sent.push([json, status]),
      readBody: async () => o.body ?? {},
      cfg,
      ROOT: dir,
      path,
      readConfigObject: o.readConfig ?? ((f) => JSON.parse(fs.readFileSync(f, 'utf8'))),
      normalizeOwnerQQ: (v) => { if (v === 'bad') throw new Error('ownerQQ 必须是数字'); return v === '' ? null : Number(v); },
      atomicWriteJson: (f, data) => fs.writeFileSync(f, JSON.stringify(data), 'utf8'),
      reconcileSessionPolicies: () => { reconciled += 1; },
      log: (m) => logs.push(m),
    });
    return { handler, sent, logs, cfg, get reconciled() { return reconciled; } };
  };

  const a = mk();
  assert.equal(a.handler({ req: { method: 'GET' }, url: { pathname: '/api/other' } }), false, '别的路径不处理');
  assert.equal(a.handler({ req: { method: 'GET' }, url: { pathname: '/api/whitelist' } }), true);
  assert.deepEqual(a.sent[0][0], { allow: { private: [1], groups: [] }, deny: { private: [], groups: [2] }, ownerQQ: 9 });

  const b = mk({ body: { allow: { private: [' 7 ', 7, 'x', 8], groups: [3] }, deny: { groups: ['4'] }, ownerQQ: '5' } });
  assert.equal(await b.handler({ req: { method: 'POST' }, url: { pathname: '/api/whitelist' } }), true);
  const saved = JSON.parse(fs.readFileSync(configFile, 'utf8'));
  assert.deepEqual(saved.allow.private, [7, 8], '去重 + 剔掉非数字');
  assert.deepEqual(saved.deny.private, [], '没给的字段沿用文件里的');
  assert.equal(saved.ownerQQ, 5);
  assert.equal(saved.other, 'keep', '其它配置一个字不动');
  assert.equal(b.cfg.ownerQQ, 5, '内存配置立刻跟上，不用重启');
  assert.equal(b.reconciled, 1);
  assert.match(b.logs[0], /白名单已更新（群: 3，私聊: 7,8，管理员: 5）/);

  const c = mk({ body: { ownerQQ: 'bad' } });
  await c.handler({ req: { method: 'POST' }, url: { pathname: '/api/whitelist' } });
  assert.deepEqual(c.sent[0], [{ ok: false, error: 'ownerQQ 必须是数字' }, 400], '非法管理员号拒绝写入');

  const d = mk({ body: { ownerQQ: '' } });
  await d.handler({ req: { method: 'POST' }, url: { pathname: '/api/whitelist' } });
  assert.equal(JSON.parse(fs.readFileSync(configFile, 'utf8')).ownerQQ, null, '空值 = 清除管理员');

  assert.equal(mk().handler({ req: { method: 'PUT' }, url: { pathname: '/api/whitelist' } }), false, 'PUT 不处理');

  const broken = mk({ readConfig: () => { throw new Error('config.json 坏了'); } });
  await assert.rejects(broken.handler({ req: { method: 'POST' }, url: { pathname: '/api/whitelist' } }), /config.json 坏了/, '配置损坏直接抛，绝不回写');
  ok('console-routes-whitelist：GET 原样返回、POST 归一化去重、非法管理员 400、空值清除、配置坏 fail-fast');
}

// ── 4. life-slice：她自己在过什么日子 ─────────────────────────
{
  const dir = path.join(tmp, 'life');
  fs.mkdirSync(path.join(dir, 'autonomous'), { recursive: true });
  assert.equal(buildLifeSlice({}), '', '没有 stateDir 直接不注入');

  const now = Date.parse('2026-12-18T12:00:00+08:00');
  assert.equal(buildLifeSlice({ stateDir: dir, now }), '', '三份文件都不存在就整段不注入');

  fs.writeFileSync(path.join(dir, 'autonomous', 'focus.json'), JSON.stringify({ title: '整理表情库', updatedAt: now - 10 * 60000, startedAt: now - 40 * 60000, expectedMs: 30 * 60000 }), 'utf8');
  fs.writeFileSync(path.join(dir, 'autonomous', 'episodic.jsonl'), [
    JSON.stringify({ ts: new Date(now - 3 * 3600000).toISOString(), action: 'write_playground', theme: '码字' }),
    JSON.stringify({ ts: new Date(now - 30 * 60000).toISOString(), action: 'screenshot' }),
    'not-json',
  ].join('\n'), 'utf8');
  fs.writeFileSync(path.join(dir, 'autonomous', 'arcs.json'), JSON.stringify({ arcs: [
    { title: '学做表情包', active: true, lastAt: now - 1000, days: 3, count: 5 },
    { title: '旧事', active: false, lastAt: now - 5000 },
    { title: '写小说', active: true, lastAt: now - 9000, days: 1, count: 2 },
  ] }), 'utf8');

  const out = buildLifeSlice({ stateDir: dir, now });
  assert.match(out, /【我自己过的日子（家里自主时段的真实记录，不是传说）】/);
  assert.match(out, /我这会儿：整理表情库（\d+:\d+ 起的，原打算做 30 分钟）。/);
  assert.match(out, /最近一次自己干的：30 分钟前（\d+:\d+）看了眼屏幕。/);
  assert.match(out, /连着在长的事：学做表情包（3 天 5 次）、写小说（1 天 2 次）。/);
  assert.doesNotMatch(out, /旧事/, '不活跃的弧线不注入');

  // 焦点过期（>6 小时）就不算「这会儿」
  fs.writeFileSync(path.join(dir, 'autonomous', 'focus.json'), JSON.stringify({ title: '很久以前的事', updatedAt: now - 7 * 3600000 }), 'utf8');
  assert.doesNotMatch(buildLifeSlice({ stateDir: dir, now }), /很久以前的事/);

  // 超 240 字要截断加省略号
  fs.writeFileSync(path.join(dir, 'autonomous', 'focus.json'), JSON.stringify({ title: '长'.repeat(300), updatedAt: now, startedAt: now }), 'utf8');
  const long = buildLifeSlice({ stateDir: dir, now });
  assert.ok([...long].length <= 241, '总长按 240 字收口');
  assert.match(long, /…$/);
  ok('life-slice：三份状态合成最多三行、焦点超 6 小时不算这会儿、非活跃弧线不注入、超长截断');
}

// ── 5. home-life：日记摘要注入 ────────────────────────────────
{
  const worldsRoot = path.join(tmp, 'worlds');
  const diaryDir = path.join(worldsRoot, 'default', 'diary');
  fs.mkdirSync(diaryDir, { recursive: true });
  process.env.QQBRIDGE_WORLDS_ROOT = worldsRoot;
  try {
    assert.equal(worldDir('default'), path.join(worldsRoot, 'default'));
    resetHomeLifeCache();
    assert.equal(buildHomeLifeBlock({}), '', '没有日记目录返回空串');

    fs.writeFileSync(path.join(diaryDir, '2026-12-17.md'), '# 昨天的标题\n昨天研究了表情包，还挺好玩。\n', 'utf8');
    fs.writeFileSync(path.join(diaryDir, '2026-12-18.md'), '# 今天的标题\n今天把桥接拆了一块，累但值。\n', 'utf8');
    fs.writeFileSync(path.join(diaryDir, 'readme.txt'), 'ignored', 'utf8');
    resetHomeLifeCache();
    const block = buildHomeLifeBlock({ days: 2, maxChars: 600 });
    assert.match(block, /【她写的日记（同一个我，家\/私聊\/群聊都在这一本）】最近 2 天，节选：/);
    assert.match(block, /· 12-18：今天把桥接拆了一块，累但值。/);
    assert.match(block, /· 12-17：昨天研究了表情包，还挺好玩。/);
    assert.doesNotMatch(block, /标题/, '标题行不进摘要');
    assert.doesNotMatch(block, /ignored/, '非日期文件不读');

    const again = buildHomeLifeBlock({ days: 2, maxChars: 600 });
    assert.equal(again, block, 'mtime 没变命中 5 分钟缓存');

    const onlyOne = buildHomeLifeBlock({ days: 1, maxChars: 600 });
    assert.match(onlyOne, /最近 1 天/);
    assert.doesNotMatch(onlyOne, /12-17/);

    // maxChars 最小夹到 120，正文更长时会截断并加省略号
    fs.writeFileSync(path.join(diaryDir, '2026-12-18.md'), `# 标题\n${'长'.repeat(300)}\n`, 'utf8');
    resetHomeLifeCache();
    const cut = buildHomeLifeBlock({ days: 2, maxChars: 12 });
    assert.match(cut, /…/, '超出 maxChars 的要带省略号');
    assert.ok(cut.length < 200, 'maxChars 最小 120，不会整段灌进 prompt');

    fs.writeFileSync(path.join(diaryDir, '2026-12-18.md'), '# 标题\n\n   \n', 'utf8');
    resetHomeLifeCache();
    const emptyOne = buildHomeLifeBlock({ days: 1 });
    assert.equal(emptyOne, '', '只有标题没有正文时返回空串');
    resetHomeLifeCache();
  } finally {
    delete process.env.QQBRIDGE_WORLDS_ROOT;
  }
  ok('home-life：只读日记目录、标题剔掉、按 mtime 缓存 5 分钟、days/maxChars 夹取、空正文不注入');
}

// ── 6. console-routes-social-state：状态与禁言查询 ──────────────
{
  const mk = (o = {}) => {
    const sent = [];
    const st = {
      wakeConfig: { enabled: true }, unread: [1, 2], recentMessages: [1], lastWakeReason: '被点名',
      lastAiReplyAt: 123, mute: o.mute ?? null,
    };
    const handler = createStateRoutes({
      sendJson: (json, status) => sent.push([json, status]),
      getSocialV2State: () => st,
      computeWakeSafetyV2: () => ({ level: 'ok' }),
      muteStatusText: () => '没禁言',
      tokenCanReadSession: () => o.tokenOk !== false,
      v2SessionAllowed: () => o.allowed !== false,
      v2ToolEnabled: (t) => !(o.disabled ?? []).includes(t),
      resolveEmotionConfig: () => ({ enabled: o.emotionOn !== false }),
      cfg: {},
      emotionStore: { snapshot: () => { if (o.emotionThrows) throw new Error('情绪存储坏了'); return { label: '平静', modes: {}, cause: '', emotions: {} }; } },
      emotionKeyOf: (k) => k,
      refreshGroupMuteV2: async () => { if (o.refreshThrows) throw new Error('QQ 侧查不到'); return o.mute ?? null; },
      now: () => 1000,
    });
    return { handler, sent };
  };

  assert.equal(await mk().handler({ req: { method: 'POST' }, url: { pathname: '/api/socialV2/state' } }), false, '方法不匹配不处理');
  assert.equal(await mk().handler({ req: { method: 'GET' }, url: { pathname: '/api/other' } }), false);

  const noKey = mk();
  await noKey.handler({ req: { method: 'GET', headers: {} }, url: { pathname: '/api/socialV2/state', searchParams: new URLSearchParams() } });
  assert.deepEqual(noKey.sent[0], [{ ok: false, error: 'key 不能为空' }, 400]);

  const badToken = mk({ tokenOk: false });
  await badToken.handler({ req: { method: 'GET', headers: { 'x-agent-token': 't' } }, url: { pathname: '/api/socialV2/state', searchParams: new URLSearchParams('key=g:1') } });
  assert.equal(badToken.sent[0][1], 403);

  const notAllowed = mk({ allowed: false });
  await notAllowed.handler({ req: { method: 'GET', headers: { 'x-agent-token': 't' } }, url: { pathname: '/api/socialV2/state', searchParams: new URLSearchParams('key=g:1') } });
  assert.match(notAllowed.sent[0][0].error, /目标不在当前模式允许范围内/);

  const toolOff = mk({ disabled: ['socialState'] });
  await toolOff.handler({ req: { method: 'GET', headers: { 'x-agent-token': 't' } }, url: { pathname: '/api/socialV2/state', searchParams: new URLSearchParams('key=g:1') } });
  assert.match(toolOff.sent[0][0].error, /工具未启用：qq_social_state/);

  const good = mk({ mute: { until: 2000 }, emotionOn: false });
  await good.handler({ req: { method: 'GET', headers: {} }, url: { pathname: '/api/socialV2/state', searchParams: new URLSearchParams('key=g:1') } });
  const payload = good.sent[0][0];
  assert.equal(payload.unreadCount, 2);
  assert.deepEqual(payload.mute, { until: 2000 }, '未到期的禁言要给出去');
  assert.equal(payload.emotion, null, '情绪关了就是 null');

  const expiredMute = mk({ mute: { until: 500 } });
  await expiredMute.handler({ req: { method: 'GET', headers: {} }, url: { pathname: '/api/socialV2/state', searchParams: new URLSearchParams('key=g:1') } });
  assert.equal(expiredMute.sent[0][0].mute, null, '过期的禁言不算');

  const emoBoom = mk({ emotionThrows: true });
  await emoBoom.handler({ req: { method: 'GET', headers: {} }, url: { pathname: '/api/socialV2/state', searchParams: new URLSearchParams('key=g:1') } });
  assert.equal(emoBoom.sent[0][0].emotion, null, '情绪存储坏了只回 null，不能让整个查询 500');
  assert.equal(emoBoom.sent[0][0].ok, true);

  const emo = mk();
  await emo.handler({ req: { method: 'GET', headers: {} }, url: { pathname: '/api/socialV2/state', searchParams: new URLSearchParams('key=g:1') } });
  assert.equal(emo.sent[0][0].emotion.label, '平静');

  const mute = mk({ mute: { until: 2000, scope: 'group' } });
  await mute.handler({ req: { method: 'GET', headers: {} }, url: { pathname: '/api/socialV2/mute-status', searchParams: new URLSearchParams('key=g:1') } });
  assert.equal(mute.sent[0][0].muted, true);
  assert.equal(mute.sent[0][0].scope, 'group');

  const muteFail = mk({ refreshThrows: true });
  await muteFail.handler({ req: { method: 'GET', headers: {} }, url: { pathname: '/api/socialV2/mute-status', searchParams: new URLSearchParams('key=g:1') } });
  assert.equal(muteFail.sent[0][0].muted, false, '查询失败回「没禁言/未知」，不报错');
  ok('console-routes-social-state：key/token/模式/工具四道校验、禁言到期判断、情绪异常只回 null、禁言查询吞错');
}

// ── 7. daily-digest：每日摘要落盘 ─────────────────────────────
{
  const file = path.join(tmp, 'digest', 'memory-digest.jsonl');
  assert.match(digestFile('default'), /memory-digest\.jsonl$/);
  assert.equal(dayOf(Date.parse('2026-12-18T23:30:00+08:00')), '2026-12-18');
  assert.equal(normalizeDay('2026-12-18'), '2026-12-18');
  assert.equal(normalizeDay(' 2026-01-01 '), '2026-01-01');
  assert.equal(normalizeDay('2026-02-30'), '', '日历上不存在要拒');
  assert.equal(normalizeDay('2026/12/18'), '');
  assert.equal(normalizeDay(''), '');
  assert.equal(DIGEST_MAX_CHARS, 1200);

  assert.deepEqual([...readDigestDays(file)], [], '文件不存在返回空集合');

  const r = appendDigest({ text: '今天拆了三块，累。', day: '2026-12-18', file, now: 1000 });
  assert.deepEqual(r, { ok: true, day: '2026-12-18', chars: 9 });
  assert.ok(fs.existsSync(file));
  assert.deepEqual([...readDigestDays(file)], ['2026-12-18']);

  // at 必须严格递增
  appendDigest({ text: '第二条', day: '2026-12-18', file, now: 1000 });
  const rows = fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(rows.length, 2);
  assert.ok(rows[1].at > rows[0].at, '同毫秒写入也要递增，否则读取侧会拿到旧那条');
  assert.equal(rows[0].turnId, 'day:2026-12-18');

  assert.ok(fs.existsSync(`${file}.bak-2026-12-18`), '写前留当天备份');

  // 空行/脏行跳过
  fs.appendFileSync(file, '\n{"turnId":"day:2026-12-17","text":"  "}\nnot-json\n', 'utf8');
  assert.equal(readDigestDays(file).has('2026-12-17'), false, '只有空白正文的行不算');

  assert.throws(() => appendDigest({ text: 'x', day: '2026-13-01', file }), /日期必须是 YYYY-MM-DD/);
  assert.throws(() => appendDigest({ text: '   ', day: '2026-12-18', file }), /摘要内容不能为空/);

  const long = appendDigest({ text: 'a'.repeat(2000), day: '2026-12-16', file, now: 5000 });
  assert.equal(long.chars, DIGEST_MAX_CHARS, '超长截到 1200 字');

  // 备份只留一份，不覆盖
  const bakBefore = fs.readFileSync(`${file}.bak-2026-12-18`, 'utf8');
  assert.equal(bakBefore.includes('a'.repeat(10)), false);
  ok('daily-digest：日期回读校验、at 严格递增、当天备份只留一份、空正文拒写、超长截断');
}

// ── 8. console-routes-test-send：控制台测试发送 ────────────────
{
  const mk = (o = {}) => {
    const sent = [];
    const logs = [];
    const recalls = [];
    const handler = createTestSendRoutes({
      sendJson: (json, status) => sent.push([json, status]),
      readBody: async () => o.body ?? {},
      cfg: {},
      STATE_DIR: tmp,
      cleanOutbound: () => (o.clean ?? { ok: true, text: '洗过的' }),
      guardEgress: () => (o.egress ?? { ok: true, text: '出口洗过' }),
      allowed: () => o.allowed !== false,
      modeAllowed: () => o.modeOk !== false,
      buildSdkOutSegments: (t) => [{ type: 'text', data: { text: t } }],
      redactKnownTokensOnly: (t) => t,
      openRecallWindow: (dir, arg) => recalls.push(arg),
      log: (m) => logs.push(m),
      getCurrentMode: () => o.mode ?? 'reserved2',
      getBot: () => (o.bot === undefined ? { sendPrivateMessage: async () => ({ message_id: 5, data: { message_id: 6 } }), sendGroupMessage: async () => ({ data: { messageId: 7 } }) } : o.bot),
    });
    return { handler, sent, recalls, logs };
  };
  const ctx = (body) => ({ req: { method: 'POST' }, url: { pathname: '/api/test-send' }, body });

  assert.equal(mk().handler({ req: { method: 'GET' }, url: { pathname: '/api/test-send' } }), false);

  const badId = mk({ body: { id: 'x', message: 'hi' } });
  const h1 = badId.handler(ctx());
  assert.equal(h1 instanceof Promise, true);
  await h1;
  assert.deepEqual(badId.sent[0], [{ ok: false, error: '目标 id 无效' }, 400]);

  const emptyMsg = mk({ body: { id: 1, message: '   ' } });
  await emptyMsg.handler(ctx());
  assert.deepEqual(emptyMsg.sent[0], [{ ok: false, error: '消息不能为空' }, 400]);

  const dirty = mk({ body: { id: 1, message: 'hi' }, clean: { ok: false, error: '含敏感词' } });
  await dirty.handler(ctx());
  assert.deepEqual(dirty.sent[0], [{ ok: false, error: '含敏感词' }, 403]);

  const egress = mk({ body: { id: 1, message: 'hi' }, egress: { ok: false, reason: '出口拦截' } });
  await egress.handler(ctx());
  assert.deepEqual(egress.sent[0], [{ ok: false, error: '出口检查拦截：出口拦截' }, 403], '测试发送也必须走统一出口检查');

  const notAllowed = mk({ body: { id: 1, message: 'hi' }, allowed: false });
  await notAllowed.handler(ctx());
  assert.match(notAllowed.sent[0][0].error, /目标不在白名单内/);

  const modeNo = mk({ body: { id: 1, message: 'hi' }, modeOk: false, mode: 'sleep' });
  await modeNo.handler(ctx());
  assert.match(modeNo.sent[0][0].error, /当前模式（sleep）不允许/);

  const privat = mk({ body: { kind: 'private', id: 9, message: 'hi' } });
  await privat.handler(ctx());
  assert.equal(privat.sent[0][0].ok, true);
  assert.equal(privat.sent[0][0].kind, 'private');
  assert.equal(privat.recalls[0].messageId, '5', '优先取 data.message_id');

  const dflt = mk({ body: { id: 9, message: 'hi' } });
  await dflt.handler(ctx());
  assert.equal(dflt.sent[0][0].kind, 'group', '不写 kind 时默认群聊（保持控制台原行为）');

  const group = mk({ body: { kind: 'group', id: 9, message: 'hi' } });
  await group.handler(ctx());
  assert.equal(group.sent[0][0].kind, 'group');
  assert.equal(group.recalls[0].messageId, '7', '兼容 messageId 写法');
  assert.match(group.logs[0], /控制台：测试发送 group:9 成功/);

  const boom = mk({ body: { kind: 'group', id: 9, message: 'hi' }, bot: { sendGroupMessage: async () => { throw new Error('网关 502'); } } });
  await boom.handler(ctx());
  assert.deepEqual(boom.sent[0], [{ ok: false, error: '发送失败: 网关 502' }, 500]);

  const noBot = mk({ body: { kind: 'group', id: 9, message: 'hi' }, bot: null });
  await noBot.handler(ctx());
  assert.equal(noBot.sent[0][1], 500, 'bot 为 null 直接 500，不加 503 分支（保持原行为）');
  ok('console-routes-test-send：四道闸顺序、私聊/群聊两条路、撤回窗记账、异常 500、bot 空也不特殊处理');
}

// ── 9. bridge-video-gif-modal：视频转 GIF ──────────────────────
{
  const realFetch = globalThis.fetch;
  const realSetTimeout = globalThis.setTimeout;
  const gdir = path.join(tmp, 'vid');
  fs.mkdirSync(gdir, { recursive: true });
  const mk = (o = {}) => {
    const store = new Map();
    const bumps = [];
    const logs = [];
    let pruned = 0;
    const fn = createGenerateVideoGifViaModal({
      STATE_DIR: gdir,
      log: (m) => logs.push(m),
      transcodeVideoToGif: async () => o.gif ?? { ok: true, buffer: Buffer.from('GIF89a'), note: '512 宽' },
      readModalVideoConfig: () => (o.cfg === null ? null : (o.cfg ?? { endpoint: 'https://m.example.com/video' })),
      modalQuotaState: () => o.quota ?? { used: 1, limit: 10, remaining: 9 },
      bumpModalUsage: (cfg, q) => bumps.push(q),
      pruneGeneratedImages: () => { pruned += 1; },
      saveGeneratedIndex: () => {},
      VIDEO_GEN: { gifWidth: 512, gifFps: 10, maxSeconds: 6, gifMaxBytes: 5 * 1024 * 1024 },
      modelMediaLimits: { ffmpegPath: 'ffmpeg' },
      generatedImageStore: store,
    });
    return { fn, store, logs, bumps, get pruned() { return pruned; } };
  };

  await assert.rejects(mk().fn({ key: 'g:1', prompt: '  ' }), /prompt 不能为空/);
  await assert.rejects(mk({ cfg: null }).fn({ key: 'g:1', prompt: '猫' }), /未配置 Modal 渠道/);
  await assert.rejects(mk({ quota: { used: 10, limit: 10, remaining: 0 } }).fn({ key: 'g:1', prompt: '猫' }), /Modal 月度额度已用完（10\/10）/);

  const mp4 = Buffer.concat([Buffer.from('....ftyp'), Buffer.alloc(2048)]);

  try {
    globalThis.setTimeout = (fn) => { Promise.resolve().then(fn); return 1; };
    // 老服务：/video/async 404 → 退回同步
    globalThis.fetch = async (url) => {
      if (String(url).endsWith('/video/async')) return { status: 404, ok: false };
      return { status: 200, ok: true, arrayBuffer: async () => mp4 };
    };
    const sync = mk();
    const r = await sync.fn({ key: 'g:1', prompt: '一只猫' });
    assert.match(r.imageId, /^gif-/);
    assert.equal(fs.readFileSync(r.file, 'utf8'), 'GIF89a');
    assert.equal(sync.store.size, 1);
    assert.equal(sync.pruned, 1);
    assert.equal(sync.bumps.length, 1, '受理就记一次用量');
    assert.match(sync.logs.at(-1), /Modal 渠道完成 gif-/);

    // 异步：提交 → 轮询 done → 取文件
    let calls = 0;
    globalThis.fetch = async (url) => {
      calls += 1;
      if (String(url).endsWith('/video/async')) return { status: 200, ok: true, json: async () => ({ jobId: 'job1' }) };
      if (String(url).includes('/video/job/job1/file')) return { ok: true, status: 200, arrayBuffer: async () => mp4 };
      if (String(url).includes('/video/job/job1')) return { ok: true, status: 200, json: async () => ({ status: 'done', note: '5s' }) };
      return { ok: false, status: 500 };
    };
    const asyncRun = mk();
    const r2 = await asyncRun.fn({ key: 'g:2', prompt: '一只狗' });
    assert.match(r2.imageId, /^gif-/);
    assert.ok(calls >= 3);

    // 提交返回没有 jobId
    globalThis.fetch = async () => ({ status: 200, ok: true, json: async () => ({}) });
    await assert.rejects(mk().fn({ key: 'g:3', prompt: '猫' }), /没拿到 jobId/);

    // 出片失败
    globalThis.fetch = async (url) => {
      if (String(url).endsWith('/video/async')) return { status: 200, ok: true, json: async () => ({ jobId: 'j2' }) };
      return { ok: true, status: 200, json: async () => ({ status: 'error', error: '显存炸了' }) };
    };
    await assert.rejects(mk().fn({ key: 'g:4', prompt: '猫' }), /Modal 出片失败：显存炸了/);

    // 取片失败
    globalThis.fetch = async (url) => {
      if (String(url).endsWith('/video/async')) return { status: 200, ok: true, json: async () => ({ jobId: 'j3' }) };
      if (String(url).includes('/file')) return { ok: false, status: 502 };
      return { ok: true, status: 200, json: async () => ({ status: 'done' }) };
    };
    await assert.rejects(mk().fn({ key: 'g:5', prompt: '猫' }), /Modal 取片失败：HTTP 502/);

    // 不是 MP4
    globalThis.fetch = async (url) => {
      if (String(url).endsWith('/video/async')) return { status: 404, ok: false };
      return { status: 200, ok: true, arrayBuffer: async () => Buffer.alloc(10) };
    };
    await assert.rejects(mk().fn({ key: 'g:6', prompt: '猫' }), /不是有效 MP4/);

    // 转 GIF 失败
    globalThis.fetch = async (url) => {
      if (String(url).endsWith('/video/async')) return { status: 404, ok: false };
      return { status: 200, ok: true, arrayBuffer: async () => mp4 };
    };
    await assert.rejects(mk({ gif: { ok: false, error: 'ffmpeg 不在' } }).fn({ key: 'g:7', prompt: '猫' }), /转 GIF 失败：ffmpeg 不在/);

    // 请求都发不出去
    globalThis.fetch = async () => { throw new Error('ECONNREFUSED'); };
    await assert.rejects(mk().fn({ key: 'g:8', prompt: '猫' }), /Modal 请求发不出去：ECONNREFUSED/);
  } finally {
    globalThis.fetch = realFetch;
    globalThis.setTimeout = realSetTimeout;
  }
  ok('bridge-video-gif-modal：额度闸、404 退回同步、异步三段式轮询、MP4 校验、取片/转码失败分别报错');
}

// ── 10. bridge-vision-tier-picker：识图档挑选 ──────────────────
{
  const mk = (o = {}) => {
    const throttles = [];
    const tierHealth = new Map(o.health ?? []);
    const fn = createPickVisionTier({
      resolveModelChain: () => (o.chain ?? []),
      isTierBlocked: (t) => (o.blocked ?? []).includes(t),
      recentBadCount: (h) => (h ? Number(h.bad || 0) : 0),
      tierProbe: (t) => (o.probes ?? {})[t] ?? null,
      visionProviderExcluded: () => o.excluded === true,
      visionTierPaidAllowed: () => o.paidOk !== false,
      modelSeesImages: (p, m) => (o.sees ?? []).includes(`${p}/${m}`),
      visionTierFitsContext: (p, m) => (o.fits ?? []).includes(`${p}/${m}`),
      visionWrapperFor: ({ model }) => (o.twin ?? {})[model] ?? null,
      catalogDeclaresImage: (m) => (o.catalog ?? []).includes(m),
      currentContextTokens: () => 1000,
      modelWindowOf: () => 200000,
      cfg: { dsh: { reasoningEffort: o.effort ?? 'medium' } },
      VISION_BLIND_TIERS: new Set(o.blind ?? []),
      VISION_PROVEN_TWINS: o.provenTwins ?? [],
      IMAGE_DESCRIBE: { visionCapable: o.whitelist ?? [] },
      tierHealth,
      logThrottled: (...a) => throttles.push(a.join(' ')),
      kindOfKey: () => (o.kind ?? 'private'),
      REASONING_EFFORT_DEFAULT: 'low',
    });
    return { fn, throttles };
  };

  assert.equal(mk({ chain: 'boom'.length ? null : [] }).fn('g:1'), null, '空链返回 null');
  const chain = [
    { provider: 'blind', model: 'm1' },
    { provider: 'cool', model: 'm2' },
    { provider: 'sick', model: 'm3' },
    { provider: 'direct', model: 'm4' },
  ];
  const a = mk({ chain, blind: ['blind/m1'], blocked: ['cool/m2'], health: [['sick/m3', { bad: 3 }]], sees: ['direct/m4'], fits: ['direct/m4'] });
  assert.deepEqual(a.fn('private:1'), { provider: 'direct', model: 'm4', effort: 'medium', via: 'direct' });

  // 探针说没额度也要跳过
  const probe = mk({ chain: [{ provider: 'p', model: 'm' }], probes: { 'p/m': { kind: 'quota' } } });
  assert.equal(probe.fn('private:1'), null);

  // 孪生路径：proven 优先
  const twin = mk({
    chain: [{ provider: 'p', model: 'm' }],
    twin: { m: 'p-vision' },
    fits: ['p/m'],
    provenTwins: ['p-vision/m'],
  });
  assert.deepEqual(twin.fn('private:1'), { provider: 'p', model: 'm', effort: 'medium', via: 'p-vision' });

  // 未验证孪生：私聊可用，群聊不用
  const unp = mk({ chain: [{ provider: 'p', model: 'm' }], twin: { m: 'p-vision' }, fits: ['p/m'] });
  assert.equal(unp.fn('private:1').via, 'p-vision');
  assert.equal(unp.throttles.length, 1, '用未验证孪生要打节流日志');
  const unpGroup = mk({ chain: [{ provider: 'p', model: 'm' }], twin: { m: 'p-vision' }, fits: ['p/m'], kind: 'group' });
  assert.equal(unpGroup.fn('g:1'), null, '群聊宁可用链档 + 转述，也不为一张看不见的图换死');
  assert.match(unpGroup.throttles.at(-1), /没有可用识图档/);

  // 目录声明支持图片（没孪生）→ catalog 候选
  const cat = mk({ chain: [{ provider: 'p', model: 'm' }], catalog: ['m'], fits: ['p/m'] });
  assert.equal(cat.fn('private:1').via, 'catalog');

  // 白名单兜底：链里没有，但白名单有实测能看的档
  const wl = mk({ chain: [], whitelist: ['w/v'], fits: ['w/v'] });
  assert.deepEqual(wl.fn('private:1'), { provider: 'w', model: 'v', effort: 'medium', via: 'direct' });

  // 白名单全被跳过 → 打出原因
  const wlSkip = mk({ chain: [], whitelist: ['bad', 'b/x', 'c/y', 'd/z'], blind: ['b/x'], blocked: ['c/y'], excluded: true });
  assert.equal(wlSkip.fn('private:1'), null);
  assert.match(wlSkip.throttles[0], /白名单识图档全被跳过：bad:格式/);

  // 禁付费
  const paid = mk({ chain: [{ provider: 'p', model: 'm' }], sees: ['p/m'], fits: ['p/m'], paidOk: false });
  assert.equal(paid.fn('private:1'), null);
  ok('bridge-vision-tier-picker：盲档/冷却/近失/探针/排除/禁付费六道过滤、实测档优先、群聊不用未验证孪生');
}

console.log(`\n${n} 条全绿`);