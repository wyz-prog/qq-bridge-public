// 整函数搬出：captureCarryOverBeforeRetire（65 行，原 src/bridge.js L9465~L9529）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
import { venueOf } from './bridge-pure-utils-misc.js';
import fs from 'node:fs';
import path from 'node:path';
import { buildLifeRecap } from './lib/life-recap.js';

/**
 * 换本子时把「她自己的生活」也抄过去（2026-12-28）。
 *
 * 【为什么】用户报「一换本子就失忆」。查实：换本子只交接最近 60 条对话（约 2500 字），
 * 而她的生活记忆分散在 activity 流水、日记、her/state.json 三处，一份都没跟过去。
 * 新本子只接得住「刚才聊到哪」，接不住「我今天干了什么」。
 * 【怎么做】纯模板拼 200-400 字，不调模型（换本子正发生在上下文要爆的时刻，
 * 这时候再调一次 LLM 摘要既慢又可能同样撞窗口）。读不到就返 ''，不插空标题。
 */
function readLifeRecap(now) {
  try {
    const dataDir = process.env.DSH_DATA_DIR || 'D:/agent-data/.dsh';
    const worldDir = process.env.DSH_WORLD_DIR || path.join(dataDir, 'worlds/default');
    const d = new Date(now);
    const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

    let activityLines = [];
    const actFile = path.join(worldDir, 'activity', `${day}.jsonl`);
    if (fs.existsSync(actFile)) {
      activityLines = fs.readFileSync(actFile, 'utf8').split('\n').filter(Boolean).slice(-400);
    }

    let diaryText = '';
    const diaryDir = path.join(worldDir, 'diary');
    if (fs.existsSync(diaryDir)) {
      const files = fs.readdirSync(diaryDir).filter((f) => /^\d{4}-\d{2}-\d{2}\.md$/.test(f)).sort();
      if (files.length) diaryText = fs.readFileSync(path.join(diaryDir, files[files.length - 1]), 'utf8');
    }

    let herState = null;
    const herFile = process.env.HER_STATE_FILE || path.join(path.dirname(path.dirname(dataDir)), 'her/state.json');
    const herFileFallback = 'D:/agent-data/her/state.json';
    const useFile = fs.existsSync(herFile) ? herFile : herFileFallback;
    if (fs.existsSync(useFile)) {
      try { herState = JSON.parse(fs.readFileSync(useFile, 'utf8')); } catch { herState = null; }
    }

    return buildLifeRecap({ activityLines, diaryText, herState, now });
  } catch {
    return '';
  }
}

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
      const venue = venueOf(scope);
      if (!venue.isGroup && !venue.isPrivate) return;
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
      // 截断只作用于「对话尾巴」，生活方式另放前面（原来这里对整段取尾部，
      // 摘要放在头部会被 slice(-N) 直接切掉）。
      let dialogue = lines.join('\n');
      if (dialogue.length > CARRY_OVER_MAX_CHARS) dialogue = dialogue.slice(-CARRY_OVER_MAX_CHARS);
      const recap = readLifeRecap(now);
      const text = recap ? `${recap}\n--- 以下是最近的对话 ---\n${dialogue}` : dialogue;
      st.carryOver = { at: Date.now(), count: tail.length, text, scope: venue.isPrivate ? 'private' : 'group', recapChars: recap.length };
      saveSocialV2State();
      log(`[reserved2] 已抄下轮换前的尾巴 ${key}：${tail.length} 条 / ${text.length} 字`);
    } catch (error) {
      log(`[reserved2] 抄轮换尾巴失败 ${key}：${error?.message ?? error}`);
    }
  }

  return captureCarryOverBeforeRetire;
}
