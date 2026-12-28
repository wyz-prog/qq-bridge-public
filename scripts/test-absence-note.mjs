// 判据：断线实话（src/absence-note.js）
// 逐条对应需求，不测实现细节：
//   T1 默认参数能读到
//   T2 短档：隔 3 小时 → short，报出"3 小时"
//   T3 长档：隔 20 小时 → long，且带"别接着上次演"那句
//   T4 没到阈值（30 分钟）→ 一个字都不注入
//   T5 时间不可信（缺失/未来）→ 不注入（fail-open）
//   T6 内部词禁令仍在（设备/程序/连接/会话/模型/提示词）
//   T7 允许人话（睡过去了/刚回来）
//   T8 上限硬生效（maxChars 调小后长度受限）
//   T9 关掉开关 → 不注入
//   T10 describeGap 边界：59 分 / 90 分 / 25 小时
import { resolveAbsenceConfig, describeGap, classifyGap, buildAbsenceBlock } from '../src/absence-note.js';

let pass = 0; const fails = [];
const ok = (name, cond, extra = '') => { if (cond) { pass++; console.log(`  ✓ ${name}`); } else { fails.push(name); console.log(`  ✗ ${name}${extra ? ' — ' + extra : ''}`); } };

const H = 3600_000;
const now = Date.parse('2026-12-10T21:00:00+08:00');

// T1
const c = resolveAbsenceConfig({});
ok('T1 默认参数', c.enabled === true && c.quietMin === 120 && c.longGapMin === 480, JSON.stringify(c));

// T2
const shortBlock = buildAbsenceBlock({ lastAt: now - 3 * H, now });
ok('T2 短档命中 3 小时', /3 小时/.test(shortBlock) && /你不在的这段时间/.test(shortBlock), shortBlock.slice(0, 60));
ok('T2b 短档不出现长档提示', !/别把上次的话头/.test(shortBlock));

// T3
const longBlock = buildAbsenceBlock({ lastAt: now - 20 * H, now });
ok('T3 长档命中 20 小时', /20 小时/.test(longBlock));
ok('T3b 长档带"别接着演"', /别把上次的话头当刚说完往下接/.test(longBlock));

// T4
ok('T4 未到阈值不注入', buildAbsenceBlock({ lastAt: now - 30 * 60000, now }) === '');

// T5
ok('T5a 缺时间不注入', buildAbsenceBlock({ lastAt: undefined, now }) === '');
ok('T5b 未来时间不注入', buildAbsenceBlock({ lastAt: now + 5 * H, now }) === '');
ok('T5c 垃圾时间不注入', buildAbsenceBlock({ lastAt: 'not-a-date', now }) === '');

// T6
// eslint-disable-next-line no-unused-vars
const banned = ['设备', '程序', '连接', '会话', '上下文', '模型', '提示词'];
ok('T6 内部词禁令仍在', /不许提设备、程序、连接、会话、上下文、模型、提示词/.test(longBlock), '');

// T7
ok('T7 允许人话', /睡过去了/.test(longBlock) && /刚回来/.test(longBlock));

// T8
const capped = buildAbsenceBlock({ lastAt: now - 20 * H, now, cfg: { socialV2: { absenceNote: { maxChars: 90 } } } });
ok('T8 maxChars 硬生效且不留半句', capped.length <= 90 && /。\n\n$/.test(capped), `len=${capped.length} tail=${JSON.stringify(capped.slice(-6))}`);
ok('T8c 一句都放不下就不注入', buildAbsenceBlock({ lastAt: now - 20 * H, now, cfg: { socialV2: { absenceNote: { maxChars: 20 } } } }) === '');
ok('T8b maxChars 下限不低于 40', resolveAbsenceConfig({ socialV2: { absenceNote: { maxChars: 5 } } }).maxChars === 40);

// T9
ok('T9 开关关掉不注入', buildAbsenceBlock({ lastAt: now - 20 * H, now, cfg: { socialV2: { absenceNote: { enabled: false } } } }) === '');

// T10
ok('T10a 59 分钟', describeGap(59 * 60000) === '59 分钟', describeGap(59 * 60000));
ok('T10b 90 分钟', describeGap(90 * 60000) === '1 小时 30 分钟', describeGap(90 * 60000));
ok('T10c 25 小时', describeGap(25 * H) === '1 天 1 小时', describeGap(25 * H));
ok('T10d classify 边界 quietMin', classifyGap({ lastAt: now - 120 * 60000, now }).level === 'short');

// T11–T13 接线判据：模块对不代表接上了（本项目踩过外移后调用点漏接的坑）
import { bridgeSource } from './lib/bridge-source.mjs';
const src = bridgeSource();
ok('T11 已 import 且被调用', /import \{ buildAbsenceBlock \} from '\.\/absence-note\.js';/.test(src) && /buildAbsenceBlock\(\{ lastAt, now: Date\.now\(\), cfg/.test(src));
ok('T12 已进 base 拼接（紧跟时间感）', /timeSenseLine \+ absenceLine \+/.test(src));
// 只认注入那一行，不认注释里的历史引述
ok('T13 旧的"绝对不许解释"已松绑成只封内部词', /lines\.push\(`- 不管隔了多久，\*\*都不许提设备/.test(src) && !/lines\.push\(`- 不管隔了多久，\*\*都不要解释/.test(src));

console.log(`\n${pass}/${pass + fails.length} 通过${fails.length ? '，失败：' + fails.join(' / ') : ''}`);
process.exit(fails.length ? 1 : 0);