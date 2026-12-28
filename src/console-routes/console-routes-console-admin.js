// 控制台管理面板族：七条路由（health-alerts / token / notify-ai / context /
// refine-experiences GET+POST / refine-rollback）整族搬出。
// （2026-12-15 从 bridge.js 搬出，第五十四刀）
//
// 为什么当成一族：这七条是「人在控制台里管的那些事」—— 看守护健康、改访问令牌、
// 给某个会话的 DSH 投递后台提醒、看家会话上下文水位、精炼/回滚经验库。
// 它们在 bridge.js 里原本散成四段 if（13116 / 13594 / 13797 / 14360-14432），
// 中间夹着别的端点，但共用同一批控制台依赖（sendJson / readBody / cfg / STATE_DIR）。
// 散着放的结果是：改一处口径要跳四段，谁也不知道另外三段还在不在。
//
// 搬出时必须保住的七条：
//   ① health-alerts 不弹系统通知：告警只进控制台；自愈后 health-watch 把 level 写回 OK，
//      列表自然变空，不需要「已读」；链尾告警来自 state/model-chain-tail.json，
//      与 health-watch 的 targets 不同源，必须单独放 chainTail 并标 source，绝不混成一个数。
//   ② token 三档校验顺序固定：<16 位 → >128 位 → 字符集；留空才随机生成。
//      手动令牌写 config.json（用户可见可再改），随机令牌写 state/console-token 并清空
//      config 里的手动值 —— 两处不一致会出现「重启后令牌自己变了」。
//      完整令牌不进日志。
//   ③ notify-ai 的六道闸顺序固定：key/message 非空 → key 形状 → id>0 → 模式白名单 →
//      会话已存在或白名单 → DSH 可用（503）。reserved2 必须把【会话 key】和【会话令牌】
//      明写进提醒正文（弱档模型会去抄 schema 里的格式样例）。
//      投递前登记 silentTurns，失败要 popSilent 撤销，否则这条会话会永久少一次静默额度。
//   ④ context 文件缺失不是 500：dsh-guard 还没跑过也是一种状态，回 ok:true + note。
//      ratio 在服务端算好（前端别在两处各算一遍）；measurable=false 表示只是兜底估计。
//   ⑤ refine GET 是 dryRun 预览（不落盘），POST 才真精炼（自动快照可回滚），
//      POST 带 dryRun=true 退化成预览；三个端点都附 backups 列表，回滚才有得选。
//   ⑥ 错误一律走 `String((e && e.message) || e)`，不吞成空字符串 —— 控制台要看得见原因。
//   ⑦ cfg 走 getCfg() 现取、consoleToken 走 getter + setter：两者都是可变状态，
//      按值注入等于把「改了令牌但下一条请求还在用旧值」写进代码。
//
// 拆法（单函数 ≤100 有效行，size-gate 硬线）：每个 handler 一段独立函数，
// 共用段抽 helper（chainTailOf / tokenShapeError / notifyGate / trackSilent / notifyPrompt），
// createConsoleAdminRoutes 只剩一张路由表。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const errText = (e) => String((e && e.message) || e);

// ── ① 守护健康 ────────────────────────────────────────────────
// 链尾告警（2026-11-30）：模型链全链回绕仍无档的事件，30 分钟内可见。
// 同源约定：这一项来自 state/model-chain-tail.json，与 health-watch 的 targets 不同源，
// 故单独放 chainTail 字段并标 source，绝不与守护健康混成一个数。
const CHAIN_TAIL_WINDOW_MS = 30 * 60_000;

// 窗口判据写成 `at > 现在 - 窗口`（而不是 `at > 0 && 现在 - at < 窗口`）：
// 两者对有限数字等价（at<=0 一律落在窗口外，因为「现在」远大于窗口），
// 但写成单个比较后边界只有一个点，钉住 Date.now 就能把这个边界测准。
function chainTailOf(d) {
  try {
    const t = JSON.parse(fs.readFileSync(path.join(d.STATE_DIR, 'model-chain-tail.json'), 'utf8'));
    if (Number(t?.at) > Date.now() - CHAIN_TAIL_WINDOW_MS) {
      return { ...t, source: 'modelChain' };
    }
  } catch { /* 无文件或损坏：不告警 */ }
  return null;
}

// 为什么不再弹 Windows 通知：用户明确要求告警只进控制台「杂项管家」；
// 自愈后 health-watch 把 level 写回 OK，这里返回的列表自然变空，不需要「已读」。
function healthAlerts(d) {
  const latest = d.readJsonSafe(path.join(d.STATE_DIR, 'health', 'latest.json'), { targets: {} });
  const targets = Object.entries(latest.targets || {}).map(([name, v]) => ({ name, ...(v || {}) }));
  d.sendJson({ ok: true, savedAt: latest.savedAt || null, targets, chainTail: chainTailOf(d) });
}

// ── ② 控制台访问令牌（可手动修改/生成随机） ──────────────────
// 三档顺序焊死：太短 → 太长 → 字符集。调换顺序会让「太短且含非法字符」报错文案变掉。
function tokenShapeError(t) {
  if (t.length < 16) return '控制台访问令牌至少需要 16 位；留空可生成随机令牌';
  if (t.length > 128) return '控制台访问令牌不能超过 128 位';
  if (!/^[A-Za-z0-9_-]+$/.test(t)) return '控制台访问令牌只能包含字母、数字、下划线或短横线';
  return null;
}

async function updateToken(d) {
  const body = await d.readBody();
  const given = String(body.token ?? '').trim();
  const generated = !given;
  const newToken = generated ? crypto.randomBytes(24).toString('hex') : given;
  const error = tokenShapeError(newToken);
  if (error) return d.sendJson({ ok: false, error }, 400);
  const configFile = path.join(d.ROOT, 'config.json');
  const file = d.readConfigObject(configFile);
  // 手动令牌写入 config.json（用户可见、可再改）；随机令牌写入 state/console-token 并清空 config 中的手动值。
  file.consoleToken = generated ? '' : newToken;
  d.atomicWriteJson(configFile, file);
  const cfg = d.getCfg();
  cfg.consoleToken = generated ? '' : newToken;
  d.atomicWriteText(path.join(d.STATE_DIR, 'console-token'), newToken);
  d.setConsoleToken(newToken);
  d.log(`控制台：访问令牌已${generated ? '重新生成' : '手动修改'}（不记录完整值）`);
  d.sendJson({ ok: true, token: newToken, generated });
}

// ── ③ 后台控制端引导：向指定会话的 DSH agent 投递提醒 ────────
// 六道闸顺序固定，返回 null 表示全部通过，否则给出 { error, code }。
function notifyGate(d, key, message) {
  if (!key || !message) return { error: 'key 和 message 不能为空', code: 400 };
  const keyMatch = /^(group|private):(\d+)$/.exec(key);
  if (!keyMatch) return { error: 'key 格式应为 group:群号 或 private:QQ号', code: 400 };
  const kind = keyMatch[1];
  const id = Number(keyMatch[2]);
  if (!Number.isFinite(id) || id <= 0) return { error: 'id 无效', code: 400 };
  const cfg = d.getCfg();
  const currentMode = d.getCurrentMode();
  if (!d.modeAllowed(key, kind, id, cfg, currentMode)) {
    return { error: `该会话不在当前模式（${currentMode}）允许范围内`, code: 403 };
  }
  if (!d.getSessions()[key] && !d.allowed(kind, id, cfg)) {
    return { error: '该会话不在白名单内，且尚未创建', code: 403 };
  }
  if (!d.isDshReady()) return { error: 'DSH 当前不可用，请稍后再试', code: 503 };
  return null;
}

// 投递前在 silentTurns 里登记一条，返回撤销函数。
// 撤销只删自己那条（按 id 过滤），否则会把别的后端提醒的静默额度一起吃掉。
function trackSilent(d, sessionId) {
  const silentTurns = d.getSilentTurns();
  const silentId = Date.now() + '-' + Math.random().toString(36).slice(2, 8);
  const arr = silentTurns.get(sessionId) ?? [];
  silentTurns.set(sessionId, [...arr, { id: silentId, ts: Date.now() }]);
  return () => {
    const list = silentTurns.get(sessionId) ?? [];
    const next = list.filter((x) => x.id !== silentId);
    if (next.length > 0) silentTurns.set(sessionId, next);
    else silentTurns.delete(sessionId);
  };
}

// 提醒正文：角色卡前缀 +（二代）会话 key/令牌 + 工具真名 + 本体 + 收尾口径。
// 二代必须带会话令牌，否则 AI 调用任何 MCP 状态/发送工具都会被拒。
// key 也一样必须明写：只给令牌不给 key，弱档模型会去抄 schema 里的「group:群号」（2026-11-12）。
function notifyPrompt(d, key, message, isV2) {
  const roleState = d.readRoleState();
  const roleLine = roleState.role ? `【当前角色】${roleState.role}（完整角色卡请调用 qq_get_prompt 查看；你这轮如果还没读过完整人设，先读一次再开口——说话方式、口头禅、梗全在里面，只读一次别反复调）\n\n` : '';
  let tokenLine = '';
  if (isV2) {
    const stV2 = d.getSocialV2State(key);
    tokenLine = `【会话 key】${key}（调工具时 key 参数（有的工具叫 groupId）原样填 ${key}，不要填格式样例）\n`
      + `【会话令牌】${stV2.agentToken}（调用二代状态/发送工具时请在参数中带上此令牌）\n\n`;
  }
  const modeTail = isV2
    ? `当前是二代仿真模式：你的文本输出不会自动发送到 QQ；如果需要在群里发言，请使用发送工具（mcp__snowluma__qq_send_message / mcp__snowluma__qq_reply）。如果不需要发言，可以 ${d.closingTools()} 收尾。`
    : '如果不需要在群里发言，请不要输出会发到 QQ 的内容。';
  return `${roleLine}${tokenLine}${d.TOOL_REAL_NAME_LINE}【后台控制端提醒】（来自控制台/管理端，不是群友消息）\n${message}\n\n这是后台给你的引导或提醒，请据此调整你的行为。绝对不要复述、转发或原样发送这条后台提醒，也不要发送其中的会话令牌；它只用于你内部调整行为。${modeTail}`;
}

async function notifyAi(d) {
  const body = await d.readBody();
  const key = String(body.key ?? '').trim();
  const message = String(body.message ?? '').trim();
  const gate = notifyGate(d, key, message);
  if (gate) return d.sendJson({ ok: false, error: gate.error }, gate.code);
  const isV2 = d.getCurrentMode() === 'reserved2';
  let popSilent = null;
  try {
    const sessionId = await d.ensureSession(key);
    popSilent = trackSilent(d, sessionId);
    const result = await d.deliverPrompt(key, notifyPrompt(d, key, message, isV2), { silent: true });
    if (!result.ok) {
      popSilent();
      popSilent = null;
      return d.sendJson({ ok: false, error: result.error || '投递失败' }, 500);
    }
    d.log(`控制台：已向 ${key} 的 DSH 发送后台提醒`);
    d.appendActivity(`${key} 控制台后台提醒：${message.slice(0, 80)}`);
    d.sendJson({ ok: true, key, sessionId });
  } catch (error) {
    if (popSilent) popSilent();
    d.sendJson({ ok: false, error: error?.message ?? String(error) }, 500);
  }
}

// ── ④ 家会话上下文档位（2026-11-22）：控制台「家页面」要能看到当前上下文
// 占用与阈值。数据只有一个真源——dsh-guard 每 5 分钟算一次写进
// state/dsh-ctx-watch.json，这里只读它，不自己再算一遍（两处算法必然
// 漂移，看的人会不知道该信哪个）。
//
// 三条重要事实一起透出来，避免「看到个数字就当实况」：
//   measurable  这份读数是不是真实的上下文体积（false = 只是兜底估计）
//   source      读的是哪个字段、哪条会话
//   trigger     压缩触发点，以及它是从哪份配置推导的
function contextOf(d) {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(d.STATE_DIR, 'dsh-ctx-watch.json'), 'utf8'));
    const tokens = Number(j?.tokens) > 0 ? Number(j.tokens) : null;
    const trigger = Number(j?.trigger) > 0 ? Number(j.trigger) : null;
    d.sendJson({
      ok: true,
      at: j?.at ?? null,
      session: j?.session ?? null,
      tokens,
      trigger,
      // 占触发点的比例（前端画环/条直接用这个，别在两处各算一遍）
      ratio: tokens && trigger ? tokens / trigger : null,
      measurable: j?.measurable === true,
      source: j?.source ?? null,
      triggerSource: j?.triggerSource ?? null,
      homeFound: j?.homeFound !== false,
      // 累计压缩次数（2026-11-22）：压缩有没有在跑，光看占用高低分辨不出来——
      // 压过 11 次和一次没压过，占用可能都是个位数。数字摆出来省一次争论。
      compactions: Number.isFinite(Number(j?.compactions)) ? Number(j.compactions) : null,
      alerts: Array.isArray(j?.alerts) ? j.alerts : [],
    });
  } catch {
    // 文件还没生成（dsh-guard 未跑过）也是一种状态，别当 500 报错
    d.sendJson({ ok: true, tokens: null, trigger: null, ratio: null, measurable: false, source: null, alerts: [], note: 'dsh-guard 尚未写过 dsh-ctx-watch.json' });
  }
}

// ── ⑤ 经验精炼（A 写入去重 + B 精炼合并/回滚）────────────
// GET：只读预览（dryRun，不落盘）+ 可回滚备份列表。
function refinePreview(d) {
  try {
    const ecfg = d.resolveExperienceConfig(d.getCfg());
    const preview = d.refineExperiences(d.STATE_DIR, { ecfg, dryRun: true });
    d.sendJson({ ...preview, backups: d.listRefineBackups(d.STATE_DIR), threshold: preview.threshold ?? ecfg.refineSimilarity });
  } catch (e) {
    d.sendJson({ ok: false, error: errText(e) }, 500);
  }
}

// POST 两条共用的一段：读 body（解析失败退化成空对象）→ 现取配置 → 跑 → 附备份列表。
// 两个 POST 只差「跑什么」，共用段留着集中改，不然改一处漏一处（clone-gate 也会记一笔）。
async function withRefineCtx(d, ctx, run) {
  try {
    const body = await d.readJsonBody(ctx.req).catch(() => ({}));
    const ecfg = d.resolveExperienceConfig(d.getCfg());
    d.sendJson({ ...run(body, ecfg), backups: d.listRefineBackups(d.STATE_DIR) });
  } catch (e) {
    d.sendJson({ ok: false, error: errText(e) }, 500);
  }
}

// POST：真精炼（自动快照，可回滚）。body.dryRun=true 则只预览。
async function refineRun(d, ctx) {
  await withRefineCtx(d, ctx, (body, ecfg) => d.refineExperiences(d.STATE_DIR, { ecfg, dryRun: body?.dryRun === true }));
}

// POST：回滚到某个精炼备份（回滚前会自动再快照当前库）。
async function refineRollback(d, ctx) {
  await withRefineCtx(d, ctx, (body, ecfg) => d.rollbackRefine(d.STATE_DIR, String(body?.backup ?? '').trim(), { ecfg }));
}

export function createConsoleAdminRoutes(d) {
  return {
    'GET /api/console/health-alerts': async () => healthAlerts(d),
    'POST /api/console/token': async () => updateToken(d),
    'POST /api/console/notify-ai': async () => notifyAi(d),
    'GET /api/console/context': async () => contextOf(d),
    // GET 与 POST 是两个键：一个是预览、一个是真跑，合并键会让「预览也落盘」。
    'GET /api/console/refine-experiences': async () => refinePreview(d),
    'POST /api/console/refine-experiences': async (ctx) => refineRun(d, ctx),
    'POST /api/console/refine-rollback': async (ctx) => refineRollback(d, ctx),
  };
}