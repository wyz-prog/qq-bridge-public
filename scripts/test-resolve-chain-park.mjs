// resolveModelChain 沉尾口径直测：静态名单与台账第三源任一非空都要沉尾。
// 回归点：早退判据若只看静态集，静态集为空但台账有 text-only 档时，台账档会被顶到前排。
import assert from 'node:assert/strict';
import { createResolveModelChain } from '../src/bridge-resolve-model-chain.js';
import { isNoToolTier } from '../src/tier/tier-capability.js';

function build({ staticSet, ledgerSet }) {
  const deps = {
    promoKindOf: () => 'private',
    beforePaidChain: () => null,
    rawChain: () => [
      { provider: 'ok-provider', model: 'ok-model' },
      { provider: 'bad-provider', model: 'ledger-only' },
    ],
    kindCeilingOf: () => Infinity,
    manualPinOf: () => false,
    withPromotion: (base) => base,
    chatNoToolTiers: () => staticSet,
    chatLedgerTextOnly: () => ledgerSet,
    chatEligibleTier: () => true,
  };
  deps.isChatNoToolTier = (p, m) => isNoToolTier(p, m, { staticNoTool: staticSet, ledgerTextOnly: ledgerSet });
  return createResolveModelChain(deps);
}

// ① 静态集空、台账第三源有 text-only 档：台账档必须沉到链尾（修复前早退会漏沉）
{
  const staticSet = new Set();
  const ledgerSet = new Set(['bad-provider/ledger-only']);
  const resolve = build({ staticSet, ledgerSet });
  const chain = resolve('private:x');
  assert.equal(chain[0].provider, 'ok-provider', '台账 text-only 档不能留在前排');
  assert.equal(chain[1].model, 'ledger-only', '台账 text-only 档应沉到链尾');
}

// ② 台账空、静态集有：静态名单档照常沉尾
{
  const staticSet = new Set(['bad-provider/ledger-only']);
  const ledgerSet = new Set();
  const resolve = build({ staticSet, ledgerSet });
  const chain = resolve('private:x');
  assert.equal(chain[0].provider, 'ok-provider', '静态 noTool 档不能留在前排');
  assert.equal(chain[1].model, 'ledger-only', '静态 noTool 档应沉到链尾');
}

// ③ 两源都空：没有 noTool 档，保持原序
{
  const resolve = build({ staticSet: new Set(), ledgerSet: new Set() });
  const chain = resolve('private:x');
  assert.equal(chain[0].provider, 'ok-provider');
  assert.equal(chain[1].model, 'ledger-only');
}

console.log('✓ test-resolve-chain-park：3 条断言通过');
