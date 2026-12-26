// 整函数搬出：buildTasteNudgeLine（34 行，原 src/bridge.js L3709~L3742）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createBuildTasteNudgeLine(deps) {
  const buildTasteNudge = deps.buildTasteNudge;
  const log = deps.log;
  const extractTasteMentions = deps.extractTasteMentions;
  const tasteEnabled = deps.tasteEnabled;
  const tasteCfg = deps.tasteCfg;
  const tasteSnapshotForPrompt = deps.tasteSnapshotForPrompt;
  const cfg = deps.cfg;

  function buildTasteNudgeLine(key, st) {    if (!tasteEnabled() || cfg.socialV2?.taste?.includeInPrompt === false) return '';
    const last = [...(Array.isArray(st.recentMessages) ? st.recentMessages : [])]
      .filter((m) => m && !m.isSelf && String(m.sender ?? '') !== '我' && !m.isOwner)
      .pop();
    if (!last) return '';
    const text = String(last.text || last.plain || '');
    if (!text) return '';
    const tcfg = tasteCfg();
    const snap = tasteSnapshotForPrompt();
    const nudge = buildTasteNudge(text, { likes: snap.likes, hates: snap.hates }, tcfg);
    if (nudge) { log(`[好恶] ${key} 消息提到她的口味，注入立场提示 ${nudge.length} 字`); return nudge; }
    // 2026-12-14：采集侧最有效的一招不是"提醒她记账"，是**别人先表态**。
    // 实测她的 2869 段自发言论里一次"我喜欢X"都没有（scripts/taste-backfill.mjs 回填 0 条），
    // 所以账本 46 天空着不是正则漏抓，是她根本不会主动说。人不会凭空建档案，
    // 但朋友说"我讨厌香菜"的时候，人都会接一句自己的态度——这一句就是口味的来源。
    try {
      const theirs = extractTasteMentions(text, { maxPerText: 2 });
      if (theirs.length) {
        const snapNow = tasteSnapshotForPrompt();
        const known = new Set([...snapNow.likes, ...snapNow.hates].map((x) => x.thing));
        const fresh = theirs.filter((m) => !known.has(m.thing))[0];
        if (fresh) {
          const verb = fresh.sentiment >= 0 ? '喜欢' : '受不了';
          return `【轮到你了】${String(last.sender || '对方').slice(0, 12)}刚说 TA ${verb}「${fresh.thing}」——你自己呢？真有感觉就顺着说，并用 qq_taste(thing="${fresh.thing}", sentiment=0.6, why="…") 记一笔；没感觉就别附和，更别为了显得合群硬表态。\n`;
        }
      }
    } catch { /* 抓不到就不推，宁可不记 */ }
    // 2026-12-14：采集侧引导。好恶层 46 天空转的真实原因是她不说"我喜欢X"（经验 12-13），
    // 所以在对方聊到可评价的东西、又没命中已有口味时，轻推一句让她主动记一笔（qq_taste）。
    if (/(喜欢|讨厌|恶心|好看|好丑|好听|难听|好玩|无聊|可爱|难看|香|难吃|绝了|爱了|踩雷|种草|避雷)/.test(text)) {
      return '（如果刚聊的这东西你真有感觉——喜欢还是嫌弃——可以用 qq_taste 记一笔 things，以后你就有了自己的口味。不用每次都记，真有感觉才记。）\n';
    }
    return nudge;
  }

  return buildTasteNudgeLine;
}
