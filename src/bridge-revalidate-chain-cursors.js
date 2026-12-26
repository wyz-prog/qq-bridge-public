// 整函数搬出：revalidateChainCursors（13 行，原 src/bridge.js L11845~L11857）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createRevalidateChainCursors(deps) {
  const modelChainCursor = deps.modelChainCursor;
  const modelChainDemotedAt = deps.modelChainDemotedAt;
  const log = deps.log;
  const chainSignature = deps.chainSignature;
  const saveModelChainState = deps.saveModelChainState;

  function revalidateChainCursors(oldSigs) {
    if (!oldSigs || !oldSigs.size) return;
    let rewound = 0;
    for (const [k, oldSig] of oldSigs) {
      if (oldSig === chainSignature(k)) continue;
      modelChainCursor.delete(k);
      modelChainDemotedAt.delete(k);
      rewound += 1;
    }
    if (!rewound) return;
    log(`[modelChain] 配置热重载：${rewound} 个 key 的链结构已变，光标回链头重新评估`);
    try { saveModelChainState(); } catch { /* 落盘失败不影响运行 */ }
  }

  return revalidateChainCursors;
}
