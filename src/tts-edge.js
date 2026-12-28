// 语音 · 服务与合成（2026-12-12：文本转换已切到 tts-text.js）
//
// 这里留进程侧的东西：心跳/说话标记、服务探活与预热、edge-tts / GPT-SoVITS 合成、过期文件清理。
import { EMOTION_DEFS, resolveEmotionPreset, describeEmotions, ttsConfig, toSpeechText, TTS_PREFIX } from './tts-text.js';

let sweepDone = 0; // 上一次清理的时间，防止每次合成前都扫一遍目录
export { EMOTION_DEFS, resolveEmotionPreset, describeEmotions, ttsConfig, toSpeechText };

// 语音合成模块：一段文字 → 语音库里的一个音频文件。
//
// 两个引擎（config.socialV2.voice.tts.engine 切换）：
//   · edge-tts   微软在线 TTS，经本机 Python 调用。不要 key、不下模型、不占显存。产 mp3。
//   · gptsovits  本地微调声线（2026-11-25 起为大肥鱼 v2ProPlus e9；旧档 sweet2 仍在 yaml 里可回滚），调 127.0.0.1:9880 的 api_v2。产 wav。
//
// gptsovits 的常驻策略是「按需活着」：模型一加载就吃 ~2.75GB 显存，这台机器只有 6GB，
// 长期占死会挤掉游戏/剪辑。所以由 scripts/gptsovits-watchdog.mjs 当管家 ——
// 空闲 30 分钟就杀掉释放显存，有心跳需求再拉起。本文件在合成前 touch 心跳，
// 并**等待**它加载完（约 30~50 秒），而不是直接报"连不上"。
// 副作用：闲置后的第一句话会明显变慢，这是拿显存换来的代价，属于有意为之。
//
// 四个刻意的设计，都是踩过或预判过的坑：
//
// 1. 文本走**临时文件**（-f），不走命令行参数（-t）。
//    Windows 下 argv 传中文会遇到代码页转换，实测整句会被吞成空。
//
// 2. 合成先写语音库，再校验；失败即删。
//    不能"先发后校验"——半截 mp3 发出去对方点开是杂音。
//
// 3. 本机没有 ffprobe，所以 inspectAudio 拿不到时长（只加一条 warning 放行）。
//    这意味着**时长闸门失效**，唯一能控制时长的地方就是这里的字数上限。
//    经验值：中文童声 +10% 语速约每秒 4~5 字，80 字 ≈ 18 秒，60 字 ≈ 13 秒。
//
// 4. 超长不报错，而是截到最近的句读。
//    报错会让模型白跑一轮；截断 + 明确告知 truncated 既能发出声音，
//    又能让模型下次自己说短。语音是"开口"不是"念稿"，本来就该短。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { scalePauses, wavDurationMs } from './wav-pause.js';


/**
 * 吞字兜底的判定下限：每个字至少要占多少毫秒。
 *
 * 中文 TTS 含停顿的实测语速是 3~5 字/秒（即 200~330ms/字），即使最快的
 * 雀跃档也只到 6 字/秒（167ms/字）。取 130ms/字 相当于 7.7 字/秒，
 * 正常合成**不可能**低于这条线，所以它只拦"模型漏念了整句"这种硬故障，
 * 不会误伤快语速。2026-11-03 实测过一例 speed=0.87 只出 4.37s（应有 7s+），
 * 就是靠这类判据才发现的。
 */
const MIN_MS_PER_CHAR = 130;

/** 数"真正要念出来的字"：汉字 + 字母数字。标点、空白、emoji 都不发音，不能算进分母。 */
function countSpokenChars(text) {
  const s = String(text || '');
  const cn = (s.match(/[\u4e00-\u9fa5]/g) || []).length;
  const alnum = (s.match(/[A-Za-z0-9]/g) || []).length;
  return cn + alnum;
}
/** 语音文件在语音库里最多保留多久（小时）；只清理 tts- 前缀，不动用户自己放的文件。 */
const SWEEP_HOURS = 6;

/** 运行态目录（与桥接其他地方一致）：心跳文件、吞字异常日志都落在这里。 */
const STATE_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'state');
/** 「有人要用语音引擎」的心跳文件：scripts/gptsovits-watchdog.mjs 靠它判断拉起还是释放显存。
 *  路径放在 state/ 下与桥接其他运行态一致；引擎空闲会被看门狗杀掉，所以每次合成前都要摸一下。 */
const HEARTBEAT = path.join(STATE_DIR, 'gptsovits-heartbeat');
/** 「**真的要用它说话了**」的心跳文件（2026-11-05）。
 *  与上面那个预热心跳分开是必须的：预热心跳由 bridge 在**每次唤醒会话**时摸一次，
 *  群里消息一密集就变成每 30 秒一次，看门狗据此判空闲永远判不到 —— 实测 api_v2
 *  从 16:13 一直活到次日 02:17（10 小时）、2.6GB 显存白占。
 *  只有这个文件才代表"有人真的要出声"，看门狗按它算空闲、决定释放显存。 */
const SPEAK = path.join(STATE_DIR, 'gptsovits-speak');
/** 冷启动等待上限：api_v2 加载 v2ProPlus（BERT+HuBERT+GPT+SoVITS）通常 30~50 秒，
 *  但 2026-11-25 实测撞到整 100 秒，导致私聊语音在引擎就绪前几秒超时、报「没起来」。
 *  放宽到 180 秒留足余量。超过这个时间还没起说明看门狗没跑或模型路径坏了，报错比干等更有用。 */
const WAIT_READY_MS = 180000;

/** 「有人要用语音」的心跳：bridge 在**唤醒会话时**也会调它做预热 —— 引擎冷启动要 50~60 秒，
 *  等真想开口时才拉就太晚了，提前藏在它思考的这段时间里。秒级空操作，不阻塞。 */
export function touchHeartbeat() {
  try {
    fs.mkdirSync(path.dirname(HEARTBEAT), { recursive: true });
    const now = new Date();
    fs.utimesSync(HEARTBEAT, now, now);
    if (!fs.existsSync(HEARTBEAT)) throw new Error('no-file');
  } catch {
    // 文件还不存在：utimes 会失败，直接写一个（看门狗读的是 mtime）
    try { fs.writeFileSync(HEARTBEAT, String(Date.now())); } catch {}
  }
}

/**
 * 「真的要说话了」的心跳：**只有实际发起合成时才摸**。
 * 看门狗用它判定空闲（冷落久了就释放显存），所以绝不能和预热心跳混用——
 * 预热是"可能会说"，每次唤醒都发生；这个是"现在就在说"。
 */
export function touchSpeak() {
  try {
    const now = new Date();
    fs.utimesSync(SPEAK, now, now);
    if (!fs.existsSync(SPEAK)) throw new Error('no-file');
  } catch {
    try { fs.writeFileSync(SPEAK, String(Date.now())); } catch {}
  }
}

async function apiUp(apiBase) {
  try {
    // 只要 TCP 通即可：FastAPI 对 "/" 回 404，但 fetch 不会 throw —— 这正是我们想要的"端口活着"
    await fetch(`${apiBase}/`, { signal: AbortSignal.timeout(1500) });
    return true;
  } catch { return false; }
}

/** 引擎签名判定（纯函数，供回归测试）：确认这个端口上跑的是 GPT-SoVITS 本家 API。
 *  依据 api_v2.py:454 —— GET /control 不传参 → 400 + {"message":"command is required"}，
 *  且该路径无副作用（handle_control 只在 command 非空时才调用）。实测 7ms 返回。 */
export function looksLikeEngine(status, body) {
  if (status !== 400) return false;
  const msg = body && typeof body === 'object' ? body.message : null;
  return typeof msg === 'string' && msg.includes('command is required');
}

/** 真就绪判据：端口活着 + 本引擎签名。用于「能不能开始合成」的最终放行。
 *  为什么不只看端口——实测 api_v2.py:153 的 tts_pipeline = TTS(...) 是**模块级**，
 *  早于 uvicorn.run 执行，所以端口 listen 通常已意味着模型加载完（11-25 那次 100s 撞线
 *  是「还没 listen」而不是「listen 了不能合成」）。真正的风险是反过来的：端口被残留进程
 *  或别的服务占着，纯 TCP 探测会把「不是本引擎」误判成就绪，合成请求打到错的服务上。 */
async function apiReady(apiBase) {
  if (!(await apiUp(apiBase))) return { ready: false, reason: 'port' };
  try {
    const r = await fetch(`${apiBase}/control`, { signal: AbortSignal.timeout(2500) });
    const body = await r.json().catch(() => null);
    if (looksLikeEngine(r.status, body)) return { ready: true };
    return { ready: false, reason: `signature(status ${r.status})` };
  } catch {
    return { ready: false, reason: 'signature' };
  }
}

/** 兜底拉起 api_v2：看门狗没在跑时的第二条命。
 *  桥接是用户手动启动的长期进程，它派生的子进程不会被工具会话回收；而看门狗由用户侧启动，
 *  可能压根没跑。所以真不能指望"总有人在管"——这里自己拉一次，失败就如实报错。 */
function spawnService(cfg) {
  if (!cfg.servicePython || !cfg.serviceWorkDir) return null;
  let port = '9880';
  try { port = String(new URL(cfg.apiBase).port || 9880); } catch {}
  try {
    const child = spawn(cfg.servicePython, ['api_v2.py', '-c', cfg.serviceConfig, '-p', port], {
      cwd: cfg.serviceWorkDir,
      windowsHide: true,
      detached: true,      // 独立进程组：桥接重启不该把正在加载的模型一起带走
      stdio: 'ignore'
    });
    child.unref();
    return child.pid ?? null;
  } catch { return null; }
}

/** 预热：唤醒时就把引擎拉起来，把 50~60 秒的加载时间藏进模型思考的时间里。
 *  和 waitForApi 的区别是**不等待**——调用方只关心"开始加载了没"，不等结果。
 *  引擎本来在线、或 60 秒内刚拉过一次，都直接返回，避免重复 spawn 抢显存。 */
/**
 * 预热准入（2026-11-06 修）：只有「最近一小时内真的开过口」才提前拉引擎。
 *
 * 病根：bridge.js 唤醒会话时每次都调 prewarmService，群里消息密集时每 30~90 秒一次；
 * 而看门狗按「真说话」(SPEAK) 计时，安静 20 分钟见服务在线就杀。两边口径不一致 →
 * 拉起 → 加载 30~60 秒大模型 → 杀掉 → 再拉起，整夜空转，显存与 CPU 反复抖动。
 * 现在与看门狗的 GSV_WARM_KEEP_MS（默认 1 小时）对齐：安静久了预热只摸心跳不拉服务；
 * 真要说话时 touchSpeak() 会亮灯，由看门狗 / waitForApi 正常拉起（实测 45 秒）。
 */
const PREWARM_KEEP_MS = 60 * 60 * 1000;
function recentlySpoke() {
  try { return Date.now() - fs.statSync(SPEAK).mtimeMs < PREWARM_KEEP_MS; }
  catch { return true; }   // 升级前还没有 SPEAK 文件：保持旧行为，不擅自改变语义
}

let lastPrewarmAt = 0;
export function prewarmService(cfg) {
  if (!cfg || cfg.engine !== 'gptsovits' || cfg.enabled === false) return { started: false, reason: 'not-gptsovits' };
  touchHeartbeat();                       // 看门狗在跑时交给它，避免两边各拉一个
  if (!recentlySpoke()) return { started: false, reason: 'quiet' };
  if (Date.now() - lastPrewarmAt < 60000) return { started: false, reason: 'recent' };
  lastPrewarmAt = Date.now();
  apiUp(cfg.apiBase).then((up) => {
    if (up) return;
    const pid = spawnService(cfg);
    if (pid) console.log(`[tts] 唤醒预热：已拉起 api_v2 (pid ${pid})`);
  }).catch(() => {});
  return { started: true };
}

/** 早退判据（纯函数，供回归测试）：区分「还在慢加载」和「明确起不来」。
 *  只有确凿失败才早退，绝不把「加载慢」误判成失败——那正是 11-25 那次 100s 撞线的坑。
 *  @returns {string|null} 失败原因；null = 继续等
 */
export function earlyFailReason({ spawnPid, pidProbe, spawnAttempted, spawnDenied }) {
  // 配置里没有 python/工作目录：根本没能力自拉，等满也是白等
  if (spawnDenied) return 'no-service-python';
  // 自拉起返回 null：spawn 抛错，明确失败
  if (spawnAttempted && spawnPid == null) return 'spawn-failed';
  // 进程已经死亡（pidProbe=false）：模型加载崩了/显存不够，等下去无意义
  // 注意 pidProbe=null 表示「探针不可用」，此时不能据此早退（避免误杀慢加载）
  if (spawnAttempted && spawnPid != null && pidProbe === false) return 'process-exited';
  return null;
}

/** 等服务就绪：引擎空闲时已被看门狗杀掉，这里靠心跳把它叫起来，再等端口通且签名对得上。 */
async function waitForApi(cfg, { settleMs = 25000 } = {}) {
  let lastReason = 'port';
  const first = await apiReady(cfg.apiBase);
  if (first.ready) return { ok: true, waitedMs: 0 };
  lastReason = first.reason;
  const started = Date.now();
  touchHeartbeat();               // 先亮灯：看门狗 10 秒一轮，看到心跳才会拉起
  let spawned = false;
  let spawnPid = null;
  const spawnDenied = !cfg.servicePython || !cfg.serviceWorkDir;
  // 探针：Windows 上 process.kill(pid, 0) 只查存在性、不发信号；不可用就返回 null（交由上层跳过早退）
  const pidProbe = (pid) => {
    if (!pid) return false;
    try { process.kill(pid, 0); return true; }
    catch (e) { if (e?.code === 'EPERM') return true; if (e?.code === 'ESRCH') return false; return null; }
  };
  while (Date.now() - started < WAIT_READY_MS) {
    await new Promise((r) => setTimeout(r, 2000));
    const st = await apiReady(cfg.apiBase);
    if (st.ready) return { ok: true, waitedMs: Date.now() - started };
    lastReason = st.reason;
    const elapsed = Date.now() - started;
    // 每一轮都重新摸心跳：万一看门狗重启过、或需求窗口算旧了，保证它知道"现在要"
    if (elapsed % 10000 < 2100) touchHeartbeat();
    // 等 25 秒还没人接活，说明看门狗多半没在跑（用户侧没启动），自己拉一次
    if (!spawned && elapsed > settleMs && !spawnDenied) {
      spawned = true;
      spawnPid = spawnService(cfg);
    }
    // 明确失败早退：不再让「压根起不来」白等满 180 秒
    const fail = earlyFailReason({ spawnPid, pidProbe: spawned ? pidProbe(spawnPid) : null, spawnAttempted: spawned, spawnDenied });
    if (fail) return { ok: false, waitedMs: elapsed, reason: fail };
  }
  return { ok: false, waitedMs: Date.now() - started, reason: lastReason === 'port' ? 'timeout' : `timeout:${lastReason}` };
}
/** 清理语音库里过期的 tts- 文件。只碰自己产出的前缀，绝不动用户放进来的音频。
 *  后缀两种都可能：edge-tts 产 mp3，gptsovits 产 wav。 */
export function sweepOldTtsFiles(dir, { prefix = TTS_PREFIX, hours = SWEEP_HOURS } = {}) {
  const now = Date.now();
  let removed = 0;
  let entries = [];
  try { entries = fs.readdirSync(dir); } catch { return 0; }
  for (const name of entries) {
    const lower = name.toLowerCase();
    if (!name.startsWith(prefix) || (!lower.endsWith('.mp3') && !lower.endsWith('.wav'))) continue;
    const full = path.join(dir, name);
    try {
      const st = fs.statSync(full);
      if (!st.isFile()) continue;
      if (now - st.mtimeMs > hours * 3600 * 1000) { fs.unlinkSync(full); removed += 1; }
    } catch {}
  }
  return removed;
}

/**
 * 定位 python：优先用配置里的绝对路径；文件不在时回退到 PATH 里的同名可执行文件。
 *
 * WorkBuddy 自带的 python 路径里带版本号（.../versions/3.13.12/python.exe），
 * 升级后必然变化，所以写死的路径一定会有一天失效——回退是为了那一天不静默崩掉。
 */
function resolvePythonPath(configured) {
  const raw = String(configured || '').trim();
  if (raw) {
    try { if (fs.statSync(raw).isFile()) return raw; } catch {}
    const m = /[\\/]([^\\/]+\.exe)$/i.exec(raw);
    if (m) return m[1];
    return 'python';
  }
  return 'python';
}

function runPython({ pythonPath, args, timeoutMs }) {  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(pythonPath, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (error) {
      resolve({ code: -1, error: `python 启动失败：${error?.message ?? error}`, stdout: '', stderr: '' });
      return;
    }
    let stdout = '';
    let stderr = '';
    let settled = false;
    const done = (r) => { if (!settled) { settled = true; resolve(r); } };
    const timer = setTimeout(() => {
      try { child.kill(); } catch {}
      done({ code: -2, error: `合成超时（>${Math.round(timeoutMs / 1000)}s）`, stdout, stderr });
    }, timeoutMs);
    child.stdout?.on('data', (d) => { stdout += d; if (stdout.length > 4000) stdout = stdout.slice(-4000); });
    child.stderr?.on('data', (d) => { stderr += d; if (stderr.length > 4000) stderr = stderr.slice(-4000); });
    child.on('error', (e) => {
      clearTimeout(timer);
      // 只报可执行文件名与错误码，不报绝对路径：这条错误会经 MCP 工具原样回给模型，
      // 而模型面对的是不可信的群聊内容（prompt injection 可能诱导它复述本机路径）。
      done({ code: -1, error: `python 不可用（${path.basename(pythonPath)}，${e?.code ?? 'spawn 失败'}）—— 检查 socialV2.voice.tts.pythonPath`, stdout, stderr });
    });
    child.on('close', (code) => { clearTimeout(timer); done({ code, error: null, stdout, stderr }); });
  });
}

/**
 * 合成一句话。
 *
 * @returns {Promise<{ok:boolean, file?:string, name?:string, bytes?:number, chars?:number,
 *                    text?:string, truncated?:boolean, ms?:number, error?:string}>}
 */
export async function synthesize(text, cfg, { outDir, emotion = '' } = {}) {
  const started = Date.now();
  if (!cfg || cfg.enabled !== true) return { ok: false, error: '语音合成未启用（socialV2.voice.tts.enabled）' };
  if (!outDir) return { ok: false, error: '缺少语音库目录' };
  if (cfg.engine !== 'edge-tts' && cfg.engine !== 'gptsovits') {
    return { ok: false, error: `未知合成引擎：${cfg.engine}` };
  }

  // 情绪档位要先定下来：它同时决定参考音频、采样参数、断句粒度和停顿长度，
  // 而断句必须在**文本清洗阶段**就介入（commaBoost），不能等到发请求时才算。
  const preset = resolveEmotionPreset(cfg, emotion) || resolveEmotionPreset(cfg, cfg.defaultEmotion);

  const speech = toSpeechText(text, cfg.maxChars, { commaBoost: preset?.commaBoost === true });
  if (!speech.text) return { ok: false, error: '没有可念的内容（清洗后为空：可能全是 emoji、代码或链接）' };

  try { fs.mkdirSync(outDir, { recursive: true }); } catch (error) {
    return { ok: false, error: `语音库目录不可写：${error?.message ?? error}` };
  }

  if (Date.now() - sweepDone > 3600 * 1000) {
    sweepDone = Date.now();
    try { sweepOldTtsFiles(outDir, { prefix: cfg.prefix }); } catch {}
  }

  const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
  const rand = Math.random().toString(36).slice(2, 7);
  const ext = cfg.engine === 'gptsovits' ? 'wav' : 'mp3';
  const name = `${cfg.prefix}${stamp}-${rand}.${ext}`;
  const outPath = path.join(outDir, name);

  // ── 引擎分流 ────────────────────────────────────────────────────────
  // edge-tts：python 子进程，写临时文本文件绕开 argv 代码页坑（见 runPython 上方注释）。
  // gptsovits：调本地 GPT-SoVITS api_v2 的 /tts，参考音频零样本克隆，返回 wav 流。
  if (cfg.engine === 'gptsovits') {
    // 情绪 → 参考音频。认不出的情绪名**不报错**：退回基础参考照常念完，
    // 一条语音不该因为一个形容词写错就整条发不出去。
    const refPath = preset?.refAudioPath || cfg.refAudioPath;
    const promptText = preset && preset.promptText !== undefined ? preset.promptText : cfg.promptText;
    const speed = preset?.speed ?? cfg.speed;
    const temperature = preset?.temperature ?? cfg.temperature;
    if (!refPath) {
      return { ok: false, error: 'gptsovits 缺参考音频：在 config.socialV2.voice.tts.refAudioPath 填一段 5~10 秒的目标音色 wav 绝对路径（并在 promptText 写它的逐字转写）' };
    }
    if (!fs.existsSync(refPath)) {
      return { ok: false, error: `gptsovits 参考音频文件不存在（${preset ? `情绪 ${preset.key} 的 refAudioPath` : 'refAudioPath'}），检查路径或切回 engine=edge-tts` };
    }
    // 引擎空闲时显存已被看门狗释放；这里先把它叫醒并等模型加载完，
    // 而不是当场抛"连不上"——否则闲置后的第一句话永远失败。
    // 亮「真要说话」的灯必须在等待**之前**：看门狗只认这个信号决定是否拉起服务。
    touchSpeak();
    const ready = await waitForApi(cfg);
    if (!ready.ok) {
      let why;
      if (ready.reason === 'timeout') {
        why = `等了 ${Math.round(ready.waitedMs / 1000)}s 端口一直没通——慢加载或看门狗没拉起，确认 scripts/gptsovits-watchdog.mjs 在跑`;
      } else if (String(ready.reason).startsWith('timeout:signature')) {
        why = `等了 ${Math.round(ready.waitedMs / 1000)}s 端口通了但应答不是本引擎（${ready.reason.slice(8)}）`
          + `——9880 可能被残留进程或别的服务占着：结束占端口的进程，或确认 config.socialV2.voice.tts.apiBase 指向本机 api_v2`;
      } else {
        why = `明确起不来（${ready.reason}）：只等了 ${Math.round(ready.waitedMs / 1000)}s 就早退——检查 servicePython/工作目录、模型路径与显存`;
      }
      return { ok: false, error: `gptsovits 引擎未就绪：${why}` };
    }
    touchSpeak();       // 真是用过了：合成成功一次就重置看门狗的空闲计时
    // 2026-11-25：句号切段后的「段间隔」。api_v2 默认 0.3 秒纯静音，桥接以前从来没传过它
    // —— 用户说的「说话老是喘气」就是它（几句回复＝几个 300ms 空洞，再被 pauseScale 1.15
    // 叠乘放大）。优先级：情绪档 preset.fragmentInterval > cfg.fragmentInterval > 0.12。
    const fragRaw = Number(preset?.fragmentInterval ?? cfg.fragmentInterval ?? 0.12);
    const fragInterval = Number.isFinite(fragRaw) ? Math.min(1, Math.max(0, fragRaw)) : 0.12;
    const body = {
      text: speech.text,
      text_lang: cfg.textLang,
      ref_audio_path: refPath,
      prompt_text: promptText,
      prompt_lang: cfg.promptLang,
      // 断句粒度跟着情绪走：雀跃/低落一口气往下冲（cut2），温柔/撒娇一句一换气（cut3）
      text_split_method: preset?.splitMethod || cfg.textSplitMethod,
      speed_factor: speed,
      fragment_interval: fragInterval,
      temperature,
      top_k: cfg.topK,
      top_p: cfg.topP,
      repetition_penalty: cfg.repetitionPenalty,
      media_type: 'wav',
      streaming_mode: false
    };
    // 抽成函数：吞字重试要用同一份 body 原样再请求一次（模型每次生成都有随机性，
    // 同参数重跑往往就念全了），所以请求逻辑不能写死在主干里。
    const requestWav = async () => {
      let res = null;
      try {
        res = await fetch(`${cfg.apiBase}/tts`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(cfg.timeoutMs)
        });
      } catch (error) {
        const reason = error?.name === 'TimeoutError'
          ? `合成超时（>${Math.round(cfg.timeoutMs / 1000)}s，4GB 显存首句可能偏慢，可在 tts.timeoutMs 放宽）`
          : 'GPT-SoVITS 服务连不上（api_v2 未启动？）';
        const e = new Error(reason);
        e.kind = 'network';
        throw e;
      }
      if (!res.ok) {
        let detail = '';
        try { detail = scrubPaths(await res.text()); } catch {}
        const e = new Error(`gptsovits 合成失败（HTTP ${res.status}）${detail ? `：${detail}` : ''}`);
        e.kind = 'http';
        throw e;
      }
      return Buffer.from(await res.arrayBuffer());
    };

    let raw = null;
    try {
      raw = await requestWav();
    } catch (error) {
      // HTTP 分支的 message 已经自带完整前缀，别再叠一层
      return { ok: false, error: error.kind === 'http' ? error.message : `gptsovits 合成失败：${error.message}` };
    }
    try {
      // 正常一句话 wav >50KB；过小基本是服务返回了错误体或空音频
      if (raw.length < 8000) {
        return { ok: false, error: `gptsovits 合成结果异常（${raw.length} 字节）` };
      }
      // ── 吞字兜底（2026-11-03）────────────────────────────────────────
      // 判定只用"总时长 ÷ 发声字数"这一个廉价指标（读 wav 头就能算，不用跑 ASR，
      // 零额外开销）。命中就原样重发一次：漏念多是单次抽样的问题，重跑一般就正常。
      // 重试仍失败/仍过短都**照发**——半句话也好过没声，但返回体里留 suspect 供排查。
      const spokenChars = countSpokenChars(speech.text);
      const tooShort = (b) => {
        if (spokenChars < 6) return null;     // 太短的句子统计噪声大，不判
        const ms = wavDurationMs(b);
        if (!ms) return null;                 // 量不出时长就放行，宁可漏检
        return ms / spokenChars < MIN_MS_PER_CHAR ? ms : null;
      };
      let retried = false;
      let suspectMs = tooShort(raw);
      if (suspectMs !== null) {
        try {
          const again = await requestWav();
          // 请求成功返回才算"真重发过"（网络抖动抛错时不算）；采纳与否是另一件事，
          // 所以这个标记放在采纳判断之外。
          retried = true;
          if (again.length >= 8000) {
            const againMs = tooShort(again);
            if (againMs === null || againMs > suspectMs) {
              raw = again;
              suspectMs = againMs;
            }
          }
        } catch { /* 重试失败就用手上这条，兜底逻辑不能反过来把语音搞没 */ }
      }
      // 停顿随情绪伸缩：温柔/低落留白长、收尾有余韵，雀跃则几乎不留空。
      // 只缩放静音段，有声部分一个采样都不动，所以不会损伤音色。
      let buf = raw;
      let pauseInfo = null;
      const pauseFactor = preset?.pauseScale;
      if (Number.isFinite(pauseFactor) && Math.abs(pauseFactor - 1) > 0.02) {
        try {
          const r = scalePauses(raw, { factor: pauseFactor });
          if (r.scaled) { buf = r.buffer; pauseInfo = { pauses: r.pauses, addedMs: r.addedMs }; }
        } catch {
          // 停顿处理失败绝不能让整条语音发不出去：退回原始音频，照常播
        }
      }
      fs.writeFileSync(outPath, buf);
      // 异常留痕：重发过、或重发后仍疑似吞字，才写一行到 state/tts-anomaly.log。
      // 不放 bridge 那边记 —— 控制台、MCP、定时任务都会调这里，合成层自己知道得最清楚；
      // 而且只记异常、正常语音一行不写，文件不会膨胀。耳朵听到"少半句"时这是唯一回溯线索。
      if (retried || suspectMs !== null) {
        try {
          fs.appendFileSync(path.join(STATE_DIR, 'tts-anomaly.log'), JSON.stringify({
            at: new Date().toISOString(),
            emotion: preset?.key || '',
            chars: speech.chars,
            durationMs: wavDurationMs(buf),
            retried,
            suspect: suspectMs !== null,
            text: speech.text.slice(0, 40)
          }) + '\n');
        } catch { /* 记日志失败绝不能影响这次发语音 */ }
      }
      const st = fs.statSync(outPath);
      return {
        ok: true, file: outPath, name, bytes: st.size,
        chars: speech.chars, text: speech.text, truncated: speech.truncated,
        originalChars: speech.originalChars, ms: Date.now() - started,
        // 实际生效的情绪档位（空 = 走了基础参考）。排查"为什么这句没情绪"直接看这个。
        emotion: preset?.key || '',
        // 断句与停顿：splitMethod 是这次实际用的切分，pauses 是停顿缩放结果
        splitMethod: preset?.splitMethod || cfg.textSplitMethod,
        pauses: pauseInfo,
        // 吞字兜底结果：suspect=true 表示重试后仍短得可疑（这句大概率被漏念了一段），
        // 排查"为什么语音少半句"先看这里；retried 表示中途重发过一次。
        durationMs: wavDurationMs(buf),
        retried,
        suspect: suspectMs !== null
      };
    } catch (error) {
      try { fs.unlinkSync(outPath); } catch {}
      return { ok: false, error: `gptsovits 音频写入失败：${error?.message ?? error}` };
    }
  }

  const srcPath = path.join(os.tmpdir(), `tts-src-${process.pid}-${rand}.txt`);

  try {
    fs.writeFileSync(srcPath, speech.text, 'utf8');
  } catch (error) {
    return { ok: false, error: `临时文件写入失败：${error?.message ?? error}` };
  }

  const args = ['-m', 'edge_tts', '-f', srcPath, '--voice', cfg.voice, '--write-media', outPath, '--no-progress'];
  if (cfg.rate) args.push('--rate', cfg.rate);
  if (cfg.pitch) args.push('--pitch', cfg.pitch);
  if (cfg.volume) args.push('--volume', cfg.volume);

  const python = resolvePythonPath(cfg.pythonPath);
  const run = await runPython({ pythonPath: python, args, timeoutMs: cfg.timeoutMs });
  try { fs.unlinkSync(srcPath); } catch {}

  // 报错信息要去掉本机路径（见 runPython 里的说明）
  const scrub = (s) => scrubPaths(s);

  if (run.error) {
    try { fs.unlinkSync(outPath); } catch {}
    return { ok: false, error: run.error };
  }
  if (run.code !== 0) {
    try { fs.unlinkSync(outPath); } catch {}
    const detail = scrub(run.stderr || run.stdout);
    return { ok: false, error: `edge-tts 退出码 ${run.code}${detail ? `：${detail}` : ''}` };
  }

  let st = null;
  try { st = fs.statSync(outPath); } catch {}
  if (!st || !st.isFile() || st.size < 800) {
    try { fs.unlinkSync(outPath); } catch {}
    // 800 字节是经验值：正常一句中文 >5KB；小于这个数基本是网络半途断掉
    return { ok: false, error: `合成结果异常（${st ? `${st.size} 字节` : '文件不存在'}），可能是网络中断` };
  }

  return {
    ok: true,
    file: outPath,
    name,
    bytes: st.size,
    chars: speech.chars,
    text: speech.text,
    truncated: speech.truncated,
    originalChars: speech.originalChars,
    ms: Date.now() - started
  };
}

/** 错误信息去本机路径（这条错误会经 MCP 工具原样回给模型，路径不能泄露）。 */
function scrubPaths(s) {
  return String(s || '')
    .replace(/[A-Za-z]:[\\/][^\s"']+/g, '<path>')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 240);
}

/** 发送成功后删除本条产出的临时语音（keepFiles=true 时保留，便于调试）。 */
export function cleanupSynth(file, cfg) {
  if (!file || cfg?.keepFiles === true) return false;
  try { fs.unlinkSync(file); return true; } catch { return false; }
}

/** 当前合成参数的可读摘要，给提示词和 /voices 接口用。 */
export function describeTts(cfg) {
  return {
    enabled: cfg.enabled,
    engine: cfg.engine,
    voice: cfg.engine === 'gptsovits'
      ? `gptsovits（参考音频 ${cfg.refAudioPath ? '已配' : '未配'}）`
      : cfg.voice,
    rate: cfg.engine === 'gptsovits' ? `speed=${cfg.speed}` : (cfg.rate || '+0%'),
    pitch: cfg.engine === 'gptsovits' ? '' : (cfg.pitch || '+0Hz'),
    maxChars: cfg.maxChars,
    // 让模型一开始就知道"自己能换语气"，否则它永远不会传 emotion 参数
    emotions: describeEmotions(cfg)
  };
}
