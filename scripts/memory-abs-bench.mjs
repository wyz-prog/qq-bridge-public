// 拒答基准（2026-12-12）：拿真库量「库里没有的东西，她会不会照样念一段」。
//
// 为什么单独一个脚本：test-experience-abstain.mjs 是确定性判据（合成小库、进 check:core），
// 这个跑真库、出数字，看的是趋势——库在长，拒答能力会不会跟着掉。
//
// 两组样本：
//   正例：库里真实场景原文 → 应该有命中（漏答率不能高）
//   对抗：同领域、但库里肯定没有的场景（把真场景里的主语换掉）→ 应该空手（误答率不能高）
// 两条一起报。只看对抗会奖励"什么都不说"，只看正例会奖励"什么都敢说"。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadExperiences, liveAt } from '../src/experience/experience-store.js';
import { recallExperiences } from '../src/experience/experience-lib.js';
import { semanticRecall } from '../src/experience/experience-semantic.js';
import { EXPERIENCE_DEFAULTS } from '../src/experience/experience-core.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const flag = (n, d = '') => {
  const i = argv.findIndex((a) => a === `--${n}` || a.startsWith(`--${n}=`));
  if (i < 0) return d;
  const v = argv[i];
  return v.includes('=') ? v.slice(v.indexOf('=') + 1) : (argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : 'true');
};
const stateDir = path.resolve(flag('state', path.resolve(HERE, '..', 'state')));
const sample = Math.max(5, Number(flag('sample', 30)) || 30);
const asJson = argv.includes('--json');

// 同领域、库里大概率没有的主语（换掉原场景里的关键词，造"像但不是"的问题）
const SWAPS = [
  ['图片', '视频'], ['消息', '语音'], ['私聊', '群公告'], ['重启', '升级'],
  ['token', '证书'], ['端口', '内存'], ['日志', '缓存'], ['连接', '代理'],
  ['发送', '撤回'], ['报错', '超时']
];

const { items } = loadExperiences(stateDir, EXPERIENCE_DEFAULTS);
const live = items.filter((i) => liveAt(i) && i.noInject !== true && i.layer !== 'observe');
// 2026-12-15：样本冻结。以前正例是"每次按库大小等距抽 N 条"，库一变（新增或被标 noInject）
// 抽样就整体漂移，对抗集也跟着漂 —— 这样每天的数字不可比：81.8% 掉到 100% 可能只是样本换了
// 而不是能力变了（今天正好赶上 4 条内部端点条目退出注入面，正例 28→24、对抗 22→18）。
// 社区口径（Monte Carlo 智能体观测指南：金数据集固定、漂移要另测）就是样本要钉死。
// 做法：`abs-sample-ids.json` 记抽样时的正例 id；有文件就按 id 取（被删的跳过并计数），
// `--freeze` 才重写名单（换名单必须是有意的动作，不能悄悄漂）。
const SAMPLE_FREEZE = path.join(stateDir, 'experience', 'abs-sample-ids.json');
const picked = [];
let frozenAt = '';
let frozenMissing = 0;
if (!argv.includes('--freeze') && fs.existsSync(SAMPLE_FREEZE)) {
  try {
    const fz = JSON.parse(fs.readFileSync(SAMPLE_FREEZE, 'utf8'));
    frozenAt = String(fz.frozenAt || '').slice(0, 10);
    for (const id of (fz.ids || [])) {
      const hit = live.find((i) => i.id === id);
      if (hit) picked.push(hit); else frozenMissing += 1;
    }
  } catch { /* 坏了就退回抽样 */ }
}
if (!picked.length) {
  const step = Math.max(1, Math.floor(live.length / sample));
  for (let i = 0; i < live.length && picked.length < sample; i += step) picked.push(live[i]);
  if (argv.includes('--freeze')) {
    fs.writeFileSync(SAMPLE_FREEZE, JSON.stringify({ frozenAt: new Date().toISOString(), n: picked.length, ids: picked.map((i) => i.id) }, null, 2));
    frozenAt = new Date().toISOString().slice(0, 10);
  }
}

const positives = picked.map((i) => ({ q: String(i.scene || ''), id: i.id }));
// 对抗样本两条来源：①把真场景的主语换掉（"像但不是"，最难）；②同领域但从没碰过的事故。
const CURATED = [
  'npm install 报 EPERM operation not permitted',
  'git push 报 SSL certificate problem: unable to get local issuer certificate',
  'Docker 端口被占用，容器起不来',
  'Chrome 打开就崩溃，重装也没用',
  'Windows 蓝屏 0x000000f4',
  'MySQL 主从延迟越来越大',
  '磁盘 inode 用满了，df -i 100%',
  'Redis 内存到 maxmemory 后写入全失败',
  'nginx 502，上游超时',
  'crontab 里的任务不执行',
  'SSH 免密登录突然要密码了',
  'pyinstaller 打出来的 exe 缺 dll',
  'pnpm 锁文件冲突，装不上依赖',
  'Android 打包时报 minSdkVersion 不匹配',
  '打印机卡纸，面板一直亮红灯',
  'Excel 宏一打开就报 1004',
  '手机蓝牙连不上车载',
  '公司 VPN 连上后内网 DNS 解析不了'
];
const adversarial = [];
for (const p of positives) {
  let q = p.q;
  for (const [a, b] of SWAPS) if (q.includes(a)) { q = q.split(a).join(b); break; }
  if (q !== p.q) adversarial.push({ q, from: p.id });
}
for (const q of CURATED) adversarial.push({ q, from: '' });

// 2026-12-12（ADR-0023）：默认仍量纯字面通道（快、不花钱、和以前可比）。
// `--sem` 走完整链路（字面 + 语义 + 零命中兜底），用来回答"兜底会不会把无关问法也捞回来"。
// 这是兜底门槛唯一的真凭据：0.45 到底安不安全，只能拿对抗样本试，不能拍脑袋。
const withSem = argv.includes('--sem');
// 阈值扫参（2026-12-14）：拒答基准里 4/20 误召回，其中「Docker 端口被占用，容器起不来」命中
// 「对方嘴上说自己起不来、其实在硬撑」——命中词只有"起不来"，却因连续汉字切出「起不」「不来」
// 两个 bigram，把 minHits=2 与 minSim=0.1 同时踩过。要判断提高 minSim 会不会伤正例，
// 只能拿 26 条真症状一起量。env 覆盖，不改默认值。
const envNum = (k) => (Number.isFinite(Number(process.env[k])) ? Number(process.env[k]) : null);
const benchCfg = { ...EXPERIENCE_DEFAULTS };
if (envNum('EXPERIENCE_MIN_SIM') !== null) benchCfg.minSim = envNum('EXPERIENCE_MIN_SIM');
if (envNum('EXPERIENCE_MIN_HITS') !== null) benchCfg.minHits = envNum('EXPERIENCE_MIN_HITS');
const hitOf = withSem
  ? (q) => semanticRecall(stateDir, q, { ecfg: benchCfg, trace: false })
  : (q) => recallExperiences(stateDir, q, { ecfg: benchCfg });

let posHitN = 0;
const posMiss = [];
for (const p of positives) {
  const hits = await hitOf(p.q);
  if (hits.length) posHitN++;
  else posMiss.push(p.q.slice(0, 40));
}
let advMiss = 0;
const advWrong = [];
for (const a of adversarial) {
  const hits = await hitOf(a.q);
  if (!hits.length) advMiss++;
  else advWrong.push({ q: a.q.slice(0, 40), got: hits[0].scene.slice(0, 34) });
}

const pct = (a, b) => (b ? Number((a / b).toFixed(3)) : null);
const out = {
  at: new Date().toISOString(),
  stateDir,
  library: { live: live.length, sampled: positives.length, frozenAt, frozenMissing },
  positive: { n: positives.length, hit: posHitN, hitRate: pct(posHitN, positives.length), miss: posMiss.slice(0, 5) },
  adversarial: { n: adversarial.length, abstained: advMiss, abstainRate: pct(advMiss, adversarial.length), wrong: advWrong.slice(0, 5) }
};

if (asJson) {
  console.log(JSON.stringify(out, null, 2));
} else {
  console.log(`拒答基准 · ${stateDir} · 口径 ${withSem ? '完整链路（语义+兜底）' : '纯字面'}`);
  console.log(`库：${live.length} 条可用（observe/墓碑已排除），取样 ${positives.length} 条${frozenAt ? `（样本冻结自 ${frozenAt}${frozenMissing ? `，其中 ${frozenMissing} 条已被删/退出注入面` : ''}）` : '（未冻结：下次改名单前先加 --freeze）'}`);
  console.log(`正例命中 ${out.positive.hit}/${out.positive.n}（漏答率 ${out.positive.hitRate === null ? '—' : ((1 - out.positive.hitRate) * 100).toFixed(1) + '%'}）`);
  console.log(`对抗拒答 ${out.adversarial.abstained}/${out.adversarial.n}（拒答率 ${out.adversarial.abstainRate === null ? '—' : (out.adversarial.abstainRate * 100).toFixed(1) + '%'}，误答 ${out.adversarial.wrong.length} 条）`);
  for (const m of out.positive.miss) console.log(`  · 漏答：${m}`);
  for (const w of out.adversarial.wrong) console.log(`  · 误答：${w.q} → 念了「${w.got}」`);
}

if (argv.includes('--fail-on-bad')) {
  const bad = (out.adversarial.abstainRate !== null && out.adversarial.abstainRate < 0.8)
    || (out.positive.hitRate !== null && out.positive.hitRate < 0.6);
  if (bad) { console.error('\n✗ 拒答或命中掉到线下了（拒答 <80% 或 正例命中 <60%）'); process.exit(1); }
}

// 让"跑过基准"这件事留下痕迹（和 memory-bench 的写法一致）
try {
  const f = path.join(stateDir, 'experience', 'abs-bench.jsonl');
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.appendFileSync(f, JSON.stringify({ at: Date.now(), ...out.positive, adversarial: out.adversarial }) + '\n', 'utf8');
  const lines = fs.readFileSync(f, 'utf8').split('\n').filter(Boolean);
  if (lines.length > 60) fs.writeFileSync(f, lines.slice(-60).join('\n') + '\n', 'utf8');
} catch { /* 记账失败不影响输出 */ }

