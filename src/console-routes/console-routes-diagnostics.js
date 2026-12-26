// 诊断 / 转发 / 控制台账本族：十九个路由（含 /api/tokens/* 六条）的整族搬出。
// （2026-12-14 从 bridge.js 搬出，第三十五刀）
//
// 为什么当成一族搬：这十九条路由回答的是同一个问题 ——「刚才到底发生了什么」。
//   check-send 查工具能不能用、token 账本查烧了多少钱、tool-log / feedback 查她干了什么、
//   my-recent / message-detail / forward-message / forward-media 查某条消息到底是什么、
//   active-members / group-members 查这群里谁在说话。
//   它们共用同一批「查询型」依赖（账本、日志文件、状态快照、OneBot 读接口），
//   单搬任何一个都会把另一半留在 bridge.js 里继续持有同一套口径，早晚漂。
//
// 搬出时必须保住十条（每条都对应踩过的坑）：
//   ① 四道闸顺序固定：参数空 400 → agent token 403 → 会话范围 403 → 工具开关 403，不能换；
//   ② /api/tokens/* 整个前缀对带 x-agent-token 的 agent 一律 403（控制台专用）：
//      跨群花费属于管理信息，某个群里的 AI 不该读到别的群烧了多少钱；
//      余额读不到一律 ok:false，不把「读不到」误判成「余额 0」；
//   ③ tool-log/clear 与 feedback-clear 只允许控制台（带 token 直接 403），
//      feedback 写入走 appendFeedbackEntry（内部再做一次脱敏），不自己写文件；
//   ④ feedback 限频用 APP_STATE 里那份共享 Map（getFeedbackTimes()），
//      不能在本模块 new 一个 —— 会话清理时 bridge 会 delete(key)，两份就失联了；
//   ⑤ record-sent 是桥接内部接口，对外恒 403，不能因为「搬出来了」就放到最前面被人绕；
//   ⑥ message-detail 的正文本就是 200 字符预览，必须显式带 textTruncated，
//      否则模型会把预览当全文；本地有 found 时补 forward 字段，提示词与实现要一致；
//   ⑦ forward-message 只允许读「本会话确实收到过」的 forward id（三种来源之一：
//      最近消息 / 未读 / 见过去重集），否则 404 —— 这是防 AI 任意探测、跨会话读取的闸；
//      登记见过去重集时封顶 1000 条，防止长跑内存涨；
//   ⑧ forward-media 在没有媒体时回 200 + 空数组，不是 400：空列表是正常结果；
//   ⑨ group-members 的白名单/模式判定不能挂在「有令牌」条件里：
//      closed-agent 的代理调用本来就不带令牌，只按 header 判断会让它拿任意群号枚举成员；
//      也不能直接用 v2SessionAllowed（它的 closed-agent 分支只放行 private:ownerQQ），
//      否则「管理员在私聊里看某群成员」会 403 —— 那是旧工具本来支持的能力。
//      WS 挂了走 onebotHttpAction 兜底：WS 挂了不代表网关挂了；
//      网关返回格式异常回 502，不把异常当成空列表；
//   ⑩ active-members 自己聚合（不依赖存储层），按发言条数降序、同条数按最近时间降序。
//
// cfg 走 getCfg() 现取；currentMode 走 getCurrentMode() 现取（它会随模式切换变），
// 都不在构造时按值注入 —— 按值注入等于把「切换模式后仍然读到旧模式」写进代码。
import fs from 'node:fs';

export function createDiagnosticsRoutes(d) {
  const routes = {};

  // ── 工具可用性预检（MCP 侧在真正发送前先问一句「这个工具能不能用」）──
  routes['POST /api/socialV2/check-send'] = async () => {
    const body = await d.readBody();
    const key = String(body.key ?? '').trim();
    const tool = String(body.tool ?? '').trim();
    const token = String(body.token ?? '').trim();
    if (!key || !tool || !token) {
      d.sendJson({ ok: false, error: 'key/tool/token 不能为空' }, 400);
      return;
    }
    if (!d.agentTokenOk(key, token)) {
      d.sendJson({ ok: false, error: 'agent token 无效' }, 403);
      return;
    }
    if (!d.v2SessionAllowed(key)) {
      d.sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403);
      return;
    }
    const flagMap = { sendGroup: 'sendGroup', sendPrivate: 'sendPrivate', reply: 'reply' };
    const flag = flagMap[tool];
    if (!flag) {
      d.sendJson({ ok: false, error: 'tool 必须是 sendGroup/sendPrivate/reply' }, 400);
      return;
    }
    if (!d.v2ToolEnabled(flag)) {
      d.sendJson({ ok: false, error: `工具未启用：qq_${tool === 'sendGroup' ? 'send_group_message' : tool === 'sendPrivate' ? 'send_private_message' : 'reply'}` }, 403);
      return;
    }
    d.sendJson({ ok: true, key, tool });
  };

  // ── Token 用量 / 花费（控制台专用）──────────────────────────────────
  // 路径刻意不放在 /api/socialV2/ 下：那一整个前缀对持有 x-agent-token 的
  // QQ 侧 AI 是放行的（见 bridge.js 的 agentAllowed 白名单），而跨群花费属于管理信息，
  // 不应让某个群里的 AI 读到别的群烧了多少钱。这里再显式拒绝一次做双保险。
  const denyAgent = (req) => {
    if (req.headers['x-agent-token']) {
      d.sendJson({ ok: false, error: '该接口仅控制台可用' }, 403);
      return true;
    }
    return false;
  };

  routes['GET /api/tokens/summary'] = async ({ req, url }) => {
    if (denyAgent(req)) return;
    const limit = Math.min(500, Math.max(1, Number(url.searchParams.get('limit')) || 200));
    d.sendJson({ ...d.tokenLedger.summary({ limit }), ledger: d.tokenLedger.stats() });
  };

  routes['GET /api/tokens/series'] = async ({ req, url }) => {
    if (denyAgent(req)) return;
    const hours = Math.min(24 * 90, Math.max(1, Number(url.searchParams.get('hours')) || 24));
    const maxBuckets = Math.min(120, Math.max(6, Number(url.searchParams.get('buckets')) || 48));
    d.sendJson(d.tokenLedger.series({ hours, maxBuckets }));
  };

  routes['GET /api/tokens/turns'] = async ({ req, url }) => {
    if (denyAgent(req)) return;
    const key = String(url.searchParams.get('key') ?? '').trim();
    const limit = Math.min(1000, Math.max(1, Number(url.searchParams.get('limit')) || 200));
    const detail = d.tokenLedger.conversation(key, { turnLimit: limit });
    if (!detail) { d.sendJson({ ok: false, error: '未找到该会话的用量记录' }, 404); return; }
    d.sendJson(detail);
  };

  routes['GET /api/tokens/recent'] = async ({ req, url }) => {
    if (denyAgent(req)) return;
    const limit = Math.min(500, Math.max(1, Number(url.searchParams.get('limit')) || 50));
    d.sendJson({ ok: true, symbol: d.priceTable.symbol, entries: d.tokenLedger.recent(limit) });
  };

  routes['POST /api/tokens/reset'] = async ({ req }) => {
    if (denyAgent(req)) return;
    d.tokenLedger.reset();
    d.log('控制台：token 用量账本已重置');
    d.sendJson({ ok: true });
  };

  // 账户余额（百炼抵扣券 + 官方现金），数据源 DSH 账本 state.json。
  // 复用余额熔断读取器（含 30s TTL 与 socialV2.balanceGuard.stateFile 配置）；
  // 该读取器在 bridge 的 start() 作用域内即直接用，缺失时（极端情况）退回 readAccountState 默认路径。
  // 账本读不到一律返回 ok:false，不把「读不到」误判成「余额 0」。
  routes['GET /api/tokens/balance'] = async ({ req }) => {
    if (denyAgent(req)) return;
    try {
      const reader = (typeof d.balanceGuardReader === 'function') ? d.balanceGuardReader : () => d.readAccountState();
      const acc = reader();
      d.sendJson({
        ok: acc.ok,
        voucher: acc.voucher,
        official: acc.official,
        balanceYuan: acc.balanceYuan,
        updatedAt: acc.updatedAt,
        error: acc.error ?? null
      });
    } catch (e) {
      d.sendJson({ ok: false, error: String(e?.message ?? e) }, 500);
    }
  };

  // ── 工具调用日志 ─────────────────────────────────────────────────────
  routes['GET /api/socialV2/tool-log'] = async ({ url }) => {
    const limit = Math.min(500, Math.max(1, Number(url.searchParams.get('limit')) || 200));
    d.sendJson({ ok: true, entries: d.readToolLog(limit) });
  };

  routes['POST /api/socialV2/tool-log/clear'] = async ({ req }) => {
    if (denyAgent(req)) return;
    try { fs.writeFileSync(d.toolLogFile, '', 'utf8'); } catch {}
    d.log('控制台：工具调用日志已清空');
    d.sendJson({ ok: true });
  };

  // ── 反馈 / 自己消息 / 消息详情 / 活跃成员 ────────────────────────────
  routes['GET /api/socialV2/feedback'] = async () => {
    d.sendJson({ ok: true, entries: d.readFeedbackEntries() });
  };

  routes['POST /api/socialV2/feedback-clear'] = async ({ req }) => {
    if (denyAgent(req)) return;
    d.atomicWriteJson(d.feedbackFile, []);
    d.log('控制台：清空 AI 反馈');
    d.sendJson({ ok: true });
  };

  routes['POST /api/socialV2/feedback'] = async ({ req }) => {
    const body = await d.readBody();
    const key = String(body.key ?? '').trim();
    const level = body.level === 'warning' || body.level === 'error' ? body.level : 'info';
    const rawMessage = String(body.message ?? '').trim();
    if (!key || !rawMessage) { d.sendJson({ ok: false, error: 'key 和 message 不能为空' }, 400); return; }
    if (req.headers['x-agent-token'] && !d.agentTokenOk(key, req.headers['x-agent-token'])) { d.sendJson({ ok: false, error: 'agent token 无效' }, 403); return; }
    if (req.headers['x-agent-token'] && !d.v2SessionAllowed(key)) { d.sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403); return; }
    if (req.headers['x-agent-token'] && !d.v2ToolEnabled('feedback')) { d.sendJson({ ok: false, error: '工具未启用：qq_report_feedback' }, 403); return; }
    // 反馈限频：防止持有会话 token 的调用方刷磁盘/日志。
    // 限频表是 APP_STATE 里那份共享 Map（会话清理时 bridge 会 delete(key)），必须现取。
    const feedbackTimes = d.getFeedbackTimes();
    const fNow = Date.now();
    const fTimes = feedbackTimes.get(key) || [];
    const fRecentMinute = fTimes.filter((t) => fNow - t < 60000).length;
    const fRecentHour = fTimes.filter((t) => fNow - t < 3600000).length;
    if (fRecentMinute >= 5 || fRecentHour >= 20) {
      d.sendJson({ ok: false, error: '反馈过于频繁，请稍后再试' }, 429);
      return;
    }
    fTimes.push(fNow);
    feedbackTimes.set(key, fTimes.slice(-100));
    const cfg = d.getCfg();
    const maxLength = Math.max(1, Number(cfg.socialV2?.feedback?.maxLength) || 500);
    const message = d.truncateText(rawMessage, maxLength);
    d.appendFeedbackEntry({ id: Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8), key, level, message, time: new Date().toISOString() });
    d.log(`[reserved2] AI 反馈 (${key}) [${level}]: ${message.slice(0, 80)}`);
    d.appendActivity(`${key} [reserved2] AI 反馈 [${level}]：${message.slice(0, 80)}`);
    if (cfg.socialV2?.feedback?.notifyOwnerOnError && level === 'error' && cfg.ownerQQ) {
      d.log(`[reserved2] 错误级反馈，可通知 owner ${cfg.ownerQQ}（当前仅记录日志）`);
    }
    d.sendJson({ ok: true, key, level, message });
  };

  routes['GET /api/socialV2/my-recent'] = async ({ req, url }) => {
    const key = String(url.searchParams.get('key') ?? '').trim();
    const limit = Math.min(50, Math.max(1, Number(url.searchParams.get('limit')) || 10));
    if (!key) { d.sendJson({ ok: false, error: 'key 不能为空' }, 400); return; }
    if (req.headers['x-agent-token'] && !d.agentTokenOk(key, req.headers['x-agent-token'])) { d.sendJson({ ok: false, error: 'agent token 无效' }, 403); return; }
    if (req.headers['x-agent-token'] && !d.v2SessionAllowed(key)) { d.sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403); return; }
    if (req.headers['x-agent-token'] && !d.v2ToolEnabled('getMyRecent')) { d.sendJson({ ok: false, error: '工具未启用：qq_get_my_recent_messages' }, 403); return; }
    const st = d.getSocialV2State(key);
    const mine = st.recentMessages.filter((m) => m.isSelf).slice(-limit);
    d.sendJson({ ok: true, key, messages: mine, readThroughSeq: d.readThroughSeqV2(st) });
  };

  routes['POST /api/socialV2/record-sent'] = async () => {
    // 内部接口不对外开放：防止持有会话 token 的调用方伪造“我说过…”的历史记录。
    d.sendJson({ ok: false, error: '该接口仅桥接内部使用，不接受外部调用' }, 403);
  };

  routes['GET /api/socialV2/message-detail'] = async ({ req, url }) => {
    const key = String(url.searchParams.get('key') ?? '').trim();
    const messageId = String(url.searchParams.get('messageId') ?? '').trim();
    if (!key || !messageId) { d.sendJson({ ok: false, error: 'key 和 messageId 不能为空' }, 400); return; }
    if (req.headers['x-agent-token'] && !d.agentTokenOk(key, req.headers['x-agent-token'])) { d.sendJson({ ok: false, error: 'agent token 无效' }, 403); return; }
    if (req.headers['x-agent-token'] && !d.v2SessionAllowed(key)) { d.sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403); return; }
    if (req.headers['x-agent-token'] && !d.v2ToolEnabled('getMessageDetail')) { d.sendJson({ ok: false, error: '工具未启用：qq_get_message_detail' }, 403); return; }
    const keyMatch = /^(group|private):(\d+)$/.exec(key);
    if (!keyMatch) { d.sendJson({ ok: false, error: 'key 格式应为 group:群号 或 private:QQ号' }, 400); return; }
    const kind = keyMatch[1];
    const id = Number(keyMatch[2]);
    try {
      const st = d.getSocialV2State(key);
      const found = (st.recentMessages || []).find((m) => m && (String(m.seq) === messageId || (m.messageId && String(m.messageId) === messageId)));
      const forwardFields = found ? {
        forwardIds: Array.isArray(found.forwardIds) ? found.forwardIds : [],
        hasForward: !!found.hasForward
      } : {};
      let info = null;
      // 如果入参命中本地 seq 且本地存有真实 messageId，优先按 seq 展示，避免与真实 id 冲突。
      if (found && found.messageId && String(found.messageId) !== messageId) {
        info = {
          sender: String(found.sender || ''),
          text: String(found.text || found.plain || '').slice(0, 200),
          userId: found.userId ? String(found.userId) : null,
          messageId: String(found.messageId),
          seq: found.seq
        };
      } else {
        info = await d.resolveReplyInfo(kind, id, messageId);
        if (!info && found) {
          info = {
            sender: String(found.sender || ''),
            text: String(found.text || found.plain || '').slice(0, 200),
            userId: found.userId ? String(found.userId) : null,
            messageId: found.messageId ? String(found.messageId) : null,
            seq: found.seq
          };
        }
      }
      // 无论 info 来自本地还是 OneBot，只要本地有 found 就补充转发字段，避免提示词与实现不一致。
      if (info && found) Object.assign(info, forwardFields);
      // 正文本就是 200 字符预览；显式告知截断，避免模型把预览当成全文。
      if (info) info.textTruncated = String(info.text ?? '').length >= 200;
      d.sendJson({ ok: true, key, messageId, info });
    } catch (error) {
      d.sendJson({ ok: false, error: `获取消息详情失败：${error?.message ?? error}` }, 500);
    }
  };

  // ── 合并转发消息查询端点（MCP qq_get_forward_msg 走这里） ────────────
  routes['GET /api/socialV2/forward-message'] = async ({ req, url }) => {
    const key = String(url.searchParams.get('key') ?? '').trim();
    const id = String(url.searchParams.get('id') ?? '').trim();
    const agentToken = String(req.headers['x-agent-token'] ?? '').trim();
    const keyMatch = /^(group|private):(\d+)$/.exec(key);
    if (!keyMatch) { d.sendJson({ ok: false, error: 'key 格式应为 group:群号 或 private:QQ号' }, 400); return; }
    if (!id) { d.sendJson({ ok: false, error: 'id 不能为空' }, 400); return; }
    if (d.getCurrentMode() !== 'reserved2') {
      d.sendJson({ ok: false, error: '合并转发查看仅 reserved2 模式可用' }, 403);
      return;
    }
    if (!agentToken) {
      d.sendJson({ ok: false, error: 'reserved2 模式读取合并转发必须携带 agent token' }, 403);
      return;
    }
    if (!d.agentTokenOk(key, agentToken)) {
      d.sendJson({ ok: false, error: 'agent token 无效' }, 403);
      return;
    }
    const kind = keyMatch[1];
    const num = Number(keyMatch[2]);
    if (!Number.isFinite(num) || num <= 0 || !d.modeAllowed(key, kind, num, d.getCfg(), d.getCurrentMode())) {
      d.sendJson({ ok: false, error: '当前模式不允许读取该会话' }, 403);
      return;
    }
    if (!d.v2ToolEnabled('getForwardMsg')) {
      d.sendJson({ ok: false, error: '工具未启用：qq_get_forward_msg' }, 403);
      return;
    }
    // 安全边界：只允许读取本会话确实收到过的 forward id，防止 AI 任意探测/跨会话读取。
    // 见过去重集是 APP_STATE 里那份共享 Map（入站时也会登记），必须用引用而不是副本。
    const seenForwardIds = d.seenForwardIds;
    const st = d.getSocialV2State(key);
    const seenInRecent = (st?.recentMessages || []).some((m) => Array.isArray(m?.forwardIds) && m.forwardIds.includes(id));
    const seenInUnread = (st?.unread || []).some((m) => Array.isArray(m?.forwardIds) && m.forwardIds.includes(id));
    const seenInMemory = seenForwardIds.get(key)?.has(id) === true;
    if (!seenInRecent && !seenInUnread && !seenInMemory) {
      d.sendJson({ ok: false, error: '该转发消息 id 不在当前会话可见范围内，拒绝读取' }, 404);
      return;
    }
    try {
      const data = await d.botRaw('get_forward_msg', { id });
      const formatted = d.formatForwardResponse(data);
      const remember = (fid) => {
        if (!fid) return;
        let set = seenForwardIds.get(key);
        if (!set) {
          set = new Set();
          seenForwardIds.set(key, set);
        }
        set.add(fid);
        if (set.size > 1000) {
          for (const old of set) {
            set.delete(old);
            if (set.size <= 1000) break;
          }
        }
      };
      // 把本层出现的嵌套 forward id 登记为“本会话已见过”，AI 后续可直接再次读取。
      for (const m of formatted.messages || []) {
        for (const fid of m.nestedForwardIds || []) remember(fid);
      }
      // 抓取嵌套转发的前几条作为预览，让 AI 不需要二次调用也能先看到内容。
      const nestedPreviews = [];
      const nestedIds = [];
      const seenNested = new Set();
      for (const m of formatted.messages || []) {
        for (const fid of m.nestedForwardIds || []) {
          if (!seenNested.has(fid) && nestedIds.length < 5) {
            seenNested.add(fid);
            nestedIds.push(fid);
          }
        }
      }
      for (const fid of nestedIds) {
        try {
          const ndata = await d.botRaw('get_forward_msg', { id: fid });
          const nfmt = d.formatForwardResponse(ndata, { maxMessages: 3, maxCharsPerMessage: 120 });
          for (const nm of nfmt.messages || []) {
            for (const nfid of nm.nestedForwardIds || []) remember(nfid);
          }
          nestedPreviews.push({ id: fid, ...nfmt });
        } catch (error) {
          d.log(`嵌套转发预览失败 ${key} ${fid}:`, error?.message ?? error);
          nestedPreviews.push({ id: fid, error: error?.message ?? '嵌套转发读取失败' });
        }
      }
      d.sendJson({ ok: true, key, id, ...formatted, nestedPreviews });
    } catch (error) {
      d.log(`合并转发查询失败 ${key} ${id}: ${error?.message ?? error}`);
      d.sendJson({ ok: false, error: `合并转发查询失败：${error?.message ?? error}` }, 500);
    }
  };

  routes['POST /api/socialV2/forward-media'] = async ({ req }) => {
    const body = await d.readBody();
    const key = String(body.key ?? '').trim();
    const media = Array.isArray(body.media) ? body.media : [];
    if (!key) { d.sendJson({ ok: false, error: 'key 不能为空' }, 400); return; }
    if (req.headers['x-agent-token'] && !d.agentTokenOk(key, req.headers['x-agent-token'])) { d.sendJson({ ok: false, error: 'agent token 无效' }, 403); return; }
    if (req.headers['x-agent-token'] && !d.v2SessionAllowed(key)) { d.sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403); return; }
    if (req.headers['x-agent-token'] && !d.v2ToolEnabled('getForwardMsg')) { d.sendJson({ ok: false, error: '工具未启用：qq_get_forward_msg' }, 403); return; }
    if (d.getCurrentMode() !== 'reserved2') { d.sendJson({ ok: false, error: '转发媒体读取仅 reserved2 模式可用' }, 403); return; }
    if (!media.length) { d.sendJson({ ok: true, key, media: [], images: [] }); return; }
    try {
      const images = await d.fetchMediaData(media);
      d.sendJson({ ok: true, key, media, images });
    } catch (error) {
      d.log(`转发媒体读取失败 ${key}:`, error?.message ?? error);
      d.sendJson({ ok: false, error: `转发媒体读取失败：${error?.message ?? error}` }, 500);
    }
  };

  routes['GET /api/socialV2/active-members'] = async ({ req, url }) => {
    const key = String(url.searchParams.get('key') ?? '').trim();
    const limit = Math.min(20, Math.max(1, Number(url.searchParams.get('limit')) || 10));
    if (!key) { d.sendJson({ ok: false, error: 'key 不能为空' }, 400); return; }
    if (req.headers['x-agent-token'] && !d.agentTokenOk(key, req.headers['x-agent-token'])) { d.sendJson({ ok: false, error: 'agent token 无效' }, 403); return; }
    if (req.headers['x-agent-token'] && !d.v2SessionAllowed(key)) { d.sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403); return; }
    if (req.headers['x-agent-token'] && !d.v2ToolEnabled('getActiveMembers')) { d.sendJson({ ok: false, error: '工具未启用：qq_get_active_members' }, 403); return; }
    const st = d.getSocialV2State(key);
    const map = new Map();
    for (const m of st.recentMessages) {
      if (!m || m.isSelf) continue;
      const uid = m.userId ? String(m.userId) : '';
      const key2 = uid || String(m.sender || '未知');
      const cur = map.get(key2) || { sender: m.sender || key2, userId: uid || undefined, count: 0, lastTime: 0, isOwner: !!m.isOwner };
      if (!cur.userId && uid) cur.userId = uid;
      cur.count += 1;
      if (m.time > cur.lastTime) cur.lastTime = m.time;
      if (m.isOwner) cur.isOwner = true;
      map.set(key2, cur);
    }
    const members = [...map.values()].sort((a, b) => b.count - a.count || b.lastTime - a.lastTime).slice(0, limit);
    d.sendJson({ ok: true, key, members });
  };

  // ── 群成员列表（v2 读工具；替代只有 closed-agent 才能用的旧只读工具）────────
  //
  // 为什么需要这一条：qq-chat-v2 预设第 6 条明确要求「QQ 号从 qq_get_group_members 的
  // user_id 拿」，但旧版是无令牌工具、在 reserved2 下必然 403 —— 模型被自己的提示词
  // 引到一个永远失败的工具上（实测 turn10 白烧一步）。这里给它一个带会话令牌的 v2 形态。
  routes['GET /api/socialV2/group-members'] = async ({ req, url }) => {
    const key = String(url.searchParams.get('key') ?? '').trim();
    const limit = Math.min(100, Math.max(1, Number(url.searchParams.get('limit')) || 50));
    if (!key) { d.sendJson({ ok: false, error: 'key 不能为空' }, 400); return; }
    const groupMatch = /^group:(\d+)$/.exec(key);
    if (!groupMatch) { d.sendJson({ ok: false, error: '群成员只能按 group:群号 查询' }, 400); return; }
    if (req.headers['x-agent-token'] && !d.agentTokenOk(key, req.headers['x-agent-token'])) { d.sendJson({ ok: false, error: 'agent token 无效' }, 403); return; }
    // ⚠️ 白名单/模式判定**不能**挂在「有令牌」条件里：closed-agent 的代理调用本来就不带令牌
    // （它走的是操作者路径），只按 header 判断会让它拿任意群号去枚举成员 ——
    // 那正是旧 qq_get_group_members 明确防住的事（先 legacyReadToolAllowed 再 isAllowed）。
    //
    // 也不能直接用 v2SessionAllowed：它的 closed-agent 分支只放行 `private:<ownerQQ>`，
    // 于是「管理员在私聊里让 AI 看看某群成员」会 403 —— 那是旧工具本来支持的能力，
    // 属于这次改动不该带走的回归。所以 closed-agent 下按**同样严格的白名单**放行群读取。
    const currentMode = d.getCurrentMode();
    const cfg = d.getCfg();
    const groupMembersAllowed = currentMode === 'closed-agent'
      ? d.allowed('group', Number(groupMatch[1]), cfg)
      : d.v2SessionAllowed(key);
    if (!groupMembersAllowed) { d.sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403); return; }
    if (req.headers['x-agent-token'] && !d.v2ToolEnabled('getGroupMembers')) { d.sendJson({ ok: false, error: '工具未启用：qq_get_group_members' }, 403); return; }
    const groupId = Number(groupMatch[1]);
    try {
      let response;
      try {
        response = await d.botRequest('get_group_member_list', { group_id: groupId });
      } catch (wsError) {
        // 与表情库同步同一条原则：WS 挂了不代表网关挂了，读接口走 HTTP 兜底。
        response = await d.onebotHttpAction('get_group_member_list', { group_id: groupId });
      }
      const payload = response && typeof response === 'object' && response.data !== undefined ? response.data : response;
      const raw = Array.isArray(payload) ? payload : (Array.isArray(payload?.data) ? payload.data : null);
      if (!raw) { d.sendJson({ ok: false, error: '网关返回的成员列表格式异常，已拒绝' }, 502); return; }
      const members = raw.slice(0, limit).map((m) => ({
        userId: m?.user_id != null ? String(m.user_id) : '',
        nickname: d.truncateText(String(m?.nickname ?? ''), 40),
        card: d.truncateText(String(m?.card ?? ''), 40),
        ...(m?.role ? { role: String(m.role) } : {})
      })).filter((m) => m.userId);
      d.sendJson({ ok: true, key, count: raw.length, returned: members.length, truncated: raw.length > members.length, members });
    } catch (error) {
      d.log(`群成员查询失败 ${key}: ${error?.message ?? error}`);
      d.sendJson({ ok: false, error: `获取群成员失败：${error?.message ?? error}` }, 500);
    }
  };

  return routes;
}