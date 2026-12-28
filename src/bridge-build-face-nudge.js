// 整函数搬出：buildFaceNudge（17 行，原 src/bridge.js L3202~L3218）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createBuildFaceNudge(deps) {
  const getFaceTable = deps.getFaceTable;
  const getFaceNudgeCursor = deps.getFaceNudgeCursor;
  const setFaceNudgeCursor = deps.setFaceNudgeCursor;
  const FACE_MAX_PER_MSG = deps.FACE_MAX_PER_MSG;

  function buildFaceNudge() {
    const faces = Array.isArray(getFaceTable()?.faces) ? getFaceTable().faces : [];
    if (faces.length === 0) return '';
    const picked = [];
    for (let i = 0; i < 3; i++) {
      // 步长 37（与总数互质的奇数）：让轮换扫过整张表而不是只在开头打转。
      const f = faces[(getFaceNudgeCursor() + i * 37) % faces.length];
      if (f?.name) picked.push(f.name);
    }
    setFaceNudgeCursor((getFaceNudgeCursor() + 3) % faces.length);
    if (picked.length === 0) return '';
    // 2026-12-02：老大私聊发了 QQ 表情 492（网关表情表/CDN/fetch_face_entity 都拿不到图），
    // 快照渲染成 [QQ表情#492·无图]，她照着「无图」就回「看不见，发个能看见的」——对方根本没做错。
    // 图片通道早在 buildMemeNudge 里写过「无图是 QQ 没下发、别让人重发」，表情通道漏了同款口径。
    // 这里补一句：无图=没图可看，不是看不清、更不是对方的问题；按语境接话，别猜内容、别要重发。
    return `【QQ表情】说话时可以顺手夹 QQ 自带表情：写 [[face:名字]] 就会显示成真的表情图（不是文字），一条最多 ${FACE_MAX_PER_MSG} 个；本轮可试 ${picked.join('、')}。别人发来 [QQ表情:名字] 照名字回；看到 [QQ表情#数字·无图] 是这张没图可看（QQ 没下发，不是你眼神问题、也不是对方没发好），别问「这是什么」「发个能看见的」，也别猜里面画了啥——按上下文和这句话的语气接话就行。\n`;
  }

  return buildFaceNudge;
}
