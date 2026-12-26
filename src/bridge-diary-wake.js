// 整函数搬出：startDiaryNightWake（70 行，原 src/bridge.js L10413~L10482）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createStartDiaryNightWake(deps) {
  const diaryTodaySH = deps.diaryTodaySH;
  const log = deps.log;
  const readChatDay = deps.readChatDay;
  const readSceneDay = deps.readSceneDay;
  const isSessionAllowedInCurrentMode = deps.isSessionAllowedInCurrentMode;
  const deliverPrompt = deps.deliverPrompt;
  const buildDiaryNightPrompt = deps.buildDiaryNightPrompt;
  const scheduleDiaryAudit = deps.scheduleDiaryAudit;
  const cfg = deps.cfg;
  const dshReady = deps.dshReady;
  const socialV2 = deps.socialV2;
  const currentMode = deps.currentMode;

  function startDiaryNightWake() {
    let lastSlot = '';
    let lastWarnAt = 0;
    const tick = () => {
      if (cfg.socialV2?.diaryNight?.enabled === false) return;
      const want = String(cfg.socialV2?.diaryNight?.at || '23:15').trim();
      const now = new Date();
      const [wh, wm] = want.split(':').map((x) => Number(x));
      const wantMin = (Number.isFinite(wh) ? wh : 23) * 60 + (Number.isFinite(wm) ? wm : 15);
      const nowMin = now.getHours() * 60 + now.getMinutes();
      // 给 30 分钟自愈窗口（2026-11-29 修遗留代价）：
      // 原来只在 23:15 那一分钟判断一次，桥接/仿真恰好没准备好就整晚不再叫，
      // 只能等 23:40 那个读 recentMessages、只认一个私聊号的旧兜底闹钟。
      // 现在窗口内每分钟都能补，真投递成功才占坑，避免重复叫。
      const endMin = Math.min(wantMin + 30, 23 * 60 + 59);
      if (nowMin < wantMin || nowMin >= endMin) return;
      const day = diaryTodaySH();
      const slot = `${day}@${want}`;
      if (lastSlot === slot) return;
      if (!dshReady || socialV2.paused || cfg.socialV2?.enabled === false || currentMode !== 'reserved2') {
        // 每 5 分钟才提示一次，别每分钟刷日志。
        if (Date.now() - lastWarnAt > 5 * 60 * 1000) {
          lastWarnAt = Date.now();
          log('[diary-night] 到点了但桥接/仿真没在跑，先不叫；30 分钟窗口内好了会补（没补上还有 23:40 兜底闹钟）');
        }
        return;
      }
      // 今天没几句话说、她也没开口的窗口不叫醒：写了也是流水账，还白烧一轮。
      const rows = readChatDay(day);
      const countByKey = new Map();
      const selfByKey = new Map();
      for (const r of rows) {
        countByKey.set(r.key, (countByKey.get(r.key) || 0) + 1);
        if (r.who === 'self') selfByKey.set(r.key, (selfByKey.get(r.key) || 0) + 1);
      }
      const ownerKey = cfg.ownerQQ ? `private:${cfg.ownerQQ}` : '';
      const minOther = Math.max(1, Number(cfg.socialV2?.diaryNight?.minMessages) || 20);
      const minOwner = Math.max(1, Number(cfg.socialV2?.diaryNight?.minMessagesOwner) || 3);
      const candidates = [];
      let skippedQuiet = 0;
      for (const [key, st] of socialV2.conversations.entries()) {
        if (!/^(private|group):/.test(key)) continue;
        try { if (!isSessionAllowedInCurrentMode(key)) continue; } catch { continue; }
        const touched = Math.max(Number(st.lastIncomingAt) || 0, Number(st.lastActionAt) || 0);
        if (!touched || diaryTodaySH(touched) !== day) continue;
        const n = countByKey.get(key) || 0;
        const selfN = selfByKey.get(key) || 0;
        const min = key === ownerKey ? minOwner : minOther;
        if (n < min && selfN < 3) { skippedQuiet++; continue; }
        candidates.push({ key, owner: key === ownerKey, score: n + selfN });
      }
      lastSlot = slot;
      if (!candidates.length) { log(`[diary-night] 今天没有够分量的 QQ 窗口（安静跳过 ${skippedQuiet} 个），今晚不叫`); return; }
      // 日记只有一本，几个窗口同时叫会各写一段重复的账 → 只交一个人写。
      // 优先老大私聊（她在那个窗口最像「本人」），其次今天话最多的窗口。
      candidates.sort((a, b) => (Number(b.owner) - Number(a.owner)) || (b.score - a.score));
      const pick = candidates[0].key;
      let beforeLen = 0;
      try { beforeLen = readSceneDay('home', day).length; } catch { /* 读不到就当 0，等于「比之前长就要审」 */ }
      deliverPrompt(pick, buildDiaryNightPrompt(pick, day), { silent: true })
        .then((r) => {
          log(`[diary-night] ${pick} 睡前写日记：${r?.ok ? '已投递' : '未投递'}${r?.error ? `（${r.error}）` : ''}`);
          if (r?.ok) scheduleDiaryAudit({ pick, day, candidates, beforeLen });
        })
        .catch((error) => log(`[diary-night] ${pick} 睡前写日记投递失败：${error?.message ?? error}`));
      log(`[diary-night] ${day} 叫 ${pick} 写今天的日记（只有一本；今天 ${candidates.length} 个窗口的事已摘进提示词）`);
    };
    setInterval(tick, 60_000).unref?.();
    log(`[diary-night] 睡前本人写日记已挂上：每天 ${String(cfg.socialV2?.diaryNight?.at || '23:15')}（QQ 私聊/群聊，30 分钟自愈窗口）`);
  }

  return startDiaryNightWake;
}
