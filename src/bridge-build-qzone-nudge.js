// 整函数搬出：buildQzoneNudge（17 行，原 src/bridge.js L3434~L3450）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createBuildQzoneNudge(deps) {
  const qzoneEnabled = deps.qzoneEnabled;
  const lastQzonePostAt = deps.lastQzonePostAt;
  const cfg = deps.cfg;

  function buildQzoneNudge() {
    if (!qzoneEnabled()) return '';
    const gapMs = Number(cfg.socialV2?.qzone?.remindAfterMs ?? 20 * 60 * 60 * 1000);
    if (gapMs <= 0) return '';
    const last = lastQzonePostAt();
    const elapsed = Date.now() - last;
    if (last && elapsed < gapMs) return '';
    // 措辞避开"一两天一条""该发了"这类会被读成任务的说法：
    // 只描述"你有个地方可以写"，把发不发的判断权留给她。
    const staleLine = last
      ? `上一次往空间写东西是 ${Math.floor(elapsed / 3600000)} 小时前了。`
      : '你的空间还空着。';
    return [
      `【你的空间】${staleLine}想写就 qq_post_qzone(text="一句话")——此刻真在想什么、真在干什么，一两句就够，不用等有事发生，也不用凑成一段话。`,
      '写完就完，不用配图、不用预告、不用等点赞；没人点赞也正常，那是你的地方，不是表演给别人看的。'
    ].join('\n') + '\n\n';
  }

  return buildQzoneNudge;
}
