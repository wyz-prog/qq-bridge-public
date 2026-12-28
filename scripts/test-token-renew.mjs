// 回归测试：令牌失效自恢复（2026-12-06）
//
// 现场：老大截图——二代仿真模式的私聊窗口里，agent 说
//   「令牌已失效，所有 QQ 工具都返回 agent token 无效……你那边能重新触发一下
//    这个私聊窗口的唤醒吗？重新触发后会给我一个新令牌」。
// 根因：不是 QQ 平台 access_token 的 TTL 到期，而是桥接 retireSession「换本子」
//   时轮换 st.agentToken（bridge.js:11279），在途/后续回合手里还是旧令牌 →
//   逐端点严格校验 agentTokenOk 全部 403。宽限表只覆盖集中关卡 x-agent-call，
//   会话绑定端点不认，于是 agent 只能求人重触发唤醒。
// 修法（社区成熟做法：失效强制刷一次重试）：
//   在 sendJson 唯一的 403「agent token 无效」出口，当请求令牌命中退役宽限表
//   且 key 匹配时，回带当前新令牌 + 明确指引，让 agent 下一句自恢复——
//   不主动重推 bootstrap（退役场景多，凭空唤醒会刷屏烧钱），不改退役语义。
//
// 安全边界（一条都不能松）：
//   · 回带只在「令牌命中宽限表 + key 匹配 + 目标 key 确有活跃新令牌」时发生；
//   · 陌生令牌/跨会话 key/真·无效令牌一律返回 null，交给原报错；
//   · 新令牌本身是内部凭据，文案必须明确「不要发给对方/不要写进回复」。

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { renewTokenHintFor } from '../src/token/token-renew.js';
import { bridgeSource } from './lib/bridge-source.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const bridge = bridgeSource();
const modSrc = fs.readFileSync(path.join(ROOT, 'src/token/token-renew.js'), 'utf8');

let pass = 0;
let fail = 0;
const ok = (name, cond, detail = '') => {
  if (cond) { pass += 1; console.log(`  \u2713 ${name}`); }
  else { fail += 1; console.log(`  \u2717 ${name}${detail ? ` — ${detail}` : ''}`); }
};

const OLD_KEY = 'private:<qq-id>';
const OLD_TOKEN = 'a'.repeat(48);
const NEW_TOKEN = 'b'.repeat(48);
const NOW = 1_700_000_000_000;

// ctx：模拟桥接侧的三个真源回调
function makeCtx(over = {}) {
  return {
    graceLookup: (t) => (t === OLD_TOKEN ? { key: OLD_KEY, exp: NOW + 1000 } : null),
    liveTokenFor: (k) => (k === OLD_KEY ? NEW_TOKEN : null),
    nowMs: NOW,
    ...over,
  };
}

console.log('[1] renewTokenHintFor 纯函数行为');

// 1-1 主场景：旧令牌命中宽限表 + key 匹配 + 有新令牌 → 回带新令牌
{
  const r = renewTokenHintFor(OLD_TOKEN, OLD_KEY, makeCtx());
  ok('退役旧令牌 → 返回自恢复提示（非 null）', !!r, JSON.stringify(r));
  ok('提示里带当前新令牌', !!r && r.error?.includes(NEW_TOKEN), JSON.stringify(r));
  ok('提示带新令牌字段（供结构化返回）', !!r && typeof r === 'object' && r.newToken === NEW_TOKEN);
  ok('提示让 agent 自己重试、不用求人', !!r && /重试|再调一次|不用.*重新/.test(r.error ?? ''), JSON.stringify(r));
  ok('提示点名令牌是「已更新/换了本子」而非「你填错」', !!r && /更新|新令牌|换本子|轮换/.test(r.error ?? ''), JSON.stringify(r));
  ok('提示明确这是内部凭据、不许发给对方', !!r && /不要.*发|绝不|内部凭据/.test(r.error ?? ''), JSON.stringify(r));
}

// 1-2 陌生令牌（真·无效/乱填）→ 不回带新令牌
{
  const r = renewTokenHintFor('totally-unknown', OLD_KEY, makeCtx());
  ok('陌生令牌 → 返回 null（不给任何令牌）', r === null, JSON.stringify(r));
}

// 1-3 跨会话 key：令牌属于 A 会话，却拿去打 B 会话 → 不回带
{
  const r = renewTokenHintFor(OLD_TOKEN, 'group:999999', makeCtx());
  ok('跨会话 key → 返回 null（不把新令牌泄露给别的会话）', r === null, JSON.stringify(r));
}

// 1-4 目标 key 已经没有活跃新令牌（会话真没了）→ 不回带
{
  const r = renewTokenHintFor(OLD_TOKEN, OLD_KEY, makeCtx({ liveTokenFor: () => null }));
  ok('目标无活跃会话 → 返回 null', r === null, JSON.stringify(r));
}

// 1-5 宽限已过期 → 不回带
{
  const r = renewTokenHintFor(OLD_TOKEN, OLD_KEY, makeCtx({
    graceLookup: (t) => (t === OLD_TOKEN ? { key: OLD_KEY, exp: NOW - 1 } : null),
  }));
  ok('宽限过期 → 返回 null', r === null, JSON.stringify(r));
}

// 1-6 宽限记录 key 为空 → 不回带
{
  const r = renewTokenHintFor(OLD_TOKEN, OLD_KEY, makeCtx({
    graceLookup: () => ({ key: null, exp: NOW + 1000 }),
  }));
  ok('宽限记录无归属 key → 返回 null', r === null, JSON.stringify(r));
}

// 1-7 空令牌 / 非字符串 → 不回带
{
  ok('空字符串 → null', renewTokenHintFor('', OLD_KEY, makeCtx()) === null);
  ok('undefined → null', renewTokenHintFor(undefined, OLD_KEY, makeCtx()) === null);
  ok('null → null', renewTokenHintFor(null, OLD_KEY, makeCtx()) === null);
}

// 1-8 结构健壮性：ctx 缺回调不炸，返回 null
{
  const safe = (() => { try { return renewTokenHintFor(OLD_TOKEN, OLD_KEY, {}) === null; } catch { return false; } })();
  ok('ctx 缺回调不抛异常', safe);
}

console.log('[2] 桥接侧接线（sendJson 单点出口）');
ok('import 了 renewTokenHintFor', /export \{ renewTokenHintFor \} from '\.\/token\/token-renew\.js'|import \{ renewTokenHintFor \} from '\.\/token\/token-renew\.js'/.test(bridge));
ok('403「agent token 无效」出口仍在', /obj\.error === 'agent token 无效'/.test(bridge));
ok('keyHint 未命中时才走令牌自恢复', /if \(hint\)[\s\S]{0,200}?else[\s\S]{0,600}?renewTokenHintFor/.test(bridge));
ok('graceLookup 接的是离线宽限表', /graceLookup:[\s\S]{0,160}?retiredAgentTokens\.get/.test(bridge));
ok('liveTokenFor 接的是活跃二代会话', /liveTokenFor:[\s\S]{0,220}?socialV2\.conversations\.get[\s\S]{0,120}?agentToken/.test(bridge));
ok('自恢复结果用 tokenRenew 标记', /obj = \{ ok: false, error: renew\.error, tokenRenew: true/.test(bridge));
ok('回带的新令牌来自当前会话（不是旧令牌自身）', /newToken:\s*renew\.newToken/.test(bridge));

console.log('[2b] harness import 注入守卫');
const harnessSrc = fs.readFileSync(path.join(ROOT, 'scripts/audit-bridge-harness.mjs'), 'utf8');
ok('harness import 了 token-renew 模块', /import \* as tokenRenew from '\.\.\/src\/token\/token-renew\.js'/.test(harnessSrc));
// 【2026-12-19】harness 现在整个命名空间注入（`tokenRenew,`），不再 spread；守卫的不变量不变：vm 里拿得到 token-renew。
ok('harness 把 tokenRenew 注入 vm context', /\.{3}tokenRenew,|(^|\s)tokenRenew,/.test(harnessSrc));

console.log('[3] 退役语义与安全边界未被削弱');
ok('retireSession 仍轮换 agentToken', /st\.agentToken = crypto\.randomBytes\(24\)/.test(bridge));
ok('旧令牌仍进 24h 宽限表', /retiredAgentTokens\.set\(prevToken.*AGENT_TOKEN_GRACE_MS/.test(bridge));
ok('逐端点会话绑定仍严格（agentTokenOk 未放行宽限）', /const agentTokenOk = \(key, token\) => \{[\s\S]{0,400}?tokenEq\(token, st\.agentToken\)/.test(bridge));
ok('模块注释写明不可把新令牌发给对方', /不要.*发|绝不|内部凭据/.test(modSrc));

console.log(`\n${fail === 0 ? '全部通过' : '有失败'}：${pass} 通过 / ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
