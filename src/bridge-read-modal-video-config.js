// 整函数搬出：readModalVideoConfig（11 行，原 src/bridge.js L4788~L4798）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createReadModalVideoConfig(deps) {
  const fs = deps.fs;
  const log = deps.log;
  const MODAL_VIDEO_STATE = deps.MODAL_VIDEO_STATE;

  function readModalVideoConfig() {
    try {
      if (!fs.existsSync(MODAL_VIDEO_STATE)) return null;
      const raw = JSON.parse(fs.readFileSync(MODAL_VIDEO_STATE, 'utf8').replace(/^\uFEFF/, ''));
      if (!raw || typeof raw.endpoint !== 'string' || !/^https?:\/\//i.test(raw.endpoint)) return null;
      return raw;
    } catch (error) {
      log(`[video-gen] modal-video.json 读不出来：${error?.message ?? error}`);
      return null;
    }
  }

  return readModalVideoConfig;
}
