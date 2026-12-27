// 好感度判定 P0 止血回归（2026-11-26）——node scripts/test-affinity-p0.mjs
//
// 背景：2026-11-26 用真实群消息（248 条）跑现行规则，6 条「攻击」判定里 **5 条是误判**。
// 这 5 条实证反例全部固化成测试，以后改判定不许把它们改回去。
// 语料来源：data/affinity-eval/corpus-raw.jsonl（scripts/build-affinity-corpus.mjs 抽的）。
import assert from 'node:assert/strict';
import { classifyMessage } from '../src/affinity/affinity-lib.js';

let pass = 0, fail = 0;
function notAttack(name, text, why) {
  const v = classifyMessage(text);
  if (v.attack) { fail++; console.error(`  FAIL ${name}: 仍判攻击 ${v.types.join('/')} —— ${why}`); }
  else { pass++; console.log(`  PASS ${name}`); }
}
function isAttack(name, text, type) {
  const v = classifyMessage(text);
  // 2026-12-01 软攻击政策：斗嘴弱词（胖/蠢/笨/阴阳/挑衅）只留痕（softAttack:true）、
  // 不自动扣分；硬词（弱智/垃圾/蠢货/dirty）仍 attack:true。两种都算「没被放过」。
  const noticed = v.attack || v.softAttack;
  if (!noticed) { fail++; console.error(`  FAIL ${name}: 既没判攻击也没留痕（${text}）`); }
  else if (type && !v.types.includes(type)) { fail++; console.error(`  FAIL ${name}: 类型应为 ${type}，实为 ${v.types.join('/')}`); }
  else { pass++; console.log(`  PASS ${name}${v.softAttack ? '（软攻击留痕）' : ''}`); }
}

console.log('== 实证误判反例（来自 2026-11-26 真实语料）==');
// ① 转发抖音文案：话题标签里的「大肥鱼」不是骂她
notAttack('转发抖音文案不判攻击',
  '1.25 04/13 e@B.gB oQk:/ :5pm 复制打开抖音极速版，看看【小鱼滴噗和肥鲸小噗~的作品】晚安 小噗大人# 大肥鱼 # 我的鱼死了 # De... https://v.douyin.com/h5tsgqwEdrQ/',
  '转发内容不是他对她说的话');
// ② 桥接自己发出的解析块被当成群友发言
notAttack('机器解析块不判攻击',
  '📌【抖音 · 内容解析】 标题：晚安 小噗大人#大肥鱼 #我的鱼死了 #Deepseek #AI 作者：小鱼滴噗和肥鲸小噗~ 数据：点赞: 4600 · 评论: 509 🔗 链接：https://www.iesdouyin.com/share/video/7707246631795804111/',
  '机器输出不是人话');
// ③ 关心话：「等你吃圆了」不是骂胖
notAttack('关心话不吃圆了不判攻击',
  '心情一般就先去吃点，等你吃圆了本鱼再考虑',
  '自述/关心语不是评价她');
// ④ 固定搭配：「就这么定」不是挑衅
notAttack('就这么定不判挑衅',
  '那就这么定 反正我是信得过你的 ヽ(￣ω￣)ノ，五点半准时见！',
  '「就这么」撞「就这」是词表边界事故');
// ⑤ 亲昵调侃
notAttack('小吉是大笨蛋不判攻击',
  '[引用 小吉：我帮你盯着]@小吉 deepdeep（小吉是大笨蛋）',
  '亲昵调侃不是骂');
notAttack('单独一句笨蛋不判攻击', '笨蛋', '亲昵吐槽不该按真骂扣分');
// ⑦ 第三方宾语
notAttack('你这游戏真垃圾不判攻击', '你这游戏真垃圾', '骂的是游戏不是她');
// ⑧ 冲突词：夸一句不能被按攻击扣分
for (const t of ['好样的', '小吉你好样的', '好样的活儿干得漂亮']) {
  const v = classifyMessage(t);
  if (v.attack || v.kind) { fail++; console.error(`  FAIL 冲突词「${t}」应判中性，实为 attack=${v.attack} kind=${v.kind}`); }
  else { pass++; console.log(`  PASS 冲突词「${t}」判中性`); }
}
// ⑨ 打闹否决
notAttack('明说开玩笑不判攻击', '你真蠢，开玩笑的', '明说是玩笑');
{
  const v = classifyMessage('你个傻逼开玩笑');
  if (!v.attack || !v.dirty) { fail++; console.error('  FAIL 脏话+开玩笑仍应判 dirty'); }
  else { pass++; console.log('  PASS 脏话+开玩笑仍判 dirty'); }
}

console.log('== 真骂不许被放过（回归护栏；软攻击留痕也算没放过）==');
isAttack('你这大肥鱼又胖了吧仍判 fat', '你这大肥鱼又胖了吧', 'fat');
isAttack('你个破AI真蠢仍判攻击', '你个破AI，真蠢');
isAttack('小鲸鱼你就是个弱智仍判攻击', '小鲸鱼你就是个弱智');
isAttack('你又蠢又笨仍判攻击', '你又蠢又笨');
isAttack('呵呵真是厉害呢仍判攻击', '呵呵，真是厉害呢');
isAttack('这软件真垃圾不指她不判攻击前', '你就是个垃圾', 'useless');
isAttack('蠢货仍判攻击', '蠢货');
isAttack('你就这点能耐吗仍判攻击', '就这？你敢不敢再来一次');

console.log(`\n${pass} PASS / ${fail} FAIL`);
process.exit(fail ? 1 : 0);
