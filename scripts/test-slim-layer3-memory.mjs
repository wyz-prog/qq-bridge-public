// 精简批次 B-2 判据：记忆/快照域 3 函数外移到 createMemoryDomain 工厂
// 红阶段：模块不存在 → 动态 import 抛错；接入点断言同时红。
// 教训沿用 A-2b：行为判据之外必须加逐字节 SHA256 指纹，防止实现被悄悄改文案。
import { strict as assert } from 'node:assert';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const src = join(root, 'src');
let pass = 0, fail = 0;
function ok(name, fn) {
  try { fn(); pass++; console.log(`  PASS ${name}`); }
  catch (e) { fail++; console.log(`  FAIL ${name}: ${e.message}`); }
}
async function okAsync(name, fn) {
  try { await fn(); pass++; console.log(`  PASS ${name}`); }
  catch (e) { fail++; console.log(`  FAIL ${name}: ${e.message}`); }
}

const mod = await import(pathToFileURL(join(src, 'memory/memory-domain.js')).href);
// 拆分后薄包装/惰性工厂分散在 stage-02 / 02b / 06b / 07b，聚合读入做接入点断言。
const bridge = [
  readFileSync(join(src, 'bridge.js'), 'utf8'),
  readFileSync(join(src, 'bridge-stage-02.js'), 'utf8'),
  readFileSync(join(src, 'bridge-stage-02b.js'), 'utf8'),
  readFileSync(join(src, 'bridge-stage-06b.js'), 'utf8'),
  readFileSync(join(src, 'bridge-stage-07b.js'), 'utf8'),
].join('\n');

console.log('--- 工厂结构 ---');
ok('F1 导出 createMemoryDomain', () => assert.equal(typeof mod.createMemoryDomain, 'function'));

function memoryDeps(overrides = {}) {
  const calls = { save: 0, clear: 0, wake: 0, reply: 0, sleep: 0, logs: [] };
  const deps = {
    cfg: { socialV2: { context: { inlineWakeMessages: true, wakeMessageLimit: 12 } } },
    decayTopics: () => {}, inferTopicExpiry: () => 0, lookupMemberUid: () => '',
    memoryStrength: () => 1, redactKnownTokensOnly: (s) => String(s ?? '').replace(/sk-[a-z0-9]+/g, '[REDACTED]'),
    reinforceMemory: () => {}, resolveForgetConfig: () => ({ enabled: false }),
    saveSocialV2State: () => { calls.save++; }, topicImportance: () => 1,
    topicLabel: () => '', topicSimilarity: () => 1, truncateText: (s, n) => String(s ?? '').slice(0, n),
    compactModelMessage: (m) => ({ text: String(m?.text ?? '') }), describeAge: () => '刚刚',
    getSocialV2State: () => st, isSystemNotice: () => false, localClockText: () => '12:00:00',
    log: (...a) => calls.logs.push(a.join(' ')), looksLikeDrafting: () => false,
    readThroughSeqV2: () => 0, selfDisplayName: '小吉', v2ToolEnabled: () => true,
    clearPendingWakeDrainV2: () => { calls.clear++; },
    isTimerWakeReason: () => false, pendingWakeStats: { enqueued: 0, merged: 0, expired: 0, forcedDrain: 0 },
    pendingWakeTtlMsV2: () => 60000, privateBatchWindowMs: () => 60000,
    scheduleReplyCheckV2: () => { calls.reply++; }, scheduleWakeV2: () => { calls.wake++; },
    setupSleepTimerV2: () => { calls.sleep++; }, turnDeliveredSeqs: new Map(), wakePriorityV2: () => 1,
    ...overrides,
  };
  const st = {
    unread: [], recent: [], recentMessages: [], activeTopics: [], pendingThoughts: [],
    memberImpressions: {}, profile: {}, pendingWakeReasons: [], modelSeenSeqs: [],
  };
  deps.getSocialV2State = overrides.getSocialV2State || (() => st);
  return { deps, calls, st };
}

console.log('--- appendMemoryV2 行为 ---');
await okAsync('B1 令牌被脱敏 + 保存恰好一次', async () => {
  const b = memoryDeps();
  const m = mod.createMemoryDomain(b.deps);
  m.appendMemoryV2(b.st, 'pendingThought', 'sk-abcdef 记住这个', { expiresAtMs: 1000 });
  assert.equal(b.st.pendingThoughts.length, 1);
  assert.match(b.st.pendingThoughts[0].text, /\[REDACTED\]/);
  assert.equal(b.calls.save, 1);
});
await okAsync('B2 同文 activeTopic 合并为一条', async () => {
  const b = memoryDeps();
  const m = mod.createMemoryDomain(b.deps);
  m.appendMemoryV2(b.st, 'activeTopic', '八点开饭', {});
  m.appendMemoryV2(b.st, 'activeTopic', '八点开饭', {});
  assert.equal(b.st.activeTopics.length, 1);
});

console.log('--- buildWakeSnapshotV2 行为 ---');
await okAsync('S1 无消息返回 null 由开关决定；有未读产出 packet', async () => {
  const b = memoryDeps();
  b.st.unread.push({ seq: 1, text: '你好', time: Date.now(), isSelf: false });
  const m = mod.createMemoryDomain(b.deps);
  const packet = m.buildWakeSnapshotV2('private:1');
  assert.ok(packet && typeof packet === 'object');
  assert.equal(packet.unreadCount, 1);
  assert.equal(packet.messages.length, 1);
});
await okAsync('S2 关掉内联开关返回 null', async () => {
  const b = memoryDeps({ cfg: { socialV2: { context: { inlineWakeMessages: false } } } });
  const m = mod.createMemoryDomain(b.deps);
  assert.equal(m.buildWakeSnapshotV2('private:1'), null);
});

console.log('--- replayPendingWakeReasonsV2 行为 ---');
await okAsync('R1 队列一次性取走 + 清理管道被调用', async () => {
  const b = memoryDeps();
  b.st.pendingWakeReasons.push({ reason: 'newMessage', seq: 1, at: Date.now() });
  const m = mod.createMemoryDomain(b.deps);
  m.replayPendingWakeReasonsV2('private:1');
  assert.equal(b.st.pendingWakeReasons.length, 0);
  assert.equal(b.calls.clear, 1);
});
await okAsync('R2 空队列不触发任何唤醒', async () => {
  const b = memoryDeps();
  const m = mod.createMemoryDomain(b.deps);
  m.replayPendingWakeReasonsV2('private:1');
  assert.equal(b.calls.wake + b.calls.reply + b.calls.sleep, 0);
});

console.log('--- 接入点：bridge.js 薄包装 ---');
ok('I1 引入 createMemoryDomain', () => assert.match(bridge, /import \{ createMemoryDomain \} from '\.\/memory\/memory-domain\.js'/));
ok('I2 三处原定义已删、薄包装保留', () => {
  for (const fn of ['appendMemoryV2', 'buildWakeSnapshotV2', 'replayPendingWakeReasonsV2']) {
    const wrapper = new RegExp(`function ${fn}\\([^)]*\\)\\s*\\{[\\s\\S]*?getMemoryDomain\\(\\)\\.${fn}\\([^)]*\\)\\s*;?\\s*\\}`);
    assert.match(bridge, wrapper, `${fn} 薄包装缺失或不是委托`);
  }
  for (const fn of ['appendMemoryV2', 'buildWakeSnapshotV2', 'replayPendingWakeReasonsV2']) {
    // 原函数体已外移：每个薄包装只在聚合源里出现一份（memory-domain 内部定义不算）。
    const hits = [...bridge.matchAll(new RegExp(`function ${fn}\\([^)]*\\)\\s*\\{`, 'g'))];
    assert.equal(hits.length, 1, `${fn} 定义不应有多份`);
  }
});
ok('I3 惰性工厂装配块存在', () => {
  assert.match(bridge, /let __memoryDomain = null;/);
  assert.match(bridge, /function getMemoryDomain\(\)/);
  assert.match(bridge, /__memoryDomain = createMemoryDomain\(\{/);
});
ok('I4 实现逐字节指纹（内容保真）', () => {
  const text = readFileSync(join(src, 'memory/memory-domain.js'), 'utf8');
  // 2026-12-11 C9 记忆情绪标签：按文件头约定同步更新指纹（appendMemoryV2 新增 affect 字段写入）。
  // 2026-12-11 C10 印象带证据：memberImpression 的 traits 改走 upsertTrait（含旧串迁移）。
  // 指纹按"归一成 LF 后"的字节算：仓库 core.autocrlf=true，Windows 新检出/worktree 里文件是 CRLF，
  // 直接哈希原文会得到另一个值，看起来像"实现被悄悄改了"，其实只是换行。
  // 2026-12-16 指纹更新：deferMs 的取值改为引用 APP_STATE（A29d 切片搬家后避免两份实现），
  // 内容语义未变；指纹仍只守「没有被悄悄改写」，改实现就要在这里显式换值。
  // 2026-12-19 指纹重算：记忆域整体搬到 src/memory/memory-domain.js（HEAD 里还没有这个文件，
  // 工作树新增），搬的是同一份实现，指纹作为「这个文件的内容基线」重新钉一次；
  // 钉住之后再有人悄悄改写，这里照样会红。
  // 2026-12-27 指纹重算：ec98f463（outreach 按未读队列判定）在 replayPendingWakeReasonsV2 里
  // 只加了 2 行注释（no-emotion-ledger: 解释为什么不再重复记账），实现一字未动，属「有意的显式换值」。
  // 2026-12-27 指纹重算：#206 场所判据收口，6 处内联前缀判断与 isPrivateKey 调用迁到 venueOf，
  // 分支语义等价，指纹按新实现重新钉一次。
  assert.equal(createHash('sha256').update(text.replace(/\r\n/g, '\n')).digest('hex'),
    '09e350f958b0ae8786db85771ef43693a6c90576b26a18fcba533c0e0a06bc81');
});

console.log(`\nRESULT ${pass}/${pass + fail} PASS`);
if (fail) process.exit(1);
