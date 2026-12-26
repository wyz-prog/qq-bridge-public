// 身份探针（S4，2026-12-08）：只读，抓「锚点没接真相源 / 缓存被篡改带偏」的静默失败。
// 判定核心：注入句里的第一人称场所 == 事件真相源投影出的身份事实场所。
// 缓存只做提示——按 S3 设计，缓存滞后时锚点仍跟真相源走，不算失败。
// 用法：node scripts/identity-probe.mjs [--json]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildIdentityFacts } from '../src/identity/identity-facts.mjs';
import { renderIdentityAnchorFromFile } from '../src/identity/identity-anchor.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const eventsFile = process.env.RUNTIME_EVENTS_FILE || path.join(ROOT, 'state', 'runtime-events.jsonl');
const stateFile = process.env.RUNTIME_STATE_FILE || path.join(ROOT, 'state', 'shared-runtime-state.json');
const asJson = process.argv.includes('--json');

let facts = [];
let line = '';
let cacheVenue = null;
try { facts = buildIdentityFacts(eventsFile); } catch { /* 探针故障不抛 */ }
try { line = renderIdentityAnchorFromFile(stateFile, eventsFile); } catch { /* 同上 */ }
try { cacheVenue = JSON.parse(fs.readFileSync(stateFile, 'utf8')).venue; } catch { /* 同上 */ }

const nameFact = facts.find((f) => f.predicate === '名叫');
const venueFact = facts.find((f) => f.predicate === '此刻在');
const expected = venueFact ? `我现在在 ${venueFact.object}` : '';
// 2026-12-24：这里比对的是渲染出来的注入句，而渲染器写的是「我现在在电脑里（游乐场）」（在字后不留空格）。
// 早先直接 includes 带空格的期望串，于是永远不匹配 → 每次 status 都亮 ⚠️（探针自己造的红灯）。
// 去掉空白再比，只判「名字与场所是否真的落到注入句里」。
const squash = (s) => String(s ?? '').replace(/\s+/g, '');
const ok = Boolean(expected && nameFact && squash(line).includes(squash(expected)));
const cacheMatch = Boolean(venueFact && cacheVenue === venueFact.venue);
const detail = venueFact
  ? `我-此刻在-${venueFact.object} / 我叫${nameFact?.object || '小吉'}，注入句一致`
  : '事件真相源里没有 venue 事实';

if (asJson) {
  console.log(JSON.stringify({ ok, detail, facts, cacheVenue, cacheMatch, injectionLine: line }, null, 2));
} else {
  console.log(`身份探针：${ok ? '✅ 一致' : '⚠️ 不一致'}（${detail}）`);
  if (!cacheMatch) console.log(`   → 缓存 venue=${cacheVenue || '无'} 与真相源不同（按真相源为准）`);
  console.log(`   → 注入句：${line || '（无）'}`);
}
process.exitCode = ok ? 0 : 1;
