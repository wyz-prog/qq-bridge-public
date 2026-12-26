/**
 * 主动提醒派发器（事件驱动，可被 CLI add / 桥启动 / 控制台 API 调用）。
 *
 * 流程：读决断 → decideReminder 判据 → 该推的：
 *   ① 有 Bark 地址 → 直接推（无需桥进程）
 *   ② 无论 Bark 成没成 → 写队列（桥下次事件用 QQ 私聊兜底补推）
 *   ③ 记 fingerprint 账本（同级别不重复推）
 * 推送失败不外溢——本脚本退出码恒 0，绝不拖垮调用方。
 *
 * 用法：
 *   node scripts/owner-remind-dispatch.mjs                    # 扫主区，该推的推
 *   node scripts/owner-remind-dispatch.mjs --only <itemId>    # 只处理刚写入的一条
 *   node scripts/owner-remind-dispatch.mjs --dry-run          # 只判不推不记账
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ownerView } from '../src/owner/owner-todo-lib.js';
import {
  decideReminder, applyLedger, readLedger, writeLedger,
  sendBark, LEVEL_L3,
} from '../src/owner/owner-reminder-lib.js';
import { enqueue, drainQueue } from './lib-owner-remind-queue.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CFG_PATH = path.join(ROOT, 'config.json');

function loadCfg() {
  try { return JSON.parse(fs.readFileSync(CFG_PATH, 'utf8')); } catch { return {}; }
}

/**
 * QQ 推送总闸（2026-12-11 老大要求：待拍板别推到 QQ，看着机械）。
 * 未配置 → 默认开（兼容旧行为）；显式 enabled:false → 关。
 * 派发(dispatch)与投递(flushQueue)都走这一处，避免"配置关了但队列残留还在飞"。
 */
export function reminderEnabled(cfg) {
  return cfg?.ownerReminder?.enabled !== false;
}

function barkUrlOf(cfg) {
  const r = cfg.ownerReminder || {};
  return String(r.barkUrl || process.env.BARK_URL || '').trim();
}

function escalationDaysOf(cfg) {
  const n = Number(cfg.ownerReminder?.escalateDays);
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

/**
 * 主动提醒的文案：像小吉本人开口，有事说事，不套"有个事想听你一句"这类工单腔。
 * 老大 2026-12-10 明确不要机械话术——标题直接就是事，正文用商量的口吻，
 * 不再每次都"老大…你拿个主意我就动"地念稿。choices 只取前 3 个防止刷屏。
 */
function msgOf(item, level, reason) {
  const t = String(item.title || '').replace(/^【[^】]*】/, '').trim().slice(0, 60);
  const ageDays = Math.max(0, Math.floor((Date.now() - (Number(item?.createdAt) || Date.now())) / 86400000));
  const opts = Array.isArray(item.options) ? item.options.slice(0, 3) : [];
  const choices = opts.length >= 2
    ? '\n' + opts.map((o, i) => `${i + 1}. ${String(o).replace(/^[^:：]{1,6}[:：]\s*/, '').slice(0, 40)}`).join('\n')
    : '';

  let title, body;
  if (level === LEVEL_L3) {
    const short = t.length > 36 ? t.slice(0, 36) + '…' : t;
    title = short;
    body = `这事放 ${ageDays} 天了，我还没自己拿定。${choices ? '几条路摆这儿：' + choices + '\n' : ''}你有空说句，我照着走。`;
  } else {
    title = t.length > 24 ? t.slice(0, 24) + '…' : t;
    body = `${t}${choices ? '——我在这几条里犹豫：' + choices + '\n你说走哪条' : '，这事我拿不准，你怎么看'}。`;
  }
  return { title, body };
}

export async function dispatch({ onlyId = '', dryRun = false, nowMs = Date.now() } = {}) {
  const cfg = loadCfg();
  const barkUrl = barkUrlOf(cfg);
  const escalateDays = escalationDaysOf(cfg);
  const enabled = reminderEnabled(cfg);

  const view = ownerView();
  // 主区 = 过门闸的决断；deferred 里的低收益项不推（门闸已在 decideReminder 里再挡一次）
  const candidates = onlyId
    ? view.main.filter((x) => x.id === onlyId || x.id.startsWith(onlyId))
    : view.main;

  const ledger = readLedger();
  const pushed = [];
  const skipped = [];

  for (const item of candidates) {
    const d = decideReminder(item, { nowMs, ledger, ...(escalateDays ? { escalateDays } : {}) });
    if (!d.shouldPush) { skipped.push({ id: item.id, reason: d.reason }); continue; }
    if (!enabled) { skipped.push({ id: item.id, reason: '提醒已关闭' }); continue; }

    const msg = msgOf(item, d.level, d.reason);
    if (dryRun) { pushed.push({ ...msg, id: item.id, level: d.level, dryRun: true }); continue; }

    // ① Bark 直推（best effort，失败不外溢）
    let barkResult = { ok: false, skipped: true, reason: '未配置' };
    if (barkUrl) {
      try { barkResult = await sendBark(msg, { barkUrl }); }
      catch (e) { barkResult = { ok: false, reason: String(e?.message || e) }; }
    }
    // ② 无论 Bark 结果，写队列让桥用 QQ 私聊兜底（persistence 与 delivery 分离）
    try { enqueue({ ...msg, itemId: item.id, level: d.level, via: barkResult.ok ? 'bark+queue' : 'queue' }); }
    catch { /* 队列写失败不阻断账本 */ }
    // ③ 记账本：同级别不再推（即使投递失败，避免轰炸；下次升级 L3 会再推）
    applyLedger(ledger, d.fingerprint, d.level, nowMs);
    pushed.push({ ...msg, id: item.id, level: d.level, bark: barkResult.ok ? 'ok' : (barkResult.skipped ? 'skip' : 'fail') });
  }

  if (!dryRun && pushed.length) {
    try { writeLedger(ledger); } catch { /* 账本写失败下次会重推，宁可重不漏 */ }
  }
  return { enabled, barkConfigured: !!barkUrl, candidates: candidates.length, pushed, skipped };
}

/**
 * 消费待推队列：经 OneBot HTTP 给 ownerQQ 发私聊（桥不在内部函数也能发）。
 * 这是 QQ 私聊兜底——Bark 没配 key 时，决断照样能弹到你手机 QQ。
 * 失败不外溢：单条失败只记返回，不抛；队列已 drain，失败的不重推（避免轰炸）。
 */
export async function flushQueue({ nowMs = Date.now(), cfg = null, fetchImpl = null } = {}) {
  const conf = cfg || loadCfg();
  // 总闸关时，队列里的残留也不发——杜绝"配置改了但旧消息还在飞"（12-11 老大要求）
  if (!reminderEnabled(conf)) return { sent: 0, failed: 0, skipped: true, detail: [] };
  const items = drainQueue();
  if (!items.length) return { sent: 0, failed: 0, detail: [] };
  const doFetch = fetchImpl || fetch;
  const ownerQQ = Number(conf.ownerQQ);
  const httpUrl = String(conf.snowluma?.httpUrl || 'http://127.0.0.1:3000').replace(/\/+$/, '');
  const token = String(conf.snowluma?.accessToken || '');
  if (!ownerQQ) return { sent: 0, failed: items.length, detail: [{ reason: '未配置 ownerQQ' }] };

  const detail = [];
  let sent = 0, failed = 0;
  for (const m of items) {
    const text = `${m.title}\n${m.body || ''}`;
    try {
      const res = await doFetch(`${httpUrl}/send_private_msg`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify({ user_id: ownerQQ, message: text }),
        signal: AbortSignal.timeout(8000),
      });
      const b = await res.json().catch(() => ({}));
      const ok = res.ok && b.retcode === 0;
      if (ok) sent++; else failed++;
      detail.push({ itemId: m.itemId, ok, retcode: b.retcode ?? res.status });
    } catch (e) {
      failed++;
      detail.push({ itemId: m.itemId, ok: false, reason: String(e?.message || e).slice(0, 100) });
    }
  }
  return { sent, failed, detail };
}

// CLI 入口
if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const argv = process.argv.slice(2);
  const onlyIdx = argv.indexOf('--only');
  const onlyId = onlyIdx >= 0 ? (argv[onlyIdx + 1] || '') : '';
  const dryRun = argv.includes('--dry-run');
  try {
    if (argv.includes('--flush')) {
      const r = await flushQueue();
      console.log(JSON.stringify(r, null, 2));
    } else {
      const r = await dispatch({ onlyId, dryRun });
      console.log(JSON.stringify(r, null, 2));
    }
  } catch (e) {
    // 失败不外溢：任何异常都吞掉，退出码恒 0
    console.log(JSON.stringify({ ok: false, error: String(e?.message || e) }));
  }
  process.exit(0);
}
