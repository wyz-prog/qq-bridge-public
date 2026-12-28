/**
 * cordis 配置 YAML 的解析/序列化（带 `!!js` 标签支持）
 * ------------------------------------------------------------------
 * 为什么需要这个模块（2026-11-24 19:10 实测踩到）：
 *
 * DSH 桌面版自己会往 `cordis.patch.yml` 里写 `!!js` 标签的行，例如
 *   - id: include:bash-sandbox
 *     disabled: !!js process.platform === 'win32'
 * 这是 cordis loader 的合法写法：它把该标量构造成 `{ __jsExpr: '<源码>' }`，
 * 运行时再用 loader 上下文求值（`cordis-plugin-loader/lib/index.js` 的
 * `isJsExpr()` / `_resolveDisabled()`）。DSH 侧的定义在 app.asar 里，原文是：
 *
 *   const JsExpr = new yaml.Type('tag:yaml.org,2002:js', {
 *     kind: 'scalar',
 *     resolve: (data) => typeof data === 'string',
 *     construct: (data) => ({ __jsExpr: data }),
 *     predicate: isJsExpr,
 *     represent: (data) => data['__jsExpr'],
 *   })
 *
 * 问题在于 **原生 js-yaml 不认这个标签**，`yaml.load()` 直接抛
 *   `unknown tag !<tag:yaml.org,2002:js> (1477:56)`
 * 于是所有「读 patch 做断言」的校验脚本会集体变红 —— 不是被测逻辑坏了，
 * 是我们的解析器比 DSH 少了一层 schema。2026-11-24 收工时
 * `verify-compaction-policy` / `test-default-model-grade` / `probe-vision-routes` /
 * `test-fixed-compaction-threshold` / `verify-window-declarations` 五个脚本同时红，
 * 报错行号都指向同一处 `!!js`，就是这个原因。
 *
 * 用法（替换原来的 `yaml.load(...)` / `yaml.dump(...)`）：
 *   import { loadCordisYaml, dumpCordisYaml } from './lib/cordis-yaml.mjs';
 *   const parsed = loadCordisYaml(fs.readFileSync(PATCH, 'utf8'));
 *
 * 注意：**dump 必须也用带 schema 的版本**。否则 `{ __jsExpr: ... }` 会被写成
 * 普通 mapping，再喂回 DSH 时那行的 disabled 判定就变成「对象恒真/恒假」，
 * 属于静默改语义 —— 比解析失败更危险。
 */
import yaml from 'js-yaml';

const isJsExpr = (value) => value instanceof Object && '__jsExpr' in value;

export const JsExprType = new yaml.Type('tag:yaml.org,2002:js', {
  kind: 'scalar',
  resolve: (data) => typeof data === 'string',
  construct: (data) => ({ __jsExpr: data }),
  predicate: isJsExpr,
  represent: (data) => data.__jsExpr,
});

export const CORDIS_SCHEMA = yaml.DEFAULT_SCHEMA.extend({ explicit: [JsExprType] });

/** 解析 cordis 配置 YAML（支持 `!!js` 表达式）。 */
export function loadCordisYaml(text, opts = {}) {
  return yaml.load(text, { ...opts, schema: CORDIS_SCHEMA });
}

/** 序列化 cordis 配置 YAML（把 `{__jsExpr}` 还原成 `!!js`，不丢语义）。 */
export function dumpCordisYaml(doc, opts = {}) {
  return yaml.dump(doc, { ...opts, schema: CORDIS_SCHEMA });
}

/** 判断某个值是不是 `!!js` 表达式（给需要显式识别的调用方用）。 */
export { isJsExpr };

export default { loadCordisYaml, dumpCordisYaml, CORDIS_SCHEMA, JsExprType, isJsExpr };
