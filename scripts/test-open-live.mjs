// 真开判据（2026-12-10）：锁住「开关真打开后，P1/P2 走真跑分支」的调用链。
// 不依赖网络/Python：draw/sing 用注入的假能力验证分支被触发，不真烧 GPU/token。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createCreativeExecutors, planCreative, recordCreative, patchCreativeTarget, sniffImageFormat, creativeGate, creativeActions, creativeTheme } from '../src/autonomous/autonomous-creative-lib.js';
import { resolveIntentConfig } from '../src/autonomous/autonomous-intent-lib.js';
import { drainGate } from '../src/autonomous/autonomous-outbox-lib.js';
import { resolvePolicyConfig } from '../src/autonomous/autonomous-policy-lib.js';

const cfg = JSON.parse(fs.readFileSync(new URL('../config.json', import.meta.url), 'utf8'));
let pass = 0, fail = 0;
function check(name, fn) {
  try { fn(); console.log('  OK   ' + name); pass++; }
  catch (e) { console.log('  FAIL ' + name + ' :: ' + e.message); fail++; }
}

check('config.outbox 真开（enabled && !sandbox）', () => {
  assert.equal(cfg.autonomous.outbox.enabled, true);
  assert.equal(cfg.autonomous.outbox.sandbox, false);
  assert.ok(cfg.autonomous.outbox.allowedTargets.length > 0);
});
check('config.creative 真开（enabled && !dryRun）', () => {
  assert.equal(cfg.autonomous.creative.enabled, true);
  assert.equal(cfg.autonomous.creative.dryRun, false);
});
check('outbox drainGate 在真实config下放行', () => {
  // 2026-12-16：原来用 Date.now() 判「放行」，晚间跑必然撞 quiet-hour → 假红。
  // 这条判的是**配置口径**，不该被判成"时钟恰好落在夜里"：钉一个本地 15:00，
  // 并用空账本 root（真实 outbox 的 daily-limit / min-gap 是运行态，不该由测配置来承担）。
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'a2-drain-'));
  const at = new Date(); at.setHours(15, 0, 0, 0);
  try { assert.equal(drainGate({ root, cfg, at: at.getTime() }).reason, 'ok'); }
  finally { try { fs.rmSync(root, { recursive: true, force: true }); } catch { /* ignore */ } }
});
check('creativeGate 在真实config下放行', () => {
  assert.equal(creativeGate({ root: '.', cfg }).reason, 'ok');
});
check('creativeActions 含 draw+sing', () => {
  const a = creativeActions(cfg);
  assert.ok(a.includes('draw') && a.includes('sing'), a.join(','));
});
check('intent 池含 draw+sing（进决策池）', () => {
  const q = resolveIntentConfig(cfg).quietActions;
  assert.ok(q.includes('draw') && q.includes('sing'), q.join(','));
});
check('policy 白名单含 draw+sing', () => {
  const a = resolvePolicyConfig(cfg).allowedActions;
  assert.ok(a.includes('draw') && a.includes('sing'), a.join(','));
});
check('a2-exec 把路由生成器注入 creative（agnes→modelscope→zhipu 降级，不走 pollinations）', () => {
  const src = fs.readFileSync(new URL('../src/autonomous/autonomous-a2-exec-lib.js', import.meta.url), 'utf8');
  const codeLines = src.split('\n').filter((l) => !/^\s*\/\//.test(l)); // 排除整行注释，反向注释掉必须判红
  const code = codeLines.join('\n');
  assert.match(code, /imageGenImpl:\s*routedGen/, 'a2-exec 必须把路由 imageGenImpl 接上（非注释）');
  assert.match(code, /generateAgnesImage\(\{/, '必须调用本机 Agnes lib');
  assert.match(code, /generateMSImage\(\{/, '必须调用 ModelScope lib');
  assert.match(code, /generateZhipuImage\(\{/, '必须调用智谱 CogView lib');
  assert.match(code, /planRoute\(cfg/, '必须走 provider 路由');
  assert.ok(!/image\.pollinations\.ai/.test(code), 'a2-exec 不该再引用 pollinations URL');
});
check('draw 真跑计划带 Agnes 端点锚点（不再 pollinations）', () => {
  const p = planCreative({ action: 'draw', theme: { text: '窗台看雨的猫' }, cfg, root: '.' });
  assert.equal(p.ok, true);
  assert.equal(p.dryRun, false);
  assert.match(p.requestUrl, /^https:\/\/api\.agnes-ai\.cn\/v1$/);
  assert.ok(!/pollinations/.test(p.requestUrl));
});
check('sing 真跑计划从真实歌库选曲目', () => {
  const p = planCreative({ action: 'sing', cfg, root: '.' });
  assert.equal(p.ok, true);
  assert.equal(p.dryRun, false);
  assert.ok(p.song && p.song.length > 0, '曲目不应为空');
});
check('creativeTheme 无源诚实留空（不编造）', () => {
  const t = creativeTheme({ root: os.tmpdir(), cfg, fsImpl: fs });
  // 有源返回 text，无源返回 null——两者都可接受，只要不抛、不编造固定串
  assert.ok(t === null || typeof t.text === 'string');
});

// 真跑分支：注入假 Agnes 生成器 / 假 fetch / 假 runCmd，验证 dryRun=false 时确实调用能力、写真产出
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-open-live-'));
let fetchCalls = 0, genCalls = 0, cmdCalls = 0, cmdArgs = null, genPrompt = null;
const fakeFetch = async (url) => {
  fetchCalls++;
  return { ok: true, arrayBuffer: async () => Buffer.from('PNGDATA-FALLBACK') };
};
const fakeImageGen = async (prompt) => {
  genCalls++; genPrompt = prompt;
  assert.ok(!/pollinations/.test(prompt));
  return { buffer: Buffer.from('PNGDATA'), meta: { model: 'agnes-image-2.5-flash', size: '1K' } };
};
const fakeRunCmd = async (script, args) => {
  cmdCalls++; cmdArgs = args;
  assert.match(script, /sing_on_demand\.py$/);
  // 2026-12-16：sing 侧加了「跑完必须真有音频产出」的护栏（防脚本静默失败被记成功），
  // 假 runner 若只回 'ok' 就会触发这条护栏——按真实契约在 --out-dir 里伪造一件产物。
  const outDir = args[args.indexOf('--out-dir') + 1];
  if (outDir) {
    fs.mkdirSync(outDir, { recursive: true });
    fs.writeFileSync(path.join(outDir, 'fake.wav'), Buffer.from('RIFFDATA'));
  }
  return 'ok';
};
const ex = createCreativeExecutors({ cfg, root: tmp, playground: 'playground', fetchImpl: fakeFetch, imageGenImpl: fakeImageGen, runCmd: fakeRunCmd, fsImpl: fs });

await (async () => {
  const r1 = await ex.draw({ intent: { content: '窗台看雨的猫', target: path.join(tmp, 'playground', 'draw-1.png') }, at: 1 });
  check('draw 真跑：Agnes 生成器被调用 + 写真 png + dryRun=false', () => {
    assert.equal(genCalls, 1);
    assert.equal(fetchCalls, 0, '主路径不该走 GET 兼容回退');
    assert.equal(genPrompt, '窗台看雨的猫');
    assert.equal(r1.meta.dryRun, false);
    assert.equal(r1.meta.model, 'agnes-image-2.5-flash');
    assert.ok(fs.existsSync(r1.target));
    assert.equal(fs.readFileSync(r1.target, 'utf8'), 'PNGDATA');
  });
  // 兼容回退：只注入 fetchImpl 时仍走老 GET 路径，不真依赖 pollinations，只是不破既有调用方。
  const exFallback = createCreativeExecutors({ cfg, root: tmp, playground: 'playground', fetchImpl: fakeFetch, fsImpl: fs });
  const rFallback = await exFallback.draw({ intent: { content: '回退猫', target: path.join(tmp, 'playground', 'draw-fb.png') }, at: 3 });
  check('draw 兼容回退：无 imageGenImpl 时走 fetchImpl', () => {
    assert.equal(fetchCalls, 1);
    assert.equal(fs.readFileSync(rFallback.target, 'utf8'), 'PNGDATA-FALLBACK');
  });
  const r2 = await ex.sing({ intent: { song: '稻香', target: path.join(tmp, 'playground', 'sing-1.md') }, at: 2 });
  check('sing 真跑：runCmd 被调用 + 参数用 --song + dryRun=false', () => {
    assert.equal(cmdCalls, 1);
    assert.equal(r2.meta.dryRun, false);
    assert.deepEqual(cmdArgs.slice(0, 2), ['--song', '稻香']);
  });
  check('sing 参数不含旧的错误 --title', () => {
    assert.ok(!cmdArgs.includes('--title'), '不应再用 --title');
  });

  // 扩展名按真实字节修正：智谱 JPEG → .jpg，Agnes/魔搭 PNG → .png；账本路径同步。
  const jpegBytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);
  const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]);
  const exJpeg = createCreativeExecutors({
    cfg, root: tmp, playground: 'playground', fsImpl: fs,
    imageGenImpl: async () => ({ buffer: jpegBytes, meta: { format: 'jpeg', model: 'cogview-3-flash' } })
  });
  const rJpeg = await exJpeg.draw({ intent: { content: '智谱猫', target: path.join(tmp, 'playground', 'draw-jpeg.png') }, at: 7 });
  const exPng = createCreativeExecutors({
    cfg, root: tmp, playground: 'playground', fsImpl: fs,
    imageGenImpl: async () => ({ buffer: pngBytes, meta: { format: 'png' } })
  });
  const rPng = await exPng.draw({ intent: { content: 'agnes猫', target: path.join(tmp, 'playground', 'draw-png.png') }, at: 8 });
  const dryCfg = { ...cfg, autonomous: { ...cfg.autonomous, creative: { ...cfg.autonomous.creative, dryRun: true } } };
  const exDry = createCreativeExecutors({ cfg: dryCfg, root: tmp, playground: 'playground', fsImpl: fs, imageGenImpl: async () => ({ buffer: jpegBytes, meta: {} }) });
  const rDry = await exDry.draw({ intent: { content: '草稿', target: path.join(tmp, 'playground', 'draw-dry.jpg') }, at: 11 });

  check('sniffImageFormat 按 magic bytes 识别 jpeg/png/未知', () => {
    assert.equal(sniffImageFormat(jpegBytes), 'jpg');
    assert.equal(sniffImageFormat(pngBytes), 'png');
    assert.equal(sniffImageFormat(Buffer.from('PNGDATA')), null);
  });
  check('JPEG 产出落 .jpg 且不留 .png 残留文件', () => {
    assert.match(rJpeg.target, /draw-jpeg\.jpg$/);
    assert.equal(rJpeg.meta.format, 'jpg');
    assert.ok(fs.existsSync(rJpeg.target));
    assert.ok(!fs.existsSync(path.join(tmp, 'playground', 'draw-jpeg.png')));
  });
  check('PNG 产出仍落 .png（既有行为不变）', () => {
    assert.match(rPng.target, /draw-png\.png$/);
    assert.equal(rPng.meta.format, 'png');
  });
  check('dryRun 委托单对 .jpg 目标也写 .md', () => {
    assert.match(rDry.target, /draw-dry\.md$/);
  });
  check('patchCreativeTarget 按 at 修订账本 target', () => {
    const ledgerCfg = { autonomous: { creative: { file: 'state/autonomous/open-live-test-ledger.json' } } };
    recordCreative({ root: tmp, cfg: ledgerCfg, plan: { action: 'draw', target: path.join(tmp, 'draw-9.png'), dryRun: false }, at: 9, fsImpl: fs });
    const patched = patchCreativeTarget({ root: tmp, cfg: ledgerCfg, target: path.join(tmp, 'draw-9.jpg'), at: 9, fsImpl: fs });
    assert.equal(patched.ok, true);
    const items = JSON.parse(fs.readFileSync(path.join(tmp, 'state/autonomous/open-live-test-ledger.json'), 'utf8')).items;
    assert.equal(items[items.length - 1].target, path.join(tmp, 'draw-9.jpg'));
  });

  console.log(`\n结果 ${pass}/${pass + fail} 通过` + (fail ? `（${fail} 失败）` : ''));
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* ignore */ }
  process.exit(fail ? 1 : 0);
})();
