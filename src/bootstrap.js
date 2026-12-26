// 薄装配清单：照 dsh-world index.js 的 apply/inject 思路，统一登记"本进程提供哪些公共服务+依赖顺序"。
// 只读清单，不改启动链行为——先证明清单能跑通，再谈逐步迁移（规划 P2 的硬约束）。

/** 宿主级公共服务清单：name -> { label, dependsOn[] }。 */
export const SERVICES = Object.freeze({
  atomicWriteSync: { label: '同步原子写', dependsOn: [] },
  rawConfig:       { label: '原始配置单一读取', dependsOn: [] },
  faults:          { label: '自愈灯', dependsOn: [] },
  stateTx:         { label: 'SQLite 事务中枢', dependsOn: ['atomicWriteSync'] },
  quoteData:       { label: '引用防注入', dependsOn: [] },
  turnGate:        { label: '回合判定', dependsOn: [] },
  outboundShape:   { label: '出站整形', dependsOn: ['quoteData'] },
  deliveryQueue:   { label: '投递状态机', dependsOn: ['stateTx'] },
  disposerRegistry:{ label: '资源清单', dependsOn: [] },
  identityGuard:   { label: '身份结构化校验', dependsOn: [] },
  lateNote:        { label: '延迟标注', dependsOn: [] },
});

const registered = new Map();

/** 登记一个服务实例（幂等：同名只认第一次，返回 false 表示重复）。 */
export function register(name, instance = {}) {
  if (!SERVICES[name]) return false;
  if (registered.has(name)) return false;
  registered.set(name, instance);
  return true;
}

/** 依赖顺序（拓扑排序）：依赖者排在依赖项之后。 */
export function bootOrder() {
  const visited = new Set();
  const visiting = new Set();
  const order = [];
  const visit = (name) => {
    if (visited.has(name)) return;
    if (visiting.has(name)) throw new Error(`循环依赖: ${name}`);
    visiting.add(name);
    for (const dep of (SERVICES[name]?.dependsOn ?? [])) visit(dep);
    visiting.delete(name);
    visited.add(name);
    order.push(name);
  };
  for (const name of Object.keys(SERVICES)) visit(name);
  return order;
}

export function dependenciesOf(name) {
  return [...(SERVICES[name]?.dependsOn ?? [])];
}

export function registeredList() {
  return [...registered.keys()];
}

/**
 * 统一装配入口（对标 dsh-world 的 apply(ctx, config)）：一次调用登记所有公共服务实例。
 * 只收 SERVICES 清单内的名字，忽略未知项；register 幂等，重复调用不会覆盖首次登记。
 * 返回本次实际登记成功的名字数组，便于调用方观测/判据。
 */
export function installAll(instances = {}) {
  const installed = [];
  for (const [name, instance] of Object.entries(instances)) {
    if (register(name, instance)) installed.push(name);
  }
  return installed;
}
