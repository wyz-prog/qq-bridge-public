// 整函数搬出：modePreset（28 行，原 src/bridge.js L7170~L7197）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
import { venueOf } from './bridge-pure-utils-misc.js';

export function createModePreset(deps) {
  const log = deps.log;
  const logThrottled = deps.logThrottled;
  const resolvePresetName = deps.resolvePresetName;
  const closedAgentPreset = deps.closedAgentPreset;
  const getDshPresetIds = deps.dshPresetIds;

  function modePreset(key, mode, cfg) {
    if (mode === 'closed-agent') {
      const chosen = resolvePresetName(closedAgentPreset);
      if (!chosen) log('⚠️ 无法确定 closed-agent 的 preset（DSH preset 清单未知），将按 DSH 默认 preset 建会话');
      return chosen || undefined;
    }
    // 二代仿真模式优先使用 socialV2.agentPreset；未配置时回退到默认聊天预设。
    // 非 closed-agent 一律 strict：宁可建不出会话，也不给群聊套上带本地工具的默认 preset。
    let wanted = mode === 'reserved2' ? (cfg.socialV2?.agentPreset || cfg.agentPreset) : cfg.agentPreset;
    // 2026-11-28 老大明令「群会话不需要（控电脑）」：reserved2 下群会话改用
    // socialV2.groupAgentPreset（qq-chat-v2-group，白名单不含 mcp__windows__App），
    // 私聊仍用 agentPreset（qq-chat-v2，老大本人可以让他开程序）。
    // 只在 DSH 清单里确实有这个 preset 时才切：清单未知/未装上就退回聊天 preset 并告警——
    // 群聊多一次「打不开」好过整群失声（strictPreset 拒绝建会话会让群里一条都不回）。
    if (mode === 'reserved2' && venueOf(key).isGroup) {
      const groupPreset = String(cfg.socialV2?.groupAgentPreset || '').trim();
      if (groupPreset) {
        const ids = getDshPresetIds();
        if (ids.length === 0 || ids.includes(groupPreset)) {
          wanted = groupPreset;
        } else {
          // 2026-12-11：此告警曾每几秒刷一次，污染 bridge.log mtime → busy 判定假在途（已在 lib-busy 兜底修）。
          // 这里也节流，10 分钟最多一条，避免日志噪音。
          logThrottled('preset-group-missing', 10 * 60_000, `⚠️ 群聊 preset "${groupPreset}" 不在 DSH 可用清单（${ids.join(', ')}）中，群会话暂时回退 ${wanted}（仍带桌面控制权限）；请确认 preset patch 已装并重启 DSH`);
        }
      }
    }
    return resolvePresetName(wanted, { strict: true }) || undefined;
  }

  return modePreset;
}

// 见 ADR-0031：preset 装配的三处登记，少一处就静默降级。
