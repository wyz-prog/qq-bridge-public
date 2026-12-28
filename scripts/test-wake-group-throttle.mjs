// 群聊唤醒降频回归（2026-11-04 老大：「降低群聊唤醒频率」）
//
// 背景：热点群一分钟十几条消息，群唤醒把 zhipu 账号速率占满（1302），私聊排不上队；
// 而群里绝大多数唤醒是「环境提及 + 提问」，产出极低（实测 34 次唤醒只发 2 条）。
// 收紧必须只针对群聊 —— 私聊灵敏度一降，「发完消息半天不回」的老毛病就回来了。
//
// 观测点说明（为什么不直接数 prompt）：私聊唤醒还要过唤醒配置/去抖，prompt 不保证同步到达；
// 但「这次唤醒有没有被节流」本身有两个确定性信号：
//   · 限频命中 → st.rateLimitRetryTimer 被挂上重试定时器；
//   · 环境冷却命中 → st.lastAmbientWakeAt 保持旧值（没放行就不会刷新）。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { bridgeHarness } from './audit-bridge-harness.mjs';

const GROUP = 'group:456';
const PRIVATE = 'private:123'; // 夹具里 ownerQQ=123，私聊白名单就是它
let failures = 0;
let tests = 0;

async function withHarness(wakeCfg, run) {
  const h = await bridgeHarness({ config: { socialV2: {
    wake: wakeCfg,
    proactive: { enabled: false },
    sticker: { enabled: false },
  } } });
  h.setMode('reserved2');
  try { await run(h); } finally { await h.close(); }
}

/** 建出会话并跳过首次唤醒升级（bootstrapSent=false 时唤醒一律升级为 bootstrap，绕过一切节流）。 */
function seed(h, key, text) {
  h.appendSocialV2Message(key, 'fixture-person', text, text, false, false, `fixture-${key}`, [], '789', []);
  const st = h.getSocialV2State(key);
  st.bootstrapSent = true;
  return st;
}

async function test(name, run) {
  tests++;
  try { await run(); console.log('PASS', name); }
  catch (error) { failures++; console.error('FAIL', name, error.stack); }
}

await test('每分钟上限：群聊按 Group 档截断，私聊同样次数照常放行', () => withHarness(
  { maxWakePerMinute: 12, maxWakePerMinuteGroup: 4, ambientWakeCooldownMs: 0, ambientWakeCooldownGroupMs: 0 },
  async (h) => {
    const g = seed(h, GROUP, 'group seed');
    const p = seed(h, PRIVATE, 'private seed');
    const now = Date.now();
    g.wakeTimes = [now, now, now, now]; // 这一分钟已经醒过 4 次
    p.wakeTimes = [now, now, now, now];

    await h.sendWakePromptV2(GROUP, 'anyMessage');
    assert.ok(g.rateLimitRetryTimer, '群聊到了 4 次/分就该被压掉（挂重试定时器）');

    await h.sendWakePromptV2(PRIVATE, 'anyMessage');
    assert.equal(p.rateLimitRetryTimer, null, '私聊同样 4 次/分仍在上限 12 内，必须放行');
  }
));

await test('每分钟上限：把 Group 档放宽到 12 后同一群同次数不再被压（证明是 Group 档在生效）', () => withHarness(
  { maxWakePerMinute: 12, maxWakePerMinuteGroup: 12, ambientWakeCooldownMs: 0, ambientWakeCooldownGroupMs: 0 },
  async (h) => {
    const g = seed(h, GROUP, 'group seed');
    const now = Date.now();
    g.wakeTimes = [now, now, now, now];
    await h.sendWakePromptV2(GROUP, 'anyMessage');
    assert.equal(g.rateLimitRetryTimer, null, '放宽后不该再被压');
  }
));

await test('每小时上限：群聊按 Group 档截断，私聊沿用 600 放行', () => withHarness(
  { maxWakePerMinute: 12, maxWakePerMinuteGroup: 4, maxWakePerHour: 600, maxWakePerHourGroup: 5,
    ambientWakeCooldownMs: 0, ambientWakeCooldownGroupMs: 0 },
  async (h) => {
    const g = seed(h, GROUP, 'group seed');
    const p = seed(h, PRIVATE, 'private seed');
    // 一小时里醒过 5 次，但都不在这一分钟（只考小时档）
    const spread = [1, 2, 3, 4, 5].map((i) => Date.now() - i * 5 * 60_000);
    g.wakeTimes = [...spread];
    p.wakeTimes = [...spread];

    await h.sendWakePromptV2(GROUP, 'anyMessage');
    assert.ok(g.rateLimitRetryTimer, '群聊 5 次/小时已达 Group 上限，应被压掉');

    await h.sendWakePromptV2(PRIVATE, 'anyMessage');
    assert.equal(p.rateLimitRetryTimer, null, '私聊小时上限仍是 600，必须放行');
  }
));

await test('环境唤醒冷却：群聊用 120s，私聊仍用 60s', () => withHarness(
  { maxWakePerMinute: 0, maxWakePerHour: 0,
    ambientWakeCooldownMs: 60000, ambientWakeCooldownGroupMs: 120000, ambientWakeCooldownMaxMs: 300000 },
  async (h) => {
    const g = seed(h, GROUP, 'group seed');
    const p = seed(h, PRIVATE, 'private seed');
    // 70 秒前各醒过一次：已过 60s（私聊），未过 120s（群聊）
    const ago = Date.now() - 70_000;
    g.lastAmbientWakeAt = ago;
    p.lastAmbientWakeAt = ago;

    await h.sendWakePromptV2(GROUP, 'keyword:hf');
    assert.equal(g.lastAmbientWakeAt, ago, '群聊冷却 120s 未到期，应被压掉（时间戳不刷新）');

    await h.sendWakePromptV2(PRIVATE, 'keyword:hf');
    assert.notEqual(p.lastAmbientWakeAt, ago, '私聊冷却 60s 已到期，应放行（时间戳刷新）');
  }
));

await test('未配置 Group 档时回落通用值（老配置不会因缺字段变成无限频）', () => withHarness(
  { maxWakePerMinute: 2, ambientWakeCooldownMs: 0, ambientWakeCooldownGroupMs: 0 },
  async (h) => {
    const g = seed(h, GROUP, 'group seed');
    const now = Date.now();
    g.wakeTimes = [now, now]; // 已达通用上限 2
    await h.sendWakePromptV2(GROUP, 'anyMessage');
    assert.ok(g.rateLimitRetryTimer, '缺 maxWakePerMinuteGroup 时应回落到 maxWakePerMinute=2');
  }
));

// 2026-11-16 口径更新：线上 config.json 的唤醒闸门在 11-12 22:34 之后被整体重调过
// （对比 state/config.backup-20261112-2234.json）：
//   群聊 min 4→1 / hour 100→20；私聊 min 12→2 / hour 600→60；privateBatchWindowMs 一直 10s。
// 这些是配置值漂移，不是代码缺陷（test-wake-group-throttle 的夹具用例全绿证明机制没变），
// 所以这里按当前线上快照锁定，同时保留「群聊必须比私聊更严」「私聊不能被清零」两条不变式，
// 避免以后有人把群聊反向放宽还当测试是过期的。
await test('线上 config.json：群聊收紧到位，私聊仍是可用档（没被清零）', () => {
  const cfg = JSON.parse(fs.readFileSync(new URL('../config.json', import.meta.url), 'utf8'));
  const w = cfg.socialV2.wake;
  assert.equal(w.maxWakePerMinuteGroup, 1, '群聊每分钟上限应为 1（2026-11-16 线上值）');
  assert.equal(w.maxWakePerHourGroup, 20, '群聊每小时上限应为 20（2026-11-16 线上值）');
  assert.equal(w.ambientWakeCooldownGroupMs, 120000, '群聊环境冷却应为 120s');
  assert.equal(w.questionCooldownMs, 90000, '群聊提问节流应为 90s');
  // 攒批窗口（batchWindowMs）刻意不锁：控制台网页每次重连都会把它缓存的值回写进
  // config.json（实测重启后 ~20s 被改回 20000），锁它只会变成假红灯。
  // 真正决定群聊唤醒次数的是上面四个闸门，攒批只影响「几条合成一次」。
  // 私聊侧：这些是「立刻回」的体验底线，收紧群聊不许顺手改了它们
  assert.equal(w.maxWakePerMinute, 2, '私聊每分钟上限应为 2（2026-11-16 线上值）');
  assert.equal(w.maxWakePerHour, 60, '私聊每小时上限应为 60（2026-11-16 线上值）');
  assert.equal(w.ambientWakeCooldownMs, 60000, '私聊环境冷却必须保持 60s');
  assert.ok(Number(w.privateBatchWindowMs) <= 15000, `私聊攒批窗口必须保持秒级（实际 ${w.privateBatchWindowMs}）`);
  // 两条方向性不变式：群聊要比私聊严，私聊不能被清零。
  assert.ok(Number(w.maxWakePerMinuteGroup) < Number(w.maxWakePerMinute), '群聊每分钟上限必须比私聊更严');
  assert.ok(Number(w.maxWakePerHourGroup) < Number(w.maxWakePerHour), '群聊每小时上限必须比私聊更严');
  assert.ok(Number(w.maxWakePerMinute) > 0 && Number(w.maxWakePerHour) > 0, '私聊唤醒不能被清零（否则“发完半天不回”）');
});

console.log(`\n${tests - failures}/${tests} 通过`);
// 夹具里的 ws/定时器句柄不会自己散尽，显式退出，别让跑测试的终端挂在那儿等超时。
process.exit(failures ? 1 : 0);
