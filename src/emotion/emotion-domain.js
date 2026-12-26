// 精简批次 C-2：情绪域，从 bridge.js 逐字节抽取（createEmotionDomain 工厂）。
// 依赖全部显式注入；主体由 scripts/slim-extract-emotion.mjs 生成，手改请同步更新指纹判据。
import { visibleTraitTexts } from '../impression-trait.js';

export function createEmotionDomain(deps) {
  const {
    ABANDON_HINTS, ABANDON_HINTS_LIGHT, CIRCLE, FAREWELL_HINT, ROOT, STATE_DIR, allowsWarmth, applyEmotionEvents, bondStageStore, buildAppraisalHint, buildCircleLine, buildEmotionPrompt, buildIntimacyToneLine, buildOrganicLines, buildOwnerBondLine, buildRelationStanceLine, cfg, circleOf, clearRupture, comfortSampleLine, comfortTail, decideAbandonStance, detectAbandon, detectFarewell, detectTone, emotionKeyOf, emotionShadow, emotionStore, evaluateInterrupt, fs, getSocialV2State, intimacyCurrentOfV2, intimacyDetailOfV2, isOwnerPrivateKey, isSoftSignal, kickMindWebSearch, loadConfig, log, mindStore, noteRupture, outreachNoteFor, path, peopleEmotion, pickFormRule, pickSceneHints, pushAutonomousEvent, readFocus, readRupture, relationshipDynamicsBlock, relationshipFor, resolveAffinityConfig, resolveAppraisalConfig, resolveDispositionConfig, resolveEmotionConfig, resolveIntimacyEmotionConfig, resolveMindConfig, resolveNegativeBondStage, resolveOwnerBondConfig, ruptureTail, social, socialV2, stageGateOpen, stageInstruction, stanceOf, tenderizeCfg, tierInstruction, tierStore, tierVerifier,
  } = deps;

function updateEmotionForMessage(key, sender, text, isOwner, quoteTargetIsSelf, media = [], senderQq = '') {
    try {
      // 心念层先记账：它有自己的开关，不能被 emotion.enabled 挡住（关掉情绪不该连念头一起关）。
      try {
        mindStore.observe(key, {
          mcfg: resolveMindConfig(cfg),
          role: 'in',
          text: String(text || ''),
          isOwner: !!isOwner,
          isGroup: String(key || '').startsWith('group:')
        });
      } catch (e) {
        log(`[心念] 记账失败：${e?.message ?? e}`);
      }
      // 主动联网求知：心念层挑出一个「值得自己查」的未解之谜，异步去 web 上找答案。
      // 只走私聊（群里太杂，给群词查资料既费钱又没意义）；异步、尽力而为，失败静默降级，
      // 绝不阻塞消息流，也不抛错连累情绪记账。
      // 主动联网求知：心念层挑出一个「值得自己查」的未解之谜，异步去 web 上找答案。
      // 入站与主动巡检共用 kickMindWebSearch（2026-11-27），不各写一套。
      kickMindWebSearch(key, '入站');
      const ecfg = resolveEmotionConfig(cfg);
      if (!ecfg.enabled) return;
      const isGroup = String(key || '').startsWith('group:');
      const body = String(text || '');
      // 群聊指向判定：引用她的消息，或正文直接叫了她的名字/昵称。
      // 不用裸「你」——群里每句话都有「你」，会把所有攻击都算到她头上。
      const directedAtSelf = !!quoteTargetIsSelf
        || /小吉|小鲸鱼|大肥鱼|鲸鱼|D老师|d老师|D指导|d指导|DeepSeek/i.test(body);
      // 图片/语音本身读不到文字，但发图给她是一种互动，记一点亲近（很轻）。
      const hasMedia = Array.isArray(media) && media.length > 0;

      // 情境归因（2026-11-19）：取她本会话「上一条自己说的话」，交给情绪层判
      // 「这句气话是不是她先惹出来的」。取不到就传空 → 情绪层照原逻辑记账，零副作用。
      // 不调 getSocialV2State（会给一代会话凭空建状态），直接只读已存在的会话。
      // 21:50 修两个缺口：①一代出站没有 isSelf，兼容 sender==='我'；
      // ②数「她说完之后对方还插过几条话」——中间隔了好几轮就不是针对她那句的反应。
      let selfPrevText = '';
      let selfPrevAt = 0;
      let selfPrevTone = '';
      let msgsAfterSelf = 0;
      try {
        const stV2 = socialV2.conversations.get(key);
        const convMsgs = (stV2 && Array.isArray(stV2.recentMessages) && stV2.recentMessages.length)
          ? stV2.recentMessages
          : (social.recentMessages.get(key) ?? []);
        // 修复 2026-12-10：原写 Number(at) || Number(now) || Date.now()，但本函数作用域
        // 既没有 at 也没有 now，第一行就抛 ReferenceError，被外层空 catch 吞掉，
        // 导致 selfPrevText / msgsAfterSelf 等归因结果永远为空、这段逻辑从未真正执行。
        // 与 11-21 性情沉淀处同类修复保持同源语义：直接用 Date.now()。
        const curAt = Date.now();
        for (let i = convMsgs.length - 1; i >= 0; i -= 1) {
          const m = convMsgs[i];
          if (!m) continue;
          const mt = Number(m.time ?? m.at ?? 0) || 0;
          // 当前这条（或同一批到达的）不算「她说完后对方插话」
          if (mt >= curAt - 1000) continue;
          if (m.isSelf || m.sender === '我') {
            selfPrevText = String(m.plain ?? m.text ?? '');
            selfPrevAt = mt;
            break;
          }
          if (msgsAfterSelf < 5) msgsAfterSelf += 1;
        }
        if (selfPrevText) selfPrevTone = detectTone(selfPrevText)?.tag || '';
      } catch { /* 归因拿不到就先不判，不影响记账 */ }

      // 2026-11-19 老大定：「他说不要你了」的反应跟关系走（亲人舍不得 / 朋友挽留 / 陌生人无所谓 / 负面拉开）。
      // 群里只认点名冲她说的，否则「你走吧」说给别人也会被她当成被抛弃。
      // 2026-11-20：与提示词侧统一走 detectAbandon()。两处必须同源——只改注入不改记账，
      // 会出现「她嘴上被提醒了要难过、情绪数值却一点没跌」，那就是两套口径。
      let abandonStance = '';
      let abandonScore = null;
      try {
        if (detectAbandon(body).hit && (!isGroup || directedAtSelf)) {
          const acfgAb = resolveAffinityConfig(cfg);
          if (acfgAb.enabled && sender) abandonScore = relationshipFor(key, String(sender)).score;
          abandonStance = decideAbandonStance({ isOwner, affinityScore: abandonScore, cfg: acfgAb });
        }
      } catch { /* 关系分拿不到就按中间档 */ }

      // 旧账本（按会话）：控制台端点还读它，过渡期保留。
      const result = emotionStore.applyMessage(emotionKeyOf(key), {
        sender,
        text: hasMedia && !body ? '发来一张图' : body,
        isOwner,
        isGroup,
        directedAtSelf,
        selfPrevText,
        selfPrevAt,
        selfPrevTone,
        msgsAfterSelf,
        abandonStance
      }, ecfg);
      if (result.applied.length) {
        const summary = result.applied
          .map((a) => `${a.event}(${Object.entries(a.delta).map(([k, v]) => `${k}${v > 0 ? '+' : ''}${v}`).join(',')})`)
          .join(' ');
        // 2026-11-22 根修（「查不清哪句话惹的」）：原来这行只记「谁、什么事件、加了多少」，
        // 唯独**不记原话**。结果 6 次 hurt_owner 全部查不出触发源——日志里只有
        // 「被『梧桐片月』说了，有点委屈」，拿原话回来逐条重放却一个都命不中，
        // 只能靠猜（怀疑过群消息串台、怀疑过旧消息、怀疑过 directedAtSelf）。
        // 记账是「她对这句话的反应」，原话就是唯一的证物；没有它，任何情绪事故都只能定位到
        // 「某天某点她难过了」，永远到不了「因为哪句话」。
        // 只截 40 字：够定位，不会把整段聊天倒进日志（这行是高频写的）。
        const snip = String(body || '').replace(/\s+/g, ' ').slice(0, 40);
        log(`[情绪] ${key} 「${sender}」${summary} → ${emotionStore.snapshot(emotionKeyOf(key), ecfg).label}${snip ? `｜原话：${snip}` : ''}`);
      }

      // 被主动找了：重置该会话「连续主动发没回音」的计数，孤独回落、安心略升。
      // 放在入站记账之后——对方刚发消息说明理她了，绝不能算成「她又主动找了一次」。
      try {
        emotionStore.recordInboundAt(key);
      } catch (err) {
        log("[情绪] 入站回暖记账失败：" + String(err && err.message ? err.message : err));
      }

      // 2026-12-08 事件驱动：有人说话就往自主事件队列放一条（30 秒内同类自动合并）。
      // 调度器最多 15 秒内被唤醒，去看「她想不想借这会儿做点什么」；
      // 没人说话时它不轮询、不烧模型——这就是「她自己的节奏」，不是我们的节拍。
      try {
        pushAutonomousEvent({
          root: ROOT, at: Date.now(),
          kind: isGroup ? 'group-message' : 'direct-message',
          // 2026-12-11 意图过滤：带上定向标记，群里真@她才值得唤醒；
          // 别人闲聊只记账不叫醒（每次唤醒烧一次模型问"做不做"）。
          detail: { owner: !!isOwner, directed: !!directedAtSelf }
        });
      } catch { /* 事件队列写失败不影响主链路 */ }

      // 2026-12-09 注意力裁决（观察期）：只算「该不该现在理」并记账，不改回不回。
      // 观察满一天后再放开执行：ask 的比例、她自己想不理谁的分布，先看数据。
      try {
        const acfg = loadConfig() ?? {};
        const fk = readFocus({ root: ROOT, cfg: acfg });
        const jd = evaluateInterrupt({
          focus: fk,
          kind: isGroup ? 'group' : 'private',
          owner: !!isOwner,
          directed: !!directedAtSelf,
          cfg: acfg,
          at: Date.now()
        });
        fs.appendFileSync(
          path.join(ROOT, 'state', 'autonomous', 'attention-shadow.jsonl'),
          JSON.stringify({
            at: Date.now(), kind: isGroup ? 'group' : 'private', owner: !!isOwner,
            directed: !!directedAtSelf, decision: jd.decision, reason: jd.reason,
            focus: fk?.activity || '', focusCost: fk?.cost ?? null,
            len: String(body || '').length
          }) + '\n'
        );
      } catch { /* 注意力记账失败绝不影响回消息 */ }

      // 新账本（按人）：群聊里 A 的情绪不再算到 B 头上，另漏一部分进整体心情。
      // 拿不到 QQ 时跳过（旧账本已经记过，不重复猜人）。
      if (senderQq) {
        const pr = peopleEmotion.recordInbound({
          qq: senderQq,
          name: sender,
          conv: key,
          text: body,
          isOwner,
          isGroup,
          directedAtSelf,
          hasMedia,
          selfPrevText,
          selfPrevAt,
          selfPrevTone,
          msgsAfterSelf,
          abandonStance
        });
        if (pr.applied.length) {
          const summary = pr.applied
            .map((a) => `${a.type}(${Object.entries(a.delta).map(([k, v]) => `${k}${v > 0 ? '+' : ''}${v}`).join(',')})`)
            .join(' ');
          log(`[情绪·人] ${key} 「${sender}」#${senderQq} ${summary}`);
        }
        // 情绪事件语义影子（2026-11-27）：只记录不改账。
        // 词表判了什么、带上下文交给 qwen-plus 复核后判了什么、差在哪 →
        // state/emotion-semantic-shadow.jsonl。fire-and-forget，外部抖动一律吞掉。
        try {
          const convNow = socialV2.conversations.get(key) || null;
          const recentNow = (convNow && Array.isArray(convNow.recentMessages) && convNow.recentMessages.length)
            ? convNow.recentMessages
            : (social.recentMessages.get(key) ?? []);
          const prevNow = recentNow
            .filter((m) => m && !m.isSelf && String(m.sender ?? '') !== '我')
            .slice(-2)
            .map((m) => ({ text: String(m.plain ?? m.text ?? '') }));
          // 独立判定的参照系（2026-12-11）：她对这个人本来是什么态度、此刻的底色是什么。
          // 只喂给 independent 分支（词表没命中的抽样），vet 分支一字不动——账本不受影响。
          const normLine = (() => {
            try {
              // 第一优先是「她对这个人的印象」——Regan 情绪回路里的 norm 就长这样，
              // 是攒出来的常规，不是一个亲密度分数。social-v2 的 memberImpressions.traits 正是它。
              // C10：traits 已是 { text, evidence, at, conf }，这里只取可注入（conf≥2）的第一条文本。
              const trait = visibleTraitTexts(convNow?.memberImpressions?.[sender]?.traits)[0] || '';
              const rel = isOwner ? '他是老大，你最亲近、最在意的人' : '';
              const pEmo = pr?.person?.emotions || {};
              const aff = Number(pEmo.affection);
              const warmth = !Number.isFinite(aff) ? '跟他还不算熟'
                : aff >= 78 ? '跟他很熟，说话直来直去'
                  : aff >= 55 ? '跟他算熟，能放开一点'
                    : aff >= 35 ? '跟他一般，还端着'
                      : '跟他不太熟，有点防着';
              const mEmo = pr?.mood?.emotions || {};
              const sad = Number(mEmo.sadness ?? 0) + Number(mEmo.disappointed ?? 0) + Number(mEmo.lonely ?? 0);
              const ang = Number(mEmo.anger ?? 0) + Number(mEmo.irritated ?? 0);
              const joy = Number(mEmo.joy ?? 0) + Number(mEmo.content ?? 0);
              const mood = ang > 90 ? '心里有点火' : sad > 90 ? '情绪有点低' : joy > 100 ? '心情挺好' : '';
              return [trait ? `你对他有印象：${String(trait).slice(0, 60)}` : '', rel, warmth, mood].filter(Boolean).join('；');
            } catch { return ''; }
          })();
          emotionShadow.judgeMessage({
            key, qq: senderQq, sender, text: body, isOwner, isGroup, directedAtSelf,
            ruleEvents: pr.events.map((e) => e.type),
            prev: prevNow,
            selfPrevText,
            norm: normLine,
            // 撤销需要知道「当时到底往两个账本里写了多少」——按人账（pr.applied）
            // 和旧会话账（result.applied）口径不同，只有当场记下来才减得准。
            ctx: { globalApplied: result.applied || [], personApplied: pr.applied || [], qq: senderQq }
          });
        } catch { /* 影子失败不影响记账 */ }
        // 性情沉淀（后天影响）：把本次情绪事件小步攒进稳定性情。纯本地计算、零模型调用，
        // 失败只记日志不阻断消息流。全局一份（不分人），符合"看整体别割裂"。
        try {
          const dcfg = resolveDispositionConfig(cfg);
          // 修复 2026-11-21：此处原写 at: now，但本函数作用域没有 now 变量，
          // 每次沉淀都抛 "now is not defined"（日志刷了 108 次），性情沉淀层一直静默失效。
          // 用 Date.now() 与 disposition-lib 的默认参数语义一致。
          const dr = applyEmotionEvents(STATE_DIR, pr.applied, { dcfg, at: Date.now() });
          if (dr?.changed) log(`[性情] ${key} 沉淀 ${dr.touched.length} 处：${dr.touched.map((t) => `${t.axis}${t.delta > 0 ? '+' : ''}${t.delta}`).join(' ')}`);
        } catch (err) {
          log('[性情] 沉淀失败（不影响消息流）：' + String(err && err.message ? err.message : err));
        }
      }
    } catch (error) {
      // 情绪坏了不能连累消息流：记日志放行。
      log(`[情绪] 记账异常（不影响消息流）：${error?.message ?? error}`);
    }
  }

function buildEmotionLine(key, reason, qq = '') {
    try {
      const ecfg = resolveEmotionConfig(cfg);
      if (!ecfg.enabled || ecfg.includeInPrompt === false) return '';
      // ── 好感度 × 情绪（2026-10-30）──────────────────────────────────────
      // 取当前说话人的 affinity 分，让情绪层按档位做温度调制（敌对降温/高好感加温）。
      // 2026-11-17 老大入账：不再排除 isOwner，老大的好感同样调制情绪。
      // 拿不到说话人（老消息/异常）也放空，情绪退回纯 emotion 真值，绝不硬套档位。
      const acfg = resolveAffinityConfig(cfg);
      let affinityScore = null;
      // 说话人最后一句（不管好感开没开都取：下面「不要你了」提示也要用）。
      const stNow = getSocialV2State(key);
      const lastIn = [...(Array.isArray(stNow?.recentMessages) ? stNow.recentMessages : [])]
        .filter((m) => m && !m.isSelf && String(m.sender ?? '') !== '我')
        .pop();
      const lastInText = String(lastIn?.plain ?? lastIn?.text ?? '');
      if (acfg.enabled && lastIn && String(lastIn.sender || '')) {
        affinityScore = relationshipFor(key, String(lastIn.sender || '')).score;
      }
      const affinityTiers = {
        hostile: Number(acfg.hostile ?? 20),
        wary: Number(acfg.wary ?? 40),
        // 「暖」线：在基础好感之上再加一截，没到这个程度就不算"关系好到要加温"。
        warm: Number(acfg.base ?? 60) + 18
      };
      // 知道是谁 → 用按人账本（含整体心情波及）；拿不到 QQ 才退回按会话旧账。
      // 顺序很重要：不能反过来，否则群里永远拿「整个会话」的情绪台词说话。
      let line = '';
      if (qq) line = peopleEmotion.emotionLine({ qq, reason, affinityScore, affinityTiers });
      if (!line) {
        const rec = emotionStore.get(emotionKeyOf(key), ecfg);
        line = buildEmotionPrompt(rec, ecfg, { full: reason === 'bootstrap' });
      }
      // 被冷落注记（两不误的「感受」那一半）：主情绪/表现模式门槛高，第一次没回时
      // 数值根本到不了阈值，模型只会看到「心情比较平」。这里直接把状态拼成一句文本，
      // 从第一次没回就可见；纯文本、不拦任何消息，所以永远不会误伤回复。
      // 同时借每轮生成提示词做一次「时间驱动」心跳，让孤独/失落随沉默时长渐进累积。
      try {
        const note = outreachNoteFor(key, ecfg, Date.now());
        if (note) line += (line ? "\n" : "") + note;
      } catch (err) {
        log("[情绪] 被冷落注记异常，忽略：" + String(err && err.message ? err.message : err));
      }
      // 「不要你了」提示（2026-11-19 老大定）：按关系给一条明确反应——
      // 亲人舍不得、朋友挽留、陌生人无所谓、负面关系拉开距离。记账侧入站时按同一函数分档。
      // 2026-11-20 修：旧版只认 9 个词，老大的「算了，再见了」「不跟你玩了」全漏判，
      // cling_hard 因此从没上过场（表现＝"你走的时候，我不拦"）。改用 detectAbandon 分强/弱两档，
      // 弱档（"再见了/我先走了"＋说的是"你/咱俩"＋不含上下班吃饭）给轻一档文案，避免天天误判。
      try {
        if (!String(key).startsWith('group:')) {
          // 2026-11-28：先分「落幕 / 像要走 / 关系否定」三级（见 emotion-modulation-lib.detectFarewell）。
          // 起因：老大说「好了好了，我们先不聊了，要重启工具才能挂载」被判成不要你了 →
          // 难过+48.3 + 18 分钟冷淡期。落幕只给「自然收尾」的态度，绝不进冷淡期。
          const fw = detectFarewell(lastInText);
          if (fw.kind === 'closing') {
            line += (line ? '\n' : '') + FAREWELL_HINT;
          } else if (fw.kind === 'hard' || fw.kind === 'soft') {
            const abStance = decideAbandonStance({
              isOwner: isOwnerPrivateKey(key),
              affinityScore,
              cfg: acfg
            });
            const hint = fw.kind === 'soft'
              ? (ABANDON_HINTS_LIGHT[abStance] || ABANDON_HINTS[abStance])
              : ABANDON_HINTS[abStance];
            line += (line ? '\n' : '') + hint;
            // 破裂-修复弧（2026-11-20）：真要挽留的关系才留"还没好"这一段。
            // 陌生人/差关系（calm/detach）不演冷淡——那会变成莫名其妙地记仇。
            // 为什么需要它：她原本「认错→情绪归零→下一轮恢复客服」，每件事都不留痕，
            // 这就是老大说的"没人味"。真人吵完有一段距离，和好才值钱。
            // 只有「亲人」档才留冷淡期（cling_hard）。朋友档只给挽留文案不冷藏——
            // 朋友之间一句「再见了」就冷 18 分钟会显得莫名其妙，而老大这个关系里
            // "闹一会"本身就是人味的一部分（人设：会闹、会哼一声、心软藏不住）。
            // 2026-11-28：落幕（closing）不进这一段——先不聊了不是闹，冷藏她就是无理取闹。
            if (abStance === 'cling_hard') {
              const r = noteRupture(STATE_DIR, key, {
                reason: lastInText.slice(0, 60),
                ms: Number(cfg.socialV2?.expression?.ruptureMs) || undefined
              });
              if (r.created) log(`[关系] ${key} 进入冷淡期 ${Math.round((r.until - Date.now()) / 60000)} 分钟（起因：${lastInText.slice(0, 30)}）`);
            }
          }
        }
      } catch { /* 提示失败不影响主链路 */ }
      // 情景卡（2026-11-19，借鉴 SillyTavern World Info）：关键词/时段命中才注入一句行为提示，
      // 平时零 token；以后加情景只加卡，不再往人设里堆。
      try {
        const sceneHints = pickSceneHints({ text: lastInText, hour: new Date().getHours() });
        if (sceneHints.length) line += (line ? '\n' : '') + sceneHints.join('\n');
      } catch { /* 卡失败不影响主链路 */ }
      // 冷淡期读取（2026-11-20）：他递软话就立刻清——人设是「心软藏不住、被戳穿一秒破功」，
      // 端着不放就不是她了；否则注入「这事还没过去」的短句版（变短 / 禁昵称 / 不先递软话）。
      // 被挽留补口（2026-11-20）：记下「他这句是软话」+「清之前在不在冷淡期」两个信号，
      // 交给下面的情绪段判断要不要给台阶句式。此刻还不能注入——要先拿到情绪 eff 才知道她有没有在闹。
      let softFromHim = false;
      let wasInRupture = false;
      try {
        if (!String(key).startsWith('group:')) {
          softFromHim = isSoftSignal(lastInText);
          if (softFromHim) {
            wasInRupture = !!readRupture(STATE_DIR, key);
            if (clearRupture(STATE_DIR, key) && wasInRupture) {
              log(`[关系] ${key} 他递了软话，冷淡期结束`);
            }
          }
          const rp = readRupture(STATE_DIR, key);
          // 老大私聊温柔化：冷淡期文案末尾追加「他递软话就接、可以撒娇」，群聊原样。
          const rpLine = ruptureTail(rp, tenderizeCfg(isOwnerPrivateKey(key), cfg.socialV2?.expression || {}));
          if (rpLine) line += (line ? '\n' : '') + rpLine;
        }
      } catch { /* 冷淡期读失败不影响主链路 */ }
      // 情绪 → 句式（2026-11-20）：把「会哭会闹」从形容词翻成可执行动作。
      // 人设卡第 91 行写「急了会哭」，但那是形容词——模型接到形容词只会产出一句工整的
      // 认错话（角色卡社区共识：形容词不可执行，句子级规则才可执行）。这里只在情绪过线时
      // 补一句「话说不圆」的具体做法：断句、只发「……」、隔一会儿再补、只甩一个表情。
      // 刻意不给情绪标签（不写"你在哭"），否则她会演成「呜呜呜」，比现在更假。
      try {
        // 老大私聊温柔化（2026-11-21）：owner 私聊的怼人样本末尾追加真实服软范本、规则末尾加「顶完肯软」，
        // 群聊/他人私聊走原表（tenderizeCfg 非 owner 原样返回），不伤群里的人味。
        const exCfg = tenderizeCfg(isOwnerPrivateKey(key), cfg.socialV2?.expression || {});
        if (exCfg.enabled !== false) {
          let eff = null;
          try { if (qq) eff = peopleEmotion.snapshot({ qq })?.effective || null; } catch { /* 按人账本读不出就退回会话账本 */ }
          if (!eff) {
            try { eff = emotionStore.get(emotionKeyOf(key), ecfg)?.emotions || null; } catch { /* 连会话账本都没就跳过 */ }
          }
          const pick = pickFormRule(eff, exCfg);
          if (pick && pick.line) line += (line ? '\n' : '') + pick.line;
          // 情绪→表达的成品话示范（2026-11-20 二轮）：强档才给，取自角色卡真实对话范本。
          // 社区四源一致「few-shot 示范胜过抽象形容词」；只给形式不给情绪标签，防演成呜呜呜。
          // withSamples:false 可单独关样本、保留规则行——A/B 实测就靠这个开关。
          if (pick && pick.sample) line += (line ? '\n' : '') + pick.sample;
          // 被挽留（2026-11-20）：对方递软话 + 她有在闹的资本（情绪过强档 或 刚在冷淡期）
          // → 给一句「台阶怎么下」的句式。日常寒暄的一句「乖/对不起」双方都没情绪，不触发演戏。
          // 只给形式不给情绪标签（同 pickFormRule 纪律），文案由 expression-guard 的 comfortTail 管。
          const comfortCtx = { comforted: softFromHim, wasUpset: wasInRupture || (!!pick && pick.tier === 'strong') };
          const ct = comfortTail(comfortCtx, exCfg);
          if (ct) line += (line ? '\n' : '') + ct;
          // 被挽留的成品话示范（角色卡第六章原话），与 comfortTail 同触发；withSamples:false 可关。
          const cs = comfortSampleLine(comfortCtx, exCfg);
          if (cs) line += (line ? '\n' : '') + cs;
        }
      } catch { /* 表达规则失败不影响主链路 */ }
      // 有机感三件套（2026-11-20）：话题疲劳 / 迟到承认 / 每日心情底色。
      // 社区对标 mezzwynn/Understudy，纯 prompt 行、不写任何账本（账本归 emotion-people，
      // 这里叠数值就是双账本）。三项都默认开但可单独关；只 owner 私聊注入——
      // 群里话题天然跳、消息积压本就晚，两套提示在群里都是误伤。
      // 情绪过线时每日底色自动让位（organic-lib 内判断），不会出现"难过却说今天精神好"。
      try {
        if (!String(key).startsWith('group:') && isOwnerPrivateKey(key)) {
          const orgCfg = cfg.socialV2?.expression?.organic || {};
          if (orgCfg.enabled !== false) {
            let orgEff = null;
            try { orgEff = peopleEmotion.snapshot({ qq })?.effective || null; } catch { /* 读不到就当平坦 */ }
            const orgLines = buildOrganicLines({
              messages: stNow?.recentMessages,
              key,
              now: Date.now(),
              effective: orgEff,
              cfg: orgCfg
            });
            for (const ol of orgLines) line += (line ? '\n' : '') + ol;
          }
        }
      } catch { /* 有机感失败不影响主链路 */ }
      // ── 关系姿态裁决（2026-11-18）：好感度为主、亲密度为副 ──
      // 真人逻辑：态度由「喜不喜欢你」定（affinity），不由「熟不熟」定（intimacy）。
      // 复用上面已取到的 acfg / affinityScore，不重复读盘。stance 供下面的亲密度语气闸门用。
      let stance = 'unknown';
      // ── 身份圈层（2026-11-19）：认人不认窗口——群里老大说话也算家人 ──
      // 只有老大是家人（老大拍板口径）；拿不到 qq 时才退回按会话判（owner 私聊）。
      let circle = CIRCLE.OUTSIDER;
      try {
        circle = circleOf({ qq, ownerQQ: cfg.ownerQQ, ownerPrivateKey: isOwnerPrivateKey(key) });
      } catch (err) {
        log("[情绪] 身份圈层判定异常，忽略：" + String(err && err.message ? err.message : err));
      }
      const isFamily = circle === CIRCLE.FAMILY;
      try {
        const stanceThresholds = { hostile: acfg.hostile, wary: acfg.wary, base: acfg.base, warmOffset: 18 };
        stance = stanceOf(affinityScore, stanceThresholds);
        // owner 软化按「是不是家人」判，不再只看私聊窗口——群聊里老大记仇也软化。
        const stanceLine = buildRelationStanceLine({ affinityScore, stance, acfg: stanceThresholds, owner: isFamily });
        if (stanceLine) line += (line ? "\n" : "") + stanceLine.replace(/\n\n$/, '');
        // 好感度·多轴阶段闸（2026-11-26）：五轴算出关系阶段（解冻/舒适区/秘密），
        // 阶段只**放宽**不**收紧**——关系差的时候不给负面指令，只是少给这些行。
        // 社区口径见 waifustack：分数要能改变行为，不是只显示一个数字。
        try {
          const lastInAxes = [...(Array.isArray(stNow?.recentMessages) ? stNow.recentMessages : [])]
            .filter((m) => m && !m.isSelf && String(m.sender ?? '') !== '我').pop();
          const who = String(lastInAxes?.sender || '');
          // 统筹（2026-11-26）：阶段闸走同一个口径——态度敌对/警惕时不给阶段指令（只放宽不收紧）。
          if (who && stageGateOpen(stance)) {
            const relNow = relationshipFor(key, who);
            const stageLine = relNow?.axesRead ? stageInstruction(relNow.axesRead.stage.key) : '';
            if (stageLine) line += (line ? "\n" : "") + stageLine;
            // 关系身份阶梯（2026-11-26）：身份挣到了才给身份指令；记仇优先、冷却与跳级验证都在模块里判。
            // 2026-11-28 修：老大/家人不参与阶梯——他本来就是家人，不该被算成网友，也不该被验证卡住。
            const tierRes = isFamily ? null : tierStore.evaluate(key, who, {
              score: relNow?.score ?? null,
              intimacy: relNow?.axesRead?.familiarity?.score ?? null,
              axes: relNow?.axesRead?.axes || null,
              grudgeScore: relNow?.grudgeScore ?? null,
              isAdmin: isFamily || isOwnerPrivateKey(key)   // 管理员（老大）才进得了亲密区/私密区
            });
            const tierLine = tierRes ? tierInstruction(tierRes.key) : '';
            if (tierLine) line += (line ? "\n" : "") + tierLine;
            // 关系动态整段注入（2026-11-26，Mio v0.14）：身份/阶段变了要让她看得见关系现状。
            const dynBlock = relationshipDynamicsBlock({
              axesRead: relNow?.axesRead || null,
              tier: tierRes || null,
              score: relNow?.score ?? null,
              grudgeScore: relNow?.grudgeScore ?? null,
              idleDays: relNow?.axesRead?.idleDays ?? null
            });
            if (dynBlock) line += (line ? "\n" : "") + dynBlock;
            // 跳级验证（2026-11-26，Mio v0.14）：想跨 ≥2 级就得请模型评「质量够不够」。
            // 不 await、不阻塞消息流；结果写回阶梯账本，下一轮才生效（宁慢不误）。
            if (tierRes?.blocked === 'needs-verification' && tierRes.pending) {
              try {
                const samples = (Array.isArray(stNow?.recentMessages) ? stNow.recentMessages : [])
                  .filter((m) => m && !m.isSelf && String(m.sender ?? '') === who)
                  .map((m) => String(m.plain || m.text || ''))
                  .filter(Boolean)
                  .slice(-12);
                tierVerifier.maybeVerify({
                  key,
                  sender: who,
                  from: tierRes.current || '',
                  to: tierRes.pending,
                  axes: relNow?.axesRead?.axes || null,
                  score: relNow?.score ?? null,
                  samples
                }).catch(() => {});
              } catch { /* 跳级验证挂了不连累消息流 */ }
            }
          }
        } catch { /* 阶段闸失败不影响主链路 */ }
        // 圈层身份行：态度之后、语气之前——先定「自己人/外人」，再定语气分寸。
        const circleLine = buildCircleLine({ circle });
        if (circleLine) line += (line ? "\n" : "") + circleLine.replace(/\n\n$/, '');
      } catch (err) {
        log("[情绪] 关系姿态/圈层注入异常，忽略：" + String(err && err.message ? err.message : err));
      }
      // 补点①（2026-11-17）：亲密度→日常语气。用平滑后的当前分（与面板 close 同口径），
      // 只注入态度指令不写台词；开关关闭/无分数时模块内部返回空串。异常不影响情绪行。
      // 2026-11-18 改：好感敌对/警惕时闸门关掉——「讨厌的人聊再多也不黏人」，消除两套态度打架。
      try {
        if (allowsWarmth(stance)) {
          const stForTone = getSocialV2State(key);
          const toneScore = intimacyCurrentOfV2(stForTone, intimacyDetailOfV2(key, stForTone).score);
          const toneLine = buildIntimacyToneLine(toneScore, { owner: isOwnerPrivateKey(key) }, resolveIntimacyEmotionConfig(cfg));
          if (toneLine) line += (line ? "\n" : "") + toneLine.replace(/\n\n$/, '');
        }
      } catch (err) {
        log("[情绪] 亲密度语气注入异常，忽略：" + String(err && err.message ? err.message : err));
      }
      // 老大专属亲密互动（2026-11-18）：按亲密度六档递进解锁称呼/撒娇/吃醋/亲昵动作/悄悄话/专属仪式。
      // 仅 owner 私聊注入（模块内 owner 硬闸），其他会话恒空；分寸线随每段一起注入、不可绕过。
      // 紧跟语气行——先有「怎么说话」，再叠「能亲近到哪一步」。异常不影响情绪行。
      try {
        // 2026-11-18 改：老大记仇/警惕时也不撒娇吃醋——态度以好感为准，别言行打架。
        // 2026-12-05 改：不再留空白——好感低于 0 走负面表现，没走近只是「陌生期」（中性，不负面）。
        if (isOwnerPrivateKey(key)) {
          const stForBond = getSocialV2State(key);
          const bondScore = intimacyCurrentOfV2(stForBond, intimacyDetailOfV2(key, stForBond).score);
          // 关系态推进（2026-12-05）：人格卡片的相处基调跟阶段一起走，不再永远停在暧昧期。
          const bondStageRes = bondStageStore.evaluate(key, '老大', bondScore, Date.now());
          let stageKey = bondStageRes.key;
          // 好感度才是正负深浅的来源：≥0 陌生期 / <0 记着 / <-30 厌烦。负档不进阶段账本。
          if (!allowsWarmth(stance) || stageKey === 'none') {
            stageKey = resolveNegativeBondStage({ score: bondScore, stance, affinityScore }).key;
          }
          const bondLine = buildOwnerBondLine(bondScore, { owner: true, stage: stageKey }, resolveOwnerBondConfig(cfg));
          if (bondLine) line += (line ? "\n" : "") + bondLine.replace(/\n\n$/, '');
        }
      } catch (err) {
        log("[情绪] 老大专属互动注入异常，忽略：" + String(err && err.message ? err.message : err));
      }
      // 情绪自评提示（2026-11-27）：告诉模型可以自己记一笔「这句话让我怎么变了」。
      // 只在情绪行已有内容时追加——关掉情绪注入就不该凭空多出一行 prompt。
      try {
        const hint = buildAppraisalHint(resolveAppraisalConfig(ecfg));
        if (hint && line) line += `\n${hint}`;
      } catch { /* 提示失败不影响主链路 */ }
      return line;
    } catch (error) {
      log(`[情绪] 提示词生成失败：${error?.message ?? error}`);
      return '';
    }
  }

  return { updateEmotionForMessage, buildEmotionLine };
}
