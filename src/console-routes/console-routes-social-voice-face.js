// 语音库列表 + QQ 表情检索：两条只读端点，没有外发副作用。
// （2026-12-14 从 bridge.js 搬出，第二十九刀）
//
// 为什么是一族：都不写 QQ、不改状态，只回答「库里有什么」。搬出时必须保住三条：
//   ① voices 返回体不能带绝对路径——AI 通道下 dir 必须是 undefined，
//      连 hint 里的 voice.dir 也只能给控制台（曾经 dir 抑制了、hint 又漏出去一次）；
//   ② probe=0 要跳过逐个探测（控制台快开时用），但 items 仍要照常出来，只是不带 ok/bytes；
//   ③ face-search 的 total 取全表、count 取命中，两者混用会让模型以为库里只有几条。
import path from 'node:path';

export function createSocialVoiceFaceRoutes(d) {
  const routes = {};

  // 语音库列表。两条通道共用：
  //   - 带 agent token（AI 的 qq_list_voices）→ 必须带 key，校验会话白名单/工具开关；
  //   - 不带 agent token（控制台调试面板 / CLI）→ 只需控制台令牌，不需要 key。
  // 返回一律只有文件名/大小/时长，**不含绝对路径**（AI 侧防路径外泄，控制台侧由试发接口解析）。
  const listVoices = async ({ req, url }) => {
    const key = String(url.searchParams.get('key') ?? '').trim();
    const voice = d.voiceCfg();
    const agentCall = Boolean(req.headers['x-agent-token']);
    // 与发送接口同样的分层：voice.enabled 只关 AI 通道；操作者（控制台面板）仍可列语音库。
    if (agentCall && !voice.enabled) { d.sendJson({ ok: false, error: '语音功能已关闭' }, 403); return; }
    if (agentCall && !key) { d.sendJson({ ok: false, error: 'key 不能为空' }, 400); return; }
    if (agentCall && !d.agentTokenOk(key, req.headers['x-agent-token'])) { d.sendJson({ ok: false, error: 'agent token 无效' }, 403); return; }
    if (agentCall && !d.v2SessionAllowed(key)) { d.sendJson({ ok: false, error: '目标不在当前模式允许范围内' }, 403); return; }
    if (agentCall && !d.v2ToolEnabled('sendVoice')) { d.sendJson({ ok: false, error: '工具未启用：qq_send_voice' }, 403); return; }
    const wantProbe = url.searchParams.get('probe') !== '0';
    try {
      const files = d.listAudioFiles(voice.dir);
      const items = [];
      for (const f of files.slice(0, 100)) {
        const entry = { name: path.relative(voice.dir, f).split(path.sep).join('/') };
        if (wantProbe) {
          const info = await d.inspectAudio(f, { maxBytes: voice.maxBytes, maxSeconds: voice.maxSeconds });
          entry.ok = info.ok;
          entry.bytes = info.size;
          entry.detail = info.ok ? d.describeAudio(info) : null;
          entry.seconds = info.duration ?? null;
          if (!info.ok) entry.error = info.error;
        }
        items.push(entry);
      }
      d.sendJson({
        ok: true,
        key: key || null,
        dir: agentCall ? undefined : voice.dir,
        count: items.length,
        voices: items,
        limits: { maxSeconds: voice.maxSeconds, maxBytes: voice.maxBytes, maxPerMinute: voice.maxPerMinute, maxPerHour: voice.maxPerHour },
        // ⚠️ 提示语里也不能出现绝对路径：AI 通道下同样要脱敏（dir 字段已经抑制了，
        // 但这里的模板字符串曾无条件插值 voice.dir —— 等于从旁边的字段又漏出去一次）。
        hint: items.length
          ? '用 qq_send_voice 传 name 即可把其中一个当语音发出去'
          : (agentCall ? '语音库为空：请让管理员先把音频放进语音库' : `语音库为空：把音频文件放进 ${voice.dir} 后重试`)
      });
    } catch (error) {
      d.sendJson({ ok: false, error: `读取语音库失败：${error?.message ?? error}` }, 500);
    }
  };
  routes['GET /api/socialV2/voices'] = listVoices;
  routes['GET /api/voice/list'] = listVoices;

  // QQ 自带表情检索：模型想用某个表情（比如「哭」「打call」）却不确定名字时来查一次，
  // 查到名字再用 [[face:名字]] 发出去。纯只读、无副作用，也不消耗 OneBot 调用额度。
  routes['POST /api/socialV2/face-search'] = async ({ req }) => {
    const body = await d.readBody();
    const key = String(body.key ?? '').trim();
    const query = String(body.query ?? '').trim().slice(0, 40);
    const count = Math.min(60, Math.max(1, Number(body.count) || 24));
    if (req.headers['x-agent-token'] && key && !d.agentTokenOk(key, req.headers['x-agent-token'])) { d.sendJson({ ok: false, error: 'agent token 无效' }, 403); return; }
    const faces = d.searchFaces(d.getFaceTable(), query, count);
    d.sendJson({
      ok: true,
      key,
      query,
      total: Array.isArray(d.getFaceTable()?.faces) ? d.getFaceTable().faces.length : 0,
      count: faces.length,
      faces: faces.map((f) => ({ id: f.id, name: f.name, pack: f.pack })),
      hint: faces.length
        ? `发送时写 [[face:${faces[0].name}]]（名字要一字不差，写错只会变成普通文字）`
        : '没找到，换个更短的关键词再试（如「哭」「笑」「赞」）'
    });
  };

  return routes;
}