#!/usr/bin/env node
/**
 * loomy-pool-order.mjs — 把「按余额排的池序」写进 loomy 的 poolOrder（0.3 可用版）。
 *
 * 为什么另写一个（2026-12-17）：
 *   loomy-balance-drive.mjs 走的是 DSH HTTP `GET/POST /router/api/suppliers/<id>/pool/order`，
 *   而 DSH 0.3 不再对外开 HTTP 面（实测 127.0.0.1:52018 / 49671 / 62233 全部 ECONNREFUSED），
 *   于是「每天按余额重排」这个动作在 0.3 上一直是失败的，池序停在上次成功写入时的样子。
 *   core 里的 SupplierConfigStore 没有 provide 成 cordis 服务（只在 supplier 模块 env 里），
 *   宿主内插件也拿不到；唯一稳的落点是它自己持久化的
 *   <profile>/data/supplier-config.json —— 升级不碰、字段稳定。
 *
 * 语义：写文件 = **下次宿主启动后生效**。宿主运行中不会重读这个文件，
 *       它自己的下一次保存也可能覆盖我们写的值，所以运行中改只当「预排」。
 *
 * 排序依据（与 balance-drive 同口径）：
 *   1. state/loomy-balances.json 的真实余额 → 高的在前；
 *   2. 无余额时按 state/loomy-hits.jsonl 当天命中次数 → 少的在前；
 *   3. local-session（本机客户端登录态）永远沉底。
 *
 * 用法：
 *   node scripts/loomy-pool-order.mjs           人读预览（不写）
 *   node scripts/loomy-pool-order.mjs --json    机读预览
 *   node scripts/loomy-pool-order.mjs --apply   备份后写入 supplier-config.json
 *   node scripts/loomy-pool-order.mjs --check   断言自检（含「local-session 沉底」「无重复键」）
 * 退出码：0=正常 / 2=参数或文件异常 / 3=--check 断言失败
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const STATE = path.join(ROOT, 'state');
const BAL_FILE = path.join(STATE, 'loomy-balances.json');
const HITS = path.join(STATE, 'loomy-hits.jsonl');
const PROFILE_DATA = '/home/user/.dsh/profiles/desktop/data';
const CONFIG_FILE = path.join(PROFILE_DATA, 'supplier-config.json');
const LOCAL = 'local-session';

const argv = new Set(process.argv.slice(2));
const readJson = (p, fb) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return fb; } };
const todayLocal = () => new Date().toLocaleDateString('sv-SE');

function hitsToday() {
  const counts = {};
  let raw = '';
  try { raw = fs.readFileSync(HITS, 'utf8'); } catch { return counts; }
  const day = todayLocal();
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    try {
      const row = JSON.parse(line);
      if (row.day !== day || !row.uid) continue;
      counts[row.uid] = (counts[row.uid] || 0) + 1;
    } catch { /* 坏行跳过 */ }
  }
  return counts;
}

/** 目标池序：余额降序 → 命中少的优先 → local-session 沉底。 */
export function desiredOrder(currentUids, balances, hits) {
  const uids = [...new Set(currentUids.filter(Boolean))];
  const score = (uid) => {
    const bal = Number(balances?.[uid]);
    return Number.isFinite(bal) ? bal : null;
  };
  const pool = uids.filter((u) => u !== LOCAL);
  pool.sort((a, b) => {
    const sa = score(a), sb = score(b);
    if (sa !== null && sb !== null && sa !== sb) return sb - sa;
    if (sa !== null && sb === null) return -1;
    if (sa === null && sb !== null) return 1;
    const ha = hits[a] || 0, hb = hits[b] || 0;
    if (ha !== hb) return ha - hb;
    return a.localeCompare(b);
  });
  return uids.includes(LOCAL) ? [...pool, LOCAL] : pool;
}

function main() {
  const doc = readJson(CONFIG_FILE, null);
  if (!doc?.suppliers?.loomy) { console.log(`[pool-order] 读不到 ${CONFIG_FILE} 里的 suppliers.loomy`); return 2; }
  const current = doc.suppliers.loomy.poolOrder ?? [];
  const balDoc = readJson(BAL_FILE, null);
  const balances = balDoc?.balances ?? null;
  const hits = hitsToday();
  const next = desiredOrder(current.length ? current : ['key-1', 'key-2', 'key-3', LOCAL], balances, hits);
  const same = JSON.stringify(current) === JSON.stringify(next);

  if (argv.has('--json')) {
    console.log(JSON.stringify({ at: new Date().toISOString(), current, next, same, balances, hits }, null, 2));
  } else {
    console.log(`[pool-order] 文件：${CONFIG_FILE}`);
    console.log(`  当前：${current.join(' > ') || '(空)'}`);
    console.log(`  目标：${next.join(' > ')}`);
    console.log(`  余额：${JSON.stringify(balances ?? '(无 loomy-balances.json)')}`);
    console.log(`  今日命中：${JSON.stringify(hits)}`);
    console.log(`  结论：${same ? '已是最优，不需要改' : '需要改（写入后下次宿主启动生效）'}`);
  }

  if (argv.has('--check')) {
    const okUnique = new Set(next).size === next.length;
    const okLocal = !next.includes(LOCAL) || next[next.length - 1] === LOCAL;
    const okCover = current.every((u) => next.includes(u));
    if (!okUnique || !okLocal || !okCover) {
      console.log(`[pool-order] --check 失败：unique=${okUnique} localLast=${okLocal} cover=${okCover}`);
      return 3;
    }
    console.log('[pool-order] --check 通过（无重复键 / local-session 沉底 / 未丢号）');
    return 0;
  }

  if (argv.has('--apply')) {
    if (same) { console.log('[pool-order] 无需写入'); return 0; }
    const bak = `${CONFIG_FILE}.bak-poolorder-${new Date().toISOString().replace(/[:.]/g, '-')}`;
    fs.copyFileSync(CONFIG_FILE, bak);
    doc.suppliers.loomy.poolOrder = next;
    const tmp = `${CONFIG_FILE}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(doc, null, 2), 'utf8');
    fs.renameSync(tmp, CONFIG_FILE);
    console.log(`[pool-order] 已写入（备份 ${path.basename(bak)}）；下次宿主启动后按新顺序分发`);
    return 0;
  }
  return 0;
}

process.exit(main());
