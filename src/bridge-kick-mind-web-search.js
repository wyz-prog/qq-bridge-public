// 整函数搬出：kickMindWebSearch（57 行，原 src/bridge.js L19786~L19842）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
import { venueOf } from './bridge-pure-utils-misc.js';

export function createKickMindWebSearch(deps) {
  const resolveMindConfig = deps.resolveMindConfig;
  const log = deps.log;
  const webSearch = deps.webSearch;
  const pickWebSnippet = deps.pickWebSnippet;
  const pickStudySeed = deps.pickStudySeed;
  const cfg = deps.cfg;
  const mindStore = deps.mindStore;
  const PRIVATE_SUBJECT_RE = deps.PRIVATE_SUBJECT_RE;
  const ROOT = deps.ROOT;

  function kickMindWebSearch(key, tag = '入站') {
    try {
      const mcfg = resolveMindConfig(cfg);
      if (!mcfg.webSearch.enabled) return null;
      // 群里太杂：给群词查资料既费钱又没意义。
      if (venueOf(key).isGroup) return null;
      let subject = mindStore.pendingWebSearch(key, mcfg);
      // 题目源枯竭时自生一题（2026-12-03）：用户没玩电脑、旧题全查过/过期，
      // 主动求知就断了。从她自己见过的词 + 记过的兴趣里补种，让「自己去了解
      // 感兴趣的东西」有米下锅。只补一道、只种不像隐私的实词，失败静默。
      if (!subject) {
        const seed = pickStudySeed(key);
        if (seed) {
          const planted = mindStore.seedStudyQuestion(key, seed, mcfg);
          if (planted) {
            log(`[求知] ${key} 题库空，自生一道：「${planted}」`);
            subject = mindStore.pendingWebSearch(key, mcfg);
          }
        }
      }
      if (!subject) return null;
      if (PRIVATE_SUBJECT_RE.test(subject)) {
        log(`[求知] ${key} 跳过疑似隐私/个人信息词：「${subject}」`);
        return null;
      }
      log(`[求知] ${key} ${tag}：自己去查「${subject}」`);
      const guardCfg = cfg.socialV2?.curiosity?.guard ?? {};
      webSearch(subject, { root: ROOT })
        .then((res) => {
          // 防污染（2026-11-27）：外部摘要先过闸，再进心念层。
          // 命中指令注入的整条丢弃；孤证只标 single，回想时降级成「好像」。
          const picked = pickWebSnippet(res?.results, {
            maxChars: mcfg.webSearch.snippetMaxChars,
            requireMultiSource: guardCfg.requireMultiSource === true,
          });
          if (!picked.ok) {
            if (picked.dropped.length) {
              log(`[防污染] ${key} 丢弃可疑搜索结果：${picked.dropped.map((d) => d.reason).join('、')}`);
            } else if (picked.confidence === 'single') {
              log(`[防污染] ${key} 单源未印证，未入库：「${subject}」`);
            }
            return;
          }
          const saved = mindStore.recordWebAnswer(key, subject, picked.text, mcfg, Date.now(), {
            source: picked.domain,
            confidence: picked.confidence,
          });
          if (saved) {
            log(`[求知] ${key} 查到「${subject}」（${picked.confidence === 'multi' ? '多源印证' : '单源'}｜${picked.domain || '来源未知'}）`);
          }
        })
        .catch(() => {});
      return subject;
    } catch {
      return null;
    }
  }

  return kickMindWebSearch;
}
