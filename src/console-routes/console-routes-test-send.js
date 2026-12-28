// 测试发送：POST /api/test-send（控制台上「手动发一条试试」）。
//
// 2026-12-15 第 66 刀从 startConsoleServer 整段搬出，逻辑零改动：
// 返回 true = 已处理，false = 未命中，交给下游端点。
//
// 这是**真实外发路径**，四道闸一道都不能跳过、也不能换顺序：
//   ① cleanOutbound  洗文本（脏话/敏感改写），不 ok 直接 403
//   ② guardEgress    统一出口检查（2026-12-06 加的，测试发送也必须走）
//   ③ allowed        白名单
//   ④ modeAllowed    当前模式是否允许往这个会话发
// 少任何一道，"在控制台点一下"就变成绕过所有约束直接往 QQ 推消息。
//
// 两个注入用 getter，不是随手写成值：
// - getCurrentMode：currentMode 是 let 且会被 DSH 真实模式改写，值注入会拿到启动那一刻的旧值
// - getBot：bot 定义在本路由装配点之后一万六千行，值注入启动即 TDZ

export function createTestSendRoutes({
  sendJson,
  readBody,
  cfg,
  STATE_DIR,
  cleanOutbound,
  guardEgress,
  allowed,
  modeAllowed,
  buildSdkOutSegments,
  redactKnownTokensOnly,
  openRecallWindow,
  log,
  getCurrentMode,
  getBot
}) {
  return function handleTestSend({ req, url }) {
    if (!(req.method === 'POST' && url.pathname === '/api/test-send')) return false;

    return (async () => {
      const body = await readBody();
      const kind = body.kind === 'private' ? 'private' : 'group';
      const id = Number(body.id);
      const message = String(body.message ?? '').trim();
      if (!Number.isFinite(id) || id <= 0) { sendJson({ ok: false, error: '目标 id 无效' }, 400); return true; }
      if (!message) { sendJson({ ok: false, error: '消息不能为空' }, 400); return true; }

      const cleanedTest = cleanOutbound(`${kind}:${id}`, message);
      if (!cleanedTest.ok) { sendJson({ ok: false, error: cleanedTest.error }, 403); return true; }

      // 2026-12-06 统一出口检查：/api/test-send 也是真实外发路径，不能绕过。
      const egressTest = guardEgress(STATE_DIR, {
        text: cleanedTest.text,
        // 2026-12-26：审计里必须能和小吉本人说的话区分开。现场踩坑：17:22/17:25 两次测试发送
        // 都签成「小吉」，用户以为是她自己莫名其妙连问「在吗」，翻会话记录却找不到（它不经 DSH）。
        who: '小吉(测试)',
        target: String(id),
        channel: 'qq',
        action: 'send_message',
        cfg
      });
      if (!egressTest.ok) { sendJson({ ok: false, error: '出口检查拦截：' + egressTest.reason }, 403); return true; }

      const currentMode = typeof getCurrentMode === 'function' ? getCurrentMode() : undefined;
      if (!allowed(kind, id, cfg)) {
        sendJson({ ok: false, error: `目标不在白名单内（${kind} ${id}），请先加入白名单` }, 403);
        return true;
      }
      if (!modeAllowed(`${kind}:${id}`, kind, id, cfg, currentMode)) {
        sendJson({ ok: false, error: `当前模式（${currentMode}）不允许向 ${kind}:${id} 发送测试消息` }, 403);
        return true;
      }

      try {
        // 不额外判 bot 是否为空：原逻辑里 bot 为 null 会直接抛，走下面 catch 变 500，
        // 加一个 503 分支就是行为变更。
        const bot = typeof getBot === 'function' ? getBot() : null;
        // 复用 buildSdkOutSegments：[[face:xx]] → 真 QQ 表情段，文本照常转义（与 sendToQQ 一致）。
        const testSegs = buildSdkOutSegments(redactKnownTokensOnly(egressTest.text));
        const result = kind === 'private'
          ? await bot.sendPrivateMessage(id, testSegs)
          : await bot.sendGroupMessage(id, testSegs);
        log(`控制台：测试发送 ${kind}:${id} 成功（测试通道，非小吉本人生成）`);
        const testMid = result?.message_id ?? result?.data?.message_id ?? result?.messageId ?? result?.data?.messageId;
        if (testMid !== undefined && testMid !== null && testMid !== '') {
          try { openRecallWindow(STATE_DIR, { messageId: String(testMid), target: String(id), channel: 'qq', at: Date.now() }, { cfg }); } catch { /* 记账失败不影响发送 */ }
        }
        sendJson({ ok: true, kind, id, message_id: result?.message_id ?? result });
      } catch (error) {
        sendJson({ ok: false, error: `发送失败: ${error?.message ?? error}` }, 500);
      }
      return true;
    })();
  };
}