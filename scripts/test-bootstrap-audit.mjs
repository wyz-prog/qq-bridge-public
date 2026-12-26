/** 主回归入口：跑 bootstrap 成本审计的哨兵自检（只写 tmpdir，不碰真实日志）。 */
import { selftest } from './audit-bootstrap-cost.mjs';

selftest();
