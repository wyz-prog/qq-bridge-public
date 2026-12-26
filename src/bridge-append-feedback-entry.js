// 整函数搬出：appendFeedbackEntry（10 行，原 src/bridge.js L13905~L13914）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createAppendFeedbackEntry(deps) {
  const readFeedbackEntries = deps.readFeedbackEntries;
  const redactSensitiveText = deps.redactSensitiveText;
  const atomicWriteJson = deps.atomicWriteJson;
  const FEEDBACK_FILE = deps.FEEDBACK_FILE;

  function appendFeedbackEntry(entry) {
    const safeEntry = {
      ...entry,
      ...(typeof entry?.message === 'string' ? { message: redactSensitiveText(entry.message) } : {})
    };
    const list = readFeedbackEntries();
    list.push(safeEntry);
    if (list.length > 500) list.splice(0, list.length - 500);
    atomicWriteJson(FEEDBACK_FILE, list);
  }

  return appendFeedbackEntry;
}
