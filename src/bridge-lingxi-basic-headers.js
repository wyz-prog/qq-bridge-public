// 整函数搬出：lingxiBasicHeaders（9 行，原 src/bridge.js L11109~L11117）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createLingxiBasicHeaders(deps) {
  const lingxiDeviceId = deps.lingxiDeviceId;

  function lingxiBasicHeaders(cookie, base) {
    const kso = `x-kso-app-name=win-lingxi-desktop; x-kso-app-version=1.3.31; x-kso-device-id=${lingxiDeviceId(cookie)}`;
    return {
      Cookie: `${cookie.replace(/;\s*$/, '')}; ${kso}`,
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
      Referer: `${base}/`,
      Accept: 'application/json',
    };
  }

  return lingxiBasicHeaders;
}
