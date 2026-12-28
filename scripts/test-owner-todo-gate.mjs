/**
 * 「要你定的事」准入门闸 + 过期机制判据（TDD，纯函数，不连桥接）
 *
 * 三个真实毛病（老大 2026-12-08 21:52 原话）：
 *  ① 「只有高收益或者高风险的才要放进要我定的事，不要啥都放」
 *     —— 现在 inferKind 兜底 return "decision"，任何没特征的事都进主区。
 *  ② 「一些做完的也不会自己撤」
 *     —— sweepExits 只有 verify pass / settled / selffix stale，缺 TTL 过期。
 *  ③ 「学下社区机制，用户什么时候决断」
 *     —— 社区审批门：pending 带 TTL，过期=未决（silence is not consent）；
 *        审批门只留给人能加判断的高风险/高收益决策，其余 allow/deny 不进闸门。
 *
 * 社区来源（2026-12-08 查证）：
 *  - agent-policy-kit/docs/approvals.md：keep approve set small；TTL 过期=denied
 *  - fail-closed-gate：expired records name no decider，沉默不是同意
 *  - SAFE-Agentathon approval-workflow：24h 超时 EXPIRED，风险分级
 *  - zulu-assistant GUARDRAILS：unused approvals expire，过期不自动重开
 */
import {
  gateForOwner, shouldExpireExpired, sweepExits, inferKind, isOwnerFacing,
  DEFAULT_DECISION_TTL_DAYS, DEFAULT_OBSERVE_TTL_DAYS
} from '../src/owner/owner-todo-triage.js';

let pass = 0, fail = 0;
const check = (cond, name, extra = '') => {
  if (cond) { pass++; console.log(`  OK   ${name}${extra ? ' — ' + extra : ''}`); }
  else { fail++; console.log(`  FAIL ${name}${extra ? ' — ' + extra : ''}`); }
};
const DAY = 86400000;
// 2026-12-23 修时间炸弹：原来写死 Date.parse('2026-12-08T21:52:00Z')，
// 而 gateForOwner(item) 不传 now 时取 Date.now()。写的那天 fixture 是"新"的，
// 过了 14 天 TTL 之后，所有"该进主区"的用例全被判「超 14 天未决，自动出池」——
// CI 上 5 条红就是这么来的（代码没坏，是夹具随墙上时钟过期）。
// 改成相对现在取，判据不变；要测过期就显式减天数。
const NOW = Date.now();
const mk = (o = {}) => ({ id: 'x', title: 'x', status: 'open', createdAt: NOW, why: '', options: [], priority: 'normal', ...o });

console.log('## ① 准入门闸：只有高风险/高收益才进主区');
{
  const highRisk = mk({ irreversible: true, options: ['A', 'B'] });
  check(gateForOwner(highRisk).admit === true, '不可逆 + 有选项 → 进主区');

  const highYield = mk({ options: ['收窄', '维持'], why: '影响安全面，两个方案都能立刻拍' });
  check(gateForOwner(highYield).admit === true, '高收益（现成二选一）→ 进主区');

  const blocking = mk({ blocking: true });
  check(gateForOwner(blocking).admit === true, '卡住别的活 → 进主区');

  const highPrio = mk({ priority: 'high' });
  check(gateForOwner(highPrio).admit === true, '人标 high 仍是准入信号（保留偏置）');

  const plain = mk({ title: '随手记一件事' });
  check(gateForOwner(plain).admit === false, '无风险无收益的琐事 → 挡出主区');
  check(gateForOwner(plain).reason.includes('低'), '挡出时给出可读理由', gateForOwner(plain).reason);

  const observe = mk({ title: '回访机制关闸后观察', why: '看是否开始产出', options: ['看', '等'] });
  check(gateForOwner(observe).admit === false, '等结果类 → 挡出主区（归折叠区）');

  const selffix = mk({ title: '回归自检 4 红', why: '我自己重跑', options: ['改', '跑'] });
  check(gateForOwner(selffix).admit === false, '我该办完类 → 挡出主区');

  const settled = mk({ title: '已拍板', why: '结论：按 A 执行' });
  check(gateForOwner(settled).admit === false, '已判过 → 挡出（归档）');

  const expired = mk({ irreversible: true, createdAt: NOW - 30 * DAY });
  check(gateForOwner(expired, NOW).admit === false, '高风险但超 TTL 未决 → 挡出主区');
}

console.log('## ② TTL 过期：沉默不是同意');
{
  const fresh = mk({ createdAt: NOW - 2 * DAY });
  check(shouldExpireExpired(fresh, NOW).expire === false, '2 天内的决策项不过期');

  const staleDecision = mk({ createdAt: NOW - (DEFAULT_DECISION_TTL_DAYS + 1) * DAY });
  const r = shouldExpireExpired(staleDecision, NOW);
  check(r.expire === true, `决策项超 ${DEFAULT_DECISION_TTL_DAYS} 天 → 过期`);
  check(r.reason.includes('沉默'), '过期理由写明「沉默不是同意」', r.reason);

  const staleObserve = mk({ title: '看是否开始产出', why: '等数据', createdAt: NOW - (DEFAULT_OBSERVE_TTL_DAYS + 1) * DAY });
  check(shouldExpireExpired(staleObserve, NOW).expire === true, '等结果项超观察期 → 过期撤出');

  const doneOne = mk({ status: 'done', doneAt: NOW - DAY, createdAt: NOW - 40 * DAY });
  check(shouldExpireExpired(doneOne, NOW).expire === false, '已处理项不重复走过期（否则 done 会被反复扫）');
}

console.log('## ③ sweepExits 增加过期出池');
{
  const items = [
    mk({ id: 'a', title: '新拍板', irreversible: true, createdAt: NOW - DAY }),
    mk({ id: 'b', title: '老拍板', irreversible: true, createdAt: NOW - 20 * DAY }),
    mk({ id: 'c', title: '等结果', why: '等数据', createdAt: NOW - 20 * DAY }),
    mk({ id: 'd', title: '自证结束', verify: { lastResult: 'pass' } }),
    mk({ id: 'e', title: '已判', why: '结论：按 A 执行' }),
  ];
  const { toDone, toStale } = sweepExits(items, { nowMs: NOW });
  const ids = toDone.map((x) => x.id);
  check(ids.includes('b'), '老拍板超期 → 自动 done');
  check(ids.includes('c'), '老等结果超观察期 → 自动 done');
  check(ids.includes('d'), 'verify pass → 自动 done（原机制保留）');
  check(ids.includes('e'), 'settled → 自动 done（原机制保留）');
  check(!ids.includes('a'), '新拍板不动');
}

console.log('## ④ 反向注入：证明判据不是写死');
{
  const risky = mk({ title: '随手记', irreversible: true, createdAt: NOW - DAY });
  check(gateForOwner(risky, NOW).admit === true, '琐事加 irreversible 后必须准入（证明看特征不看标题）');
  const plain = mk({ title: '随手记' });
  check(gateForOwner(plain, NOW).admit === false, '去掉 irreversible 后必须挡出');

  const old = mk({ createdAt: NOW - 20 * DAY });
  check(shouldExpireExpired(old, NOW).expire === true, '20 天前 → 过期');
  check(shouldExpireExpired(old, NOW - 19 * DAY).expire === false, '时间倒回 19 天前 → 不过期（证明看时钟）');
}

console.log('## ⑤ isOwnerFacing 与新门闸一致性');
{
  const item = mk({ title: '随手记' });
  check(isOwnerFacing(item) === false, '旧接口也走新门闸，不能绕过');
}

console.log(`\n${pass} PASS / ${fail} FAIL`);
process.exit(fail ? 1 : 0);
