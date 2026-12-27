// 「同一件事又在说了」→ 给唤醒提示补一句换角度的话。
//
// 从 buildWakePromptV2 里 67 行的立即执行块原样搬出（第 63 刀）。
// 原块是 IIFE，每次唤醒现算一次；搬出后工厂在 main 建一次，
// 调用时把当次的 key / st 快照传进来 —— 语义完全不变。
//
// 为什么值得单独成模块：这段是「自然度」的核心。它决定小吉什么时候
// 不该再讲同一个话题，判断链有两条独立信号（文字相似度 + 画面指纹），
// 以前埋在 1052 行的 prompt 拼装里，改一次要在几千行里找。
//
// 两条信号必须都留：同一张 48×48 小图她换 3 种说法，bigram 相似度实测
// 只有 0.05~0.14，文字信号永远抓不到，只有画面指纹认得出是同一张。

const REQUIRED_DEPS = [
  'cfg', 'nearDuplicateScore', 'sameBeatScene', 'repeatedImageView',
  'log', 'pickLifeSeed', 'STATE_DIR', 'loadLife', 'pickFreshAngle', 'path'
];

// 复读判定的两个阈值，原块里是字面量，抽出来是为了直测能锚住
const NEAR_DUP_THRESHOLD = 0.5;
const RECENT_SELF_WINDOW = 8;
const SAME_BEAT_WINDOW = 6;
const IMAGE_REPEAT_WINDOW_MS = 6 * 3600 * 1000;
const IMAGE_REPEAT_MIN_COUNT = 2;

export function createFreshAngle(deps) {
  for (const k of REQUIRED_DEPS) {
    if (!(k in deps)) {
      throw new Error(`createFreshAngle 缺失：工厂化模块依赖必须全部注入 -> ${k}`);
    }
  }
  const {
    cfg, nearDuplicateScore, sameBeatScene, repeatedImageView,
    log, pickLifeSeed, STATE_DIR, loadLife, pickFreshAngle, path
  } = deps;

  /**
   * @param {{ key: string, st?: object }} args
   * @returns {string} 提示行（末尾带两个换行），不需要时返回空串
   */
  function build(args) {
    const key = args && args.key;
    if (!key) throw new Error('createFreshAngle.build 缺失：必须传 key');
    const st = args.st && typeof args.st === 'object' ? args.st : {};

    try {
      const fc = (cfg.socialV2 && cfg.socialV2.topicFreshness) || {};
      if (fc.enabled === false) return '';
      const pool = Array.isArray(st.recentSelfSent) ? st.recentSelfSent : [];
      const texts = pool.slice(-RECENT_SELF_WINDOW)
        .map((m) => String((m && (m.text ?? m.plain)) || ''))
        .filter(Boolean);
      if (texts.length < 2) return '';

      // 只在「真的开始复读」时出手——正常聊天一个字都不加，这是自然度的关键。
      // 上一版是定时注入（每 20 分钟一次），等于不管她有没有事都往嘴里塞一句提示，读起来像有人在旁边提词。
      let risky = false;
      for (let i = 0; i < texts.length && !risky; i += 1) {
        for (let j = i + 1; j < texts.length; j += 1) {
          if (nearDuplicateScore(texts[i], texts[j]) >= NEAR_DUP_THRESHOLD) { risky = true; break; }
        }
      }
      if (!risky) risky = Boolean(sameBeatScene(pool.slice(-SAME_BEAT_WINDOW)));

      // 与文字无关的第二条风险信号：同一张图（画面指纹相近）6 小时内已被记过 ≥2 次。
      // 为什么非要单独这条：同一张 48×48 小图她换 3 种说法，实测 bigram 相似度只有 0.05~0.14，
      // 上面那圈 nearDuplicateScore ≥0.5 永远抓不到——只有画面指纹认得出是同一张。
      let imgRep = null;
      try {
        imgRep = repeatedImageView({ key, windowMs: IMAGE_REPEAT_WINDOW_MS, minCount: IMAGE_REPEAT_MIN_COUNT });
      } catch {
        imgRep = null;
      }
      if (imgRep) risky = true;
      if (!risky) return '';

      // 图的问题就按图说：比空泛的「换个角度」贴题，也不容易说出戏。
      if (imgRep) {
        log(`[fresh] ${key} 同图已讲 ${imgRep.count} 遍（指纹命中，复读风险）`);
        return `【这张图】同一张图你前面已经讲过 ${imgRep.count} 遍了。别再描述画面里有什么，直接说一句你的反应，或者干脆聊别的。\n\n`;
      }

      // 有真实旧事就先用旧事（有细节、有时间、是她自己说过的），没有才回落到泛角度。
      let seed = null;
      try {
        seed = pickLifeSeed({
          stateDir: STATE_DIR,
          recentTexts: texts,
          loadLife,
          minWeight: Number(fc.seedMinWeight) || 2
        });
      } catch {
        seed = null;
      }
      if (seed) {
        log(`[fresh] ${key} 旧事素材=${seed.id}（复读风险已触发）`);
        return `${seed.text}\n\n`;
      }

      const lastIn = [...(Array.isArray(st.recentMessages) ? st.recentMessages : [])]
        .reverse().find((m) => m && !m.isSelf);
      const pick = pickFreshAngle({
        recentTexts: pool.map((m) => String((m && (m.text ?? m.plain)) || '')).filter(Boolean),
        incoming: lastIn ? String(lastIn.text ?? lastIn.plain ?? '') : '',
        ledgerPath: path.join(STATE_DIR, 'topic-ledger.json'),
        now: Date.now(),
        gapMs: Number(fc.gapMs) || undefined,
        cooldownMs: Number(fc.cooldownMs) || undefined
      });
      if (!pick) return '';
      log(`[fresh] ${key} 换个角度=${pick.angle.id}（${pick.angle.tag}）`);
      return `${pick.text}\n\n`;
    } catch {
      return '';
    }
  }

  return { build };
}