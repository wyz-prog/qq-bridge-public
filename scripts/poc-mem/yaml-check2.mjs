// 校验 cordis.patch.yml：能解析、门面条目在位、serverName 不撞、transport 数对得上
import fs from 'node:fs';
import YAML from 'yaml';

const p = '/home/user\\.dsh\\profiles\\desktop\\cordis.patch.yml';
const src = fs.readFileSync(p, 'utf8').replace(/!!js\s/g, '');
const doc = YAML.parse(src);
// 顶层是数组（每个元素一个 `- insert:`）
const roots = Array.isArray(doc) ? doc : [doc];
const all = [];
for (const r of roots) if (r && Array.isArray(r.insert)) all.push(...r.insert);

const ids = all.map((x) => x.id);
const stdio = all.filter((x) => x?.config?.transport === 'stdio');
const hub = all.filter((x) => x?.config?.serverName === 'lazy-hub');
const dup = ids.filter((v, i) => ids.indexOf(v) !== i);
console.log(`解析成功：条目 ${all.length}，stdio ${stdio.length}，重复 id ${dup.length ? dup.join(',') : '无'}`);
console.log(`lazy-hub 条目：${JSON.stringify(hub[0] || null, null, 1)}`);
const disabled = all.filter((x) => x?.disabled === true).map((x) => x.config?.serverName || x.id);
console.log(`disabled 的服务器：${disabled.join(', ')}`);
console.log(`行数 ${src.split('\n').length}`);
