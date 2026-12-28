#!/usr/bin/env node
/**
 * dsh-restart-scripts.mjs —— DSH「死透窗口」同构作业清单（2026-12-20 从 restart-dsh-when-idle.mjs 抽出）。
 *
 * 背景：主循环在「杀掉 DSH 旧进程、还没拉起」的间隙，依次跑一串幂等补丁/守卫脚本。
 * 原来 13+ 段几乎一模一样的 try/catch + execFileSync + 逐行打印挤在主循环里，
 * 重复度高、顺序和超时散落在正文里。本模块把同构的一类抽成「数据清单 + 一个执行器」，
 * 判据（顺序、参数、超时、失败不阻塞、stdout 逐行留痕）逐字搬来，未改语义。
 *
 * 不在本清单的特殊作业（仍留在主流程，别往里塞）：
 *   · dsh-lock-sweep.ps1（PowerShell -File，不是 node 脚本）
 *   · python patch.py（cwd = ~/.dsh/tools/dsh-asar-patch，且要判 fully patched / 过滤 main/module/STATUS 行）
 *   · pin-dsh-default-model.mjs（条件触发：仅 --pin-default-model，带 provider/model 格式校验）
 *
 * 导出：DEAD_WINDOW_JOBS（只读清单）、runDeadWindowJobs（执行器，可注入 runner 供直测）。
 * 使用方：scripts/restart-dsh-when-idle.mjs（杀进程后的死透窗口）。
 */
import { execFileSync, spawnSync } from 'node:child_process';
import path from 'node:path';

/**
 * 死透窗口作业，顺序即主流程原始先后（补丁/守卫之间互不盖写，相对先后保持原样）。
 * 字段：
 *   id        稳定标识，测试按它锁顺序，不要改
 *   node      scripts/ 下的 node 脚本名
 *   args      追加参数
 *   timeout   子进程超时（ms）
 *   spawnSync 用 spawnSync 而非 execFileSync（容忍非 0 退出，如 room-prune exit 3 属正常）
 *   label     失败时的中文留痕短语
 *   group     死透窗口里的位置：'pre'（python asar 补丁之前）/ 'post'（其后）。
 *             ps1 锁清扫与 python patch.py 是特殊作业，夹在 pre 与 post 之间留在主流程。
 */
export const DEAD_WINDOW_JOBS = [
  { id: 'registry-clean',    node: 'dsh-registry-clean.mjs',             args: ['--apply'], timeout: 30000, group: 'pre', label: '登记死条目清理' },
  { id: 'room-prune',        node: 'dsh-room-prune.mjs',                  args: ['--apply'], timeout: 30000, spawnSync: true, group: 'pre', label: '摘多余家会话' },
  { id: 'kill-stale-watch',  node: 'kill-stale-pet-watch.mjs',           args: [],          timeout: 20000, group: 'pre', label: '清遗留 pet-watch' },
  { id: 'cookie-guard',      node: 'dsh-cookie-guard.mjs',                args: ['--keep', '3', '--wait-ms', '30000'], timeout: 45000, group: 'pre', label: '清 dsh-auth cookie' },
  { id: 'profile-guard',     node: 'dsh-profile-guard.mjs',               args: [],          timeout: 20000, group: 'pre', label: '补 profile 挂载/bundles' },
  { id: 'world-qq',          node: 'patch-dsh-world-qq.mjs',              args: [],          timeout: 20000, group: 'pre', label: '重打 world QQ 私聊补丁' },
  { id: 'world-runtime',     node: 'patch-dsh-world-runtime.mjs',          args: [],          timeout: 20000, group: 'pre', label: '重打运行态注入补丁' },
  { id: 'world-guard',       node: 'patch-dsh-world-guard.mjs',            args: ['--apply'], timeout: 20000, group: 'pre', label: '重打压缩最小区守卫' },
  { id: 'album-qq',          node: 'patch-dsh-world-album-qq.mjs',        args: [],          timeout: 20000, group: 'post', label: '相册→QQ 补丁' },
  { id: 'model-window-names', node: 'patch-model-window-names.mjs',      args: [],          timeout: 20000, group: 'post', label: '模型名窗口后缀补丁' },
  { id: 'repeat-breaker',    node: 'patch-huawei-repeat-breaker.mjs',    args: [],          timeout: 20000, group: 'post', label: '思考复读熔断补丁' },
  { id: 'pet-watch-surface', node: 'patch-pet-watch-surface.mjs',         args: [],          timeout: 20000, group: 'post', label: 'pet-watch surface 参数补丁' },
  { id: 'asar-default-model', node: 'patch-dsh-asar-default-model.mjs',     args: ['--apply'], timeout: 60000, group: 'post', label: 'asar 默认模型补丁' },
  { id: 'asar-effort',       node: 'patch-dsh-asar-effort.mjs',          args: ['--apply'], timeout: 60000, group: 'post', label: 'asar 推理档补丁' },
  { id: 'huawei-blacklist', node: 'patch-huawei-connect-blacklist.mjs',  args: [],          timeout: 20000, group: 'post', label: '华为黑名单补丁' },
];

/**
 * 按清单依次跑作业。任一作业失败只记一行跳过，绝不抛中断重启（与原内联行为一致）。
 *
 * @param {object} o
 * @param {string} o.ROOT 仓库根目录
 * @param {(line:string)=>void} [o.log] 留痕出口，默认 console.log
 * @param {typeof DEAD_WINDOW_JOBS} [o.jobs] 可替换清单（测试用）
 * @param {'pre'|'post'} [o.group] 只跑指定分组（pre=python 补丁前，post=其后）；不传跑全量
 * @param {(job:object, args:string[], opts:object)=>string} [o.runner]
 *   可注入执行器；默认 execFileSync（spawnSync 条目用 spawnSync）。测试用它记录调用、模拟抛错。
 */
export function runDeadWindowJobs({ ROOT, log = console.log, jobs = DEAD_WINDOW_JOBS, group, runner }) {
  const list = group ? jobs.filter((j) => j.group === group) : jobs;
  for (const job of list) {
    const script = path.join(ROOT, 'scripts', job.node);
    const args = [script, ...job.args];
    const opts = { encoding: 'utf8', windowsHide: true, timeout: job.timeout };
    try {
      let out = '';
      if (runner) {
        out = runner(job, args, opts) || '';
      } else if (job.spawnSync) {
        const r = spawnSync(process.execPath, args, opts);
        out = String(r.stdout || '');
        for (const line of String(r.stderr || '').trim().split('\n').filter(Boolean)) log(`[restart-dsh]   ${line}`);
      } else {
        out = execFileSync(process.execPath, args, opts);
      }
      for (const line of String(out).trim().split('\n').filter(Boolean)) log(`[restart-dsh]   ${line}`);
    } catch (error) {
      log(`[restart-dsh] ${job.label}跳过：${String(error?.message ?? error).slice(0, 160)}`);
    }
  }
}
