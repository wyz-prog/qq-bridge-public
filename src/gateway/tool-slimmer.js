// 工具定义瘦身：在网关转发前，把「超长 description」换成精简版。
//
// 为什么在网关做而不是改插件源码：
//   这些 description 是几十个 npm 包各自注册工具时写的，散在 node_modules 里，
//   升级就丢；网关（本项目 3100 端口）在请求路径上，一处生效、插件升级不受影响。
//
// 为什么只换 description、一个字都不动 parameters：
//   `parameters` 是调用契约（JSON Schema），模型靠它填参数，删了就真不会用了；
//   `description` 本来是「什么时候该用这个工具」的一句话，实际被写成了长教程。
//   按「去冗余 ≠ 去信息」的判据：同一份信息在 schema 里已有的，描述里的复述是冗余。
//
// 但**不是所有长描述都能砍**——像 cua_run_code 的 3576 字里写着「不能用 console、
// 不能用 require、必须 await」这类运行时约束，这些信息在 schema 里没有，砍了它会写错代码。
// 所以本模块只认白名单（config/tool-description-overrides.json），表里没有的一个字不动，
// 且每个条目都要单独判断过才算。
//
// 失败一律 fail-open：读不到表、表坏了、字段类型不对 → 原样放行，绝不影响聊天。

import fs from 'node:fs';

const DEFAULT_PATH = 'config/tool-description-overrides.json';

/**
 * @param {object} opts
 * @param {string} [opts.overridesPath] 覆盖表路径（相对项目根）
 * @param {(msg:string)=>void} [opts.log] 日志函数
 * @param {()=>number} [opts.now] 时间源（测试用）
 */
export function createToolSlimmer({ overridesPath = DEFAULT_PATH, log = () => {}, now = Date.now } = {}) {
  let cache = { mtimeMs: -1, map: null };
  let lastWarnAt = 0;

  function warn(msg) {
    // 同一个警告 60 秒内只打一次，避免每轮请求都刷屏
    const t = now();
    if (t - lastWarnAt < 60_000) return;
    lastWarnAt = t;
    log(msg);
  }

  function load() {
    let st;
    try {
      st = fs.statSync(overridesPath);
    } catch {
      return null; // 表不存在 = 不启用，静默
    }
    if (st.mtimeMs === cache.mtimeMs && cache.map) return cache.map;
    try {
      const raw = fs.readFileSync(overridesPath, 'utf8');
      const doc = JSON.parse(raw);
      const src = doc && typeof doc === 'object' && doc.overrides && typeof doc.overrides === 'object'
        ? doc.overrides
        : doc;
      const map = new Map();
      if (src && typeof src === 'object') {
        for (const [name, desc] of Object.entries(src)) {
          // 只收非空字符串；表里写成对象（例如带 note 字段）的跳过，不当成描述
          if (typeof desc === 'string' && desc.trim()) map.set(name, desc);
        }
      }
      cache = { mtimeMs: st.mtimeMs, map };
      return map;
    } catch (e) {
      warn(`[tool-slimmer] 覆盖表读取失败，本轮按原样放行：${String(e?.message ?? e)}`);
      return cache.map; // 退化到上一版（有就用，没有就全放行）
    }
  }

  /**
   * 就地改写 payload.tools[].description。
   * @returns {{before:number, after:number, saved:number, hit:string[]}|null} 无命中返回 null
   */
  return function slimTools(payload) {
    try {
      const tools = payload?.tools;
      if (!Array.isArray(tools) || !tools.length) return null;
      const map = load();
      if (!map || !map.size) return null;

      let before = 0;
      let after = 0;
      const hit = [];
      for (const t of tools) {
        const name = t?.name;
        if (typeof name !== 'string') continue;
        const rep = map.get(name);
        if (typeof rep !== 'string') continue;
        const old = typeof t.description === 'string' ? t.description : '';
        before += old.length;
        t.description = rep;
        after += rep.length;
        hit.push(name);
      }
      if (!hit.length) return null;
      return { before, after, saved: before - after, hit };
    } catch (e) {
      // fail-open：瘦身出任何问题都不许影响这次请求
      warn(`[tool-slimmer] 改写异常，本轮按原样放行：${String(e?.message ?? e)}`);
      return null;
    }
  };
}