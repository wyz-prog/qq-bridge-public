// 判据：控制台管理面板 7 端点（src/console-routes-console-admin.js，第五十四刀）
// 口径：这七条是「人在控制台里管的事」，错法全是静默的——
//   ① health-alerts 把链尾告警混进守护健康 = 两个不同源的数被读成一个，误判「模型链挂了」；
//      30 分钟窗口不判 = 三天前的链尾事件天天在面板上报警；
//   ② token 三档校验顺序放宽 = 短令牌/超长令牌/带斜杠的令牌都能存进去，重启后控制台打不开；
//      手动与随机写错位置 = 用户改的令牌下次重启自己变回去；
//   ③ notify-ai 六道闸任一漏判 = 给不在白名单/不在当前模式的会话投递提示词（等于跨会话越权）；
//      会话令牌不写进正文 = 弱档模型拿不到 token，后面所有 MCP 工具静默 403；
//      失败不 popSilent = 这条会话永久少一次静默额度；
//   ④ context 文件缺失时回 500 = 控制台家页面白屏，而「dsh-guard 没跑过」本来是正常状态；
//      ratio 让前端自己算 = 两处算法漂移；
//   ⑤ refine GET 真跑精炼 = 点一次「看看」就把经验库合并了；
//      POST 不传 dryRun 就预览 = 用户以为已经精炼，其实什么都没做；
//   ⑥ rollback 不 trim backup = 带空格的备份名找不到，回执却说 ok。
//   A health-alerts | B token | C notify-ai 闸位 | D notify-ai 正文与 silent | E context | F refine 三端点 | G 路由表
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createConsoleAdminRoutes } from '../src/console-routes/console-routes-console-admin.js';

let pass = 0;
const fails = [];
const ok = (n, c, x = '') => { if (c) { pass++; console.log(`  ✓ ${n}`); } else { fails.push(n); console.log(`  ✗ ${n}${x ? ' — ' + x : ''}`); } };
const last = (c) => c.sendJson[c.sendJson.length - 1] || {};

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'console-admin-'));

const mk = (body = {}, opt = {}) => {
  const dir = opt.dir ?? tmp();
  const calls = {
    sendJson: [], log: [], activity: [], atomicJson: [], atomicText: [], setToken: [], ensure: [], deliver: [],
  };
  const cfg = opt.cfg ?? { consoleToken: 'old-token-value-xx' };
  const sessions = opt.sessions ?? {};
  const silentTurns = opt.silentTurns ?? new Map();
  let dshReady = opt.dshReady !== false;
  const deps = {
    sendJson: (b, code) => calls.sendJson.push({ body: b, code }),
    readBody: async () => body,
    readJsonBody: async () => { if (opt.bodyThrows) throw new Error('body 坏了'); return opt.body ?? body; },
    readJsonSafe: (file, dflt) => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : dflt),
    log: (m) => calls.log.push(String(m)),
    appendActivity: (m) => calls.activity.push(String(m)),
    STATE_DIR: dir,
    ROOT: dir,
    getCfg: () => cfg,
    getCurrentMode: () => opt.mode ?? 'closed-agent',
    readConfigObject: (file) => JSON.parse(fs.readFileSync(file, 'utf8')),
    atomicWriteJson: (file, doc) => { calls.atomicJson.push({ file, doc }); fs.writeFileSync(file, JSON.stringify(doc)); },
    atomicWriteText: (file, text) => { calls.atomicText.push({ file, text }); fs.writeFileSync(file, text); },
    setConsoleToken: (t) => calls.setToken.push(t),
    modeAllowed: (key, kind, id, c, mode) => { calls.modeSeen = { key, kind, id, mode }; return opt.modeDeny !== true; },
    getSessions: () => sessions,
    allowed: (kind, id, c) => opt.allowed === true,
    isDshReady: () => dshReady,
    readRoleState: () => ({ role: opt.role ?? '' }),
    getSocialV2State: (key) => ({ agentToken: opt.agentToken ?? 'tk-123' }),
    TOOL_REAL_NAME_LINE: '【工具名】\n',
    closingTools: () => 'qq_end_turn',
    ensureSession: async (key) => { calls.ensure.push(key); if (opt.ensureThrows) throw new Error('会话建不起来'); return 'sid-1'; },
    getSilentTurns: () => silentTurns,
    deliverPrompt: async (key, text, o) => {
      calls.deliver.push({ key, text, o });
      if (opt.deliverThrows) throw new Error('投递炸了');
      return opt.deliverFail ? { ok: false, error: '会话不可用' } : { ok: true };
    },
    resolveExperienceConfig: (c) => { calls.ecfgSeen = c; return opt.ecfg ?? { refineSimilarity: 0.9 }; },
    refineExperiences: (dir2, o) => {
      calls.refine = { dir2, o };
      if (opt.refineThrows) throw new Error('精炼炸了');
      return opt.preview ?? { ok: true, merged: 0 };
    },
    listRefineBackups: (dir2) => (opt.backups ?? [{ name: 'b1.json' }]),
    rollbackRefine: (dir2, backup, o) => {
      calls.rollback = { dir2, backup, o };
      if (opt.rollbackThrows) throw new Error('回滚炸了');
      return opt.rollbackResult ?? { ok: true, restored: backup };
    },
  };
  const routes = createConsoleAdminRoutes(deps);
  const hit = async (method, p, ctxReq = { method, headers: {} }) => {
    const route = routes[`${method} ${p}`];
    if (!route) return { hit: false };
    await route({ req: ctxReq, url: new URL(`http://x${p}`) });
    return { hit: true };
  };
  return { calls, routes, hit, dir, cfg, silentTurns, setDshReady: (v) => { dshReady = v; } };
};

console.log('A health-alerts（守护健康 + 链尾告警分开算）');
{
  const c = mk();
  fs.mkdirSync(path.join(c.dir, 'health'), { recursive: true });
  fs.writeFileSync(path.join(c.dir, 'health', 'latest.json'), JSON.stringify({ savedAt: 'T1', targets: { onebot: { level: 'WARN', msg: 'w' }, dsh: null } }));
  await c.hit('GET', '/api/console/health-alerts');
  const r = last(c.calls);
  ok('A1 200/ok:true', r.body.ok === true && r.code === undefined);
  ok('A2 targets 摊平成数组且保 name', Array.isArray(r.body.targets) && r.body.targets.length === 2 && r.body.targets[0].name === 'onebot' && r.body.targets[0].level === 'WARN');
  ok('A3 null 值不炸（摊成只剩 name）', r.body.targets[1].name === 'dsh' && Object.keys(r.body.targets[1]).length === 1);
  ok('A4 savedAt 原样透出', r.body.savedAt === 'T1');
  ok('A5 无 chainTail 文件时 chainTail=null', r.body.chainTail === null);

  fs.writeFileSync(path.join(c.dir, 'model-chain-tail.json'), JSON.stringify({ at: Date.now() - 60_000, chain: ['a', 'b'] }));
  await c.hit('GET', '/api/console/health-alerts');
  const fresh = last(c.calls).body.chainTail;
  ok('A6 30 分钟内的链尾事件可见并标 source=modelChain', fresh && fresh.source === 'modelChain' && fresh.chain.length === 2);

  fs.writeFileSync(path.join(c.dir, 'model-chain-tail.json'), JSON.stringify({ at: Date.now() - 31 * 60_000, chain: ['a'] }));
  await c.hit('GET', '/api/console/health-alerts');
  ok('A7 超过 30 分钟的链尾事件不再告警', last(c.calls).body.chainTail === null);

  fs.writeFileSync(path.join(c.dir, 'model-chain-tail.json'), 'not json');
  await c.hit('GET', '/api/console/health-alerts');
  ok('A8 链尾文件损坏当成「不告警」而不是 500', last(c.calls).body.chainTail === null && last(c.calls).body.ok === true);

  fs.writeFileSync(path.join(c.dir, 'model-chain-tail.json'), JSON.stringify({ at: 0, chain: [] }));
  await c.hit('GET', '/api/console/health-alerts');
  ok('A9 at=0（从未发生）不算事件', last(c.calls).body.chainTail === null);

  // A10/A11 钉住 Date.now 测窗口边界：30 分钟整、以及窗口内 1 毫秒。
  // 窗口判据只有一个比较点，边界是「正好 30 分钟算不算」—— 差 1ms 就该翻面。
  const realNow = Date.now;
  const NOW = 1_700_000_000_000;
  Date.now = () => NOW;
  try {
    fs.writeFileSync(path.join(c.dir, 'model-chain-tail.json'), JSON.stringify({ at: NOW - 30 * 60_000, chain: ['a'] }));
    await c.hit('GET', '/api/console/health-alerts');
    ok('A10 正好 30 分钟（边界）不算事件', last(c.calls).body.chainTail === null);

    fs.writeFileSync(path.join(c.dir, 'model-chain-tail.json'), JSON.stringify({ at: NOW - 30 * 60_000 + 1, chain: ['a'] }));
    await c.hit('GET', '/api/console/health-alerts');
    ok('A11 窗口内 1 毫秒（29:59.999）要看见', last(c.calls).body.chainTail?.source === 'modelChain');
  } finally {
    Date.now = realNow;
  }
}

console.log('B token（三档校验 + 手动/随机落盘位置）');
{
  const boot = () => {
    const c = mk();
    fs.writeFileSync(path.join(c.dir, 'config.json'), JSON.stringify({ consoleToken: 'old' }));
    return c;
  };
  {
    const c = boot();
    await c.hit('POST', '/api/console/token', { method: 'POST', headers: {} });
    // body 默认 {} → 走随机生成
    const r = last(c.calls);
    ok('B1 留空自动生成 48 位 hex', r.body.ok === true && r.body.generated === true && /^[0-9a-f]{48}$/.test(r.body.token));
    ok('B2 随机令牌写 state/console-token', c.calls.atomicText.length === 1 && c.calls.atomicText[0].text === r.body.token && c.calls.atomicText[0].file.endsWith('console-token'));
    ok('B3 随机令牌要把 config 里的手动值清空', c.calls.atomicJson[0].doc.consoleToken === '' && c.cfg.consoleToken === '');
    ok('B4 内存里的 consoleToken 同步（setter 被调用一次）', c.calls.setToken.length === 1 && c.calls.setToken[0] === r.body.token);
    ok('B5 日志不说出令牌本体', c.calls.log.length === 1 && !c.calls.log[0].includes(r.body.token));
  }
  {
    const c2 = mk({ token: 'a'.repeat(15) });
    fs.writeFileSync(path.join(c2.dir, 'config.json'), JSON.stringify({}));
    await c2.hit('POST', '/api/console/token');
    ok('B6 15 位 → 400 且文案带「至少需要 16 位」', last(c2.calls).code === 400 && /至少需要 16 位/.test(last(c2.calls).body.error));
    ok('B7 15 位不落盘', c2.calls.atomicJson.length === 0 && c2.calls.setToken.length === 0);
    ok('B8 短令牌报错时不能顺手当成「留空」去生成随机值', c2.calls.atomicText.length === 0 && last(c2.calls).body.token === undefined);
  }
  {
    const long = `x${'a'.repeat(128)}`;
    const c = mk({ token: long });
    fs.writeFileSync(path.join(c.dir, 'config.json'), JSON.stringify({}));
    await c.hit('POST', '/api/console/token');
    ok('B9 129 位 → 400 且说「不能超过 128 位」', last(c.calls).code === 400 && /不能超过 128 位/.test(last(c.calls).body.error));
  }
  {
    const c = mk({ token: 'abc def abc def abc' });
    fs.writeFileSync(path.join(c.dir, 'config.json'), JSON.stringify({}));
    await c.hit('POST', '/api/console/token');
    ok('B10 含空格 → 400 且点名字符集', last(c.calls).code === 400 && /只能包含字母、数字、下划线或短横线/.test(last(c.calls).body.error));
  }
  {
    const manual = 'manual-token-0123456';
    const c = mk({ token: ` ${manual} ` });
    fs.writeFileSync(path.join(c.dir, 'config.json'), JSON.stringify({ consoleToken: 'old' }));
    await c.hit('POST', '/api/console/token');
    const r = last(c.calls);
    ok('B11 手动令牌 trim 后 20 位通过，generated=false', r.body.ok === true && r.body.generated === false && r.body.token === manual);
    ok('B12 手动令牌写进 config.json（不是空串）', c.calls.atomicJson[0].doc.consoleToken === manual);
    ok('B13 手动令牌同样覆盖 state/console-token', c.calls.atomicText[0].text === manual);
    ok('B14 cfg.consoleToken 同步成新值', c.cfg.consoleToken === manual && c.calls.setToken[0] === manual);
  }
  {
    const c = mk({ token: 'a'.repeat(16) });
    fs.writeFileSync(path.join(c.dir, 'config.json'), JSON.stringify({}));
    await c.hit('POST', '/api/console/token');
    ok('B15 正好 16 位放行（边界含等号）', last(c.calls).body.ok === true && last(c.calls).body.generated === false);
  }
  {
    const c = mk({ token: 'a'.repeat(128) });
    fs.writeFileSync(path.join(c.dir, 'config.json'), JSON.stringify({}));
    await c.hit('POST', '/api/console/token');
    ok('B16 正好 128 位放行', last(c.calls).body.ok === true);
  }
}

console.log('C notify-ai 闸位（六道闸顺序与文案）');
{
  const bad = async (body, opt, name, check) => {
    const c = mk(body, opt);
    await c.hit('POST', '/api/console/notify-ai');
    check(c, name);
  };
  await bad({ key: '', message: 'x' }, {}, 'C1 key 空 → 400', (c) => ok('C1 key 空 → 400 且说 key 和 message 不能为空', last(c.calls).code === 400 && /key 和 message 不能为空/.test(last(c.calls).body.error)));
  await bad({ key: 'group:1', message: '' }, {}, 'C2 message 空 → 400', (c) => ok('C2 message 空 → 400', last(c.calls).code === 400));
  await bad({ key: 'group', message: 'x' }, {}, 'C3 key 形状错', (c) => {
    ok('C3 key 形状错 → 400 且给样例文案', last(c.calls).code === 400 && /group:群号 或 private:QQ号/.test(last(c.calls).body.error));
    ok('C3b 形状错时不查白名单（modeAllowed 没被调用）', c.calls.modeSeen === undefined);
  });
  await bad({ key: 'group:0', message: 'x' }, {}, 'C4 id=0', (c) => ok('C4 id=0 → 400 说 id 无效', last(c.calls).code === 400 && /id 无效/.test(last(c.calls).body.error)));
  await bad({ key: 'group:123', message: 'x' }, { modeDeny: true }, 'C5 模式白名单', (c) => ok('C5 不在当前模式 → 403 且带模式名', last(c.calls).code === 403 && /closed-agent/.test(last(c.calls).body.error)));
  await bad({ key: 'group:123', message: 'x' }, { allowed: false, sessions: {} }, 'C6 未建会话且不在白名单', (c) => ok('C6 会话不存在且不在白名单 → 403', last(c.calls).code === 403 && /尚未创建/.test(last(c.calls).body.error)));
  await bad({ key: 'group:123', message: 'x' }, { dshReady: false, sessions: { 'group:123': { id: 's' } } }, 'C7 DSH 不可用', (c) => ok('C7 会话存在但 DSH 不可用 → 503（不是 500/403）', last(c.calls).code === 503));
  await bad({ key: 'group:123', message: 'x' }, { allowed: true, dshReady: false }, 'C8 白名单放行但 DSH 挂', (c) => ok('C8 白名单内的会话也一样卡在 DSH 可用性', last(c.calls).code === 503));
  await bad({ key: 'private:456', message: 'x' }, { sessions: { 'private:456': { id: 's' } } }, 'C9 已建会话免白名单', (c) => ok('C9 已建会话可以直接投递（白名单不是唯一条件）', last(c.calls).body.ok === true));
}

console.log('D notify-ai 正文与 silentTurns（v1/v2 两套正文 + 失败收尾）');
{
  {
    const c = mk({ key: 'group:123', message: '记得喝水' }, { sessions: { 'group:123': { id: 's' } }, role: '小吉' });
    await c.hit('POST', '/api/console/notify-ai');
    const r = last(c.calls);
    const sent = c.calls.deliver[0];
    ok('D1 v1 成功回 ok+key+sessionId', r.body.ok === true && r.body.key === 'group:123' && r.body.sessionId === 'sid-1');
    ok('D2 正文含角色标题与提醒原文', sent.text.includes('【当前角色】小吉') && sent.text.includes('记得喝水'));
    ok('D3 v1 正文不含会话 key/令牌行（那是 v2 专属）', !sent.text.includes('【会话令牌】') && !sent.text.includes('【会话 key】'));
    ok('D4 v1 正文尾部提示「不要输出会发到 QQ 的内容」', sent.text.includes('请不要输出会发到 QQ 的内容'));
    ok('D5 投递用 silent:true', sent.o && sent.o.silent === true);
    ok('D6 成功记一条 activity', c.calls.activity.length === 1 && c.calls.activity[0].includes('记得喝水'));
    ok('D7 成功后 silentTurns 里留着这次登记（由下游消费）', c.silentTurns.get('sid-1')?.length === 1);
  }
  {
    const c = mk({ key: 'group:123', message: 'm' }, { sessions: { 'group:123': { id: 's' } }, role: '', mode: 'reserved2', agentToken: 'tk-999' });
    await c.hit('POST', '/api/console/notify-ai');
    const sent = c.calls.deliver[0];
    ok('D8 v2 正文必须写明会话 key（防弱档模型抄格式样例）', sent.text.includes('【会话 key】group:123'));
    ok('D9 v2 正文必须带会话令牌', sent.text.includes('【会话令牌】tk-999'));
    ok('D10 v2 尾部提示用发送工具、并给出收尾工具名', sent.text.includes('mcp__snowluma__qq_send_message') && sent.text.includes('qq_end_turn'));
    ok('D11 没有角色时不留「【当前角色】」空标题', !sent.text.includes('【当前角色】'));
  }
  {
    const c = mk({ key: 'group:123', message: 'm' }, { sessions: { 'group:123': { id: 's' } }, deliverFail: true });
    await c.hit('POST', '/api/console/notify-ai');
    ok('D12 投递失败 → 500 且带下游错误', last(c.calls).code === 500 && /会话不可用/.test(last(c.calls).body.error));
    ok('D13 失败要把 silentTurns 里刚登记的那条撤掉（否则永久少一次静默额度）', !c.silentTurns.has('sid-1'));
    ok('D14 失败不记 activity', c.calls.activity.length === 0);
  }
  {
    const c = mk({ key: 'group:123', message: 'm' }, { sessions: { 'group:123': { id: 's' } }, deliverThrows: true });
    await c.hit('POST', '/api/console/notify-ai');
    ok('D15 抛异常 → 500 且把异常消息透出', last(c.calls).code === 500 && /投递炸了/.test(last(c.calls).body.error));
    ok('D16 抛异常也要撤掉 silentTurns 登记', !c.silentTurns.has('sid-1'));
  }
  {
    const pre = new Map([['sid-1', [{ id: 'other', ts: 1 }]]]);
    const c = mk({ key: 'group:123', message: 'm' }, { sessions: { 'group:123': { id: 's' } }, silentTurns: pre, deliverFail: true });
    await c.hit('POST', '/api/console/notify-ai');
    ok('D17 撤回时只删自己那条，别人的静默额度不动', pre.get('sid-1')?.length === 1 && pre.get('sid-1')[0].id === 'other');
  }
  {
    const c = mk({ key: 'group:123', message: 'm' }, { sessions: { 'group:123': { id: 's' } }, ensureThrows: true });
    await c.hit('POST', '/api/console/notify-ai');
    ok('D18 ensureSession 抛异常 → 500，且没去投递', last(c.calls).code === 500 && c.calls.deliver.length === 0);
  }
}

console.log('E context（读不到文件也是状态，不是 500）');
{
  const c = mk();
  await c.hit('GET', '/api/console/context');
  const r = last(c.calls).body;
  ok('E1 文件不存在 → ok:true + note 指向 dsh-guard', r.ok === true && /dsh-guard/.test(r.note));
  ok('E2 兜底响应里 tokens/trigger/ratio 全是 null、alerts 是空数组', r.tokens === null && r.trigger === null && r.ratio === null && Array.isArray(r.alerts) && r.alerts.length === 0);
  ok('E3 兜底 measurable=false（不能让人把估计当实况）', r.measurable === false);

  const c2 = mk();
  fs.writeFileSync(path.join(c2.dir, 'dsh-ctx-watch.json'), JSON.stringify({ at: 'T', session: 'home', tokens: 120, trigger: 200, measurable: true, source: 'api', triggerSource: 'cfg', compactions: 11, alerts: [{ l: 1 }] }));
  await c2.hit('GET', '/api/console/context');
  const r2 = last(c2.calls).body;
  ok('E4 正常读数原样透出', r2.tokens === 120 && r2.trigger === 200 && r2.session === 'home' && r2.source === 'api');
  ok('E5 ratio 服务端算好（120/200=0.6）', Math.abs(r2.ratio - 0.6) < 1e-9);
  ok('E6 compactions 透出', r2.compactions === 11);
  ok('E7 homeFound 默认 true', r2.homeFound === true);

  const c3 = mk();
  fs.writeFileSync(path.join(c3.dir, 'dsh-ctx-watch.json'), JSON.stringify({ tokens: 0, trigger: 0, measurable: false, homeFound: false, compactions: 'x' }));
  await c3.hit('GET', '/api/console/context');
  const r3 = last(c3.calls).body;
  ok('E8 tokens=0 视为未知（null）而不是 0', r3.tokens === null && r3.trigger === null);
  ok('E9 meas/ratio 跟着 null：0 不参与相除', r3.ratio === null && r3.measurable === false);
  ok('E10 compactions 非数字 → null', r3.compactions === null);
  ok('E11 homeFound=false 要透出来（家会话没了是大事）', r3.homeFound === false);

  // E12 只有 tokens 没有 trigger：ratio 必须是 null，不能变成 Infinity/NaN。
  // 这条专门盯着 `tokens && trigger` 这个连接词 —— 写成 || 就会去算 tokens/null。
  const c4 = mk();
  fs.writeFileSync(path.join(c4.dir, 'dsh-ctx-watch.json'), JSON.stringify({ tokens: 4096, measurable: true }));
  await c4.hit('GET', '/api/console/context');
  const r4 = last(c4.calls).body;
  ok('E12 只有 tokens 没有 trigger → ratio=null（不算成 Infinity）', r4.tokens === 4096 && r4.trigger === null && r4.ratio === null);
}

console.log('F refine 三端点（预览/真精炼/回滚）');
{
  const c = mk();
  await c.hit('GET', '/api/console/refine-experiences');
  const r = last(c.calls).body;
  ok('F1 GET 走 dryRun 预览', c.calls.refine.o.dryRun === true);
  ok('F2 GET 附 backups 列表', Array.isArray(r.backups) && r.backups[0].name === 'b1.json');
  ok('F3 预览没给 threshold 时用 ecfg.refineSimilarity 兜底', r.threshold === 0.9);
  ok('F4 GET 把 cfg 交给 resolveExperienceConfig（不自己取内部字段）', c.calls.ecfgSeen === c.cfg);

  const c2 = mk({}, { preview: { ok: true, merged: 2, threshold: 0.75 } });
  await c2.hit('GET', '/api/console/refine-experiences');
  ok('F5 预览自带 threshold 时以它为准', last(c2.calls).body.threshold === 0.75);

  const c3 = mk({}, { body: { dryRun: true } });
  await c3.hit('POST', '/api/console/refine-experiences', { method: 'POST', headers: {} });
  ok('F6 POST 带 dryRun=true 时只预览', c3.calls.refine.o.dryRun === true);
  ok('F7 POST 回 backups 列表', Array.isArray(last(c3.calls).body.backups));

  const c4 = mk({}, { body: {} });
  await c4.hit('POST', '/api/console/refine-experiences', { method: 'POST', headers: {} });
  ok('F8 POST 不带 dryRun 就真精炼（dryRun=false）', c4.calls.refine.o.dryRun === false);

  const c5 = mk({}, { body: { dryRun: 'true' } });
  await c5.hit('POST', '/api/console/refine-experiences', { method: 'POST', headers: {} });
  ok('F9 dryRun 只认布尔 true（字符串 "true" 不算）', c5.calls.refine.o.dryRun === false);

  const c6 = mk({}, { bodyThrows: true });
  await c6.hit('POST', '/api/console/refine-experiences', { method: 'POST', headers: {} });
  ok('F10 body 解析失败退化成空对象（照常精炼，不 500）', c6.calls.refine.o.dryRun === false && last(c6.calls).body.ok === true);

  const c7 = mk({}, { refineThrows: true });
  await c7.hit('GET', '/api/console/refine-experiences');
  ok('F11 精炼抛异常 → 500 且把消息透出', last(c7.calls).code === 500 && last(c7.calls).body.error === '精炼炸了');

  const c8 = mk({}, { body: { backup: '  b1.json  ' } });
  await c8.hit('POST', '/api/console/refine-rollback', { method: 'POST', headers: {} });
  ok('F12 回滚 backup 名 trim 后再用', c8.calls.rollback.backup === 'b1.json');
  ok('F13 回滚带 ecfg（与精炼同一套配置）', c8.calls.rollback.o.ecfg.refineSimilarity === 0.9);
  ok('F14 回滚也回 backups 列表', Array.isArray(last(c8.calls).body.backups));

  const c9 = mk({}, { rollbackThrows: true });
  await c9.hit('POST', '/api/console/refine-rollback', { method: 'POST', headers: {} });
  ok('F15 回滚抛异常 → 500 且透出原因', last(c9.calls).code === 500 && last(c9.calls).body.error === '回滚炸了');
}

console.log('G 路由表（键形态与未命中）');
{
  const c = mk();
  const keys = Object.keys(c.routes).sort();
  ok('G1 正好 7 个键', keys.length === 7);
  ok('G2 键是「方法 + 空格 + 路径」形态', keys.every((k) => /^(GET|POST) \/api\/console\//.test(k)));
  ok('G3 refine-experiences 的 GET 与 POST 是两个键（不能合并）', Boolean(c.routes['GET /api/console/refine-experiences']) && Boolean(c.routes['POST /api/console/refine-experiences']));
  const miss = await c.hit('GET', '/api/console/whatever');
  ok('G4 未命中路径没有键（调用方靠 !route 判空）', miss.hit === false);
  const wrongMethod = await c.hit('POST', '/api/console/health-alerts', { method: 'POST', headers: {} });
  ok('G5 方法不对也算未命中（health-alerts 只认 GET）', wrongMethod.hit === false);
  ok('G6 返回的是对象路由表而不是布尔', typeof c.routes === 'object' && c.routes !== null);
}

if (fails.length) {
  console.log(`\n✗ ${fails.length} 条没过：${fails.join('、')}`);
  process.exit(1);
}
console.log(`\n✓ ${pass} 通过 / 0 失败`);