import fs from 'fs';
const d = JSON.parse(fs.readFileSync('D:/agent-data/.dsh/our-free-model/magpie/cache/magpie/models.json','utf8'));
const providers = Object.values(d);
let total = 0;
for (const p of providers) total += Object.keys(p.models || {}).length;
console.log('provider 数:', providers.length, '| 模型总数:', total);
console.log('=== loomy provider ===');
const loomy = providers.filter(p=>/loomy/i.test(p.id||''));
for (const p of loomy) {
  console.log('provider:', p.id, '| api:', p.api, '| 模型数:', Object.keys(p.models||{}).length);
  for (const [k,v] of Object.entries(p.models||{}).slice(0,30)) {
    const mods = JSON.stringify(v.modalities||v.input_modalities||'').slice(0,70);
    console.log('  ', k.slice(0,55), '|', mods);
  }
}
console.log('=== 全库 seedance 模型 ===');
let n=0;
for (const p of providers) for (const [k,v] of Object.entries(p.models||{})) {
  if (/seedance/i.test(k)) { n++; if(n<=20) console.log(p.id, '|', k.slice(0,55), '|', JSON.stringify(v.modalities||'').slice(0,70)); }
}
console.log('seedance 总数:', n);
