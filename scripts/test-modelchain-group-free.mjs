// 回归测试：群聊禁付费天花板（2026-11-04 老大要求）
//
// 守的规则：
//   ① group: 会话的可用链里**一个付费档都没有**，哪怕链被重排、付费档挪到链头；
//   ② private: 会话仍能看到完整链（含付费兜底），不受影响；
//   ③ 旧状态里残留的付费档下标（如 8）必须被夹回免费段；
//   ④ 选档 / 升档 / 1261 升窗 三个入口都不许返回付费档；
//   ⑤ kindCeiling 三种写法（before-paid / 数字 / "provider/model"）行为一致；
//   ⑥ 降级「后续无路」时要回绕扫链头可用档（2026-11-04 20:12 魔塔 QUOTA 线上故障）。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { bridgeHarness } from './audit-bridge-harness.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

let pass = 0, fail = 0;
function check(name, cond, extra = '') {
  if (cond) { pass += 1; console.log(`  \u2713 ${name}`); }
  else { fail += 1; console.log(`  \u2717 ${name}${extra ? ` —— ${extra}` : ''}`); }
}

const h = await bridgeHarness({});
const {
  cfg, resolveModelChain, rawChain, chainSignature, kindCeilingOf, clampKindCeiling,
  chainIndexForContext, pickUpgradeTarget, advanceModelChain, modelChainCursor, modelTierQuarantine,
  modelProviderQuarantine, modelTierCooldown, quotaMonitorState,
} = h;

const PAID = ['bailian/deepseek-v4.1-flash', 'bailian/qwen-flash', 'hfapi/glm-5.3-flash'];
const FREE = [
  { provider: 'zhipu', model: 'glm-4.5-flash' },
  { provider: 'zhipu', model: 'glm-4.7-flash' },
  { provider: 'hfapi', model: 'hy3' },
  { provider: 'longcat', model: 'LongCat-2.5-Preview' },
  { provider: 'modelscope', model: 'ZhipuAI/GLM-5.2' },
  { provider: 'modelscope', model: 'Qwen/Qwen3.5-397B-A17B' },
];
const PAID_TIERS = [
  { provider: 'bailian', model: 'deepseek-v4.1-flash' },
  { provider: 'bailian', model: 'qwen-flash' },
  { provider: 'hfapi', model: 'glm-5.3-flash' },
];
const BASE_POLICY = {
  restoreMs: 10 * 60_000, probeRestoreMs: 3 * 60_000, probeMaxQuietMs: 60 * 60_000,
  capFallbackN: 3, probeIntervalMs: 20 * 60_000, demotedProbeIntervalMs: 5 * 60_000,
  allFailCooldownMs: 5 * 60_000, protectedProviders: ['hfapi'],
  accountLevelProviders: ['hfapi', 'bailian'],
};
const setPolicy = (kindCeiling) => {
  cfg.dsh.modelChainPolicy = {
    ...BASE_POLICY, paidTiers: PAID, paidProviders: ['bailian', 'deepseek-account'], kindCeiling,
  };
};
const tierName = (e) => `${e.provider}/${e.model}`;
const hasPaid = (chain) => chain.some((e) => PAID.includes(tierName(e)));
const clearState = () => {
  modelTierQuarantine.clear();
  modelProviderQuarantine.clear();
  modelTierCooldown.clear();
  modelChainCursor.clear();
  quotaMonitorState.tiers = {};
};
const G = 'group:<group-id>';
const P = 'private:<qq-id>';

try {
// ── ① / ② 基础：群聊只剩免费档，私聊保留全链 ─────────────────────────────
cfg.dsh.modelChain = [...FREE, ...PAID_TIERS];
setPolicy({ group: 'before-paid' });
clearState();

let g = resolveModelChain(G);
let p = resolveModelChain(P);
check('群聊链恰好 6 档（全部免费）', g.length === FREE.length, `实际 ${g.length}`);
check('群聊链不含任何付费档', !hasPaid(g), g.map(tierName).join(','));
check('群聊保留 1M 大窗免费档（GLM-5.2 / LongCat）',
  g.some((e) => e.model === 'ZhipuAI/GLM-5.2') && g.some((e) => e.model === 'LongCat-2.5-Preview'));
check('私聊链仍是完整 9 档', p.length === FREE.length + PAID_TIERS.length, `实际 ${p.length}`);
check('私聊链保留 3 个付费兜底', hasPaid(p));
check('群聊天花板 = 5', kindCeilingOf(G) === 5, `实际 ${kindCeilingOf(G)}`);
check('私聊天花板 = 不限制', kindCeilingOf(P) === Infinity);
check('群聊/私聊链指纹不同（旧光标会作废重评）', chainSignature(G) !== chainSignature(P));

// ── ③ 链重排健壮性：付费档挪到链头也必须被剔除 ──────────────────────────
cfg.dsh.modelChain = [PAID_TIERS[0], FREE[0], PAID_TIERS[1], FREE[1], FREE[2], FREE[3], FREE[4], FREE[5], PAID_TIERS[2]];
g = resolveModelChain(G);
p = resolveModelChain(P);
check('付费档挪到链头后，群聊链仍无付费档', !hasPaid(g), g.map(tierName).join(','));
check('付费档挪到链头后，群聊仍是 6 个免费档', g.length === FREE.length, `实际 ${g.length}`);
check('付费档挪到链头后，私聊仍看到全链 9 档', p.length === 9);
// 新增一个「名单里没点名」的付费 provider 型号：靠 paidProviders 兜底也必须被排除
cfg.dsh.modelChain = [...FREE, ...PAID_TIERS, { provider: 'deepseek-account', model: 'deepseek-flash' }];
g = resolveModelChain(G);
p = resolveModelChain(P);
check('新增付费 provider 型号 → 群聊仍自动排除（paidProviders 兜底）',
  !g.some((e) => e.provider === 'deepseek-account') && g.length === FREE.length, g.map(tierName).join(','));
check('新增付费 provider 型号 → 私聊仍可兜底', p.length === 10);
cfg.dsh.modelChain = [...FREE, ...PAID_TIERS]; // 还原

// ── ④ 数字 / 字符串写法 ──────────────────────────────────────────────────
setPolicy({ group: 3 });
check('数字天花板 group:3 → 链长 4', resolveModelChain(G).length === 4);
check('数字天花板 group:3 → kindCeilingOf=3', kindCeilingOf(G) === 3);
setPolicy({ group: 'longcat/LongCat-2.5-Preview' });
check('字符串天花板 → 定位到 index 3，链长 4', resolveModelChain(G).length === 4);
setPolicy({ group: 'before-paid' });

// ── ⑤ 旧状态残留下标 / 三个选档入口都不得越界 ────────────────────────────
clearState();
modelChainCursor.set(G, 8); // 模拟线上残留的付费档光标
const clamped = clampKindCeiling(G, 8);
check('旧光标 8 被夹回免费段（≤5）', clamped <= 5, `实际 ${clamped}`);
const idxFromContext = chainIndexForContext(G, 900_000); // 假装上下文 900K
check('大上下文选档仍落在免费段（≤5）', idxFromContext <= 5, `实际 ${idxFromContext}`);
const upTarget = pickUpgradeTarget(G, 5);
check('升档目标落在免费段（<5 且不指向付费档）',
  upTarget >= 0 && upTarget < 5 && !PAID.includes(tierName(resolveModelChain(G)[upTarget])),
  `实际 ${upTarget}`);
check('原始链(rawChain)未被污染，仍是 9 档', rawChain(G).length === 9);

// ── ⑥ 免费段全被隔离时：宁可停住也不许滑到付费 ──────────────────────────
clearState();
for (const e of resolveModelChain(G)) modelTierQuarantine.set(tierName(e), Date.now() + 3600_000);
const stuck = clampKindCeiling(G, 8);
check('免费档全隔离时仍不越界（≤5）', stuck <= 5, `实际 ${stuck}`);
check('免费档全隔离时 group 链依旧不含付费档', !hasPaid(resolveModelChain(G)));

// ── ⑦ 线上真实配置快照：防止「测试全绿但生产 config 被改坏」──────────────
const live = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8'));
cfg.dsh.modelChain = live.dsh.modelChain;
cfg.dsh.modelChainByKey = live.dsh.modelChainByKey || {};
cfg.dsh.modelChainPolicy = live.dsh.modelChainPolicy || {};
cfg.dsh.modelWindows = live.dsh.modelWindows || {};
// 2026-11-11：线上快照必须一并拷私聊链与排除名单，否则「私聊仍能看到完整链」这条
// 断言测的是 harness 的默认空链，不是生产配置（群聊收敛成纯智谱后就会误报）。
cfg.dsh.privateChain = live.dsh.privateChain;
cfg.dsh.privateExcludeProviders = live.dsh.privateExcludeProviders || [];
cfg.dsh.internalExcludeProviders = live.dsh.internalExcludeProviders || [];
clearState();
const liveG = resolveModelChain(G).map(tierName);
const liveP = resolveModelChain(P).map(tierName);
const livePaid = new Set(live.dsh.modelChainPolicy?.paidTiers || []);
const livePaidProviders = live.dsh.modelChainPolicy?.paidProviders || [];
check('线上 config：群聊链无任何付费档',
  !liveG.some((t) => livePaid.has(t) || livePaidProviders.includes(t.split('/')[0])), liveG.join(','));
// 2026-12-05 老大令「群聊先用智谱免费档和 loomy 顶」：群聊链头两档必须是
// zhipu/glm-4.7-flash（全库唯一合格智谱聊天免费档）打头 + router/loomy-glm 第二。
//
// 2026-12-11 改：这条原先把「第二档必须是 loomy」也钉死了，loomy 后来被摘掉，
// 断言就红了——但它守的其实是**链首用智谱免费档**，不是 loomy 的座次。
// 松成「链首是智谱档」，末位顺序交给上面的「无付费档」那条守。
// 2026-12-16：12-11 起群聊链首是本地网关别名 gwchat/group（网关自己按内部顺序换真档），
// 不再是写死的 zhipu/glm-4.7-flash。原意「群聊打头不花现金」仍成立——网关层是桥自己
// （127.0.0.1:3100），不产生第三方费用（ADR-0032 已核对 privateChain 无按量付费档），
// 真档顺序由「群聊链无任何付费档」那条继续守。
{
  const head = String(liveG[0] || '');
  check('线上 config：群聊链首为免费档（智谱免费档或本地网关别名）',
    head.startsWith('zhipu/') || head === 'gwchat/group',
    `实际链首：${head || '（无）'}`);
}
// 2026-11-11 20:10：原断言是「私聊档数 > 群聊档数」，用档数代理「私聊有付费兜底」。
// 按需分配收敛后两条链都是 4 档，档数代理失效 → 改成直接断言「私聊确实含付费档」。
// 2026-11-15 00:1x 老大改口径：「把百炼从模型链里摘出来吧，只由我手动触发」。
// 于是「私聊保留付费兜底」这条策略本身被取消，断言反过来：私聊链**不该**再自动落到付费档，
// 且百炼必须登记在 privateExcludeProviders 里（否则 remainder 会把它续接回链尾，
// 表面删了实际照样会自动降级过去）。百炼 provider 仍留在 providers 里，手动选档不受影响。
// 2026-12-01：这条断言的口径要按后来两次拍板收窄，不能再用「私聊链一律不许有付费档」——
//   11-15 那条原意是「**百炼**只由老大手动触发，别让链自动掉进 ¥ 计费的档」；
//   11-30 22:09 老大又点名「dumate 你按他的限制也分配下」，于是 dumate/deepseek-v41-flash
//   作为**链尾兜底**进了私聊链（paidTiers 登记是为了把它从群聊剔除 + 并发压到 1，
//   见 config 的 privateChainNote）。
// 所以改成守三件更实的事：① 百炼不许回私聊链；② 私聊链上的付费档只允许点名白名单里的
// 那几档（今天只有 dumate，谁再加就得先改这张表）；③ paidTiers 必须真的登记了它，
// 否则群聊 before-paid 过滤会漏掉（这才是会烧钱的那一头）。
const PRIVATE_PAID_ALLOWED = new Set(['dumate/deepseek-v41-flash']); // 11-30 22:09 老大点名的链尾兜底
const privPaid = liveP.filter((t) => livePaid.has(t) || livePaidProviders.includes(t.split('/')[0]));
check('线上 config：百炼不在私聊链（只由老大手动触发）',
  !liveP.some((t) => String(t).startsWith('bailian/')), liveP.join(','));
check('线上 config：私聊链上的付费档只有点名白名单（其余不许自动落）',
  privPaid.every((t) => PRIVATE_PAID_ALLOWED.has(t)), privPaid.join(',') || '（无）');
check('线上 config：白名单里的付费兜底确实登记在 paidTiers（群聊才剔得掉）',
  [...PRIVATE_PAID_ALLOWED].every((t) => livePaid.has(t) || !liveP.includes(t)),
  JSON.stringify([...PRIVATE_PAID_ALLOWED]));
check('线上 config：百炼已登记进 privateExcludeProviders（堵 remainder 续接）',
  (live.dsh.privateExcludeProviders || []).includes('bailian'),
  JSON.stringify(live.dsh.privateExcludeProviders || []));
// 老大门槛「最少 124K 窗口才接」：群聊免费段里必须有 ≥124K 的档，否则群聊会频繁 1261
const MIN_WIN = 124 * 1024;
const bigFree = liveG.filter((t) => Number(live.dsh.modelWindows?.[t] || 0) >= MIN_WIN);
check('线上 config：群聊免费段仍有 ≥124K 大窗档', bigFree.length > 0,
  `符合的：${bigFree.join(',') || '无'}`);
// 2026-11-17：our-free-model 的聚合档上游不公布窗口（/v1/models 无 context_length），
// 只允许它待在链尾做最后一档兜底；其余任何档仍必须 ≥124K —— 小窗口混进中间段才是真问题。
check('线上 config：群聊免费段除链尾兜底外每档都 ≥124K',
  liveG.every((t, i) => {
    const w = Number(live.dsh.modelWindows?.[t] || 0);
    if (w >= MIN_WIN) return true;
    return w === 0 && i === liveG.length - 1 && t.startsWith('our-free-model/');
  }),
  liveG.map((t) => `${t}=${live.dsh.modelWindows?.[t] ?? '未配'}`).join(' '));

// ── ⑧ 降级回绕（2026-11-04 20:12 线上故障：QUOTA 了却没自动换别的）────────
// 现场：群聊免费段 6 档，光标在 [4] GLM-5.2；后面 [5] 同厂连坐被隔离，
// 链头 [0] zhipu/glm-4.5-flash 探针 ok —— 但旧降级只往链尾扫，直接宣布「无档可换」。
cfg.dsh.modelChain = [...FREE, ...PAID_TIERS];
setPolicy({ group: 'before-paid' });
const gChain = resolveModelChain(G);

clearState();
for (let i = 1; i < gChain.length; i += 1) modelTierQuarantine.set(tierName(gChain[i]), Date.now() + 3600_000);
modelChainCursor.set(G, 4);
const rewound = advanceModelChain(G, '额度用尽');
check('后续无路时回绕到链头可用档（不再干等 QUOTA）',
  !!rewound && tierName(rewound) === tierName(gChain[0]), rewound ? tierName(rewound) : 'null');
check('回绕后光标落在 [0]', modelChainCursor.get(G) === 0);
check('回绕结果仍是免费档（群聊禁付费不破）', !!rewound && !PAID.includes(tierName(rewound)));

// 链尾也要能回绕：旧代码 current >= chain.length-1 直接 return null。
clearState();
for (let i = 1; i < gChain.length; i += 1) modelTierQuarantine.set(tierName(gChain[i]), Date.now() + 3600_000);
modelChainCursor.set(G, gChain.length - 1);
const rewoundTail = advanceModelChain(G, '已在链尾');
check('光标已在链尾也能回绕到链头（不再直接放弃）',
  !!rewoundTail && tierName(rewoundTail) === tierName(gChain[0]), rewoundTail ? tierName(rewoundTail) : 'null');

// 全链都挂时仍必须返回 null，交给 parkOnAllFailed 静默，不许硬选一个隔离档。
clearState();
for (const e of gChain) modelTierQuarantine.set(tierName(e), Date.now() + 3600_000);
modelChainCursor.set(G, 4);
check('全链隔离时仍返回 null（不瞎换、不越界）', advanceModelChain(G, '全链不可用') === null);

// ── ⑨ 限免档到期自动撤（「等到付费了再去掉」的工程化保障）──────────────
cfg.dsh.modelChain = live.dsh.modelChain;
const livePolicy = live.dsh.modelChainPolicy || {};
const liveLimited = livePolicy.limitedFreeTiers || [];
const expTs = Date.parse(String(livePolicy.limitedFreeExpiresAt || ''));
check('线上 config：限免到期日有效且尚未到期',
  Number.isFinite(expTs) && expTs > Date.now(), String(livePolicy.limitedFreeExpiresAt));
// 名单允许为空（2026-11-04 21:00 TokenHub 两档限免全耗尽已整体撤档）。
// 空名单时反过来断言「链里确实没有该 provider 的档」，防止撤档不干净。
// 2026-11-13 修：原判据只查群聊链 + 私聊链，漏了杂活链 —— 而 router/loomy-spark
// 只在杂活链里（housekeepingChain 第 3 档），于是「名单里有、两条链都找不到」恒红，
// 误报成「限免名单与链不一致」。补上杂活链后，这条断言才真的在查「名单里的档还活着吗」。
const liveHK = (live.dsh.housekeepingChain || []).map((e) => `${e.provider}/${e.model}`);
// 2026-11-17：同一坑再踩一次 —— 恢复 loomy 后 router/loomy-spark 只挂在内部链尾，
// 而这里只查群聊/私聊/杂活三条链，于是「名单里有、链上找不到」又误报成不一致。补内部链。
const liveIN = (live.dsh.internalChain || []).map((e) => `${e.provider}/${e.model}`);
// 2026-12-27：gwchat/* 是网关别名（gateway-routing.gatewayChainOf），DSH 发别名、网关内部按
// private:__gateway__ / group:__gateway__ 键展开真实链。限免名单里既有 byKey 别名档
// （gwchat/group、gwchat/private），也有 privateChain/全局链尾兜底档（如 loomy-direct）；
// 只按真实会话键解析会被 byKey 别名旁路、漏看 privateChain，把尾兜底档误判成「链上找不到」。
// 两套来源都纳入。
const gwP = resolveModelChain('private:__gateway__').map(tierName);
const gwG = resolveModelChain('group:__gateway__').map(tierName);
const liveAll = [...liveG, ...liveP, ...gwG, ...gwP, ...liveHK, ...liveIN];
check('线上 config：限免名单与链一致（允许空名单）',
  liveLimited.length > 0
    ? liveLimited.every((t) => liveAll.includes(t))
    : !liveAll.some((t) => t.startsWith('tokenhub/')),
  liveLimited.length ? liveLimited.join(',') : '(空名单：TokenHub 已整体撤档)');

// 机制验证不依赖线上是否还有活跃限免档：临时把链里一个免费档标成限免档，
// 分别测「已到期 → 撤掉」与「未到期 → 恢复」，这样以后再撤档也不会误报红灯。
clearState();
const allFreeNow = [...resolveModelChain(G), ...resolveModelChain(P)].map(tierName);
const probeTier = allFreeNow[1] || allFreeNow[0];
const probeBase = { ...livePolicy, limitedFreeTiers: [probeTier] };
cfg.dsh.modelChainPolicy = { ...probeBase, limitedFreeExpiresAt: '2020-01-01' };
const expiredChain = [...resolveModelChain(G), ...resolveModelChain(P)].map(tierName);
check('到期后该档从群聊/私聊链撤掉', !expiredChain.includes(probeTier), `${probeTier} | ${expiredChain.join(',')}`);
cfg.dsh.modelChainPolicy = { ...probeBase, limitedFreeExpiresAt: '2099-01-01' };
const freshChain = [...resolveModelChain(G), ...resolveModelChain(P)].map(tierName);
check('到期日改回未来后该档恢复', freshChain.includes(probeTier), `${probeTier} | ${freshChain.join(',')}`);
cfg.dsh.modelChainPolicy = livePolicy; // 还原线上策略

} finally {
  await h.close();
}
console.log(`\n群聊禁付费回归：${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
