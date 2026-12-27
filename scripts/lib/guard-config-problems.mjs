/**
 * 「cordis.patch.yml 能不能被 DSH 加载」的判据（2026-12-27 从 scripts/dsh-guard.mjs 拆出）。
 *
 * 为什么单独一个文件：dsh-guard.mjs 正好顶到 file-cap 的 1150 硬线。
 * 这块只读一份 yaml、只用两个纯解析函数，跟守护的拉起/重载流程无耦合。
 *
 * 两个解析函数（worldCompactionSegment / loomyPolicyOf）来自 createCtxWatch()，
 * 是它的返回成员而不是模块级导出，所以这里用工厂注入，不重复实现一遍。
 */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

/**
 * @param {object} deps
 * @param {string} deps.cordisPatch  cordis.patch.yml 的绝对路径
 * @param {string} deps.dshRoot      DSH_HOME（用来定位 profile 里的 js-yaml）
 * @param {(text:string, at:number)=>string} deps.worldCompactionSegment
 * @param {(seg:string)=>({ratio:number,win:number}|null)} deps.loomyPolicyOf
 * @returns {() => string[]} 返回空数组＝没问题
 */
export function makeConfigProblems({ cordisPatch, dshRoot, worldCompactionSegment, loomyPolicyOf }) {
  return function configProblems() {
    let text = '';
    try { text = fs.readFileSync(cordisPatch, 'utf8'); } catch { return ['配置文件读不到']; }
    const problems = [];
    // ① 真解析一遍：缩进/引号写坏了，DSH 会整段回落，光看正则是看不出来的
    try {
      const require = createRequire(import.meta.url);
      const yaml = require(path.join(dshRoot, 'profiles', 'desktop', 'node_modules', 'js-yaml'));
      // 2026-11-29 根修：cordis.patch.yml 用着 cordis 私有扩展 !!js，原生 schema 不认识它，
      // 于是从 15:42 起每 5 分钟报一次「YAML 解析失败」，配置永远判成不可重载。校验要查的是缩进引号，
      // 不是 DSH 的私有类型认不认识，所以补上类型再解析。
      // 注意这台机器的 js-yaml 是 5.5.0，API 已换：没有 yaml.Type、没有 yaml.DEFAULT_SCHEMA，
      // 扩展方式是 CORE_SCHEMA.withTags(defineScalarTag(...))。两种写法都留着，换版本不会瞎。
      const jsTagName = 'tag:yaml.org,2002:js';
      const jsTag = typeof yaml.defineScalarTag === 'function'
        ? yaml.defineScalarTag(jsTagName, {
          resolve: (s, isExplicit) => (isExplicit ? String(s) : yaml.NOT_RESOLVED),
          identify: () => false,
        })
        : new yaml.Type(jsTagName, { kind: 'scalar', construct: (d) => String(d) });
      const baseSchema = yaml.CORE_SCHEMA || yaml.DEFAULT_SCHEMA;
      yaml.load(text, { schema: baseSchema.withTags([jsTag]) });
    } catch (e) {
      const msg = String((e && e.message) || e);
      if (!/Cannot find module/.test(msg)) problems.push(`YAML 解析失败：${msg.split('\n')[0].slice(0, 120)}`);
    }
    // ② 关键字段：解析器挪走时这一步仍然管用（两条加载期硬约束）
    const at = text.indexOf('id: world-compaction');
    if (at < 0) problems.push('找不到 world-compaction 配置块');
    else {
      const seg = worldCompactionSegment(text, at);
      // 2026-12-17：整块被 disabled 时这些是「加载期硬约束」，而禁用的插件根本不会加载，
      // 继续按它报错会让 ops 永远判「配置待重载但校验不过」、自动换进程停手（12-15 禁用
      // world-compaction 后一直卡在这里：loomy 档 0.1336 是群聊 140K 口径，天然小于 0.16）。
      const segDisabled = /^\s*disabled:\s*true\s*$/m.test(seg);
      if (!segDisabled) {
        const pol = loomyPolicyOf(seg);
        if (!pol) problems.push('world-compaction 的 loomy-glm 缺 thresholdRatio');
        else {
          // 2026-12-27 修：删「ratio 必须 > retainRatio 0.16」——实际引擎 @imboss.dev/dsh-checkpoint 无此校验，dsh-world 只要求 (0,1)。
          if (!(pol.ratio < 1)) problems.push(`thresholdRatio ${pol.ratio} 必须小于 1`);
          if (!(pol.win > 0)) problems.push('defaultContextWindow 不是正数');
        }
      }
    }
    return problems;
  };
}
