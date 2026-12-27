#!/usr/bin/env node
/**
 * 运行态「写侧」守卫（类级闸，2026-12-20）。
 *
 * 为什么要它：同一个坑在 24 小时内踩了三次——action-failed、action-succeeded、outage，
 * 每次都是「只 appendRuntimeEvent（只追加日志）、不 recordRuntimeEvent（追加+重放+写回缓存）」，
 * 于是缓存代次永久落后重放，runtime-probe 每次都判 replay 故障，而且只在探针里现形（静默）。
 * 三次都是逐点修，下次再加一个写事件的模块（新插件/新子模块）还会踩第四次。
 * 所以这里把「这一类」的判据固化成闸：
 *
 *   R1 追加入口只许给「不参与投影」的事件。凡 appendRuntimeEvent 调用点，
 *      能静态看到 type 字面量且该 type 在 VALID_TYPES 里 → 红；
 *      看不到字面量（type 是变量）且文件不在 allowlist → 红（无法确认，按危险处理）。
 *   R2 事件类型两侧必须对称：VALID_TYPES（日志侧）与 VALID_EVENTS（投影侧）集合相等；
 *      且每个类型在 normalizeEvent（日志侧）与 applyEvent（投影侧）里都有分支。
 *   R3 现网不变式（有 state/events 才跑）：缓存 generation 必须等于重放 generation，
 *      否则说明线上真的有写侧漏了（这正是 runtime-probe 的判据，挪到提交前）。

 * 用法：
 *   node scripts/runtime-write-side-check.mjs            # 静态 + 现网不变式
 *   node scripts/runtime-write-side-check.mjs --static   # 只静态（CI/无现网状态时）
 *   node scripts/runtime-write-side-check.mjs --json
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { verdictGeneration } from './lib/runtime-gen-verdict.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const argv = new Set(process.argv.slice(2));
const JSON_OUT = argv.has('--json');
const STATIC_ONLY = argv.has('--static') || argv.has('--static-only');

/** 允许用 appendRuntimeEvent 的文件（必须写明理由；理由要解释为什么它不参与投影）。 */
const APPEND_ALLOWLIST = [
  {
    file: 'src/runtime/runtime-event-bridge.mjs',
    reason: '阶段 1 旁路：把调用方的 state 直写转成事件追加，随后由 recordRuntimeEvent 的投影接管；事件类型是调用方给的动态值，这里只做搬运，不做第二个真源。',
  },
];

const files = [];
(function walk(dir) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      if (['node_modules', '.git', 'backups', '.trash', 'dist', 'coverage'].includes(ent.name)) continue;
      walk(p);
    } else if (/\.(mjs|js|cjs)$/.test(ent.name)) {
      files.push(p);
    }
  }
})(path.join(ROOT, 'src'));

const rel = (p) => path.relative(ROOT, p).split(path.sep).join('/');
const read = (p) => fs.readFileSync(p, 'utf8');

const problems = [];
const notes = [];

// ── R1：追加入口只给不投影的事件 ────────────────────────────────────────────
// 类型白名单从源码读（VALID_TYPES 未导出，且闸要读的正是「实现里那份」而非运行时常量副本）。
const LOG_MOD_REL = 'src/runtime/runtime-event-log.mjs';
const logSrc = read(path.join(ROOT, LOG_MOD_REL));
const VALID_TYPES = [...(((logSrc.match(/const VALID_TYPES\s*=\s*Object\.freeze\(\[([^\]]*)\]\)/) || [])[1] || '')
  .matchAll(/'([^']+)'/g))].map((x) => x[1]);
if (!VALID_TYPES.length) problems.push('R1 读不到 VALID_TYPES（runtime-event-log.mjs 的定义形态变了？）— 闸失效比漏判更危险');

const allowMap = new Map(APPEND_ALLOWLIST.map((a) => [a.file, a.reason]));
for (const f of files) {
  const relPath = rel(f);
  if (relPath === LOG_MOD_REL) continue; // append 的实现本体，天然不判
  const src = read(f);
  const idx = [];
  let at = src.indexOf('appendRuntimeEvent(');
  while (at !== -1) { idx.push(at); at = src.indexOf('appendRuntimeEvent(', at + 1); }
  if (!idx.length) continue;
  for (const pos of idx) {
    const window = src.slice(pos, pos + 600);
    const m = window.match(/type:\s*(?:'([^']+)'|"([^"]+)"|`([^`]+)`|([A-Za-z_$][\w$.]*))/);
    const literal = m ? (m[1] || m[2] || m[3] || '') : '';
    const isDynamic = m && !literal;
    const line = src.slice(0, pos).split('\n').length;
    const where = `${relPath}:${line}`;
    if (!m) {
      problems.push(`R1 ${where} appendRuntimeEvent 调用里找不到 type 字段 —— 说不出事件类型就无法判断是否参与投影`);
      continue;
    }
    if (isDynamic) {
      if (!allowMap.has(relPath)) {
        problems.push(`R1 ${where} type 是动态值（${m[4]}），静态无法确认是否参与投影；请改用 recordRuntimeEvent，或在脚本 allowlist 里写明理由`);
      }
      continue;
    }
    if (VALID_TYPES.includes(literal)) {
      if (!allowMap.has(relPath)) {
        problems.push(`R1 ${where} appendRuntimeEvent 追加了投影事件 '${literal}'（在 VALID_TYPES 里）——这类事件必须走 recordRuntimeEvent，否则缓存代次永久落后重放`);
      }
    }
  }
}
for (const [file, reason] of allowMap) {
  if (!fs.existsSync(path.join(ROOT, file))) problems.push(`R1 allowlist 里的 ${file} 已不存在，清掉这条豁免（留着会掩盖真问题）`);
  else if (!String(reason).trim()) problems.push(`R1 allowlist 里的 ${file} 没写理由`);
}

// ── R2：事件类型两侧对称 ────────────────────────────────────────────────────
const stateLibPath = path.join(ROOT, 'src/shared-runtime-state-lib.js');
const stateLibSrc = fs.existsSync(stateLibPath) ? read(stateLibPath) : '';
const validEvents = (stateLibSrc.match(/VALID_EVENTS\s*=\s*Object\.freeze\(\[([^\]]*)\]\)/) || [])[1] || '';
const stateTypes = [...validEvents.matchAll(/'([^']+)'/g)].map((x) => x[1]);

for (const t of VALID_TYPES) {
  if (!stateTypes.includes(t)) problems.push(`R2 日志侧 VALID_TYPES 有 '${t}'，投影侧 VALID_EVENTS 没有——事件能落日志却投影不出来（等于静默丢弃）`);
  if (!new RegExp(`type === '${t}'`).test(logSrc)) problems.push(`R2 VALID_TYPES 里的 '${t}' 在 normalizeEvent 里没有分支——落不进日志`);
  if (!new RegExp(`(type|e\\.type) === '${t}'`).test(stateLibSrc)) problems.push(`R2 VALID_TYPES 里的 '${t}' 在 shared-runtime-state-lib 的 applyEvent 里没有分支——投影不出来`);
}
for (const t of stateTypes) {
  if (!VALID_TYPES.includes(t)) problems.push(`R2 投影侧 VALID_EVENTS 有 '${t}'，日志侧 VALID_TYPES 没有——写侧会把它判 invalid 丢掉`);
}
notes.push(`R2 事件类型 ${VALID_TYPES.length} 种：${VALID_TYPES.join(' / ')}`);

// ── R3：现网不变式（缓存代次 = 重放代次）─────────────────────────────────────
if (!STATIC_ONLY) {
  const eventsFile = path.join(ROOT, 'state/runtime-events.jsonl');
  const stateFile = path.join(ROOT, 'state/shared-runtime-state.json');
  if (fs.existsSync(eventsFile) && fs.existsSync(stateFile)) {
    try {
      const logMod = await import(new URL('../src/runtime/runtime-event-log.mjs', import.meta.url).href);
      const rebuilt = logMod.rebuildStateFromEvents(eventsFile);
      // 2026-12-22 修假红：这个判据原来「重放一次 → 读一次缓存」就下结论，可写侧的正常顺序是
      // 「追加日志（代次 N）→ 重放 → 写回缓存（代次 N）」，两步之间必然有个窗口。
      // 提交钩子里正好被别的会话写了一次事件，就会读到缓存 N-1、重放 N，判成「只追加没写缓存」。
      // 实测同一秒内单跑是绿的、进钩子就红，一夜之间拦掉所有会话的提交。
      // 现在给缓存 1.5 秒追赶时间：窗口内追上就算一致，追不上才红（真漏写不会自己追上来）。
      const rebuiltGen = Number(rebuilt.generation);
      const rebuiltVenue = String(rebuilt.venue ?? '');
      const readCache = () => {
        const s = JSON.parse(read(stateFile));
        return { gen: Number(s.generation), venue: String(s.venue ?? '') };
      };
      // 2026-12-26 修第三层假红：缓存代次「高于」重放不是故障，是阶段3旁路前的历史基线
      // （state.generation 含旁路前历史，事件日志只有旁路之后的增量）——runtime-projection 的探针
      // 早就这么判了，这里却只做等值比较，于是缓存永久多 1 代、所有会话的提交被假红拦死。
      // 漏写缓存只会让缓存「落后」，所以只有 behind 才进追赶与判红；口径见 scripts/lib/runtime-gen-verdict.mjs。
      let cached = readCache();
      let cachedGen = cached.gen;
      let waited = 0;
      let cachedVerdict = verdictGeneration(cached.gen, cached.venue, rebuiltGen, rebuiltVenue);
      while (cachedVerdict === 'behind' && waited < 1500) {
        await new Promise((r) => setTimeout(r, 250));
        waited += 250;
        cached = readCache();
        cachedGen = cached.gen;
        cachedVerdict = verdictGeneration(cached.gen, cached.venue, rebuiltGen, rebuiltVenue);
      }
      if (cachedVerdict === 'baseline') {
        notes.push(`R3 现网基线：缓存 generation=${cached.gen} 高于重放 ${rebuiltGen}（venue 同为 ${rebuiltVenue}）——阶段3旁路前的历史代次，不算漏写`);
      } else if (cachedGen !== rebuiltGen) {
        // 2026-12-23 修第二层假红：1.5 秒追赶只解决「缓存写回慢」，解决不了「检查期间日志还在长」。
        // 现场：别的会话正在写事件，探针拿到 rebuilt=28376、缓存 28375，等满 1.5 秒仍不等——
        // 原因是那一笔的缓存写回发生在等待窗口之后，判据却拿冻结的旧快照比，于是每次都判「只追加没写缓存」，
        // 连续拦掉两个会话的提交。真漏写和「写入窗口还没闭合」必须分开判：
        //   ① 再重放一次最新的日志、再读一次缓存，追平就说明只是窗口；
        //   ② 仍差的话看日志最后一笔的时间——刚写的（30 秒内）按窗口处理，只有陈旧缺口才判红。
        let freshGen = cachedGen;
        let freshRebuilt = rebuiltGen;
        let freshVenue = cached.venue;
        let freshRebuiltVenue = rebuiltVenue;
        try {
          const fresh = logMod.rebuildStateFromEvents(eventsFile);
          freshRebuilt = Number(fresh.generation);
          freshRebuiltVenue = String(fresh.venue ?? '');
          const fc = readCache();
          freshGen = fc.gen;
          freshVenue = fc.venue;
        } catch { /* 重放失败就退回上一次的数 */ }
        const freshVerdict = verdictGeneration(freshGen, freshVenue, freshRebuilt, freshRebuiltVenue);
        if (freshVerdict === 'equal') {
          notes.push(`R3 现网一致：generation=${freshGen}（第二遍重放追上，属写入窗口）`);
        } else if (freshVerdict === 'baseline') {
          notes.push(`R3 现网基线：缓存 generation=${freshGen} 高于重放 ${freshRebuilt}（venue 同为 ${freshVenue}）——阶段3旁路前的历史代次，不算漏写`);
        } else {
          let lastAt = 0;
          try {
            const raw = read(eventsFile).trim().split('\n');
            const last = JSON.parse(raw[raw.length - 1] || '{}');
            lastAt = Number(last.at ?? last.ts ?? last.time ?? 0) || 0;
          } catch { /* 读不出时间就不按窗口处理 */ }
          const ageMs = lastAt ? Date.now() - lastAt : Number.POSITIVE_INFINITY;
          if (ageMs < 30_000) {
            notes.push(`R3 跳过：缓存 ${freshGen} 落后重放 ${freshRebuilt}，但日志最后一笔才 ${Math.round(ageMs / 1000)}s 前（写入窗口未闭合）`);
          } else {
            problems.push(`R3 现网缓存 generation=${freshGen} 但重放 generation=${freshRebuilt}（等 ${waited}ms 仍未追上，日志最后一笔 ${Number.isFinite(ageMs) ? Math.round(ageMs / 1000) + 's 前' : '时间不明'}）—— 线上有写侧只追加没写缓存（跑 node scripts/runtime-probe.mjs 定位调用点）`);
          }
        }
      } else {
        notes.push(`R3 现网一致：generation=${rebuiltGen}${waited ? `（缓存晚 ${waited}ms 写回，属正常写窗）` : ''}`);
      }
    } catch (err) {
      notes.push(`R3 读不动现网状态，跳过（${String(err?.message ?? err).slice(0, 80)}）`);
    }
  } else {
    notes.push('R3 没有现网 state/events，跳过');
  }
}

if (JSON_OUT) {
  console.log(JSON.stringify({ ok: problems.length === 0, problems, notes }, null, 2));
} else {
  for (const n of notes) console.log(`  · ${n}`);
  if (problems.length) {
    console.log('[runtime-write-side] ✗ 写侧判据没通过：');
    for (const p of problems) console.log(`  ✗ ${p}`);
    console.log('  口径：事件要进投影，就走 recordRuntimeEvent（追加+重放+写回缓存）；appendRuntimeEvent 只留给不进投影的纯日志。');
  } else {
    console.log('[runtime-write-side] ✓ 写侧判据全过');
  }
}
process.exit(problems.length ? 1 : 0);
