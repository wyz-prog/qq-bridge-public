// test-vision-picker.mjs —— 第 75 刀：createVisionPicker 直测
// 覆盖：目录自证 / 未验证孪生 / noToolTiers / 已在孪生上 / 正常换档 / 不需要看图 / inherit。
import { createVisionPicker } from '../src/bridge-vision-picker.js';

let n = 0;
const okA = async (cond, msg) => { n++; if (!cond) { console.error('✗ ' + msg); process.exit(1); } };

const TWINS = ['our-free-model-vision/kilo-auto/free', 'qoder-vision/qfmodel'];
const WRAPPER = { suffix: '-vision' };

const makeDeps = (over = {}) => {
  const logs = [];
  const deps = {
    catalogTierCanSeeImages: () => false,
    pickVisionTier: () => null,
    logThrottled: (tag, ms, msg) => logs.push(['throttle', tag, msg]),
    log: (msg) => logs.push(['log', msg]),
    VISION_PROVEN_TWINS: TWINS,
    VISION_WRAPPER: WRAPPER,
    ...over,
  };
  return { deps, logs };
};

const P = { provider: 'zhipu', model: 'glm-5' };

// 1. 目录自证：原样返回，不换档
{
  const { deps, logs } = makeDeps({ catalogTierCanSeeImages: () => true });
  const f = createVisionPicker(deps);
  const r = f({ needVision: true, picked: P, key: 'k', cfg: {} });
  await okA(r === P, '目录自证：原对象返回');
  await okA(logs.some((l) => l[0] === 'throttle' && l[1].includes('catalog-self')), '目录自证：写说明日志');
}

// 2. 未验证孪生：不换档
{
  const { deps, logs } = makeDeps({ pickVisionTier: () => ({ via: 'zhipu-vision', model: 'glm-4-flash', provider: 'zhipu' }) });
  const f = createVisionPicker(deps);
  const r = f({ needVision: true, picked: P, key: 'k', cfg: {} });
  await okA(r === P, '未验证孪生：不换档');
  await okA(logs.some((l) => l[1].includes('skip-unproven')), '未验证孪生：写日志');
}

// 3. 实测孪生但在 noToolTiers 里：不换档
{
  const { deps, logs } = makeDeps({
    pickVisionTier: () => ({ via: 'direct', model: 'kilo-auto', provider: 'our-free-model' }),
    catalogTierCanSeeImages: () => false,
  });
  const f = createVisionPicker(deps);
  const r = f({ needVision: true, picked: P, key: 'k', cfg: { dsh: { noToolTiers: ['our-free-model/kilo-auto'] } } });
  await okA(r === P, 'noToolTiers：不换档');
  await okA(logs.some((l) => l[1].includes('skip-notool')), 'noToolTiers：写日志');
}

// 4. 已在本档的识图孪生上：不重复换
{
  const { deps } = makeDeps({ pickVisionTier: () => ({ via: 'our-free-model-vision', model: 'kilo-auto/free', provider: 'our-free-model', effort: 'high' }) });
  const f = createVisionPicker(deps);
  const p = { provider: 'our-free-model-vision', model: 'kilo-auto/free' };
  const r = f({ needVision: true, picked: p, key: 'k', cfg: {} });
  await okA(r === p, '已在孪生上：不换');
}

// 5. 正常换档：返回新对象且带 effort
{
  const { deps, logs } = makeDeps({ pickVisionTier: () => ({ via: 'direct', model: 'qfmodel', provider: 'qoder', effort: 'medium' }) });
  const f = createVisionPicker(deps);
  const r = f({ needVision: true, picked: P, key: 'k', cfg: {} });
  await okA(r !== P && r.provider === 'qoder' && r.model === 'qfmodel' && r.effort === 'medium', '正常换档：新对象带 effort');
  await okA(logs.some((l) => l[0] === 'log' && l[1].includes('本轮改用')), '正常换档：写日志');
}

// 6. 不需要看图：原样返回
{
  const { deps, logs } = makeDeps({ pickVisionTier: () => { throw new Error('不该被调'); } });
  const f = createVisionPicker(deps);
  const r = f({ needVision: false, picked: P, key: 'k', cfg: {} });
  await okA(r === P && logs.length === 0, '不需要看图：直接返回，不计算');
}

// 7. inherit 档：原样返回
{
  const { deps } = makeDeps();
  const f = createVisionPicker(deps);
  const p = { provider: 'x', model: 'y', inherit: true };
  const r = f({ needVision: true, picked: p, key: 'k', cfg: {} });
  await okA(r === p, 'inherit：原样返回');
}

// 8. picked 为空：原样返回
{
  const { deps } = makeDeps();
  const f = createVisionPicker(deps);
  const r = f({ needVision: true, picked: null, key: 'k', cfg: {} });
  await okA(r === null, 'picked 空：返回 null');
}

// 9. pickVisionTier 返回 null：不换档
{
  const { deps } = makeDeps({ pickVisionTier: () => null });
  const f = createVisionPicker(deps);
  const r = f({ needVision: true, picked: P, key: 'k', cfg: {} });
  await okA(r === P, 'vt 为 null：不换档');
}

// 10. 实测孪生（非直接 direct）：允许换
{
  const { deps } = makeDeps({ pickVisionTier: () => ({ via: 'qoder-vision', model: 'qfmodel', provider: 'qoder', effort: 'low' }) });
  const f = createVisionPicker(deps);
  const r = f({ needVision: true, picked: P, key: 'k', cfg: {} });
  await okA(r !== P && r.provider === 'qoder', '实测孪生：允许换档');
}

// 11. 同一 provider/model：不换
{
  const { deps } = makeDeps({ pickVisionTier: () => ({ via: 'direct', model: 'glm-5', provider: 'zhipu' }) });
  const f = createVisionPicker(deps);
  const r = f({ needVision: true, picked: P, key: 'k', cfg: {} });
  await okA(r === P, '同档：不换');
}

console.log(`✓ ${n} 条断言全部通过`);