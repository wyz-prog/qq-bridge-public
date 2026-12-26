// 整函数搬出：evaluateUpgradeAll（29 行，原 src/bridge.js L12721~L12749）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
import { isTierCoolingDown } from './bridge-islands-peel-1.js';
export function createEvaluateUpgradeAll(deps) {  const modelChainCursor = deps.modelChainCursor;
  const modelChainDemotedAt = deps.modelChainDemotedAt;
  const log = deps.log;
  const adaptiveRegulateCfg = deps.adaptiveRegulateCfg;
  const resolveModelChain = deps.resolveModelChain;
  const modelChainIndexOf = deps.modelChainIndexOf;
  const pickUpgradeTarget = deps.pickUpgradeTarget;
  const smartRegulate = deps.smartRegulate;
  const saveModelChainState = deps.saveModelChainState;
  const bumpModelSelectionEpoch = deps.bumpModelSelectionEpoch;

  function evaluateUpgradeAll() {
    const upgraded = [];
    // 一轮只升 maxPerRound 个会话。01:06 一次把 3 个会话同时升到同一个 2 并发档，
    // 等于自己制造一次 1305/503；分批升，下一轮探针再看剩下的。
    const maxPerRound = typeof adaptiveRegulateCfg === 'function'
      ? adaptiveRegulateCfg().upgradeMaxPerRound : Number.POSITIVE_INFINITY;
    for (const key of [...modelChainCursor.keys()]) {
      if (upgraded.length >= maxPerRound) break;
      try {
        // 探针周期也评估一次：长时间没成功回复的会话同样能被实时健康层捞出来（受 minDwellMs 防抖）。
        if (smartRegulate(key)) continue;
        const chain = resolveModelChain(key);
        const cur = modelChainIndexOf(key);
        if (cur <= 0) continue;
        const target = pickUpgradeTarget(key, cur);
        if (target < 0) continue;
        // 2026-12-19：升档前过一遍冷却闸。现场 13:52:06 刚把 wps-lingxi 判「连续失败 6 次 →
        // 临时降级 20 分钟」，13:54:10 主动升档又把她升回 wps-lingxi/deepseek-v4.1-flash，
        // 结果整轮 selectModel 失败 → 会话处于「没有模型」→ 她不出话。
        // 升档只能往上挑「现在真的能用」的档。
        const targetTier = `${chain[target].provider}/${chain[target].model}`;
        if (isTierCoolingDown(targetTier)) {
          log(`[modelChain] 升档跳过 ${key}：目标档 ${targetTier} 在冷却期（不放回坏档）`);
          continue;
        }
        modelChainCursor.set(key, target);
        modelChainDemotedAt.set(key, Date.now());
        upgraded.push(`${key} [${cur}]→[${target}] ${chain[target].provider}/${chain[target].model}`);
      } catch {
        /* 单个 key 解析失败不影响其它 */
      }
    }
    if (!upgraded.length) return 0;
    saveModelChainState();
    bumpModelSelectionEpoch(); // 下一次唤醒会重新 selectModel
    log(`[modelChain] 主动升档 ${upgraded.length} 个会话：${upgraded.join('；')}`);
    return upgraded.length;
  }

  return evaluateUpgradeAll;
}
