// 端到端验证：从 bridge.js 真实切取 buildEmotionLine，断言亲密度语气/退避联动确实接线生效。
// 复制品测不出接线断裂，所以这里切的是 bridge.js 的真实源码（同 test-outreach-e2e 哲学）。
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { buildIntimacyToneLine, resolveIntimacyEmotionConfig } from '../src/intimacy-emotion-lib.js';
// 2026-11-18：buildEmotionLine 新增关系姿态裁决接线，切源码需注入真实实现。
import { stanceOf, allowsWarmth, buildRelationStanceLine, circleOf, buildCircleLine, CIRCLE } from '../src/relation-stance-lib.js';
import { venueOf } from '../src/bridge-pure-utils-misc.js';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
// 2026-12-16：buildEmotionLine 与语气接线整段已搬到 src/emotion-domain.js（拆大文件），
// 仍从 bridge.js 里切必然「锚点漂移」。改为在真源里从函数头切到文件尾（该文件此段之后没有 import/export）。
const domainSrc = fs.readFileSync(path.join(root, 'src/emotion/emotion-domain.js'), 'utf8');
const fi = domainSrc.indexOf('function buildEmotionLine');
const ei = domainSrc.indexOf('return { updateEmotionForMessage', fi);
if (fi < 0 || ei <= fi) { console.error('emotion-domain.js 切片锚点漂移'); process.exit(1); }
const fnSrc = domainSrc.slice(fi, ei);
assert.ok(fnSrc.includes('buildIntimacyToneLine(toneScore'), '切到的源码应含语气接线');

// 最小桩：让 buildEmotionLine 走通，情绪行给空、被冷落注记给空，只有语气行是变量。
const ECFG = { enabled: true, includeInPrompt: true, baseline: {} };
const ACFG = { enabled: true, hostile: 20, wary: 40, base: 60 };
const stateWith = (score, owner = false) => ({ __owner: owner, __score: score });

function run(key, score, owner) {
  const st = stateWith(score, owner);
  const ctx = vm.createContext({
    cfg: { socialV2: { emotion: {}, affinity: {} } },
    resolveEmotionConfig: () => ECFG,
    resolveAffinityConfig: () => ACFG,
    getSocialV2State: () => ({
      recentMessages: [],
      intimacyState: { score, target: score, at: Date.now() }
    }),
    affinityStore: { scoreOf: () => null },
    peopleEmotion: { emotionLine: () => '' },
    emotionStore: { get: () => ({}), getOutreach: () => ({}) },
    emotionKeyOf: () => 'k',
    buildEmotionPrompt: () => '',
    outreachNoteFor: () => '',
    // 真实函数：用平滑分算档位
    intimacyCurrentOfV2: (s) => (s && typeof s.intimacyState?.score === 'number' ? s.intimacyState.score : 0),
    intimacyDetailOfV2: () => ({ score }),
    isOwnerPrivateKey: () => owner,
    buildIntimacyToneLine,
    resolveIntimacyEmotionConfig, // 补丁后语气接线新增第三参数，须注入真实解析函数
    stanceOf,
    allowsWarmth,
    buildRelationStanceLine,
    circleOf,
    buildCircleLine,
    CIRCLE,
    venueOf,
    log: () => {}
  });
  vm.runInContext(fnSrc + '\nglobalThis.__line = buildEmotionLine("' + key + '", "reply", "10001");', ctx);
  return ctx.__line;
}

// 新阈值 0/8/20/36/56/78（2026-11-19 间距递增），每档取一个代表分
const distant = run('private:20001', 4, false);       // 陌生 0-7
const acquaintance = run('private:20001', 12, false); // 点头之交 8-19
const familiar = run('private:20001', 28, false);     // 熟络 20-35
const close = run('private:20001', 45, false);        // 亲近 36-55
const intimate = run('private:20001', 65, false);     // 交心 56-77
const confidant = run('private:20001', 90, false);    // 交心·最深 78+
const ownerLine = run('private:<qq-id>', 90, true);

assert.ok(distant.includes('礼貌距离'), '陌生档应注入礼貌距离：' + distant.slice(0, 120));
assert.ok(acquaintance.includes('不冷不热'), '点头之交档应有不冷不热语气：' + acquaintance.slice(0, 120));
assert.ok(familiar.includes('关系不错'), '熟络档应有放松语气：' + familiar.slice(0, 120));
assert.ok(close.includes('愿意多说'), '亲近档应愿意多说：' + close.slice(0, 120));
assert.ok(intimate.includes('放下防备'), '交心档应放下防备：' + intimate.slice(0, 120));
assert.ok(confidant.includes('完全松弛'), '最深档应完全松弛：' + confidant.slice(0, 120));
assert.ok(ownerLine.includes('完全松弛'), '老大按最深档注入语气（A方案）');
const six = [distant, acquaintance, familiar, close, intimate, confidant];
assert.equal(new Set(six).size, 6, '六档语气互不相同');

console.log('✓ 真实 buildEmotionLine 切取成功，语气接线生效');
console.log('✓ 陌生/点头之交/熟络/亲近/交心/最深 六档语气各不相同且正确注入');
console.log('✓ 老大语气档生效（A方案），与别人同口径');
console.log('端到端语气注入验证：全部通过');
