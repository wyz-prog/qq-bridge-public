// 整函数搬出：maybeRotateBeforeCompaction（56 行，原 src/bridge.js L15576~L15631）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
import { venueOf } from './bridge-pure-utils-misc.js';

export function createMaybeRotateBeforeCompaction(deps) {
  const pendingRotateOnTurnStart = deps.pendingRotateOnTurnStart;
  const logThrottled = deps.logThrottled;
  const compactionRotatedAt = deps.compactionRotatedAt;
  const compactionGuardCfg = deps.compactionGuardCfg;
  const currentContextTokens = deps.currentContextTokens;
  const chainContextRoom = deps.chainContextRoom;
  const scheduleSessionRotateBeforeCompaction = deps.scheduleSessionRotateBeforeCompaction;
  const chainPolicy = deps.chainPolicy;
  const compactionTriggerTokens = deps.compactionTriggerTokens;
  const reverse = deps.reverse;
  const emptyTurnRetryCount = deps.emptyTurnRetryCount;
  const HARD_ROTATE_MIN_GAP_MS = deps.HARD_ROTATE_MIN_GAP_MS;

  function maybeRotateBeforeCompaction(sessionId) {
    try {
      const guard = compactionGuardCfg();
      if (!guard.enabled) return false;
      const key = reverse.get(sessionId);
      if (!key) return false;
      if (!guard.includePrivate && !venueOf(key).isGroup) return false;
      const ctx = currentContextTokens(key);
      if (ctx < guard.minContext) return false;

      // ── 别把刚投出去的零发送纠偏一起作废（2026-11-24 22:36）────────────────
      // 现场 22:28:24 群聊 group:11******99：
      //   22:28:24 保底转发已关闭：本回合零工具、正文 6271 字不代发（判定=hard）
      //   22:28:24 → 投递纠偏提示重投 (1/2)          ← deliverPrompt 投进当前会话
      //   22:28:24 ♻️ [压缩规避] 上下文 105K 已到触发点 98K 的 95%：先换新本子
      //   22:28:24 回合作废标记 原因=会话退役/换本子（不兜底转发/不重投/不补确认已读）
      // 纠偏重投 0.4 秒前才投进 session-e1f9b944，紧接着这个会话被退役 + 回合被标作废，
      // 「不重投」直接把纠偏吞了 —— 于是零工具 → 想救 → 救的动作自己也被废 → 用户一条收不到。
      // 判据：本回合刚武装过纠偏重投（emptyTurnRetryCount>0）就延后一次换本子，让救的动作跑完。
      // 只延后不取消：下一轮收尾若已送达（35012 删计数）或重投用尽（35138 删计数）就正常换。
      // 2026-12-26 补「延后上限」：上面这条「延后一轮」没有次数上限，零发送一旦持续就自我锁死。
      // 现场 private:<qq-id>：上下文 27.7 万装不下链上任何档 → 每轮零发送 → 每轮投纠偏重投
      // → emptyTurnRetryCount>0 → 每轮都在这里 return false，从 14:45 到 15:00 一次本子都没换，
      // 上下文只涨不降，用户看到的就是「发消息不回」。判据：只有「10 分钟内刚换过本子」才值得
      // 为纠偏让路；超过 10 分钟说明延后已经无效，强制换（换本子会让 emptyTurnRetryCount 随旧会话归零）。
      const holdWindowMs = 10 * 60_000;
      const lastRotateRaw = compactionRotatedAt.get(key);
      const lastRotateAtMs = lastRotateRaw == null ? null : Number(lastRotateRaw);
      // 从没记过换本子（无记录）：不能拿 0 冒充时间戳——否则 Date.now()-0 必然超出窗口，
      // 首轮就绕过延后保护直接换本子。无记录按旧口径：retries>0 延后一轮；有记录才用
      // 10 分钟窗口当延后上限，避免零发送持续把同一本子锁死。
      const withinWindow = lastRotateAtMs == null || !Number.isFinite(lastRotateAtMs)
        ? true
        : (Date.now() - lastRotateAtMs) < holdWindowMs;
      if ((emptyTurnRetryCount.get(key) ?? 0) > 0 && withinWindow) {
        pendingRotateOnTurnStart.add(key);
        logThrottled(`compact-hold-retry:${key}`, 5 * 60_000,
          `[压缩规避] ${key} 跳过本轮换本子：本回合刚投出零发送纠偏重投，先让它在当前本子上跑完（延后一轮，不做废）`);
        return false;
      }

      // ── 硬上限：整条链只剩一档装得下 = 冗余归零（2026-11-11，老大报「群聊看不到消息」）──
      // 现场 20:37：群聊上下文 105K，131K 档按 1.3 倍余量只装得下 100.8K，于是全链只剩
      // zhipu/glm-4.7-flash（200K）一档可选，而那档长期 1305 → 日志「超过全链可用窗口」
      // +「整条链都满载或不可用」，群里二十多分钟没声。
      // 根因不是「超过某一档」，是「只剩一档」：容错空间为零时，那一档的任何抖动都是彻底失声。
      // 所以这条判据不依赖 DSH 的压缩触发点（读不到策略时它返回 0，规避会整个跳过），
      // 也不受 minIntervalMs 冷却约束——冷却期正是它从 98K 长到 105K 的窗口期。
      const room = chainContextRoom(key, ctx);
      const noRedundancy = room.maxWin > 0 && room.total >= 2 && room.fit <= 1;
      const now = Date.now();
      if (noRedundancy) {
        if (now - Number(compactionRotatedAt.get(key) || 0) < HARD_ROTATE_MIN_GAP_MS) return false;
        compactionRotatedAt.set(key, now);
        scheduleSessionRotateBeforeCompaction(key, sessionId,
          `♻️ [压缩规避·硬上限] ${key} 上下文 ${Math.round(ctx / 1000)}K，链上 ${room.total} 档只剩 ${room.fit} 档装得下（上限 ${Math.round(room.maxWin / 1000)}K，可装 ${(room.maxWin / (Number(chainPolicy().contextPreferRatio) || 1.3) / 1000).toFixed(0)}K）：冗余归零，无视冷却直接换新本子`);
        return true;
      }

      const trigger = compactionTriggerTokens(sessionId, key);
      if (!trigger) return false;
      // 私聊与群聊分档：私聊窗口大（200K，可装约 154K），群聊小（140K，可装约 108K）。
      const ratio = venueOf(key).isPrivate ? guard.ratioPrivate : guard.ratio;
      const threshold = Math.round(trigger * ratio);
      if (ctx < threshold) return false;
      if (now - Number(compactionRotatedAt.get(key) || 0) < guard.minIntervalMs) return false;
      compactionRotatedAt.set(key, now);
      scheduleSessionRotateBeforeCompaction(key, sessionId,
        ratio > 1
          ? `♻️ [压缩规避] ${key} 上下文 ${Math.round(ctx / 1000)}K 已越过 DSH 触发点 ${Math.round(trigger / 1000)}K（阈值 ${Math.round(threshold / 1000)}K = ${Math.round(ratio * 100)}%）：压缩没先跑起来，换新本子兜底（尾巴带过去）`
          : `♻️ [压缩规避] ${key} 上下文 ${Math.round(ctx / 1000)}K 已到 DSH 触发点 ${Math.round(trigger / 1000)}K 的 ${Math.round(ratio * 100)}%：先换新本子（尾巴带过去），不让它去调 20-30 秒的免费摘要模型`);
      return true;
    } catch { return false; }
  }

  return maybeRotateBeforeCompaction;
}
