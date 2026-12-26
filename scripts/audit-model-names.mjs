import fs from 'node:fs';
import yaml from 'js-yaml';
// 2026-11-24：patch 含 `!!js` 行，解析必须走带 schema 的版本。
import { loadCordisYaml } from './lib/cordis-yaml.mjs';

const PATCH = '/home/user/.dsh/profiles/desktop/cordis.patch.yml';
const doc = loadCordisYaml(fs.readFileSync(PATCH, 'utf8'));

// 找到带 providers 的插件块
function findProviders(node, out = []) {
  if (Array.isArray(node)) { node.forEach((x) => findProviders(x, out)); return out; }
  if (!node || typeof node !== 'object') return out;
  if (node.providers && typeof node.providers === 'object') out.push(node.providers);
  for (const v of Object.values(node)) findProviders(v, out);
  return out;
}

const K = (n) => (n >= 1e6 ? `${n / 1e6}M` : `${Math.round(n / 1000)}K`);
const kinds = { free: '免费', paid: '付费', quota: '⚠未标' };

const blocks = findProviders(doc);
let total = 0;
const problems = [];

for (const providers of blocks) {
  for (const [pid, p] of Object.entries(providers)) {
    if (!p || !Array.isArray(p.models)) continue;
    for (const m of p.models) {
      total += 1;
      const name = String(m.name || '');
      const ctx = Number(m.contextWindow || 0);
      // 判定标注类型
      // 2026-11-04 口径：只认「免费」和「收费」两个词。
      // 「按量 / 赠额 / 限免」这类中间态一律并入收费（额度用尽就要扣钱，不能标免费）。
      let kind;
      if (/免费/.test(name)) kind = 'free';
      else if (/收费|付费|按量|¥/.test(name)) kind = 'paid';
      else kind = 'quota';

      // 交叉核对名字里的窗口数字
      const stripped = name.replace(/¥[\d.]+ ?\/?M?/g, ''); // 去掉价格
      const mnum = stripped.match(/(\d+(?:\.\d+)?)([KM])/);
      let ctxMsg = '';
      if (mnum && ctx) {
        const v = Number(mnum[1]) * (mnum[2] === 'M' ? 1e6 : 1e3);
        if (Math.abs(v - ctx) > ctx * 0.12) ctxMsg = `❌ 名字写${mnum[0]} 实际${K(ctx)}`;
      } else if (!mnum && ctx) {
        ctxMsg = `· 名字无窗口(实际${K(ctx)})`;
      }

      if (kind === 'quota' || ctxMsg.startsWith('❌')) problems.push(`${pid}/${m.id}`);

      console.log(
        `${(pid + '/' + m.id).padEnd(34)} ${name.padEnd(30)} ${K(ctx).padStart(5)}  ${kinds[kind]}  ${ctxMsg}`
      );
    }
  }
}
console.log(`\n共 ${total} 个模型；待处理 ${problems.length}：${problems.join(', ') || '无'}`);

// --strict：有任何「未标免费/付费」或「名字窗口与实际不符」就退非 0。
// 2026-11-04 加：上一轮新增 qwen-flash 时漏标价格和窗口，界面上一眼看不出它是哪一档，
// 这类漏项靠人眼在 13 条里找不可靠，改成可机检。
if (process.argv.includes('--strict') && problems.length) {
  console.error('\n✗ strict 模式：请补齐上面标记的项后再提交。');
  process.exit(1);
}
