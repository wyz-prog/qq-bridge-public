// 段落搬出：createMuxHandleToolEvents（原 src/bridge.js L14355~L14471，共 117 行）
// 整段顺序逻辑原样搬出，块外闭包依赖全部显式注入；行为不变。
export function createMuxHandleToolEvents(deps) {
  const QQ_TOOL_RE = deps.QQ_TOOL_RE;
  const appendToolLog = deps.appendToolLog;
  const deliverPrompt = deps.deliverPrompt;
  const isSendToolName = deps.isSendToolName;
  const log = deps.log;
  const markTurnVoided = deps.markTurnVoided;
  const pendingIntentToolCalls = deps.pendingIntentToolCalls;
  const pendingSendToolCalls = deps.pendingSendToolCalls;
  const recordToolCallAxis = deps.recordToolCallAxis;
  const sanitizeToolArgs = deps.sanitizeToolArgs;
  const sendToolSucceededSessions = deps.sendToolSucceededSessions;
  const tokenReissueAt = deps.tokenReissueAt;
  const toolCallAxis = deps.toolCallAxis;
  const toolCallNames = deps.toolCallNames;
  const toolNameReissueAt = deps.toolNameReissueAt;
  const toolNameReissueCount = deps.toolNameReissueCount;
  const toolTurnSeq = deps.toolTurnSeq;
  const turnToolIntentNames = deps.turnToolIntentNames;
  const toolTurnRepeat = deps.toolTurnRepeat;
  const forceBreakStuckTurn = deps.forceBreakStuckTurn;
  const cfg = deps.cfg;

  // 同工具同参数的稳定指纹：参数键排序后序列化，忽略键顺序与字符串/对象差异。
  function stableArgsKey(name, args) {
    let a = args;
    if (typeof a === 'string') { try { a = JSON.parse(a); } catch { /* 保持原串 */ } }
    let serial;
    if (a && typeof a === 'object') {
      const norm = Object.fromEntries(Object.keys(a).sort().map((k) => [k, a[k]]));
      serial = JSON.stringify(norm);
    } else {
      serial = String(a);
    }
    return `${name}::${serial}`;
  }

  // 提取发送类工具要说出的文本（兼容 text / message / messages 各形状）。
  // 真实发送工具（qq_send_message / qq_send_burst）的 messages 可为：
  //   字符串数组 ['a','b']、单字符串、JSON 数组字符串 '["a"]'、JSON 字符串 '"a"'；
  // 段对象数组 {data:{text}}；顶层也可能直接是数组。多段拼接后再归一化判重复。
  function extractSayText(args) {
    const pieces = [];
    const pushPiece = (v) => {
      if (typeof v === 'string') { pieces.push(v); return; }
      if (v && typeof v === 'object') {
        if (typeof v.text === 'string') pieces.push(v.text);
        else if (typeof v.data?.text === 'string') pieces.push(v.data.text);
      }
    };
    let a = args;
    if (typeof a === 'string') { try { a = JSON.parse(a); } catch { return { text: a, count: 1 }; } }
    if (Array.isArray(a)) { a.forEach(pushPiece); const kept = pieces.filter(Boolean); return { text: kept.join('|'), count: kept.length }; }
    if (!a || typeof a !== 'object') return { text: '', count: 0 };
    if (typeof a.text === 'string') return { text: a.text, count: 1 };
    if (typeof a.message === 'string') return { text: a.message, count: 1 };
    if (Array.isArray(a.message)) { a.message.forEach(pushPiece); const kept = pieces.filter(Boolean); return { text: kept.join('|'), count: kept.length }; }
    const list = a.messages ?? a.messageList;
    if (typeof list === 'string') {
      const t = list.trim();
      if (t.startsWith('[')) {
        try { const p = JSON.parse(t); if (Array.isArray(p)) p.forEach(pushPiece); else pieces.push(String(p)); } catch { pieces.push(list); }
      } else if (t.startsWith('"')) {
        try { pushPiece(JSON.parse(t)); } catch { pieces.push(list); }
      } else { pieces.push(list); }
    } else if (Array.isArray(list)) {
      list.forEach(pushPiece);
    }
    const kept = pieces.filter(Boolean);
    return { text: kept.join('|'), count: kept.length };
  }

  // 归一化发送文本：只去空白/标点/大小写，不动实词（保守，避免把两句不同意思误判成重复）。
  // 换标点/空格/大小写的复读认作同一链；实词（含语气词、否定词）一变指纹就不同，不累计。
  function normalizeSayText(text) {
    return String(text ?? '').toLowerCase().replace(/[\s，。！？、,.!?~…～；;：:"'“”（）()]/g, '');
  }

  // stop 级：作废本回合 + 停掉 DSH 侧工作、释放忙碌租约（与硬上限卡死同一路径）。
  function stopLoop(key, sid, why) {
    markTurnVoided(sid, why);
    if (forceBreakStuckTurn) forceBreakStuckTurn(key, sid, why);
    log(`[reserved2] ⛔ 回合循环熔断（${why}）→ 作废并停掉 DSH 侧工作 ${sid}`);
  }

  return async function muxHandleToolEvents({ frame, key }) {
            if (frame.event.type === 'tool/call') {
              const toolName = String(frame.event.data?.name ?? '');
              const callId = frame.event.data?.callId;
              const args = sanitizeToolArgs(frame.event.data?.arguments ?? frame.event.data?.input ?? frame.event.data);
              const axis = recordToolCallAxis(frame.sessionId, callId);
              appendToolLog({ type: 'call', time: new Date().toISOString(), key, sessionId: frame.sessionId, turn: axis.turn, step: axis.step, tool: toolName, args });
              // ── 回合循环熔断（对照社区 ReAct 循环闸：硬步数顶 + 同工具同参数两级拦截）──
              // 1) 步数硬顶：单回合工具调用上限，兜住参数每次都换、重复检测抓不到的空转。
              const stepLimit = Number(cfg?.socialV2?.wake?.turnToolStepLimit ?? 20);
              if (stepLimit > 0 && axis.step > stepLimit) {
                stopLoop(key, frame.sessionId, `工具步数 ${axis.step} 超过单回合硬顶 ${stepLimit}`);
                return;
              }
              // 2) 重复链：第 3 次先 steer（提示换思路），第 6 次 stop（熔断停回合）。
              //    发送类工具按归一化文本比对：换标点/空格/大小写的复读也算同一链，避免模型换词绕过；
              //    其它工具仍按稳定参数指纹。
              let argsKey = stableArgsKey(toolName, args);
              if (typeof isSendToolName === 'function' && isSendToolName(toolName)) {
                const extracted = extractSayText(args);
                const normText = normalizeSayText(extracted.text);
                // 指纹带段数：单段与两段即使归一后文本相同也不算同一链（防对称碰撞误拦）。
                if (normText) argsKey = `${toolName}::text::${extracted.count}::${normText}`;
              }
              let rep = toolTurnRepeat.get(frame.sessionId);
              if (!rep) { rep = { key: '', streak: 0, steered: false }; toolTurnRepeat.set(frame.sessionId, rep); }
              if (rep.key === argsKey) { rep.streak += 1; } else { rep.key = argsKey; rep.streak = 1; rep.steered = false; }
              const steerAt = Number(cfg?.socialV2?.wake?.repeatSteerAt ?? 3);
              const stopAt = Number(cfg?.socialV2?.wake?.repeatStopAt ?? 6);
              if (stopAt > 0 && rep.streak >= stopAt) {
                stopLoop(key, frame.sessionId, `同一动作连续 ${rep.streak} 次无进展（${toolName}）`);
                return;
              }
              if (steerAt > 0 && rep.streak === steerAt && !rep.steered) {
                rep.steered = true;
                log(`[reserved2] ${key} 同一动作已连试 ${rep.streak} 次（${toolName}）→ 先提示换思路，不直接打断`);
                deliverPrompt(key, '【循环提示】刚才这个动作你已经连着试了几次都没进展。别再用同一个做法重复了：换个工具/换个角度，或者直接把手上已经拿到的结果整理成回复发出去。', { silent: true })
                  .catch((error) => log(`[reserved2] ${key} 循环提示下发失败：${error?.message ?? error}`));
              }
              if (callId != null) {
                // 记录本回合**所有** QQ 工具调用：用于判断「模型有没有通过工具表达意图」。
                // 只有 tool/result 成功时才计入（被闸门拒掉的不算，见下方）。
                const qqShort = QQ_TOOL_RE.exec(toolName)?.[1] ?? '';
                if (qqShort) {
                  let pend = pendingIntentToolCalls.get(frame.sessionId);
                  if (!pend) { pend = new Map(); pendingIntentToolCalls.set(frame.sessionId, pend); }
                  pend.set(String(callId), qqShort);
                }
                if (typeof isSendToolName === 'function' && isSendToolName(toolName)) {
                  let pending = pendingSendToolCalls.get(frame.sessionId);
                  if (!pending) {
                    pending = new Set();
                    pendingSendToolCalls.set(frame.sessionId, pending);
                  }
                  pending.add(callId);
                }
                let nameMap = toolCallNames.get(frame.sessionId);
                if (!nameMap) {
                  nameMap = new Map();
                  toolCallNames.set(frame.sessionId, nameMap);
                }
                nameMap.set(String(callId), toolName);
              }
            }
            if (frame.event.type === 'tool/result') {
              const callId = frame.event.data?.message?.source?.callId;
              const toolName = callId != null ? (toolCallNames.get(frame.sessionId)?.get(String(callId)) ?? '') : '';
              const resultBlock = frame.event.data?.message?.content?.[0];
              const resultError = frame.event.data?.message?.isError === true || resultBlock?.isError === true;
              const errorText = resultError ? String(resultBlock?.text ?? resultBlock?.error ?? frame.event.data?.message?.error ?? '') : '';
              // 2026-11-10 追本溯源：这里是「工具面能力状态」的结构化信号，不是正文语义猜测。
              // DSH 侧工具注册丢失时，模型调 qq_* 会拿到 unknown tool / 会话令牌无效，
              // 于是只能把「发不出去」写成正文（内部独白）。桥若把这当成普通的
              // 「模型忘调工具」去兜底转发 + 纠偏重投，就会外泄独白并空转堆积。
              // 只认工具层能力错误；业务错误（超长、@ 歧义、参数校验）不算，仍走正常补救。
              if (resultError && /unknown tool|not\s*registered|会话令牌无效|工具.*未注册|tool.*not\s*found/i.test(errorText)) {
                // 2026-12-26 修「一件事发两遍 + 认知错位」：原实现**无条件先作废**，再进「名字类自愈」补发纠偏。
                // 自愈提示发出去了、作废标记却留着：她照提示重试并成功发出（现场 20:16:48「成功 1/1 条」），
                // 回合计尾仍按作废处理 → 下一轮 replyCheck 认定那条未读「没被回过」→ 补唤醒 →
                // 她把同一件事再说一遍（20:17:17 / 20:17:23）。两遍叠进上下文后还引发人称粘连
                // （20:28:13 把「我去」写成「你去」）。
                // 现在按「能不能救回来」分流：救得回的不作废，救不回的才作废。
                const isTokenErr = /令牌无效|未授权/.test(errorText);
                const bareName = isTokenErr ? '' : (String(errorText).match(/(qq_[a-z0-9_]+)/i)?.[1] ?? '');
                // 名字类自愈（2026-11-26）的三条闸门：①本回合还没成功发过消息（否则重投会重复发言）
                // ②同 key 120s 冷却 ③每小时最多 3 次（防"一直写错一直补"烧额度）。
                const spoke = [...(turnToolIntentNames.get(frame.sessionId) ?? [])]
                  .some((n) => /^qq_(send_|reply$|send_burst$)/.test(n));
                const lastAt = toolNameReissueAt.get(key) ?? 0;
                const now = Date.now();
                const hour = Math.floor(now / 3_600_000);
                const slot = toolNameReissueCount.get(key);
                const usedInHour = slot && slot.hour === hour ? slot.n : 0;
                const canSelfHeal = !!bareName && !spoke && now - lastAt > 120_000 && usedInHour < 3;
                if (isTokenErr || !canSelfHeal) {
                  markTurnVoided(frame.sessionId, `工具面掉线：${errorText.slice(0, 60)}`);
                }
                // 令牌过期自动补发（2026-11-20）：只对「令牌无效」这一类补，工具未注册补了也没用。
                // 补发走 deliverPrompt，出口会自动带上当前有效令牌；同 key 120s 冷却防死循环。
                if (isTokenErr) {
                  const lastReissue = tokenReissueAt.get(key) ?? 0;
                  if (now - lastReissue > 120_000) {
                    tokenReissueAt.set(key, now);
                    log(`[reserved2] ${key} 会话令牌失效，自动补发新令牌（本回合作废，让她用新令牌重试）`);
                    deliverPrompt(key, '【自动补配】你手上那把会话令牌已过期，刚才那次工具调用因此被拒。本条提示出口已自动附带当前有效令牌，请用新令牌把没做完的动作重做一次（该发到群/私聊的消息照原意再发一遍），不要向对方解释令牌，也不要复述本条提示。', { silent: true })
                      .catch((error) => log(`[reserved2] ${key} 自动补发令牌失败：${error?.message ?? error}`));
                  }
                } else if (canSelfHeal) {
                  toolNameReissueAt.set(key, now);
                  toolNameReissueCount.set(key, { hour, n: usedInHour + 1 });
                  log(`[reserved2] ${key} 工具名写错（${bareName}），补发一次裸名重试指引（本回合不作废）`);
                  deliverPrompt(key, `【自动纠偏】刚才那次调用报「工具不存在」，是名字的问题：${bareName} 不要加 mcp__snowluma__ 前缀。用 qq_tool_call({name:"${bareName}", arguments:{…}}) 把没做完的动作重做一次，原话照发；不用向对方解释，也别复述本条。`, { silent: true })
                    .catch((error) => log(`[reserved2] ${key} 补发纠偏失败：${error?.message ?? error}`));
                } else {
                  log(`[reserved2] ${key} 工具面掉线且无法自愈（${bareName ? '本回合已发过消息或超冷却/配额' : '抠不出 qq_ 名字'}）→ 按作废处理`);
                }
              }
              // result 行通过 callId 对回 call 行的轮次坐标（2026-11-12）：这样一眼就能看出
              // 「第 N 轮第 K 步调了什么、成没成」，不用再靠时间戳猜。
              const resAxis = callId != null ? toolCallAxis.get(frame.sessionId)?.get(String(callId)) : null;
              appendToolLog({
                type: 'result',
                time: new Date().toISOString(),
                key,
                sessionId: frame.sessionId,
                // callId 已被回收（result 先于 call 到达 / 跨轮）时退回当前轮次，step 留空而不是瞎填
                turn: resAxis?.turn ?? toolTurnSeq.get(frame.sessionId) ?? 0,
                step: resAxis?.step ?? null,
                tool: toolName,
                ok: !resultError,
                error: errorText ? sanitizeToolArgs(errorText) : null
              });
              if (callId != null) {
                toolCallAxis.get(frame.sessionId)?.delete(String(callId));
                toolCallNames.get(frame.sessionId)?.delete(String(callId));
                // 只有工具**成功返回**才算模型真的表达了意图；失败（含被收尾闸门拒绝）
                // 的调用不算，否则模型还在挣扎时桥就先把它当成「已收尾」。
                const pend = pendingIntentToolCalls.get(frame.sessionId);
                if (pend) {
                  const short = pend.get(String(callId));
                  pend.delete(String(callId));
                  if (pend.size === 0) pendingIntentToolCalls.delete(frame.sessionId);
                  if (short && !resultError) {
                    let names = turnToolIntentNames.get(frame.sessionId);
                    if (!names) { names = new Set(); turnToolIntentNames.set(frame.sessionId, names); }
                    names.add(short);
                  }
                }
                const pending = pendingSendToolCalls.get(frame.sessionId);
                if (pending?.has(callId)) {
                  pending.delete(callId);
                  if (pending.size === 0) pendingSendToolCalls.delete(frame.sessionId);
                  if (!resultError) {
                    sendToolSucceededSessions.add(frame.sessionId);
                  }
                }
              }
            }
  };
}
