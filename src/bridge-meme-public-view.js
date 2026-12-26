// 整函数搬出：memePublicView（18 行，原 src/bridge.js L3257~L3274）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createMemePublicView(deps) {
  const resolveMemeFile = deps.resolveMemeFile;

  function memePublicView(m, withFile = false) {
    const view = {
      id: m.id,
      category: m.category,
      label: m.label,
      pack: m.pack,
      bytes: m.bytes,
      oversized: Boolean(m.oversized)
    };
    // 2026-11-01 老大：让她自己能拿到文件路径——换头像走 qq_set_avatar，它支持本地路径
    // （自动转 base64）。以前单条返回只有编号没有路径，她只能说「拿不到地址」。
    // 只在单条返回时带绝对路径：qq_list_memes 动辄上百条，全带路径纯烧 token。
    if (withFile) {
      const real = resolveMemeFile(m.rel);
      if (real) view.file = real;
    }
    return view;
  }

  return memePublicView;
}
