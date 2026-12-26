// Agnes 兜底识图模型名解耦判据（2026-12-11）：
// 锁住「Agnes 端点模型名(agnesModel) ≠ DSH 内部档名(model)」这个契约。
// 根因：describeImageViaAgnes 曾把 model=our-free-model-vision/kilo-auto/free
// 发给 Agnes /chat/completions，端点不认这个内部档名 → 404，兜底从来没成功过。
// 纯配置断言，不联网、不烧额度。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { bridgeSource } from './lib/bridge-source.mjs';

const cfg = JSON.parse(fs.readFileSync(new URL('../config.json', import.meta.url), 'utf8'));
const m = cfg.socialV2?.media?.imageDescribe ?? {};

let pass = 0, fail = 0;
function check(name, fn) {
  try { fn(); console.log('  OK   ' + name); pass++; }
  catch (e) { console.log('  FAIL ' + name + ' :: ' + e.message); fail++; }
}

console.log('=== Agnes 兜底识图模型名解耦 ===');
check('imageDescribe.agnesModel 已显式配置', () => {
  assert.equal(typeof m.agnesModel, 'string', 'agnesModel 应为字符串');
  assert.ok(m.agnesModel.trim(), 'agnesModel 不应为空');
});
check('agnesModel 是 Agnes 端点真实模型（非 DSH 内部档名）', () => {
  assert.ok(!m.agnesModel.includes('/'), `agnesModel 不该含斜杠(内部档名特征)：${m.agnesModel}`);
  assert.match(m.agnesModel, /^agnes-/, `agnesModel 应以 agnes- 开头：${m.agnesModel}`);
});
check('agnesModel 与内部档名 model 已解耦', () => {
  assert.notEqual(m.agnesModel, m.model, 'agnesModel 不能等于内部档名 model');
});
check('agnesModel 与生图档分离（chat 端点不认 image 档）', () => {
  assert.ok(!/image|video/i.test(m.agnesModel), `chat 识图不该用 image/video 档：${m.agnesModel}`);
});

// 源码断言：确保兜底函数体真的用 agnesModel，而不是又退回内部档名 model。
const bridgeSrc = bridgeSource();
check('describeImageViaAgnes 的 model 字段用 agnesModel', () => {
  const fn = bridgeSrc.slice(
    bridgeSrc.indexOf('async function describeImageViaAgnes'),
    bridgeSrc.indexOf('async function describeImageViaAgnes') + 1200
  );
  assert.match(fn, /model:\s*IMAGE_DESCRIBE\.agnesModel/, '图片兜底应发 agnesModel');
  assert.doesNotMatch(fn, /model:\s*IMAGE_DESCRIBE\.model\b/, '不该再发内部档名 model');
});
check('describeVideoViaAgnes fallback 用 agnesModel', () => {
  const fn = bridgeSrc.slice(
    bridgeSrc.indexOf('async function describeVideoViaAgnes'),
    bridgeSrc.indexOf('async function describeVideoViaAgnes') + 1200
  );
  assert.match(fn, /model:\s*VIDEO_DESCRIBE\.model \|\| IMAGE_DESCRIBE\.agnesModel/, '视频兜底 fallback 应为 agnesModel');
});

console.log(`\n=== Agnes 识图模型解耦：${pass}/${pass + fail} PASS ===`);
process.exit(fail ? 1 : 0);
