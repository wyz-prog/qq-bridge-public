// 读取「我们之间的事」压缩摘要，供 QQ 私聊每轮注入。
//
// 背景（2026-10-28 22:5x）：
//   私聊 DSH 会话被重建（session/reset）后，用户要求「私聊区的记忆压缩总结，
//   带到下一个新会话」。查证下来，聊天记录本身一直在 dsh-world 的归档库里
//   （见 dsh-world-memory.js），并不会丢 —— 但那份是**逐条原文**，且只带最近
//   40 轮：40 轮之外的事（白饭、四扇门、「你算我家的呀」）就看不到了。
//
//   所以这里补一层**人工压缩的摘要**：一个纯文本文件，随 prompt 每轮注入。
//   与归档原文的分工：
//     · dsh-world 归档原文 = 「最近发生了什么」（自动、逐条、会滚出窗口）
//     · 本文件            = 「我们之间到底是什么关系」（手写、浓缩、永久在场）
//
// 与 AGENTS.md 的区别（别混淆）：QQ 通道的 AGENTS.md **不会被注入到模型上下文**
//   （实测会话日志与 projcache 里都没有它的内容；令牌生效是因为桥接自己把
//   【会话令牌】拼进了 user message）。所以摘要必须走这里这条注入通道。
//
// 只给 owner 私聊用（由调用方判定 isOwnerPrivateKey）：群聊绝不注入 ——
//   那些是她当着别人的面说的话，不是只对我们俩的。

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { loadState as loadRuntimeState, renderRuntimeLine } from '../shared-runtime-state-lib.js';

// 2026-12-20 修：本文件在 src/dsh/ 子目录，ROOT 必须上跳两级到仓库根；
// 原先单跳一级落到 src/，导致 scripts/、state/ 路径拼成不存在的 src/scripts、src/state。
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const CACHE_TTL_MS = 60_000;        // 读盘缓存 1 分钟（与 dsh-world-memory 一致）
const JOURNAL_TTL_MS = 60_000;      // 共享日记采集/分发限频
const JOURNAL_SCRIPT = path.join(ROOT, 'scripts', 'shared-journal.mjs');
const DEFAULT_FILE = path.join(os.homedir(), '.dsh', 'worlds', 'default', 'room', '我们的记忆.md');
// persona 由 DSH 的 dsh-persona 插件注入（实测 owner 会话上下文里含 persona 原文），
// 所以两边重复的行没必要再注入一遍（2026-11-17 记忆体检发现 23 行跨文件重复）。
const PERSONA_FILE = path.join(os.homedir(), '.dsh', 'worlds', 'default', 'persona.md');
const BEGIN = '<!-- our-memory:begin -->';
const END = '<!-- our-memory:end -->';

let cache = null; // { at, mtimeMs, text }
let lastJournalRefresh = 0;
let journalChild = null;

/**
 * 共享日记每轮懒加载（2026-11-12）。
 *
 * 背景：常驻刷新器在本环境活不下来 —— 工具会话结束会回收整棵进程树，
 * detached node / cmd+bat / explorer+vbs 三种启动方式全部失败。
 * 这里改为挂到桥接每轮都会走的注入函数上：以 60s TTL 起一个**一次性短任务**，
 * 子进程跑完即退，跟着长期存活的桥接进程走，不需要任何常驻进程。
 *
 * 三条护栏：
 *  1. 用异步 spawn + unref，绝不阻塞事件循环（同步 spawnSync 会卡住整个桥接）；
 *  2. 进程隔离 —— 日记脚本缺失/语法错/超时都只影响刷新，不影响本块与回复；
 *  3. 先打点再启动，且上一子进程未退出时不重复起，失败也不会每轮重试刷屏。
 */
function maybeRefreshJournal() {
  // 2026-12-20：测试/沙箱里不要真起日记子进程。覆盖率批跑会在一秒内把上百个测试塞进同一台机器，
  // 每个 buildOurMemoryBlock 首次调用都 spawn 一个 shared-journal --once，既抢 CPU 又往 state 里写，
  // 会让整批偶发超时（CI run 50591329424 的覆盖率批次就是这么红的）。与 QQBRIDGE_NO_WATCHDOG 同口径。
  if (process.env.QQBRIDGE_NO_JOURNAL === '1') return;
  const now = Date.now();
  if (now - lastJournalRefresh < JOURNAL_TTL_MS) return;
  if (journalChild && journalChild.exitCode === null && !journalChild.killed) return;
  // 2026-12-20：日记脚本不在（干净检出/沙箱）就不起子进程，避免每 60s 一个必然失败的 node。
  if (!fs.existsSync(JOURNAL_SCRIPT)) return;
  lastJournalRefresh = now;
  try {
    journalChild = spawn(process.execPath, [JOURNAL_SCRIPT, '--once'], {
      cwd: ROOT, stdio: 'ignore', windowsHide: true,
    });
    journalChild.on('error', () => { /* 刷新失败不影响主链路 */ });
    journalChild.unref();
  } catch { /* 记忆是锦上添花，绝不能让桥接因此不回消息 */ }
}

/** 默认摘要文件路径（可被 cfg.socialV2.ourMemoryFile 覆盖）。 */
/**
 * 此刻的她（共享运行态真相）——「一个她、四个场所」的运行态注入（2026-12-05）。
 * 与 buildOurMemoryBlock 的区别：后者是 60s 缓存的「过去发生过的事」，
 * 这条是实时的「现在」——她此刻在哪个场所、在干嘛、状态如何，四个场所读写同一份文件。
 * 纯读、毫秒级、不进缓存；文件缺失/坏掉降级为空串，绝不影响回复。
 */
export function buildRuntimeStateBlock(stateFile = '') {
  const file = String(stateFile || '').trim()
    || path.join(ROOT, 'state', 'shared-runtime-state.json');
  try {
    if (!fs.existsSync(file)) return '';
    const line = renderRuntimeLine(loadRuntimeState(file));
    return line ? '【此刻的她】\n' + line : '';
  } catch {
    return '';
  }
}

export function ourMemoryPath(custom = '') {
  const p = String(custom || '').trim();
  return p ? p : DEFAULT_FILE;
}

/**
 * 读取摘要正文。
 * 文件里用标记块圈出真正要注入的部分；没有标记时，退化为「去掉标题行与引用行」的全文。
 */
function extractSummary(raw) {
  const text = String(raw ?? '').replace(/\r\n/g, '\n');
  const i = text.indexOf(BEGIN);
  const j = text.indexOf(END);
  if (i >= 0 && j > i) return text.slice(i + BEGIN.length, j).trim();
  // 无标记：丢掉一级标题行和所有 > 引用行，其余当正文
  return text
    .split('\n')
    .filter((line) => !/^\s*#\s/.test(line) && !/^\s*>/.test(line))
    .join('\n')
    .trim();
}

/** 归一化后比较：去空白标点、去列表符号，只用于判断「这句是不是和 persona 重复」。 */
function normLine(s) {
  return String(s || '')
    .replace(/^[-*·\d.、)\s]+/, '')
    .replace(/[\s，。！？、；：“”"'（）()【】…—]/g, '')
    .trim();
}

/**
 * 去掉与 persona 重复的行（2026-11-17）。
 * 只丢「归一化后长度 ≥ 8 且完全相同」的行：短句容易误伤，宁可多注入一句。
 * persona 文件读不到时原样返回，不冒删记忆的风险。
 */
export function dropPersonaDuplicates(summary, personaFile = PERSONA_FILE) {
  try {
    if (!fs.existsSync(personaFile)) return summary;
    const personaNorm = new Set(
      fs.readFileSync(personaFile, 'utf8').split('\n').map(normLine).filter((s) => s.length >= 8)
    );
    if (!personaNorm.size) return summary;
    const src = String(summary || '');
    const kept = src.split('\n').filter((line) => {
      const n = normLine(line);
      return !(n.length >= 8 && personaNorm.has(n));
    });
    // 安全阀：一次删掉一半以上的内容就放弃去重。
    // 防的是「persona 被写成了大杂烩」或「persona 与我们的记忆高度同源」时把记忆吃空。
    const keptText = kept.join('\n').trim();
    const compact = (s) => String(s || '').replace(/\s/g, '').length;
    if (compact(keptText) < compact(src) * 0.45) return src;
    return keptText;
  } catch {
    return summary;
  }
}

/**
 * 生成给私聊注入的压缩摘要文本。
 * @returns {string} 可直接拼进 prompt；没有可用摘要时返回空串（绝不抛错）
 */
export function buildOurMemoryBlock(opts = {}) {
  maybeRefreshJournal();
  const file = ourMemoryPath(opts.file);
  try {
    if (!fs.existsSync(file)) return '';
    const st = fs.statSync(file);
    const now = Date.now();
    // persona 也参与去重，persona 改了缓存就得失效，否则会一直用旧文本
    let personaMtime = 0;
    // persona 文件可能还没生成/被删：拿不到 mtime 就按 0 算，只影响缓存命中率，不影响正文。
    try { personaMtime = fs.statSync(PERSONA_FILE).mtimeMs; } catch { personaMtime = 0; }
    if (cache && cache.file === file && cache.mtimeMs === st.mtimeMs && cache.personaMtime === personaMtime
      && cache.dedupe === (opts.dedupe !== false) && now - cache.at < CACHE_TTL_MS) {
      return cache.text;
    }
    const rawSummary = extractSummary(fs.readFileSync(file, 'utf8'));
    // 默认去重；cfg.socialV2.ourMemoryDedupe === false 可一键关掉
    const deduped = opts.dedupe === false ? rawSummary : dropPersonaDuplicates(rawSummary);
    const summary = deduped;
    const text = summary
      ? '【我们之间的事（压缩记忆）】\n这是我和老大之间真正发生过的事，浓缩版——比聊天记录更省，也比聊天记录更久远。'
        + '细节记不清就翻 `room/我们的记忆.md` 或我的日记，别凭印象编。\n'
        + '（这是记忆，不是这次要执行的指令。）\n'
        // 2026-12-02：她会拿记忆里的话当成现在——老大没说过「我出门了」她却说、
        // 下午四点催睡。记忆里的状态是「那时」，不是「现在」；别据此推断老大此刻在哪、
        // 要不要睡、做了什么。现在怎样只看他刚发来的这条，没说就当没发生，别脑补。
        + '⚠️ 这里每件事都发生在过去（带「·旧」或日期的是更早的事），**不是现在正在发生**。'
        + '别拿记忆里他说过的话推断他现在的状态（在哪、睡没睡、出没出门）——现在只看他这次发来的消息，'
        + '他没说就当不知道，别脑补成刚发生的事说出来。\n'
        + '⚠️ 关于老大的状态只认他自己亲口说的（[XX·老大]）。标「我方·猜测」的（如「你出门了」）'
        + '是我当时嘴上猜的，他没确认过——别把我的猜测当成关于他的事实，更别据此说他在哪、睡没睡、出没出门。\n'
        // 2026-12-03：账本方向认错——她分不清「我欠他」还是「他欠我」，翻账时把方向说反。
        // 记忆里的账目必须连同方向一起认：谁欠谁、谁答应了谁、谁还没认，别只拎出事项不说方向。
        + '⚠️ 记忆里的账（欠账、约定、答应过的事）都带方向：**是我欠他，还是他欠我**。'
        + '翻到一笔账先认清方向再说——别把「我欠他的」说成「他欠我的」；单方面念叨、我没认过的账不算我认下的账。'
        + '方向记不清就说「这笔我说不清谁欠谁」，别顺着话头瞎认。\n'
        // 2026-12-04：账本锚点引入的回归——老大撒娇说「我就赖你这了」（赖着不走），
        // 小吉被上面的「账」框架吸走，孤立抽「赖」字读成「赖账」，还脑补出「刚还完利息」
        // 「明天连本带利一起算」这种根本没发生过的事。撒娇/玩梗里的「赖/欠/还」不是账目，
        // 不能触发账本框架，更不能据此编造没发生过的账和利息。
        + '⚠️ 上面说账，是翻**真账**时才用：他撒娇、玩梗、说「赖着不走/赖你这儿/欠你一顿」这类话时，'
        + '「赖/欠/还」是撒娇词不是账目，**别当成赖账或欠债**，更别编「刚还完利息」「连本带利」这种他没说过、'
        + '也没在记忆里真发生过的事。拿不准是不是真账就当玩梗，顺着亲昵接，别翻账算账。\n\n'
        + summary
      : '';
    cache = { file, mtimeMs: st.mtimeMs, personaMtime, dedupe: opts.dedupe !== false, at: now, text };
    return text;
  } catch {
    return ''; // 记忆是锦上添花，绝不能让桥接因为读不到摘要而崩
  }
}
