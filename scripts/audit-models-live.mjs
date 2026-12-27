#!/usr/bin/env node
// 全量通查：配置里每条链的每一档，DSH 到底认不认（2026-12-20）
//
// 背景（为什么不能拿 models.catalog 直接比字符串就算了）：
//   catalog 的 group.id 是**能喂给 selectModel 的 provider id**没错，但同一个模型
//   会挂在多个 provider 下（glm-5.3 在 trae / deepai 都有），改名时（officeace→trae、
//   qoder→qqbridge-qoder）光看字符串差异分不清"这档没了"还是"换了个人扛"。
//   所以判据只有一条：**真调一次 session/selectModel**，回 ok 才算活档。
//
// 输出三块：
//   1. DSH 现状：每个 provider 有哪些模型（新上线的一眼看见）
//   2. 链逐档体检：活的打 ✓，死的打 ✗ 并给「同名模型还在谁家」的替代建议
//   3. 配置没用上的可用档（只报告，不自动塞，避免把贵档塞进免费链）
//
// 用法：
//   node scripts/audit-models-live.mjs
//   node scripts/audit-models-live.mjs --json
import fs from 'node:fs';
import path from 'node:path';
import { NodeApiClient } from '../src/dsh/dsh-client.js';
import { atomicWriteJson } from '../src/bridge-fns-store.js';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
// 2026-12-22：--config <path> 供预演用（拿一份配置副本 + 造一个假死档，验证 --apply 的写回路径真能改对，
// 不碰真 config.json）。不给就走默认，行为不变。
const cfgArgIdx = process.argv.indexOf('--config');
let CONFIG_PATH = path.join(ROOT, 'config.json');
if (cfgArgIdx >= 0) {
  const cfgVal = process.argv[cfgArgIdx + 1];
  if (!cfgVal) { console.error('✗ --config 后缺路径：node scripts/audit-models-live.mjs --config <配置副本>'); process.exit(2); }
  CONFIG_PATH = path.resolve(cfgVal);
}
const cfg = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
const d = cfg.dsh || {};
const base = process.env.DSH_BASE_URL || d.baseUrl;
const AS_JSON = process.argv.includes('--json');
const ALIGN = process.argv.includes('--align');
const APPLY = process.argv.includes('--apply');
// 2026-12-26 审查 ae4878f：--align 往 stdout 打人工计划文本，--json 要求纯 JSON 输出，
// 两者同时开会把计划行混进 JSON，机器消费方 JSON.parse 失败。互斥，按参数错误 exit 2。
if (ALIGN && AS_JSON) {
  console.error('--align 与 --json 不能同时使用：--align 输出人工可读的对齐计划，--json 要求纯 JSON 结果');
  process.exit(2);
}
// 2026-12-26：--state <path> 把死档体检结果落盘，供 supervisor 的定时作业读。
// 为什么需要：supervisor 起子进程时 stdio 是 'ignore'，stdout 全丢，只靠退出码看不到死档明细。
const stateArgIdx = process.argv.indexOf('--state');
const STATE_PATH = stateArgIdx >= 0 && process.argv[stateArgIdx + 1]
  ? path.resolve(process.argv[stateArgIdx + 1])
  : null;
if (!base) {
  console.error('config.json 里没有 dsh.baseUrl');
  process.exit(2);
}
const api = new NodeApiClient(base, undefined, {
  token: d.authToken,
  tokenExplicit: d.authTokenExplicit === true,
  header: d.authHeader,
  prefix: d.authPrefix,
  allowRemote: d.allowRemote === true,
});
const unwrap = (res) => {
  const payload = res?.result ?? res;
  return payload?.value ?? payload;
};

// ── 1. 配置里的链 ────────────────────────────────────────────────────────────
const chains = [];
const push = (label, key, arr) => {
  if (Array.isArray(arr) && arr.length) {
    const tiers = arr.filter((e) => e?.provider && e?.model).map((e) => ({ provider: String(e.provider), model: String(e.model) }));
    if (tiers.length) chains.push({ label, key, tiers });
  }
};
push('dsh.modelChain（全局）', 'modelChain', d.modelChain);
push('dsh.privateChain（私聊）', 'privateChain', d.privateChain);
push('dsh.internalChain（内部）', 'internalChain', d.internalChain);
push('dsh.housekeepingChain（杂活）', 'housekeepingChain', d.housekeepingChain);
for (const [k, v] of Object.entries(d.modelChainByKey || {})) push(`byKey ${k}`, `modelChainByKey.${k}`, v);
const inConfig = new Set(chains.flatMap((c) => c.tiers.map((t) => `${t.provider}/${t.model}`)));

// ── 2. DSH 真实清单 ──────────────────────────────────────────────────────────
const cat = unwrap(await api.callUnary('models.catalog', {}));
const catalog = new Map();
for (const g of cat?.groups ?? []) {
  const provider = String(g.id ?? g.provider ?? '');
  if (!provider) continue;
  catalog.set(provider, (g.models ?? []).map((m) => String(m.id ?? m.model ?? '')));
}
const byModelName = new Map();
for (const [provider, models] of catalog) {
  for (const model of models) {
    const arr = byModelName.get(model) ?? [];
    arr.push(provider);
    byModelName.set(model, arr);
  }
}

// ── 3. 逐档真调 ──────────────────────────────────────────────────────────────
let sessionId = null;
let stateWritten = false; // 正常路径落过盘就置 true；finally 靠它决定要不要补一份 error 状态
const verdict = new Map(); // "provider/model" -> {ok, code}
try {
  const created = unwrap(await api.callUnary('session.create', {}));
  sessionId = created?.sessionId;
  if (!sessionId) throw new Error('建会话没拿到 sessionId');
  for (const chain of chains) {
    for (const t of chain.tiers) {
      const sig = `${t.provider}/${t.model}`;
      if (verdict.has(sig)) continue;
      try {
        const res = unwrap(await api.callUnary('session.selectModel', { sessionId, provider: t.provider, model: t.model }));
        verdict.set(sig, res?.ok === false ? { ok: false, code: res.error?.code || 'failed' } : { ok: true });
      } catch (error) {
        verdict.set(sig, { ok: false, code: String(error?.message ?? error).slice(0, 80) });
      }
    }
  }

  const report = [];
  for (const chain of chains) {
    const rows = chain.tiers.map((t) => {
      const sig = `${t.provider}/${t.model}`;
      const v = verdict.get(sig) ?? { ok: false, code: '未测' };
      const alt = v.ok ? [] : (byModelName.get(t.model) ?? []).filter((p) => p !== t.provider);
      return { tier: sig, ok: v.ok, code: v.code, sameModelElsewhere: alt };
    });
    report.push({ chain: chain.label, rows });
  }
  const unused = [];
  for (const [provider, models] of catalog) {
    for (const model of models) {
      const sig = `${provider}/${model}`;
      if (!inConfig.has(sig)) unused.push(sig);
    }
  }
  const dead = report.flatMap((c) => c.rows.filter((r) => !r.ok).map((r) => ({ chain: c.chain, ...r })));

  // ── 4. --align：同名模型换 provider，把能确定的死档就地救活 ──────────────────
  // 边界：桥侧直连档（DSH 表里本就不该有）永不动；同名模型没有第二家也不动；
  // 默认只打印计划，加 --apply 才写 config.json（桥会热重载）。
  if (ALIGN) {
    const directOnly = new Set(['loomy-direct']);
    const plans = [];
    const soft = [];
    const seen = new Set();
    for (const c of chains) {
      for (const t of c.tiers) {
        const sig = `${t.provider}/${t.model}`;
        if (seen.has(sig)) continue;
        seen.add(sig);
        const v = verdict.get(sig);
        if (!v || v.ok) continue;
        if (directOnly.has(t.provider)) continue;
        // 2026-12-22：先分清「真死」和「临时不可用」，否则对齐会误伤限流档。
        // 判据：模型名在这个 provider 的 catalog 里还在 → 多半是 session/model-unavailable
        // （限流/冷却/并发闸），热重载换 provider 反而会把正在恢复的档永久换掉；
        // 不在 catalog → 改名或下线，才是该对齐的目标。
        const stillListed = (catalog.get(t.provider) ?? []).includes(t.model);
        const alt = (byModelName.get(t.model) ?? []).filter((p) => p !== t.provider && !directOnly.has(p));
        if (stillListed) { soft.push({ sig, code: v.code, alt }); continue; }
        if (!alt.length) continue;
        const affected = chains.filter((c2) => c2.tiers.some((x) => `${x.provider}/${x.model}` === sig)).map((c2) => c2.key);
        plans.push({ from: sig, to: `${alt[0]}/${t.model}`, chains: affected });
      }
    }
    console.log('\n【自动对齐计划】');
    if (soft.length) {
      console.log('  ⏸ 疑似限流/冷却，不自动改（模型名在该 provider 下仍存在）：');
      for (const s of soft) console.log(`    ${s.sig}（${s.code}）${s.alt.length ? '｜同名还在：' + s.alt.join(', ') : ''}`);
    }
    if (!plans.length) console.log('  真实死档（改名/下线）里没有可确定对齐的（要么是桥侧直连档，要么同名模型没别家）');
    for (const p of plans) console.log(`  ${p.from}  →  ${p.to}   （影响 ${p.chains.length} 条链）`);
    if (plans.length && APPLY) {
      const file = CONFIG_PATH;
      const live = JSON.parse(fs.readFileSync(file, 'utf8'));
      let n = 0;
      const rewrite = (arr) => {
        for (const e of arr ?? []) {
          if (!e?.provider || !e?.model) continue;
          const hit = plans.find((p) => p.from === `${e.provider}/${e.model}`);
          if (hit) { e.provider = hit.to.slice(0, hit.to.indexOf('/')); n += 1; }
        }
      };
      for (const p of plans) {
        for (const key of p.chains) {
          if (key.startsWith('modelChainByKey.')) rewrite(live.dsh?.modelChainByKey?.[key.slice(16)]);
          else rewrite(live.dsh?.[key]);
        }
      }
      // 2026-12-22 审查（audit-models-live.mjs:192）：不能直接 writeFileSync 覆盖 config.json ——
      // 写到一半被 SIGKILL/断电/磁盘满就会把整份配置截成不完整 JSON，桥重启直接解析失败。
      // 改用项目里的原子写（同目录临时文件 + rename），失败时原文件保持原样。
      atomicWriteJson(file, live);
      console.log(`  已写回 config.json：${n} 处（桥会热重载）`);
    } else if (plans.length) {
      console.log('  （只打印，不改；加 --apply 才写盘）');
    }
  }

  if (AS_JSON) {
    console.log(JSON.stringify({
      base,
      catalog: Object.fromEntries(catalog),
      chains: report,
      unused,
      deadCount: dead.length,
    }, null, 2));
  } else {
    console.log(`DSH：${base}｜provider ${catalog.size} 个｜配置里链上档 ${inConfig.size} 个\n`);
    console.log('【DSH 现有模型】');
    for (const [provider, models] of catalog) console.log(`  ${provider}: ${models.join(', ') || '（无）'}`);
    console.log('\n【链逐档体检】');
    for (const c of report) {
      const bad = c.rows.filter((r) => !r.ok);
      console.log(`  ${bad.length ? '✗' : '✓'} ${c.chain}`);
      for (const r of c.rows) {
        if (r.ok) continue;
        const alt = r.sameModelElsewhere.length ? `｜同名模型还在：${r.sameModelElsewhere.join(', ')}` : '｜同名模型哪家都没了';
        console.log(`      ↳ 死档 ${r.tier}（${r.code}）${alt}`);
      }
    }
    console.log(`\n【配置没用上的可用档】${unused.length} 个（只报告，不自动塞）`);
    console.log('  ' + unused.join('\n  '));
    console.log(dead.length ? `\n❌ 死档 ${dead.length} 处` : '\n✅ 全部活档');
  }
  if (STATE_PATH) {
    try {
      atomicWriteJson(STATE_PATH, {
        takenAt: new Date().toISOString(),
        base,
        deadCount: dead.length,
        dead: dead.map((x) => ({ chain: x.chain, tier: x.tier, code: x.code, sameModelElsewhere: x.sameModelElsewhere })),
        chains: report.map((c) => ({ chain: c.chain, dead: c.rows.filter((r) => !r.ok).length })),
      });
      stateWritten = true;
    } catch (e) {
      console.error('  落 state 失败：' + e.message);
    }
  }
  process.exitCode = dead.length ? 1 : 0;
} finally {
  // 中途抛异常时正常路径的落盘会被跳过，state 里就留着上一次的旧结论——下游看一眼以为"刚体检过、全活档"。
  // 所以没写成时补一份显式的 error 记录，宁可让下游看到"这次没结论"，也别让它读到陈旧数据。
  if (STATE_PATH && !stateWritten) {
    try {
      atomicWriteJson(STATE_PATH, { takenAt: new Date().toISOString(), status: 'error', error: '本次体检中途异常，结论未产出' });
    } catch { /* 兜底再失败也不能掩盖原来的异常 */ }
  }
  if (sessionId) {
    try { await api.callUnary('workspace.archiveSession', { sessionId }); } catch { /* 归档失败不掩盖结论 */ }
  }
}
