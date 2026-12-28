// createSendOperatorRoutes：操作者发送通道（CLI / 控制台，凭 consoleToken）
// 语音 /api/voice/send 与 /api/send/voice、文件 /api/file/send 与 /api/send/file，4 个 pathname、2 个 handler。
// 分层与 /api/send/*（agent 通道）不同：操作者可能不在任何 QQ 会话里，所以不套会话/模式闸门，
// 但白名单（modeAllowed）+ 频次预算（voiceBudgetCheck / fileBudgetCheck）+ 文件名/敏感词审计一个都不少。
// 两个 /api/send/* 别名是 AI 工具入口：带 x-agent-token 时一律 403 打回，让它走 /api/socialV2/send-*，
// 避免 AI 借操作者通道绕过「只能发自己会话」的限制——这条判据别动。
// cfg 走 deps.cfg 按引用（config 热重载会换对象）；currentMode 是模块级 let，必须每次读，
// 所以注入的是 deps.getCurrentMode()，不是值拷贝（拷了会一直按启动时的模式判白名单）。

export function createSendOperatorRoutes(deps) {
  return {
    'POST /api/voice/send': (ctx) => H0(deps, ctx),
    'POST /api/send/voice': (ctx) => H0(deps, ctx),
    'POST /api/file/send': (ctx) => H1(deps, ctx),
    'POST /api/send/file': (ctx) => H1(deps, ctx),
  };
}

// 三个共用小段（voice / file 两条通道判据一字不差，抽出来免得克隆守卫报「同一段代码两份」）：
// readTargetKey 取目标（target 优先，CLI 老参数叫 key）；parseTargetKeyOr400 解析失败当场 400；
// allowedOr403 走白名单，拒绝时把群/私聊名单一起回给调用方（否则用户不知道该把谁加进 config.json）。
const readTargetKey = (body) => String(body.target ?? body.key ?? '').trim();
const parseTargetKeyOr400 = (deps, key) => {
  const parsed = deps.parseTargetKey(key);
  if (!parsed) {
    deps.sendJson({ ok: false, error: 'target 格式应为 group:群号 或 private:QQ号' }, 400);
    return null;
  }
  return parsed;
};
const allowedOr403 = (deps, key, parsedTarget) => {
  if (deps.modeAllowed(key, parsedTarget.kind, Number(parsedTarget.id), deps.cfg, deps.getCurrentMode())) return true;
  const a = deps.cfg.allow ?? {};
  deps.sendJson({
    ok: false,
    error: `目标 ${key} 不在白名单内（config.json allow.groups / allow.private：群 ${(a.groups ?? []).join(', ') || '空'}；私聊 ${(a.private ?? []).join(', ') || '空'}）`
  }, 403);
  return false;
};
// 路径解析（音频/文件同一套错法：解析不到就 400 并把原因回给调用方，不要 500 让 CLI 以为是服务器挂了）
const resolveOr400 = (deps, resolve, raw) => {
  try {
    return resolve(raw);
  } catch (error) {
    deps.sendJson({ ok: false, error: error?.message ?? String(error) }, 400);
    return null;
  }
};
// 探测不合格（超长/超大/格式不支持）→ 400 带具体原因；两条通道都靠这一句收口
const okOr400 = (deps, probe) => {
  if (probe.ok) return true;
  deps.sendJson({ ok: false, error: probe.error }, 400);
  return false;
};

// AI 工具入口守卫：/api/send/voice|file 是操作者通道的老别名，带 x-agent-token 说明是 AI 走错了门，
// 一律 403 打回去走 /api/socialV2/send-*（那里才有「只能发自己会话」的判据）。
const blockAgentAlias = (deps, pathname, alias, socialPath, agentToken) => {
  if (!(pathname === alias && agentToken)) return false;
  deps.sendJson({ ok: false, error: `AI 请改用 ${socialPath}（带 key + token）` }, 403);
  return true;
};

// 两条通道共用的前置闸门：target 解析 → 白名单 → 路径解析，任一不过就自己 400/403 并回 null。
// voice 与 file 只差「用哪个 resolve 函数」，所以闸门合一，判据一处维护（漏改一条就等于只拦了半边门）。
const gateTarget = (deps, body, resolve) => {
  const key = readTargetKey(body);
  const parsedTarget = parseTargetKeyOr400(deps, key);
  if (!parsedTarget) return null;
  if (!allowedOr403(deps, key, parsedTarget)) return null;
  const resolved = resolveOr400(deps, resolve, body.file ?? body.path ?? '');
  if (!resolved) return null;
  return { key, parsedTarget, resolved };
};

const H0 = async (deps, ctx) => {
  const { req, url } = ctx;
  const body = await deps.readBody();
  const agentToken = String(req.headers['x-agent-token'] ?? '').trim();
  const voice = deps.voiceCfg();
  // 注意：这里是**操作者通道**（CLI / 控制台面板 / 图形界面），由控制台令牌鉴权。
  // socialV2.voice.enabled 是「AI 能不能发语音」的总闸，不该连你手动试发一起关掉——
  // 否则"默认不启用"会变成"谁都发不了"，连放音频试一下都做不到。
  // AI 通道的开关在 /api/socialV2/send-voice 里单独判定。
  // /api/send/voice 是 AI 工具入口：带 agent token 时一律按 agent 规则走，
  // 避免 AI 借用操作者通道绕过「只能发自己会话」的限制。
  if (blockAgentAlias(deps, url.pathname, '/api/send/voice', '/api/socialV2/send-voice', agentToken)) return;
  const gate = gateTarget(deps, body, deps.resolveVoicePathForOperator);
  if (!gate) return;
  const { key, resolved } = gate;
  // 音量参数先校验（写错了当场告诉你，不要等到发的时候才炸）
  try {
    deps.resolveAudioProcessing({
      volume: body.volume ?? voice.defaultVolume,
      normalize: body.normalize === true,
      loudness: body.loudness ?? voice.loudness
    });
  } catch (error) {
    deps.sendJson({ ok: false, error: error.message }, 400);
    return;
  }
  const probe = await deps.inspectAudio(resolved.path, { maxBytes: voice.maxBytes, maxSeconds: voice.maxSeconds });
  if (!okOr400(deps, probe)) return;
  const preview = {
    key,
    file: resolved.path,
    via: resolved.via,
    bytes: probe.size,
    duration: probe.duration,
    codec: probe.codec,
    detail: deps.describeAudio(probe),
    warnings: probe.warnings ?? [],
    limits: { maxSeconds: voice.maxSeconds, maxBytes: voice.maxBytes, maxPerMinute: voice.maxPerMinute, maxPerHour: voice.maxPerHour }
  };
  if (body.dryRun === true) { deps.sendJson({ ok: true, dryRun: true, ...preview }); return; }
  const now = Date.now();
  try {
    deps.voiceBudgetCheck('operator:cli', voice);
    const sent = await deps.sendVoiceV2(key, resolved.path, {
      guard: false,
      audit: true,
      audio: {
        volume: body.volume ?? voice.defaultVolume,
        normalize: body.normalize === true,
        loudness: body.loudness ?? voice.loudness
      }
    });
    deps.voiceBudgetCommit('operator:cli', now);
    deps.log(`[voice] (操作者) ${key} 已发送语音 ${deps.basename(resolved.path)} (${sent.detail}${sent.audioMode === 'original' ? '' : '，' + sent.audioProcessing}, messageId=${sent.messageId ?? '?'})`);
    deps.appendActivity(`${key} [voice] (操作者) 发送语音 ${deps.basename(resolved.path)} (${sent.detail})`);
    // CLI 默认要落地校验（--verify 之外也能给出可信证据）；readback 仅在做"收到的语音"实验时用。
    const verification = body.verify === false ? null : await deps.verifyVoiceMessageSent(sent.messageId);
    let readbackText = null;
    if (body.readback === true && sent.messageId) {
      try {
        const httpUrl = String(deps.cfg.snowluma?.httpUrl || 'http://127.0.0.1:3000').replace(/\/+$/, '');
        const res = await fetch(`${httpUrl}/fetch_ptt_text`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            ...(deps.cfg.snowluma?.accessToken ? { authorization: `Bearer ${deps.cfg.snowluma.accessToken}` } : {})
          },
          body: JSON.stringify({ message_id: String(sent.messageId) }),
          signal: AbortSignal.timeout(30000)
        });
        const rb = await res.json().catch(() => ({}));
        if (res.ok && rb.status === 'ok' && rb.retcode === 0) readbackText = rb.data?.text ?? '';
      } catch (error) {
        deps.log(`[voice] 转写回读失败：${error?.message ?? error}`);
      }
    }
    deps.sendJson({
      ok: true,
      ...preview,
      messageId: sent.messageId,
      verified: verification?.confirmed === true,
      readback: readbackText,
      audioProcessing: sent.audioProcessing,
      volume: sent.volume,
      loudness: sent.loudness
    });
  } catch (error) {
    deps.sendJson({ ok: false, error: error?.message ?? String(error) }, 500);
  }
  return;
};

const H1 = async (deps, ctx) => {
  const { req, url } = ctx;
  const body = await deps.readBody();
  const agentToken = String(req.headers['x-agent-token'] ?? '').trim();
  const fileC = deps.fileCfg();
  if (blockAgentAlias(deps, url.pathname, '/api/send/file', '/api/socialV2/send-file', agentToken)) return;
  const gate = gateTarget(deps, body, deps.resolveFilePathForOperator);
  if (!gate) return;
  const { key, parsedTarget, resolved } = gate;
  const probe = deps.inspectSendFile(resolved.path, fileC);
  if (!okOr400(deps, probe)) return;
  const preview = {
    key,
    file: resolved.path,
    via: resolved.via,
    name: deps.sanitizeSendFileName(body.name, probe.name),
    bytes: probe.size,
    ext: probe.ext,
    // 语义差异写进回执里，避免"发到群里怎么聊天里没弹出来"这种误解
    mode: parsedTarget.kind === 'private' ? 'private-message' : 'group-file',
    limits: { maxBytes: fileC.maxBytes, maxPerMinute: fileC.maxPerMinute, maxPerHour: fileC.maxPerHour }
  };
  if (body.dryRun === true) { deps.sendJson({ ok: true, dryRun: true, ...preview }); return; }
  const now = Date.now();
  try {
    deps.fileBudgetCheck('operator:cli:file', fileC);
    const sent = await deps.sendFileV2(key, resolved.path, { name: preview.name, guard: false, audit: true });
    deps.fileBudgetCommit('operator:cli:file', now);
    deps.log(`[file] (操作者) ${key} 已发送文件 ${sent.name} (${deps.formatBytes(sent.bytes)}，${sent.mode}，fileId=${sent.fileId ?? '?'})`);
    deps.appendActivity(`${key} [file] (操作者) 发送文件 ${sent.name}`);
    const verification = body.verify === false
      ? null
      : await deps.verifyFileUploadedV2(parsedTarget.kind, Number(parsedTarget.id), sent.fileId);
    deps.sendJson({
      ok: true,
      ...preview,
      fileId: sent.fileId,
      mode: sent.mode,
      detail: sent.detail,
      verified: verification?.confirmed === true
    });
  } catch (error) {
    deps.sendJson({ ok: false, error: error?.message ?? String(error) }, 500);
  }
  return;
};
