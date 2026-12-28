// 整函数搬出：closingTools（11 行，原 src/bridge.js L7444~L7454）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
// 2026-12-20 工具族换代：现役一代没有已读/收尾/唤醒配置工具，回合结束本身就是收尾。
// 这里不再往 prompt 里指引清单里不存在的 qq_mark_read / qq_set_wake_config。
export function createClosingTools(_deps) {
  function closingTools(style = 'short') {
    return style === 'withConfig'
      ? '说完这一轮就结束，不用调任何已读/收尾/唤醒工具（回合结束即收尾）'
      : '不用调收尾工具，回合结束就是收尾';
  }

  return closingTools;
}
