// 整函数搬出：withFaceImages（41 行，原 src/bridge.js L11878~L11918）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createWithFaceImages(deps) {
  const describeIncomingFace = deps.describeIncomingFace;
  const getFaceTable = deps.getFaceTable;
  const log = deps.log;
  const fetchFaceMedia = deps.fetchFaceMedia;
  const toModelMedia = deps.toModelMedia;
  const FACE_IMG_BUDGET_BYTES = deps.FACE_IMG_BUDGET_BYTES;
  const FACE_IMG_MAX_PER_CALL = deps.FACE_IMG_MAX_PER_CALL;

  async function withFaceImages(messages) {
    const list = Array.isArray(messages) ? messages : [];
    let used = 0;
    let budget = FACE_IMG_BUDGET_BYTES;
    const out = [];
    for (const msg of list) {
      const copy = { ...msg };
      const faces = Array.isArray(msg?.media) ? msg.media.filter((m) => m && m.kind === 'face') : [];
      if (faces.length && used < FACE_IMG_MAX_PER_CALL && budget > 0) {
        const picked = [];
        for (const f of faces) {
          if (used >= FACE_IMG_MAX_PER_CALL || budget <= 0) break;
          try {
            const face = await fetchFaceMedia(f);
            if (!face.buffer) continue;
            const prep = await toModelMedia(face.buffer, face.mimeType, `表情#${f.faceId}`, { video: false });
            if (!prep?.ok || !prep.buffer) continue;
            const b64 = prep.buffer.toString('base64');
            if (b64.length > budget) continue;
            budget -= b64.length;
            used += 1;
            const faceName = String(
              (face.text || '').replace(/^\[表情:|\]$/g, '') ||
              String(describeIncomingFace(getFaceTable(), f.faceId) || '').replace(/^\[QQ表情:|\]$/g, '')
            );
            picked.push({
              id: String(f.faceId ?? ''),
              name: faceName,
              mimeType: prep.mimeType || 'image/gif',
              data: b64
            });
          } catch (error) {
            log(`[face] 表情图取回失败 #${f?.faceId}: ${error?.message ?? error}`);
          }
        }
        if (picked.length) copy.faces = picked;
      }
      out.push(copy);
    }
    return out;
  }

  return withFaceImages;
}
