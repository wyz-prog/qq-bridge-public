// 守住 2026-11-28 修的两个「零报错静默空转」：
//   1. 经验.md 改索引制后，闸门还在按 `## ` 切索引页，全库只认 1 条 → 必须读 经验/ 分片。
//   2. 分片标题行不带日期、日期只在文件名 → id 以 `-` 开头 → 提案永远匹配不上。
// 这是回归测试，不是性能基准：断言用相对量，不绑死具体条数（经验每天在长）。
import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { parseExperienceDir, toCase, auditSink } from './lib-sink-cases.mjs';

let pass = 0;
let fail = 0;
const ok = (cond, name, extra = '') => {
  if (cond) { pass += 1; console.log(`  ✅ ${name}${extra ? ' — ' + extra : ''}`); }
  else { fail += 1; console.error(`  ❌ ${name}${extra ? ' — ' + extra : ''}`); }
};

const K = '/home/user/.workbuddy/user-aa3be31d-66f2-42b9-846d-48d938bbd158-personal/knowledge';
const dir = path.join(K, '10-文字消息/10a-聊天机器人/QQ微信桥接');
const expFile = path.join(dir, '经验.md');
const available = new Set(await readdir('scripts').catch(() => []));

console.log('## 分片解析（不是索引页）');
const entries = await parseExperienceDir(expFile, []);
ok(entries.length > 20, '分片目录识别出 >20 条经验（旧行为只认 1 条）', `实得 ${entries.length}`);
ok(entries.every((e) => e.file && e.file.endsWith('.md')), '每条都带来源分片文件名');

console.log('## 日期兜底（标题行没有日期时看文件名）');
const dated = entries.filter((e) => e.date);
ok(dated.length / Math.max(1, entries.length) >= 0.9, '≥90% 条目有日期', `${dated.length}/${entries.length}`);
const contract = entries.find((e) => e.file.includes('契约基线重录'));
ok(Boolean(contract) && contract.date === '2026-11-28', 'H1 纯标题的分片从文件名补到日期', contract ? `date=${contract.date}` : '没找到该分片');
const badId = entries.filter((e) => !e.date || String(e.date).startsWith('-'));
ok(badId.length === 0, '没有会以 `-` 开头拼出提案 id 的条目', badId.length ? badId.slice(0, 2).map((e) => e.title).join(' / ') : '');

console.log('## 两种历史格式都兼容');
const withField = entries.filter((e) => Object.keys(e.raw || {}).length > 0);
ok(withField.length > 10, '四要素/粗体字段至少解析出 10 条', `实得 ${withField.length}`);

console.log('## 闸门与绑定同源');
const ready = entries.filter((e) => toCase(e).ok);
ok(ready.length > 5, '闸门判定有真实通过项', `实得 ${ready.length}`);
const audit = await auditSink(dir, available);
ok(audit.ready > 0 && audit.bound > 0, '可沉淀项里有已绑真测试的（提案 id 对得上）', `ready=${audit.ready} bound=${audit.bound}`);
ok(audit.ready === audit.bound + audit.unbound, 'bound + unbound = ready（不漏不重）');

console.log(`\n结果：${pass} 通过，${fail} 失败`);
if (fail > 0) process.exit(1);
