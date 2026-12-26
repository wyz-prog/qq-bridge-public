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
      ...overrides,
    },
  };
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

console.log(`\n结果：${pass} 通过，${fail} 失败`);
process.exit(fail > 0 ? 1 : 0);
