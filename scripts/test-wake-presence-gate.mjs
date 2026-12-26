#!/usr/bin/env node
// "一个身体"唤醒闸自检：轮到她时不该有两个地方同时醒。
import { createScheduleWakeV2 } from '../src/bridge-wake-schedule.js';

let pass = 0, fail = 0;
const ok = (n, c, extra = '') => { if (c) { pass++; console.log(`✓ ${n}${extra ? ' — ' + extra : ''}`); } else { fail++; console.log(`✗ ${n}${extra ? ' — ' + extra : ''}`); } };

function makeDeps({ presence = null } = {}) {
  const log = [];
  const sent = [];
  const pending = [];
  const states = new Map();
  const getState = (k) => {
    if (!states.has(k)) states.set(k, { lastUnreadSeq: 5, pendingWakeTimer: null, pendingWakeReason: null });
    return states.get(k);
  };
  const deps = {
    prewarmService: () => {},
    ttsConfig: () => ({}),
    log: (m) => log.push(String(m)),
    isPrivateKey: (k) => k.startsWith('private:'),
    isSessionAllowedInCurrentMode: () => true,
    getSocialV2State: getState,
    wakePriorityV2: () => 1,
    privateWakeDebounceEnabled: () => false,
    sendWakePromptV2: async (k, r) => { sent.push(`${k}:${r}`); },
    privateBatchWindowMs: () => 0,
    isConversationBusyV2: () => false,
    notePendingWakeV2: (k, st, reason, seq) => pending.push(`${k}:${reason}:${seq}`),
    cancelReplyCheckV2: () => {},
    getCfg: () => ({ ownerQQ: '<qq-id>', socialV2: {}, identity: {} }),
    getSocialV2: () => ({ paused: false }),
    // 测试里默认不开"只有一个她"，那条单独在下面测。
    singleBodyConfig: () => ({ enabled: false, primaryKey: '' }),
    selfPresenceElsewhere: (k) => (presence && presence.holder !== k ? presence : null)
  };
  return { deps, log, sent, pending };
}

const tick = () => new Promise((r) => setTimeout(r, 15));

// 1. 她在群里时，私聊不该被叫醒
{
  const { deps, log, sent, pending } = makeDeps({ presence: { holder: 'group:<group-id>', remainingSec: 60 } });
  const schedule = createScheduleWakeV2(deps);
  schedule('private:<qq-id>', 'question');
  await tick();
  ok('她在群里时，别的私聊不叫醒', sent.length === 0, `sent=${JSON.stringify(sent)}`);
  ok('改成记一条"有人找你"', pending.length === 1 && pending[0].startsWith('private:<qq-id>:question'), pending[0]);
  ok('日志说清她在哪儿、还剩多久', log.some((l) => /她正在 group:<group-id> 那边（还剩 60s）/.test(l)), log.find((l) => /她正在/.test(l)) || '无');
}

// 2. 她就在这个会话里 → 正常唤醒
{
  const { deps, sent } = makeDeps({ presence: { holder: 'private:<qq-id>', remainingSec: 60 } });
  const schedule = createScheduleWakeV2(deps);
  schedule('private:<qq-id>', 'question');
  await tick();
  ok('同一处照常唤醒', sent.length === 1, JSON.stringify(sent));
}

// 3. 没人在跑 → 正常唤醒
{
  const { deps, sent } = makeDeps({ presence: null });
  const schedule = createScheduleWakeV2(deps);
  schedule('group:<group-id>', 'atMention', { deferMs: 0 });
  await tick();
  ok('没人在跑时照常唤醒', sent.length === 1, JSON.stringify(sent));
}

// 4. 老大的私聊例外：他在别处说话也要把人叫回来
{
  const { deps, sent } = makeDeps({ presence: { holder: 'group:<group-id>', remainingSec: 88 } });
  const schedule = createScheduleWakeV2(deps);
  schedule('private:<qq-id>', 'question');
  await tick();
  ok('老大的私聊永远能叫醒她', sent.length === 1, JSON.stringify(sent));
}

// 5. force（排队超时让位）绕过闸
{
  const { deps, sent } = makeDeps({ presence: { holder: 'group:1', remainingSec: 88 } });
  const schedule = createScheduleWakeV2(deps);
  schedule('private:9', 'timeout', { force: true });
  await tick();
  ok('force 时不挡', sent.length === 1, JSON.stringify(sent));
}

// 6. 只有一个她：群和别的私聊不再各起一个她，只记一笔
{
  const { deps, sent, pending, log } = makeDeps({ presence: null });
  deps.singleBodyConfig = () => ({ enabled: true, primaryKey: 'private:<qq-id>' });
  const schedule = createScheduleWakeV2(deps);
  schedule('group:<group-id>', 'atMention', { deferMs: 0 });
  schedule('private:<qq-id>', 'question');
  schedule('private:<qq-id>', 'question');
  await tick();
  ok('只有一个她：群不另起一个她', sent.length === 1 && sent[0].startsWith('private:<qq-id>'), JSON.stringify(sent));
  ok('别的地方只记一笔', pending.length === 2, JSON.stringify(pending));
  ok('日志说清她在哪儿', log.some((l) => /只有一个她：现在在 private:<qq-id>/.test(l)), log.find((l) => /只有一个她/.test(l)) || '无');
}

// 7~9（2026-12-20 补）：上面 1~6 全靠注入 deps.singleBodyConfig / deps.selfPresenceElsewhere 走，
// 于是 bridge-wake-schedule.js 里那两个**内部实现**一行没执行 —— CI 覆盖率棘轮当场报
// 「bridge-wake-schedule.js 行 100%→86.34%、函数 83.33%→66.67%」。这里改成不注入，
// 在临时目录里真写 state/self/single-body.json 与 state/self/presence.json 把三条分支钉住。
// （S 还没被启动过，所以 `S?.STATE_DIR || 'state'` 取的是相对路径 'state'，chdir 到临时目录即可。）
{
  const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const cwd0 = process.cwd();
  const mk = () => { const d = mkdtempSync(join(tmpdir(), 'wake-gate-')); mkdirSync(join(d, 'state', 'self'), { recursive: true }); return d; };

  // 7a. single-body.json 不存在 = 关着（安全默认），群照常唤醒
  {
    const d = mk();
    process.chdir(d);
    const { deps, sent } = makeDeps({ presence: null });
    deps.singleBodyConfig = undefined;   // 走内部实现
    createScheduleWakeV2(deps)('group:<group-id>', 'atMention', { deferMs: 0 });
    await tick();
    ok('single-body.json 不存在 → 当关着，群照常唤醒', sent.length === 1, JSON.stringify(sent));
    process.chdir(cwd0); rmSync(d, { recursive: true, force: true });
  }

  // 7b. single-body.json 写坏了 → catch 分支，当关着（不抛）
  {
    const d = mk();
    writeFileSync(join(d, 'state', 'self', 'single-body.json'), '{坏 json', 'utf8');
    process.chdir(d);
    const { deps, sent } = makeDeps({ presence: null });
    deps.singleBodyConfig = undefined;
    createScheduleWakeV2(deps)('group:<group-id>', 'atMention', { deferMs: 0 });
    await tick();
    ok('single-body.json 是坏 JSON → 当关着，不抛也不挡', sent.length === 1, JSON.stringify(sent));
    process.chdir(cwd0); rmSync(d, { recursive: true, force: true });
  }

  // 7c. enabled:true 且 key 不是 primaryKey → 只记一笔
  {
    const d = mk();
    writeFileSync(join(d, 'state', 'self', 'single-body.json'), JSON.stringify({ enabled: true, primaryKey: 'private:<qq-id>' }), 'utf8');
    process.chdir(d);
    const { deps, sent, pending } = makeDeps({ presence: null });
    deps.singleBodyConfig = undefined;
    createScheduleWakeV2(deps)('group:<group-id>', 'atMention', { deferMs: 0 });
    await tick();
    ok('真读 single-body.json：群不另起一个她', sent.length === 0, JSON.stringify(sent));
    ok('真读 single-body.json：记一笔 pending', pending.length === 1, JSON.stringify(pending));
    process.chdir(cwd0); rmSync(d, { recursive: true, force: true });
  }

  // 8. 不注入 presenceElsewhere：真读 presence.json
  {
    const d = mk();
    const now = Date.now();
    writeFileSync(join(d, 'state', 'self', 'presence.json'), JSON.stringify({ holder: 'group:<group-id>', hb: now, ttlMs: 90_000 }), 'utf8');
    process.chdir(d);
    const { deps, sent, pending } = makeDeps({ presence: null });
    deps.selfPresenceElsewhere = undefined;
    createScheduleWakeV2(deps)('private:<qq-id>', 'question');
    await tick();
    ok('真读 presence.json：她在群里时私聊不叫醒', sent.length === 0, JSON.stringify(sent));
    ok('真读 presence.json：改成记一笔', pending.length === 1, JSON.stringify(pending));
    process.chdir(cwd0); rmSync(d, { recursive: true, force: true });
  }

  // 8b. presence 心跳过期 → 当没人在跑，正常唤醒
  {
    const d = mk();
    const now = Date.now();
    writeFileSync(join(d, 'state', 'self', 'presence.json'), JSON.stringify({ holder: 'group:1', hb: now - 120_000, ttlMs: 90_000 }), 'utf8');
    process.chdir(d);
    const { deps, sent } = makeDeps({ presence: null });
    deps.selfPresenceElsewhere = undefined;
    createScheduleWakeV2(deps)('private:<qq-id>', 'question');
    await tick();
    ok('presence 已过期 → 照常唤醒', sent.length === 1, JSON.stringify(sent));
    process.chdir(cwd0); rmSync(d, { recursive: true, force: true });
  }

  // 9. identity.wakeRespectsPresence=false → 这道闸整个关掉
  {
    const { deps, sent } = makeDeps({ presence: { holder: 'group:<group-id>', remainingSec: 60 } });
    deps.getCfg = () => ({ ownerQQ: '<qq-id>', socialV2: {}, identity: { wakeRespectsPresence: false } });
    createScheduleWakeV2(deps)('private:<qq-id>', 'question');
    await tick();
    ok('wakeRespectsPresence=false 时不挡', sent.length === 1, JSON.stringify(sent));
  }
}

console.log(`\n${fail === 0 ? '全部通过' : '有失败'}：${pass}/${pass + fail}`);
process.exit(fail === 0 ? 0 : 1);
