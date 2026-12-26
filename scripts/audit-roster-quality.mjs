// 角色库质量门（只读）：静态 lint + 实体中性化 shingle 重复检测 + 独立验收裁决。
//
// 定位：与 audit-skill-registry-drift.mjs 互补——那个守「三源漂移」，本脚本守「字段质量 /
// 身份一致 / 文本原创性」。它不写文件、不修文件，只裁定。默认裁决 NEEDS WORK。
//
// ⚠ 头号坑（沿用漂移守卫教训）：注册表 name 对应 SKILL.md frontmatter 的 name(slug)，
//   不是目录名。目录名 ≠ slug 是常态，一律按 slug 比，别踩字段名不对称的坑。
//
// 契约红线：人格卡按 README 约定「只写人设、不写 frontmatter」，无 frontmatter 不是缺陷；
//   covers 空 6 / cases 空 46 已裁定「真没得补」，不判红；cmd/origin/export 是历史遗留
//   非契约字段，不设为必需。
//
// 裁决：只有「红 = 0 且 未解释高相似对 = 0」才 PASS；否则 NEEDS WORK。
//   模板同源（高 Jaccard + 长度近似）标注为「已解释」，是提示不是红。
//
// 用法：
//   node scripts/audit-roster-quality.mjs
//   node scripts/audit-roster-quality.mjs --json
//   node scripts/audit-roster-quality.mjs --strict        # 非 PASS 退 1
//   node scripts/audit-roster-quality.mjs --n 4 --warn 0.45 --template 0.8
//   node scripts/audit-roster-quality.mjs --no-reg-desc    # 跳过注册表 description 比对
//   node scripts/audit-roster-quality.mjs --min-role-chars 500  # 短卡由提示升为红

import fs from 'fs';
import path from 'path';
import os from 'os';

// ——————————————————————————— 路径：全部 homedir 推导，不给 readdirSync 硬编码 glob ———————————————————————————
const HOME = os.homedir();
const WB = path.join(HOME, '.workbuddy').replace(/\\/g, '/');
const USER_ROOT = fs.existsSync(WB)
  ? (fs.readdirSync(WB).filter(n => n.startsWith('user-') &&
      fs.statSync(path.join(WB, n)).isDirectory())[0] || 'user-aa3be31d-66f2-42b9-846d-48d938bbd158-personal')
  : 'user-aa3be31d-66f2-42b9-846d-48d938bbd158-personal';
const USER_SKILLS = `${WB}/skills`;
const KB = `${WB}/${USER_ROOT}/knowledge/00-图书馆自身/技能库`;
const IDX = `${KB}/index.json`;
const ROLES = 'D:/qq-bridge/roles';

// ——————————————————————————— 参数 ———————————————————————————
const argv = process.argv.slice(2);
const asJson = argv.includes('--json');
const strict = argv.includes('--strict');
const numArg = (flag, def) => {
  const i = argv.indexOf(flag);
  if (i < 0) return def;
  const n = Number(argv[i + 1]);
  return Number.isFinite(n) && n > 0 ? n : def;
};
const N = Math.max(2, Math.floor(numArg('--n', 3)));          // shingle 长度
const WARN = numArg('--warn', 0.50);                          // 高相似报告线
const TEMPLATE = numArg('--template', 0.80);                  // 模板同源判定线（实测：模板对 0.84/0.97，非模板最高 0.38）
const LEN_RATIO = numArg('--len-ratio', 1.18);                // 模板同源长度比容忍
const MIN_ROLE_CHARS = numArg('--min-role-chars', 0);         // 0=遵循 README（正文非空即可）
const WITH_REG_DESC = !argv.includes('--no-reg-desc');

// ——————————————————————————— 通用：失败即 exit 2，绝不出假绿 ———————————————————————————
const fatal = msg => {
  if (asJson) console.log(JSON.stringify({ verdict: 'ERROR', error: msg }));
  else console.log(`FAIL ${msg}`);
  process.exit(2);
};
const missing = [USER_SKILLS, IDX, ROLES].filter(p => !fs.existsSync(p));
if (missing.length) fatal(`关键源缺失：${missing.join(' | ')}`);

let idx;
try { idx = JSON.parse(fs.readFileSync(IDX, 'utf8')); }
catch (e) { fatal(`index.json 解析失败：${e.message}`); }
if (!Array.isArray(idx.skills)) fatal('index.json 缺 skills 数组（字段名不对称=静默失效）');

// ——————————————————————————— 实体中性化 + shingle ———————————————————————————
// 换专有名词骗不过检测：实体一律折叠到同一个占位符。长词先替换，避免「鲸鱼」吃掉「小鲸鱼」。
const ENTITIES = [
  'qq-bridge', 'WorkBuddy', 'DeepSeek', 'MiniMax', 'Trae', 'DSH',
  '小码酱', '小鲸鱼', '傲娇助手', '老大', '小吉', '鲸鱼', 'YG',
  '图书馆', '技能库', '人格卡', '仿真提示词', '桥接', '控制台',
  '字节', '字符', 'QQ', '机器人',
].sort((a, b) => b.length - a.length);
const PH = '\uE000'; // 私用区占位符，正文不会出现
const neutralize = text => {
  let s = String(text);
  for (const e of ENTITIES) s = s.split(e).join(PH);
  return s;
};
const normalize = text => String(text)
  .replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '')          // 去 frontmatter，只比正文
  .toLowerCase()
  .replace(/[\s\u0000-\u001f\u3000]/g, '')                 // 去空白/控制符
  .replace(/[，。、；：！？（）「」『』《》,.;:!?()\[\]{}<>"'`~\-—_=+/\\|*#]/g, ''); // 去标点
const toShingles = (s, n) => {
  const out = new Set();
  if (s.length < n) return out;
  for (let i = 0; i + n <= s.length; i++) out.add(s.slice(i, i + n));
  return out;
};
const jaccard = (a, b) => {
  let inter = 0;
  for (const x of a) if (b.has(x)) inter++;
  const union = a.size + b.size - inter;
  return union ? inter / union : 0;
};

// 自检：实体互换后相似度必须仍 >= TEMPLATE，否则中性化失效（内部致命）。
const selfBase = '老大说这句话的时候要用桥接发消息给小吉';
const selfSwap = 'YG说这句话的时候要用qq-bridge发消息给小码酱';
const selfScore = jaccard(
  toShingles(normalize(neutralize(selfBase)), N),
  toShingles(normalize(neutralize(selfSwap)), N),
);
if (selfScore < TEMPLATE) fatal(`实体中性化自检失败：换名后 Jaccard=${selfScore.toFixed(3)} < ${TEMPLATE}`);

// ——————————————————————————— frontmatter / 字段工具 ———————————————————————————
const parseFm = text => {
  const m = String(text).match(/^---\r?\n([\s\S]*?)\r?\n---/);
  return m ? m[1] : null;
};
const fmField = (fm, key) => {
  if (!fm) return '';
  for (const ln of fm.split(/\r?\n/)) {
    const m = ln.match(/^([A-Za-z_][\w-]*)\s*:\s*(.*)$/);
    if (!m || m[1] !== key) continue;
    let v = m[2].trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1).trim();
    return v;
  }
  return '';
};
const bodyOf = text => String(text).replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '').trim();

// ——————————————————————————— 静态 lint ———————————————————————————
const findings = [];
const add = (severity, rule, target, msg) => findings.push({ severity, rule, target, msg });
const regNames = new Set(idx.skills.map(s => s.name));
const userDirs = fs.readdirSync(USER_SKILLS, { withFileTypes: true })
  .filter(d => d.isDirectory() && d.name !== 'node_modules').map(d => d.name);
const docGroups = { skill: [], role: [], reg: [] };

// L1/L2/L3：用户级 SKILL.md
for (const dir of userDirs) {
  const f = `${USER_SKILLS}/${dir}/SKILL.md`;
  if (!fs.existsSync(f)) { add('red', 'L1', dir, '缺 SKILL.md'); continue; }
  const text = fs.readFileSync(f, 'utf8');
  const fm = parseFm(text);
  if (fm === null) { add('red', 'L1', dir, 'SKILL.md 无 frontmatter 围栏（结构损坏）'); continue; }
  const slug = fmField(fm, 'name');
  const desc = fmField(fm, 'description');
  if (!slug) add('red', 'L2', dir, 'frontmatter 缺 name（slug）');
  if (!desc) add('red', 'L2', dir, 'frontmatter 缺 description');
  // L3b：目录名就是注册表 slug，但 frontmatter 自报了别的 slug → 身份冲突（红）
  if (slug && regNames.has(dir) && slug !== dir) {
    add('red', 'L3b', dir, `目录名=${dir} 是注册表 slug，但 frontmatter name=${slug}（身份字段冲突）`);
  }
  // L3a：已装 slug 未在注册表登记 → 提示（drift guard 已对真漏登判红，此处不重复判红）
  if (slug && !regNames.has(slug)) {
    add('hint', 'L3a', dir, `frontmatter slug=${slug} 未在注册表登记（按 slug 比，非目录名；漂移守卫判红）`);
  }
  docGroups.skill.push({ id: `skill:${dir}`, text });
}

// L4/L5：注册表字段质量
const REQ_FIELDS = ['name', 'title', 'when', 'description'];
const whenBad = w => {
  if (typeof w !== 'string') return true;
  const s = w.trim();
  return s.length < 4 || /^[|>\-：*]+$/.test(s) || /\*\*/.test(s) || /^[|>]/.test(s);
};
for (const s of idx.skills) {
  const id = `reg:${typeof s.name === 'string' ? s.name : '(无名)'}`;
  for (const k of REQ_FIELDS) {
    if (!s[k] || (typeof s[k] === 'string' && !s[k].trim())) add('red', 'L4', id, `字段 ${k} 缺失或为空`);
  }
  if (whenBad(s.when)) add('red', 'L5', id, `when 坏数据：${JSON.stringify(s.when)}`);
  if (WITH_REG_DESC && typeof s.description === 'string' && s.description.trim()) {
    docGroups.reg.push({ id, text: s.description });
  }
}

// L6：角色卡骨架（README 契约：无 frontmatter 非缺陷；唯一硬性=有正文）
const roleFiles = fs.readdirSync(ROLES).filter(f => f.endsWith('.md') && f !== 'README.md');
for (const f of roleFiles) {
  const text = fs.readFileSync(`${ROLES}/${f}`, 'utf8');
  const body = bodyOf(text);
  if (!body) add('red', 'L6', f, '角色卡正文为空（产物损坏）');
  else {
    if (!/^##\s+/m.test(body)) add('hint', 'L6', f, '无章节骨架（README 推荐结构缺失，非硬性）');
    if (MIN_ROLE_CHARS > 0 && body.length < MIN_ROLE_CHARS) add('red', 'L6', f, `正文 ${body.length} 字符 < --min-role-chars ${MIN_ROLE_CHARS}`);
    else if (MIN_ROLE_CHARS === 0 && body.length < 500) add('hint', 'L6', f, `短卡：正文 ${body.length} 字符（README 建议 3000~5000）`);
  }
  docGroups.role.push({ id: `role:${f}`, text });
}

// L7：非红提示（历史遗留字段 / 已裁定的空字段）
const legacyFields = ['cmd', 'origin', 'export'];
const legacyHits = idx.skills.filter(s => legacyFields.some(k => Object.prototype.hasOwnProperty.call(s, k)));
const qualityNote = `covers空=${idx.skills.filter(s => !s.covers || !s.covers.length).length}, cases空=${idx.skills.filter(s => !s.cases || !s.cases.length).length}（已裁定非红）`;
add('hint', 'L7', 'index.json', `历史遗留非契约字段：${legacyHits.length} 条含 ${legacyFields.join('/')}（不设为必需）；${qualityNote}`);

// ——————————————————————————— 实体中性化 shingle 重复检测 ———————————————————————————
const prepared = {};
for (const [g, arr] of Object.entries(docGroups)) {
  prepared[g] = arr.map(d => {
    const t = normalize(neutralize(d.text));
    return { id: d.id, s: toShingles(t, N), len: t.length };
  });
}
const highPairs = [];
let compared = 0;
const compareGroup = g => {
  const arr = prepared[g];
  for (let i = 0; i < arr.length; i++) {
    for (let j = i + 1; j < arr.length; j++) {
      compared++;
      const a = arr[i], b = arr[j];
      if (a.s.size < N || b.s.size < N) continue;
      const score = jaccard(a.s, b.s);
      if (score < WARN) continue;
      const ratio = a.len && b.len ? Math.max(a.len / b.len, b.len / a.len) : Infinity;
      // 模板同源：高相似 + 长度近似 → 已解释，提示不判红
      const explained = score >= TEMPLATE && ratio <= LEN_RATIO;
      highPairs.push({
        group: g, a: a.id, b: b.id,
        jaccard: +score.toFixed(3), lenA: a.len, lenB: b.len,
        cls: explained ? '模板同源（已解释）' : '未解释高相似对',
      });
    }
  }
};
compareGroup('skill');
compareGroup('role');
if (WITH_REG_DESC) compareGroup('reg');
highPairs.sort((x, y) => y.jaccard - x.jaccard);

// ——————————————————————————— 独立验收裁决 ———————————————————————————
const reds = findings.filter(f => f.severity === 'red');
const hints = findings.filter(f => f.severity === 'hint');
const unexplained = highPairs.filter(p => p.cls.startsWith('未解释'));
const verdict = (reds.length === 0 && unexplained.length === 0) ? 'PASS' : 'NEEDS WORK';

const report = {
  verdict,
  config: { n: N, warn: WARN, template: TEMPLATE, lenRatio: LEN_RATIO, minRoleChars: MIN_ROLE_CHARS, withRegDesc: WITH_REG_DESC },
  counts: { registry: idx.skills.length, userSkills: userDirs.length, roleCards: roleFiles.length, comparedPairs: compared, docsByGroup: Object.fromEntries(Object.entries(prepared).map(([k, v]) => [k, v.length])) },
  selftest: { swappedEntityJaccard: +selfScore.toFixed(3), pass: selfScore >= TEMPLATE },
  lint: { red: reds.length, hint: hints.length, findings },
  duplicates: { highPairs, explained: highPairs.filter(p => !p.cls.startsWith('未解释')).length, unexplained: unexplained.length },
};

if (asJson) {
  console.log(JSON.stringify(report, null, 2));
} else {
  const p = (label, arr) => console.log(`${label} (${arr.length}): ${arr.slice(0, 8).map(x => `${x.target}: ${x.msg}`).join(' / ') || '（无）'}${arr.length > 8 ? ' …' : ''}`);
  console.log('=== 角色库质量门 audit-roster-quality ===');
  console.log(`口径: 人格卡无 frontmatter=README 契约 | slug 为身份 | covers/cases 空不判红`);
  console.log(`源: 注册表 ${report.counts.registry} | 用户级 SKILL.md ${report.counts.userSkills} | 角色卡 ${report.counts.roleCards} | 比对对 ${compared} | ${N}-gram`);
  console.log(`\n[静态 lint]  红=${reds.length}  提示=${hints.length}`);
  p('  红', reds);
  p('  提示', hints);
  console.log('\n[重复检测]  WARN>=' + WARN + '  模板>=' + TEMPLATE + '  长度比<=' + LEN_RATIO);
  if (!highPairs.length) console.log('  高相似对: （无）');
  for (const x of highPairs.slice(0, 10)) {
    console.log(`  ${x.jaccard.toFixed(3)} [${x.cls}] ${x.a} <> ${x.b} (${x.lenA}/${x.lenB})`);
  }
  console.log(`  未解释高相似对=${unexplained.length}  模板同源(已解释)=${report.duplicates.explained}`);
  console.log(`\n[自检] 换实体后 Jaccard=${selfScore.toFixed(3)} (${selfScore >= TEMPLATE ? 'PASS' : 'FAIL'}) — 换专有名词骗不过检测`);
  console.log(`\n结论: ${verdict}  | strict 退出码=${strict && verdict !== 'PASS' ? 1 : 0}`);
}

process.exit(strict && verdict !== 'PASS' ? 1 : 0);
