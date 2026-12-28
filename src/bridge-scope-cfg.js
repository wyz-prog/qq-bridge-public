// 整函数搬出：scopeCfg（28 行，原 src/bridge.js L6300~L6327）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
import { venueOf } from './bridge-pure-utils-misc.js';
export function createScopeCfg(deps) {
  const cfg = deps.cfg;

  function scopeCfg(key) {
    const scope = cfg.socialV2?.scope ?? {};
    const v = venueOf(key);
    const pick = (name) => {
      const bucket = v.isGroup ? scope.group
        : v.isPrivate ? scope.private
          : scope.default;
      const fromBucket = bucket && typeof bucket === 'object' ? bucket[name] : undefined;
      if (fromBucket !== undefined) return fromBucket;
      const fromDefault = (scope.default && typeof scope.default === 'object') ? scope.default[name] : undefined;
      if (fromDefault !== undefined) return fromDefault;
      return scope[name];
    };
    return {
      /** 某个注入段在该会话类型下是否开启。缺省 true（保持既有行为）。 */
      on: (name, fallback = true) => {
        const v = pick(name);
        return v === undefined ? fallback : v !== false;
      },
      /** 某个注入段在该会话类型下的数值上限。 */
      num: (name, fallback, min, max) => {
        const raw = pick(name);
        const v = Number(raw);
        if (!Number.isFinite(v)) return fallback;
        return Math.min(max, Math.max(min, Math.round(v)));
      }
    };
  }

  return scopeCfg;
}
