#!/usr/bin/env node
/**
 * 同步 model-picker-auto 的手选白名单（2026-12-15）
 *
 * 背景（真因，不是推断）：
 *   `model-picker-auto` 给 GUI 选择器做「每家只留前 N 档」（perProvider，默认 3）。
 *   它的 keep 清单读自 `D:/qq-bridge/state/model-keep.json`，keep 里的档强制保留。
 *   这个文件**没有生成脚本**，一直是手工维护 → 停在 2026-11-29 01:56 的快照：
 *     · 还写着已下线的 `raccoon/sn-deepseek-v4-1-flash`、`raccoon/sn-sensenova-6-8-flash`
 *     · 缺链上正在用的 `raccoon/sn-sensenova-6-9-flash`、`raccoon/sn-sensenova-6-8-flash-lite`
 *   后果：链上的档被前 N 名额裁掉 → selectModel 报 `session/model-unavailable` → 静默降级，
 *   表现只是「最近答得慢 / 有时不回」，最难查的那种。
 *
 * 判据：config 里所有「会真被选中」的 provider/model 都必须在 keep 里。
 * 口径与 `probe-chain-catalog.mjs` 保持一致（链 + 促销 tiers + excludeTiers），
 * 另外补 `-vision` 孪生：识图那一路要能被手动选到。
 *
 * 只写 `state/model-keep.json`（插件按 mtime 重读，立即生效）。不碰 config、不重启、不连 QQ。
 *
 * 用法：
 *   node scripts/sync-model-keep.mjs            只报告差异
 *   node scripts/sync-model-keep.mjs --apply    写回
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const KEEP_FILE = process.env.MODEL_PICKER_KEEP || path.join(ROOT, 'state', 'model-keep.json');
const apply = process.argv.includes('--apply');

const CHAIN_KEYS = ['modelChain', 'privateChain', 'internalChain', 'housekeepingChain', 'groupChain'];

const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8'));
const refs = new Set();

function add(provider, model) {
  const p = String(provider ?? '').trim();
  const m = String(model ?? '').trim();
  if (!p || !m) return;
  refs.add(`${p}/${m}`);
  // 识图孪生：<provider>-vision/<model>。多加无害（只是 GUI 多显示一档），少加才害人。
  if (!p.endsWith('-vision')) refs.add(`${p}-vision/${m}`);
}

for (const k of CHAIN_KEYS) {
  for (const t of cfg.dsh?.[k] || []) {
    if (typeof t === 'string') { const [p, m] = t.split('/'); add(p, m); } else add(t?.provider, t?.model);
  }
}
for (const raw of Object.values(cfg.dsh?.promotion || {})) {
  for (const t of raw?.tiers || []) {
    if (typeof t === 'string') { const [p, m] = t.split('/'); add(p, m); } else add(t?.tier?.provider ?? t?.provider, t?.tier?.model ?? t?.model);
  }
}
for (const t of cfg.dsh?.promotionPolicy?.excludeTiers || []) {
  if (typeof t === 'string') { const [p, m] = t.split('/'); add(p, m); } else add(t?.tier?.provider ?? t?.provider, t?.tier?.model ?? t?.model);
}

const old = fs.existsSync(KEEP_FILE) ? JSON.parse(fs.readFileSync(KEEP_FILE, 'utf8')) : { perProvider: 3, keep: [] };
const oldKeep = new Set((old.keep || []).map(String));
const nextKeep = [...refs].sort();

const missing = nextKeep.filter((x) => !oldKeep.has(x));
const stale = [...oldKeep].filter((x) => !refs.has(x)).sort();

console.log(`config 需要保留 ${nextKeep.length} 档；现有 keep ${oldKeep.size} 档`);
if (missing.length) console.log(`\n缺（会被前 N 名额裁掉 → selectModel 报 unavailable）${missing.length} 个：\n  ` + missing.join('\n  '));
if (stale.length) console.log(`\n多余（链上已不用，留着只是多占名额）${stale.length} 个：\n  ` + stale.join('\n  '));
if (!missing.length && !stale.length) console.log('\n✅ 已一致，无需改动');

if (!apply) {
  if (missing.length || stale.length) console.log('\n（只报告。要写回加 --apply）');
  process.exit(0);
}
if (!missing.length && !stale.length) process.exit(0);

const out = {
  ...old,
  perProvider: old.perProvider ?? 3,
  keep: nextKeep,
  note: old.note,
};
const tmp = KEEP_FILE + '.tmp';
fs.writeFileSync(tmp, JSON.stringify(out, null, 2));
fs.renameSync(tmp, KEEP_FILE);
console.log(`\n✅ 已写回 ${KEEP_FILE}（${nextKeep.length} 档，插件按 mtime 重读，立即生效）`);
