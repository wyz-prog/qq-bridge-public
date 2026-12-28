// 整函数搬出：startMemoryDecayLoop（8 行，原 src/bridge.js L13320~L13327）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createStartMemoryDecayLoop(deps) {
  const memoryDecaySweep = deps.memoryDecaySweep;
  const MEMORY_DECAY_SWEEP_MS = deps.MEMORY_DECAY_SWEEP_MS;

  function startMemoryDecayLoop() {
    // 启动 20 秒后先扫一次存量：沉默会话的僵尸记忆不该等满 10 分钟才被清。
    // 延迟是为了避开启动期的状态加载与首轮注入竞争。
    const first = setTimeout(memoryDecaySweep, 20_000);
    first.unref?.();
    const timer = setInterval(memoryDecaySweep, MEMORY_DECAY_SWEEP_MS);
    timer.unref?.();
  }

  return startMemoryDecayLoop;
}
