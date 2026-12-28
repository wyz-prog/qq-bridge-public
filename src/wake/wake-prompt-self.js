// 唤醒提示词的「自我层」三件，从 src/bridge-wake-prompt.js 搬出（2026-12-18）。
// 逻辑逐字保留（含全部历史注释与判据说明），只把原本靠闭包捕获的东西改成 deps 注入。
//   selfLine      她写的那份（精简版，≤400 字）
//   selfMoodLine  按天攒的心情基调（慢变量，跟随变动段，避免破坏前缀缓存）
//   selfSaidLine  本轮已经说过的原话 + 实词骨架（防同一话题换词复读）
import { readSelfBrief } from '../self/self-project.js';

export function createWakeSelfLines(deps) {
  const resolveSelfConfig = deps.resolveSelfConfig;
  const renderSelfBlock = deps.renderSelfBlock;
  const promoteHabits = deps.promoteHabits;
  const checkDrift = deps.checkDrift;
  const readUsage = deps.readUsage;
  const loadExperiences = deps.loadExperiences;
  const resolveExperienceConfig = deps.resolveExperienceConfig;
  const getLastSelfSweepAt = deps.getLastSelfSweepAt;
  const setLastSelfSweepAt = deps.setLastSelfSweepAt;
  const resolveEmotionConfig = deps.resolveEmotionConfig;
  const noteMoodSample = deps.noteMoodSample;
  const moodBaseline = deps.moodBaseline;
  const emotionStore = deps.emotionStore;
  const emotionKeyOf = deps.emotionKeyOf;
  const buildSelfSaidNudge = deps.buildSelfSaidNudge;
  const STATE_DIR = deps.STATE_DIR;
  const cfg = deps.cfg;

  // 她自己写的那份：注入只走精简版，全篇留 state/self/self.md 由她现查。
  function buildSelfLine(st) {
    return (() => {
      try {
        const scfg = resolveSelfConfig(cfg);
        if (scfg.enabled === false) return '';
        // 心情基调不放在这里：它按天会变，塞进"稳定段"等于每跨一天就作废一次前缀缓存
        // （Don't Break the Cache, arXiv 2601.06007：只缓存逐字不变的前缀才有效，成本 −45~80%）。
        // 所以基调走下面的 selfMoodLine，排在情绪那一堆变动内容旁边。
        // 习惯沉淀（C6）+ 行为漂移（C4）：纯观察，不注入、不改行为，6 小时扫一次够用。
        try {
          if (Date.now() - getLastSelfSweepAt() > 6 * 3600 * 1000) {
            setLastSelfSweepAt(Date.now());
            const ecfgS = resolveExperienceConfig(cfg);
            promoteHabits(STATE_DIR, {
              usageStats: readUsage(STATE_DIR),
              experiences: loadExperiences(STATE_DIR, { ecfg: ecfgS })
            }, { cfg });
            const said = (Array.isArray(st.recentSelfSent) ? st.recentSelfSent : [])
              .map((m) => String((m && (m.text ?? m.plain)) || '')).filter(Boolean);
            if (said.length >= 10) checkDrift(STATE_DIR, said, { cfg });
          }
        } catch { /* 观察类失败绝不影响注入 */ }
        return renderSelfBlock(STATE_DIR, { cfg });
      } catch {
        return '';
      }
    })();
  }

  // 心情基调（C7）：按天攒的慢变量，不是此刻的 8 维瞬时值。
  // 2026-12-19：「我自己的账」也挂在这段——它每次都不一样，只有放在变动段才不废掉前缀缓存。
  // 账本在会话外面（state/self/activity/*.jsonl → index.json 的 brief），
  // 所以她换到另一个地方醒来，也知道别处发生过什么、自己欠着谁什么。
  function buildSelfMoodLine(key) {
    return (() => {
      let clause = '';
      try {
        if (resolveSelfConfig(cfg).enabled !== false) {
          const ecfgM = resolveEmotionConfig(cfg);
          const rec = emotionStore.get(emotionKeyOf(key), ecfgM);
          if (rec && rec.emotions) {
            noteMoodSample(STATE_DIR, rec.emotions, { cfg });
            clause = moodBaseline(STATE_DIR, { cfg }).clause;
          }
        }
      } catch { /* 心情算不出来不影响账本 */ }
      let ledger = '';
      try {
        const brief = readSelfBrief(STATE_DIR, { maxChars: 320 });
        if (brief) ledger = `我自己的账（会话外面记的）：${brief}`;
      } catch { /* 账本坏了不影响唤醒 */ }
      const parts = [clause, ledger].filter(Boolean);
      return parts.length ? `${parts.join('\n')}\n` : '';
    })();
  }

  // 本轮已说过的原话：最近 10 分钟自己发言不足 2 条，整段为空（零成本）。
  function buildSelfSaidLine(st) {
    return (() => {
      try {
        const pool = Array.isArray(st.recentSelfSent) ? st.recentSelfSent : [];
        if (pool.length < 2) return '';
        const lastIn = [...(Array.isArray(st.recentMessages) ? st.recentMessages : [])]
          .reverse().find((m) => m && !m.isSelf);
        const nudge = buildSelfSaidNudge({
          said: pool,
          incoming: lastIn ? String(lastIn.text ?? lastIn.plain ?? '') : '',
          now: Date.now(),
          windowMs: 10 * 60 * 1000,
          // 2026-12-05 社区方案：换话题硬钩子前置到生成端。本回合已连发 ≥3 条而对方
          // 明显给了新钩子（与整批自述基本不搭）时，注入「只接新句、旧拍到此为止」的
          // 强提示前置到生成端（事后语义闸已全拆，靠这里从源头防重复）。头一两句不传 → 零侵入。
          turnSent: Number(st.wakeTurn?.sent) || 0
        });
        return nudge ? `${nudge.text}\n\n` : '';
      } catch {
        return '';
      }
    })();
  }

  return { buildSelfLine, buildSelfMoodLine, buildSelfSaidLine };
}
