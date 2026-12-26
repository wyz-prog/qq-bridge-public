// 整函数搬出：gatewayAcquire（29 行，原 src/bridge.js L11732~L11760）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createGatewayAcquire(deps) {
  const gwProviderRpm = deps.gwProviderRpm;
  const gwProviderInflight = deps.gwProviderInflight;
  const gatewayLimits = deps.gatewayLimits;

  function gatewayAcquire(provider) {
    const lim = gatewayLimits();
    const cap = Number(lim.concurrency[provider]) > 0 ? Number(lim.concurrency[provider]) : lim.defaultConcurrency;
    const now = Date.now();
    const rpmCap = Number(lim.rpm[provider]) > 0 ? Number(lim.rpm[provider]) : 0;
    if (rpmCap) {
      const arr = (gwProviderRpm.get(provider) || []).filter((t) => now - t < 60_000);
      if (arr.length >= rpmCap) {
        gwProviderRpm.set(provider, arr);
        return { ok: false, why: `rpm>${rpmCap}` };
      }
      arr.push(now);
      gwProviderRpm.set(provider, arr);
    }
    const cur = gwProviderInflight.get(provider) || 0;
    if (cur >= cap) return { ok: false, why: `busy>${cap}` };
    gwProviderInflight.set(provider, cur + 1);
    let released = false;
    return {
      ok: true,
      release() {
        if (released) return;
        released = true;
        const n = (gwProviderInflight.get(provider) || 1) - 1;
        if (n <= 0) gwProviderInflight.delete(provider);
        else gwProviderInflight.set(provider, n);
      },
    };
  }

  return gatewayAcquire;
}
