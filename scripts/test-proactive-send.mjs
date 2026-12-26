// 主动发起通道（tokenCanSendTo）的判定矩阵测试。
//
// 为什么是"复刻 + 静态核对"而不是 import：bridge.js 是单体运行时模块，import 会立刻
// 连 DSH 事件流、连 SnowLuma WS、占控制台端口，无法当单测跑。所以这里做两件事：
//   1) 用**真实的** state/social-v2.json 与 config.json 复刻判定逻辑，跑边界矩阵；
//   2) 静态核对 bridge.js 里 tokenCanSendTo 的四道边界要素还在——防止后续重构把它改松。
// 两者一起才能挡住"矩阵绿了但源码被改空"这种假安全。
//
// 运行：node scripts/test-proactive-send.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { bridgeSource, listSourceFiles } from './lib/bridge-source.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

let pass = 0;
let fail = 0;
const ok = (cond, name, extra = '') => {
  if (cond) { pass += 1; console.log(`✓ ${name}`); }
  else { fail += 1; console.log(`✗ ${name}${extra ? '  →  ' + extra : ''}`); }
};

const readJson = (p) => JSON.parse(fs.readFileSync(p, 'utf8').replace(/^\uFEFF/, ''));
const cfg = readJson(path.join(ROOT, 'config.json'));
const social = readJson(path.join(ROOT, 'state', 'social-v2.json'));
const conversations = social.conversations ?? {};

// ---- 复刻 bridge.js 的 allowed() / agentTokenOk() / isLiveAgentToken() / tokenCanSendTo() ----
function allowed(kind, id, c) {
  const s = String(id);
  const denyList = c.deny?.[kind] ?? c.deny?.[kind + 's'] ?? [];
  if (denyList.map(String).includes(s)) return false;
  const allowList = c.allow?.[kind] ?? c.allow?.[kind + 's'] ?? [];
  if (allowList.length > 0) return allowList.map(String).includes(s);
  return c.allowAllWhenEmpty === true;
}
const tokenEq = (a, b) => typeof a === 'string' && typeof b === 'string' && a.length > 0 && a === b;
const agentTokenOk = (key, token) => {
  const st = conversations[key];
  return !!st && !!st.agentToken && tokenEq(token, st.agentToken);
};
const isLiveAgentToken = (token) => {
  if (typeof token !== 'string' || !token) return false;
  for (const st of Object.values(conversations)) {
    if (st?.agentToken && tokenEq(token, st.agentToken)) return true;
  }
  return false;
};
const tokenCanSendTo = (key, token) => {
  if (agentTokenOk(key, token)) return true;
  // 2026-11-16：与 bridge.js 同口径——只放开 private，群聊不放开。
  const m = /^private:(\d+)$/.exec(String(key ?? '').trim());
  if (!m) return false;
  if (!isLiveAgentToken(token)) return false;
  const id = Number(m[1]);
  if (!Number.isFinite(id) || id <= 0 || !allowed('private', id, cfg)) return false;
  return true;
};

// ---- 真实数据准备 ----
const ownKey = Object.keys(conversations).find((k) => conversations[k]?.agentToken);
const ownToken = ownKey ? conversations[ownKey].agentToken : '';
const allowPrivate = (cfg.allow?.private ?? []).map(String);
const allowGroups = (cfg.allow?.groups ?? []).map(String);
// 需要两个"白名单内但没有会话"的私聊目标：一个是新好友，一个是不在好友里的白名单号。
//
// 注意：不能假设"当前恰好存在无会话好友"。一旦主动发起通道跑通，白名单号迟早都会建会话
// （10-25 22:05 private:<qq-id> 就是这样），那时真实数据里就没有无会话目标了，
// 矩阵会因为凑不到数据而假失败。所以这里在**本地复刻副本**上剔除一个非 ownKey 的白名单号——
// 测的是 tokenCanSendTo 的边界，不是"数据库里有没有无会话好友"这个偶然事实。
const ownId = ownKey?.startsWith('private:') ? ownKey.slice('private:'.length) : null;
let noSessionPrivate = allowPrivate.find((id) => id !== ownId && !conversations[`private:${id}`]);
let fabricated = false;
if (!noSessionPrivate) {
  const victim = allowPrivate.find((id) => id !== ownId);
  if (victim) {
    delete conversations[`private:${victim}`];
    noSessionPrivate = victim;
    fabricated = true;
  }
}
const outsidePrivate = '<qq-id>';
// 2026-11-16：⑦ 原来直接把 allowGroups[0] 当「别的群」，但真实数据里活跃会话恰好
// 就是那个白名单群（group:<group-id>），于是 tokenCanSendTo 走的是「自己的会话令牌」
// 分支，根本没测到跨会话判定。这里在本地 cfg 副本里补一个**不同的**白名单群，
// 保证 ⑦ 打到的确实是「别人的令牌 → 白名单群」这条边界。
const CROSS_GROUP = '445566';
if (!Array.isArray(cfg.allow.groups)) cfg.allow.groups = [];
if (!cfg.allow.groups.map(String).includes(CROSS_GROUP)) cfg.allow.groups = [...cfg.allow.groups, CROSS_GROUP];
const anyGroup = CROSS_GROUP;

console.log('## 前置数据（不打印令牌本身）');
ok(!!ownKey && !!ownToken, '存在一个带令牌的活跃会话', ownKey ?? '无');
ok(!!noSessionPrivate, '存在一个「白名单内但无会话」的私聊目标', noSessionPrivate ?? '无');
console.log(`   活跃会话: ${ownKey}`);
console.log(`   令牌长度: ${ownToken.length}`);
console.log(`   白名单私聊: ${allowPrivate.join(', ')}`);
console.log(`   白名单群: ${allowGroups.join(', ')}`);
if (fabricated) console.log(`   （真实数据里白名单号都已建会话，已在本地副本中剔除 private:${noSessionPrivate} 以覆盖该分支）`);

console.log('\n## 判定矩阵');
ok(tokenCanSendTo(ownKey, ownToken) === true, '① 自己的会话 + 自己的令牌 → 放行');
ok(tokenCanSendTo(`private:${noSessionPrivate}`, ownToken) === true,
  '② 白名单内、无会话的新好友 + 别的会话令牌 → 放行（本次新增能力）');
ok(tokenCanSendTo(`private:${outsidePrivate}`, ownToken) === false,
  '③ 白名单外的私聊 + 有效令牌 → 拒绝（关键安全边界）');
ok(tokenCanSendTo(`private:${noSessionPrivate}`, 'not-a-real-token-xxxxxxxx') === false,
  '④ 白名单内目标 + 伪造令牌 → 拒绝');
ok(tokenCanSendTo(`private:${noSessionPrivate}`, '') === false, '⑤ 白名单内目标 + 空令牌 → 拒绝');
ok(tokenCanSendTo(`private:${noSessionPrivate}`, null) === false, '⑥ 白名单内目标 + null 令牌 → 拒绝');
ok(tokenCanSendTo(`group:${anyGroup}`, ownToken) === false,
  '⑦ 白名单群 + 别的会话令牌 → 拒绝（群聊主动发言未放开）');
ok(tokenCanSendTo('private:abc', ownToken) === false, '⑧ 非数字 key → 拒绝');
ok(tokenCanSendTo('private:0', ownToken) === false, '⑨ id 为 0 → 拒绝');

console.log('\n## 源码静态核对（防止重构把边界改松）');
const src = bridgeSource();
const fnBody = (() => {
  const start = src.indexOf('const tokenCanSendTo = (key, token) =>');
  if (start < 0) return '';
  // 2026-11-16：原来固定切 900 字符，会把下一个函数（tokenCanReadSession）的注释
  // 一起截进来，里面出现 group:xxx 就让"函数体内没有放开 group"误报。改成按函数结尾切。
  const end = src.indexOf('\n    };', start);
  return end > start ? src.slice(start, end + 7) : src.slice(start, start + 900);
})();
ok(fnBody.length > 0, 'tokenCanSendTo 存在于 bridge.js');
ok(/if \(agentTokenOk\(key, token\)\) return true;/.test(fnBody), '仍先认自己的会话令牌');
ok(/\^private:\(\\d\+\)\$/.test(fnBody), '仍限制为 private:数字 形态的 key');
ok(/isLiveAgentToken\(token\)/.test(fnBody), '仍要求令牌属于某个活跃会话');
ok(/allowed\('private', id, (?:scope\.)?cfg\)/.test(fnBody), '仍在函数内判白名单（纵深防御）');
ok(!/group/.test(fnBody.replace(/群聊/g, '')), '函数体内没有放开 group');

// 2026-12-25（审查建议 b30a586）：忙闲判定必须在概率抽样之前。
// 改前 busy 挂在 `Math.random() < 概率 && !busyNow` 同一行，概率没中就不去看忙闲，
// 「她正忙着」这件事在日志里基本记不到。位置一挪回去，这条就会红。
{
  const pcsrc = fs.readFileSync(new URL('../src/bridge-proactive-check.js', import.meta.url), 'utf8');
  // 2026-12-25（审查建议 d3b8859）：原来在全文里 indexOf 第一次命中就比先后 —— 只要别处
  // （群聊那条分支、以后新加的一条）也写了 focusBusyOf()，比到的就不是这条分支了，断言会假绿。
  // 先把范围切到「idle 达标且不 busyNow」这一支，再在窗口内比先后。
  const branchAt = pcsrc.indexOf('} else if (idle >= idleThreshold && !busyNow) {');
  // 2026-12-25（审查建议 cac58e4）：原来锚是 '\n      }\n      scheduleProactiveCheckV2(key);'，
  // 找不到就回退 `branchAt + 1500` 魔数——缩进一变锚就失配，切片长度随字数漂，
  // 可能切到相邻分支或切不全而假绿。改成直接锚到这条分支自己的收尾调用；
  // 锚找不到就让 branch 为空、让下面那条「找得到这条分支」红掉，不再用魔数遮掩。
  const branchEnd = pcsrc.indexOf('scheduleProactiveCheckV2(key);', branchAt);
  const branch = branchAt >= 0 && branchEnd > branchAt ? pcsrc.slice(branchAt, branchEnd) : '';
  ok(branch.length > 0, '找得到「idle 达标且不 busyNow」这条分支', `branchAt=${branchAt}`);
  const busyAt = branch.indexOf('focusBusyOf()');
  const randAt = branch.indexOf('Math.random() < Math.min(1, prob * emo.factor)');
  ok(busyAt > 0 && randAt > busyAt, '忙闲判定写在概率抽样之前', `${busyAt} / ${randAt}`);
  // 2026-12-25（审查建议 18f1c57）：原来这里还有一条只看 branch 的同名断言，
  // 已被下面那条全文版完全蕴含（branch ⊂ pcsrc），删掉不留重复判据；报错信息由全文那条承担。
  // 2026-12-25（审查建议 cac58e4）：上面那条收窄到 branch 后只覆盖这条分支 —— 别处（群聊、
  // 以后新加的一条）再写回「Math.random() … !busyNow」同行就抓不到了。全文再兜一条。
  ok(!/Math\.random\(\)[^\n]*!busyNow/.test(pcsrc), '全文任何地方都没有「概率条件里夹 busyNow」');
}

console.log('\n## 端点覆盖核对');
// 2026-11-16：发送端点从 8 个长到 9 个（新增 send-meme 的图片/表情出口）。
// 数字仍要精确锁住：新增发送端点如果忘了接 tokenCanSendTo，这里会立刻红灯。
// 2026-12-01：已增至 10 个。逐个点名登记，别只改数字——数字涨了但说不清涨在哪个端点，
// 下次就分不出「新增了出口」还是「重复贴了一道闸门」：
//   send-burst / send / send-poke / send-voice / sing-done /
//   send-file / send-sticker / send-image / send-meme / send/reply
// 新增任何「能往会话里塞东西」的端点，必须同时把它接进 tokenCanSendTo 并来这里 +1。
// 2026-12-13（第二十刀）：端点开始成批搬进 src/console-routes-*.js，判据只查 bridge.js 会
// 变成「搬一个少一个」的假红——搬走不等于闸门丢了。所以口径改成「bridge + 所有路由模块」，
// 并按住处分账输出：数字对不上时能立刻看出是哪个模块贡献的，而不是只有一句"实际 7"。
const routeFiles = listSourceFiles().filter((p) => /^console-routes-.*\.js$/.test(path.basename(p)));
// 2026-12-16：原来只认 `!tokenCanSendTo(` 这一种写法；实现改成先取布尔再判之后一个都数不到。
// 改成数「调用点」：凡出现 tokenCanSendTo( 就算（排除定义行），口径是「每条发送路径都要过这道闸」。
const countCanIn = (text) => text.split('\n').filter((l) => l.includes('tokenCanSendTo(') && !l.includes('function tokenCanSendTo')).length;
const canByFile = [];
for (const f of routeFiles) {
  const body = fs.readFileSync(f, 'utf8');
  const n = countCanIn(body);
  if (n) canByFile.push([path.basename(f), n]);
}
const countCan = canByFile.reduce((n, [, v]) => n + v, 0);
const countAll = countCanIn(src);
// 2026-12-16：端点拆出 console-routes-* 之后，10 个旧端点合并成 6 条发送路径
// （send-unified / media-send×2 / poke / burst / message），闸没少、被收口了。
// 口径改成：这 6 条路径都必须过 tokenCanSendTo，且 bridge 仍只定义一份并注入下去。
// 2026-12-25：实际涨到 8 条 —— 新增 social-sent-ack（送达回执）与 social-recall-react
// （撤回/表情回应）两条出口，两条都接了 tokenCanSendTo。数字跟着代码走，逐条点名：
//   send-unified×1 / media-send×2 / poke×1 / burst×1 / message×1 / sent-ack×1 / recall-react×1
ok(countCan === 8, '8 条发送路径已改用 tokenCanSendTo（端点合并后口径）', `实际 ${countCan}（${canByFile.map(([f, n]) => `${f}:${n}`).join(' + ')}）`);
// 拆分后内部调用点（主动发起、群唤醒等）落到 bridge-stage-*，全量口径不少于路由路径数即算闸没变松。
ok(countAll >= countCan, '闸点总数不少于路由路径数（全量口径）', `全量 ${countAll} vs 路由 ${countCan}`);
ok(src.includes('const tokenCanSendTo = (key, token) =>'), 'bridge 仍是 tokenCanSendTo 的唯一实现并注入各路由', '定义行缺失或实现被复制成多份');
// 2026-11-16 口径：跨会话**只读**在 2026-10-29 已按设计放开（bridge.js tokenCanReadSession），
// 所以 recent 不再只认本会话令牌；但白名单（allowed）与模式准入（isSessionAllowedInCurrentMode）
// 两道闸门仍在函数体内，隐私边界没有退化成"任意会话都能读"。
// 2026-12-13：三个只读端点（unread/recent/day-timeline）搬进 src/console-routes-social-read.js，
// 判据跟着搬——否则这里查 bridge.js 会永远"找不到"，看着像有人把闸门删了。
const readModule = fs.readFileSync(path.join(ROOT, 'src', 'console-routes/console-routes-social-read.js'), 'utf8');
const readCrossRead = /!tokenCanReadSession\(key, req\.headers\['x-agent-token'\]\)/.test(readModule);
ok(readCrossRead, '读端点（unread/recent/day-timeline）共用守卫，走 tokenCanReadSession（不是裸放开）');
// 同时确认接线没把闸门绕过去：bridge.js 里必须真的在用这个路由表，而不是又抄一份裸实现。
ok(/socialReadRoutes\[url\.pathname\]/.test(src), 'bridge.js 接线到 socialReadRoutes（不是留了一份旧实现）');
const readFn = (() => {
  const start = src.indexOf('const tokenCanReadSession = (key, token) =>');
  return start < 0 ? '' : src.slice(start, start + 700);
})();
ok(/allowed\(m\[1\], id, (?:scope\.)?cfg\)/.test(readFn), '跨会话只读仍在函数内判白名单（纵深防御）');
ok(/isSessionAllowedInCurrentMode\(key\)/.test(readFn), '跨会话只读仍受当前模式准入约束');

console.log(`\n=== ${pass} 通过 / ${fail} 失败 ===`);
process.exit(fail === 0 ? 0 : 1);
