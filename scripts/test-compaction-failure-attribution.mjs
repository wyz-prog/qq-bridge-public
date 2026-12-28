// 压缩失败不得归因到链上当前档（2026-11-10 COMPACTION_ATTR_FIX 的回归）
//
// 现场原文（11-10 22:3x）：
//   Cannot switch to zhipu-vision/glm-4.5-flash: context compaction failed:
//   401: api key sk-wb-78...6ec6 is disabled
// 401 来自**摘要模型**（当时 summarizationProvider 还挂在 hfapi 上，hf 当天停站），
// 旧代码把它当目标档的硬故障：先按文本里的厂商标签纠偏，再 quarantineProvider(...)
// —— 结果 zhipu 整家被隔离一天（它其实好好的），会话跟着连降两档。
//
// 这条用例要钉住两件事：
//   ① 压缩失败时**任何档都不许被罚**（隔离 / 冷却 / 失败计数 / 健康分层全为 0 新增）；
//   ② 普通 401 仍然照常罚 —— 否则就是「修好了误判，顺手把真故障也放过」，
//      那比原来的 bug 更危险。所以必须有负向对照。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
let pass = 0;
let fail = 0;
const check = (name, ok, detail) => {
  if (ok) { pass += 1; console.log(`  ✓ ${name}`); } else { fail += 1; console.log(`  ✗ ${name}${detail ? ` — ${detail}` : ''}`); }
};

const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8'));
const { bridgeHarness } = await import(pathToFileURL(path.join(ROOT, 'scripts', 'audit-bridge-harness.mjs')).href);
const h = await bridgeHarness({ config: cfg });

const snapshot = () => ({
  tierQ: JSON.stringify([...h.modelTierQuarantine.entries()]),
  provQ: JSON.stringify([...h.modelProviderQuarantine.entries()]),
  cool: JSON.stringify([...h.modelTierCooldown.entries()]),
  health: JSON.stringify([...h.tierHealth.entries()].map(([k, v]) => [k, v?.streakBad ?? 0])),
});

function reset() {
  h.modelTierQuarantine.clear();
  h.modelProviderQuarantine.clear();
  h.modelTierCooldown.clear();
  h.modelChainCapFails.clear();
  h.tierHealth.clear();
  // 光标必须归零：归因取的是「失败那一刻光标指向的档」，光标漂了断言就不可复现。
  h.modelChainCursor.set(key, 0);
}

console.log('压缩失败归因：');

const key = 'private:user';
const chain0 = h.resolveModelChain(key)[0];
console.log(`  （私聊链头 = ${chain0.provider}/${chain0.model}，光标已归零）`);

// ① 主用例：压缩失败 + 401（摘要模型 key 失效）
reset();
const before = snapshot();
const compactionMsg = 'Cannot switch to zhipu-vision/glm-4.5-flash: context compaction failed: 401: api key sk-wb-78xxxx is disabled';
const r1 = h.handleModelFailure(key, compactionMsg, null);
const after = snapshot();
check('压缩失败：没有任何档位被隔离', after.tierQ === '[]', after.tierQ);
check('压缩失败：没有任何 provider 被整家隔离', after.provQ === '[]', after.provQ);
check('压缩失败：没有产生冷却', after.cool === '[]', after.cool);
check('压缩失败：没有写入健康层失败计数', after.health === before.health, after.health);
check('压缩失败：仍允许按常规路径换档（不强行停在原档）',
  typeof r1 === 'object' && r1 !== null && 'switched' in r1, JSON.stringify(r1));

// ② 负向对照：同样的 401，但**不是**压缩失败 → 必须照常罚
reset();
const plainMsg = '401: api key sk-wb-78xxxx is disabled';
h.handleModelFailure(key, plainMsg, null);
const neg = snapshot();
const penalized = neg.tierQ !== '[]' || neg.provQ !== '[]' || neg.cool !== '[]';
check('普通 401 仍然照常罚（负向对照，防止把真故障一起放过）', penalized,
  `tierQ=${neg.tierQ} provQ=${neg.provQ} cool=${neg.cool}`);

// ③ 保护名单语义没被连带改坏：hfapi 的鉴权故障只能是「30 分钟短隔离」。
//    注意这里**不是**断言「永不隔离 provider」—— 鉴权类故障按设计会给 30 分钟
//    provider 级隔离（换 key 立刻可用，按天隔离才是不允许的）。断言的是时长上限。
reset();
h.handleModelFailure(key, '401: api key sk-wb-78xxxx is disabled (hfapi)', null);
const provMap = Object.fromEntries([...h.modelProviderQuarantine.entries()]);
const hfUntil = Number(provMap.hfapi || 0);
const hfLeftMin = hfUntil ? Math.round((hfUntil - Date.now()) / 60000) : 0;
check('受保护 provider（hfapi）的鉴权故障只给 ≤31 分钟，不做天级隔离',
  !hfUntil || hfLeftMin <= 31, hfUntil ? `剩 ${hfLeftMin} 分钟` : '未隔离（也可接受）');

await h.close?.();

console.log('');
console.log(`结论：${pass} PASS / ${fail} FAIL`);
process.exit(fail === 0 ? 0 : 1);
