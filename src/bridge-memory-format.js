// bridge-memory-format.js —— 从 bridge.js main() 工厂化搬出的 1 个函数（formatMemoryV2）。
// 依赖全部显式注入，缺一个启动即抛错，不允许静默 undefined。
import { resolveForgetConfig, shouldShowTopic, groupTopicIndexes, memoryStage, memoryStrength } from './memory/memory-forgetting.js';
import { topImpressions } from './bridge-pure-utils-misc.js';
import { renderTraitLine } from './impression-trait.js';

const REQUIRED_DEPS = ["MEMORY_TOPIC_FRESH_MS","memoryAffect"];

export function createMemoryFormat(deps = {}) {
  const missing = REQUIRED_DEPS.filter((k) => !(k in deps));
  if (missing.length) throw new Error(`${missing.join(', ')} 缺失：工厂化模块依赖必须全部注入`);
  const MEMORY_TOPIC_FRESH_MS = deps.MEMORY_TOPIC_FRESH_MS;
  const memoryAffect = deps.memoryAffect;

function formatMemoryV2(st, fcfg, affectRec) {
    if (!st) return '';
    // 遗忘参数缺省时按默认值计算（enabled 默认 true）；计算是纯读，不改状态。
    const fc = fcfg || resolveForgetConfig(undefined);
    const useForget = fc.enabled !== false;
    const now = Date.now();
    const lines = [];
    const topics = Array.isArray(st.activeTopics)
      ? st.activeTopics.filter((t) => {
        if (!t || !t.text) return false;
        // 约定过期超过一天：不再占「进行中」的位置（state 里仍留着，qq_memory_query 查得到）。
        const exp = Number(t.expiresAt) || 0;
        if (exp && now - exp > 24 * 3600 * 1000) return false;
        if (useForget) return shouldShowTopic(t, fc, now);
        // 遗忘关闭时退回旧的 24 小时窗口
        return !t.lastMentionAt || now - Number(t.lastMentionAt) <= MEMORY_TOPIC_FRESH_MS;
      })
      : [];
    if (topics.length) {
      lines.push('【进行中的话题】');
      // 同一个事件可能被写了多个版本（如「明早八点开锅」一天改了 6 次，措辞各不同）。
      // 组内只展开最早 + 最新，中间折叠成一行计数：首尾保住来龙去脉，
      // 中间版本不再一起挤进提示词（全文仍在 state 里，qq_memory_query 查得到）。
      // 整体最多再展开 8 条，超出的也计入折叠数。
      let folded = 0;
      const keep = new Set();
      for (const group of groupTopicIndexes(topics, now)) {
        if (group.length <= 2) { group.forEach((i) => keep.add(i)); continue; }
        keep.add(group[0]);
        keep.add(group[group.length - 1]);
        folded += group.length - 2;
      }
      // C9：谁进这 8 个名额，交给情绪偏置决定（不偏置时与"取最近 8 条"完全等价）。
      const pickedTopics = memoryAffect.pickTopics(topics, [...keep].sort((a, b) => a - b), affectRec, 8);
      folded += keep.size - pickedTopics.length;
      for (const t of pickedTopics) {
        const ago = t.lastMentionAt ? Math.round((now - t.lastMentionAt) / 60000) : 0;
        // 约定到点就「过去了」：不删、不装作没发生，但也不许再当「还没做」来提醒。
        const exp = Number(t.expiresAt) || 0;
        const expired = exp > 0 && now > exp;
        const stale = expired
          ? '（这事已经过去了，别再当成还没发生）'
          : (t.lastMentionAt && now - Number(t.lastMentionAt) > 2 * 60 * 60 * 1000 ? '（已搁置）' : '');
        if (useForget) {
          const stage = memoryStage(memoryStrength(t, fc.topicHalfLifeMs, now), fc);
          if (stage === 'gist') {
            // 只剩轮廓：像人一样「记得有这回事，但想不起内容」。
            lines.push(`- ${t.text.slice(0, 8)}……（剩下的想不起来了）`);
            continue;
          }
          const fuzzyTag = stage === 'fuzzy' ? '（印象模糊了）' : '';
          lines.push(`- ${t.text}${fuzzyTag}${stale}（${ago > 0 ? ago + '分钟前' : '刚刚'}）${t.pendingQuestion ? `；待追问：${t.pendingQuestion}` : ''}`);
        } else {
          lines.push(`- ${t.text}${stale}（${ago > 0 ? ago + '分钟前' : '刚刚'}）${t.pendingQuestion ? `；待追问：${t.pendingQuestion}` : ''}`);
        }
      }
      if (folded > 0) lines.push(`- （另有 ${folded} 条同主题的中间版本，记不太清了）`);
    }
    // 长期档案（称呼/生日/喜好/忌讳/长期事实）：不衰减，常驻；和话题分开，避免被一堆流水话题挤掉。
    const prof = st.profile && typeof st.profile === 'object' && !Array.isArray(st.profile) ? st.profile : null;
    if (prof) {
      const rows = [];
      const addr = prof.nickname || prof.name;
      if (addr) rows.push(`- 怎么称呼：${addr}`);
      if (prof.birthday) rows.push(`- 生日：${prof.birthday}`);
      if (prof.address) rows.push(`- 常驻地：${prof.address}`);
      if (Array.isArray(prof.likes) && prof.likes.length) rows.push(`- 喜欢：${prof.likes.join('、')}`);
      if (Array.isArray(prof.dislikes) && prof.dislikes.length) rows.push(`- 不喜欢：${prof.dislikes.join('、')}`);
      if (Array.isArray(prof.facts)) for (const f of prof.facts.slice(-12)) rows.push(`- ${f}`);
      if (rows.length) {
        lines.push('【关于 ta 的长期档案】');
        lines.push(...rows);
      }
    }
    const thoughts = Array.isArray(st.pendingThoughts) ? st.pendingThoughts.filter((t) => t && t.text && (!t.expiresAt || Date.now() < t.expiresAt)) : [];
    if (thoughts.length) {
      lines.push('【你想说但还没说的】');
      for (const t of thoughts.slice(-10)) {
        lines.push(`- ${t.text}${t.motivation ? `（${t.motivation}）` : ''}`);
      }
    }
    const impressions = st.memberImpressions && typeof st.memberImpressions === 'object' ? st.memberImpressions : {};
    const picked = memoryAffect.pickImpressions(topImpressions(impressions, 20), affectRec, 10);
    if (picked.length) {
      lines.push('【对群友的印象】');
      for (const [name, im] of picked) {
        // C10 印象带证据：只注入 conf ≥ 2 的条目，每人正文 ≤ 60 字（超出截断加省略号）。
        const traitLine = renderTraitLine(im.traits);
        // 尾号是「这个人的硬身份」：昵称改了她也不会认错人。没有尾号的老条目就不显示。
        const aka = im.uid ? `（#${String(im.uid).slice(-4)}）` : '';
        const interact = `互动 ${Number(im.interactionCount) || 0} 次`;
        if (useForget) {
          const stage = memoryStage(memoryStrength(im, fc.impressionHalfLifeMs, now), fc);
          if (stage === 'gist') {
            // 只剩轮廓：认得出这个人，但想不起具体特征。
            lines.push(`- ${name}${aka}：（只剩点印象了，想不起具体，${interact}）`);
            continue;
          }
          const fuzzyTag = stage === 'fuzzy' ? '（印象有点模糊了）' : '';
          lines.push(`- ${name}${aka}：${traitLine || '暂无记录'}${fuzzyTag}（${interact}）`);
        } else {
          lines.push(`- ${name}${aka}：${traitLine || '暂无记录'}（${interact}）`);
        }
      }
    }
    return lines.join('\n');
  }

  return { formatMemoryV2 };
}
