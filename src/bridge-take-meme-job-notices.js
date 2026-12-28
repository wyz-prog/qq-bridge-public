// 整函数搬出：takeMemeJobNotices（26 行，原 src/bridge.js L5122~L5147）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createTakeMemeJobNotices(deps) {
  const saveMemeJobs = deps.saveMemeJobs;
  const memeJobs = deps.memeJobs;
  const MEME_NOTICE_REPEAT_MS = deps.MEME_NOTICE_REPEAT_MS;
  const MEME_NOTICE_EXPIRE_MS = deps.MEME_NOTICE_EXPIRE_MS;

  function takeMemeJobNotices(key) {
    const lines = [];
    let dirty = false;
    const nowN = Date.now();
    for (const job of memeJobs.values()) {
      if (job.key !== key || !job.noticePending) continue;
      const shownAt = Number(job.noticeShownAt) || 0;
      if (shownAt && nowN - shownAt < MEME_NOTICE_REPEAT_MS) continue;
      if (shownAt && nowN - shownAt > MEME_NOTICE_EXPIRE_MS) { job.noticePending = false; dirty = true; continue; }
      job.noticeShownAt = nowN;
      dirty = true;
      const desc = String(job.prompt || '').slice(0, 30);
      if (job.status === 'failed') {
        lines.push(`· 「${desc}」那张表情没造出来：${job.error || '未知原因'}。别硬说造好了；想再试就换个描述重画一次。`);
      } else if (job.sendError) {
        lines.push(`· 「${desc}」那张表情造好入库了（${job.memeId || '?'}），但自动发送失败：${job.sendError}。要发就自己调 qq_send_meme 再发一次，或者如实说明没发出去。`);
      } else if (job.sent) {
        lines.push(`· 「${desc}」那张表情已经造好、也已经自动发到本会话了；别重复发、别重造，想补一句话就补一句。`);
      } else {
        lines.push(`· 「${desc}」那张表情已经造好、进了你的表情库（id=${job.memeId || '?'}）；想发就用 qq_send_meme，不发就留着以后用。`);
      }
    }
    if (dirty) saveMemeJobs();
    if (!lines.length) return '';
    return `【造表情回执】（系统给的既成事实，别原文复述，用你自己的话处理）\n${lines.join('\n')}\n\n`;
  }

  return takeMemeJobNotices;
}
