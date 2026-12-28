// 自己说过的话：跨入口只认一次（2026-12-24）
//
// 现场：state/chat-days/2026-12-24.jsonl 里同一句出现两行——先一条无 id，
// 28~53 秒后再来一条同文本带 id（18:04:41 / 18:05:09 那句「汤里那条鱼…」）。
//
// 根因：两套入口各记一次账。
//   ① 桥接自己发完自记：sendToQQ / 工具统一发送 → recordSentMessagesV2（带 ids 时带 id）；
//   ② DSH 侧直打 OneBot 成功后回 /api/socialV2/sent-ack 补记，该端点「只记账」，
//      body 里只有文本、没有 message_id，于是必然记成一条无 id 的。
// 后果不是"多发一遍"，而是她自己读到「这句话我说了两遍」（recentMessages 与日档各两行），
// 复读闸也看到两条互不相干的记录，判重失效。
//
// 这里只做一件最小的事：同 key 同文本在窗口内只认第一次，后来的补记直接跳过。
// 不改发送、不拦发送、不动额度——发不发得出仍由原路径负责。
const TTL_MS = 10 * 60 * 1000;
// 太短的话本来就该能连说（「嗯」「好」「在」），不参与去重。
const MIN_LEN = 10;
const MAX_PER_KEY = 40;

const seen = new Map(); // key -> Map<归一化文本, 记下的时刻>

function norm(text) {
  // 空白一律去掉再比：分词空格、全角空格、换行都不该让同一句变成两句。
  // 只在「刚说过」判重这一处用，不做语义判断，所以宁可比得松一点。
  return String(text ?? '').replace(/\s+/g, '');
}

export function resetSelfSentDedupe() {
  seen.clear();
}

/** 记一笔「这句是我说出去的」。太短的文本不记（返回 false）。 */
export function noteSelfSent(key, text, at = Date.now()) {
  const t = norm(text);
  if (!key || t.length < MIN_LEN) return false;
  const now = Number(at) || Date.now();
  let book = seen.get(key);
  if (!book) { book = new Map(); seen.set(key, book); }
  // 同一句再说一遍就把时刻顶到最新，不必再存两条。
  book.delete(t);
  book.set(t, now);
  if (book.size > MAX_PER_KEY) {
    // 先清过期的，再按最早记入的截到上限——留着老条目没有意义，判重只看窗口内。
    for (const [k, v] of book) { if (now - v > TTL_MS) book.delete(k); }
    while (book.size > MAX_PER_KEY) { book.delete(book.keys().next().value); }
  }
  return true;
}

/** 这句最近是不是已经记过（默认 10 分钟内）。 */
export function isSelfSentRecently(key, text, at = Date.now(), ttlMs = TTL_MS) {
  const t = norm(text);
  if (!key || t.length < MIN_LEN) return false;
  const last = seen.get(key)?.get(t);
  if (last == null) return false;
  return (Number(at) || Date.now()) - last <= (Number(ttlMs) || TTL_MS);
}

/** 从一批待补记的文本里挑出「账本里还没有的」，返回 {fresh, skipped}。 */
export function pickUnrecorded(key, messages, at = Date.now()) {
  const list = Array.isArray(messages) ? messages : [];
  const fresh = [];
  let skipped = 0;
  for (const m of list) {
    if (isSelfSentRecently(key, m, at)) { skipped++; continue; }
    fresh.push(m);
  }
  return { fresh, skipped };
}
