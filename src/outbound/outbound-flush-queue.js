// 整段搬出：flushQueue（原 src/bridge.js L6985~L7074，共 90 行）
// 箭头闭包逐字保留；闭包外依赖全部显式注入。
export function createFlushQueue(deps) {
  const getFlushQueueAgain = deps.getFlushQueueAgain;
  const setFlushQueueAgain = deps.setFlushQueueAgain;
  const getFlushingQueue = deps.getFlushingQueue;
  const setFlushingQueue = deps.setFlushingQueue;
  const cfg = deps.cfg;
  const currentMode = deps.currentMode;
  const deliverPrompt = deps.deliverPrompt;
  const getSocialV2State = deps.getSocialV2State;
  const isStaleWakeAfterReceipt = deps.isStaleWakeAfterReceipt;
  const log = deps.log;
  const modeAllowed = deps.modeAllowed;
  const queueRetries = deps.queueRetries;
  const queued = deps.queued;

  const run = async () => {
    // 尾沿重跑：单飞锁只是「别并发跑」，不能把后来的请求直接丢掉。
    // 旧写法在 flush 正在 await 时（一次失败可能卡上 60 秒）把重试定时器的调用直接 return，
    // 于是**再也没有人重新排一次 flush**，队列里的消息会一直躺到下次收到新消息为止。
    if (getFlushingQueue()) { setFlushQueueAgain(true); return; }
    setFlushingQueue(true);
    try {
      const entries = [...queued.entries()];
      queued.clear();
      for (const [key, rawItems] of entries) {
        // 群聊排队合并（2026-11-05）：DSH 恢复后不必把离线期间攒下的每条 wake prompt
        // 都投一遍 —— 每条都是「当时的快照」，而消息仍留在 st.unread 里；下一次唤醒
        // 的 deliverPromptNow 会用 buildWakeSnapshotV2 重建最新快照（见其 wakeReason 分支）。
        // 逐条补投 = N 次全量上下文计费，还会把早该过期的旧话题翻出来，表现就是
        // 「群聊那边有那么多排队消息」。按 key 只保留最后一条 wakeReason，其余合并
        // 丢弃；非 wakeReason（收尾话/普通提醒）保持原样逐条投。消息不丢。
        let items = rawItems;
        const wakeIdx = rawItems.map((it, i) => (it && it.wakeReason ? i : -1)).filter((i) => i >= 0);
        if (wakeIdx.length > 1) {
          const keep = wakeIdx[wakeIdx.length - 1];
          items = rawItems.filter((it, i) => !(it && it.wakeReason) || i === keep);
          log(`[队列合并] ${key} 离线攒了 ${wakeIdx.length} 条唤醒，合并为 1 条（其余消息仍在未读里，不丢）`);
        }
        let sent = 0;
        let failed = 0;
        for (let i = 0; i < items.length; i++) {
          const item = items[i];
          try {
            const [kind, idStr] = key.split(':');
            const id = Number(idStr);
            if (!modeAllowed(key, kind, id, cfg, currentMode)) {
              log(`补投跳过未授权会话 ${key}（当前模式 ${currentMode}）`);
              continue;
            }
            // 2026-12-10 回执去重：DSH 恢复补投前，回执之后没有到达新对方未读的
            // 旧唤醒（replyCheck/staleUnread 等）本回合已处理过，丢弃、不整轮重放。
            // 有新未读照常放行，绝不吞掉新话。
            // 2026-12-23：传输层断线重投（retryTransport）不是"旧唤醒重放"，
            // 是同一轮压根没投出去（fetch failed / DSH 1006）。这类必须放行，
            // 否则私聊的主动唤醒会被回执去重直接吞掉，老大永远等不到她的回话。
            if (item.wakeReason && !item.retryTransport) {
              const st = getSocialV2State(key);
              if (isStaleWakeAfterReceipt({ receipt: st.replyReceipt, unread: st.unread })) {
                log(`[reserved2] 补投跳过 ${key}：回执后无新未读，旧唤醒「${item.wakeReason}」已处理，不重放`);
                continue;
              }
            }
            const result = await deliverPrompt(key, item.promptText, { farewell: item.farewell, silent: item.silent, media: item.media ?? [], wakeReason: item.wakeReason });
            if (!result.ok) {
              log(`补投失败 ${key}: ${result.error || '未知错误'}`);
              failed += 1;
              const rest = items.slice(i);
              const existing = queued.get(key) ?? [];
              queued.set(key, rest.concat(existing));
              break;
            }
            queueRetries.delete(key);
            sent += 1;
          } catch (error) {
            log(`补投异常 ${key}: ${error?.message ?? error}`);
            failed += 1;
            // 当前项 + 剩余项整体放回，避免丢失；旧消息优先
            const rest = items.slice(i);
            const existing = queued.get(key) ?? [];
            queued.set(key, rest.concat(existing));
            break;
          }
        }
        // 2026-12-19：措辞纠偏。这里的「成功」只代表**唤醒提示进了 DSH 会话**，
        // 不代表消息到了对方 QQ —— 13:48 那行「已补投…成功 1 条」被当成「已送达」，
        // 实际 SnowLuma 当天只有 08:00 一条 send_private_msg。日志别再让人误判。
        log(`已把唤醒提示投进会话 ${key}: 成功 ${sent} 条，失败 ${failed} 条（不是 QQ 送达）`);
        if (failed > 0) {
          const retries = (queueRetries.get(key) ?? 0) + 1;
          queueRetries.set(key, retries);
          if (retries > 5) {
            log(`补投持续失败，暂停快速重试，队列保留 (${key})，60 秒后恢复一次`);
            setTimeout(() => {
              queueRetries.delete(key);
              run();
            }, 60000);
          } else {
            const delay = Math.min(3000 * Math.pow(2, retries - 1), 60000);
            setTimeout(() => { run(); }, delay);
          }
        }
      }
    } finally {
      setFlushingQueue(false);
      if (getFlushQueueAgain()) {
        setFlushQueueAgain(false);
        // 队列里还有东西才继续；用 setTimeout 让出一次事件循环，避免同步递归。
        if (queued.size > 0) setTimeout(() => { run(); }, 200);
      }
    }
  };

  return run;
}
