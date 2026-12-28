// 自愈灯：照 dsh-world lib/faults.js —— 失败点灯、下次成功清灯、错误仍 reject。
// 用途：控制台健康页可直接展示 list()，排障从"翻日志猜"变成"看灯定位"。

/** 统一的错误信息提取，兼容 Error / 字符串 / 对象。 */
export function errorText(error) {
  return error instanceof Error ? error.message : String(error);
}

export class Faults {
  entries = new Map();

  set(key, text) { this.entries.set(key, text); }

  clear(...keys) { for (const key of keys) this.entries.delete(key); }

  list() { return [...this.entries.values()]; }

  /** 包装异步工作：成功 clear(key)，失败 set(key,label:err) 后继续抛出（不改变错误语义）。 */
  track(key, label, work) {
    return work().then(
      () => { this.clear(key); },
      (error) => { this.set(key, `${label}：${errorText(error)}`); throw error; }
    );
  }
}

// 进程级单例：各业务模块 import 同一个实例，健康页读同一份灯。
export const faults = new Faults();
