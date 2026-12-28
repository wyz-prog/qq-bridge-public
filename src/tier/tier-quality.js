// 档位质量分台账（2026-12-05 P2）。
//
// 为什么单独一个模块：社区网关评估强调「quality SLA」——没有档位质量分，换档只看
// "没报错"和"快"，一个又快又便宜但答得烂的档永远发现不了。但质量分**绝不能**直接
// 把档踢出链（社区：quality changes promote through reviewed policy versions），
// 所以这里只提供软因子数据，实际排序权在 decideSmartSwitch（幅度±6）。
//
// 台账是人工/半自动维护的：黄金集评测跑完把分写进来，bridge 侧只读。文件不存在或
// 损坏时 qualityOf 返回 null → 软因子失效 → 行为与改动前完全一致（安全降级）。
import fs from 'node:fs';

export const TIER_QUALITY_VERSION = '2026-12-05';

/**
 * @param {{file:string, log?:Function}} options
 */
export function createTierQuality({ file, log = () => {} } = {}) {
  if (typeof file !== 'string' || !file) throw new Error('createTierQuality: file is required');

  function load() {
    try {
      const raw = fs.readFileSync(file, 'utf8');
      const data = JSON.parse(raw);
      if (!data || typeof data !== 'object' || !data.tiers || typeof data.tiers !== 'object') return null;
      return data;
    } catch {
      return null; // 文件缺失/半行/损坏 → 无质量数据，软因子自动失效
    }
  }

  /** 取某档质量分（0~100），无数据/无样本返回 null。 */
  function scoreOf(tier) {
    const data = load();
    if (!data) return null;
    const entry = data.tiers[String(tier)];
    if (!entry || !Number.isFinite(Number(entry.score))) return null;
    if (Number(entry.samples || 0) < 1) return null; // 没样本不算数
    return Math.max(0, Math.min(100, Number(entry.score)));
  }

  /** 供测试/控制台读全量快照。 */
  function snapshot() {
    return load();
  }

  return { scoreOf, snapshot, version: TIER_QUALITY_VERSION };
}

/**
 * 从黄金集评测结果生成质量台账。
 * 每条评测形如 { tier, passed, total }，得分 = passed/total*100。
 * @param {{results:Array<{tier:string,passed:number,total:number}>, file:string}} options
 */
export function writeTierQuality({ results = [], file, version = TIER_QUALITY_VERSION } = {}) {
  const tiers = {};
  for (const r of results) {
    const tier = String(r?.tier || '');
    const total = Number(r?.total) || 0;
    const passed = Number(r?.passed) || 0;
    if (!tier || total < 1) continue;
    tiers[tier] = {
      score: Math.max(0, Math.min(100, Math.round((passed / total) * 100))),
      samples: total,
      updatedAt: Date.now()
    };
  }
  const data = { version, updatedAt: Date.now(), tiers };
  fs.mkdirSync(file.replace(/[/\\][^/\\]+$/, ''), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
  return data;
}
