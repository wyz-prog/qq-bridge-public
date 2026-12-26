// 直测 bridge-owner-commands.js（第 69 刀）
// 重点：门禁、/reset 的清空清单（漏一个就是内存泄漏）、/投喂 的金额上限、/定 的目标解析。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createOwnerCommands } from '../src/bridge-owner-commands.js';

const KEY = 'g1';

// 2026-12-19：/role 的「角色存在才切换」是拿 ROOT/roles/<名>.md 做 existsSync 的。
// 原来 ROOT 写死 'D:/qq-bridge-split'，靠本机残留目录里的 roles/傲娇助手.md 过测；
// 干净检出与 CI 都没有那个目录 → 走「角色不存在」分支 → 「应调用 writeRoleState」整条红。
// 改成自造角色目录：临时目录 + roles/傲娇助手.md，判据意图（存在才切、切了要落状态）不变。
const ROLE_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'owner-roles-'));
fs.mkdirSync(path.join(ROLE_ROOT, 'roles'), { recursive: true });
fs.writeFileSync(path.join(ROLE_ROOT, 'roles', '傲娇助手.md'), '# 傲娇助手\n', 'utf8');

function makeDeps(over = {}) {
  const sent = [];
  const calls = [];
  const rec = (name) => (...args) => { calls.push({ name, args }); };

  const maps = {
    modelAppliedSessions: new Map(),
    reverse: new Map(),
    collectors: new Map(),
    sendToolSucceededSessions: new Map(),
    pendingSendToolCalls: new Map(),
    v2TurnStartAt: new Map(),
    turnLeaseNoted: new Map(),
    toolCallNames: new Map(),
    queued: new Map(),
    queuedHintAt: new Map(),
    sessionPromises: new Map(),
    messageMediaStore: new Map(),
    slangWindows: new Map(),
    slangExtractionCooldowns: new Map(),
    slangSubmitTimes: new Map(),
    wakeConfigUpdatedKeys: new Map(),
    markReadCalledKeys: new Map(),
    wakeConfigMissCount: new Map(),
    seenForwardIds: new Map()
  };
  const OLD = 'sess-old';
  // modelAppliedSessions 是 sessionId → model，按旧会话 ID 清；其余按 key 清
  maps.modelAppliedSessions.set(OLD, 'model-x');
  for (const [name, v] of Object.entries(maps)) {
    if (name === 'modelAppliedSessions') continue;
    v.set(KEY, 1);
  }
  for (const k of ['reverse', 'collectors', 'sendToolSucceededSessions', 'pendingSendToolCalls', 'v2TurnStartAt', 'turnLeaseNoted', 'toolCallNames']) {
    maps[k].set(OLD, 1);
  }

  const social = {
    silentTurns: new Map([[OLD, 1]]),
    exitingSessions: new Map([[OLD, 1]]),
    recentMessages: new Map([[KEY, []]]),
    pendingSummaries: new Map([[KEY, []]]),
    states: new Map([[KEY, {}]]),
    silentContext: new Map([[KEY, []]])
  };
  const socialV2 = { conversations: new Map([[KEY, {}]]) };
  const state = { sessions: { [KEY]: OLD }, sessionPolicies: { [KEY]: {} } };
  const pending = new Map([[KEY, { timer: 1, id: 'p' }]]);
  const feedState = { yuan: 2 };

  const deps = {
    sendToQQ: async (k, text) => { sent.push(text); },
    log: rec('log'),
    state,
    modelAppliedSessions: maps.modelAppliedSessions,
    reverse: maps.reverse,
    collectors: maps.collectors,
    sendToolSucceededSessions: maps.sendToolSucceededSessions,
    pendingSendToolCalls: maps.pendingSendToolCalls,
    v2TurnStartAt: maps.v2TurnStartAt,
    turnLeaseNoted: maps.turnLeaseNoted,
    toolCallNames: maps.toolCallNames,
    social,
    pending,
    cancelPendingEntry: async () => { calls.push({ name: 'cancelPendingEntry', args: [] }); },
    queued: maps.queued,
    queuedHintAt: maps.queuedHintAt,
    sessionPromises: maps.sessionPromises,
    drainPromptQueue: rec('drainPromptQueue'),
    messageMediaStore: maps.messageMediaStore,
    slangWindows: maps.slangWindows,
    slangExtractionCooldowns: maps.slangExtractionCooldowns,
    slangSubmitTimes: maps.slangSubmitTimes,
    cancelSocialTimers: rec('cancelSocialTimers'),
    clearSocialV2Timers: rec('clearSocialV2Timers'),
    dropPendingWakeKey: rec('dropPendingWakeKey'),
    wakeConfigUpdatedKeys: maps.wakeConfigUpdatedKeys,
    markReadCalledKeys: maps.markReadCalledKeys,
    wakeConfigMissCount: maps.wakeConfigMissCount,
    forgetAgentToken: rec('forgetAgentToken'),
    socialV2,
    seenForwardIds: maps.seenForwardIds,
    saveSocialV2State: rec('saveSocialV2State'),
    saveState: rec('saveState'),
    withTimeout: async (p) => p,
    api: {
      stopSessionWork: async () => {},
      workspace: { archiveSession: async () => {} }
    },
    DSH_CONTROL_TIMEOUT_MS: 5000,
    canArchiveSession: () => true,
    allowed: () => true,
    readRoleState: () => ({ role: '小吉', mode: 'active' }),
    writeRoleState: rec('writeRoleState'),
    sanitizeRoleName: (s) => String(s ?? '').replace(/[^\w\u4e00-\u9fa5-]/g, '').slice(0, 40),
    roleState: { role: '小吉', mode: 'active' },
    ROOT: ROLE_ROOT,
    groupBudgetOf: () => ({ spentYuan: 1.5, dailyYuan: 20, baseDailyYuan: 18, fedYuan: 2, tier: 'normal' }),
    // 投喂会改今日总额：recordFeed 时累加，todayFeed 再读，才能算出「加了多少」
    todayFeed: () => ({ yuan: feedState.yuan, count: 1, rawYuan: feedState.yuan, capped: false }),
    recordFeed: (r) => { calls.push({ name: 'recordFeed', args: [r] }); feedState.yuan += Number(r?.yuan) || 0; },
    getSocialV2State: () => ({ begTimes: [] }),
    begCooldownRemainOf: () => 0,
    countBegsToday: () => 0,
    FOOD_CFG: { dailyCapYuan: 20, begMaxPerDay: 3 },
    describeCooldown: (ms) => `${Math.ceil(ms / 60000)}分钟`,
    parseFeedCommand: (s) => {
      const m = s.match(/^[/／]投喂\s+([\d.]+)\s*(.*)$/);
      if (!m) return { invalid: true };
      return { amount: Number(m[1]), note: m[2] || '' };
    },
    ownerTodoView: () => ({ main: [{ id: 't1', title: '第一件事' }, { id: 't2', title: '第二件事' }] }),
    markOwnerTodoDone: (id, note) => { calls.push({ name: 'markOwnerTodoDone', args: [id, note] }); return { title: '第一件事' }; },
    bumpSessionEpoch: rec('bumpSessionEpoch'),
    ...over
  };

  const h = createOwnerCommands(deps);
  return { h, sent, calls, maps, social, socialV2, state, pending, KEY, OLD };
}

const args = (over = {}) => ({ key: KEY, kind: 'group', id: '202', plainContent: '/help', isOwner: true, cfg: {}, ...over });

let n = 0;
const okA = async (name, fn) => { await fn(); n += 1; console.log(`  ✓ ${name}`); };

// ── 不归我管 ──
await okA('非 / 开头 → false', async () => {
  const { h, sent } = makeDeps();
  assert.equal(await h(args({ plainContent: '你好' })), false);
  assert.equal(sent.length, 0);
});

await okA('未匹配的 /xxx → false（要透给 DSH）', async () => {
  const { h, sent } = makeDeps();
  assert.equal(await h(args({ plainContent: '/model gpt-5' })), false);
  assert.equal(sent.length, 0);
});

// ── 门禁 ──
await okA('非管理员发任何 / 命令 → 拒绝且 return true', async () => {
  const { h, sent } = makeDeps();
  assert.equal(await h(args({ plainContent: '/reset', isOwner: false })), true);
  assert.equal(sent.length, 1);
  assert.match(sent[0], /仅管理员可用/);
});

await okA('非管理员发未知 / 命令也被拦（门禁在匹配前）', async () => {
  const { h, sent } = makeDeps();
  assert.equal(await h(args({ plainContent: '/model x', isOwner: false })), true);
  assert.match(sent[0], /仅管理员可用/);
});

// ── /help ──
await okA('/help 与 /帮助 都回同一份帮助', async () => {
  for (const cmd of ['/help', '/帮助']) {
    const { h, sent } = makeDeps();
    assert.equal(await h(args({ plainContent: cmd })), true);
    assert.equal(sent[0].split('\n').length, 11);
    assert.match(sent[0], /管理命令/);
  }
});

// ── /reset：清空清单是全模块最危险的地方 ──
await okA('/reset 清空全部 19 个 Map + 6 个 social Map + socialV2 + pending', async () => {
  const { h, maps, social, socialV2, state, pending, calls, OLD, KEY } = makeDeps();
  assert.equal(await h(args({ plainContent: '/reset' })), true);

  // 这 8 个按 sessionId 清，其余按 key 清
  const BY_OLD = new Set(['modelAppliedSessions', 'reverse', 'collectors', 'sendToolSucceededSessions', 'pendingSendToolCalls', 'v2TurnStartAt', 'turnLeaseNoted', 'toolCallNames']);
  const leftMaps = Object.entries(maps)
    .filter(([name, m]) => (BY_OLD.has(name) ? m.has(OLD) : m.has(KEY)))
    .map(([name]) => name);
  assert.deepEqual(leftMaps, [], `这些顶层 Map 没清干净：${leftMaps.join(',')}`);
  const leftSocial = Object.entries(social)
    .filter(([, m]) => m.has(KEY) || m.has(OLD))
    .map(([name]) => name);
  assert.deepEqual(leftSocial, [], `social 这些没清干净：${leftSocial.join(',')}`);
  for (const k of ['silentTurns', 'exitingSessions']) {
    assert.equal(social[k].has(OLD), false, `social.${k} 没清旧会话`);
  }
  assert.equal(socialV2.conversations.has(KEY), false);
  assert.equal(pending.has(KEY), false);
  assert.equal(state.sessions[KEY], undefined);
  assert.equal(state.sessionPolicies[KEY], undefined);

  // 该调的都调了
  const names = calls.map((c) => c.name);
  for (const nm of ['bumpSessionEpoch', 'cancelPendingEntry', 'drainPromptQueue', 'cancelSocialTimers', 'clearSocialV2Timers', 'dropPendingWakeKey', 'forgetAgentToken', 'saveSocialV2State', 'saveState']) {
    assert.ok(names.includes(nm), `没调 ${nm}`);
  }
});

await okA('/reset 无会话时什么都不清，只回一句也不报错', async () => {
  const { h, sent, calls, state } = makeDeps();
  state.sessions = {};
  assert.equal(await h(args({ plainContent: '/reset' })), true);
  assert.equal(sent.length, 0);
  assert.equal(calls.filter((c) => c.name === 'bumpSessionEpoch').length, 0);
});

await okA('/reset 时私聊不归档（守卫）', async () => {
  const archived = [];
  const { h } = makeDeps({
    canArchiveSession: () => false,
    api: { stopSessionWork: async () => {}, workspace: { archiveSession: async (a) => { archived.push(a); } } }
  });
  await h(args({ plainContent: '/reset' }));
  assert.equal(archived.length, 0);
});

await okA('/reset 时会归档群聊会话', async () => {
  const archived = [];
  const { h } = makeDeps({
    canArchiveSession: () => true,
    api: { stopSessionWork: async () => {}, workspace: { archiveSession: async (a) => { archived.push(a); } } }
  });
  await h(args({ plainContent: '/reset' }));
  assert.deepEqual(archived, [{ sessionId: 'sess-old' }]);
});

await okA('/new 等同 /reset', async () => {
  const { h, socialV2, KEY } = makeDeps();
  assert.equal(await h(args({ plainContent: '/new' })), true);
  assert.equal(socialV2.conversations.has(KEY), false);
});

// ── /status ──
await okA('/status 报会话/白名单/角色/模式', async () => {
  const { h, sent } = makeDeps();
  assert.equal(await h(args({ plainContent: '/status' })), true);
  assert.match(sent[0], /会话 sess-old/);
  assert.match(sent[0], /白名单 通过/);
  assert.match(sent[0], /角色 小吉/);
  assert.match(sent[0], /模式 active/);
});

await okA('/status 白名单拦截时如实说拦截', async () => {
  const { h, sent } = makeDeps({ allowed: () => false });
  await h(args({ plainContent: '/status' }));
  assert.match(sent[0], /白名单 拦截/);
});

// ── /role ──
await okA('/role off → 清除角色，mode 保持', async () => {
  const { h, sent, calls } = makeDeps();
  assert.equal(await h(args({ plainContent: '/role off' })), true);
  assert.deepEqual(calls.find((c) => c.name === 'writeRoleState').args, [null, 'active']);
  assert.match(sent[0], /已清除角色/);
});

await okA('/role 不存在的名字 → 提示放哪', async () => {
  const { h, sent } = makeDeps();
  assert.equal(await h(args({ plainContent: '/role 不存在的角色xyz' })), true);
  assert.match(sent[0], /不存在/);
});

await okA('/role 存在 → 切换且 mode 保持', async () => {
  const { h, sent, calls } = makeDeps();
  // 用仓库里真实存在的角色文件（roles/傲娇助手.md），不 mock fs
  assert.equal(await h(args({ plainContent: '/role 傲娇助手' })), true);
  const w = calls.find((c) => c.name === 'writeRoleState');
  assert.ok(w, '应调用 writeRoleState');
  assert.equal(w.args[0], '傲娇助手');
  assert.equal(w.args[1], 'active');
  assert.match(sent[0], /已切换角色：傲娇助手/);
});

// ── /silent /active ──
await okA('/silent 与 /quiet → mode=silent，role 保持', async () => {
  for (const cmd of ['/silent', '/quiet']) {
    const { h, calls } = makeDeps();
    await h(args({ plainContent: cmd }));
    assert.deepEqual(calls.find((c) => c.name === 'writeRoleState').args, ['小吉', 'silent']);
  }
});

await okA('/active 与 /speak → mode=active', async () => {
  for (const cmd of ['/active', '/speak']) {
    const { h, calls } = makeDeps();
    await h(args({ plainContent: cmd }));
    assert.deepEqual(calls.find((c) => c.name === 'writeRoleState').args, ['小吉', 'active']);
  }
});

// ── /饭盆 ──
await okA('/饭盆 群聊 → 四行：额度/投喂/讨饭/用法', async () => {
  const { h, sent } = makeDeps();
  assert.equal(await h(args({ plainContent: '/饭盆' })), true);
  const L = sent[0].split('\n');
  assert.equal(L.length, 4);
  assert.match(L[0], /已花 ¥1\.50 \/ ¥20\.00/);
  assert.match(L[0], /档位 normal/);
  assert.match(L[1], /今日投喂：1 笔/);
  assert.match(L[2], /讨饭：0 \/ 3 次/);
  assert.match(L[2], /已就绪/);
});

await okA('/food 与 /饭盆 等价', async () => {
  const { h, sent } = makeDeps();
  assert.equal(await h(args({ plainContent: '/food' })), true);
  assert.match(sent[0], /今日群聊/);
});

await okA('/饭盆 私聊 → 明说不占群聊额度', async () => {
  const { h, sent } = makeDeps({ groupBudgetOf: () => null });
  await h(args({ plainContent: '/饭盆', kind: 'private' }));
  assert.match(sent[0], /私聊，不占群聊额度/);
});

await okA('/饭盆 冷却中 → 说出还需多久', async () => {
  const { h, sent } = makeDeps({ begCooldownRemainOf: () => 120000 });
  await h(args({ plainContent: '/饭盆' }));
  assert.match(sent[0], /还需 2分钟/);
});

// ── /投喂 ──
await okA('/投喂 1.5 备注 → 记账并回话', async () => {
  const { h, sent, calls } = makeDeps();
  assert.equal(await h(args({ plainContent: '/投喂 1.5 加个鸡腿' })), true);
  const r = calls.find((c) => c.name === 'recordFeed');
  assert.deepEqual(r.args[0], { yuan: 1.5, by: 'owner', source: 'manual', note: '加个鸡腿' });
  assert.match(sent[0], /已投喂/);
});

await okA('全角 ／投喂 进不来（入口只认半角 /，与原文一致；正则里的全角是死代码）', async () => {
  const { h, calls } = makeDeps();
  assert.equal(await h(args({ plainContent: '／投喂 1' })), false);
  assert.equal(calls.filter((c) => c.name === 'recordFeed').length, 0);
});

await okA('/投喂 用法错 → 提示格式，不记账', async () => {
  const { h, sent, calls } = makeDeps();
  assert.equal(await h(args({ plainContent: '/投喂' })), true);
  assert.match(sent[0], /用法：\/投喂 1\.5/);
  assert.equal(calls.filter((c) => c.name === 'recordFeed').length, 0);
});

await okA('/投喂 超过 5 元 → 拒绝，不记账', async () => {
  const { h, sent, calls } = makeDeps();
  assert.equal(await h(args({ plainContent: '/投喂 8 太多' })), true);
  assert.match(sent[0], /单笔最多投喂 ¥5\.00/);
  assert.equal(calls.filter((c) => c.name === 'recordFeed').length, 0);
});

await okA('/投喂 达上限 → 说明这笔没加上', async () => {
  const { h, sent } = makeDeps({
    todayFeed: () => ({ yuan: 20, count: 9, rawYuan: 30, capped: true }),
    recordFeed: () => {} // 已封顶，加不上去
  });
  await h(args({ plainContent: '/投喂 1' }));
  assert.match(sent[0], /已达上限/);
});

// ── /待定 ──
await okA('/待定 有内容 → 编号列出前 8 条', async () => {
  const { h, sent } = makeDeps();
  assert.equal(await h(args({ plainContent: '/待定' })), true);
  assert.match(sent[0], /1\. 第一件事/);
  assert.match(sent[0], /2\. 第二件事/);
  assert.match(sent[0], /回 \/定 序号/);
});

await okA('/待定 空 → 说没事', async () => {
  const { h, sent } = makeDeps({ ownerTodoView: () => ({ main: [] }) });
  await h(args({ plainContent: '/待定' }));
  assert.match(sent[0], /没有要你定的事/);
});

await okA('/待定 读视图抛错 → 当空处理，不崩', async () => {
  const { h, sent } = makeDeps({ ownerTodoView: () => { throw new Error('bad'); } });
  assert.equal(await h(args({ plainContent: '/待定' })), true);
  assert.match(sent[0], /没有要你定的事/);
});

// ── /定 ──
await okA('/定 1 选A → 按序号拍板并记账', async () => {
  const { h, sent, calls } = makeDeps();
  assert.equal(await h(args({ plainContent: '/定 1 选A' })), true);
  const d = calls.find((c) => c.name === 'markOwnerTodoDone');
  assert.equal(d.args[0], 't1');
  assert.match(d.args[1], /QQ 拍板：选A/);
  assert.match(sent[0], /记下了/);
});

await okA('/定 按标题关键词匹配', async () => {
  const { h, calls } = makeDeps();
  await h(args({ plainContent: '/定 第二件 按关键词' }));
  assert.equal(calls.find((c) => c.name === 'markOwnerTodoDone').args[0], 't2');
});

await okA('/定 只有目标不给决定 → 记「QQ 拍板」', async () => {
  const { h, calls } = makeDeps();
  await h(args({ plainContent: '/定 1' }));
  assert.match(calls.find((c) => c.name === 'markOwnerTodoDone').args[1], /QQ 拍板（具体决定见后续）/);
});

await okA('/定 找不到目标 → 提示去看序号', async () => {
  const { h, sent } = makeDeps();
  assert.equal(await h(args({ plainContent: '/定 99 选A' })), true);
  assert.match(sent[0], /没找到「99」/);
});

await okA('/定 目标为空 → 提示格式', async () => {
  const { h, sent } = makeDeps();
  await h(args({ plainContent: '/定' + String.fromCharCode(32) }));
  assert.match(sent[0], /格式：\/定 序号/);
});

await okA('/定 记账抛错 → 兜底回话，不冒泡', async () => {
  const { h, sent } = makeDeps({ markOwnerTodoDone: () => { throw new Error('db locked'); } });
  assert.equal(await h(args({ plainContent: '/定 1 选A' })), true);
  assert.match(sent[0], /拍板没记上（db locked）/);
});

await okA('/定 落待执行单写日志', async () => {
  const { h, calls } = makeDeps();
  await h(args({ plainContent: '/定 1 选A' }));
  const logs = calls.filter((c) => c.name === 'log').map((c) => c.args[0]);
  assert.ok(logs.some((x) => /QQ 拍板 →/.test(x)));
});

console.log(`\n${n} 条断言全部通过`);
