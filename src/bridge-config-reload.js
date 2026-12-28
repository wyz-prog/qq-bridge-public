// 整函数搬出：reloadConfigIntoMemory（84 行，原 src/bridge.js L2615~L2698）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
import { venueOf } from './bridge-pure-utils-misc.js';

export function createReloadConfigIntoMemory(deps) {
  const modelChainCursor = deps.modelChainCursor;
  const log = deps.log;
  const sessionModelCache = deps.sessionModelCache;
  const modelAppliedSessions = deps.modelAppliedSessions;
  const seenForwardIds = deps.seenForwardIds;
  const loadConfig = deps.loadConfig;
  const state = deps.state;
  const bumpModelSelectionEpoch = deps.bumpModelSelectionEpoch;
  const chainSignature = deps.chainSignature;
  const revalidateChainCursors = deps.revalidateChainCursors;
  const resolveModelChain = deps.resolveModelChain;
  const reconcileSessionPolicies = deps.reconcileSessionPolicies;
  const schedulePromotionExpiry = deps.schedulePromotionExpiry;
  const refreshAutoPromotion = deps.refreshAutoPromotion;
  const scheduleAutoPromotion = deps.scheduleAutoPromotion;
  const saveSocialV2State = deps.saveSocialV2State;
  const cfg = deps.cfg;
  const socialV2 = deps.socialV2;

  function reloadConfigIntoMemory() {
    const fresh = loadConfig(); // 每次从文件 fresh 读；文件损坏会抛错
    if (!fresh || typeof fresh !== 'object') throw new Error('reload 得到无效配置');
    // 链指纹必须在**覆盖 cfg 之前**取：覆盖之后 chainSignature 算出来的已经是新链，
    // 拿它跟旧光标比永远相等，等于根本没校验（2026-11-15 实测踩到）。
    // 现场：私聊链从「hfapi 三档」换成「codearts + router 两档」并热重载后，
    // 内存光标还停在旧链第 3 位（hfapi/minimax-m3.1-flash），modelChainIndexOf 把它
    // 夹成 Math.min(3, 2-1)=1 → 每条消息都选 router/loomy-glm，**链首 codearts 一次都没被试过**
    // （bridge.log 里 0 条「已设置会话模型 … codearts」，她其实一直在跑旧链尾）。
    const oldChainSigs = new Map();
    for (const k of modelChainCursor.keys()) oldChainSigs.set(k, chainSignature(k));
    // 原地替换内容、保持 cfg 引用稳定：所有入站闭包都持有 cfg 引用，
    // 若直接重赋值会让它们继续用旧对象（白名单/模式判定会读到旧值）。
    for (const k of Object.keys(cfg)) delete cfg[k];
    Object.assign(cfg, fresh);
    try { revalidateChainCursors(oldChainSigs); } catch (e) {
      log('⚠️ 配置热重载后链光标校验失败：' + (e?.message ?? e));
    }
    // 2026-11-16：只校光标不够。会话在 DSH 那边已经 selectModel 到旧档，光标改了也不会
    // 立刻换回去 —— 19:27 私聊仍落在已被 privateExcludeProviders 排除的 hfapi/glm-5.3-flash，
    // 就是这个形态。这里逐会话核对「当前生效模型是否还在新链里」，不在就作废应用记录、
    // 抬 epoch，让下一条消息强制重选。
    try {
      let staleCount = 0;
      for (const key of Object.keys(state.sessions || {})) {
        const sid = state.sessions[key];
        const cur = sid ? sessionModelCache.get(sid) : null;
        if (!cur) continue;
        const active = resolveModelChain(key).map((e) => `${e.provider}/${e.model}`);
        const pick = `${cur.provider}/${cur.model}`;
        if (active.length && !active.includes(pick)) {
          modelAppliedSessions.delete(sid);
          staleCount += 1;
          log(`[modelChain] ⚠️ 热重载后 ${key} 仍停在 ${pick}（已不在新链），下一条消息强制重选`);
        }
      }
      // 2026-12-15：modelSelectionEpoch 是被重新赋值的主状态，不能按值注入（模块里改的是副本）。
      // 改成回调，由主文件闭包自己 +1。
      if (staleCount && typeof bumpModelSelectionEpoch === 'function') bumpModelSelectionEpoch();
    } catch (e) {
      log('⚠️ 配置热重载后会话模型对账失败：' + (e?.message ?? e));
    }
    try { reconcileSessionPolicies(); } catch (e) {
      log('⚠️ 配置热重载后策略对账失败：' + (e?.message ?? e));
    }
    try { schedulePromotionExpiry(); } catch {}
    // 促销策略/台账热重载：人工窗口改了就重挂到期定时器，自动方案要按新配置重算。
    try { refreshAutoPromotion('配置热重载'); scheduleAutoPromotion(); } catch {}
    // 摘白名单后立即收敛（2026-11-05）：配置热重载时，把内存里已不在 allow 的会话
    // 一并移除并落盘，不必等下次重启。与 loadSocialV2State 的准入过滤同一套判定，
    // owner 私聊显式豁免。整段包 try：失败只记日志，绝不影响热重载主流程。
    try {
      const allowedPrivates = new Set((Array.isArray(cfg.allow?.private) ? cfg.allow.private : []).map(String));
      const allowedGroups = new Set((Array.isArray(cfg.allow?.groups) ? cfg.allow.groups : []).map(String));
      const ownerPrivateKey = cfg.ownerQQ ? `private:${String(cfg.ownerQQ).trim()}` : '';
      const stale = [];
      for (const key of socialV2.conversations.keys()) {
        if (!/^(group|private):\d+$/.test(key) || key === ownerPrivateKey) continue;
        const id = key.slice(key.indexOf(':') + 1);
        const ok = venueOf(key).isPrivate ? allowedPrivates.has(id) : allowedGroups.has(id);
        if (!ok) stale.push(key);
      }
      if (stale.length) {
        for (const key of stale) {
          const st = socialV2.conversations.get(key);
          for (const t of ['pendingWakeTimer', 'sleepTimer', 'replyCheckTimer', 'proactiveTimer']) {
            if (st?.[t]) { try { clearTimeout(st[t]); } catch {} }
          }
          socialV2.conversations.delete(key);
          seenForwardIds?.delete(key);
          log(`[会话准入] 已从内存移除失效会话 ${key}（白名单已摘除）`);
        }
        saveSocialV2State();
      }
    } catch (e) {
      log('⚠️ 配置热重载后清理失效会话失败：' + (e?.message ?? e));
    }
    log('✓ 配置已热重载（config.json 文件变更）');
    // 2026-11-16：把重载后的链一起打出来，和启动时那行「运行态有效链」同一口径，
    // 以后查「运行态到底加载了哪版配置」只看两行日志即可。
    try {
      const priv = resolveModelChain('private:__probe__').map((e) => `${e.provider}/${e.model}`).join(' > ');
      const grp = resolveModelChain('group:__probe__').map((e) => `${e.provider}/${e.model}`).join(' > ');
      log(`[modelChain] 重载后有效链 private：${priv || '(空)'}｜group：${grp || '(空)'}`);
    } catch {}
  }

  return reloadConfigIntoMemory;
}
