// 三层注入（记忆存储/注入分离）回归测试
//
// 背景（2026-11-12，老大要求「老对话不以完整形式进入注入」）：
//   桥接注入从「每轮把最近 40 轮逐条原文整段塞 prompt」改为三层：
//     · 固定档案（常驻，dsh-our-memory.js 独立注入）
//     · 按天滚动摘要（DSH 侧 memory-digest + 桥接侧 dsh-world-memory 读 archive.sqlite 真源）
//     · 最近窗口原文（private 12 / group 20 条）
//
// 本测试锁死「三层已生效、不回退到旧单层」：
//   · config.json 三层参数真值
//   · bridge.js 三层注入日志标志（老格式「关系压缩摘要」已弃用）
//   · dsh-world-memory.js 从 memory-tiers.js 装配、读 archive.sqlite 真源
//
// 为什么必须守门：dsh-world 在 node_modules，DSH 升级会覆盖手写补丁 → 三层静默回退成
// 旧单层注入（老对话又整段进 prompt），平时无感，直到上下文暴涨才暴露。

import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert';
import { buildRollingSummary, buildTieredMemoryBlock } from '../src/memory/memory-tiers.js';
import { bridgeSource } from './lib/bridge-source.mjs';

let pass = 0;
let fail = 0;
function check(name, fn) {
  try {
    fn();
    pass++;
    console.log(`  ✓ ${name}`);
  } catch (e) {
    fail++;
    console.log(`  ✗ ${name}\n      ${e.message}`);
  }
}

const ROOT = path.resolve(new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8'));
const bridgeSrc = bridgeSource();
const memSrc = fs.readFileSync(path.join(ROOT, 'src', 'dsh/dsh-world-memory.js'), 'utf8');

console.log('\n[1] config.json 三层参数真值');
check('socialV2.memoryTiers.summaryDays === 7', () => {
  assert.strictEqual(cfg?.socialV2?.memoryTiers?.summaryDays, 7, `实际 ${cfg?.socialV2?.memoryTiers?.summaryDays}`);
});
check('socialV2.memoryTiers.summaryMaxChars === 1800', () => {
  assert.strictEqual(cfg?.socialV2?.memoryTiers?.summaryMaxChars, 1800, `实际 ${cfg?.socialV2?.memoryTiers?.summaryMaxChars}`);
});
check('socialV2.memoryTiers.windowRecords === 12', () => {
  assert.strictEqual(cfg?.socialV2?.memoryTiers?.windowRecords, 12, `实际 ${cfg?.socialV2?.memoryTiers?.windowRecords}`);
});
check('private 最近窗口 worldMemoryLimit === 12', () => {
  assert.strictEqual(cfg?.socialV2?.scope?.private?.worldMemoryLimit, 12, `实际 ${cfg?.socialV2?.scope?.private?.worldMemoryLimit}`);
});
check('group 最近窗口 worldMemoryLimit === 20', () => {
  assert.strictEqual(cfg?.socialV2?.scope?.group?.worldMemoryLimit, 20, `实际 ${cfg?.socialV2?.scope?.group?.worldMemoryLimit}`);
});

console.log('\n[2] 桥接注入逻辑走三层（防回退到旧单层）');
check('注入走三层装配 + 增量水位（防回退到旧单层/每轮全量）', () => {
  assert.match(bridgeSrc, /buildWorldMemoryParts/, 'bridge.js 没有走三层结构化装配');
  assert.match(bridgeSrc, /buildTieredMemoryBlock/, 'bridge.js 没有拼三层注入块');
  assert.match(bridgeSrc, /记忆·三层·增量/, 'bridge.js 没有增量注入标志');
  assert.match(bridgeSrc, /tiers\.incremental !== false/, 'bridge.js 没有增量开关（无法一键回滚）');
  assert.match(bridgeSrc, /injectMemo/, 'bridge.js 没有落盘的注入水位');
});
check('2026-11-12 三层改造注释存在（区分旧单层）', () => {
  assert.ok(bridgeSrc.includes('2026-11-12 三层注入'), 'bridge.js 未见三层改造标记');
});

console.log('\n[2b] 小道钥匙物理隔离（2026-11-19）');
check('钥匙只走 owner 私聊注入：xdHint 在 isOwnerPrivateKey 守卫体内、token 不落源码/共享页', () => {
  const xd = fs.readFileSync('/home/user/.dsh/worlds/default/room/.xd-key', 'utf8').trim();
  assert.match(bridgeSrc, /xdKeyPrivate/, 'bridge.js 没有读 socialV2.xdKeyPrivate');
  assert.match(bridgeSrc, /【小道·钥匙】/, 'bridge.js 缺【小道·钥匙】注入行');
  const guardIdx = bridgeSrc.indexOf('if (isOwnerPrivateKey(key))');
  const hintIdx = bridgeSrc.indexOf('const xdHint');
  assert.ok(guardIdx > 0 && hintIdx > guardIdx, 'xdHint 不在 isOwnerPrivateKey 守卫的函数体内（会漏进群聊）');
  assert.ok(!bridgeSrc.includes(xd), 'bridge.js 源码不得硬编码 token（要走 config）');
  const cfg = JSON.parse(fs.readFileSync('D:/qq-bridge/config.json', 'utf8'));
  assert.ok(cfg.socialV2?.xdKeyPrivate === xd, 'config.socialV2.xdKeyPrivate 与 .xd-key 不一致');
  const page = fs.readFileSync('/home/user/.dsh/worlds/default/room/给那边的我.md', 'utf8');
  assert.ok(!page.includes(xd), '共享钥匙页里不得出现 token 明文');
});
console.log('\n[3] 桥接侧三层装配真源');
check('dsh-world-memory.js 从 memory-tiers.js 装配纯函数层', () => {
  assert.ok(memSrc.includes("from '../memory/memory-tiers.js'"), 'dsh-world-memory.js 未引入 memory-tiers.js');
});
check('dsh-world-memory.js 读 archive.sqlite（滚动摘要真源）', () => {
  assert.ok(memSrc.includes('archive.sqlite'), 'dsh-world-memory.js 未读 archive.sqlite');
});
check('memory-tiers.js 纯函数层文件存在', () => {
  assert.ok(fs.existsSync(path.join(ROOT, 'src', 'memory/memory-tiers.js')), 'src/memory/memory-tiers.js 缺失');
});
check('memory-tiers.js 含 selectDigestDays（按天滚动摘要核心）', () => {
  const tiersSrc = fs.readFileSync(path.join(ROOT, 'src', 'memory/memory-tiers.js'), 'utf8');
  assert.ok(/selectDigestDays|deterministicDayLine/.test(tiersSrc), 'memory-tiers.js 未含摘要选取函数');
});

console.log('\n[4] 按天合并：digest 断更时用归档摘录补缺（2026-11-17）');
check('digest 停在旧日期时，中间缺的天必须由归档摘录补上', () => {
  const r = buildRollingSummary({
    digestEntries: [{ day: '2026-10-28', text: '模型写的旧摘要', src: 'llm' }],
    olderRecords: [
      { at: '2026-11-17 10:00', content: '今天聊了记忆注入' },
      { at: '2026-11-16 09:00', content: '昨天聊了轮换' },
    ],
    days: 7,
    maxChars: 1800,
  });
  // 2026-11-17 起按自然日切窗：20 天前的 10-28 不该算「最近 7 天」，应落到周摘要
  assert.ok(!r.text.includes('10-28'), `旧摘要不该进 7 天窗口：${r.text}`);
  assert.ok(String(r.rollup?.text || '').includes('10-28'), `旧摘要应进周摘要：${r.rollup?.text}`);
  assert.ok(r.text.includes('11-17'), `漏了 11-17 归档摘录：${r.text}`);
  assert.ok(r.text.includes('11-16'), `漏了 11-16 归档摘录：${r.text}`);
  assert.strictEqual(r.source, 'archive-clip', `这 3 天里只有归档摘录，来源应为 archive-clip，实际 ${r.source}`);
  assert.strictEqual(r.days, 2, `7 天窗口应只含 11-16/11-17 两天，实际 ${r.days}`);
});
check('同一天 digest 优先，不被归档摘录覆盖', () => {
  const r = buildRollingSummary({
    digestEntries: [{ day: '2026-11-17', text: '模型摘要优先' }],
    olderRecords: [{ at: '2026-11-17 10:00', content: '归档原文' }],
    days: 7,
    maxChars: 1800,
  });
  assert.ok(r.text.includes('模型摘要优先'), `digest 被覆盖：${r.text}`);
  assert.ok(!r.text.includes('归档原文'), `归档摘录不该同天再出现：${r.text}`);
  assert.strictEqual(r.source, 'digest', `来源应为 digest，实际 ${r.source}`);
});

console.log('\n[5] 周折叠：7 天之外的旧摘要不能凭空消失（2026-11-17）');
check('90 天前的 digest 条目进 rollup，不进 7 天摘要', () => {
  const r = buildRollingSummary({
    digestEntries: [
      { day: '2026-11-17', text: '今天的事' },
      { day: '2026-09-01', text: '很久以前定过一件事' },
      { day: '2026-09-03', text: '同一周又补了一句' },
    ],
    olderRecords: [],
    days: 7,
    maxChars: 1800,
  });
  if (!r.text.includes('11-17')) throw new Error(`7 天摘要缺当天：${r.text}`);
  if (r.text.includes('09-01')) throw new Error('90 天前的条目不该挤进 7 天摘要');
  if (!r.rollup?.text?.includes('09-01')) throw new Error(`周摘要缺 09-01：${r.rollup?.text}`);
  if (r.rollup.weeks < 1) throw new Error('周数应 ≥1');
});
check('注入块里出现「更早的周摘要」段', () => {
  const block = buildTieredMemoryBlock({
    records: [],
    summary: { text: '11-17 今天的事', source: 'digest', days: 1, rollup: { text: '09-01~09-03 旧要点', weeks: 1, source: 'digest-week' } },
  });
  if (!block.includes('更早的周摘要')) throw new Error('注入块没渲染周摘要');
  if (!block.includes('09-01~09-03')) throw new Error('周摘要正文丢了');
});

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
