// 资源清单：注册即 push disposer，退出/启动失败时逆序清（照 dsh-world lib/runtime.js:495-540）
// 为什么需要：进程退出时 OS 会回收 fd，但"落盘顺序""锁释放""队列 flush"必须按注册的逆序做，
// 否则后注册的依赖先被清掉。dsh-world 是长驻 DSH 进程必须自己清；我们靠清单把顺序固定下来。
// 幂等：SIGINT/SIGTERM 可能连着来，或 /api/restart 与信号同时触发，第二次直接跳过。

const disposers = [];
let disposed = false;

/** 注册一个退出清理动作，返回可撤销该注册的函数。 */
export function register(name, fn) {
  if (typeof fn !== 'function') throw new TypeError('disposer 必须是函数');
  const entry = { name: String(name ?? 'anonymous'), fn };
  disposers.push(entry);
  return () => unregister(entry);
}

export function unregister(entry) {
  const i = disposers.indexOf(entry);
  if (i >= 0) disposers.splice(i, 1);
}

export function size() { return disposers.length; }
export function isDisposed() { return disposed; }

/**
 * 同步逆序清理。单个 disposer 抛错不影响其余，错误汇总返回。
 * 退出路径必须同步——process.exit() 不会等 async。
 */
export function disposeAllSync() {
  if (disposed) return { ok: true, skipped: true, count: 0, errors: [] };
  disposed = true;
  const errors = [];
  let count = 0;
  for (let i = disposers.length - 1; i >= 0; i -= 1) {
    const { name, fn } = disposers[i];
    try { fn(); count += 1; }
    catch (error) { errors.push({ name, error: error?.message ?? String(error) }); }
  }
  disposers.length = 0;
  return { ok: errors.length === 0, skipped: false, count, errors };
}

/** 异步版本：同样逆序 + 幂等，供非退出路径（如热重载）使用。 */
export async function disposeAll() {
  if (disposed) return { ok: true, skipped: true, count: 0, errors: [] };
  disposed = true;
  const errors = [];
  let count = 0;
  for (let i = disposers.length - 1; i >= 0; i -= 1) {
    const { name, fn } = disposers[i];
    try { await fn(); count += 1; }
    catch (error) { errors.push({ name, error: error?.message ?? String(error) }); }
  }
  disposers.length = 0;
  return { ok: errors.length === 0, skipped: false, count, errors };
}

/** 仅供测试：重置清单与幂等锁。 */
export function resetForTest() {
  disposers.length = 0;
  disposed = false;
}
