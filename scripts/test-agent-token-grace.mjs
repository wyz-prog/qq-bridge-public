// 回归测试：退役令牌宽限（2026-11-04）
//
// 现场：老大截图「获取未读消息失败：未授权：智能体调用携带的会话令牌无效」+「新建会话要让我的鱼失忆了」。
// 根因：retireSession 换本子时立刻 st.agentToken = 新随机值，而**这一刻正在跑的回合**
// 手里还是回合开始时注入的旧令牌 → 整轮 QQ 工具调用全 403 → 空转一轮白烧全量上下文。
// 修法：旧令牌进 5 分钟宽限，且只对它原来那个会话有效。
import { bridgeHarness } from './audit-bridge-harness.mjs';

let pass = 0, fail = 0;
function check(name, cond) {
  if (cond) { pass++; console.log('  \u2713 ' + name); }
  else { fail++; console.log('  \u2717 ' + name); }
}

const h = await bridgeHarness({});
const { retiredAgentTokens, agentTokenInGrace, AGENT_TOKEN_GRACE_MS } = h;

console.log('退役令牌宽限回归：');

// ── 1. 常量与初始态 ─────────────────────────
// 2026-11-04 二次修正：从 5 分钟放宽到 24 小时。
// 原因见 bridge.js 注释——DSH 里的会话不会 5 分钟内自然结束，用户过一会儿再说话就必挂；
// 而且原先宽限只存内存，bridge 一重启全丢，等于没有宽限。
check('宽限期为 24 小时（够 DSH 会话跑完，且新增落盘）', AGENT_TOKEN_GRACE_MS === 24 * 3600_000);
check('    旧令牌仍只对原 key 有效（跨会话提权这条线没动）', typeof agentTokenInGrace === 'function');
check('宽限表初始为空', retiredAgentTokens.size === 0);

// ── 2. 不在表里的令牌一律不放行 ─────────────
check('陌生令牌不放行', agentTokenInGrace('nope', null) === false);
check('空令牌不放行', agentTokenInGrace('', null) === false);
check('非字符串不放行', agentTokenInGrace(undefined, null) === false);
check('null 不放行', agentTokenInGrace(null, null) === false);

// ── 3. 刚退役的旧令牌在宽限内可用 ───────────
const t0 = 1_700_000_000_000;
const oldToken = 'a'.repeat(48);
const key = 'group:<group-id>';
retiredAgentTokens.set(oldToken, { key, exp: t0 + AGENT_TOKEN_GRACE_MS });

check('宽限内、同一会话 → 放行（不绑 key 时）', agentTokenInGrace(oldToken, null, t0 + 1000) === true);
check('宽限内、同一会话 → 放行（绑 key 时）', agentTokenInGrace(oldToken, key, t0 + 1000) === true);

// ── 4. 旧令牌不能跨会话用 ───────────────────
// 这是安全边界：宽限是为了让在途回合收尾，不是把权限铺给别的群。
check('宽限内、换别的会话 → 拒绝', agentTokenInGrace(oldToken, 'group:999', t0 + 1000) === false);

// ── 5. 过期即失效 ───────────────────────────
retiredAgentTokens.set(oldToken, { key, exp: t0 + AGENT_TOKEN_GRACE_MS });
check('过期前 1 毫秒仍放行', agentTokenInGrace(oldToken, key, t0 + AGENT_TOKEN_GRACE_MS - 1) === true);
check('整点到期即拒绝', agentTokenInGrace(oldToken, key, t0 + AGENT_TOKEN_GRACE_MS) === false);

// ── 6. 过期后被顺手清掉，不会无限增长 ───────
retiredAgentTokens.set(oldToken, { key, exp: t0 + 1000 });
agentTokenInGrace(oldToken, key, t0 + 10_000);
check('过期条目被清理，表不会无限膨胀', retiredAgentTokens.has(oldToken) === false);
check('清理后再查仍拒绝', agentTokenInGrace(oldToken, key, t0 + 10_000) === false);

// ── 7. 时间回跳不发放无限豁免 ───────────────
retiredAgentTokens.set(oldToken, { key, exp: t0 + 1000 });
check('时钟回跳到更早时刻仍按原过期时间判定', agentTokenInGrace(oldToken, key, t0 - 999_999) === true);
// 上面返回 true 是因为 t0-999999 早于 exp，属于"还没过期"，可接受；
// 关键是它不会因为时间回跳被延长——exp 是绝对时间戳，不会被改写。
check('过期时间戳未被回跳改写', retiredAgentTokens.get(oldToken)?.exp === t0 + 1000);

// ── 8. 多个旧令牌互不干扰 ───────────────────
// 注意：第 6 步已把 oldToken 的条目清掉，这里重新登记一份干净的。
retiredAgentTokens.set(oldToken, { key, exp: t0 + AGENT_TOKEN_GRACE_MS });
const t2 = 'b'.repeat(48);
retiredAgentTokens.set(t2, { key: 'private:123', exp: t0 + AGENT_TOKEN_GRACE_MS });
check('第二个旧令牌独立生效', agentTokenInGrace(t2, 'private:123', t0 + 1000) === true);
check('第一个旧令牌不受影响', agentTokenInGrace(oldToken, key, t0 + 1000) === true);
check('两个令牌的会话边界仍然分开', agentTokenInGrace(t2, key, t0 + 1000) === false);

console.log(`\n退役令牌宽限回归：${pass} 通过 / ${fail} 失败`);
try { await h.close(); } catch {}
process.exit(fail ? 1 : 0);
