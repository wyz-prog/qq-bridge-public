// no-runner 判据：纯函数、零副作用，单独成库是为了能被单测直接覆盖。
//
// 背景（2026-12-25）：私有仓 Actions 额度受限时，workflow 的 state 仍是 active，
// 但每次 run 都是「steps=0、没有 runner 绑定、7~9 秒就 failure」——GitHub 根本没分到托管机器。
// 只看 state 会照常入队，然后每笔白等 25 分钟落 timeout。判据见 ci-sync.mjs 的调用处。

export const NO_RUNNER_MAX_SECS = 60;

/**
 * 这条 run 是不是「拿不到机器」的秒失败。
 * @param {{id?:string, conclusion?:string, started?:string, updated?:string}} run gh 返回的 run 摘要
 * @param {Array<{s?:number, r?:string}>} jobs 该 run 的 job 列表（s=步骤数，r=runner 名）
 */
export function judgeNoRunner(run, jobs) {
  if (!runIsNoRunnerCandidate(run)) return false;
  if (!Array.isArray(jobs) || !jobs.length) return false;
  return jobs.every((x) => x && x.s === 0 && !x.r);
}

/**
 * run 侧判据（纯本地，不需要 jobs 数据）：调用方先用它挡一轮，
 * 不是秒失败就别再打 `/jobs` 那次 API。
 * @param {{id?:string, conclusion?:string, started?:string, updated?:string}} run
 */
export function runIsNoRunnerCandidate(run) {
  if (!run || !run.id || run.conclusion !== 'failure') return false;
  const secs = (Date.parse(run.updated) - Date.parse(run.started)) / 1000;
  return secs >= 0 && secs < NO_RUNNER_MAX_SECS;
}

/** 把 gh --jq 的单行输出（id\t结论\t开始\t结束）切成对象；切不出 id 就返回 null。 */
export function parseRunLine(line) {
  const [id, conclusion, started, updated] = String(line || '').trim().split('\t');
  if (!id) return null;
  return { id, conclusion, started, updated };
}

/**
 * workflow 的 `on:` 段里到底监不监听 push。
 *
 * 背景（2026-12-25）：verify.yml 已把 push 触发去掉（只留 pull_request / workflow_dispatch，
 * 理由是私有仓 Actions 额度只有 2000 分钟/月，镜像仓每次 push 全量 verify 是重复劳动）。
 * 但 ci-sync 仍按「推上去就会跑」的老假设入队，于是每笔 push 白等 25 分钟落 timeout。
 *
 * 关键坑：这份 yaml 的注释里就写着「去掉 push 触发」——按整篇 includes('push') 判会把注释
 * 当配置，得出完全相反的结论。所以必须逐行扫 `on:` 段、跳过注释行与空行。
 *
 * @param {string} yaml verify.yml 全文
 * @returns {boolean|null} true=监听 push；false=不监听；null=读不出 on: 段（判不了，交调用方按老逻辑走）
 */
export function workflowHasPushTrigger(yaml) {
  const lines = String(yaml || '').split(/\r?\n/);
  const indentOf = (s) => s.match(/^[ \t]*/)[0].length;
  const bare = (s) => String(s || '').trim();

  // ① 流式写法 `on: [push, pull_request]` / `on: push`
  for (const line of lines) {
    const t = bare(line);
    if (!t || t.startsWith('#')) continue;
    if (/^on\s*:\s*\[/.test(t)) return /(^|[,[])push([,\]]|$)/.test(t.replace(/\s+/g, ''));
    if (/^on\s*:\s*push\s*$/.test(t)) return true;
  }

  // ② 块式写法：定位顶格的 `on:`，扫它下面缩进更深的行，直到下一个顶格 key 为止
  let onIndent = -1;
  let onAt = -1;
  for (let i = 0; i < lines.length; i++) {
    const t = bare(lines[i]);
    if (!t || t.startsWith('#')) continue;
    if (/^on\s*:\s*$/.test(t) || /^"on"\s*:\s*$/.test(t)) { onIndent = indentOf(lines[i]); onAt = i; break; }
  }
  if (onIndent < 0) return null;

  // 2026-12-25 修：原实现从第 0 行起扫，遇到任何顶格非 on 行就 break——
  // 真实 verify.yml 第 1 行是 `name: verify`，所以它每次都在第一行 break、返回 false，
  // 结论「没有 push 触发」是蒙对的（根本没扫到 on: 段）。下面改成从 on: 的下一行开始扫。
  // 2026-12-25 审查建议（72f450f3 ci-run-judge.mjs:58）：原来把「缩进变浅=段结束」和
  // 「本行是不是 on:」两件事塞在同一个 if 里，还带一个从 onAt+1 起扫就永远不会命中的
  // `continue` 死分支。这里拆开：缩进不深于 on: 的行一律视为段外，直接收尾。
  for (let i = onAt + 1; i < lines.length; i++) {
    const t = bare(lines[i]);
    if (!t || t.startsWith('#')) continue;          // 注释行里写着「去掉 push 触发」，绝不能算配置
    if (indentOf(lines[i]) <= onIndent) break;      // 缩进不深于 on: 的行 = on: 段结束
    if (/^push\s*:/.test(t)) return true;
  }
  return false;
}

