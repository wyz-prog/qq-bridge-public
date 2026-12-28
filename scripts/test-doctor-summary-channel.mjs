#!/usr/bin/env node
/**
 * 体检脚本「压缩摘要通道」项回归（2026-11-11）
 *
 * 为什么要有这个测试：
 *   摘要改成走桥接的杂活网关（housekeeping/auto）之后，网关不是真实厂商，
 *   体检若还按「provider/model」直接去查窗口、去探针，只会显示
 *   「窗口未登记 / 探针 skip」——看着绿，其实等于没体检。这类"假绿"最危险，
 *   因为它跟"真健康"长得一模一样，只有出事那天才发现没人看着。
 *
 * 同时锁住第二条不变式：
 *   探针状态是历史累积的，退役档的旧记录必须被识别为「已退役」而不是算成故障；
 *   而在用档的故障又绝不能被当成退役隐藏掉——两个方向都得测。
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let pass = 0;
let fail = 0;
const ok = (name, cond, extra) => {
  if (cond) { pass += 1; console.log('  ✓ ' + name); } else { fail += 1; console.log('  ✗ ' + name + (extra ? ' → ' + extra : '')); }
};

const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8'));
const dsh = cfg.dsh || {};
const tier = (t) => (typeof t === 'string' ? t : `${t.provider}/${t.model}`);

// 独立算一遍「在用档」，不复用体检脚本的实现——否则实现错了测试跟着错，等于没测
const active = new Set();
for (const arr of [dsh.modelChain, dsh.privateChain, dsh.housekeepingChain, ...Object.values(dsh.modelChainByKey || {})]) {
  for (const t of arr || []) active.add(tier(t));
}
const groupChain = (dsh.modelChain || []).map(tier);

const raw = execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'doctor.mjs'), '--json'],
  { encoding: 'utf8', timeout: 60_000, windowsHide: true });
const r = JSON.parse(raw);
const sum = r.summarization || {};

console.log('\n【1】摘要通道要落到真实厂商档');
ok('summarization 段存在', !!r.summarization);
ok('摘要仍是 housekeeping/auto（网关）', sum.tier === 'housekeeping/auto', JSON.stringify(sum.tier));
ok('展开出的链与 config.dsh.housekeepingChain 一致',
  JSON.stringify(sum.chain) === JSON.stringify((dsh.housekeepingChain || []).map(tier)),
  JSON.stringify(sum.chain));
ok('探测目标是真实厂商档，不是网关自身',
  !!sum.probedTier && sum.probedTier !== 'housekeeping/auto' && sum.probedTier.includes('/'),
  String(sum.probedTier));
ok('探测目标在杂活链里',
  (dsh.housekeepingChain || []).map(tier).includes(sum.probedTier),
  String(sum.probedTier));
ok('窗口按真实档查到了（不再是「窗口未登记」）', Number(sum.window) > 0, String(sum.window));
ok('窗口不虚高到超过链内最大值',
  Number(sum.window) <= Math.max(...(dsh.housekeepingChain || []).map((t) => Number(dsh.modelWindows?.[tier(t)] || 0))),
  `${sum.window} vs 链内最大`);

console.log('\n【2】探针必须真跑（区分「跳过了」和「跑了但不通」）');
// 2026-11-16 新口径：探针多了两个「跑了但无法证明通道坏了」的结论——
//   rate_limited = 各档 429 / 探针超时（上游限流或额度不足）；
//   unverified   = 链头是会话语代理档（qoder），体检进程拿不到那条进程内会话通道。
// 旧版把 qoder 记成「缺baseURL/凭证」并连同 429 一起判成整链不可用，是误报；
// 但这两类仍属于「真跑过探针」的结果，绝不能被当成 skip 静默掉。
const attempted = sum.probe === 'ok' || String(sum.probe).startsWith('ok@')
  || ['all_failed', 'rate_limited', 'unverified'].includes(sum.probe);
ok('探针不是 skip（说明走到了网关或真实厂商档）', attempted, String(sum.probe));
ok('探针来源有记录（gateway=与 runHousekeeping 同源，direct=逐档直探）',
  sum.probeVia === 'gateway' || sum.probeVia === 'direct', String(sum.probeVia));
ok('跑了就留下痕迹（answeredBy 或 probeFails 至少一个非空）',
  !!sum.answeredBy || (sum.probeFails || []).length > 0,
  JSON.stringify({ answeredBy: sum.answeredBy, fails: sum.probeFails }));
ok('answeredBy 属于链内档位（降级也不能落到链外）',
  !sum.answeredBy || (dsh.housekeepingChain || []).map(tier).includes(sum.answeredBy),
  String(sum.answeredBy));
ok('整链不通时必须进 issues（不能静默）',
  sum.probe !== 'all_failed' || (r.issues || []).some((x) => x.includes('摘要通道整链不可用')),
  JSON.stringify(r.issues));
// 2026-11-16：429（限流/额度不足）与会话代理档探不到都不是整链故障，
// 不许再出现「压缩会全失败」这句误报。
ok('临时限流 / 会话代理档不得报「整链不可用」',
  !['rate_limited', 'unverified'].includes(sum.probe)
    || !(r.issues || []).some((x) => x.includes('摘要通道整链不可用')),
  JSON.stringify({ probe: sum.probe, issues: r.issues }));

console.log('\n【3】探针分类：退役档忽略、在用档保留');
const chainRoot = (s) => s.slice(0, s.lastIndexOf(':'));
ok('probeIssues 里的档全都在用链里',
  (r.chain.probeIssues || []).every((x) => active.has(chainRoot(x)) || active.has(chainRoot(x).replace(/^([^/]+)-vision\//, '$1/'))),
  JSON.stringify(r.chain.probeIssues));
ok('probeStale 里的档全都不在任何在用链里（退役判定没错杀）',
  (r.chain.probeStale || []).every((t) => !active.has(t) && !active.has(t.replace(/^([^/]+)-vision\//, '$1/'))),
  JSON.stringify(r.chain.probeStale));
ok('两类不重叠', !(r.chain.probeIssues || []).some((x) => (r.chain.probeStale || []).includes(chainRoot(x))));

console.log('\n【4】群聊当前档：要能算出「实际跑在第几档」');
ok('liveIndex 是数字（-1 表示整链全灭）', typeof r.chain.liveIndex === 'number', String(r.chain.liveIndex));
ok('liveIndex 在链长度范围内', r.chain.liveIndex >= -1 && r.chain.liveIndex < groupChain.length, String(r.chain.liveIndex));
ok('liveTier 与 liveIndex 自洽',
  r.chain.liveIndex < 0 ? r.chain.liveTier === null : r.chain.liveTier === groupChain[r.chain.liveIndex],
  JSON.stringify({ liveTier: r.chain.liveTier, liveIndex: r.chain.liveIndex }));
ok('整链全灭时 liveTier 为空且必须进 issues',
  r.chain.liveIndex >= 0 || (r.issues || []).some((x) => x.includes('群聊整链探针全灭')),
  JSON.stringify(r.issues));

console.log('\n【5】模型分配可见性（老大要求「有没分配的记得提醒我」）');
const alloc = r.allocation || {};
const un = alloc.unallocated || [];
const cnt = alloc.counts || {};
ok('体检报「模型分配」这一项', typeof alloc.chains === 'number' && Array.isArray(un), JSON.stringify(alloc).slice(0, 120));
// 2026-11-13 修口径：原式 registered = allocated + unallocated 结构上不可能成立 ——
// allocated 数的是「链上档位」，而 router/*（dsh-router 动态组合）与 our-free-model/*
// （插件动态命名空间）根本不在静态已注册名单里。等式只在把 allocated 收窄到
// registered 内才成立，即 allocatedInRegistered。allocated 原义保留，另比一版总量。
ok('计数自洽：已注册 = 已注册内已分配 + 未分配',
  Number(cnt.registered) === Number(cnt.allocatedInRegistered) + Number(cnt.unallocated),
  JSON.stringify(cnt));
ok('链上档位 = 已注册内已分配 + 动态档（router / our-free-model 等）',
  Number(cnt.allocated) === Number(cnt.allocatedInRegistered) + Number(cnt.allocatedNotRegistered),
  JSON.stringify(cnt));
ok('未分配列表无重复', new Set(un).size === un.length, un.join(','));
ok('未分配列表与在用链零重叠', !un.some((t) => active.has(t)), JSON.stringify(un));
ok('链内不可用配置会在 issues 里出现（有就必须报）',
  (alloc.broken || []).length === 0 || (r.issues || []).some((x) => x.includes('链里有配了也跑不起来的档')),
  JSON.stringify(alloc.broken));

console.log(`\n体检摘要通道回归：${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
