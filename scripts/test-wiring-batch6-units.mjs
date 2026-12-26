// 第六批搬运工厂直测：handle-poke-notice / resync-dsh-base-url / run-video-gif-job。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHandlePokeNotice } from '../src/bridge-poke-notice.js';
import { createResyncDshBaseUrl } from '../src/bridge-dsh-resync.js';
import { createRunVideoGifJob } from '../src/bridge-video-gif-job.js';

const mkLog = () => { const lines = []; const f = (m) => lines.push(String(m)); f.lines = lines; return f; };

function mkPoke(over = {}) {
  const log = mkLog();
  const acts = [];
  const wakes = [];
  const state = over.state || { bootstrapSent: false, wakeConfig: { triggers: { poke: true } } };
  const saved = { n: 0 };
  const f = createHandlePokeNotice({
    log,
    modeAllowed: over.modeAllowed || (() => true),
    convKey: (kind, id) => `${kind}:${id}`,
    appendActivity: (s) => acts.push(s),
    resolveGroupMemberName: over.resolveGroupMemberName || (async () => '群里的小明'),
    appendSocialV2Poke: over.appendSocialV2Poke || ((key, info) => ({ key, info, text: `[拍一拍] ${info.sender}` })),
    getSocialV2State: () => state,
    saveSocialV2State: () => { saved.n += 1; },
    scheduleWakeV2: (k, why) => wakes.push([k, why]),
    cfg: { ownerQQ: over.ownerQQ ?? user },
    currentMode: over.mode ?? 'reserved2',
    socialV2: { paused: !!over.paused }
  });
  return { f, log, acts, wakes, state, saved };
}

test('handlePokeNotice：群聊要发起人，私聊用 target 判方向并认 owner 称呼', async () => {
  const quiet = mkPoke();
  await quiet.f(null);
  await quiet.f({ sub_type: 'other' });
  assert.equal(quiet.log.lines.length, 0, '非拍一拍事件直接走人');

  // 群聊正常路径：首拍走 bootstrap
  const g = mkPoke();
  await g.f({ sub_type: 'poke', self_id: 999, group_id: 1, sender_id: user, target_id: 999, action: '戳了戳' });
  assert.match(g.log.lines[0], /\[poke\] 字段 群 1｜sender_id=user user_id=- target_id=999 self=999 action=戳了戳/);
  assert.match(g.acts[0], /group:1 拍一拍事件：\[拍一拍\] 群里的小明/);
  assert.deepEqual(g.wakes[0], ['group:1', 'bootstrap']);
  assert.equal(g.state.bootstrapSent, true);
  assert.equal(g.saved.n, 1);

  // 已经开过场 → 按 poke 触发
  const g2 = mkPoke({ state: { bootstrapSent: true, wakeConfig: { triggers: { poke: true } } } });
  await g2.f({ sub_type: 'poke', self_id: 999, group_id: 2, sender_id: 7, target_id: 999 });
  assert.deepEqual(g2.wakes[0], ['group:2', 'poke']);

  // 群聊没有发起人字段 → 无法归属，丢弃
  const noSender = mkPoke();
  await noSender.f({ sub_type: 'poke', self_id: 999, group_id: 3, target_id: 999 });
  assert.equal(noSender.acts.length, 0);

  // 解析群名片炸了 → 退回裸号
  const boomName = mkPoke({ resolveGroupMemberName: async () => { throw new Error('没缓存'); } });
  await boomName.f({ sub_type: 'poke', self_id: 999, group_id: 4, sender_id: 42, target_id: 999 });
  assert.match(boomName.acts[0], /\[拍一拍\] 42/);
});

test('handlePokeNotice：私聊回显要丢，缺发起人时按 target 判方向；非 reserved2 只记账', async () => {
  // NapCat 把「被拍的自己」塞进 user_id：字段里只有 self，target 也指向自己 → 对方拍了我
  const p = mkPoke();
  await p.f({ sub_type: 'poke', self_id: 999, user_id: 999, target_id: 999, action: '' });
  assert.match(p.acts[0], /private:user 拍一拍事件：\[拍一拍\] 老大/, '缺发起人时认 ownerQQ 并写称呼');
  assert.equal(p.wakes.length, 1);

  // target 指向对方 = 自己拍出去的回显 → 丢
  const echo = mkPoke();
  await echo.f({ sub_type: 'poke', self_id: 999, user_id: 999, target_id: 888 });
  assert.equal(echo.acts.length, 0);

  // sender 与 target 都指向同一个人（且不是自己）→ 也是回显，丢
  const dup = mkPoke();
  await dup.f({ sub_type: 'poke', self_id: 999, sender_id: 888, target_id: 888 });
  assert.equal(dup.acts.length, 0);

  // 配置里没 ownerQQ、又缺发起人 → 无处归属
  const noOwner = mkPoke({ ownerQQ: '' });
  await noOwner.f({ sub_type: 'poke', self_id: 999, target_id: 999 });
  assert.equal(noOwner.acts.length, 0);

  // 模式不允许 / 非 reserved2
  const blocked = mkPoke({ modeAllowed: () => false });
  await blocked.f({ sub_type: 'poke', self_id: 999, group_id: 1, sender_id: 1, target_id: 999 });
  assert.equal(blocked.acts.length, 0);

  const chat = mkPoke({ mode: 'chat' });
  await chat.f({ sub_type: 'poke', self_id: 999, group_id: 1, sender_id: 1, target_id: 999 });
  assert.match(chat.acts[0], /非 reserved2，仅记录/);
  assert.equal(chat.wakes.length, 0, '非 reserved2 不唤醒');

  // 去重返回 null → 不记账也不唤醒
  const dropped = mkPoke({ appendSocialV2Poke: () => null });
  await dropped.f({ sub_type: 'poke', self_id: 999, group_id: 1, sender_id: 1, target_id: 999 });
  assert.equal(dropped.acts.length, 0);
  assert.equal(dropped.wakes.length, 0);

  // 暂停中：记账但不唤醒
  const paused = mkPoke({ paused: true });
  await paused.f({ sub_type: 'poke', self_id: 999, group_id: 1, sender_id: 1, target_id: 999 });
  assert.equal(paused.acts.length, 1);
  assert.equal(paused.wakes.length, 0);
});

function mkResync(over = {}) {
  const log = mkLog();
  const api = over.api || { baseUrl: 'http://127.0.0.1:3001', invalidateAuth: () => { api.authInvalidated = (api.authInvalidated || 0) + 1; }, stopSessionWork: () => {} };
  const cfg = over.cfg || { dsh: { baseUrl: 'http://127.0.0.1:3001' } };
  const state = over.state || { sessions: { a: {}, b: {} } };
  const clock = { probeAt: over.probeAt ?? 0 };
  const wrote = [];
  const butler = [];
  const cleared = [];
  const f = createResyncDshBaseUrl({
    resolveDshApiPort: over.resolveDshApiPort || (async () => (over.port === undefined ? 4011 : over.port)),
    log,
    path: { join: (a, b) => `${a}/${b}` },
    clearAllTurnMarkers: (deps) => cleared.push(deps),
    collectors: new Map(),
    spawnButlerAuto: (o) => { butler.push(o); if (over.butlerThrow) throw new Error('spawn 失败'); },
    readConfigObject: over.readConfigObject || (() => ({ onebot: { x: 1 }, dsh: { baseUrl: 'old' } })),
    ROOT: '/repo',
    atomicWriteJson: (p, o) => wrote.push([p, o]),
    flushButlerNotification: async () => {},
    v2TurnStartAt: over.v2TurnStartAt || new Map(),
    turnLastEventAt: new Map(),
    turnLeaseNoted: new Set(),
    turnHardLimitNoted: new Set(),
    pendingWakeKeys: new Set(),
    pendingWakeSince: new Map(),
    getState: () => state,
    getApi: () => api,
    getCfg: () => cfg,
    getLastDshPortProbeAt: () => clock.probeAt,
    setLastDshPortProbeAt: (v) => { clock.probeAt = v; }
  });
  return { f, log, api, cfg, wrote, butler, cleared, clock, state };
}

test('resyncDshBaseUrl：节流、端口没变不动；变了就换地址 + 只改 dsh.baseUrl 落盘', async () => {
  const r = mkResync({ port: null });
  assert.equal(await r.f(), false, '探不到端口直接 false');
  assert.equal(r.api.baseUrl, 'http://127.0.0.1:3001');

  // 3 秒内的重复探测被节流
  const r2 = mkResync({ port: 5020, probeAt: Date.now() - 1000 });
  assert.equal(await r2.f(), false);
  assert.equal(r2.api.baseUrl, 'http://127.0.0.1:3001', '节流期间不动地址');

  // 真变了：地址/凭据/config 都对齐，落盘只动 dsh.baseUrl 且保留别人的键
  const r3 = mkResync({ port: 5020 });
  assert.equal(await r3.f(true), true);
  assert.equal(r3.api.baseUrl, 'http://127.0.0.1:5020');
  assert.equal(r3.api.authInvalidated, 1, '换地址必须重铸凭据');
  assert.equal(r3.cfg.dsh.baseUrl, 'http://127.0.0.1:5020');
  assert.equal(r3.wrote.length, 1);
  assert.equal(r3.wrote[0][0], '/repo/config.json');
  assert.deepEqual(r3.wrote[0][1], { onebot: { x: 1 }, dsh: { baseUrl: 'http://127.0.0.1:5020' } }, '启动后新增的顶层键不能被吞');
  assert.equal(r3.butler.length, 1, '端口对齐后跑一次管家巡检');
  assert.equal(r3.butler[0].trigger, 'portalign');
  assert.equal(r3.cleared.length, 0, '没有活回合就不清标记');

  // 端口没变 → 什么都不做
  const same = mkResync({ port: 3001 });
  assert.equal(await same.f(true), false);
  assert.equal(same.wrote.length, 0);
});

test('resyncDshBaseUrl：探测抛错/落盘失败/有活回合/管家启动失败 都只留痕不中断', async () => {
  const probeFail = mkResync({ resolveDshApiPort: async () => { throw new Error('netstat 挂了'); } });
  assert.equal(await probeFail.f(true), false);
  assert.match(probeFail.log.lines[0], /DSH 端口探测失败：netstat 挂了/);

  const writeFail = mkResync({ port: 5030, readConfigObject: () => { throw new Error('磁盘只读'); } });
  assert.equal(await writeFail.f(true), true, '落盘失败也不影响本次重连');
  assert.match(writeFail.log.lines.join('\n'), /端口落盘失败（不影响本次重连）：磁盘只读/);
  assert.equal(writeFail.butler.length, 0, '磁盘没变就不跑巡检');

  const withTurns = mkResync({ port: 5040, v2TurnStartAt: new Map([['k', 1]]) });
  assert.equal(await withTurns.f(true), true);
  assert.equal(withTurns.cleared.length, 1);
  assert.equal(withTurns.cleared[0].v2TurnStartAt.size, 1);
  assert.match(withTurns.log.lines.join('\n'), /已清 2 个会话的僵尸回合标记/);

  const butlerBoom = mkResync({ port: 5050, butlerThrow: true });
  await butlerBoom.f(true);
  assert.match(butlerBoom.log.lines.at(-1), /端口对齐巡检未能启动：spawn 失败/);

  const noButler = mkResync({ port: 5060, cfg: { butler: { enabled: false } } });
  await noButler.f(true);
  assert.equal(noButler.butler.length, 0, '管家关了就不跑');
});

function mkVideo(over = {}) {
  const log = mkLog();
  const acts = [];
  const wakes = [];
  const pruned = { n: 0 };
  const saved = { n: 0 };
  const f = createRunVideoGifJob({
    log,
    appendActivity: (s) => acts.push(s),
    generateVideoGifV2: over.generateVideoGifV2 || (async () => ({ imageId: 'img-1', seconds: 6 })),
    deliverGeneratedImageV2: over.deliver || (async () => {}),
    generateVideoGifViaZhipu: over.zhipu || (async () => { throw new Error('智谱排队满了'); }),
    generateVideoGifViaModal: over.modal || (async () => { throw new Error('modal 不可达'); }),
    generateGifV2: over.burst || (async () => ({ imageId: 'burst-1' })),
    scheduleWakeV2: (k, why) => wakes.push([k, why]),
    pruneVideoJobs: () => { pruned.n += 1; },
    saveVideoJobs: () => { saved.n += 1; }
  });
  return { f, log, acts, wakes, pruned, saved };
}

test('runVideoGifJob：主渠道成了就收工，失败按智谱→Modal→连拍逐级降级', async () => {
  const ok = mkVideo();
  const job = { key: 'group:1', prompt: '画只会飞的猫' };
  await ok.f(job);
  assert.equal(job.status, 'done');
  assert.equal(job.imageId, 'img-1');
  assert.equal(job.noticePending, true);
  assert.match(ok.log.lines[0], /异步任务完成 img-1（6s），已自动发送/);
  assert.equal(ok.pruned.n, 1);
  assert.equal(ok.saved.n, 1);

  const failMain = async () => { throw new Error('Agnes 排队超时'); };
  const zhipu = mkVideo({ generateVideoGifV2: failMain, zhipu: async () => ({ imageId: 'zp-1', seconds: 5 }) });
  const j2 = { key: 'group:2', prompt: 'p' };
  await zhipu.f(j2);
  assert.equal(j2.status, 'done');
  assert.equal(j2.provider, 'zhipu');
  assert.equal(j2.error, '', '换成备用渠道后要把错误清掉');
  assert.match(zhipu.acts.join('\n'), /Agnes 失败，智谱备用渠道出片并发送：zp-1/);

  const modal = mkVideo({ generateVideoGifV2: failMain, modal: async () => ({ imageId: 'md-1', seconds: 8 }) });
  const j3 = { key: 'group:3', prompt: 'p' };
  await modal.f(j3);
  assert.equal(j3.provider, 'modal');
  assert.match(modal.acts.join('\n'), /两条云端都失败，Modal 自建渠道出片并发送：md-1/);

  const burst = mkVideo({ generateVideoGifV2: failMain });
  const j4 = { key: 'group:4', prompt: 'p' };
  await burst.f(j4);
  assert.equal(j4.status, 'fallback');
  assert.equal(j4.imageId, 'burst-1');
  assert.equal(j4.originalError, 'Agnes 排队超时', '原始失败原因留着，给回执说清');
  assert.equal(j4.error, '');
  assert.deepEqual(burst.wakes[0], ['group:4', 'videoJobDone'], '失败也要立刻排一次唤醒');
});

test('runVideoGifJob：连拍也失败就照实留痕，唤醒安排异常也不吞', async () => {
  const bad = mkVideo({
    generateVideoGifV2: async () => { throw new Error('Agnes 502'); },
    burst: async () => { throw new Error('本地合成挂了'); }
  });
  const job = { key: 'group:9', prompt: 'p' };
  await bad.f(job);
  assert.equal(job.status, 'failed');
  assert.equal(job.error, 'Agnes 502', '连拍失败后保留视频渠道的错，不被覆盖');
  assert.match(bad.acts.join('\n'), /连拍降级也失败：本地合成挂了/);

  const wakeBoom = mkVideo();
  const j2 = { key: 'group:10', prompt: 'p' };
  const f2 = createRunVideoGifJob({
    log: wakeBoom.log,
    appendActivity: () => {},
    generateVideoGifV2: async () => { throw new Error('Agnes 502'); },
    deliverGeneratedImageV2: async () => {},
    generateVideoGifViaZhipu: async () => { throw new Error('智谱也挂'); },
    generateVideoGifViaModal: async () => { throw new Error('modal 也挂'); },
    generateGifV2: async () => { throw new Error('连拍也挂'); },
    scheduleWakeV2: () => { throw new Error('没会话'); },
    pruneVideoJobs: () => {},
    saveVideoJobs: () => {}
  });
  await f2(j2);
  assert.match(wakeBoom.log.lines.at(-1), /失败回执唤醒安排异常：没会话/);
});