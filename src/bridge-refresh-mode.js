// 整函数搬出：refreshMode（54 行，原 src/bridge.js L8037~L8090）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createRefreshMode(deps) {
  const unwrap = deps.unwrap;
  const normalizeOwnerQQ = deps.normalizeOwnerQQ;
  const log = deps.log;
  const path = deps.path;
  const api = deps.api;
  const cfg = deps.cfg;
  const settingFromDshNamespace = deps.settingFromDshNamespace;
  const normalizeModeInput = deps.normalizeModeInput;
  const readJsonSafe = deps.readJsonSafe;
  const STATE_DIR = deps.STATE_DIR;
  const setDshDefaultPreset = deps.setDshDefaultPreset;
  const setCurrentMode = deps.setCurrentMode;
  const setClosedAgentPreset = deps.setClosedAgentPreset;

  // 这些是 main 闭包里的 let（会被热重载/运行期整体重新赋值），按值注入会拿到旧对象，一律走 getter。
  const getDshReady = deps.getDshReady;

  async function refreshMode() {
    try {
      const s = unwrap(await api.settings.describe({}), 'settings.describe');
      // DSH 的默认 preset（`agent-presets` 命名空间的 default）——closed-agent 的兜底值来源
      const presetNs = s.namespaces.find((n) => n.ns === 'agent-presets');
      const defaultPreset = settingFromDshNamespace(presetNs, 'default');
      if (typeof defaultPreset === 'string' && defaultPreset) {
        setDshDefaultPreset(defaultPreset);
      }
      const ns = s.namespaces.find((n) => n.ns === 'qq-mode');
      // 规范化后再比较：`simulation` 也走这里（见 MODE_INPUT_ALIASES）。
      // 读取必须 user 层优先：DSH 0.2.0-rc.2 写完 settings 后同进程内 value 不更新，
      // 只读 value 会让控制台切的模式被 5 秒轮询改回去（issue #22）。
      const fromDsh = normalizeModeInput(settingFromDshNamespace(ns, 'mode'));
      // 2026-10-26 修：首次探活（getDshReady() 还没置真）读到的 qq-mode 可能只是 DSH 刚启动、
      // 命名空间尚未恢复时的默认值（常见是 'chat'）。那一瞬间采信它，会让已存在的二代会话
      // 在 DSH 就绪前的整段时间里全部 403「该接口仅 reserved2 模式可用」。
      // 因此：首次探活沿用本地持久化模式，等 getDshReady() 之后才以 DSH 设置为准（5 秒轮询会很快对齐真实值）。
      if (fromDsh && getDshReady()) {
        setCurrentMode(fromDsh);
        // DSH 设置页也可配置管理员 QQ；**留空表示不覆盖 config.json**
        // （见 plugins/qq-mode-console 的 schema 描述）。这里必须显式判断空串：
        // normalizeOwnerQQ('') 返回 null，若照旧 `!== undefined` 就直接赋值，
        // 设置页每次轮询都会把 config.json 里的 ownerQQ 抹成 null —— 而 5 秒一次的
        // refreshMode 会让它「几秒后必然发生」，后果是 closed-agent 谁都不放行、
        // 审批/提问永远等不到管理员回答。
        const rawOwnerValue = settingFromDshNamespace(ns, 'ownerQQ');
        if (rawOwnerValue !== undefined) {
          const rawOwner = String(rawOwnerValue ?? '').trim();
          if (rawOwner) {
            try {
              cfg.ownerQQ = normalizeOwnerQQ(rawOwner);
            } catch (error) {
              log(`DSH settings ownerQQ 无效，已忽略: ${error?.message ?? error}`);
            }
          }
        }
        // DSH 的 qq-mode schema 只有 mode / ownerQQ 两个字段，没有 closedAgentPreset；
        // 该值仍以本地 state/mode.json 为准（用 typeof 判断，允许用空串显式清空），
        // 否则这里提前 return 会让控制台的 preset 下拉变成永远不生效的死设置。
        const localPreset = readJsonSafe(path.join(STATE_DIR, 'mode.json'), null);
        if (typeof localPreset?.closedAgentPreset === 'string') {
          setClosedAgentPreset(localPreset.closedAgentPreset);
        }
        return;
      }
    } catch {}
    const local = readJsonSafe(path.join(STATE_DIR, 'mode.json'), null);
    const fromLocal = local ? normalizeModeInput(local.mode) : null;
    if (fromLocal) setCurrentMode(fromLocal);
    if (typeof local?.closedAgentPreset === 'string' && local.closedAgentPreset) {
      setClosedAgentPreset(local.closedAgentPreset);
    }
  }

  return refreshMode;
}
