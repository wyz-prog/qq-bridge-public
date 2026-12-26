#!/usr/bin/env node
/**
 * 崩溃对账快照（事件驱动，重活只在这里跑一次）
 * ------------------------------------------------------------------
 * 背景：social-v2.json 有 500KB+，控制台 renderLibrary 每 12 秒重绘一次，
 * 不能在那条链路里实时解析它。本脚本把「回执水位 + 待对账窗口」算好，
 * 落成一个几百字节的小文件（state/crash-recon-snapshot.json），
 * 控制台只读这个小文件即可 —— 重活与展示解耦。
 *
 * 触发方式（都是事件驱动，不做时钟定时任务）：
 *   · 崩溃留痕后：dsh-guard 写 dsh-exits 时顺带刷新（可选，需重启生效）
 *   · 人工核对：node scripts/crash-recon-snapshot.mjs
 *   · 控制台发现快照过期时，会标黄提示「点此刷新」而不是自己跑
 *
 * 纯只读 social-v2，只写自己的快照文件；不自动补投、不碰投递核心。
 */
import { readFile, writeFile, rename } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { snapshotReceipts, judgeUnknownOutcome } from './lib-crash-receipt.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SOCIAL = path.join(ROOT, 'state', 'social-v2.json');
const OUT = path.join(ROOT, 'state', 'crash-recon-snapshot.json');
const TMP = `${OUT}.tmp`;

export async function buildCrashReconSnapshot(at = Date.now()) {
  let sessions = [];
  let error = null;
  try {
    const raw = await readFile(SOCIAL, 'utf8');
    const social = JSON.parse(raw);
    const snap = snapshotReceipts(social, at);
    const judged = judgeUnknownOutcome(social, { at });
    sessions = (snap.sessions || []).map((s) => ({
      key: s.key,
      replySeq: s.replySeq,
      inboundSeq: s.inboundSeq,
      gap: s.gap,
      lastIncomingAt: s.lastIncomingAt || 0,
    }));
    return {
      ok: true,
      at,
      generatedAt: new Date(at).toISOString(),
      total: judged.total,
      pending: (judged.flagged || []).map((f) => ({
        key: f.key,
        reason: f.reason,
        gap: f.gap,
        autoReplay: f.autoReplay,
      })),
      pendingCount: (judged.flagged || []).length,
      sessions,
      error: null,
    };
  } catch (e) {
    error = String((e && e.message) || e);
    return { ok: false, at, generatedAt: new Date(at).toISOString(), total: 0, pending: [], pendingCount: 0, sessions: [], error };
  }
}

export async function writeCrashReconSnapshot(at = Date.now()) {
  const data = await buildCrashReconSnapshot(at);
  await writeFile(TMP, `${JSON.stringify(data)}\n`, 'utf8');
  await rename(TMP, OUT); // 原子替换：控制台读到的一半文件也不会出现
  return data;
}

if ((process.argv[1] && import.meta.url === `file://${process.argv[1].replace(/\\/g, '/')}`) ||
    process.argv[1]?.endsWith('crash-recon-snapshot.mjs')) {
  const data = await writeCrashReconSnapshot();
  console.log(JSON.stringify({
    ok: data.ok,
    total: data.total,
    pendingCount: data.pendingCount,
    error: data.error,
    out: path.relative(ROOT, OUT),
  }, null, 2));
}
