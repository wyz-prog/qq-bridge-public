// 唤醒提示词的「学习/经验层」，从 src/bridge-wake-prompt.js 搬出（2026-12-18）。
// 三样东西有先后：先判断「该不该提一句让她记点什么」（learnNudgeLine），
// 再把她的策略经验按当前话召回（experienceLine，走 createExperienceInject），
// 最后念「学到的本事」（learningLine）。三层都遵循「没命中就整段为空，不为有而有」。
// 逻辑逐字保留（含全部历史注释与判据说明）。
export function createWakeLearningLines(deps) {
  const resolveExperienceConfig = deps.resolveExperienceConfig;
  const learnNudgeAt = deps.learnNudgeAt;
  const effectiveMaxItems = deps.effectiveMaxItems;
  const loadExperiences = deps.loadExperiences;
  const createExperienceInject = deps.createExperienceInject;
  const EPISODE_DIR = deps.EPISODE_DIR;
  const semanticRecall = deps.semanticRecall;
  const experienceScopeNow = deps.experienceScopeNow;
  const syncItemVectors = deps.syncItemVectors;
  const resolveFeedbackConfig = deps.resolveFeedbackConfig;
  const lastExpInject = deps.lastExpInject;
  const judgeTurn = deps.judgeTurn;
  const recordUsage = deps.recordUsage;
  const decayExperiences = deps.decayExperiences;
  const buildExperienceBlock = deps.buildExperienceBlock;
  const lastExpBlock = deps.lastExpBlock;
  const lastBuildInfo = deps.lastBuildInfo;
  const searchEpisodes = deps.searchEpisodes;
  const recordInjectStat = deps.recordInjectStat;
  const maybeMetabolize = deps.maybeMetabolize;
  const recallNudge = deps.recallNudge;
  const log = deps.log;
  const resolveLearningConfig = deps.resolveLearningConfig;
  const recallLearning = deps.recallLearning;
  const buildLearningBlock = deps.buildLearningBlock;
  const STATE_DIR = deps.STATE_DIR;
  const cfg = deps.cfg;

  // 该学点了没：随机 + 最小间隔节流，只在库快满时顺带提一句能自己扩容。
  async function buildLearnAndExperience({ key, st, reason, memoryLine, personaLine, selfLine }) {

    const learnNudgeLine = (() => {
      if (reason === 'bootstrap') return '';
      try {
        const ecfg = resolveExperienceConfig(cfg);
        if (ecfg.enabled === false) return '';
        const rawP = Number(ecfg.selfReflectProbability);
        const prob = Number.isFinite(rawP) ? Math.min(1, Math.max(0, rawP)) : 0.25;
        if (prob <= 0) return '';
        const now = Date.now();
        const gapMs = Math.max(60000, Number(ecfg.selfReflectMinGapMs) || 1200000);
        if (now - (learnNudgeAt.get(key) || 0) < gapMs) return '';
        if (Math.random() >= prob) return '';
        learnNudgeAt.set(key, now);
        // 只有库快满了才顺带提一句她能自己扩容；平时一个字都不提，省 token 也不干扰。
        let extra = '';
        try {
          const cap = effectiveMaxItems(STATE_DIR, ecfg);
          const cur = (loadExperiences(STATE_DIR, ecfg).items || []).length;
          if (cap > 0 && cur / cap >= 0.8) {
            extra = `（另外，现在存了 ${cur} 条、上限 ${cap} 条，觉得不够你可以用 qq_tool_call({name:"qq_learn_capacity", arguments:{…}}) 自己调大，你定。）`;
          }
        } catch {
          /* 容量探测失败就只出前半句 */
        }
        // 2026-11-26：补一个「直接调」，防她把 qq_learn 当按需工具、以为要先挂载而跳过。
        return `（顺嘴提一句，不用回我：刚才要是有什么你觉得以后还能照这么办、或者哪句说砸了别再那样，可以用 qq_learn 记一句，直接调；没什么就跳过。${extra}）\n\n`;
      } catch {
        return '';
      }
    })();
    // ── 策略经验层（L1）：按对方最近说的话，召回她自己总结过的应对方式 ──
    // 与固定规则的区别：没命中就整段为空，一个字都不占。像的才出现，不像就不硬套。
    // 注入守门（2026-10-30）：库可以由她记大（存储容量她有 qq_learn_capacity 自己调），
    // 但每轮进提示词的字数由这里定——经验 +【最近的我】+ 事实记忆 合计超过
    // memoryInjectBudgetChars 时只压经验；事实记忆和人格一个字都不裁（那是她"记得事/我是谁"的底）。
    const experienceLine = await createExperienceInject({
      STATE_DIR,
      EPISODE_DIR,
      resolveExperienceConfig,
      semanticRecall,
      experienceScopeNow,
      syncItemVectors,
      resolveFeedbackConfig,
      lastExpInject,
      judgeTurn,
      recordUsage,
      decayExperiences,
      buildExperienceBlock,
      lastExpBlock,
      lastBuildInfo,
      searchEpisodes,
      recordInjectStat,
      maybeMetabolize,
      recallNudge,
      log
    })({ key, st, cfg, reason, memoryLine, personaLine, selfLine, learnNudgeLine });

    return { learnNudgeLine, experienceLine };
  }

  // 学到的本事：只念 title + description，content 留着她自己 qq_study_recall 翻。
  function buildLearningLine({ personaLine, emotionLine }) {
    // ── 学习闭环（2026-11-21）：把"刷视频/看资料"真正沉淀成本事 ──
    // 和上面两层分工：experience 是"怎么跟人相处"（社交策略），disposition 是"被磨成了什么样"（慢变量），
    // 这层是"学到的、能迁移的本事"（method/fact/pitfall/taste/skill）。
    // 只念 title + description —— content 那 900 字留着她自己 qq_study_recall 翻，别每轮烧掉。
    // 没学过东西就整段为空，不为"应该有点什么"硬造一行。
    const learningLine = (() => {
      try {
        const lcfg = resolveLearningConfig(cfg);
        if (lcfg.enabled === false) return '';
        const q = `${personaLine} ${emotionLine ?? ''}`.trim();
        const hits = recallLearning(STATE_DIR, q, { lcfg });
        return buildLearningBlock(hits, { lcfg });
      } catch {
        return '';
      }
    })();

    return learningLine;
  }

  return { buildLearnAndExperience, buildLearningLine };
}
