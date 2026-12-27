// 整函数搬出：modelChainIndexOf（30 行，原 src/bridge.js L13295~L13324）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createModelChainIndexOf(deps) {
  const modelChainCursor = deps.modelChainCursor;
  const resolveModelChain = deps.resolveModelChain;
  const isTierBlocked = deps.isTierBlocked;

  function modelChainIndexOf(key) {
    const chain = resolveModelChain(key);
    const raw = Number(modelChainCursor.get(key) ?? 0);
    const clamped = Math.min(Math.max(0, Number.isFinite(raw) ? raw : 0), chain.length - 1);
    // 2026-11-03 修「换模型一直报错」的真根因（老大反馈）：
    // 链在运行期被改短（config 热重载 / 人工编辑）时，内存里的旧光标会**越界**。
    // 旧代码只在读取时 Math.min 夹一下、却不回写 map，于是 saveModelChainState 又把
    // 越界值（实测 index=6，而链只剩 3 档）原样写回磁盘——重启也自愈不了。
    // 后果：advanceModelChain 永远判定「已在链尾」，整条链再也无法前进，
    // 只能对着最后一档每 15s 重试，日志刷屏「整条链都不可用」。
    // 现在发现越界就立刻回夹并写回内存（随下次 save 落盘）。
    if (Number.isFinite(raw) && raw !== clamped) {
      modelChainCursor.set(key, clamped);
    }
    // 再跳过「当天额度耗尽被隔离」和「限流冷却中」的档位：不摘链，但当天下一次就用下一档，
    // 免得上层每次唤醒都先撞一次 402/429 再降级（每次白烧一个回合 + 一次重试延迟）。
    // 2026-11-04：原来只看 isTierQuarantined，且循环条件是 idx < length-1，
    // 于是链尾那一档永远不会被检查——最后一档被隔离时仍会被选出来撞墙。
    let idx = clamped;
    while (idx < chain.length && isTierBlocked(`${chain[idx].provider}/${chain[idx].model}`)) {
      idx += 1;
    }
    if (idx >= chain.length) {
      // 整条链都在隔离/冷却期：光标留在原位，交由上层 parkOnAllFailed 统一静默，
      // 不在这里假装有可用档位。
      return clamped;
    }
    if (idx !== clamped) modelChainCursor.set(key, idx);
    return idx;
  }

  return modelChainIndexOf;
}
