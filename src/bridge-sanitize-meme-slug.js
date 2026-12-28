// 整函数搬出：sanitizeMemeSlug（11 行，原 src/bridge.js L4124~L4134）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createSanitizeMemeSlug(deps) {
  const WIN_RESERVED_NAME = deps.WIN_RESERVED_NAME;

  function sanitizeMemeSlug(input, max, fallback) {
    let s = String(input ?? '').normalize('NFC');
    s = s.replace(/[\u0000-\u001f\u007f]/g, '');
    s = s.replace(/[\\/:*?"<>|]/g, '');
    s = s.replace(/\.\.+/g, '.');
    s = s.replace(/\s+/g, ' ').trim();
    s = s.replace(/^[.\s]+|[.\s]+$/g, '');
    if (WIN_RESERVED_NAME.test(s)) s = `_${s}`;
    if (s.length > max) s = s.slice(0, max).trim();
    return s || fallback;
  }

  return sanitizeMemeSlug;
}
