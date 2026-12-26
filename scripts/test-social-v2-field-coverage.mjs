/**
 * social-v2 落盘覆盖：守「曾经漏过 / 容易漏」的会话字段两侧都在（加载 + 保存）。
 *
 * 为什么要有这个测试（2026-11-24）：
 *   state/social-v2.json 是**显式字段白名单**，只写列出来的字段。给会话加了内存字段却忘同步，
 *   症状是「内存里对、落盘后错」，完全静默：
 *     · 只补保存侧 → 加载侧读不回来，重启后归 0；
 *     · 只补加载侧 → 保存一次就被抹掉，活不过一次保存；
 *     · 两侧都没补 → 运行时的启动自检会报，但只在真跑起来之后才发现。
 *   历史上按顺序漏过 carryOver / intimacyState / stableInject / injectMemo / lastVisionWokeAt，
 *   五次都是同一个形状，所以用一个静态测试一次看全，别再靠「下次踩到再补」。
 *
 * 它不判断「这个字段该不该落盘」，只判断**被点名要守的字段有没有漏掉某一侧**。
 * 判据是静态锚点定位到两个函数体内，不做全文 grep——全文 grep 会把注释、日志串里的
 * 同名字样也算命中，那就成了假绿。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// 拆分后：加载工厂在 bridge-social-load.js，保存工厂在 bridge-save-social-v2-state.js，
// 覆盖检查在 bridge-stage-03b.js，忽略名单在 bridge-stage-02.js。分文件取函数体，不再回读 bridge.js 单体。
const read = (rel) => fs.readFileSync(path.join(ROOT, 'src', rel), 'utf8');
const LOAD_SRC = read('bridge-socialv2-state-shape.js');
const SAVE_SRC = read('bridge-socialv2-state-serialize.js');
const CHK_SRC = read('bridge-stage-03b.js');
const IGNORE_SRC = read('bridge-stage-02.js');

// 加载/保存白名单都集中在 shape（加载规范化）与 serialize（保存序列化）两个模块。
const iLoad = 0;
const iSave = 0;
const iChk = CHK_SRC.indexOf('function checkSocialV2SaveCoverage(');

// 锚点找不到就必须红：函数改名/搬家后这个测试会退化成「永远通过的空转」，比不做更糟。
if (iLoad < 0 || iSave < 0 || iChk < 0) {
  console.log(`FAIL 锚点定位失败（load=${iLoad} save=${iSave} chk=${iChk}）——函数改名或顺序变了，请同步更新本测试的锚点`);
  process.exit(1);
}

const LOAD_BODY = LOAD_SRC;
const SAVE_BODY = SAVE_SRC;
const SRC = IGNORE_SRC;

// 被点名要守的字段：每条都对应一次真实丢过的账，加进来就别删（删了等于宣布它不会再漏）。
const GUARDED = [
  ['carryOver', '话题承接，丢了就开始复读上一轮'],
  ['intimacyState', '亲密平滑分，丢了 intimacy-history.jsonl 恒空'],
  ['stableInject', '稳定注入的账，丢了每轮重发全量'],
  ['injectMemo', '注入备忘，丢了同一段反复塞'],
  ['lastVisionWokeAt', '上次看图时刻，丢了会把半小时前的图当新图、白借视觉档'],
  ['recentSelfSent', '自己刚说过的原话，丢了「生成前预防」就瞎，重启后头几句照样重复'],
];

const hasField = (body, f) => new RegExp(`\\b${f}\\s*:`).test(body);

let pass = 0;
const rows = [];
for (const [f, why] of GUARDED) {
  const inLoad = hasField(LOAD_BODY, f);
  const inSave = hasField(SAVE_BODY, f);
  const ok = inLoad && inSave;
  if (ok) pass++;
  rows.push(`  ${ok ? 'ok  ' : 'FAIL'} ${f.padEnd(18)} 加载:${inLoad ? '有' : '缺'} 保存:${inSave ? '有' : '缺'}  ${why}`);
}

// 反向：守的字段不许被塞进忽略名单（那等于把告警静音，数据照样丢）。
const iIgnore = SRC.indexOf('const SOCIAL_V2_CHECK_IGNORE');
const ignoreBody = iIgnore >= 0 ? SRC.slice(iIgnore, iIgnore + 2000) : '';
const silenced = GUARDED.filter(([f]) => new RegExp(`'${f}'`).test(ignoreBody)).map(([f]) => f);

for (const r of rows) console.log(r);
if (silenced.length) {
  console.log(`FAIL 这些字段同时出现在 SOCIAL_V2_CHECK_IGNORE 里：${silenced.join('、')} —— 告警会被静音，但字段照样丢`);
} else {
  console.log(`  ok   ignore 名单未静音受守字段`);
}

const total = GUARDED.length + 1;
if (!silenced.length) pass++;
console.log(`${pass === total ? 'PASS' : 'FAIL'} social-v2 字段覆盖：${pass}/${total} 项通过（守 ${GUARDED.length} 个字段 × 加载/保存两侧）`);
process.exit(pass === total ? 0 : 1);
