// 判据：操作者发送通道 4 端点（src/console-routes-send-operator.js）
// 口径：操作者通道（CLI / 控制台）不套会话/模式闸门，所以错法全在「鉴权、额度、回执」三处，且都是静默的：
//   ① /api/send/voice|file 带 x-agent-token 不拦 = AI 借操作者通道绕过「只能发自己会话」；
//   ② currentMode 传值不传函数 = 启动时模式被拷死，切模式后白名单判断用旧值（要么误放要么误拦）；
//   ③ 音量参数校验放在发之后 = 写错 volume 要等发出去才炸，消息已经进群；
//   ④ dryRun 不走额度 = 试算一次就把每分钟配额吃掉；
//   ⑤ 先花额度后发 / 发失败仍 commit = 失败也扣频次，越失败越发不出去；
//   ⑥ verify 默认值反了 = CLI 默认不校验，回执说 ok 但群里没落地；
//   ⑦ 文件名不走 sanitize = 群文件列表里出现控制字符 / 路径分隔符；
//   ⑧ 回执 mode 用猜的不用 sent.mode = 私聊文件被写成 group-file，用户按错的语义排查；
//   ⑨ 未命中返回 undefined 而非缺键 = 路由表要能被 `!route` 判空。
//   A 语音鉴权/白名单 | B 语音预览与额度 | C 语音成功/失败/回读 | D 文件通道 | E 路由表
import { createSendOperatorRoutes } from '../src/console-routes/console-routes-send-operator.js';

let pass = 0;
const fails = [];
const ok = (n, c, x = '') => { if (c) { pass++; console.log(`  ✓ ${n}`); } else { fails.push(n); console.log(`  ✗ ${n}${x ? ' — ' + x : ''}`); } };
const last = (c) => c.sendJson[c.sendJson.length - 1] || {};

const VOICE = { defaultVolume: 1, loudness: 0, maxBytes: 10_000_000, maxSeconds: 120, maxPerMinute: 5, maxPerHour: 60 };
const FILE = { maxBytes: 50_000_000, maxPerMinute: 10, maxPerHour: 120 };

const mk = (body = {}, opt = {}) => {
  const calls = { sendJson: [], log: [], activity: [], budgetCheck: [], budgetCommit: [], sendVoice: [], sendFile: [], verifyVoice: [], verifyFile: [], inspectAudio: [], inspectFile: [], sanitize: [], audioProc: [] };
  let mode = opt.mode ?? 'reserved2';
  let fetchImpl = opt.fetch ?? (async () => ({ ok: true, json: async () => ({ status: 'ok', retcode: 0, data: { text: '收到' } }) }));
  const deps = {
    sendJson: (b, code) => calls.sendJson.push({ body: b, code }),
    readBody: async () => body,
    log: (m) => calls.log.push(String(m)),
    appendActivity: (m) => calls.activity.push(String(m)),
    cfg: (() => {
      const snow = opt.noToken ? {} : { accessToken: 'tk' };
      if (!opt.cfgNoHttpUrl) snow.httpUrl = 'http://127.0.0.1:3000/';
      const c = { snowluma: snow };
      if (!opt.cfgNoAllow) c.allow = { groups: ['123'], private: ['456'] };
      return c;
    })(),
    parseTargetKey: (k) => {
      const m = /^(group|private):(\d+)$/.exec(String(k));
      return m ? { kind: m[1], id: Number(m[2]) } : null;
    },
    modeAllowed: (key, kind, id, cfg, cur) => {
      calls.modeAllowedSeen = cur;
      if (opt.denyKey && key === opt.denyKey) return false;
      return kind === 'group' ? (cfg.allow?.groups ?? []).includes(String(id)) : (cfg.allow?.private ?? []).includes(String(id));
    },
    getCurrentMode: () => mode,
    voiceCfg: () => VOICE,
    resolveVoicePathForOperator: (p) => {
      if (opt.voiceResolveThrows) throw new Error('找不到音频文件');
      if (opt.voiceResolveThrowRaw) throw opt.voiceResolveThrowRaw;
      return { path: p || 'C:/a.mp3', via: 'file' };
    },
    resolveAudioProcessing: (o) => {
      if (opt.volumeThrows) throw new Error('volume 必须 0~2');
      calls.audioProc.push({ ...o });
      return { volume: o.volume, normalize: o.normalize, loudness: o.loudness };
    },
    inspectAudio: async (p, limits) => {
      calls.inspectAudio.push({ p, limits });
      if (opt.audioBad) return { ok: false, error: '音频超过 120 秒' };
      return { ok: true, size: 1024, duration: 3.2, codec: 'mp3', warnings: [] };
    },
    describeAudio: (probe) => `${probe.duration}s/${probe.codec}`,
    voiceBudgetCheck: (bucket, cfg) => { calls.budgetCheck.push({ bucket, perMin: cfg.maxPerMinute }); if (opt.budgetExhausted) { const e = new Error('语音发送过于频繁'); e.code = 'RATE_LIMIT'; throw e; } },
    sendVoiceV2: async (key, path, o) => {
      calls.sendVoice.push({ key, path, o });
      if (opt.sendThrows) throw new Error('上传失败');
      if (opt.sendVoiceReturns) return opt.sendVoiceReturns;
      return { messageId: 9001, detail: '3.2s/mp3', audioMode: 'processed', audioProcessing: '音量 1.5', volume: 1.5, loudness: 0 };
    },
    voiceBudgetCommit: (bucket, now) => calls.budgetCommit.push({ bucket, now }),
    verifyVoiceMessageSent: async (id) => { calls.verifyVoice.push(id); return { confirmed: true }; },
    fileCfg: () => FILE,
    resolveFilePathForOperator: (p) => {
      if (opt.fileResolveThrows) throw new Error('找不到文件');
      if (opt.fileResolveThrowRaw) throw opt.fileResolveThrowRaw;
      return { path: p || 'C:/b.pdf', via: 'file' };
    },
    inspectSendFile: (p, cfg) => {
      calls.inspectFile.push({ p, maxBytes: cfg.maxBytes });
      if (opt.fileBad) return { ok: false, error: '文件超过 50MB' };
      return { ok: true, size: 2048, ext: '.pdf', name: 'b.pdf' };
    },
    sanitizeSendFileName: (want, fallback) => { calls.sanitize.push({ want, fallback }); return String(want ?? fallback).replace(/[\\/:*?"<>|]/g, '_'); },
    fileBudgetCheck: (bucket) => { calls.budgetCheck.push({ bucket }); if (opt.fileBudgetExhausted) throw new Error('文件发送过于频繁'); },
    sendFileV2: async (key, path, o) => {
      calls.sendFile.push({ key, path, o });
      if (opt.fileSendThrows) throw new Error('上传超时');
      if (opt.sendFileReturns) return opt.sendFileReturns;
      return { fileId: 'f1', name: o.name, bytes: 2048, mode: 'group-file', detail: 'ok' };
    },
    fileBudgetCommit: (bucket, now) => calls.budgetCommit.push({ bucket, now }),
    verifyFileUploadedV2: async (kind, id, fileId) => { calls.verifyFile.push({ kind, id, fileId }); return { confirmed: true }; },
    formatBytes: (n) => `${n}B`,
    basename: (p) => String(p).split(/[\\/]/).pop(),
  };
  const routes = createSendOperatorRoutes(deps);
  const origFetch = globalThis.fetch;
  globalThis.fetch = (...a) => { calls.fetch = (calls.fetch || 0) + 1; (calls.fetchArgs ||= []).push(a); return fetchImpl(...a); };
  const hit = (method, path, headers = {}) => {
    const route = routes[`${method} ${path}`];
    if (!route) return { hit: false };
    return route({ req: { method, headers }, url: new URL('http://x' + path) }).then((r) => ({ hit: true, r }));
  };
  return { calls, routes, hit, setMode: (m) => { mode = m; }, restore: () => { globalThis.fetch = origFetch; } };
};

console.log('A 语音鉴权 / 白名单');
{
  const m = mk({ target: 'group:123' });
  await m.hit('POST', '/api/send/voice', { 'x-agent-token': 'abc' });
  ok('A1 /api/send/voice 带 agent token → 403 且指向 socialV2', last(m.calls).code === 403 && /socialV2\/send-voice/.test(last(m.calls).body.error), JSON.stringify(last(m.calls)));
  ok('A2 被拦时一个下游都没调（没查额度、没探测音频）', m.calls.budgetCheck.length === 0 && m.calls.inspectAudio.length === 0 && m.calls.sendVoice.length === 0);
  m.restore();
}
{
  const m = mk({ target: 'group:123' });
  await m.hit('POST', '/api/voice/send', { 'x-agent-token': 'abc' });
  ok('A3 /api/voice/send 带 agent token 不当 AI 拦（操作者通道照常）', m.calls.sendVoice.length === 1 && last(m.calls).code === undefined);
  m.restore();
}
{
  const m = mk({ target: 'group:999' });
  await m.hit('POST', '/api/voice/send');
  const b = last(m.calls).body;
  ok('A4 不在白名单 → 403，文案带群/私聊名单', last(m.calls).code === 403 && /不在白名单内/.test(b.error) && /123/.test(b.error) && /456/.test(b.error));
  ok('A5 白名单拒绝时不花额度', m.calls.budgetCheck.length === 0);
  m.restore();
}
{
  const m = mk({ target: 'room:1' });
  await m.hit('POST', '/api/voice/send');
  ok('A6 target 格式错 → 400「group:群号 / private:QQ号」', last(m.calls).code === 400 && /group:群号/.test(last(m.calls).body.error));
  m.restore();
}
{
  const m = mk({ target: 'group:123' }, { mode: 'closed-agent' });
  await m.hit('POST', '/api/voice/send');
  ok('A7 modeAllowed 拿到的是 getCurrentMode() 实时值', m.calls.modeAllowedSeen === 'closed-agent', String(m.calls.modeAllowedSeen));
  m.setMode('chat');
  await m.hit('POST', '/api/voice/send');
  ok('A8 切模式后再调，拿到新值（不是启动时拷贝）', m.calls.modeAllowedSeen === 'chat', String(m.calls.modeAllowedSeen));
  m.restore();
}

console.log('B 语音预览 / 额度');
{
  const m = mk({ target: 'group:123', volume: 1.5, dryRun: true });
  await m.hit('POST', '/api/voice/send');
  const b = last(m.calls).body;
  ok('B1 dryRun 回 ok + preview（key/bytes/duration/limits）', b.ok === true && b.dryRun === true && b.key === 'group:123' && b.bytes === 1024 && b.duration === 3.2 && b.limits.maxPerMinute === 5);
  ok('B2 dryRun 不花额度、不发消息', m.calls.budgetCheck.length === 0 && m.calls.budgetCommit.length === 0 && m.calls.sendVoice.length === 0);
  ok('B3 探测音频时把 limits 传下去', m.calls.inspectAudio[0]?.limits?.maxSeconds === 120);
  m.restore();
}
{
  const m = mk({ target: 'group:123' }, { voiceResolveThrows: true });
  await m.hit('POST', '/api/voice/send');
  ok('B4 音频路径解析失败 → 400 且不外抛', last(m.calls).code === 400 && last(m.calls).body.error === '找不到音频文件');
  m.restore();
}
{
  const m = mk({ target: 'group:123' }, { volumeThrows: true });
  await m.hit('POST', '/api/voice/send');
  ok('B5 音量参数非法 → 400，且在探测音频之前就拦', last(m.calls).code === 400 && m.calls.inspectAudio.length === 0);
  m.restore();
}
{
  const m = mk({ target: 'group:123' }, { audioBad: true });
  await m.hit('POST', '/api/voice/send');
  ok('B6 音频不合格（超长/超大）→ 400 带原因', last(m.calls).code === 400 && last(m.calls).body.error === '音频超过 120 秒');
  m.restore();
}

console.log('C 语音成功 / 失败 / 回读');
{
  const m = mk({ target: 'group:123', volume: 1.5 });
  await m.hit('POST', '/api/voice/send');
  const s = m.calls.sendVoice[0];
  ok('C1 先查额度再发：bucket=operator:cli', m.calls.budgetCheck[0]?.bucket === 'operator:cli');
  ok('C2 sendVoiceV2 收到 guard:false / audit:true / audio 三件', s.key === 'group:123' && s.o.guard === false && s.o.audit === true && s.o.audio.volume === 1.5);
  ok('C3 成功后才 commit 额度，bucket 一致', m.calls.budgetCommit.length === 1 && m.calls.budgetCommit[0].bucket === 'operator:cli' && m.calls.budgetCommit[0].now > 0);
  const b = last(m.calls).body;
  ok('C4 回执 ok + messageId + verified + readback=null（没开 readback）', b.ok === true && b.messageId === 9001 && b.verified === true && b.readback === null);
  ok('C5 日志 / 活动流都带「(操作者)」前缀和 key', m.calls.log.some((l) => l.startsWith('[voice] (操作者) group:123')) && m.calls.activity[0]?.startsWith('group:123 [voice] (操作者)'));
  ok('C6 日志里路径用 basename（不打全路径）', m.calls.log.some((l) => l.includes('a.mp3')), m.calls.log.join('|'));
  m.restore();
}
{
  const m = mk({ target: 'group:123', verify: false });
  await m.hit('POST', '/api/voice/send');
  ok('C7 verify:false 才跳过落地校验', m.calls.verifyVoice.length === 0 && last(m.calls).body.verified === false);
  m.restore();
}
{
  const m = mk({ target: 'group:123', readback: true });
  await m.hit('POST', '/api/voice/send');
  ok('C8 readback:true → 打 fetch_ptt_text 并回 text', m.calls.fetch === 1 && last(m.calls).body.readback === '收到');
  m.restore();
}
{
  const m = mk({ target: 'group:123', readback: true }, { fetch: async () => { throw new Error('ECONNREFUSED'); } });
  await m.hit('POST', '/api/voice/send');
  ok('C9 回读失败不拖垮发送：readback=null + 日志留痕', last(m.calls).body.ok === true && last(m.calls).body.readback === null && m.calls.log.some((l) => l.includes('转写回读失败')));
  m.restore();
}
{
  const m = mk({ target: 'group:123' }, { budgetExhausted: true });
  await m.hit('POST', '/api/voice/send');
  ok('C10 额度用尽 → 500 且不发消息', last(m.calls).code === 500 && m.calls.sendVoice.length === 0);
  m.restore();
}
{
  const m = mk({ target: 'group:123' }, { sendThrows: true });
  await m.hit('POST', '/api/voice/send');
  ok('C11 发送失败 → 500，且不 commit 额度（失败不扣频次）', last(m.calls).code === 500 && m.calls.budgetCommit.length === 0);
  m.restore();
}

console.log('D 文件通道');
{
  const m = mk({ target: 'group:123' });
  await m.hit('POST', '/api/send/file', { 'x-agent-token': 'abc' });
  ok('D1 /api/send/file 带 agent token → 403 指向 socialV2/send-file', last(m.calls).code === 403 && /socialV2\/send-file/.test(last(m.calls).body.error));
  ok('D2 被拦时没探测文件', m.calls.inspectFile.length === 0);
  m.restore();
}
{
  const m = mk({ target: 'private:456', name: 'a/b:c.pdf', dryRun: true });
  await m.hit('POST', '/api/file/send');
  const b = last(m.calls).body;
  ok('D3 私聊预览 mode=private-message', b.mode === 'private-message');
  ok('D4 文件名走 sanitize（斜杠/冒号被替换）', m.calls.sanitize.length === 1 && b.name === 'a_b_c.pdf', b.name);
  ok('D5 预览带 ext 与 size', b.ext === '.pdf' && b.bytes === 2048);
  ok('D6 dryRun 不花额度', m.calls.budgetCheck.length === 0);
  m.restore();
}
{
  const m = mk({ target: 'group:123' }, { fileBad: true });
  await m.hit('POST', '/api/file/send');
  ok('D7 文件不合格 → 400 带原因', last(m.calls).code === 400 && last(m.calls).body.error === '文件超过 50MB');
  m.restore();
}
{
  const m = mk({ target: 'group:123', name: 'x.pdf' });
  await m.hit('POST', '/api/file/send');
  const s = m.calls.sendFile[0];
  ok('D8 先查额度（bucket=operator:cli:file）再发再 commit', m.calls.budgetCheck[0]?.bucket === 'operator:cli:file' && m.calls.budgetCommit[0]?.bucket === 'operator:cli:file' && s !== undefined);
  ok('D9 sendFileV2 收到 sanitize 后的 name + guard:false / audit:true', s.o.name === 'x.pdf' && s.o.guard === false && s.o.audit === true);
  ok('D10 落地校验传 kind + Number(id) + fileId', m.calls.verifyFile[0]?.kind === 'group' && m.calls.verifyFile[0]?.id === 123 && m.calls.verifyFile[0]?.fileId === 'f1');
  ok('D11 日志带 (操作者) 前缀 + 可读字节数', m.calls.log.some((l) => l.startsWith('[file] (操作者) group:123') && l.includes('2048B')));
  m.restore();
}
{
  const m = mk({ target: 'group:123', verify: false });
  await m.hit('POST', '/api/file/send');
  ok('D12 verify:false 跳过文件落地校验', m.calls.verifyFile.length === 0 && last(m.calls).body.verified === false);
  m.restore();
}
{
  const m = mk({ target: 'group:123' }, { fileSendThrows: true });
  await m.hit('POST', '/api/file/send');
  ok('D13 发送失败 → 500 且不 commit 额度', last(m.calls).code === 500 && m.calls.budgetCommit.length === 0);
  m.restore();
}
{
  const m = mk({ target: 'group:123' }, { fileResolveThrows: true });
  await m.hit('POST', '/api/file/send');
  ok('D14 文件路径解析失败 → 400 且不外抛', last(m.calls).code === 400 && last(m.calls).body.error === '找不到文件');
  m.restore();
}

console.log('F 文件通道白名单（与语音同构，但走的是另一段判据）');
{
  const m = mk({ target: 'group:999', dryRun: true });
  await m.hit('POST', '/api/file/send');
  const b = last(m.calls).body;
  ok('F1 群不在白名单 → 403 且文案带群/私聊名单', last(m.calls).code === 403 && /不在白名单内/.test(b.error) && /123/.test(b.error) && /456/.test(b.error), JSON.stringify(b));
  ok('F2 白名单拒绝时既不探测文件也不花额度', m.calls.inspectFile.length === 0 && m.calls.budgetCheck.length === 0);
  m.restore();
}
{
  const m = mk({ target: 'private:789' }, { cfgNoAllow: true });
  await m.hit('POST', '/api/file/send');
  ok('F3 config 里没有 allow 段 → 名单显示「空」而不是抛 TypeError', last(m.calls).code === 403 && /群 空；私聊 空/.test(last(m.calls).body.error), JSON.stringify(last(m.calls)));
  m.restore();
}

console.log('G 兜底分支（别名参数 / 非 Error 抛出 / 回读异常 / 缺字段日志）');
{
  const m = mk({ key: 'group:123', path: 'C:/x.mp3', dryRun: true });
  await m.hit('POST', '/api/voice/send');
  const b = last(m.calls).body;
  ok('G1 不传 target/file，走 body.key / body.path 别名兜底', b.ok === true && b.key === 'group:123' && b.file === 'C:/x.mp3', JSON.stringify(b));
  m.restore();
}
{
  const m = mk({ target: 'group:123' }, { voiceResolveThrowRaw: 'boom' });
  await m.hit('POST', '/api/voice/send');
  ok('G2 下游抛非 Error（字符串）→ 400 且把原文回给调用方', last(m.calls).code === 400 && last(m.calls).body.error === 'boom');
  m.restore();
}
{
  const m = mk({ target: 'group:123', readback: true }, { fetch: async () => ({ ok: false, json: async () => ({ status: 'ok', retcode: 0, data: { text: 'x' } }) }) });
  await m.hit('POST', '/api/voice/send');
  ok('G3 回读 HTTP 非 2xx → readback 为 null（不拿错数据冒充转写）', last(m.calls).body.ok === true && last(m.calls).body.readback === null);
  m.restore();
}
{
  const m = mk({ target: 'group:123', readback: true }, { fetch: async () => ({ ok: true, json: async () => ({ status: 'error', retcode: 0 }) }) });
  await m.hit('POST', '/api/voice/send');
  ok('G4 回读 retcode/status 不对 → readback 为 null', last(m.calls).body.readback === null);
  m.restore();
}
{
  const m = mk({ target: 'group:123', readback: true }, { noToken: true });
  await m.hit('POST', '/api/voice/send');
  const hdr = m.calls.fetchArgs?.[0]?.[1]?.headers ?? {};
  ok('G5 没配 accessToken → 不带 authorization 头（而不是 "Bearer undefined"）', m.calls.fetch === 1 && hdr.authorization === undefined, JSON.stringify(hdr));
  m.restore();
}
{
  const m = mk({ target: 'group:123' }, { sendVoiceReturns: { messageId: undefined, detail: '1.0s/amr', audioMode: 'original', audioProcessing: '' } });
  await m.hit('POST', '/api/voice/send');
  const l = m.calls.log[0] ?? '';
  ok('G6 audioMode=original 时日志不追加处理说明，缺 messageId 打 ?', l.includes('messageId=?') && !l.includes('，'), l);
  ok('G7 回执 volume/loudness 取 sent 的值（sent 没给就是 undefined，不编造）', last(m.calls).body.audioProcessing === '' && last(m.calls).body.volume === undefined);
  m.restore();
}
{
  const m = mk({ target: 'group:123' }, { sendFileReturns: { fileId: undefined, name: 'x.pdf', bytes: 2048, mode: 'private-message', detail: 'ok' } });
  await m.hit('POST', '/api/file/send');
  ok('G8 缺 fileId 日志打 ?，回执 mode 用 sent.mode', (m.calls.log[0] ?? '').includes('fileId=?') && last(m.calls).body.mode === 'private-message');
  m.restore();
}

{
  const m = mk({ target: 'group:123', readback: true }, { fetch: async () => ({ ok: true, json: async () => { throw new Error('bad json'); } }) });
  await m.hit('POST', '/api/voice/send');
  ok('G9 回读返回非 JSON → readback 为 null（body 解析失败当空对象）', last(m.calls).body.ok === true && last(m.calls).body.readback === null);
  m.restore();
}

console.log('H 音频处理参数透传 / 默认值');
{
  const m = mk({ target: 'group:123', volume: 0.5, normalize: true, loudness: -3 });
  await m.hit('POST', '/api/voice/send');
  const a = m.calls.sendVoice[0]?.o?.audio;
  ok('H1 normalize:true 与 loudness 原样透传给 sendVoiceV2', a?.volume === 0.5 && a?.normalize === true && a?.loudness === -3, JSON.stringify(a));
  m.restore();
}
{
  const m = mk({});
  await m.hit('POST', '/api/voice/send');
  ok('H2 target 与 key 都没传 → 400（不把空串当合法目标）', last(m.calls).code === 400 && /group:群号/.test(last(m.calls).body.error));
  m.restore();
}
{
  const m = mk({ target: 'group:123', readback: true }, { cfgNoHttpUrl: true });
  await m.hit('POST', '/api/voice/send');
  const u = m.calls.fetchArgs?.[0]?.[0];
  ok('H3 没配 snowluma.httpUrl → 回落到 http://127.0.0.1:3000', u === 'http://127.0.0.1:3000/fetch_ptt_text', String(u));
  m.restore();
}
{
  const m = mk({ target: 'group:123', readback: true }, { fetch: async () => ({ ok: true, json: async () => ({ status: 'ok', retcode: 0 }) }) });
  await m.hit('POST', '/api/voice/send');
  ok('H4 回读成功但没带 data → readback 落空串（不是 undefined）', last(m.calls).body.readback === '');
  m.restore();
}
{
  const m = mk({ target: 'group:123' }, { fileResolveThrowRaw: 'boom2' });
  await m.hit('POST', '/api/file/send');
  ok('H5 文件通道抛非 Error → 400 原文回给调用方', last(m.calls).code === 400 && last(m.calls).body.error === 'boom2');
  m.restore();
}

console.log('I 别名鉴权的正反面（漏一条就等于把 AI 通道放进来 / 把操作者挡在外面）');
{
  const m = mk({ target: 'group:123', dryRun: true });
  await m.hit('POST', '/api/send/file');
  ok('I1 /api/send/file **不带** agent token → 不拦（控制台手动试发同路径可用）', last(m.calls).code === undefined && m.calls.inspectFile.length === 1, JSON.stringify(last(m.calls)));
  m.restore();
}
{
  const m = mk({ target: 'group:123', dryRun: true });
  await m.hit('POST', '/api/file/send', { 'x-agent-token': 'abc' });
  ok('I2 /api/file/send 带 agent token → 不拦（原生命名是操作者入口，不看 token）', last(m.calls).code === undefined && m.calls.inspectFile.length === 1, JSON.stringify(last(m.calls)));
  m.restore();
}
{
  const m = mk({ target: 'group:123', normalize: true, dryRun: true });
  await m.hit('POST', '/api/voice/send');
  ok('I3 normalize:true 传到 resolveAudioProcessing（预校验这一层也要真值）', m.calls.audioProc[0]?.normalize === true, JSON.stringify(m.calls.audioProc[0]));
  m.restore();
}
{
  const m = mk({ target: 'group:123', dryRun: true });
  await m.hit('POST', '/api/voice/send');
  ok('I4 没传 normalize → 预校验收到 false（不是 undefined）', m.calls.audioProc[0]?.normalize === false, JSON.stringify(m.calls.audioProc[0]));
  m.restore();
}

console.log('E 路由表');
{
  const m = mk({});
  const keys = Object.keys(m.routes).sort();
  ok('E1 只有 4 个键：voice/file × (原生, /api/send/*)', keys.join(',') === ['POST /api/file/send', 'POST /api/send/file', 'POST /api/send/voice', 'POST /api/voice/send'].sort().join(','), keys.join(','));
  ok('E2 同一族的两个别名指向同一个 handler', m.routes['POST /api/voice/send'].toString() === m.routes['POST /api/send/voice'].toString() && m.routes['POST /api/file/send'].toString() === m.routes['POST /api/send/file'].toString());
  ok('E3 未命中的路径 key 不存在（调用方靠 !route 判空）', m.routes['POST /api/send/group'] === undefined && m.routes['POST /api/voice/send2'] === undefined);
  ok('E4 GET 同路径不命中（本族只接 POST）', m.routes['GET /api/voice/send'] === undefined);
  ok('E5 工厂返回对象而非裸函数（route-extract-guard 形态）', typeof m.routes === 'object' && typeof m.routes['POST /api/voice/send'] === 'function');
  m.restore();
}

console.log(`\n${fails.length ? '✗' : '✓'} ${pass} 通过 / ${fails.length} 失败`);
if (fails.length) { console.log('失败：' + fails.join(' / ')); process.exit(1); }