// 整函数搬出：roomTokenKeys（13 行，原 src/bridge.js L12982~L12994）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createRoomTokenKeys(deps) {
  const roomTokenKey = deps.roomTokenKey;
  const cfg = deps.cfg;
  const ROOM_TOKEN_MAX_KEYS = deps.ROOM_TOKEN_MAX_KEYS;

  function roomTokenKeys() {
    const keys = [];
    const primary = roomTokenKey();
    if (primary) keys.push(primary);
    const groups = Array.isArray(cfg.allow?.groups) ? cfg.allow.groups : [];
    for (const g of groups) {
      const raw = String(g ?? '').trim();
      if (!/^\d+$/.test(raw)) continue;
      const k = `group:${raw}`;
      if (!keys.includes(k)) keys.push(k);
    }
    return keys.slice(0, ROOM_TOKEN_MAX_KEYS);
  }

  return roomTokenKeys;
}
