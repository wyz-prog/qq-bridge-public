// 社交 v2 外发端点的公共闸门（2026-12-14）
//
// 由来：jscpd 复制粘贴门禁点名了三处同构代码——
//   console-routes-media-send（voice/file/sticker/image/memeTaste）、
//   console-routes-social-wake（wake 的模式准入 + 白名单）、
//   console-routes-social-study（study 的 header token 三连）。
// 同一段闸门抄三份，改一处必然漏两处，所以合到这里，只留一份。
//
// 约定：返回 null / false 表示「已经回过响应」，调用方直接 return，不要再拼错误信息。

// 会话 id + 模式白名单：key 解析失败 400，id 不合法或白名单外 403。
export function requireSendTarget(d, key) {
  const keyMatch = /^(group|private):(\d+)$/.exec(key);
  if (!keyMatch) { d.sendJson({ ok: false, error: 'key 格式应为 group:群号 或 private:QQ号' }, 400); return null; }
  const kind = keyMatch[1];
  const id = Number(keyMatch[2]);
  if (!Number.isFinite(id) || id <= 0 || !d.modeAllowed(key, kind, id, d.getCfg(), d.getCurrentMode())) {
    d.sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403);
    return null;
  }
  return { kind, id };
}

// header token 三连：没带 header 就整体跳过（老通道不带 token），带了就必须验通。
// check: 'tokenCanSendTo'（能发这个会话的 token）| 'agentTokenOk'（通用 agent token）
export function headerTokenGate(d, req, key, { tool, label, check = 'tokenCanSendTo' }) {
  const h = req.headers['x-agent-token'];
  if (h && !d[check](key, h)) { d.sendJson({ ok: false, error: 'agent token 无效' }, 403); return false; }
  if (h && !d.v2SessionAllowed(key)) { d.sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403); return false; }
  if (h && !d.v2ToolEnabled(tool)) { d.sendJson({ ok: false, error: `工具未启用：${label}` }, 403); return false; }
  return true;
}

// body token 四连（voice/file 这类老接口把 token 放在 body 里）：缺 token 直接 403。
export function requireBodyTokenSend(d, key, token, { tool, label }) {
  if (!token) { d.sendJson({ ok: false, error: 'reserved2 模式发送必须携带 agent token' }, 403); return false; }
  if (!d.tokenCanSendTo(key, token)) { d.sendJson({ ok: false, error: 'agent token 无效' }, 403); return false; }
  if (!d.v2ToolEnabled(tool)) { d.sendJson({ ok: false, error: `工具未启用：${label}` }, 403); return false; }
  if (!d.v2SessionAllowed(key)) { d.sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403); return false; }
  return true;
}

// 读 body + 取 key + 群聊额度硬闸门。唤醒侧已经拦过一次，这里是同回合内花超的兜底。
// 只拦群聊，私聊完全不受影响（见 groupBudgetOf 的 key 判断）。
export async function readSendTargetBody(d) {
  const body = await d.readBody();
  const key = String(body.key ?? '').trim();
  const budgetDenied = d.groupBudgetSendError(key);
  if (budgetDenied) { d.sendJson({ ok: false, error: budgetDenied }, 403); return null; }
  return { body, key };
}
