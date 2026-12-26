// 唤醒提示词的「记忆族」，从 src/bridge-wake-prompt.js 搬出（2026-12-18）。
// 四段本是一件事：先按遗忘曲线清理/加固，再拼会话内记忆、跨会话沉淀摘要、刚看过的图。
// 逻辑逐字保留（含全部历史注释与判据说明）。
// 注意：本模块会**原地修改**传入的 st（decayTopics / decayImpressions / reinforceMemory），
// 并在有改动时调 deps.saveSocialV2State() 落盘——这是原有行为，不是副作用泄漏。
export function createWakeMemoryLines(deps) {
  const resolveForgetConfig = deps.resolveForgetConfig;
  const decayTopics = deps.decayTopics;
  const decayImpressions = deps.decayImpressions;
  const reinforceMemory = deps.reinforceMemory;
  const topImpressions = deps.topImpressions;
  const isImpressionDueForReinforcement = deps.isImpressionDueForReinforcement;
  const MEMORY_TOPIC_FRESH_MS = deps.MEMORY_TOPIC_FRESH_MS;
  const saveSocialV2State = deps.saveSocialV2State;
  const formatMemoryV2 = deps.formatMemoryV2;
  const emotionStore = deps.emotionStore;
  const emotionKeyOf = deps.emotionKeyOf;
  const resolveEmotionConfig = deps.resolveEmotionConfig;
  const path = deps.path;
  const fs = deps.fs;
  const STATE_DIR = deps.STATE_DIR;
  const cfg = deps.cfg;
  const readViewed = deps.readViewed;
  const relativeAgeText = deps.relativeAgeText;

  function buildWakeMemoryLines({ key, st }) {
    // 遗忘机制：注入前先清理已彻底淡忘的条目；将被展示的记忆视为「被想起」，
    // 强度回升 reinforceOnWake（不重置为 1）—— 常聊的人记得牢，久不见的慢慢淡。
    const memFc = resolveForgetConfig(cfg);
    if (memFc.enabled) {
      let memDirty = decayTopics(st.activeTopics, memFc);
      if (decayImpressions(st.memberImpressions, memFc)) memDirty = true;
      // 与 formatMemoryV2 的展示范围保持一致：没被注入的不算「被想起」。
      // 2026-11-08：过期话题既不注入也不续命，否则每轮唤醒都会把它救回 strength=1，
      // 「明早八点」这种 6 天前的约定会永远停在进行中的话题里。
      for (const t of (Array.isArray(st.activeTopics)
        ? st.activeTopics.filter((x) => x && x.text
          && (!x.lastMentionAt || Date.now() - Number(x.lastMentionAt) <= MEMORY_TOPIC_FRESH_MS))
        : []).slice(-10)) {
        if (reinforceMemory(t, memFc.topicHalfLifeMs, memFc.reinforceOnWake, Date.now(), { countRecall: false })) memDirty = true;
      }
      for (const [, im] of topImpressions(st.memberImpressions, 10)) {
        // 2026-11-24：只有「一个半衰期内真见过」的人才配被路过想起而续命。
        // 否则注入→+0.25→刷新锚点→继续注入，24 天没见的人永远满血，遗忘失效。
        if (!isImpressionDueForReinforcement(im, memFc.impressionHalfLifeMs)) continue;
        // 2026-11-29：注入是「路过看到」，不算认真复习（不增加间隔重复次数）。
        if (reinforceMemory(im, memFc.impressionHalfLifeMs, memFc.reinforceOnWake, Date.now(), { countRecall: false })) memDirty = true;
      }
      if (memDirty) saveSocialV2State();
    }
    const memoryText = formatMemoryV2(st, memFc, emotionStore.get(emotionKeyOf(key), resolveEmotionConfig(cfg)));
    // 社区做法（arXiv《Before Bringing It Up》）：记忆是素材，不是话题清单。
    // 只在「跟对方现在说的有关 + 提出来对他有用」时才说，否则容易变成翻旧账、背档案。
    const MEMORY_USE_HINT = '（上面这些是背景素材，不是聊天话题清单：只跟对方现在说的有关、提出来对他有用时，才自然提一句；不相干就别硬翻旧账，也别把人家忘了的事当谈资。真要数个数、算差几天、或者前后说法不一样时，别含糊带过——像平时说话那样边数边说（"我数数啊：靴子、雨衣、帐篷，三样"），同类的都数进去，按日期近的那个说法算。）';
    const memoryLine = memoryText ? `${memoryText}\n${MEMORY_USE_HINT}\n\n` : '';
    // ── 记忆库沉淀记忆（2026-11-04）：从 state/memory-library 回查此窗口的长期记忆 ──
    // 与上方 memoryLine（会话内 activeTopics）互补：这里是跨会话、跨时间的沉淀摘要，
    // 由 build-memory-library.mjs 从 DSH 全部会话抽取并按人/群分库生成。
    // 只在有该 key 的沉淀记忆时注入；空串=零成本。每轮都注入（像令牌/宪法那样），
    // 避免长会话压缩丢 bootstrap 后无记忆可用。
    const recallLine = (() => {
      try {
        const mp = path.join(STATE_DIR, 'memory-library', 'by-key.json');
        if (!fs.existsSync(mp)) return '';
        const map = JSON.parse(fs.readFileSync(mp, 'utf8'));
        const entries = map[key];
        if (!Array.isArray(entries) || !entries.length) return '';
        const MAX = 700;
        const now = Date.now();
        let buf = '';
        let newestTs = 0;
        for (const e of entries) {
          // 注入硬闸（2026-11-05）：生成脚本曾把「（无可见正文，多为系统/空会话）」
          // 的空壳摘要错配进别的人/群分库，注入出来就是「· RiverStyx ·（无可见正文…）」
          // 这种莫名其妙的一行，还把 700 字额度占满（群私聊记忆串台）。
          // 空条目与噪声摘要一律不进提示词；生成层另有归属护栏，两层叠加。
          const rawEssence = String(e.essence || '').trim();
          if (!rawEssence || /无可见正文|多为系统.空会话/.test(rawEssence)) continue;
          // 2026-11-08：原段只写「这是以前」却不写有多以前，模型把 4 天前的沉淀
          // 当成刚聊过的话接着答。现在每条都标相对时间、段首再报一次最新的距今多久。
          // 不硬砍 72h 时间窗：实测四个窗口 20 条沉淀记忆全部早于 72h，一刀切会把
          // 整段长期记忆清空（记忆变少不等于记忆变准），改为「标注 + 明令不答旧问题」。
          const createdTs = Number(e.createdAt);
          const dateTs = Date.parse(String(e.date || '').replace(/\//g, '-'));
          const ts = Number.isFinite(createdTs) && createdTs > 0
            ? createdTs
            : (Number.isFinite(dateTs) ? dateTs : 0);
          if (ts > newestTs) newestTs = ts;
          const ago = relativeAgeText(ts, now);
          const seg = `· ${ago} · ${e.title || e.date || '会话'}：${String(e.essence || '').replace(/\s+/g, ' ').trim().slice(0, 150)}`;
          if (buf.length + seg.length + 2 > MAX) break;
          buf += seg + '\n';
        }
        if (!buf) return '';
        return `【长期记忆库·历史背景】最新一条是 ${relativeAgeText(newestTs, now)} 的沉淀摘要，全部是**过去**的记录，不是这轮谁刚发来的消息（仅作背景参考，不必每次都提，也不要回答里面的旧问题）：\n${buf}\n\n`;
      } catch {
        return '';
      }
    })();
    // ── 图片记忆召回（2026-12-11）：把「刚看过的图」变成她能提起的记忆 ──
    // 与 recallLine（跨会话沉淀摘要）互补：这里只取最近看图记录，走「刚看过」语义，
    // 不做关键词硬匹配（画面描述是自然语言，跟聊天词对不上，硬匹配会永远不命中）。
    // 时间窗 2h、最多 2 条、预算 400 字；空串零成本；开关 rememberViewedImages=false 时不注入。
    const imageRecallLine = (() => {
      try {
        if (cfg.socialV2?.media?.rememberViewedImages === false) return '';
        const rows = readViewed();
        if (!rows.length) return '';
        const now = Date.now();
        const WINDOW = 2 * 60 * 60 * 1000;
        const MAX = 400;
        const recent = rows
          .filter((e) => Number(e?.ts) > 0 && now - Number(e.ts) <= WINDOW)
          .slice(-2);
        if (!recent.length) return '';
        let buf = '';
        for (const e of recent) {
          const desc = String(e?.describe || e?.theme || '').replace(/\s+/g, ' ').trim().slice(0, 150);
          if (!desc) continue;
          const ago = relativeAgeText(Number(e.ts), now);
          const seg = `· ${ago}：${desc}\n`;
          if (buf.length + seg.length > MAX) break;
          buf += seg;
        }
        if (!buf) return '';
        return `【你刚看过的图】（都是**刚过去**的画面，不是现在发来的新图；只在对方聊到相关画面时自然提，别硬说）：\n${buf}\n`;
      } catch {
        return '';
      }
    })();

    return { memFc, memoryLine, recallLine, imageRecallLine };
  }

  return buildWakeMemoryLines;
}
