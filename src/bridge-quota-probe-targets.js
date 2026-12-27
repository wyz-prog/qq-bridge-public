// 整函数搬出：quotaProbeTargets（41 行，原 src/bridge.js L13564~L13604）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createQuotaProbeTargets(deps) {
  const modelTierQuarantine = deps.modelTierQuarantine;
  const providerOf = deps.providerOf;
  const cfg = deps.cfg;

  function quotaProbeTargets() {
    // 2026-11-11 18:55：探针目标从「只看群聊链」扩成「所有在用链的并集」。
    // 起因：群聊收敛成纯智谱后，hf/魔搭/百炼这些档退出了 modelChain，但仍是私聊与
    // 内部任务的唯一依靠 —— 只盯群聊链会让它们**永远不被探针碰**，于是：
    //   · 隔离/冷却到期后没人清（探针是唯一自动恢复通道）；
    //   · tiersOfProvider 返回空 → releaseTierQuarantine 的 allOk 恒为 false →
    //     provider 级隔离再也解不开，只能人工 clear。
    // 顺序固定：群聊链 → 私聊链 → 杂活链 → 各 per-key 链，保证探针额度优先花在群聊上。
    // 2026-11-11 20:15 补 housekeepingChain：按需分配后魔搭退出群聊/私聊，只服务 DSH 的
    // 压缩摘要与后台子 agent。若不给它一条链，tiersOfProvider('modelscope') 恒为空 →
    // ① 魔搭的隔离到期没人清、provider 级隔离永远解不开；② 摘要通道挂了桥接毫不知情。
    const sources = [cfg?.dsh?.modelChain, cfg?.dsh?.privateChain, cfg?.dsh?.internalChain, cfg?.dsh?.housekeepingChain];
    const byKey = cfg?.dsh?.modelChainByKey;
    if (byKey && typeof byKey === 'object') {
      for (const v of Object.values(byKey)) if (Array.isArray(v)) sources.push(v);
    }
    const seen = new Set();
    const out = [];
    for (const chain of sources) {
      if (!Array.isArray(chain)) continue;
      for (const e of chain) {
        if (!e || !e.provider || !e.model) continue;
        const tier = `${e.provider}/${e.model}`;
        if (seen.has(tier)) continue;
        seen.add(tier);
        out.push({ tier, provider: String(e.provider), model: String(e.model) });
      }
    }
    // 2026-11-20：隔离已到期的档，即使已经不在任何链上，也要补探一次。
    // 起因：魔搭两档退出所有链后只剩「额度用尽·次日恢复」的隔离记录，探针永远不碰它们，
    // 于是「到底恢不恢复」没人验证，面板上红字一直挂着（老大问「这几个真的会每天恢复嘛」）。
    // 只收「已到期」的：未到期仍受 PROBE_GATE 约束，收了也放不行，白烧一次请求。
    for (const [tier, until] of modelTierQuarantine) {
      if (seen.has(tier)) continue;
      if (Number(until) > Date.now()) continue;
      const provider = providerOf(tier);
      seen.add(tier);
      out.push({ tier, provider, model: tier.slice(provider.length + 1), orphan: true });
    }
    return out;
  }

  return quotaProbeTargets;
}
