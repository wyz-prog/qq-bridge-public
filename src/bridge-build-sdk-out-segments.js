// 整函数搬出：buildSdkOutSegments（12 行，原 src/bridge.js L9786~L9797）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createBuildSdkOutSegments(deps) {
  const splitFaceText = deps.splitFaceText;
  const getFaceTable = deps.getFaceTable;
  const stripUnknownFaceTags = deps.stripUnknownFaceTags;
  const pushSdkSegs = deps.pushSdkSegs;
  const face = deps.face;
  const text = deps.text;
  const escapeCqText = deps.escapeCqText;
  const ensureFaceTableReadySync = deps.ensureFaceTableReadySync;
  const FACE_MAX_PER_MSG = deps.FACE_MAX_PER_MSG;

  function buildSdkOutSegments(rawMessage) {
    ensureFaceTableReadySync();
    // 先抹掉认不出的标记：宁可不发表情，也不能让对方看到 [[face:xxx]] 方括号。
    const parts = splitFaceText(getFaceTable(), stripUnknownFaceTags(rawMessage), { maxPerMessage: FACE_MAX_PER_MSG });
    const segs = [];
    for (const part of parts) {
      if (part.kind === 'face') pushSdkSegs(segs, face(Number(part.id)));
      else if (String(part.text ?? '') !== '') pushSdkSegs(segs, text(escapeCqText(part.text)));
    }
    if (segs.length === 0) segs.push({ type: 'text', data: { text: '' } });
    return segs;
  }

  return buildSdkOutSegments;
}
