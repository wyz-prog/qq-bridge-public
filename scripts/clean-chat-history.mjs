/**
 * 洗聊天历史：把**不属于聊天**的内容和重复写入清掉。
 *
 * 三类脏数据（2026-10-31 老大反馈时逐条核过）：
 *
 * ① 系统提示混进对话 —— 「⚠️ 这段对话我记太多了，换个新本子」「⚠️ 本条回复因疑似包含
 *    敏感信息被拦截」。这些是桥接发出去的故障通知，却被当成她自己说过的话记了下来。
 *    后果非常具体：她下次唤醒读到「自己」说过「换个新本子」，于是又接一句
 *    「这条我才看到，明白了，换个新本子」—— 越滚越多（private:<qq-id> 实测）。
 * ② 同一条回复被写两遍（相隔 1 秒），digest 里看着像她连着说了两遍同样的话。
 * ③ 上一版提示词强制要求「旧消息开头要带『这条我才看到』」，于是每重启一次就念一遍，
 *    历史里堆成复读机。提示词已改，这里把堆着的清掉。
 *
 * 只删明确的脏数据，正常聊天一个字不动。用法：
 *   node scripts/clean-chat-history.mjs [--dry]
 */
import { readFileSync, writeFileSync, copyFileSync, existsSync } from 'node:fs';

const FILE = new URL('../state/social-v2.json', import.meta.url);
const dry = process.argv.includes('--dry');

if (!existsSync(FILE)) {
  console.log('没有 state/social-v2.json，跳过');
  process.exit(0);
}

const db = JSON.parse(readFileSync(FILE, 'utf8'));

/** 桥接自己发的故障/系统通知，不是她的话。 */
const SYSTEM_NOTICE = /^⚠️\s*(这段对话我记太多了|上下文太长|本条回复因疑似包含敏感信息|消息未被接受|agent 处理出错)/;

/** 只在这几个时间跨度内算「同一条被写了两遍」，避免误删她真的重复强调。 */
const DUP_WINDOW_MS = 3000;

/**
 * 对系统通知的「回应」也是脏的。
 *
 * 系统通知本体已经删了，但她当时回过一句「这条我才看到，明白了，换个新本子」——
 * 这句话本身没毛病，问题在于它**描述的是内部动作**，留在 digest 里就被当成
 * 「我最近说过的话」，下一轮她还会接着这个话头讲。一起清掉。
 */
const REPLY_TO_NOTICE = /换个新本子/;

const stat = { notice: 0, dup: 0, repeat: 0 };
const touched = [];

for (const [key, conv] of Object.entries(db.conversations ?? {})) {
  const ms = Array.isArray(conv.recentMessages) ? conv.recentMessages : [];
  if (!ms.length) continue;
  const before = ms.length;
  const kept = [];
  for (const m of ms) {
    const text = String(m?.text ?? '');
    if (SYSTEM_NOTICE.test(text)) { stat.notice += 1; continue; }
    if (REPLY_TO_NOTICE.test(text)) { stat.notice += 1; continue; }
    const prev = kept[kept.length - 1];
    if (prev
        && String(prev.text ?? '') === text
        && Math.abs(Number(m.time || 0) - Number(prev.time || 0)) <= DUP_WINDOW_MS) {
      stat.dup += 1;
      continue;
    }
    kept.push(m);
  }
  // 「这条我才看到」堆成串的：连续多条只留最后一条。
  // 她真实的说话不会五分钟内重复同一句开场白五六次，那是历史错误的累积。
  const compacted = [];
  for (const m of kept) {
    const prev = compacted[compacted.length - 1];
    const isStale = /这条我才看到|过了挺久才看到/.test(String(m.text ?? ''));
    const prevIsStale = prev && /这条我才看到|过了挺久才看到/.test(String(prev.text ?? ''));
    if (isStale && prevIsStale) { stat.repeat += 1; compacted[compacted.length - 1] = m; continue; }
    compacted.push(m);
  }
  conv.recentMessages = compacted;
  // 未读里同样不该有系统通知。
  if (Array.isArray(conv.unread)) {
    conv.unread = conv.unread.filter((m) => !SYSTEM_NOTICE.test(String(m?.text ?? '')));
  }
  if (compacted.length !== before) touched.push(`${key}(${before}→${compacted.length})`);
}

console.log(`系统通知 ${stat.notice} 条 · 重复写入 ${stat.dup} 条 · 复读开场白 ${stat.repeat} 条`);
if (touched.length) console.log('涉及会话：' + touched.join(' '));
if (dry) { console.log('--dry 只报告不写盘'); process.exit(0); }
if (!stat.notice && !stat.dup && !stat.repeat) { console.log('没有需要清理的'); process.exit(0); }

const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
copyFileSync(FILE, new URL(`../state/social-v2.json.bak-clean-${stamp}`, import.meta.url));
writeFileSync(FILE, JSON.stringify(db, null, 2));
console.log('已写回，备份在 state/social-v2.json.bak-clean-' + stamp);
