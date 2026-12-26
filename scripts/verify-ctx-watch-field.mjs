#!/usr/bin/env node
/**
 * verify-ctx-watch-field —— 守住上下文快照的「口径契约」
 *
 * 为什么要有（2026-11-25）：
 *   案例 20261124-ctx-live-prompt-field-missing 修完就红了，原因不是修复失效，
 *   而是它把回归绑成了 `node scripts/ops.mjs --ctx-check`——ops.mjs 根本没这个
 *   子命令（只有 status|history|busy|pools|claims|...），审计每天判「跑挂了」。
 *   而 `dsh-guard.mjs --once` 在有常驻守护时会被「已有守护在跑」直接劝退，
 *   同样不能当回归入口。所以单独给一个只读判据。
 *
 * 判什么（只判口径，不判数值健康）：
 *   1. 快照可读、可 parse
 *   2. tokens 是有限数字 —— 修的正是「末项没有 prompt 字段，posi() 取到 null」
 *   3. measurable === true —— false 意味着退回 surfaceTokens 兜底（只增不减的假读数）
 *   4. source 指向 contextTimeline.requests[-1].prompt —— 口径没漂回别的来源
 *   5. alerts 是数组 —— 下游 ops status 直接 for-of，类型错了会静默吞掉
 *
 * 为什么不判「上下文有没有越线」：那是运行时状态，跟代码对不对无关。
 * 把健康度写进回归，等于让回归替真实负载背锅，迟早变成周期性假红。
 *
 * 用法：node scripts/verify-ctx-watch-field.mjs [--json]
 * 退出码：0 全过；1 有断言失败；2 快照缺失（守护没跑过，属环境问题）
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SNAP = path.join(process.env.CTX_OUT_DIR || path.join(ROOT, 'state'), 'dsh-ctx-watch.json');
const JSON_OUT = process.argv.includes('--json');

const rows = [];
const check = (name, ok, detail) => rows.push({ name, ok: !!ok, detail: detail == null ? '' : String(detail) });

let raw;
try {
  raw = fs.readFileSync(SNAP, 'utf8');
} catch (e) {
  if (JSON_OUT) console.log(JSON.stringify({ ok: false, reason: 'snapshot-missing', path: SNAP }, null, 2));
  else console.error(`[SKIP] 快照不存在：${SNAP}\n       dsh-guard 还没跑过一轮，属环境问题不是代码回归。`);
  process.exit(2);
}

let cw = null;
try {
  cw = JSON.parse(raw);
} catch (e) {
  check('快照可 parse', false, e.message.slice(0, 60));
}

if (cw) {
  check('快照可 parse', true);

  const tokensOk = typeof cw.tokens === 'number' && Number.isFinite(cw.tokens) && cw.tokens > 0;
  check('tokens 是有限正数（不是 null）', tokensOk, `tokens=${JSON.stringify(cw.tokens)}`);

  check('measurable 为 true（未退回兜底读数）', cw.measurable === true, `measurable=${JSON.stringify(cw.measurable)}`);

  // 2026-12-01：口径从「只认 prompt」放宽成「认 requests[-1] 的 live 字段」。
  //   原因不是放松判据：家会话整段 requests 都没有 prompt（usage 没回传时 DSH 只记
  //   分项合计 total），守死 prompt 会让「读数正确」的巡检判不过。仍然守住原本要防的
  //   那件事 —— **不许退回 surfaceTokens / pressureTokens 这类非 live 口径**。
  const src = String(cw.source || '');
  const srcOk = src.includes('requests[-1].prompt') || src.includes('requests[-1].total');
  check('source 指向 requests[-1] 的 live 字段（prompt，或 usage 缺失时的 total）', srcOk, src || '(空)');

  check('alerts 是数组（下游可直接 for-of）', Array.isArray(cw.alerts), Array.isArray(cw.alerts) ? `${cw.alerts.length} 条` : typeof cw.alerts);
}

const bad = rows.filter((r) => !r.ok);
if (JSON_OUT) {
  console.log(JSON.stringify({ ok: bad.length === 0, path: SNAP, rows }, null, 2));
} else {
  for (const r of rows) console.log(`${r.ok ? '[PASS]' : '[FAIL]'} ${r.name}${r.detail ? ' — ' + r.detail : ''}`);
  console.log(`\n结论：${rows.length - bad.length} PASS / ${bad.length} FAIL（${path.relative(ROOT, SNAP)}）`);
  if (bad.length) {
    console.log('修法：口径退回时先看 dsh-guard.mjs 的 ctx 巡检是不是又把 surfaceTokens 当兜底了；');
    console.log('      改完要 guard-recycle（常驻进程不会因文件更新自动换逻辑）：node scripts/ops.mjs guard-recycle');
  }
}
process.exit(bad.length ? 1 : 0);
