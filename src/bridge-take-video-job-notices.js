// 整函数搬出：takeVideoJobNotices（31 行，原 src/bridge.js L5184~L5214）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createTakeVideoJobNotices(deps) {
  const saveVideoJobs = deps.saveVideoJobs;
  const videoJobs = deps.videoJobs;
  const VIDEO_NOTICE_REPEAT_MS = deps.VIDEO_NOTICE_REPEAT_MS;
  const VIDEO_NOTICE_EXPIRE_MS = deps.VIDEO_NOTICE_EXPIRE_MS;

  function takeVideoJobNotices(key) {
    const lines = [];
    let dirty = false;
    const nowN = Date.now();
    for (const job of videoJobs.values()) {
      if (job.key !== key || !job.noticePending) continue;
      const shownAt = Number(job.noticeShownAt) || 0;
      // 2026-11-15 二次修：原来「构造提示词就清 pending」，提示词若因会话忙/回合取消没投递出去，
      // 回执就白丢了。现在只记「展示过」，等 ackVideoJobNotices（真的发出话）才消；
      // 期间 10 分钟冷却避免同一轮重复，1 小时兜底防止永远挂着。
      if (shownAt && nowN - shownAt < VIDEO_NOTICE_REPEAT_MS) continue;
      if (shownAt && nowN - shownAt > VIDEO_NOTICE_EXPIRE_MS) {
        job.noticePending = false;
        dirty = true;
        continue;
      }
      job.noticeShownAt = nowN;
      dirty = true;
      const desc = String(job.prompt || '').slice(0, 30);
      if (job.status === 'done') {
        lines.push(`· 「${desc}」那条动态图已经画好、桥接也自动发到本会话了；不要再调 qq_send_image，也不要重复画。`);
      } else if (job.status === 'fallback') {
        lines.push(`· 「${desc}」那条视频两条云端渠道和自建渠道都没成，桥接已经自动改成连拍（几张静图合成）发到本会话了。跟她说明白这是连拍、不是原来那种连贯视频；别再说「视频马上到」，也别重复画。`);
      } else if (job.status === 'failed') {
        lines.push(`· 「${desc}」那条动态图没做成：${job.error || '未知原因'}。别再承诺「马上发」——要么跟对方说明白，要么问她还画不画（再用 qq_tool_call({name:"qq_generate_gif", arguments:{…}}) 也行，但别硬撑）。`);
      }
    }
    if (dirty) saveVideoJobs();
    if (!lines.length) return '';
    return `【视频任务回执】（系统给的既成事实，别原文复述，用你自己的话处理）\n${lines.join('\n')}\n\n`;
  }

  return takeVideoJobNotices;
}
