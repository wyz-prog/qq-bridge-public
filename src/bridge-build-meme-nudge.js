// 整函数搬出：buildMemeNudge（50 行，原 src/bridge.js L3318~L3367）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
import { venueOf } from './bridge-pure-utils-misc.js';

export function createBuildMemeNudge(deps) {
  const memeEnabled = deps.memeEnabled;
  const loadMemeIndex = deps.loadMemeIndex;
  const cfg = deps.cfg;
  // 2026-12-17 01:00 修：这条依赖会在函数里被 `+= 1` 推进，按值传进来再写就是
  // 「Assignment to constant variable」——文件头注释第 3 行专门警告过这种情况，
  // 但装配时还是按值传了。后果不是少转一格游标，是**每次唤醒都抛异常**：
  //   [reserved2] 计划唤醒异常 group:X: Assignment to constant variable. at buildMemeNudge
  // 每次补投/唤醒走到这里就断，消息发不出去。改成 get/set 成对注入；
  // 没给 setter 时退化成只读（游标不动但不炸），绝不能再让整条唤醒链跟着挂。
  const getMemeNudgeCursor = typeof deps.getMemeNudgeCursor === 'function'
    ? deps.getMemeNudgeCursor
    : () => (Number(deps.memeNudgeCursor) || 0);
  const setMemeNudgeCursor = typeof deps.setMemeNudgeCursor === 'function'
    ? deps.setMemeNudgeCursor
    : () => {};

  function buildMemeNudge(key) {
    if (!memeEnabled()) return '';
    const idx = loadMemeIndex();
    if (!idx.total) return '';
    // 群聊给 4 类、私聊 6 类：群里有日预算卡着，每轮多几十 token 就是提前进 watch 档。
    const isGroup = venueOf(key).isGroup;
    const fallback = isGroup ? 4 : 6;
    const limit = Math.max(0, Math.min(15, Number(cfg.socialV2?.memes?.nudgeSampleCount ?? fallback)));
    if (limit <= 0) return '';
    const usable = new Set((Array.isArray(idx.memes) ? idx.memes : [])
      .filter((m) => m && !m.oversized && m.id && m.label)
      .map((m) => String(m.category || 'reply')));
    const cats = Object.keys(idx.counts || {}).filter((c) => usable.has(c));
    if (!cats.length) return '';
    const start = ((getMemeNudgeCursor() * limit) % cats.length + cats.length) % cats.length;
    const picked = [];
    for (let i = 0; i < cats.length && picked.length < limit; i++) picked.push(cats[(start + i) % cats.length]);
    setMemeNudgeCursor(getMemeNudgeCursor() + 1);
    const rows = picked.map((c) => {
      // 取描述里前三个顿号分隔的词，够她判断场合，也不必把整句搬进每轮上下文。
      // 再兜一层 18 字硬截断：有些描述整段没有分隔符（"不好意思或眨眼卖萌的回应"），
      // 三个词拼起来会撑到三十多字，白占每轮的 token。
      const words = String(idx.categories?.[c] || '')
        .replace(/^用于/, '')
        .split(/[、，,；;。]/)
        .map((s) => s.trim())
        .filter(Boolean)
        .slice(0, 3);
      const joined = words.length ? words.join('、') : '（通用）';
      return `- ${c}：${joined.length > 18 ? `${joined.slice(0, 18)}…` : joined}`;
    });
    // 私聊加一句密度暗示（2026-10-26）：实测软提示在私聊里几乎不被采用——
    // 10-26 全天 28 次发言类调用、0 次 qq_send_meme。措辞避开「每 N 条一张」
    // 这种会被读成配额的说法，只给「正常人在这儿会怎么做」的参照。
    const privateHint = isGroup
      ? null
      : '私聊没外人：熟人面前的你本来就该比群里表情多——两三句里带一张很正常，想到就补，别攒着。';
    return [
      '【顺手补张表情】说完一句，如果心里有张脸，就补一张：qq_send_meme(text="这句话", category="分类") —— 一次调用连话带图；纯表情就省掉 text。不用等「该回表情」的场合，这是你说话的方式。',
      // 2026-11-05 01:30：老大当场抓到「思考过程里说要发表情、结果没发」——
      // 模型把动作写成「（悄悄补一张 shy 类的表情）」，以为写作等于执行。这句专门堵它。
      '注意：「补一张表情」这件事**只有真的调 qq_send_meme 才算做到**。写在括号里、或在话里提一句「我给你发个表情」，对方那边什么都收不到；正文/独白里描述的动作不会被执行。',
      // 2026-11-09 群里「图片怎么又发成字符了」：模型照着入站格式往 messages 数组里写
      // `[图片]`，群里连着十几轮都多发出一条纯文字「[图片]」。占位符只在桥内部有效。
      '也**不要**把 `[图片]`、`[表情]` 这类方括号标记写进 messages 当占位符 —— 那是桥给你看的入站标记，真发出去对方只看到几个字。要发表情就调 qq_send_meme，要发图就 qq_generate_image 再 qq_send_image。',
      ...(privateHint ? [privateHint] : []),
      '眼下的分类（传 category 会自动随机挑一张）：',
      ...rows
    ].join('\n') + '\n\n';
  }

  return buildMemeNudge;
}
