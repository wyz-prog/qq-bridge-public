// 整函数搬出：runMemeJobV2（42 行，原 src/bridge.js L5580~L5621）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createRunMemeJobV2(deps) {
  const log = deps.log;
  const sendMemeV2 = deps.sendMemeV2;
  const getSocialV2State = deps.getSocialV2State;
  const recordSentMessagesV2 = deps.recordSentMessagesV2;
  const pruneMemeJobs = deps.pruneMemeJobs;
  const saveMemeJobs = deps.saveMemeJobs;
  const scheduleWakeV2 = deps.scheduleWakeV2;
  const createMemeV2 = deps.createMemeV2;
  const appendActivity = deps.appendActivity;

  async function runMemeJobV2(job) {
    const key = job.key;
    try {
      const made = await createMemeV2(key, job.options || {});
      job.memeId = made.saved?.id ? String(made.saved.id) : null;
      job.label = made.saved?.label ? String(made.saved.label) : '';
      job.category = made.saved?.category ? String(made.saved.category) : '';
      if (job.send && job.memeId) {
        try {
          await sendMemeV2(key, job.memeId, { replyToMessageId: job.replyToMessageId });
          job.sent = true;
        } catch (error) {
          job.sendError = String(error?.message ?? error);
          log(`[meme] 造表情后发送失败 ${key}: ${job.sendError}`);
        }
      }
      job.status = 'done';
      // 发出去了就算「说过话」：这条异步路以前既不动 wakeTurn.sent 也不写 recentMessages，
      // 于是「造好表情 + 发出去」的一轮收尾时仍被「醒来说话」闸门判成一句没说（2026-11-15）。
      if (job.sent) {
        const st = getSocialV2State(key);
        st.lastAiReplyAt = Date.now();
        recordSentMessagesV2(key, [`[表情:${job.label || job.memeId}]`]);
      }
      log(`[meme] 后台造表情完成 ${key}: ${job.memeId || '(未入库)'}${job.sent ? '，已发送' : ''}${job.sendError ? `，发送失败：${job.sendError}` : ''}`);
      appendActivity(`${key} [meme] 后台造表情完成：${job.label || job.memeId || '未入库'}${job.sent ? '（已发送）' : ''}`);
    } catch (error) {
      job.status = 'failed';
      job.error = String(error?.message ?? error);
      log(`[meme] 后台造表情失败 ${key}: ${job.error}`);
      appendActivity(`${key} [meme] 后台造表情失败：${job.error.slice(0, 100)}`);
    } finally {
      job.finishedAt = Date.now();
      job.noticePending = true;
      job.noticeShownAt = 0;
      pruneMemeJobs();
      saveMemeJobs();
      try { scheduleWakeV2(key, 'memeDone'); } catch (wakeError) {
        log(`[meme] 造表情回执唤醒安排异常：${wakeError?.message ?? wakeError}`);
      }
    }
  }

  return runMemeJobV2;
}
