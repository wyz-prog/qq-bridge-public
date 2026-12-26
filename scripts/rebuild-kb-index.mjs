#!/usr/bin/env node
/**
 * 扫描 knowledge-base/cases/*.md 的 frontmatter，重建 knowledge-base/index.json。
 * 容错：无 frontmatter 的老案例用文件名 + 首个标题兜底。
 *
 * 【2026-11-14 根因修复】原版只从 md 的 frontmatter 拼索引，把 index.json 里
 * 手工策展的富字段（symptom / symptomSource / anchors / regression /
 * autoFlag / tried_and_failed / superseded_by）整片抹掉——因为 69 个案例里
 * 只有 11 个 md 的 frontmatter 写了 regression，17 个 md 根本没有 frontmatter。
 * 结果：一次 rebuild 就让全库 69 条回归绑定全空、审计从「绿 48」掉到「全 unbound」，
 * 而 4 条真红被误当成「已修复」。
 *
 * 现在改为「继承式重建」：以旧索引为准，新扫到的值只补空、不覆盖已策展值；
 * md 有 frontmatter 时以 md 为准（md 是更新的真相），md 无 frontmatter 时
 * 保留旧索引的策展值。富字段一律以旧索引为准（md 里没有这份数据）。
 *
 * 用法: node scripts/rebuild-kb-index.mjs [--apply]
 */
import fs from 'node:fs';
import path from 'node:path';
import yaml from 'js-yaml';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
const CASES_DIR = path.join(ROOT, 'knowledge-base', 'cases');
const INDEX = path.join(ROOT, 'knowledge-base', 'index.json');
const APPLY = process.argv.includes('--apply');

// 富字段：只存在于旧索引（md 里没有），重建时必须继承，否则策展成果蒸发
const RICH = ['symptom', 'symptomSource', 'anchors', 'regression', 'regression_exempt', 'regression_exempt_kind', 'autoFlag', 'tried_and_failed', 'superseded_by', 'supersede_reason', 'superseded_at'];
// 重建兜底产生的占位值：旧索引里若有真值，优先用真值
// 2026-11-26 补 status：老案例正文里写的是「已落地 / done / 已修」等人话，
// 没有 YAML frontmatter → c.status 兜底成 'active'；PLACEHOLDER 原先不含 status，
// 于是回退分支不生效，每次重建都把已交付案例刷回 active → 资料体检报 ZOMBIE-OPEN。
// 把 status 的兜底值也列进来，让旧索引里策展过的真状态能继承（只有 md 无 frontmatter 时走这条路）。
const PLACEHOLDER = { domain: 'uncategorized', tags: [], status: 'active' };

// 旧索引（若存在）作为继承源
let oldMap = new Map();
// 第二把钥匙：按文件名索引旧条目。
// 【2026-12-12 根修】id 迁移（case_<时间戳> → 日期-文件名）后，旧索引里富字段挂在旧 id 上，
// 而 md 没有 frontmatter、重建出的新 id 是文件名 → oldMap.get(id) 落空，6 条案例的
// symptom/regression 被静默丢掉（实测：regression 178→181 看着是涨的，其实有 6 条归零）。
// 同一份案例换了 id 仍是同一份案例，所以按 file 再认一次。
let oldByFile = new Map();
let oldExists = false;
try {
  const old = JSON.parse(fs.readFileSync(INDEX, 'utf8'));
  oldExists = true;
  for (const c of old.cases || []) {
    oldMap.set(c.id, c);
    if (c.file) oldByFile.set(path.basename(String(c.file)), c);
  }
} catch (e) {
  console.log(`（旧索引不可读：${e.message}；本次按全新构建处理）`);
}

const files = fs.readdirSync(CASES_DIR).filter(f => f.endsWith('.md')).sort();
const cases = [];
const problems = [];
let keptRich = 0, keptMeta = 0, fromMd = 0, newOnes = 0, mdOverrode = 0;

/** 锚点归一化：旧索引里有过对象形 {path,symbol,why}，校验器只认 "path::symbol" 字符串。
 *  md 已显式迁移到字符串形时，把旧对象也归一化成同一把钥匙再去重，避免每次重建都把失效对象带回来。 */
function normAnchor(a) {
  if (a && typeof a === 'object' && a.path) return a.symbol ? `${a.path}::${a.symbol}` : String(a.path);
  return a;
}
const isNaReg = (v) => /^(n\/a|na|none|-)$/i.test(String(v ?? '').trim());

for (const file of files) {
  const text = fs.readFileSync(path.join(CASES_DIR, file), 'utf8');
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
  let meta = {};
  let hasFm = false;
  if (m) {
    hasFm = true;
    try { meta = yaml.load(m[1]) || {}; }
    catch (e) { problems.push(`${file}: frontmatter 解析失败 (${e.message})`); }
  } else {
    problems.push(`${file}: 无 frontmatter（沿用旧索引的策展字段）`);
  }

  const h1 = /^#\s+(.+)$/m.exec(text);
  const base = file.replace(/\.md$/, '');
  const id = meta.id || base;
  const old = oldMap.get(id) || oldByFile.get(file);

  const c = {
    id,
    title: meta.title || (h1 ? h1[1].trim() : base),
    domain: meta.domain || 'uncategorized',
    tags: Array.isArray(meta.tags) ? meta.tags : [],
    date: meta.date
      ? (meta.date instanceof Date
          ? meta.date.toISOString().slice(0, 10)
          : String(meta.date).slice(0, 10))
      : base.slice(0, 8).replace(/^(\d{4})(\d{2})(\d{2})$/, '$1-$2-$3'),
    status: meta.status || 'active',
    file: `cases/${file}`,
    ...(meta.related ? { related: meta.related } : {}),
  };

  if (old) {
    // ① 富字段：**并集**继承，绝不替换。
    //    symptom / anchors 是数组型策展字段，md frontmatter 和旧索引都可能有手工成果：
    //    只认旧索引 → md 里新补的口语说法永远进不来（2026-11-17 实测：给
    //    image-blind 案例补了 6 个症状词，重建后索引里还是原来那 7 个）；
    //    只认 md → 旧索引里策展过的词被 md 的旧版冲掉，正是 2026-11-15
    //    「富字段整片抹掉 / 69 条案例全变 unbound」那次事故的形态。
    //    取并集两个方向都不会丢词，症状词这种「越多越好搜」的字段本就该这么合。
    //    非数组的富字段（regression / symptomSource / autoFlag…）保持「旧值优先」，
    //    因为它们是单值指针，冲突时以运行时写入的那份为准。
    for (const f of RICH) {
      // 【2026-12-19 根修】anchors 改成 md 权威：md 写了锚点就整组替换，不再并旧索引。
      // 病根：并集继承让改过的锚点永远删不掉——2026-11-17 复读闸门那条把
      // src/bridge-stage-06b.js::sendBurst 改成 bridge-send-burst.js::sendBurstToQQ 后，
      // 重建又把两条旧锚点并回来，审计一直报「腐化 2 处」，人手改几次都不消。
      // 锚点是可验证指针，过期一条比缺一条更坏；症状词要继续并集（越多越好搜）。
      if (f === 'anchors' && Array.isArray(meta.anchors) && meta.anchors.length) {
        c[f] = meta.anchors.map((x) => (typeof x === 'object' ? normAnchor(x) : x));
        keptRich++;
        continue;
      }
      if (f === 'symptom' || f === 'anchors' || f === 'tried_and_failed') {
        const mdStrings = f === 'anchors' && Array.isArray(meta[f]) ? new Set(meta[f].map(String)) : null;
        const merged = [];
        for (const src of [old[f], meta[f]]) {
          if (!Array.isArray(src)) continue;
          for (const raw of src) {
            // md 已写字符串锚点时，旧对象形归一化后再并，去重且不留失效对象（2026-11-23）
            const x = mdStrings && typeof raw === 'object' ? normAnchor(raw) : raw;
            const k = typeof x === 'object' ? JSON.stringify(x) : String(x);
            if (!merged.some((y) => (typeof y === 'object' ? JSON.stringify(y) : String(y)) === k)) merged.push(x);
          }
        }
        if (merged.length) { c[f] = merged; keptRich++; }
      } else if (c[f] === undefined) {
        // 单值指针（regression / autoFlag / symptomSource / superseded_by…）：
        //   md frontmatter 显式写了 → 以 md 为准（md 是唯一真源）
        //   md 没写            → 回退旧索引的策展值
        // 【2026-11-25 根修】原实现在 old 存在时**无条件**取 old[f]，md 写的值只在
        // 旧值是占位 n/a 时才被采用 → 改了 md 的 regression，重建一次就被冲回旧值，
        // 于是每次重建后都得手工补 index.json（当晚实测踩到）。
        // 改前先统计过安全性：95 条案例只在 index 有 regression（md 未写 → 行为不变）、
        // 34 条两边都有其中 33 条完全一致、唯一不一致的那条 md 更完整 → 零回退风险。
        const mdV = meta[f];
        const hasMd = mdV !== undefined && mdV !== null && String(mdV).trim() !== '';
        if (hasMd) {
          c[f] = mdV;
          if (old[f] !== undefined && String(old[f]) !== String(mdV)) mdOverrode++;
        } else if (old[f] !== undefined) {
          c[f] = old[f];
          keptRich++;
        }
      }
    }
    if (hasFm) {
      // ② md 有 frontmatter → md 是更新的真相，元信息用 md 的
      fromMd++;
    } else {
      // ③ md 无 frontmatter → 重建出的是兜底占位，回退旧索引的策展值
      for (const f of ['domain', 'tags', 'status', 'related']) {
        const placeholder = JSON.stringify(PLACEHOLDER[f]);
        if (old[f] !== undefined && (c[f] === undefined || JSON.stringify(c[f]) === placeholder)) {
          c[f] = old[f]; keptMeta++;
        }
      }
    }
  } else {
    newOnes++;
  }
  // 兜底：旧索引里没有这条（或是它上一次重建时就已缺富字段），就从 md 的 frontmatter 收。
  // 已有策展值的案例不会走到这里（c[f] 已定义），所以策展成果不受影响。
  // 少了这一步，新案例入库即「无症状词、无回归绑定」——既搜不到、审计也永远 unbound。
  for (const f of RICH) if (c[f] === undefined && meta[f] !== undefined) c[f] = meta[f];
  cases.push(c);
}

cases.sort((a, b) => (b.date || '').localeCompare(a.date || '') || a.id.localeCompare(b.id));

const out = {
  version: '1.0.0',
  updatedAt: new Date().toISOString(),
  count: cases.length,
  cases,
};

console.log(`扫描 ${files.length} 个案例文件，生成 ${cases.length} 条索引`);
console.log(`继承：富字段 ${keptRich} 项｜旧索引策展元信息 ${keptMeta} 项｜md 有 frontmatter ${fromMd} 条｜全新 ${newOnes} 条` + (mdOverrode ? `｜md 覆盖旧索引 ${mdOverrode} 项` : ''));
if (oldExists) {
  const oldWithReg = [...oldMap.values()].filter(c => c.regression).length;
  const newWithReg = cases.filter(c => c.regression).length;
  console.log(`带 regression 的案例：旧 ${oldWithReg} → 新 ${newWithReg}${newWithReg < oldWithReg ? '  ⚠️ 减少了，请检查' : ' ✓'}`);
}
if (problems.length) {
  console.log('\n注意：');
  problems.forEach(p => console.log('  -', p));
}
console.log('\n按领域统计：');
const byDomain = {};
for (const c of cases) byDomain[c.domain] = (byDomain[c.domain] || 0) + 1;
Object.entries(byDomain).sort((a, b) => b[1] - a[1]).forEach(([d, n]) => console.log(`  ${String(n).padStart(2)}  ${d}`));

console.log('\n最近 6 条：');
cases.slice(0, 6).forEach(c => console.log(`  ${c.date}  ${c.id}`));

if (!APPLY) { console.log('\n[dry-run] 未写入。加 --apply 执行。'); process.exit(0); }
fs.copyFileSync(INDEX, INDEX + '.bak-rebuild-' + Date.now());
fs.writeFileSync(INDEX, JSON.stringify(out, null, 2) + '\n', 'utf8');
console.log('\n✅ 已写入', INDEX);
