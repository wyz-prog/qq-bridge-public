// 跳级验证器（2026-11-26）—— Mio v0.14「跳级验证」的真实触发链
//
// 为什么要有：阶梯模块早就写了「跨 ≥2 级要 LLM 验证通过」，但一直只有接口与记录位，
// 没有真正的触发链——于是这条规则等于没写（连着刷「我爱你」也不会被拦，因为压根没人验）。
// 现在接上：一旦判定「这个人想跳级」，就拿最近的真实对话样本请模型评「这段关系质量够不够」，
// 通过才 markVerified，阶梯才放行。
//
// 口径与护栏：
//   1. 只验身份，不改分：验证只决定「能不能进那一级」，不碰任何分数。
//   2. 宁可漏判不可误判：模型输出解析失败 → 判不通过（停在当前级）。
//   3. 频次护栏：同人 cooldownHours 内只验一次；全局每日 budget 封顶。
//   4. 样本不足不验：对话样本少于 minSamples 直接跳过（没材料判不了）。
//   5. 老大拍板：非管理员最高「真心朋友」，亲密区/私密区仅管理员。
import fs from 'node:fs';
import path from 'node:path';
import { bailianChat } from '../bailian-api.js';

export const TIER_VERIFY_DEFAULTS = Object.freeze({
  enabled: true,
  model: 'qwen-plus',
  maxTokens: 800,
  temperature: 0,
  timeoutMs: 60000,
  dailyBudget: 20,
  cooldownHours: 24,
  minSamples: 4,
  maxSamples: 12
});

export function resolveTierVerifyConfig(cfg = {}) {
  const raw = (cfg && cfg.socialV2 && cfg.socialV2.relationTiers && cfg.socialV2.relationTiers.verify) || {};
  const num = (v, d, min, max) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : d;
  };
  return {
    enabled: raw.enabled !== undefined ? !!raw.enabled : true,
    model: String(raw.model || TIER_VERIFY_DEFAULTS.model),
    maxTokens: num(raw.maxTokens, TIER_VERIFY_DEFAULTS.maxTokens, 200, 4000),
    temperature: num(raw.temperature, TIER_VERIFY_DEFAULTS.temperature, 0, 1),
    timeoutMs: num(raw.timeoutMs, TIER_VERIFY_DEFAULTS.timeoutMs, 5000, 180000),
    dailyBudget: num(raw.dailyBudget, TIER_VERIFY_DEFAULTS.dailyBudget, 0, 200),
    cooldownHours: num(raw.cooldownHours, TIER_VERIFY_DEFAULTS.cooldownHours, 1, 720),
    minSamples: num(raw.minSamples, TIER_VERIFY_DEFAULTS.minSamples, 1, 50),
    maxSamples: num(raw.maxSamples, TIER_VERIFY_DEFAULTS.maxSamples, 2, 40)
  };
}

const SYSTEM = '你是关系阶梯的质量评审员。只输出一个 JSON 对象，不要解释文字。格式：{"approved":true或false,"reason":"不超过40字","quality":0到10}。判断标准：这段关系是否真的到了更深一级的程度——看是否长期稳定、是否有尊重与真诚、是否只是刷量或反复刷同一句好话。';

function buildPrompt(input = {}) {
  const axes = input.axes || null;
  const samples = Array.isArray(input.samples) ? input.samples : [];
  const lines = [];
  lines.push('当前身份：' + (input.from || '未知'));
  lines.push('目标身份：' + (input.to || '未知'));
  lines.push('综合分：' + (input.score == null ? '未知' : input.score));
  if (axes) {
    lines.push('五轴：信任 ' + (axes.trust == null ? '?' : axes.trust)
      + '｜好感 ' + (axes.affection == null ? '?' : axes.affection)
      + '｜尊重 ' + (axes.respect == null ? '?' : axes.respect)
      + '｜兴奋 ' + (axes.excitement == null ? '?' : axes.excitement)
      + '｜投入 ' + (axes.devotion == null ? '?' : axes.devotion));
  }
  lines.push('最近对话样本：');
  for (const s of samples) lines.push('- ' + s);
  lines.push('问题：这段关系够不够升到目标身份？');
  return lines.join('\n');
}

/** 解析模型输出：只认 JSON；解析不出来就当没结论（→ 不通过）。 */
export function parseTierVerdict(out) {
  const text = typeof out === 'string' ? out : String((out && out.text) || '');
  const a = text.indexOf('{');
  const b = text.lastIndexOf('}');
  if (a < 0 || b <= a) return null;
  try {
    const j = JSON.parse(text.slice(a, b + 1));
    if (!j || typeof j !== 'object') return null;
    return {
      approved: j.approved === true,
      reason: String(j.reason || '').slice(0, 120),
      quality: Number.isFinite(Number(j.quality)) ? Number(j.quality) : null
    };
  } catch { return null; }
}

const todayKey = (ts = Date.now()) => {
  const d = new Date(ts);
  const p = (n) => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
};

export function createTierVerifier({ root, config = {}, log = () => {}, tierStore = null, llm = null } = {}) {
  const cfg = resolveTierVerifyConfig(config);
  const stateDir = path.join(root || '.', 'state');
  const statePath = path.join(stateDir, 'relation-tier-verify-state.json');
  const histPath = path.join(stateDir, 'relation-tier-verify.jsonl');

  function loadState() {
    try {
      if (fs.existsSync(statePath)) {
        const p = JSON.parse(fs.readFileSync(statePath, 'utf8'));
        if (p && typeof p === 'object') {
          if (!p.daily || typeof p.daily !== 'object') p.daily = { date: '', count: 0 };
          if (!p.people || typeof p.people !== 'object') p.people = {};
          return p;
        }
      }
    } catch (error) {
      log('[阶梯验证] 状态读取失败，按空账处理：' + String((error && error.message) || error));
    }
    return { version: 1, daily: { date: '', count: 0 }, people: {} };
  }

  function saveState(state) {
    try {
      fs.mkdirSync(stateDir, { recursive: true });
      fs.writeFileSync(statePath, JSON.stringify(state, null, 2), 'utf8');
    } catch (error) {
      log('[阶梯验证] 状态写入失败：' + String((error && error.message) || error));
    }
  }

  function appendHist(row) {
    try {
      fs.mkdirSync(stateDir, { recursive: true });
      fs.appendFileSync(histPath, JSON.stringify(row) + '\n');
    } catch { /* 历史流水写失败不影响判定 */ }
  }

  async function defaultLLM(prompt) {
    const res = await bailianChat({
      model: cfg.model,
      system: SYSTEM,
      prompt,
      maxTokens: cfg.maxTokens,
      temperature: cfg.temperature,
      timeoutMs: cfg.timeoutMs,
      log
    });
    return res ? res.text : null;
  }

  /**
   * 需要时才验一次。返回 {skipped} 或 {approved, verdict}。
   */
  async function maybeVerify(input = {}) {
    const now = Number(input.now) || Date.now();
    if (!cfg.enabled) return { skipped: 'disabled' };
    const key = String(input.key || '');
    const sender = String(input.sender || '');
    if (!sender) return { skipped: 'no-sender' };
    const id = key + '::' + sender;

    const state = loadState();
    const today = todayKey(now);
    if (state.daily.date !== today) state.daily = { date: today, count: 0 };
    if (state.daily.count >= cfg.dailyBudget) return { skipped: 'daily-budget' };

    const rec = state.people[id] || {};
    if (rec.lastAttemptAt && (now - Number(rec.lastAttemptAt)) < cfg.cooldownHours * 3600_000) {
      return { skipped: 'cooldown' };
    }

    const samples = (Array.isArray(input.samples) ? input.samples : [])
      .map((s) => String(s || '').replace(/\s+/g, ' ').trim())
      .filter(Boolean)
      .slice(-cfg.maxSamples);
    if (samples.length < cfg.minSamples) return { skipped: 'not-enough-samples' };

    state.daily.count = Number(state.daily.count || 0) + 1;
    rec.lastAttemptAt = now;
    rec.attempts = Number(rec.attempts || 0) + 1;
    state.people[id] = rec;
    saveState(state);

    let verdict = null;
    try {
      const prompt = buildPrompt({
        from: input.from, to: input.to, axes: input.axes,
        score: input.score, samples
      });
      const raw = llm ? await llm(prompt) : await defaultLLM(prompt);
      verdict = parseTierVerdict(raw);
    } catch (error) {
      log('[阶梯验证] 模型调用失败：' + String((error && error.message) || error));
    }

    const approved = !!(verdict && verdict.approved);
    if (tierStore && typeof tierStore.markVerified === 'function') {
      try { tierStore.markVerified(key, sender, approved, now); } catch { /* 写账失败不影响判定 */ }
    }
    rec.lastResult = approved ? 'approved' : (verdict ? 'rejected' : 'no-verdict');
    rec.reason = (verdict && verdict.reason) || '';
    rec.lastVerifiedAt = now;
    state.people[id] = rec;
    saveState(state);
    appendHist({
      at: now, key, sender,
      from: input.from || '', to: input.to || '',
      approved, reason: (verdict && verdict.reason) || '',
      quality: (verdict && verdict.quality) != null ? verdict.quality : null,
      samples: samples.length
    });
    log('[阶梯验证] ' + sender + '：' + (input.from || '?') + '→' + (input.to || '?')
      + '，' + (approved ? '通过' : '未通过') + '（' + ((verdict && verdict.reason) || '无结论') + '）');
    return { approved, verdict };
  }

  function snapshot() {
    const state = loadState();
    let recent = [];
    try {
      if (fs.existsSync(histPath)) {
        const lines = fs.readFileSync(histPath, 'utf8').split('\n').filter(Boolean);
        recent = lines.slice(-20).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
      }
    } catch { /* 历史读失败不影响主流程 */ }
    return {
      config: { ...cfg },
      daily: state.daily,
      people: Object.entries(state.people || {}).map(([id, r]) => ({
        id, lastAttemptAt: r.lastAttemptAt || 0, attempts: r.attempts || 0,
        lastResult: r.lastResult || '', reason: r.reason || '', lastVerifiedAt: r.lastVerifiedAt || 0
      })),
      recent
    };
  }

  return { get config() { return { ...cfg }; }, maybeVerify, snapshot, statePath, histPath };
}

export default createTierVerifier;
