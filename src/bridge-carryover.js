// 整函数搬出：captureCarryOverBeforeRetire（65 行，原 src/bridge.js L9465~L9529）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createCaptureCarryOverBeforeRetire(deps) {
  const isMineMessage = deps.isMineMessage;
  const isSystemNotice = deps.isSystemNotice;
  const normalizeForRepeat = deps.normalizeForRepeat;
  const relativeAgeText = deps.relativeAgeText;
  const log = deps.log;
  const getSocialV2State = deps.getSocialV2State;
  const saveSocialV2State = deps.saveSocialV2State;
  const CARRY_OVER_MAX_MSGS = deps.CARRY_OVER_MAX_MSGS;
  const CARRY_OVER_MAX_CHARS = deps.CARRY_OVER_MAX_CHARS;
  const CARRY_OVER_MAX_CHARS_PER_MSG = deps.CARRY_OVER_MAX_CHARS_PER_MSG;

  function captureCarryOverBeforeRetire(key) {
    try {
      // 群聊会到龄轮换；私聊不会轮换，但会因「上下文超限（1261）」被动退役——
      // 那条路径同样是换新会话（2026-10-31 补齐）。
      // 老大反馈「私聊有时候前言不搭后语」，日志实锤：private:<qq-id> 在 10:49、
      // 15:17 各被退役过一次，private:<qq-id> 在 12:44、19:49 各一次。
      // 之前这里只给 group: 抄尾巴，私聊换脑子时**一句话都不带**，新会话只剩快照里
      // 十几条回顾，当然接不上「刚才说到哪」。
      // 「家」（home:）仍然不抄：那是主人自己的工作台，语义由它自己维护。
      const scope = String(key ?? '');
      if (!scope.startsWith('group:') && !scope.startsWith('private:')) return;
      const st = getSocialV2State(key);
      const list = Array.isArray(st.recentMessages) ? st.recentMessages : [];
      if (!list.length) return;
      const tail = list.slice(-CARRY_OVER_MAX_MSGS);
      const now = Date.now();
      const entries = [];
      for (const m of tail) {
        // 老大用小吉的号手动打的字：**不再直接丢弃**（2026-11-04）。
        // 私聊里这类消息占比很高，原先整条跳过 → 实测 12 条只剩 157 字，
        // 新会话只带一句半的话，表现为「新开的还有点失忆」。
        // 但仍要区分来源（否则抄成第二人称标签会让她把主人的话当成自己说的），
        // 所以标成「主人手动：」，渲染时一眼可辨。
        // 2026-11-08 根治「记忆错乱」：00:44:43 抄下的 60 行里有 15 行两天前的
        // 「宝宝」旧对话，因为**每行没有时间**，00:47:32 未读 0/0 时模型翻出来
        // 回了一句「我已经回答过两次了」。现在每行带相对时间，身份词也改成
        // 与 qq-model-view.js 的 who 同口径的「我方 / 对方·XX」，不用第二人称。
        const who = m?.byHuman === true ? '主人手动'
          : (isMineMessage(m) ? '我方' : `对方·${String(m?.sender || '某人').slice(0, 12)}`);
        // 2026-12-24：单条 120 字会把一句长话掐成半句，新本子接手读不懂上下文；放到 300 字，
        // 总字数仍由 CARRY_OVER_MAX_CHARS（2026-12-26 起 18000）卡住，不会变贵。
        const text = String(m?.plain || m?.text || '').replace(/\s+/g, ' ').trim().slice(0, CARRY_OVER_MAX_CHARS_PER_MSG);
        if (!text) continue;
        // 系统播报不进尾巴（2026-11-12）：00:36 抄下的 60 行里有三行是别的机器人
        // 发进群的故障播报（⚠️ 额度用尽 / agent 处理出错 / 余额为 0），被标成
        // 「对方·一尾」抄了进去。新会话开局就读到一堆报错文本，接话自然接歪。
        if (isSystemNotice(text)) continue;
        entries.push({ who, text, ts: Number(m?.time ?? m?.at ?? 0), isSelf: m?.isSelf === true });
      }
      // 我方逐字重复只留最后一次（2026-11-12）：同一句在尾巴里出现两遍，
      // 等于给新会话示范「复读是对的」。实测 00:36 那份尾巴里三句各出现两次：
      //   我方：抱？我哪敢抱，我就是问问，八点见
      //   我方：尾巴要是玩坏了，明早谁给我拍被子？
      //   我方：偷笑表情我也存进表情库了，下次直接发
      // 只去我方的重；对方的话原样保留——群友真的会把同一句说两遍，那是事实。
      const lastSelfAt = new Map();
      entries.forEach((e, i) => {
        if (!e.isSelf) return;
        const norm = normalizeForRepeat(e.text);
        if (norm) lastSelfAt.set(norm, i);
      });
      const kept = entries.filter((e, i) => {
        if (!e.isSelf) return true;
        const norm = normalizeForRepeat(e.text);
        return !norm || lastSelfAt.get(norm) === i;
      });
      const lines = kept.map((e) => `（${relativeAgeText(e.ts, now)}）${e.who}：${e.text}`);
      if (!lines.length) return;
      let text = lines.join('\n');
      if (text.length > CARRY_OVER_MAX_CHARS) text = text.slice(-CARRY_OVER_MAX_CHARS);
      st.carryOver = { at: Date.now(), count: tail.length, text, scope: scope.startsWith('private:') ? 'private' : 'group' };
      saveSocialV2State();
      log(`[reserved2] 已抄下轮换前的尾巴 ${key}：${tail.length} 条 / ${text.length} 字`);
    } catch (error) {
      log(`[reserved2] 抄轮换尾巴失败 ${key}：${error?.message ?? error}`);
    }
  }

  return captureCarryOverBeforeRetire;
}
