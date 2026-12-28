#!/usr/bin/env node
/**
 * backfill-carry-over.mjs — 给现存会话补一份「换新会话时要交接的尾巴」。
 *
 * 为什么需要（2026-11-04）：
 *   昨天凌晨连续 5 次「压缩无效 → 静默换新会话」，而 carryOver 的 TTL 只有 12 小时，
 *   到今天中午 6 个会话的 carryOver 全是空的（实测 state/social-v2.json）。
 *   也就是说：**现在如果发生一次换新会话，等于直接断片**，
 *   只剩一份 10-28 就没再更新的关系摘要。
 *
 *   replicate 桥接自己 captureCarryOverBeforeRetire 的格式，用最近消息把尾巴补上，
 *   让「换新」这件事从「清空记忆」变成「换本子继续写」。
 *
 * 安全边界：
 *   · **只写 carryOver 这一个字段**，不删任何消息、不动其它会话状态
 *   · 已有 carryOver 的不覆盖（除非 --force）
 *   · 写之前自动备份 social-v2.json
 *
 * 用法:
 *   node scripts/backfill-carry-over.mjs --dry-run     # 只报告，不写
 *   node scripts/backfill-carry-over.mjs               # 写入
 *   node scripts/backfill-carry-over.mjs --force       # 覆盖已有
 */
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
const FILE = path.join(ROOT, 'state', 'social-v2.json');
const MAX_MSGS = 60;
const MAX_CHARS = 6000;

const argv = process.argv.slice(2);
const DRY = argv.includes('--dry-run');
const FORCE = argv.includes('--force');

const raw = JSON.parse(fs.readFileSync(FILE, 'utf8'));
const convs = raw.conversations || {};

const clip = (s) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, 120);

let filled = 0;
let skipped = 0;
let empty = 0;
const report = [];

for (const [key, st] of Object.entries(convs)) {
  if (!key.startsWith('private:') && !key.startsWith('group:')) continue;
  if (st.carryOver && st.carryOver.text && !FORCE) {
    skipped += 1;
    report.push(`${key}  已有尾巴 ${st.carryOver.count} 条 / ${st.carryOver.text.length} 字（跳过）`);
    continue;
  }
  const list = Array.isArray(st.recentMessages) ? st.recentMessages : [];
  if (!list.length) {
    empty += 1;
    report.push(`${key}  recentMessages 为空（跳过）`);
    continue;
  }
  const tail = list.slice(-MAX_MSGS);
  const lines = [];
  for (const m of tail) {
    // 2026-11-08：原先 isSelf 标成「你：」，但注入文案里「你」指她自己、对话里
    // 「你」天然被模型读成对方 → 实测把自己说过的「头确实挺长的～」当成对方回复。
    // 换成不依赖人称代词的「我方：」，与 src/qq-model-view.js 的 who 字段口径一致。
    // 注意：桥运行时生成 carryOver 用的是 src/bridge.js:7038（当前被别的租约占用），
    // 需同步改那里才算根治；本脚本只保证「手动回填」不再写回有歧义的标签。
    const who = m?.byHuman === true ? '主人手动' : m?.isSelf ? '我方' : String(m?.sender || '某人').slice(0, 12);
    const text = clip(m?.plain || m?.text);
    if (text) lines.push(`${who}：${text}`);
  }
  if (!lines.length) {
    empty += 1;
    report.push(`${key}  尾巴无可用文本（跳过）`);
    continue;
  }
  let text = lines.join('\n');
  if (text.length > MAX_CHARS) text = text.slice(-MAX_CHARS);
  st.carryOver = {
    at: Date.now(),
    count: tail.length,
    text,
    scope: key.startsWith('private:') ? 'private' : 'group',
  };
  filled += 1;
  report.push(`${key}  补 ${tail.length} 条 / ${text.length} 字`);
}

console.log(report.join('\n'));
console.log(`\n补写 ${filled}｜跳过 ${skipped}｜无内容 ${empty}｜模式 ${DRY ? 'dry-run（未写盘）' : '写入'}`);

if (!DRY && filled > 0) {
  const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 13);
  const bak = `${FILE}.bak-carry-${stamp}`;
  fs.copyFileSync(FILE, bak);
  fs.writeFileSync(FILE, JSON.stringify(raw, null, 2), 'utf8');
  console.log(`已写入，备份 ${path.basename(bak)}`);
}
