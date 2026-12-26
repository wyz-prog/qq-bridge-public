// 整函数搬出：routerV1Headers（8 行，原 src/bridge.js L10928~L10935）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createRouterV1Headers(deps) {
  const cfg = deps.cfg;

  function routerV1Headers() {
    // keys.json 当前 requireApiKey=false（实测空/无效 token 均 200）；仍带运行态
    // launch token，将来打开鉴权也不会立刻全线 401。
    return {
      Authorization: `Bearer ${String(cfg?.dsh?.authToken || '')}`,
      'content-type': 'application/json',
    };
  }

  return routerV1Headers;
}
