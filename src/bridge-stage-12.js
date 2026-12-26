import { resolveImageDescribeConfig } from './image-describe-config.js';
// 阶段函数：runStage12（原 D:/qq-bridge-split/src/bridge.js L4000~L4180，共 181 行）
// scope = main 作用域活视图（getter/setter，引用不老化）；返回 true 表示 main 应就地退出。
export async function runStage12(scope) {
if (await scope.stageNS11.runStage11(scope)) return;

  /** 该会话真的发出过话 → 回执算送达，清掉 pending。
   *  但只清真被注入过提示词的（noticeShownAt>0）：本轮实测 23:47 造表情完成时正好在回合中，
   *  回执还没进过任何提示词，她只是顺手发了条别的话，旧逻辑就把它 ack 掉了 —— 结果「造好了」
   *  这件事永远没告诉她。没展示过的一律留着，等下一次唤醒带出去。 */
  // 函数体已搬到 src/bridge-ack-meme-job-notices.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.ackMemeJobNoticesImpl = null;
  // ackMemeJobNotices 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  /** 后台造表情：生成 → 入库 →（可选）发送 → 记「说过话」→ 排一次 memeDone 唤醒。 */
  // 函数体已搬到 src/bridge-run-meme-job-v2.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.runMemeJobV2Impl = null;
  // runMemeJobV2 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  /**
   * 把本会话刚生成的图发出去（AI 工具通道与异步视频任务共用）。
   * 闸门与 /api/socialV2/send-image 完全一致：静默、群额度、发送频率、会话守卫。
   */
  // 函数体已搬到 src/bridge-deliver-generated-image-v2.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.deliverGeneratedImageV2Impl = null;
  // deliverGeneratedImageV2 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // 函数体已搬到 src/bridge-video-gif-job.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.runVideoGifJobImpl = null;
  // runVideoGifJob 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  /** 受理一条异步视频任务；同会话已有在跑的则复用，避免连点重复下单。 */
  // 函数体已搬到 src/bridge-begin-video-gif-job.js；保留函数声明形态（更早的行可能把它当值传出去），首次调用才装配。
  scope.beginVideoGifJobImpl = null;
  // beginVideoGifJob 留在 main 原地：函数声明要 hoisting，不能搬进阶段函数

  // 识图配置解析在 src/image-describe-config.js（背景注释、strategy/agnesModel 口径都在那边）。
  scope.IMAGE_DESCRIBE = resolveImageDescribeConfig(scope.cfg);


  // ── 像素网格（2026-11-17）：看不见图的档，让它读原图的采样，而不是读别人的转述 ──
  // 老大 2026-11-17 明令两条，优先级钉死：
  //   ①「首先是真能看到」→ 能给原图的采样就绝不给二手散文；
  //   ②「实在看不到再拿转述备用」→ 只有网格都做不出来才退 Agnes。
  // 为什么不是继续用 Agnes 转述：转述是「另一个模型看完，写一句『图里有个女孩』」，
  // 当前模型只能信这句话，位置/颜色/比例/几宫格全都无从核对，也没有办法自己放大看。
  // 像素网格给的是量化值（每格众数色代号 + 亮度 + 色相占比 + 纹理 + 周期），
  // 零语义结论 —— 模型自己从数据里推布局。实测 hfapi/hy3 仅凭网格就答对了
  // 「2 行×3 列」「蓝在每格右上（列 8-15/23-31/40-47）」「上尖下宽的楔形压在横线上」。
  // 开关：socialV2.media.pixelGrid（缺省即启用 —— 这是「真看到」的正路，不该默认关）。
  scope.PIXEL_GRID = (() => {
    const p = scope.cfg.socialV2?.media?.pixelGrid;
    if (p && typeof p === 'object' && p.enabled === false) return { enabled: false, cols: 48, mode: 'full' };
    return {
      enabled: true,
      // 48 列的实测理由：32 列时 736px 三宫格每段 10.67 格除不尽，周期检测会失败。
      cols: Math.max(16, Math.min(96, parseInt(p?.cols ?? 48, 10) || 48)),
      mode: ['full', 'color', 'gray'].includes(p?.mode) ? p.mode : 'full',
    };
  })();
  // 动态 import：编码器要拉 @napi-rs/canvas，桥接启动期不该为它多等几百毫秒；
  // 而且万一原生库装坏了，只让「看图」这一条路降级，不能把整个桥接拖崩。

  // 以下函数声明留在 main：块外（含更早的行）还在用，并且依赖函数提升

  return false;
}
