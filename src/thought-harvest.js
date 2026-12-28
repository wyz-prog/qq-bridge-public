/**
 * thought-harvest.js — 心念收割：从最近消息里捡出可以主动开口的由头
 *
 * 由 scripts/codemod-extract.mjs 于 2026-12-11 从 src/bridge.js 机械搬出：
 * 内容逐行保真，只去掉了公共缩进并给声明加了 `export `。要改逻辑请在这里改，别再搬回去。
 */
export function harvestThoughtsFromMemoryV2(st, now = Date.now()) {
  const list = Array.isArray(st?.recentMessages) ? st.recentMessages : [];
  const got = [];
  const seen = new Set((Array.isArray(st?.pendingThoughts) ? st.pendingThoughts : []).map((t) => String(t?.text ?? '')));
  const add = (text, motivation, ttlMs) => {
    const clean = String(text || '').replace(/\s+/g, ' ').trim().slice(0, 120);
    if (!clean || seen.has(clean) || got.some((g) => g.text === clean)) return;
    seen.add(clean);
    got.push({ text: clean, motivation, createdAt: now, expiresAt: now + ttlMs });
  };
  const ageOf = (m) => (m?.time ? now - Number(m.time) : Infinity);
  // ① 对方问了、她没回：从最后一条对方消息往回扫，遇到她的发言就停
  const peerAsks = [];
  for (let i = list.length - 1; i >= 0; i -= 1) {
    const m = list[i];
    if (!m || m.isSelf) break;
    const txt = String(m.text || '').trim();
    if (txt && /[?？]|吗|怎么|为什么|咋|多少|几点|哪儿|哪里|什么/.test(txt) && ageOf(m) < 48 * 3600_000) peerAsks.push(txt);
    if (peerAsks.length >= 2) break;
  }
  for (const q of peerAsks.slice(0, 2)) add(`他问过：${q}`, 'memory-question', 24 * 3600_000);
  // ② 长期话题（activeTopics 本来就是"没聊完的事"）：隔了 6 小时以上才捡，避免刚聊过又提。
  // 2026-12-11：这里原本是 `st.activeTopics`（没有 `?.`），一旦调用方传进 undefined
  // 就会整段抛 TypeError —— 而同一函数里别的字段都用了 `st?.`。独立模块要能容忍空输入。
  for (const topic of (Array.isArray(st?.activeTopics) ? st.activeTopics : []).slice(-4)) {
    const t = String(topic?.text || '').trim();
    const age = now - Number(topic?.lastMentionAt || 0);
    if (!t || t.length < 6 || t.length > 60 || /(别自己|别把|记得|注意|口径|规则|不要改)/.test(t) || age < 6 * 3600_000) continue;
    add(`你们之前聊到：${t}`, 'memory-topic', 24 * 3600_000);
    if (got.length >= 2) break;
  }
  // ③ 对方提过、已经隔了半天以上的具体事 → 适合问进展（太近的刚聊过，别重复）
  const eventRe = /(考试|面试|答辩|比赛|比稿|路演|汇报|展示|评委|加班|项目|论文|体检|看病|出差|搬家|装修|减肥|健身|练车|驾照|实习|找工作|入职|离职|吵架|生日|旅行|出游)/;
  const peerEvents = [];
  for (let i = list.length - 1; i >= 0 && peerEvents.length < 2; i -= 1) {
    const m = list[i];
    if (!m || m.isSelf) continue;
    const txt = String(m.text || '').trim();
    const age = ageOf(m);
    if (!txt || age < 12 * 3600_000 || age > 7 * 24 * 3600_000) continue;
    const hit = eventRe.exec(txt);
    if (hit) peerEvents.push(`${hit[1]}｜${txt.slice(0, 60)}`);
  }
  for (const e of peerEvents) {
    const [kw, raw] = e.split('｜');
    add(`他之前说「${raw}」，可以问问${kw}后来怎样了`, 'memory-event', 12 * 3600_000);
  }
  // ③ 她自己许下的「交付型」承诺：必须同时有承诺词和给/发/带这类交付动作，
  //    且不是道别话（"明天见""先去睡了"这种被当成承诺就成废话了——实测踩过）。
  const promiseRe = /(下次|改天|明天|回头|等会儿|一会儿|晚点)/;
  const deliveryRe = /(给你|发你|带你|教你|告诉你|给你看|请你|约你|帮你|留给你)/;
  const goodbyeRe = /(睡了|晚安|拜拜|明天见|先睡|去睡|睡觉)/;
  for (let i = list.length - 1; i >= 0 && got.length < 3; i -= 1) {
    const m = list[i];
    if (!m?.isSelf) continue;
    const txt = String(m.text || '').trim();
    if (!txt || ageOf(m) > 36 * 3600_000) continue;
    if (goodbyeRe.test(txt) || !promiseRe.test(txt) || !deliveryRe.test(txt)) continue;
    add(`你答应过：${txt}`, 'memory-promise', 18 * 3600_000);
  }
  // ④ 她自己的事（2026-11-16 老大：「也可以和对方说自己的事」）：
  //    从她自己说过的自述里捡——在学/在画/在追/在读/想试试这类，隔了半天以上才用，
  //    这样主动开口可以是「我这两天在弄 XX」，而不是只能问对方。
  const selfDoingRe = /(我在学|我在画|我在追|我在看|我在读|我在练|我在弄|我在搞|我想试试|我在研究|最近在|这几天在)/;
  for (let i = list.length - 1; i >= 0 && got.length < 3; i -= 1) {
    const m = list[i];
    if (!m?.isSelf) continue;
    const txt = String(m.text || '').trim();
    const age = ageOf(m);
    if (!txt || age < 6 * 3600_000 || age > 72 * 3600_000) continue;
    if (!selfDoingRe.test(txt)) continue;
    add(`你之前说自己在「${txt.slice(0, 60)}」——可以跟他说说进展`, 'memory-self', 18 * 3600_000);
  }
  return got.slice(0, 3);
}
