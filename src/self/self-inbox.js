// 她的收件箱（2026-12-19）
//
// 为什么要它：现在消息是落进"某个会话的未读"里的——群消息进群会话，私聊进私聊会话。
// 于是必须有一个"群会话里的她"醒着去接，这就是"群里还有个她"的物理来源。
//
// 社区做成的形状都长这样（Restate Durable Actors：每个 actor 一个 inbox、一条一条处理；
// Cloudflare Durable Objects：一个身份一个对象，消息进来唤醒它，空闲就睡）：
//   **收件箱属于身份，不属于执行器。**
//
// 这一版刻意**不新建存储**：未读本来就已经在各会话的 unread 里躺着，缺的只是"把它们并成
// 一个人看到的一摞"。所以这里只做纯函数合并——不写盘、不改桥接收消息的那段代码，
// 零风险，而且不会出现"两份未读对不上"的新债。
import fs from 'node:fs';
import path from 'node:path';

export const INBOX_WINDOW_MS = 30 * 60 * 1000;

/** 把各会话的未读并成一摞，按时间排（旧的在前面：人也是先看最久没回的那条）。 */
export function mergeInbox(socialV2State, { now = Date.now(), windowMs = INBOX_WINDOW_MS } = {}) {
  const conv = socialV2State?.conversations && typeof socialV2State.conversations === 'object' ? socialV2State.conversations : {};
  const items = [];
  for (const [place, st] of Object.entries(conv)) {
    const unread = Array.isArray(st?.unread) ? st.unread : [];
    for (const m of unread) {
      if (!m || m.isSelf) continue;
      const at = Number(m.time) || 0;
      if (!at || now - at > windowMs) continue;
      items.push({
        place,
        at,
        from: String(m.sender || ''),
        text: String(m.plain ?? m.text ?? '').slice(0, 200),
        owner: !!m.isOwner,
        messageId: m.messageId == null ? null : String(m.messageId)
      });
    }
  }
  items.sort((a, b) => a.at - b.at);
  return items;
}

/** 按地方汇总：哪儿多少条、最早那条多久了、老大在不在里面说话。 */
export function summarizeInbox(items, now = Date.now()) {
  const byPlace = new Map();
  for (const it of items) {
    const cur = byPlace.get(it.place) || { place: it.place, count: 0, oldestAt: it.at, ownerSaid: false, latest: it };
    cur.count += 1;
    if (it.at < cur.oldestAt) cur.oldestAt = it.at;
    if (it.owner) cur.ownerSaid = true;
    if (it.at >= (cur.latest?.at || 0)) cur.latest = it;
    byPlace.set(it.place, cur);
  }
  const places = [...byPlace.values()]
    .map((p) => ({ ...p, ageSec: Math.max(1, Math.round((now - p.oldestAt) / 1000)) }))
    .sort((a, b) => b.count - a.count);
  return { total: items.length, places };
}

/** 给她看的一句人话。 */
export function describeInbox(summary) {
  if (!summary.total) return '最近半小时没人找你。';
  const bits = summary.places.map((p) => {
    const who = /^group:/.test(p.place) ? '群里' : '私聊里';
    const mins = p.ageSec >= 60 ? `${Math.round(p.ageSec / 60)} 分钟前` : `${p.ageSec} 秒前`;
    return `${who} ${p.count} 条（最早 ${mins}${p.ownerSaid ? '，老大在里面说过话' : ''}）`;
  });
  return `有人找你：${bits.join('；')}。`;
}

/** 直接读 state/social-v2.json 的便捷入口（只读，不写）。 */
export function inboxFromStateFile(file, opts = {}) {
  let state = null;
  try {
    state = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return { items: [], summary: { total: 0, places: [] } };
  }
  const items = mergeInbox(state, opts);
  return { items, summary: summarizeInbox(items, opts.now ?? Date.now()) };
}

export function socialStatePath(stateDir) {
  return path.join(stateDir, 'social-v2.json');
}
