// 整函数搬出：describeImageViaWorker（65 行，原 src/bridge.js L6391~L6455）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
// 2026-12-19：超时失效节流戳（同一会话 5 分钟内只失效一次，避免反复重建刷盘）
let lastTimeoutInvalidateAt = 0;

export function createDescribeImageViaWorker(deps) {
  const crypto = deps.crypto;
  const log = deps.log;
  const VISION_DESCRIBE_PROMPT = deps.VISION_DESCRIBE_PROMPT;
  const visionSleep = deps.visionSleep;
  const fs = deps.fs;
  const visionRetryable = deps.visionRetryable;
  const ensureVisionWorkerSession = deps.ensureVisionWorkerSession;
  const visionRetryDelay = deps.visionRetryDelay;
  const waitLearnerTurn = deps.waitLearnerTurn;
  const visionDescribeCache = deps.visionDescribeCache;
  const VISION_DESCRIBE_TTL_MS = deps.VISION_DESCRIBE_TTL_MS;
  const VISION_TURN_TOTAL_MS = deps.VISION_TURN_TOTAL_MS;
  const api = deps.api;
  // 这些是 main 闭包里的 let（会被热重载或运行期整体重赋值），按值注入会拿到旧对象，一律走 get/set。
  const setVisionWorkerSessionId = deps.setVisionWorkerSessionId;
  const getVisionWorkerQueue = deps.getVisionWorkerQueue;
  const setVisionWorkerQueue = deps.setVisionWorkerQueue;
  const readJsonSafe = deps.readJsonSafe;
  const VISION_SESSION_FILE = deps.VISION_SESSION_FILE;
  const visionTierOk = deps.visionTierOk;
  const visionTierFail = deps.visionTierFail;

  async function describeImageViaWorker({ dataBase64, mimeType, label }) {
    const buf = Buffer.from(String(dataBase64 || ''), 'base64');
    if (!buf.length) throw new Error('图片字节为空');
    const hash = crypto.createHash('sha1').update(buf).digest('hex');
    const hit = visionDescribeCache.get(hash);
    if (hit && Date.now() - hit.at < VISION_DESCRIBE_TTL_MS) {
      log(`[vision] 转述命中缓存 ${label}（省一次视觉调用）`);
      return hit.text;
    }
    const run = async () => {
      const sessionId = await ensureVisionWorkerSession();
      // 本次转述实际用的档（从会话文件读，供失败回写分级冷却）
      const activeTier = String(readJsonSafe(VISION_SESSION_FILE, null)?.tier || '');
      const t0 = Date.now();
      const deadline = t0 + VISION_TURN_TOTAL_MS;
      const content = [
        { type: 'text', text: VISION_DESCRIBE_PROMPT },
        { type: 'image', mediaType: mimeType || 'image/jpeg', data: dataBase64, name: label || 'image.jpg' }
      ];
      let lastError = null;
      for (let attempt = 0; attempt < 2; attempt += 1) {
        if (attempt > 0) {
          const jitter = visionRetryDelay();
          log(`[vision] 转述 ${label} 首次失败 ${String(lastError?.message ?? lastError).slice(0, 80)} → ${jitter}ms 后退避重试（1/1）`);
          await visionSleep(jitter);
        }
        try {
          const accepted = await api.sessions.prompt({ sessionId, mode: 'queue', content });
          if (accepted?.result?.ok === false) {
            throw new Error(`视觉转述被拒：${accepted.result.error?.code ?? ''} ${accepted.result.error?.message ?? ''}`);
          }
          const waitMs = Math.max(1000, Math.min(120_000, deadline - Date.now()));
          const text = String(await waitLearnerTurn(sessionId, waitMs)).trim();
          if (!text) throw new Error('视觉转述返回空文本');
          if (activeTier) visionTierOk(activeTier);
          visionDescribeCache.set(hash, { text, at: Date.now() });
          if (visionDescribeCache.size > 200) visionDescribeCache.delete(visionDescribeCache.keys().next().value);
          log(`[vision] 转述 ${label} ${attempt > 0 ? '重试成功' : '完成'} ${((Date.now() - t0) / 1000).toFixed(1)}s / ${text.length} 字`);
          return text;
        } catch (err) {
          lastError = err;
          // 2026-12-11 根修：DSH 崩溃重启后，vision-session.json 里存的还是旧 sessionId，
          // ensureVisionWorkerSession 只比 preset（没变）就一直复用死会话 → 每次 prompt 都 Connection error，永不重建。
          // 会话类错误（连接断/会话不存在）先失效本地会话状态，下一轮 ensure 会重建，让看图自愈。
          // 与黑话学习会话的 invalidateSlangLearnerSession 同类修复，口径一致。
          const em = String(err?.message ?? err ?? '');
          // 2026-12-11：按错误分级回写视觉档冷却（限流 3min / 超时 2min / 额度次日）。
          // 会话类错误（连接断）不算档的问题，不回写；档级限流才需要退避换档。
          if (activeTier && !/Connection error|session\/not-found|会话.{0,6}(不存在|失效)/i.test(em)) {
            visionTierFail(activeTier, 0, em);
          }
          if (/Connection error|session\/not-found|session.not.found|会话.{0,6}(不存在|失效)|not found|404/i.test(em)) {
            setVisionWorkerSessionId(null);
            try { fs.unlinkSync(VISION_SESSION_FILE); } catch {}
            log(`[vision] 视觉会话已失效（${em.slice(0, 60)}），下一轮重建：${String(sessionId).slice(-8)}`);
          }
          // 2026-12-19 根修：超时也算会话坏了，不只会话消失。
          // 现场：视觉会话 session-1a44155a 文件停在 12-18 21:50（16 小时没写一行），
          // 两档全都只报「等待学习会话 turn 超时(87~88s)」；旧逻辑只做档级冷却、不失效会话，
          // 于是一直复用同一个卡死的会话，每次等满时限再换档冷却，重建永远不会发生。
          // 口径：超时同样清本地会话状态，下一轮 ensure 会重建并重新选档；
          //       5 分钟内只失效一次，避免上游真慢时把会话反复重建刷盘。
          if (/等待学习会话 turn 超时|ETIMEDOUT|timed?\s?out/i.test(em) && Date.now() - lastTimeoutInvalidateAt > 300_000) {
            lastTimeoutInvalidateAt = Date.now();
            setVisionWorkerSessionId(null);
            try { fs.unlinkSync(VISION_SESSION_FILE); } catch {}
            log(`[vision] 视觉会话卡死（${em.slice(0, 60)}）→ 已失效，下一轮重建：${String(sessionId).slice(-8)}`);
          }          if (attempt >= 1 || !visionRetryable(err)) throw err;
        }
      }
      throw lastError;
    };
    const p = getVisionWorkerQueue().then(run, run);
    setVisionWorkerQueue(p.catch(() => {}));
    return p;
  }

  return describeImageViaWorker;
}
