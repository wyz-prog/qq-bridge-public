// 整函数搬出：updateAffinityForMessage（61 行，原 src/bridge.js L3809~L3869）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
import { venueOf } from './bridge-pure-utils-misc.js';

export function createUpdateAffinityForMessage(deps) {
  const resolveAffinityConfig = deps.resolveAffinityConfig;
  const classifyMessage = deps.classifyMessage;
  const log = deps.log;
  const extractAxisSignals = deps.extractAxisSignals;
  const AXIS_META = deps.AXIS_META;
  const cfg = deps.cfg;
  const affinityStore = deps.affinityStore;
  const ROAST_TARGET_WORDS = deps.ROAST_TARGET_WORDS;
  const ROAST_TARGET_RE = deps.ROAST_TARGET_RE;

  function updateAffinityForMessage(key, sender, text, isOwner) {
    try {
      const acfg = resolveAffinityConfig(cfg);
      // 2026-11-17 老大拍板「老大入账」：owner 也要记好感，否则好感账本永远是空的。
      // 怼人档位另有 buildRoastNudge 的 isOwner→tier0 硬保护，不会因此被怼。
      if (!acfg.enabled) return;
      // 2026-11-27：只留前十的排名用「最近说话时间」——先给已有记录打个时间戳。
      // 没有账目的人不新建记录（否则账本被路过的群友填满）。
      try { affinityStore.markSeen(key, sender, Date.now()); } catch { /* 忽略 */ }
      const verdict = classifyMessage(text);
      const { isGroup, isPrivate } = venueOf(key);
      // 2026-12-01 软攻击：弱词（挑衅/阴阳/嫌/装/胖）不再自动扣好感，只留一行日志。
      // 判据见 affinity-lib.HARD_ATTACK_RE —— 鲸鱼群斗嘴曾把鱼Q~ 打到 -46、林雨汐打到下限。
      // 必须在这里早退：否则会掉进下面的 nurture/kind 分支，斗嘴反而涨分。
      if (verdict.softAttack) {
        log(`[好感] ${key} 「${sender}」弱信号不记账（${verdict.types.join('/')} 命中：${(verdict.attackWords || []).slice(0, 3).join('、')}）｜${String(text || '').replace(/\s+/g, ' ').slice(0, 60)}`);
        return;
      }
      // 2026-12-01：非夸正信号也涨好感（守约/关心/有梗/私聊/深夜），不再只看谁夸她。
      // 词表管硬信号、每天封顶 3 分；攻击与哄仍走各自原分支，不叠加。
      if (!verdict.attack && !verdict.kind) {
        const signals = extractAxisSignals(text, {
          wordVerdict: verdict,
          isPrivate,
          hour: new Date().getHours()
        }).filter((s) => s.delta > 0 && s.axis !== 'affection');
        if (!signals.length) return;
        if (isGroup) {
          const raw = String(text || '').toLowerCase();
          if (!ROAST_TARGET_WORDS.some((w) => raw.includes(w)) && !ROAST_TARGET_RE.test(raw)) return;
        }
        const axes = [...new Set(signals.map((s) => s.axis))];
        const reason = '非夸正信号：' + signals.slice(0, 3).map((s) => `${AXIS_META[s.axis]?.name || s.axis}·${s.reason}`).join('；');
        const snippet = String(text || '').replace(/\s+/g, ' ').slice(0, 120);
        const { delta, score } = affinityStore.recordNurture(key, sender, acfg, Date.now(), { reason, snippet, axes });
        if (delta > 0) log(`[好感] ${key} 「${sender}」用心相处（${axes.join('/')}）好感 +${delta} → ${score}｜${snippet}`);
        return;
      }
      if (isGroup) {
        // 群聊指向门槛与 roast 同一套：不带指向词的消息不记账——
        // 「这游戏真垃圾」不该给说话的人扣好感，「谢谢老铁」也不该给她涨。
        const raw = String(text || '').toLowerCase();
        const targeted = ROAST_TARGET_WORDS.some((w) => raw.includes(w)) || ROAST_TARGET_RE.test(raw);
        if (!targeted && !verdict.dirty) return;
      }
      // 2026-11-26：流水要能说清「凭什么扣/凭什么回」——带判定依据与原话摘要。
      const snippet = String(text || '').replace(/\s+/g, ' ').slice(0, 120);
      if (verdict.attack) {
        const reason = `${verdict.types.join('/')} 命中：${(verdict.attackWords || []).slice(0, 3).join('、')}`;
        const { delta, score } = affinityStore.recordAttack(key, sender, { dirty: verdict.dirty, reason, snippet }, acfg);
        log(`[好感] ${key} 「${sender}」攻击（${verdict.types.join('/')}）好感 ${delta} → ${score}｜${reason}｜「${snippet}」`);
      } else {
        const reason = `被哄：${(verdict.kindKinds || []).join('/')} 命中：${(verdict.kindWords || []).slice(0, 3).join('、')}`;
        const { delta, score, capped } = affinityStore.recordKindness(key, sender, acfg, Date.now(), { reason, snippet });
        if (delta > 0) log(`[好感] ${key} 「${sender}」被哄（${verdict.kindKinds.join('/')}）好感 +${delta} → ${score}${capped ? '（今日哄回已达上限）' : ''}｜${reason}`);
      }
    } catch (error) {
      // 账本坏了不能连累消息流：记日志放行。
      log(`[好感] 记账异常（不影响消息流）：${error?.message ?? error}`);
    }
  }

  return updateAffinityForMessage;
}
