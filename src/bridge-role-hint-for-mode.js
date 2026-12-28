// 整函数搬出：roleHintForMode（14 行，原 src/bridge.js L13970~L13983）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createRoleHintForMode(deps) {
  const selectRoleText = deps.selectRoleText;
  const truncateText = deps.truncateText;
  const buildConstitutionBlock = deps.buildConstitutionBlock;
  const resolveConstitutionConfig = deps.resolveConstitutionConfig;
  const roleRawContent = deps.roleRawContent;
  const cfg = deps.cfg;
  const roleInjectMaxChars = deps.roleInjectMaxChars;
  const ROOT = deps.ROOT;

  function roleHintForMode(mode, opts = {}) {
    const selected = selectRoleText(roleRawContent(), mode, opts);
    if (!selected) return '';
    const clipped = selected.length > roleInjectMaxChars ? truncateText(selected, roleInjectMaxChars) : selected;
    // 宪法全文置顶：qq_get_prompt 是"她主动拉完整人设"的入口。
    // 每轮唤醒只给 COMPACT 精简版（省 token），这里补上全文，让她随时能读到完整边界。
    // 注意必须拼在**截断之后**：否则宪法会挤占角色卡的注入预算，把人设砍掉。
    try {
      const consti = buildConstitutionBlock(ROOT, resolveConstitutionConfig(cfg), { compact: false });
      return consti ? consti + clipped : clipped;
    } catch {
      return clipped;
    }
  }

  return roleHintForMode;
}
