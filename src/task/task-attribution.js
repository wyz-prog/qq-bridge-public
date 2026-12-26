// 任务归因：把「DSH 会话 / QQ 会话 key」映射到一次派活的 taskId（2026-12-12，N22）
//
// 为什么需要（社区依据）：
//   AWS Tokenomics / MLflow 的请求成本追踪都要求"每一笔用量能落到发起它的任务上"；
//   Zylos 的双账本把「估算账」与「权威账」分开。我们原来的账本只有会话维度，
//   回答不了"这一单花了多少"——因为它根本不知道哪个会话属于哪一单。
//
// 做法（不猜）：
//   · 映射写在 `state/session-task.json`：{ sessions: {sid: taskId}, keys: {key: taskId} }；
//   · 环境变量 TASK_ID 优先级最高（一次性子会话可以用它自带归属）；
//   · 映射不到一律归 `unattributed` —— 宁可承认"不知道"，也不把别人的钱算到这一单头上。
//
// 边界：纯读函数 + 一个写映射的小工具；不 import 账本，也不参与计价。
import fs from 'node:fs';
import path from 'node:path';

export const UNATTRIBUTED = 'unattributed';

export function emptyTaskMap() {
  return { sessions: {}, keys: {} };
}

export function loadTaskMap(file) {
  try {
    const j = JSON.parse(fs.readFileSync(file, 'utf8'));
    return {
      sessions: j && typeof j.sessions === 'object' ? j.sessions : {},
      keys: j && typeof j.keys === 'object' ? j.keys : {},
    };
  } catch {
    return emptyTaskMap();
  }
}

export function saveTaskMap(file, map) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const body = {
    updatedAt: new Date().toISOString(),
    sessions: map.sessions || {},
    keys: map.keys || {},
  };
  fs.writeFileSync(file, `${JSON.stringify(body, null, 2)}\n`, 'utf8');
  return body;
}

/** 解析一条记录属于哪个任务。env 优先，其次 sessionId，再 key，最后 unattributed。 */
export function resolveTaskId({ sessionId, key, map, envTaskId = process.env.TASK_ID } = {}) {
  const env = String(envTaskId || '').trim();
  if (env) return env;
  if (sessionId && map?.sessions?.[sessionId]) return String(map.sessions[sessionId]);
  if (key && map?.keys?.[key]) return String(map.keys[key]);
  return UNATTRIBUTED;
}

/**
 * 带 mtime 缓存的归因器：账本是通过长期持有的对象 ingest 的，
 * 每次 ingest 都重读 JSON 不划算；但人改了映射文件要能马上生效，所以按 mtime 失效。
 */
export function createTaskAttribution({ file, envTaskId = process.env.TASK_ID } = {}) {
  let mtimeMs = -1;
  let map = emptyTaskMap();
  function refresh() {
    if (!file) return map;
    try {
      const st = fs.statSync(file);
      if (st.mtimeMs !== mtimeMs) {
        mtimeMs = st.mtimeMs;
        map = loadTaskMap(file);
      }
    } catch {
      map = emptyTaskMap();
      mtimeMs = -1;
    }
    return map;
  }
  return {
    file,
    reload: refresh,
    taskOf: (sessionId, key) => resolveTaskId({ sessionId, key, map: refresh(), envTaskId }),
  };
}
