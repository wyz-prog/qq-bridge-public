// bridge-repeat-wake.js —— 从 bridge.js main() 工厂化搬出的 2 个函数（compactRepeatBlocks, evaluateWakeTriggerV2）。
// 依赖全部显式注入，缺一个启动即抛错，不允许静默 undefined。
import crypto from 'node:crypto';
import { log } from './bridge-log.js';
import { rolePointerText } from './bridge-islands-peel-1.js';
import { muteStatusText } from './bridge-pure-utils-more.js';
import { wakeThrottle } from './group-budget.js';
import { isDirectedAtAi } from './bridge-pure-utils.js';
import { hasVoiceSegment } from './bridge-pure-utils-misc.js';

const REQUIRED_DEPS = ["cfg","REPEAT_BLOCK_PATTERNS","REPEAT_TAIL_PATTERNS","readRoleInjectLedger","ROLE_FULL_REFRESH_ROUNDS_DEFAULT","saveRoleInjectLedger","refreshGroupMuteV2","groupBudgetOf","decideWakeV2","fatigueTierV2","peopleEmotion","selfNickname","getState","setState"];

export function createRepeatWake(deps = {}) {
  const missing = REQUIRED_DEPS.filter((k) => !(k in deps));
  if (missing.length) throw new Error(`${missing.join(', ')} 缺失：工厂化模块依赖必须全部注入`);
  const state = { get value() { return deps.getState(); }, set value(v) { deps.setState(v); } };
  const cfg = deps.cfg;
  const REPEAT_BLOCK_PATTERNS = deps.REPEAT_BLOCK_PATTERNS;
  const REPEAT_TAIL_PATTERNS = deps.REPEAT_TAIL_PATTERNS;
  const readRoleInjectLedger = deps.readRoleInjectLedger;
  const ROLE_FULL_REFRESH_ROUNDS_DEFAULT = deps.ROLE_FULL_REFRESH_ROUNDS_DEFAULT;
  const saveRoleInjectLedger = deps.saveRoleInjectLedger;
  const refreshGroupMuteV2 = deps.refreshGroupMuteV2;
  const groupBudgetOf = deps.groupBudgetOf;
  const decideWakeV2 = deps.decideWakeV2;
  const fatigueTierV2 = deps.fatigueTierV2;
  const peopleEmotion = deps.peopleEmotion;
  const selfNickname = deps.selfNickname;

function compactRepeatBlocks(key, promptText) {
    if (!promptText || promptText.length < 2000) return promptText; // 短 prompt 没可省的
    if (cfg?.socialV2?.repeatInjectIncremental === false) return promptText;
    try {
      // 分段单位是「一行【表头】+ 它后面所有不以【开头的行」，而不是空行分段。
      // 起因：实测一整段 1344 字的块（【此刻情绪档】开头）里，后面还挂着【自己人】
      // 【最信得过的人】【和老大的相处基调】【可以撒娇黏人】【分寸线·务必守】……
      // 按空行切永远切不开它们，等于把最大的一块静止条款漏掉了。
      // 用行首【判定既能切开这些，又不会误伤「…把【会话令牌】填进参数」这种行内引用。
      const lines = promptText.split('\n');
      const segs = [];
      let cur = null;
      for (const line of lines) {
        const m = /^【[^】\n]{1,18}】/.exec(line);
        if (m) {
          cur = { head: m[0].slice(1, -1), lines: [line] };
          segs.push(cur);
        } else if (cur) {
          cur.lines.push(line);
        } else {
          cur = { head: '', lines: [line] };
          segs.push(cur); // prompt 开头到第一个表头之间的内容，永不动
        }
      }
      const bk = `blk:${key}`;
      const ledger = readRoleInjectLedger();
      const rec = ledger[bk];
      const sid = String(state.value.sessions?.[key] ?? '');
      const prevSid = String(rec?.sessionId ?? '');
      const maxRounds = Math.max(1, Math.min(60,
        Math.round(Number(cfg?.socialV2?.roleFullRefreshRounds)) || ROLE_FULL_REFRESH_ROUNDS_DEFAULT));
      const prevRound = Number(rec?.round) || 0;
      // 这四个是「整份重发」的触发条件：发出去的条款不能只对得上一半。
      // 单块改动**不再**触发整份重发（见函数顶部注释），由下面按块比对处理。
      let why = '';
      if (!rec) why = '首次';
      else if (prevSid !== sid) why = '会话已更换';
      else if (rec.dirty === true) why = '压缩后重发';
      else if (prevRound >= maxRounds) why = `定期兜底（已省 ${prevRound} 轮）`;
      const prevBlocks = (rec && rec.blocks && typeof rec.blocks === 'object') ? rec.blocks : {};

      const nextBlocks = {};
      const sizeByHead = {};   // 2026-12-08：条款按块记字数，调注入要知道谁在吃
      const droppedHeadings = [];
      const changedHeadings = [];
      let fullChars = 0;
      const kept = [];
      for (const s of segs) {
        const tag = s.head ? `【${s.head}】` : '';
        const whole = !!tag && REPEAT_BLOCK_PATTERNS.some((re) => re.test(tag));
        const tail = !whole && !!tag && s.lines.length > 1 && REPEAT_TAIL_PATTERNS.some((re) => re.test(tag));
        if (!whole && !tail) {
          kept.push(s);
          continue;
        }
        // 摘尾留首：首行是这一轮的活数据（「现在 22:15；最新一条 1s 前」这种），hash 只算后文。
        const body = whole ? s.lines.join('\n') : s.lines.slice(1).join('\n');
        const hash = crypto.createHash('sha1').update(body).digest('hex').slice(0, 16);
        nextBlocks[s.head] = hash;
        sizeByHead[s.head] = body.length;
        fullChars += body.length;
        if (!why && prevBlocks[s.head] === hash) {
          droppedHeadings.push(whole ? s.head : `${s.head}（留首行）`);
          if (tail) kept.push({ head: s.head, lines: [s.lines[0]] });
        } else {
          if (!why) changedHeadings.push(s.head);
          kept.push(s);
        }
      }
      if (!fullChars) return promptText; // 这轮一个静止块都没挂上，无事可做
      // 只记这轮**真的挂上**的块。不能保留缺席块的旧 hash——那样「第 1 轮出现、第 2 轮缺席、
      // 第 3 轮回来且内容没变」会被判成「可省」，而模型其实连着两轮都没见过它。
      // 代价只是条件块回来时多照发一次，换来的是「省掉的每一段都确实在上一轮的上文里」。
      const mergedBlocks = { ...nextBlocks };
      const topSeg = Object.entries(sizeByHead)
        .sort((a, b) => b[1] - a[1]).slice(0, 5)
        .map(([h, n]) => `${h}:${n}`).join('｜');
      const saveLedger = (round) => {
        ledger[bk] = {
          blocks: mergedBlocks, sizes: sizeByHead, round, sessionId: sid || prevSid,
          dirty: false, at: Date.now(), fullChars,
        };
        saveRoleInjectLedger();
      };
      if (!droppedHeadings.length) {
        // 一段都省不了：首次 / 换会话 / 压缩后 / 所有块这轮都被改过。整份照发，并记下新 hash。
        saveLedger(1);
        if (why) log(`[repeat-inject] ${key} 全量条款 ${fullChars} 字（${why}）；最大块 ${topSeg}`);
        else if (changedHeadings.length) {
          log(`[repeat-inject] ${key} 条款有改动（${changedHeadings.join('｜')}），这几段照发`);
        }
        return promptText;
      }
      const rest = kept.map((s) => s.lines.join('\n')).join('\n').replace(/^\n+/, '').replace(/\n{3,}/g, '\n\n');
      // 指针里必须点名"这轮省掉了哪几段"，否则模型看到条款消失会以为规则失效。
      const pointer = rolePointerText()
        + `【本轮省略·上文已完整给过｜共 ${droppedHeadings.length} 段】\n${droppedHeadings.join('｜')}\n`
        + '这些是你自己的规矩，没有失效，只是这一轮不再重复贴；按上文那份原样执行，别因为这里没重复就换一种口气，也别把它们当"读过的文档"来复述。\n\n';
      saveLedger(prevRound + 1);
      const out = pointer + rest;
      log(`[repeat-inject] ${key} 第 ${prevRound + 1} 轮省略 ${droppedHeadings.length} 段静止条款，${promptText.length} → ${out.length} 字（省 ${promptText.length - out.length}）；最大块 ${topSeg}`
        + (changedHeadings.length ? `；另 ${changedHeadings.length} 段有改动已照发` : ''));
      return out;
    } catch (error) {
      // 判定/拼接出问题一律原样返回：少省一次钱，好过她这轮看不见自己的规矩。
      log(`[repeat-inject] 判定失败，原样发送：${error?.message ?? error}`);
      return promptText;
    }
  }

function evaluateWakeTriggerV2(key, st, event, kind, textContent, plainContent, quoteTargetIsSelf) {
    // 2026-12-26：自己的消息不得唤醒自己（治「私聊同一段话连发三遍」）。
    // 现场 private:<qq-id>：14:54:02 / 14:54:09 / 14:54:21 三次「工具统一发送」，
    // recentSelfSent 里 [4][5][6][7] 是同一段话的三个版本（原版 / 换行版 / 拆两半），
    // sendTimes 里同一毫秒出现两条 —— 一个回合刚发完，下一回合又把同样内容发一遍。
    // 链条：她调 send 发出消息 → OneBot 把她自己发出的消息也当入站事件回推 →
    // bridge-incoming-handler 的 fromSelf 只用于 episode 过滤、不拦入站（L211 仅判断
    // 是否写 episode；L241 只过滤空文本）→ 走到这里被 `kind==='private'` 无条件放行 →
    // 唤醒她 → 她在上下文里看到「自己刚说过的话」→ 又说一遍 → 自激。
    // 判据：event.self_id 与 event.user_id 相同即为自己发的。自己发的不唤醒。
    // 群聊不加这条：群聊走 wakeConfig 各触发器，自己发言本来就不该触发，另有一套过滤。
    const fromSelfPrivate = kind === 'private'
      && event?.self_id != null
      && String(event?.user_id ?? '') === String(event.self_id);
    if (fromSelfPrivate) return null;
    if (kind === 'private') return 'private';
    
    // 群聊禁言期间禁止任何唤醒：如果当前处于禁言状态，直接返回 null
    if (kind === 'group') {
      // 先刷新禁言状态（TTL 60s，命中缓存不问网关）。本函数同步返回唤醒判定，
      // 故此处 fire-and-forget：刷新异步进行、失败静默降级（.catch 已兜底），不阻塞后续读 st.mute。
      refreshGroupMuteV2(key).catch(() => null);
      const mute = st.mute && typeof st.mute === 'object' ? st.mute : null;
      const muteText = muteStatusText(mute);
      if (muteText) {
        log(`[reserved2] 跳过唤醒 ${key}：${muteText}`);
        return null;
      }
    }
    
    const tr = st.wakeConfig?.triggers ?? {};
    // 预算档位 → 唤醒打折。**只作用于「偶发参与」类触发**（每条消息 / 随机概率），
    // @、点名、引用、提问、指定成员、拍一拍全部原样放行 —— 那些是别人在找它，
    // 因为省钱而不理人，是比省钱更贵的错。stop 档由 sendWakePromptV2 整体拦，不在这里。
    const throttle = wakeThrottle(groupBudgetOf(key)?.tier);
    // 状态闸门（2026-10-30）：困/烦到不想说话时，跳过不该强行接的唤醒。
    // 拦两类：
    //   ① 偶发参与 —— anyMessage / probability；
    //   ② 泛称点名 —— nameMention / keywords（大肥鱼、鲸鱼、D老师…）。
    //      2026-10-30 用户要求补这一条：群里昵称带「鱼」的人多，"大肥鱼"这类泛称
    //      出现得太频繁，每条都把她拽起来，等于「困了就不说话」这回事并不存在。
    // **@ / 引用 / 手打 @昵称 仍然强行放行**：那是明确的、一次性的指向动作；
    // 提问（question）与指定成员（speakerIds）同样放行 —— 那是真在找她。
    // 判定走按人账本（含整体心情波及），拿不到 QQ 就不拦（宁可多说一句）。
    //
    // 与旧 weakWake 的关键差别：这里返回「是否该闭嘴」，不返回 reason。
    // 因为被拦之后不能直接结束判定 —— 后面还有 question / speakerIds 这类该放行的触发器，
    // 一旦提前 return null，就等于「困了连别人问话都不回」，那过头了。
    let gatedReason = '';
    const gateClosed = (reason) => {
      if (gatedReason) return true; // 本条消息已判定过，不重复计算，也不重复刷日志
      try {
        const qq = String(event?.user_id ?? event?.sender?.user_id ?? '');
        if (!qq) return false; // 拿不到人就不拦
        // directedAtSelf 统一传 false：点名也算「可跳过的弱唤醒」。
        // 若传 true，wakeReluctance 会减 0.18，困倦判定几乎失效，等于没改。
        const rel = peopleEmotion.reluctance({ qq, isGroup: true, directedAtSelf: false });
        if (rel?.reluctant) {
          gatedReason = rel.reason || '情绪低';
          log(`[情绪] ${key} 困/烦到不想接话（${gatedReason}），跳过 ${reason} 唤醒`);
          return true;
        }
      } catch {}
      return false;
    };
    if (tr.anyMessage) {
      const d = decideWakeV2(key, st, event, plainContent, throttle.anyMessageFactor, 'anyMessage');
      if (d.trigger) return gateClosed('anyMessage') ? null : 'anyMessage';
      // 不中不 return：后面还有 @/点名/关键词/提问/语音 这些"有人找它"的触发要判
    }
    if (tr.atMention) {
      const atSelf = Array.isArray(event?.message) && event.message.some((seg) => seg?.type === 'at' && String(seg.data?.qq) === String(event?.self_id ?? ''));
      if (atSelf || quoteTargetIsSelf) return 'atMention';
    }
    if (tr.nameMention && selfNickname) {
      // 用 plainContent（当前消息自己的文字）：textContent 含 `[引用 某人：原文]`，
      // 引用一条恰好提到机器人昵称的旧消息不该算「叫了名字」（那是被动触发的付费回合）。
      const lower = String(plainContent ?? '').toLowerCase();
      const nick = selfNickname.toLowerCase();
      // 手打「@昵称」等同于 @，属强指向，不受状态闸门约束。
      if (lower.includes('@' + nick)) return 'nameMention';
      // 裸昵称（"小吉你在吗"之外还有大量"小吉今天好安静"）算泛称点名，困了可以不理。
      if (lower.includes(nick) && !gateClosed('nameMention')) return 'nameMention';
    }
    if (Array.isArray(tr.keywords) && tr.keywords.length) {
      const lower = String(plainContent ?? '').toLowerCase();
      let hit = '';
      for (const kw of tr.keywords) {
        const kwStr = String(kw ?? '').toLowerCase();
        if (!kwStr) continue;
        // 短英文/数字关键词（如 DS/R1）用词边界匹配，避免 ADS/BDSM/DSL 误触发。
        if (/^[a-z0-9]+$/.test(kwStr) && kwStr.length <= 4) {
          if (new RegExp(`\\b${kwStr}\\b`, 'i').test(lower)) { hit = String(kw); break; }
        } else if (lower.includes(kwStr)) {
          hit = String(kw); break;
        }
      }
      // 关键词点名（大肥鱼 / 鲸鱼 / D老师…）：群里泛称密集，困了不必每次都接。
      // 这里只收集命中再统一判定，避免"命中即返回"绕过闸门。
      if (hit && !gateClosed(`keyword:${hit}`)) return `keyword:${hit}`;
    }
    if (tr.question && isDirectedAtAi(plainContent)) return 'question';
    if (Array.isArray(tr.speakerIds) && tr.speakerIds.length) {
      const speakerId = String(event?.user_id ?? event?.sender?.user_id ?? '');
      if (speakerId && tr.speakerIds.some((id) => String(id) === speakerId)) {
        const senderLabel = event?.sender?.card || event?.sender?.nickname || speakerId;
        return `speaker:${senderLabel}`;
      }
    }
    // 语音（2026-10-31）：有人发语音 = 有人特地开口说了话，是「偶发参与」里信号最强的一种
    // ——比随机冒泡（probability）明确得多，所以排在概率之前。
    // 老毛病的根子：语音一直只能靠「文字消息顺带唤醒」——它自己不产生任何唤醒原因，
    // 于是群里发语音时她常常整条漏掉（老大原话：「语音不会主动触发唤醒」）。
    // 判定只看段类型（见 hasVoiceSegment），转写失败不影响「有人在说话」这个事实。
    // 仍受状态闸门约束（困/烦的时候可以不接），也仍走批量窗口合并，不会一条语音一轮。
    if (tr.voice !== false && hasVoiceSegment(event)) {
      return gateClosed('voice') ? null : 'voice';
    }
    if (Number(tr.probability) > 0) {
      // 疲惫分级（2026-12-04）：打盹档把偶发参与压到 0.2 倍、轻度 0.7 倍；
      // @/点名/提问/拍一拍/语音这些明确找她的触发不受影响。
      const pScale = fatigueTierV2(key, st).prob;
      const d = decideWakeV2(key, st, event, plainContent, Number(tr.probability) * throttle.probabilityFactor * pScale, 'probability');
      if (d.trigger) return gateClosed('probability') ? null : 'probability';
    }
    return null;
  }

  return { compactRepeatBlocks, evaluateWakeTriggerV2 };
}
