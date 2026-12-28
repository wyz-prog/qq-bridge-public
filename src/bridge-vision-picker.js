// 第 75 刀：把 ensureChatModel 的「视觉档选择」块搬出。
// 原文 src/bridge.js L19729~L19768（40 行），依赖 15 个。
//
// 语义：这一轮要真看图时，决定「用链档本尊直读 / 借识图档 / 不换档改用图片转述」。
// 三档判据都有血泪史（未验证孪生看不见像素、识图档不会调工具、同一档越换越远），
// 注释与判定顺序必须原样保留。
import { isNoToolTier, staticNoToolSet } from './tier/tier-capability.js';

export function createVisionPicker({
  catalogTierCanSeeImages,
  pickVisionTier,
  logThrottled,
  log,
  VISION_PROVEN_TWINS,
  VISION_WRAPPER,
}) {
  /**
   * @param {object} args
   * @param {boolean} args.needVision
   * @param {object|null} args.picked  当前会话档
   * @param {string} args.key
   * @param {object} args.cfg
   * @returns {object|null} 处理后的 picked（可能是新对象）
   */
  return function pickVisionForTurn({ needVision, picked, key, cfg }) {
    if (!needVision || !picked || picked.inherit) return picked;
    // 2026-12-05 根治「加了一堆厂商还是只有 kilo」：目录声明 image 的链档自己
    // 就能看图时，不换档、不借 kilo——canReceiveImages 已放行原图，链档本尊直读。
    // 所有实测负面闸门在 catalogTierCanSeeImages 里过完，默认关时行为零变化。
    const catalogSelf = catalogTierCanSeeImages(picked, key);
    if (catalogSelf) {
      logThrottled(`vision:catalog-self:${String(key).split(':')[0]}`, 10 * 60_000,
        `[vision] ${key} 这一轮要真看图：${picked.provider}/${picked.model} 目录声明支持图片且全闸门放行 → 链档自己直读原图（不借 kilo）`);
      return picked;
    }
    const vt = pickVisionTier(key);
    // 2026-11-20：只有「实测能直读图」的档（via==='direct'）才值得为看图整轮换过去。
    // 未验证孪生（zhipu-vision/glm-4-flash-250414 等）实测看不见像素，且不会调工具：
    // 换过去等于把「会说话的档」换成「看得见但不发消息的档」，群聊 20:37~20:39 连续三轮
    // 零发送就是这么来的。保持链档，图片交给 convertImagesToText 转述更划算。
    // 2026-11-24 22:26：实测能直读图的档不等于会调工具。particle-1:free 被 pickVisionTier
    // 选中后整轮换成它，结果是「看得见图、但不发消息」——22:24 群聊 6563 字零工具就是这么来的。
    // 判据统一走能力注册表（tier-capability）：进名单/直连旁路的档不许当本轮大脑，图片退回转述。
    const noToolSet = staticNoToolSet(cfg?.dsh?.noToolTiers);
    // 2026-11-29：probe-vision 实测 ✅ 的孪生（our-free-model-vision/kilo-auto/free、
    // qoder-vision/qfmodel）与 direct 同权。它们是链档自己的识图入口，切过去不换上游模型，
    // 也就不会像借智谱那样把整段提示词缓存作废。
    const vtProven = !!vt && (vt.via === 'direct' || VISION_PROVEN_TWINS.includes(`${vt.via}/${vt.model}`));
    // 2026-11-29：picked 本身已经停在这一档的识图入口上（provider 就是 `<x>-vision`）时，
    // 不该再「换回本体档再勾一次识图」—— 那会多一次 selectModel、把缓存白白作废一轮。
    // 现场日志：`our-free-model-vision/kilo-auto/free 吃不下图片 → 改用 qoder/qfmodel`，
    // 同一档被当成「别的 provider」越换越远，一张图废两次缓存。
    const pickedOnItsTwin = !!vt && String(vt.via).endsWith(VISION_WRAPPER.suffix)
      && String(picked.provider) === String(vt.via) && String(picked.model) === String(vt.model);
    if (vt && vtProven && isNoToolTier(vt.provider, vt.model, { staticNoTool: noToolSet })) {
      logThrottled(`vision:skip-notool:${String(key).split(':')[0]}`, 10 * 60_000,
        `[vision] ${key} 唯一实测识图档 ${vt.provider}/${vt.model} 不会调工具（dsh.noToolTiers）→ 不换档，改用图片转述，保持会调工具的链档`);
    } else if (vt && !vtProven) {
      logThrottled(`vision:skip-unproven:${String(key).split(':')[0]}`, 10 * 60_000,
        `[vision] ${key} 只有未验证孪生可"看图"（${vt.provider}/${vt.model}）→ 不换档，改用图片转述，保持会调工具的链档`);
    } else if (vt && !pickedOnItsTwin && (vt.provider !== picked.provider || vt.model !== picked.model)) {
      log(`[vision] ${key} 这一轮要真看图：${picked.provider}/${picked.model} 吃不下图片 → 本轮改用 ${vt.provider}/${vt.model}${vt.via === 'direct' ? '（实测能直读图）' : `（走 ${vt.via} 识图）`}`);
      return { ...picked, provider: vt.provider, model: vt.model, effort: vt.effort };
    }
    return picked;
  };
}