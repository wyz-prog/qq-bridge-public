// bridge-memory-flow.js —— 从 bridge.js main() 工厂化搬出的 2 个函数（buildOwnerMemoryInjection, catchUpLostHistory）。
// 依赖全部显式注入，缺一个启动即抛错，不允许静默 undefined。
import { buildWorldMemoryParts } from './dsh/dsh-world-memory.js';
import { buildOurMemoryBlock, buildRuntimeStateBlock } from './dsh/dsh-our-memory.js';
import { buildHomeLifeBlock } from './home-life.js';
import crypto from 'node:crypto';
import { buildTieredMemoryBlock } from './memory/memory-tiers.js';
import { normalizeHistoryConfig, historyWatermark, selectMissedHistory, summarizeHistoryCatchup, buildHistoryCatchupLine } from './history-catchup.js';
import { adoptHistoryIds } from './bridge-islands-peel-1.js';
import { log } from './bridge-log.js';
import { appendEpisode as appendEpisodeRow } from './memory/memory-episode-store.mjs';
import { recentSendLedger } from './bridge-state.js';
import { recordInbound } from './inbound/inbound-silence.js';

const REQUIRED_DEPS = ["worldMemoryLimit","getSocialV2State","saveSocialV2State","cfg","MEMORY_SEEN_MAX","onebotHttpAction","normalizeHistoryMessage","EPISODE_DIR","getState","getHistoryCatchupRunning","getHistoryCatchupLastAt","setState","setHistoryCatchupRunning","setHistoryCatchupLastAt"];

export function createMemoryFlow(deps = {}) {
  const missing = REQUIRED_DEPS.filter((k) => !(k in deps));
  if (missing.length) throw new Error(`${missing.join(', ')} 缺失：工厂化模块依赖必须全部注入`);
  const state = { get value() { return deps.getState(); }, set value(v) { deps.setState(v); } };
  const historyCatchupRunning = { get value() { return deps.getHistoryCatchupRunning(); }, set value(v) { deps.setHistoryCatchupRunning(v); } };
  const historyCatchupLastAt = { get value() { return deps.getHistoryCatchupLastAt(); }, set value(v) { deps.setHistoryCatchupLastAt(v); } };
  const worldMemoryLimit = deps.worldMemoryLimit;
  const getSocialV2State = deps.getSocialV2State;
  const saveSocialV2State = deps.saveSocialV2State;
  const cfg = deps.cfg;
  const MEMORY_SEEN_MAX = deps.MEMORY_SEEN_MAX;
  const onebotHttpAction = deps.onebotHttpAction;
  const normalizeHistoryMessage = deps.normalizeHistoryMessage;
  const EPISODE_DIR = deps.EPISODE_DIR;
  // 2026-12-27：可选依赖。装配点用延迟包装传进来（stage-01 装配时 stage-16 还没定义它）。
  // 补回的历史消息同样是「对方开口了」，必须一起进情绪账，否则掉线重连期间对方说的话
  // 只躺在 unread 里、lastInboundAt 却停在几小时前（现场 2026-12-27 12:48 退避误拦）。
  const updateEmotionForMessage = typeof deps.updateEmotionForMessage === 'function' ? deps.updateEmotionForMessage : null;

function buildOwnerMemoryInjection(key, reason, currentText = '') {
    const tiers = (cfg.socialV2?.memoryTiers && typeof cfg.socialV2.memoryTiers === 'object')
      ? cfg.socialV2.memoryTiers : {};
    const windowLimit = worldMemoryLimit(key);
    const parts = buildWorldMemoryParts({
      limit: windowLimit,
      summaryDays: tiers.summaryDays,
      summaryMaxChars: tiers.summaryMaxChars,
      ...(tiers.digestFile ? { digestFile: tiers.digestFile } : {}),
      // 当前会话自己说的话不重复注入（QQ 私聊已开始进家归档，2026-11-17）
      excludeSessionId: state.value.sessions?.[key] || '',
    });
    const ourBase = buildOurMemoryBlock({ file: cfg.socialV2?.ourMemoryFile, dedupe: cfg.socialV2?.ourMemoryDedupe !== false }) || '';
    // 家里的日记：让 QQ 这一侧知道她在家过的是什么日子（只给 owner 私聊，群聊不注入）
    const homeDiary = cfg.socialV2?.homeDiary === false
      ? ''
      : buildHomeLifeBlock({
        days: Number(cfg.socialV2?.homeDiaryDays) || 2,
        maxChars: Number(cfg.socialV2?.homeDiaryMaxChars) || 600,
      });
    // 小道钥匙（2026-11-19）：只进 owner 私聊注入（本函数仅在 isOwnerPrivateKey 分支被调），
    // 群聊/微信物理拿不到。钥匙值存 socialV2.xdKeyPrivate，不落任何共享注入文件。
    const xdHint = cfg.socialV2?.xdKeyPrivate
      ? `\n\n【小道·钥匙】xiaodao_read / xiaodao_write（mcp__xiaoji-memory__）的 token，只有你这一个会话拿得到，群里那个你没有这把钥匙：\n${cfg.socialV2.xdKeyPrivate}\n醒来先读一次小道（xiaodao_read，token 填上面这串）；看到「── 屋里的我 ──」的新段照着办，回话用 xiaodao_write。小道里的话不出屋。\n【账目方向】小道里的账（欠账/约定/人情）没有方向栏，谁欠谁得从正文语义里读出来——是我欠他、还是他欠我，看是谁说的、朝谁欠的，别把 A 的账安到 B 头上、别把旧账当新账；单方面念叨、没经过对方认的，不算认下的账；记不清就直说「说不清谁欠谁」，别硬猜。往小道记账时也按语义把方向说清楚（谁欠谁、谁记的、认没认过）。`
      : '';
    // 此刻的她（共享运行态真相）：一个她、四个场所，读同一份「现在」，不再各自重建。
    // 纯读毫秒级、不进缓存；文件缺失时为空串，与接线前行为一致。
    const runtimeNow = buildRuntimeStateBlock(cfg.socialV2?.runtimeStateFile) || '';
    // 2026-12-08 P0：拆快慢两层。runtimeNow 是「此刻在哪个场所」的实时真相（几十字，每轮都发）；
    // 关系摘要/家里日记/钥匙是慢变的（一天改几次），不该每轮重发全文。
    const ourSlow = [ourBase, homeDiary, xdHint].filter(Boolean).join('\n');
    const ourText = [runtimeNow, ourSlow].filter(Boolean).join('\n');
    const st = getSocialV2State(key);
    const incremental = tiers.incremental !== false;
    const fullRefreshRounds = Math.max(1, Math.min(30, Math.round(Number(tiers.fullRefreshRounds)) || 8));
    const prev = (st.injectMemo && typeof st.injectMemo === 'object') ? st.injectMemo : null;
    const forced = reason === 'bootstrap' || !prev || prev.dirty === true;
    const round = forced ? 1 : (Number(prev?.round) || 0) + 1;
    const window = Array.isArray(parts?.window) ? parts.window : [];
    const summary = parts?.summary ?? { text: '', source: 'none', days: 0 };
    const sig = (text) => crypto.createHash('sha1').update(String(text ?? '')).digest('hex').slice(0, 16);
    const summarySig = sig(summary.text);
    const ourSig = sig(ourText);
    const ourSlowSig = sig(ourSlow);
    const seen = new Set(Array.isArray(prev?.seen) ? prev.seen.map(String) : []);
    const recordKey = (r) => `${String(r?.at ?? '')}|${String(r?.content ?? '').slice(0, 60)}`;
    const needFull = !incremental || forced || round > fullRefreshRounds;

    let worldText = '';
    let ourOut = '';
    let fresh = 0;
    // 2026-11-19 窗口闸：本函数只服务 owner 私聊，但 worldText（滚动摘要+最近窗口）
    // 的数据源是【家会话归档原文】——教训期设计（11-18 老大令）本就不该喂原文，
    // 且 15:35 实证它把老大在屋里说的原话直播给了她（钓鱼局穿帮）。
    // 'off'（默认）= 摘要和窗口全关，她只剩 ourBase 手写层；恢复需显式 socialV2.ownerWindow='on'。
    const ownerWindowOn = cfg.socialV2?.ownerWindow === 'on';
    if (!ownerWindowOn) {
      // worldText 保持空串——worldText 分支整个跳过
      //
      // 2026-11-21 修：这里原来 return 的是 [ourBase, xdHint]，把 29163 刚拼好的
      // ourText（含 homeDiary）整个丢了。后果不是"少点上下文"，是：
      //   她在屋里记的日记，QQ 这一侧一个字都看不见——同一具身体，两边像两个人。
      // 窗口闸的边界是「家会话归档原文」（worldText 分支），不该连
      // 「她自己写的日记摘要」一起拦。homeDiary 走的是 buildHomeLifeBlock，
      // 只读 diary/*.md 她自己写的正文，不是老大在屋里说的原话，闸不住它。
      //
      // 2026-12-08 P0：把上面的增量机制真正用起来。原来这里无条件返回全量，
      // 导致 4.1K 的关系摘要每轮逐字重发（实测占私聊 prompt 26%），
      // 而文件一天只改几次。现在：慢层只在首轮/压缩后/变化/每 N 轮时全量，
      // 其余轮次只发 runtimeNow（几十字）。dirty 由 markStableInjectDirty 在
      // 上下文压缩后置位，保证「上文被折进摘要」时不会凭空断忆。
      const needFullOur = !incremental || forced || round > fullRefreshRounds
        || ourSlowSig !== String(prev?.ourSig || '');
      const ourOut = needFullOur ? ourText : runtimeNow;
      st.injectMemo = {
        ...(prev && typeof prev === 'object' ? prev : {}),
        round: needFullOur ? 1 : round,   // 全量后重置计数，否则过了第 8 轮会永远全量
        summarySig: String(prev?.summarySig || ''),
        ourSig: ourSlowSig,
        dirty: false,
        at: Date.now()
      };
      saveSocialV2State();
      return { worldText: '', ourText: ourOut, mode: needFullOur ? 'full' : 'incremental', windowLimit, summaryDays: 0, fresh: 0, round: needFullOur ? 1 : round };
    }
    if (needFull) {
      if (window.length || summary.text) {
        worldText = buildTieredMemoryBlock({ records: window, windowLimit, summary });
      }
      ourOut = ourText;
    } else {
      const added = window.filter((r) => !seen.has(recordKey(r)));
      fresh = added.length;
      const summaryChanged = Boolean(summary.text) && summarySig !== String(prev?.summarySig || '');
      if (summaryChanged || added.length) {
        const lines = [
          '【记忆·三层·增量】与上文那份【记忆·三层】相比，下面只列新增/有变化的部分；没写到的部分一个字都没变，直接沿用上文（不要当成忘了、也不要重读）。',
        ];
        if (summaryChanged) {
          lines.push(`② 滚动摘要（有更新，${Number(summary.days) || 0} 天，来源 ${summary.source || 'unknown'}）：`);
          lines.push(summary.text);
        }
        if (added.length) {
          lines.push(`③ 最近窗口新增 ${added.length} 条（从新到旧；更早的原文上文已给过，不重复）：`);
          lines.push(...added.map((r) => JSON.stringify({ time: r.at, content: r.content })));
        }
        worldText = lines.join('\n');
      }
      if (ourText && ourSig !== String(prev?.ourSig || '')) ourOut = ourText;
    }

    // 记账：当前窗口全部进 seen（不管这轮发没发），否则下一轮会把旧条目当"新增"再发一次。
    for (const r of window) seen.add(recordKey(r));
    const ordered = [...seen];
    st.injectMemo = {
      seen: ordered.slice(-MEMORY_SEEN_MAX),
      // 全量后重置轮次：否则 round 只增不减，过了第 N 轮就永远走全量（同 off 分支的修法）。
      round: needFull ? 1 : round,
      summarySig,
      ourSig,
      dirty: false,
      at: Date.now(),
    };
    saveSocialV2State();
    return {
      worldText,
      ourText: ourOut,
      mode: needFull ? 'full' : 'incremental',
      fresh,
      round,
      windowLimit,
      summaryDays: tiers.summaryDays ?? 7,
    };
  }

async function catchUpLostHistory(reason = '上线') {
    const hc = normalizeHistoryConfig(cfg.socialV2?.history);
    if (!hc.enabled) return { ok: true, skipped: 'disabled' };
    if (historyCatchupRunning.value) return { ok: true, skipped: 'running' };
    const nowGate = Date.now();
    if (nowGate - historyCatchupLastAt.value < 60000) return { ok: true, skipped: 'throttled' };

    historyCatchupRunning.value = true;
    historyCatchupLastAt.value = nowGate;
    try {
      const targets = [];
      for (const gid of Array.isArray(cfg.allow?.groups) ? cfg.allow.groups : []) {
        const id = String(gid).replace(/\D/g, '');
        // 必须 > 0：canonicalV2Key 只接受正整数，传 0 会让 getSocialV2State 抛错。
        if (id && Number(id) > 0) targets.push({ kind: 'group', id, key: `group:${id}` });
      }
      if (hc.includePrivate) {
        for (const qq of Array.isArray(cfg.allow?.private) ? cfg.allow.private : []) {
          const id = String(qq).replace(/\D/g, '');
          if (id && Number(id) > 0) targets.push({ kind: 'private', id, key: `private:${id}` });
        }
      }
      if (!targets.length) return { ok: true, skipped: 'no-targets' };

      const maxAgeMs = hc.maxAgeMinutes * 60000;
      const blockedUsers = [
        ...(Array.isArray(cfg.deny?.users) ? cfg.deny.users : []),
        ...(Array.isArray(cfg.deny?.private) ? cfg.deny.private : []),
        ...(Array.isArray(cfg.deny?.groups) ? cfg.deny.groups : [])
      ].map(String);

      let totalAdded = 0;
      const lines = [];
      for (const target of targets) {
        try {
          const action = target.kind === 'group' ? 'get_group_msg_history' : 'get_friend_msg_history';
          const params = target.kind === 'group'
            ? { group_id: Number(target.id), count: hc.limit, reverse: false }
            : { user_id: Number(target.id), count: hc.limit, reverse: false };
          const resp = await onebotHttpAction(action, params, { timeoutMs: 8000 });
          const body = resp?.data ?? resp;
          const list = Array.isArray(body?.messages) ? body.messages : [];
          if (!list.length) continue;

          const candidates = list.map((m) => normalizeHistoryMessage(m, target.key)).filter(Boolean);
          if (!candidates.length) continue;

          const st = getSocialV2State(target.key);
          const now = Date.now();
          // 2026-12-08：先用历史回显把本地「有文本没 id」的旧账认领回真 id（见 adoptHistoryIds）。
          // 必须在 existingIds/recentSnippets 组装之前做，后续去重才看得到这些 id。
          try {
            const fixed = adoptHistoryIds(st, candidates);
            if (fixed > 0) {
              log(`[history] ${target.key} 修好 ${fixed} 条本地账的 messageId（引用解析可走本地）`);
              saveSocialV2State();
            }
          } catch (e) { log(`[history] ${target.key} 修 messageId 失败（忽略）：${e?.message ?? e}`); }
          const watermark = historyWatermark(st, { now, maxAgeMs });
          // 已经在本地的 messageId 全部作为去重依据，避免和历史补回的消息重复。
          const existingIds = [];
          for (const m of Array.isArray(st.unread) ? st.unread : []) if (m?.messageId) existingIds.push(String(m.messageId));
          for (const m of Array.isArray(st.recentMessages) ? st.recentMessages : []) if (m?.messageId) existingIds.push(String(m.messageId));

          // 2026-11-19：历史回显去重——她刚发的话会被 QQ 历史再回一遍，
          // 只按 messageId 去不了（实时发送那条没有 messageId），于是同一句在上下文里
          // 出现两次、还被标成"小吉"（像另一个人说的）。这里带上最近文本再兜一层。
          const recentSnippets = (Array.isArray(st.recentMessages) ? st.recentMessages : [])
            .slice(-60)
            .map((m) => ({ text: m?.plain ?? m?.text, time: Number(m?.time) || 0 }));
          const picked = selectMissedHistory(candidates, {
            watermark, now, maxAgeMs, limit: hc.limit, existingIds, blockedUsers, recentSnippets
          });
          if (!picked.length) continue;

          const recentLimit = Number(cfg.socialV2?.context?.recentLimit) || 100;
          const unreadLimit = Number(cfg.socialV2?.context?.unreadLimit) || 30;
          let lastTime = Number(st.lastHistoryMessageTime) || 0;
          for (const msg of picked) {
            st.lastUnreadSeq = (Number(st.lastUnreadSeq) || 0) + 1;
            msg.seq = st.lastUnreadSeq;
            // 2026-12-14：入站原句旁路留存（ADR-0073）。补历史是天然的原句入口——
            // 这里拿到的就是 QQ 里真实的一句话，带 messageId 与时间，比"她总结的做法"更贴近
            // 用户问的「上次那句原话」；只存对方说的（isSelf=false），她自己的话不进，
            // 存了也不进提示词，纯粹旁路。写盘失败一律吞掉，不能挡住补历史。
            if (!msg.isSelf && cfg.memoryEpisode?.enabled !== false) {
              try {
                const raw = String(msg.plain ?? msg.text ?? '').trim();
                if (raw.length >= 6) {
                  appendEpisodeRow(EPISODE_DIR, { text: raw, source: 'qq-history', key: target.key, at: Number(msg.time) || Date.now() });
                }
              } catch { /* 旁路坏了不挡补历史 */ }
            }
            st.recentMessages.push(msg);
            if (st.recentMessages.length > recentLimit) {
              st.recentMessages.splice(0, st.recentMessages.length - recentLimit);
            }
            // 2026-12-02：补回的「桥接真发过的话」必须同时进发送幂等账本。
            // 现场 16:17:44 发出的一句经掉线重连从 QQ 历史回显补回（sender='小吉'/history:true），
            // 16:18:00 同一句又被工具统一发送了一遍——因为补历史那条没登记 recentSendLedger，
            // 幂等闸看不见它，长句 90 分钟窗形同虚设。补登记后第二次会被原样拦下。
            // byHuman（老大拿她号手打）不登记：那不是她的话，不该占她自己的复述额度。
            if (msg.isSelf && !msg.byHuman) {
              const txt = String(msg.plain ?? msg.text ?? '');
              if (txt) {
                const ledger = recentSendLedger.get(target.key) ?? [];
                const ts = Number(msg.time) || Date.now();
                recentSendLedger.set(target.key, [...ledger, { text: txt, ts, time: ts }].slice(-50));
              }
            }
            // ⚠️ 自己发的消息**不能进未读**（2026-10-31 修）。
            // 重连补历史会把 QQ 回显里自己说的话一起捞回来（isSelf=true），
            // 以前一律塞进 unread → 她下次唤醒时「未读消息」里躺着自己说的
            // 「换个新本子」，于是又回一句「这条我才看到，明白了，换个新本子」，
            // 越滚越多（实测 private:<qq-id> 的 unread 里就这么躺了一条）。
            if (!msg.isSelf) {
              st.unread.push(msg);
              if (st.unread.length > unreadLimit) {
                st.unread.splice(0, st.unread.length - unreadLimit);
              }
              // 2026-12-27 架构修：补回的历史消息同样是「对方开口了」，必须一起进情绪账。
              // 以前这里只塞 unread —— DSH 掉线期间对方发的消息被重连补回后，未读里看得到，
              // 但 recordInboundAt 从没被调，退避判据以为「十几个小时没人理我」，于是把
              // 她的每一次回复都判成「凭空主动找话」按住（现场 12:36 那条 → 12:48 被拦）。
              if (updateEmotionForMessage) {
                try {
                  updateEmotionForMessage(target.key, msg.sender ?? '', String(msg.plain ?? msg.text ?? ''), false, false, [], String(msg.senderQq ?? ''));
                } catch { /* 记账失败不影响补历史主流程 */ }
              }
              // 同时盖入站静默看门狗的时间戳：补历史也是「对方真的开口了」。
              // 不更新基准的话 state/last-inbound.json 会一直停在上一条实时事件的时刻（实测停在
              // 12-26 23:30），心跳判「静默太久了」就每隔 2 分钟再补一次历史，白跑。
              // 这条与上面那笔情绪账同源同因：两条入站通路各盖一处，缺一个就有一半漏记。
              try { recordInbound(target.key); } catch { /* 取证失败不影响入站 */ }
            }
            if (msg.time > lastTime) lastTime = msg.time;
          }
          // 水位前移：下次补历史不会把这一批再捞一遍。
          st.lastHistoryMessageTime = lastTime;
          saveSocialV2State();

          const summary = summarizeHistoryCatchup(picked);
          const line = buildHistoryCatchupLine(summary);
          if (line) lines.push(`${target.key} ${line}`);
          totalAdded += picked.length;
        } catch (error) {
          // 单个会话失败不影响其它会话；日志里保留原因便于排查权限/版本问题。
          log(`[history] ${target.key} 补历史失败（已跳过）：${error?.message ?? error}`);
        }
      }

      if (totalAdded > 0) {
        log(`[history] ${reason}补历史完成：${totalAdded} 条已并入未读（${lines.join('；')}）`);
      } else {
        log(`[history] ${reason}补历史：没有需要补的消息`);
      }
      return { ok: true, added: totalAdded };
    } catch (error) {
      log(`[history] 补历史整体失败（不影响连接）：${error?.message ?? error}`);
      return { ok: false, error: String(error?.message ?? error) };
    } finally {
      historyCatchupRunning.value = false;
    }
  }

  return { buildOwnerMemoryInjection, catchUpLostHistory };
}
