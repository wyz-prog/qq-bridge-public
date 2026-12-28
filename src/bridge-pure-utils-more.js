// bridge 纯函数工具集（二/三）：同批搬出，判据与纪律见 bridge-pure-utils.js 头注释。
import { venueOf } from './bridge-pure-utils-misc.js';

  /**
   * 纯函数：连成/连败只从**窗口内事件**的尾部派生，绝不累计全生命周期。
   * 2026-11-08：原实现把 streakBad 一次次 +=1，却只在 kind==='ok' 时清零；
   * 而 events 会按 windowMs(1h) 裁剪、重启恢复时也只留窗口内事件 ——
   * 于是出现「events 只剩 1 条 13:07 的限流，streakBad 却还是 5」，
   * 11 小时前的旧失败至今在 tierHealthScore 里多扣 18 分，把有额度的链头钉在不健康。
   * 计数以时间排序后的尾部连续段为准（磁盘里的事件顺序不保证）。
   */
  export function streaksFromEvents(events) {
    if (!Array.isArray(events) || !events.length) return { streakOk: 0, streakBad: 0 };
    const ordered = [...events].sort((x, y) => Number(x?.t || 0) - Number(y?.t || 0));
    let streakOk = 0;
    let streakBad = 0;
    for (let i = ordered.length - 1; i >= 0; i -= 1) {
      const bad = ordered[i]?.kind !== 'ok';
      if (bad) { if (streakOk) break; streakBad += 1; }
      else { if (streakBad) break; streakOk += 1; }
    }
    return { streakOk, streakBad };
  }

  // 2026-11-17 19:05 老大：「人就是有时候说长句，有时候说短句，强行缝合太别扭」——
  // 以前只要上一条以「的/了/吧/我/你…」结尾，就提示「请合并成一条」，把正常的短句节奏
  // 当成错误去纠正，她于是学成了一口气写长句。现在只提醒真正的半句：上一条以逗号/顿号/
  // 冒号结尾（话明显没说完）；而且不再劝合并，只建议把断点挪到句末标点。
  export function findSplitBoundaryWarning(messages) {
    if (!Array.isArray(messages) || messages.length <= 1) return null;
    const bad = [];
    for (let i = 0; i < messages.length - 1; i++) {
      const prev = String(messages[i] ?? '').trim();
      const next = String(messages[i + 1] ?? '').trim();
      if (!prev || !next) continue;
      if (/[,，、；;:：]$/.test(prev)) bad.push(`${i + 1}、${i + 2}`);
    }
    if (!bad.length) return null;
    return `第 ${bad.join('，')} 条以逗号/顿号结尾，读着像话没说完就断了（只是提醒，不拦）：把断点挪到句末标点就行；已经说完的短句照常分条发，不用合并。`;
  }

  /**
   * 对方最后一条消息的时间（失联闸门用）。
   * 优先 lastIncomingAt —— 它只在真人消息/拍一拍进来时写（见 handleIncoming / 拍一拍分支），
   * 自己发言不动它，正是「对方还活着吗」的锚点。
   * 老状态里可能没写这个字段，则回扫 recentMessages 找最近一条非自己的消息。
   */
  export function lastPeerMessageAtV2(st) {
    const direct = Number(st?.lastIncomingAt) || 0;
    if (direct > 0) return direct;
    const recent = Array.isArray(st?.recentMessages) ? st.recentMessages : [];
    for (let i = recent.length - 1; i >= 0; i -= 1) {
      const m = recent[i];
      if (!m || m.isSelf) continue;
      const t = Number(m.time) || 0;
      if (t > 0) return t;
    }
    return 0;
  }

  /**
   * 主动开口的「由头」判据（2026-11-16）。返回由头名，没有就返回 ''。
   * 由头不再一票否决，只用于加权和告诉她「手上有什么料」：
   *   ① pendingThoughts：心里确实攒着待说的话
   *   ② unread：有未读还没处理
   *   ③ pendingQuestion：她问出去、对方还没答的问题
   */
  export function proactiveHasReasonV2(st) {
    const now = Date.now();
    const thoughts = Array.isArray(st?.pendingThoughts)
      ? st.pendingThoughts.filter((t) => t && (!t.expiresAt || now < Number(t.expiresAt)))
      : [];
    if (thoughts.length) return 'pendingThought';
    if (Array.isArray(st?.unread) && st.unread.length) return 'unread';
    const qs = Array.isArray(st?.mind?.questions) ? st.mind.questions
      : (Array.isArray(st?.pendingQuestions) ? st.pendingQuestions : []);
    if (qs.some((q) => q && !q.answeredAt && (!q.expiresAt || now < Number(q.expiresAt)))) return 'pendingQuestion';
    return '';
  }

  /**
   * 从最近消息里反查某个昵称对应的 QQ 号。
   *
   * 为什么需要：印象的 key 只能是昵称（她记人时用的就是名字），但昵称会改 ——
   * 库里已经出现过「萌物小宝（有问题找叶）」这种带括号后缀的名字。昵称一改，
   * 同一个人就变成两条互不相干的记录，前面的印象等于丢了。
   * QQ 号不会变，所以写入时顺手把它存进条目，改名后能认出是同一个人。
   *
   * 从新往旧找：同名可能是不同的人（重名 / 改名后的残留），取最近说话的那个。
   */
  export function lookupMemberUid(st, name) {
    const target = String(name || '').trim();
    if (!target) return '';
    const list = Array.isArray(st?.recentMessages) ? st.recentMessages : [];
    for (let i = list.length - 1; i >= 0; i -= 1) {
      const m = list[i];
      if (!m || m.isSelf || !m.userId) continue;
      if (String(m.sender || '').trim() === target) return String(m.userId);
    }
    return '';
  }

  export function videoJobView(job) {
    return {
      jobId: job.jobId,
      status: job.status,          // running / done / failed
      imageId: job.imageId || null,
      seconds: job.seconds || null,
      error: job.error || null,
      prompt: String(job.prompt || '').slice(0, 80)
    };
  }

  export function mimeFromUrl(url, fallback = 'image/jpeg') {
    try {
      const pathname = new URL(String(url)).pathname.toLowerCase();
      if (pathname.endsWith('.png')) return 'image/png';
      if (pathname.endsWith('.webp')) return 'image/webp';
      if (pathname.endsWith('.gif')) return 'image/gif';
      if (pathname.endsWith('.jpg') || pathname.endsWith('.jpeg')) return 'image/jpeg';
    } catch {}
    return fallback;
  }

  // OneBot 图片 file 字段只应接受简单缓存文件名；拒绝路径、URL、盘符、协议前缀等，
  // 防止把任意本地路径/内网 URL 交给网关 get_image 造成 SSRF/任意文件读取。
  export function isProbablySafeImageFileRef(file) {
    const s = String(file ?? '').trim();
    if (!s || s.length > 512) return false;
    if (/[\u0000-\u001f\u007f]/.test(s)) return false;
    if (/[\\/]/.test(s)) return false;
    if (/^[a-zA-Z]:/.test(s)) return false;
    if (/^(file|https?|base64|data):/i.test(s)) return false;
    if (s.includes('..')) return false;
    return /^[\w.+=@-]+$/.test(s);
  }

  // 二代仿真模式专用角色提示：去掉一代的 [SILENT] / 空格分句等状态机指令，避免与工具协议冲突。
  // 为了不削减原角色卡内容，示例节不整体删除，而是把“用空格分条”的示范改写成“用逗号表示停顿”，
  // 让二代 AI 既保留原有人格示例，又不会照抄单条消息里的中文空格。
  export function isCjkLikeChar(ch) {
    if (!ch) return false;
    const code = ch.codePointAt(0);
    return (
      (code >= 0x4E00 && code <= 0x9FFF) ||
      (code >= 0x3400 && code <= 0x4DBF) ||
      (code >= 0xF900 && code <= 0xFAFF) ||
      (code >= 0x3000 && code <= 0x303F)
    );
  }

  export function visionRetryable(err) {
    const msg = String(err?.message ?? err ?? '');
    // 永久失败优先判定：额度耗尽/鉴权/参数错误重试只会再浪费一次调用
    if (/\b(400|401|403|404)\b|unauthorized|insufficient|quota|credit|余额|额度|invalid|model-unavailable|被拒/i.test(msg)) return false;
    if (/等待学习会话 turn 超时|abort|timeout|ECONNRESET|ETIMEDOUT|socket hang up/i.test(msg)) return true;
    if (/\b(408|409|425|429|500|502|503|504)\b/.test(msg)) return true;
    if (/返回空文本|empty content|空内容/i.test(msg)) return true;
    return false; // 未知错误保守不重试
  }

  // ── 读水位回滚（2026-11-28 私聊「已读不回」）─────────────────────────────
  // 现象：21:29:16 那条私聊已被 qq_mark_read 推过水位，回合随后中止，直到 21:37:41
  // 才被 wake-guard 按「推过水位但无回复」补唤醒，人端表现为 8 分钟已读不回。
  // 做法：唤醒那一刻存一份「读水位 + 未读」快照；回合异常收尾（abort/error）时，
  // 若一条消息都没发出去（wakeTurn.sent === 0）且水位确实被推进，就回滚到快照。
  // 只在 abort / error 调用；正常完成（含模型主动静默收尾）不受影响。
  export function snapshotReadStateV2(st) {
    if (!st) return;
    st.readSnapshot = {
      at: Number(st.wakeTurn?.at) || Date.now(),
      lastReadThroughSeq: Number(st.lastReadThroughSeq) || 0,
      lastUnreadSeq: Number(st.lastUnreadSeq) || 0,
      unread: Array.isArray(st.unread) ? st.unread.map((m) => ({ ...m })) : [],
    };
  }

  /** 禁言中的人话描述；没被禁言返回空串。 */
  export function muteStatusText(mute) {
    const until = Number(mute?.until || 0);
    if (!(until > Date.now())) return '';
    const mins = Math.max(1, Math.round((until - Date.now()) / 60000));
    const when = new Date(until).toLocaleString('zh-CN', { hour12: false, month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
    const scope = mute?.scope === 'all' ? '全员禁言' : '你被禁言';
    return `${scope}到 ${when}（还有约 ${mins < 60 ? `${mins} 分钟` : `${Math.round(mins / 60)} 小时`}）`;
  }

  // ── 图片/表情字节解析（供一代自动内联与二代按需工具） ────────────────────
  export function mimeFromBuffer(buf) {
    if (!buf || buf.length < 12) return 'image/jpeg';
    if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'image/png';
    if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
    if (buf.toString('ascii', 0, 6) === 'GIF87a' || buf.toString('ascii', 0, 6) === 'GIF89a') return 'image/gif';
    if (buf[0] === 0x52 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x46 && buf[8] === 0x57 && buf[9] === 0x45 && buf[10] === 0x42 && buf[11] === 0x50) return 'image/webp';
    return 'image/jpeg';
  }

  export function normalizePromoTiers(list) {
    return (Array.isArray(list) ? list : [])
      .map((t) => String(t))
      // 2026-12-15：model 段允许再带 `/` 与 `:`。旧正则只认两段 provider/model，
      // 于是 modelscope/ZhipuAI/GLM-5.2、our-free-model/particle-ai/particle-1:free 这类
      // 嵌套档被整条静默丢弃 —— 表现是「促销配了却不顶链首」，日志里一点线索都没有。
      .filter((t) => /^[A-Za-z0-9._-]+\/[A-Za-z0-9._\-/:]+$/.test(t));
  }

  // key 前缀 → 促销 kind。2026-12-06 补 housekeeping：杂活链（压缩/摘要/内部任务）也是「花积分的地方」，
  // 临期积分该顶它去烧；且它有一长串备胎、失败走普通让位（promoKind 在 smartRegulate 里因此对
  // housekeeping 返回 'housekeeping'，但 reward 逻辑不把它当聊天促销档硬顶），最稳。
  // resolveModelChain 与 smartRegulate 两处共用这一个函数，杜绝三处判定漂移。
  export function promoKindOf(key) {
    const s = String(key || '');
    if (s.startsWith('group:')) return 'group';
    if (s.startsWith('private:')) return 'private';
    if (s.startsWith('internal:')) return 'internal';
    if (s.startsWith('housekeeping:')) return 'housekeeping';
    return '';
  }

  /** 纯函数③：从快照里取最近一次失败时间戳（没有返回 0）。 */
  export function lastBadAtOf(snap) {
    if (!snap || !Array.isArray(snap.events)) return 0;
    let last = 0;
    for (const e of snap.events) {
      if (e && e.kind !== 'ok') last = Math.max(last, Number(e.t || 0));
    }
    return last;
  }

  export function findV2MessageBySeq(st, seq) {
    if (!st || !Number.isSafeInteger(seq)) return null;
    for (const list of [st.unread, st.recentMessages]) {
      const hit = (Array.isArray(list) ? list : []).find((m) => m && m.seq === seq);
      if (hit) return hit;
    }
    return null;
  }

  export function memeExtForMime(mimeType) {
    const m = String(mimeType || '').toLowerCase();
    if (m.includes('gif')) return '.gif';
    if (m.includes('png')) return '.png';
    if (m.includes('webp')) return '.webp';
    return '.jpg';
  }

  export function mediaCacheExt(mimeType) {
    const m = String(mimeType ?? '').toLowerCase();
    if (m.includes('png')) return '.png';
    if (m.includes('webp')) return '.webp';
    if (m.includes('gif')) return '.gif';
    return '.jpg';
  }

  // 2026-12-04 防封：按账号 uid 派生独立设备指纹。
  // 老版三号共用一个固定 device-id，从上游视角就是「一个程序轮换三号」= 反代特征，
  // 正是社区记录的封号诱因（dsh-plugin-lingxi 作者 12-01 因此被封）。
  // 派生规则用 uid 的 FNV-1a：同一号每次稳定（不触发新设备校验），三号三指纹（不像程序轮换）。
  export function lingxiUidOf(cookie) {
    for (const part of String(cookie || '').split(';')) {
      const it = part.trim();
      if (it.startsWith('uid=')) return it.slice(4).trim();
    }
    return '';
  }

  export function lingxiRegion(cookie) {
    for (const part of cookie.split(';')) {
      const it = part.trim();
      if (it.startsWith('copilot_server_branch=')) return it.slice(22);
    }
    return '';
  }

  /** 该"回去说一句"的提示词。刻意不做成长篇：一句顺着问，像人想起件事。 */
  export function buildFollowUpPrompt(key, topicText) {
    const who = venueOf(key).isGroup ? '群里' : '对方';
    const t = String(topicText ?? '').slice(0, 40);
    return `【回去补一句】刚才${who}聊完散场了，你这会儿忽然想起还有件事没问完：「${t}」。`
      + `按你自己的性子发一句——顺着问一句、或者提一句你后来想到的，别解释你为什么现在才想起来，别用「回访」这种词。`
      + `一句就够，长了不像人。`;
  }
