// pollSnowlumaStatus 回归：心跳主流程走得通，看门狗段不打断后续健康上报。
// 跑法：node scripts/test-poll-snowluma-status.mjs
import { createPollSnowlumaStatus } from '../src/bridge-poll-snowluma-status.js';

let pass = 0, fail = 0;
const ok = (cond, name, extra = '') => {
  if (cond) { pass++; console.log(`  ✅ ${name}${extra ? ' — ' + extra : ''}`); }
  else { fail++; console.error(`  ❌ ${name}${extra ? ' — ' + extra : ''}`); }
};

const makeFetch = (data) => async () => ({
  ok: true, status: 200, json: async () => ({ status: 'ok', data }),
});

function makeDeps(overrides = {}) {
  const calls = { noteReceiveHealth: 0, reportSnowlumaHealth: 0, catchup: [] };
  return {
    calls,
    deps: {
      noteReceiveHealth: () => { calls.noteReceiveHealth++; },
      reportSnowlumaHealth: () => { calls.reportSnowlumaHealth++; },
      cfg: { snowluma: { httpUrl: 'http://snowluma.local:3000' } },
      snowlumaHealth: {},
      setHistoryCatchupBootDone: () => {},
      getHistoryCatchupBootDone: () => true,
      catchUpLostHistory: (why) => { calls.catchup.push(why); },
      // 2026-12-27：入站基准**默认不读真实 state**（注入 null）。
      // 原来直调 readLastInbound 会读 state/inbound-silence.json：干净检出没有这个文件、
      // 本机有，于是同一个测试在两种环境下走不同分支（覆盖率棘轮上就表现为「单跑 100%、批次里 96%」）。
      // 要看特定静默场景的用例自己传 overrides 覆盖它。
      readLastInbound: () => null,
      ...overrides,
    },
  };
}

// 「临时捕获 console.error 再还原」这四行固定套路抽成一处：
// 原先三条用例各抄一遍（save → 替换 → finally 还原），改一处漏一处就会漏还原、把后面的用例串脏。
// 用法：await withCapturedErrors(async (errs) => { ... })，errs 在 fn 内可用，退出即还原。
async function withCapturedErrors(fn) {
  const errs = [];
  const origError = console.error;
  console.error = (...a) => { errs.push(a.join(' ')); };
  try { return await fn(errs); } finally { console.error = origError; }
}

// 1) 正常路径：心跳不抛，健康上报走到 reportSnowlumaHealth；看门狗段是否触发巡检
//    取决于真实 state 里的入站基准，这里不断言条数，只看主流程不被打断。
{
  const { deps, calls } = makeDeps();
  globalThis.fetch = makeFetch({ good: true, online: false });
  try {
    const poll = createPollSnowlumaStatus(deps);
    await poll();
    ok(true, 'poll 正常路径未抛异常');
    ok(calls.reportSnowlumaHealth === 1, '健康上报被执行一次', `report=${calls.reportSnowlumaHealth}`);
    ok(calls.noteReceiveHealth === 1, '收到健康态回写', `note=${calls.noteReceiveHealth}`);
  } finally { globalThis.fetch = undefined; }
}

// 2) 上线边沿：历史补录未完成时，上线会调一次 catchUpLostHistory('上线')
{
  let bootDone = false;
  const { deps, calls } = makeDeps({
    getHistoryCatchupBootDone: () => bootDone,
    setHistoryCatchupBootDone: (v) => { bootDone = v; },
  });
  globalThis.fetch = makeFetch({ good: true, online: true });
  try {
    const poll = createPollSnowlumaStatus(deps);
    await poll();
    ok(calls.catchup.includes('上线'), '上线未补历史时触发补历史', `catchup=${calls.catchup.join(',')}`);
  } finally { globalThis.fetch = undefined; }
}

// 3) 看门狗自己炸了不许连坐心跳：入站基准读不出来时只记一行错误日志，健康上报照常走。
//    （coverage 棘轮 2026-12-27 指出这一段从没被执行过：catch 分支只写在纸上。）
{
  const { deps, calls } = makeDeps();
  deps.readLastInbound = () => { throw new Error('入站基准文件坏了'); };
  globalThis.fetch = makeFetch({ good: true, online: false });
  try {
    await withCapturedErrors(async (errs) => {
      await createPollSnowlumaStatus(deps)();
      ok(calls.reportSnowlumaHealth === 1, '看门狗抛错时健康上报仍然执行');
      ok(errs.some((l) => l.includes('静默看门狗异常')), '看门狗异常被记下来（不吞）', errs.join(' | ').slice(0, 80));
    });
  } finally { globalThis.fetch = undefined; }
}

// 4) 响应不是 JSON（反代挂了返回 HTML 错误页是常态）：json() 会抛，必须就地退化成 {}，
//    不能把整轮心跳带崩 —— 这段 .catch(() => ({})) 此前零覆盖（函数 anonymous_2）。
{
  const { deps, calls } = makeDeps();
  globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => { throw new Error('返回的是 HTML'); } });
  try {
    await createPollSnowlumaStatus(deps)();
    ok(true, '响应非 JSON 时 poll 不抛');
    ok(deps.snowlumaHealth.goodError.includes('HTTP 200'), '按「不像正常状态」记一笔 goodError', String(deps.snowlumaHealth.goodError));
    ok(calls.reportSnowlumaHealth === 1, '心跳照常上报');
  } finally { globalThis.fetch = undefined; }
}

// 5) 挂起恢复：两次心跳之间墙钟跳了 90s 以上 → 补一次历史。
//    这条原来只有 test-resume-catchup 顺带覆盖，门禁批次里没它，覆盖率棘轮就一直把这 3 行记成没测。
{
  const { deps, calls } = makeDeps();
  globalThis.fetch = makeFetch({ good: true, online: false });
  const realNow = Date.now;
  let fakeNow = 1_700_000_000_000;
  Date.now = () => fakeNow;
  try {
    const poll = createPollSnowlumaStatus(deps);
    await poll();
    fakeNow += 120_000; // 120s：模拟睡眠/冻结后被唤醒
    await poll();
    ok(calls.catchup.includes('挂起恢复'), '间隔超过 90s 时补一次历史', `catchup=${calls.catchup.join(',')}`);
    // 正常心跳间隔不该反复补
    calls.catchup.length = 0;
    fakeNow += 5_000;
    await poll();
    ok(!calls.catchup.includes('挂起恢复'), '5 秒的正常间隔不触发补历史');
  } finally { Date.now = realNow; globalThis.fetch = undefined; }
}

// 6) 401：token 和 SnowLuma 内存里的对不上，只提示一次（轮换后没重启 SnowLuma 的经典事故）。
{
  const { deps, calls } = makeDeps();
  globalThis.fetch = async () => ({ ok: false, status: 401, json: async () => ({ status: 'error' }) });
  try {
    await withCapturedErrors(async (errs) => {
      const poll = createPollSnowlumaStatus(deps);
      await poll();
      ok(deps.snowlumaHealth.goodError.includes('HTTP 401'), '401 记进 goodError', String(deps.snowlumaHealth.goodError));
      ok(errs.some((l) => l.includes('不认当前 token')), '提示「轮换后没重启 SnowLuma」');
      ok(deps.snowlumaHealth.tokenMismatchLogged === true, '标记已提示，避免每 5 秒刷一遍');
      errs.length = 0;
      await poll();
      ok(errs.length === 0, '第二次不再重复提示');
      ok(calls.reportSnowlumaHealth === 2, '两次 401 心跳都照常上报', `report=${calls.reportSnowlumaHealth}`);
    });
  } finally { globalThis.fetch = undefined; }
}

// 7) SnowLuma 整个连不上（fetch 抛）：记错误但不冒泡，下一轮继续试。
{
  const { deps, calls } = makeDeps();
  globalThis.fetch = async () => { throw new Error('connect ECONNREFUSED snowluma.local:3000'); };
  try {
    await createPollSnowlumaStatus(deps)();
    ok(String(deps.snowlumaHealth.goodError).includes('ECONNREFUSED'), '连不上时把原因记进 goodError', String(deps.snowlumaHealth.goodError));
    ok(calls.reportSnowlumaHealth === 1, '连不上也不挡心跳上报');
  } finally { globalThis.fetch = undefined; }
}

// 8) 入站真的静默了（基准很久以前）：看门狗要主动补一次历史，不能只记一行日志。
//    这段（src L52-56：记 lastSilenceCatchupAt + 打日志 + catchUpLostHistory('静默巡检')）
//    在 2026-12-27 结束后重新变成零覆盖 —— 因为默认 makeDeps 为了环境无关把 readLastInbound
//    钉成 () => null（null 时 due=false），真实 state 里那条老基准不再被读到。这里显式喂一条
//    很旧的基准，把 due 分支本身测住，不再依赖本机 state 文件。
{
  const { deps, calls } = makeDeps({ readLastInbound: () => ({ at: 1 }) });
  globalThis.fetch = makeFetch({ good: true, online: false });
  try {
    const logs = [];
    const origLog = console.log;
    console.log = (...a) => { logs.push(a.join(' ')); };
    try { await createPollSnowlumaStatus(deps)(); } finally { console.log = origLog; }
    ok(calls.catchup.includes('静默巡检'), '入站太久没动静时主动补一次历史', `catchup=${calls.catchup.join(',')}`);
    ok(logs.some((l) => l.includes('入站静默看门狗')), '补历史时打一行可观测日志', logs.join(' | ').slice(0, 80));
    ok(calls.reportSnowlumaHealth === 1, '补历史不挡健康上报');
  } finally { globalThis.fetch = undefined; }
}

console.log(`\n结果：${pass} 通过，${fail} 失败`);
process.exit(fail > 0 ? 1 : 0);
