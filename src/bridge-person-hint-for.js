// 整函数搬出：personHintFor（11 行，原 src/bridge.js L10231~L10241）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createPersonHintFor(deps) {
  const logThrottled = deps.logThrottled;
  const PERSON_DETECT_ENABLED = deps.PERSON_DETECT_ENABLED;
  const personDetectMod = deps.personDetectMod;

  async function personHintFor(buffer) {
    if (!PERSON_DETECT_ENABLED || !buffer?.length) return '';
    try {
      if (!personDetectMod) personDetectMod = await import('./person-detect.mjs');
      const result = await personDetectMod.detectPersons(buffer);
      return personDetectMod.formatPersonHint(result);
    } catch (error) {
      logThrottled('person-detect:fail', 10 * 60_000, `[vision] 人物检测旁注跳过：${error?.message ?? error}`);
      return '';
    }
  }

  return personHintFor;
}
