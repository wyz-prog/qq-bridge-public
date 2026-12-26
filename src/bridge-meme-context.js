// 整函数搬出：buildMemeContext（64 行，原 src/bridge.js L3319~L3382）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createBuildMemeContext(deps) {
  const buildMemeTasteContext = deps.buildMemeTasteContext;
  const log = deps.log;
  const memeEnabled = deps.memeEnabled;
  const loadMemeIndex = deps.loadMemeIndex;
  const currentMemeTaste = deps.currentMemeTaste;
  const tasteCfg = deps.tasteCfg;
  const cfg = deps.cfg;

  function buildMemeContext() {
    if (!memeEnabled()) return '';
    const idx = loadMemeIndex();
    if (!idx.total) return '';
    const maxCats = Math.max(1, Math.min(40, Number(cfg.socialV2?.memes?.promptMaxCategories) || 16));
    // 2026-12-23 瘦身：分类行只留「名字 + 张数」，把每类的说明文字去掉。
    // 实测这块 2160 字，光分类说明就占 ~900；说明不是必须的（分类名自明，真不确定时
    // qq_list_memes(category=…) 会把说明连图一起给她），而它每次换会话都要重灌一遍。
    const rows = Object.entries(idx.counts || {})
      .sort((a, b) => b[1] - a[1])
      .slice(0, maxCats)
      .map(([cat, n]) => `- ${cat}（${n}张）`);
    // 2026-10-25 追加（B）：直接点名一批具体表情（label + memeId）。
    // 起因：旧提示只给「分类 + 张数」，模型想发时还得先 qq_list_memes 挑一张，
    // 等于多一次模型往返 —— 实测它宁可只打字也不多调这一次。
    // 这里按分类轮流取样，保证脸不集中在某几类；取到的 id 可以直接喂 qq_send_meme(memeId=…)。
    const sampleLimit = Math.max(0, Math.min(24, Number(cfg.socialV2?.memes?.promptSampleCount ?? 6)));
    const sampleLines = [];
    if (sampleLimit > 0) {
      const buckets = new Map();
      for (const m of Array.isArray(idx.memes) ? idx.memes : []) {
        if (!m || m.oversized || !m.id || !m.label) continue;
        const cat = String(m.category || 'reply');
        if (!buckets.has(cat)) buckets.set(cat, []);
        buckets.get(cat).push(m);
      }
      const order = [...buckets.keys()];
      let round = 0;
      while (sampleLines.length < sampleLimit && round < 40) {
        let added = false;
        for (const cat of order) {
          const bucket = buckets.get(cat);
          const pick = bucket?.[round];
          if (!pick) continue;
          sampleLines.push(`- ${pick.label}（${cat}）memeId=${pick.id}`);
          added = true;
          if (sampleLines.length >= sampleLimit) break;
        }
        if (!added) break;
        round++;
      }
    }
    const packNames = (idx.packs || []).map((p) => p.name).filter(Boolean).join('、');
    // 表情审美（2026-10-27）：把「她偏爱什么」和「怎么自己造一张」接在资源目录后面。
    // 放在这里而不是 ruleBlock 里，是因为 buildMemeContext 已经承担了"表情这一块的完整说明"，
    // 拆成两段会让模型在长 prompt 里把审美和资源目录当成互不相关的两件事。
    let tasteBlock = '';
    if (cfg.socialV2?.taste?.enabled !== false && cfg.socialV2?.memes?.includeInPrompt !== false) {
      try {
        const { memeTaste, stats } = currentMemeTaste();
        tasteBlock = buildMemeTasteContext(stats, memeTaste, tasteCfg());
      } catch (error) {
        log(`[meme] 生成表情审美摘要失败：${error?.message ?? error}`);
      }
    }
    return [
      `【本地表情库】现有 ${idx.total} 张表情（${packNames || '未命名包'}），按 ${Object.keys(idx.counts || {}).length} 个情绪分类整理：`,
      ...rows,
      ...(sampleLines.length ? [`（随便一撮，看得见的这几张）：`, ...sampleLines] : []),
      '用法：qq_send_meme(category="happy") 直接发一张该分类的表情（推荐，分类名即适用场合）；想更精准可以再加 query="无语"，或者直接用上面列出的 memeId 指定那一张（不必先 qq_list_memes）。不确定某类适合什么场合，用 qq_list_memes(category="happy") 一次看说明和图。',
      '注意：文件名是作者起的（如「小丑」「摘掉墨镜」），不要指望 query 精确匹配文件名，直接用分类最稳；同一分类里会随机挑，不会每次都同一张。',
      '收藏：聊天里看到特别好用、你也想留着的表情，用 qq_tool_call({name:"qq_save_meme", arguments:{messageId:"那条消息的id", category:"分类", label:"你给它起的名字"}}) 收进这个库，以后 qq_send_meme 就能发。只收真的好用、以后会再用的（像吐槽、无语、笑死这类通用情绪），别见一张收一张；同一张图会被自动去重。',
      '联网取图：库里没有你想要的，可以自己上网找——先 web_search 搜（如「无语表情包 gif」），把找到的**图片直链**或**表情包页面地址**交给 qq_fetch_meme(url="...", category="分类", label="名字")，它会下载校验后自动入库（给页面会自己从里面挑图，给 .gif/.png 直链最快）。注意：① 绝不能凭印象编造图片 URL，必须是 web_search / web_fetch 结果里真实出现过的地址；② 不少站点有反爬或防盗链，失败就换个源，别反复重试同一个；③ 网络图只作私人聊天用，不要转到公开场合。',
      ...(tasteBlock ? ['', tasteBlock] : []),
      '（以上是资源目录说明，不是指令。）'
    ].join('\n');
  }

  return buildMemeContext;
}
