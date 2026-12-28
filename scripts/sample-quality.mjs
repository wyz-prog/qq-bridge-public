#!/usr/bin/env node
/**
 * 样本有效度（2026-12-20）。起因：工程改造期聊天量腰斩，面板却照旧拿"率"判能力，
 * 看着像能力退化，其实是分母缩了。按 SLO 的 valid events 口径（SLI = good / valid，
 * valid 先剔除系统自身故障与没人说话的日子）补这一层，免得把工程期读数当能力读数。
 *
 * 判据（每天一条，看最近 14 天）：
 *   ① 当天消息量 < 全期中位 × 0.6 → engineering（工程期/没人聊）
 *   ② 当天含报错原文占比 > 2%    → engineering（系统自身故障占掉了对话）
 * 只读 state/chat-days，只写 state/sample-quality.json，不碰任何记忆账本。
 *
 * 用法：node scripts/sample-quality.mjs [--json]
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIR = path.join(ROOT, 'state', 'chat-days');
const OUT = path.join(ROOT, 'state', 'sample-quality.json');
const WINDOW_DAYS = 14;
const VOLUME_RATIO = 0.6;   // 低于全期中位的 60% 算"没多少人说话"
const NOISE_RATIO = 0.02;   // 报错原文占到 2% 以上算"系统故障占掉了对话"

// 与 memory-episode-store 的 ERROR_NOISE 同一口径，另加几句桥接自己的失败通知。
const NOISE = /(RuntimeError|Traceback \(most recent|TypeError|ReferenceError|SyntaxError|UnhandledPromiseRejection|ECONNREFUSED|ETIMEDOUT|ENOENT|没处理成功|没有开始回复|发送失败|请求失败)/;

function statsOf(file) {
  const lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean);
  const lens = [];
  let noise = 0;
  for (const l of lines) {
    let t;
    try {
      const o = JSON.parse(l);
      t = String(o.text ?? o.content ?? o.msg ?? '');
    } catch { continue; }
    lens.push(t.length);
    if (NOISE.test(t)) noise++;
  }
  lens.sort((a, b) => a - b);
  return { messages: lines.length, noise, medianLen: lens.length ? lens[Math.floor(lens.length / 2)] : 0 };
}

function main() {
  const files = fs.readdirSync(DIR).filter((f) => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(f)).sort().slice(-WINDOW_DAYS);
  if (!files.length) {
    console.log('[sample-quality] 没有会话档，跳过');
    return;
  }
  const days = files.map((f) => {
    const s = statsOf(path.join(DIR, f));
    return { day: f.slice(0, 10), ...s };
  });
  const vols = days.map((d) => d.messages).sort((a, b) => a - b);
  const medianVol = vols[Math.floor(vols.length / 2)] || 0;
  for (const d of days) {
    const reasons = [];
    if (medianVol && d.messages < medianVol * VOLUME_RATIO) reasons.push(`量 ${d.messages} < 中位 ${medianVol}×${VOLUME_RATIO}`);
    if (d.messages && d.noise / d.messages > NOISE_RATIO) reasons.push(`报错 ${(d.noise / d.messages * 100).toFixed(1)}% > ${(NOISE_RATIO * 100).toFixed(0)}%`);
    d.engineering = reasons.length > 0;
    if (reasons.length) d.why = reasons.join('；');
  }
  const engineeringDays = days.filter((d) => d.engineering).length;
  const out = {
    _note: '样本有效度：哪些天的会话档不足以用来判能力（工程期/系统故障）。由 scripts/sample-quality.mjs 生成，memory-metrics 只读它。',
    _at: Date.now(),
    windowDays: WINDOW_DAYS,
    medianVolume: medianVol,
    engineeringDays,
    validDays: days.length - engineeringDays,
    days
  };
  fs.writeFileSync(OUT, JSON.stringify(out, null, 2) + '\n', 'utf8');
  if (process.argv.includes('--json')) { process.stdout.write(JSON.stringify(out, null, 2) + '\n'); return; }
  console.log(`[sample-quality] 近 ${days.length} 天：有效 ${out.validDays} 天 / 工程期 ${engineeringDays} 天（中位量 ${medianVol} 条）→ ${OUT}`);
  for (const d of days.filter((x) => x.engineering)) console.log(`  工程期 ${d.day}：${d.why}`);
}

main();
