// 检查项体检的哨兵自检（2026-11-20）
// 进主回归的理由：体检脚本自己也会静默失效（字段名漂移/判据写反）。
// 按经验第 8 条，只有证明「能变红」的检查才配挂进门禁。
import { selftest, metaAssert } from './audit-check-inventory.mjs';

const results = [];
const check = (name, ok) => results.push({ name, pass: !!ok });

const st = selftest();
check('哨兵自检全过', st.ok);
check('哨兵自检确实跑了断言', st.pass >= 20);
check('真实源码元断言过', metaAssert().ok);

const pass = results.filter((r) => r.pass).length;
const fail = results.length - pass;
console.log(`test-check-inventory：${pass} PASS / ${fail} FAIL`);
process.exitCode = fail === 0 ? 0 : 1;
