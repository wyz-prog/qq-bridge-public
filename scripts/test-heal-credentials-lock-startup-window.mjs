#!/usr/bin/env node
// heal-credentials-lock 的「启动窗口」判据回归（2026-12-28 根修）。
//
// 为什么必须有这道测试：这个文件的判据曾经自相矛盾 —— 顶部注释写着
// 「只在 pid 活着且锁龄未超 20s 时保留锁，其余一律按残留处理」，但 12-24 加的
// `LIVE_MIN_AGE_MS`（6 分钟）闸排在 20s 判据之后，把 12-17 用事故换来的 20s 窗口
// 整个作废，`STALE_CANDIDATE_MS` 那段快道成了不可达的死代码。后果是 DSH 启动时
// `authentication-token` 等锁 62 秒判 FAILED，所有 /api/* 回 503、她不理人。
//
// 这里用临时目录造锁、用真实长期进程当持有者，端到端跑 `heal --apply`，
// 完全不碰真实的 .credentials.yaml，跑完自清临时目录。
// 跑法：node scripts/test-heal-credentials-lock-startup-window.mjs
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, utimesSync, existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const HEAL = path.join(HERE, 'heal-credentials-lock.mjs');
const HEAL_SRC = readFileSync(HEAL, 'utf8');

let pass = 0;
let total = 0;
const t = (name, fn) => {
    total++;
    try { fn(); console.log(`PASS  ${name}`); pass++; }
    catch (e) { console.log(`FAIL  ${name}: ${e.message}`); process.exitCode = 1; }
};

// 取一个「启动时间远早于 30 秒前」的活进程当持有者。
// 必须避开 `pid-recycled` 判据：进程若比锁新，verdict 会在走到第二证人之前
// 直接判 reclaimable，本次要验的判据就被绕过了，测试会假绿。
// 2026-12-28：不写裸 `tasklist`（走 PATH 换台机器就 ENOENT），对齐 src/dsh/dsh-endpoint.js 的路径解析。
const TASKLIST = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tasklist.exe');

function longLivePid() {
    const r = spawnSync(TASKLIST, ['/FI', 'IMAGENAME eq explorer.exe', '/NH', '/FO', 'CSV'], { encoding: 'utf8', windowsHide: true });
    const m = String(r.stdout || '').match(/"explorer\.exe","(\d+)"/i);
    return m ? Number(m[1]) : null;
}
const HOLDER = longLivePid();

/** 造现场：锁内容=持有者 pid，锁与凭据文件的 mtime 各自指到 N 秒前。 */
function scene({ lockAgeSec, yamlAgeSec }) {
    const dir = mkdtempSync(path.join(tmpdir(), 'heal-cred-'));
    const lock = path.join(dir, '.credentials.yaml.lock');
    const yaml = path.join(dir, '.credentials.yaml');
    const now = Date.now() / 1000;
    writeFileSync(lock, String(HOLDER));
    utimesSync(lock, now - lockAgeSec, now - lockAgeSec);
    writeFileSync(yaml, 'version: 1\nrecords: []\n');
    utimesSync(yaml, now - yamlAgeSec, now - yamlAgeSec);
    // 默认探针固定报「端点正常」：第三证人只有拿到 503 指纹才动手。
    // 不这样做的话，这些用例会去打真实 DSH，结果随机器状态飘（2026-12-28 实测：
    // 锁龄 30s 正好卡在 ENDPOINT_STUCK_MS 边界上，真探针偶尔不快，用例就假红）。
    const probeOk = path.join(dir, 'probe-ok.mjs');
    writeFileSync(probeOk, "process.stdout.write('ready  端点与鉴权都在服务\\n');process.exit(0);\n");
    return { dir, lock, yaml, state: path.join(dir, 'state.json'), log: path.join(dir, 'heal.log'), probeOk };
}

function runHeal(s, extraArgs = ['--apply'], extraEnv = {}) {
    const r = spawnSync(process.execPath, [HEAL, ...extraArgs], {
        encoding: 'utf8',
        windowsHide: true,
        timeout: 60_000,
        env: {
            ...process.env,
            CREDENTIALS_LOCK: s.lock,
            CREDENTIALS_FILE: s.yaml,
            HEAL_STATE: s.state,
            HEAL_LOG: s.log,
            HEAL_API_PROBE: s.probeOk,
            ...extraEnv,
        },
    });
    return { code: r.status, stdout: String(r.stdout || '') };
}

if (!HOLDER) {
    console.log('SKIP  explorer.exe 不在，拿不到「启动很久的活进程」样本');
    process.exitCode = 0;
} else {
    // ① 今晚的真实形态：卡死写入者。锁龄 30s（早过 authentication-token 的 62s 等待），
    //    凭据文件停在 1 小时前（这个持有者一个字节都没写过）。必须清掉。
    t('卡死写入者（锁龄30s+凭据1小时没动）→ 清掉，DSH 才拿得到锁', () => {
        const s = scene({ lockAgeSec: 30, yamlAgeSec: 3600 });
        const r = runHeal(s);
        assert.equal(existsSync(s.lock), false, '锁应被清掉，实际还在');
        assert.equal(r.code, 0, `退出码应为 0，实际 ${r.code}；stdout=${r.stdout.slice(0, 300)}`);
        assert.match(r.stdout, /"healed":true/, 'stdout 应报 healed:true');
    });

    // ② 真活写入者：凭据文件在锁建立之后被写过（1 秒前），说明它真在写盘，
    //    走 12-24 的保守档，6 分钟内不许动 —— 这是防「余额变红」的那一半。
    t('真活写入者（凭据在锁之后被写过）→ 不动，守 6 分钟保守档', () => {
        const s = scene({ lockAgeSec: 30, yamlAgeSec: 1 });
        const r = runHeal(s);
        assert.equal(existsSync(s.lock), true, '锁不该被清');
        assert.equal(r.code, 2, `退出码应 2（活锁不动），实际 ${r.code}`);
        assert.match(r.stdout, /"state":"owner-live"/, 'should stay owner-live');
    });

    // ③ 正常持锁：atomic-write 写这份 yaml 是毫秒级事务，20s 以内一律当正常。
    t('正常持锁（锁龄5s）→ 不动', () => {
        const s = scene({ lockAgeSec: 5, yamlAgeSec: 1 });
        const r = runHeal(s);
        assert.equal(existsSync(s.lock), true, '锁不该被清');
        assert.equal(r.code, 2, `退出码应 2，实际 ${r.code}`);
    });

    // ④ 冷却：同一个 pid 的锁刚被清过，10 分钟内不再清第二次。
    //    这一条是 12-24 事故（pid 41988 被连续 rename 241 次、凭据反而写不进去）的防复发。
    t('冷却期内同 pid 再建锁 → 不动，给写入者重建的机会', () => {
        const s = scene({ lockAgeSec: 30, yamlAgeSec: 3600 });
        const first = runHeal(s);
        assert.equal(first.code, 0, `第一轮应清掉，实际 ${first.code}`);
        // 重建同一把锁，仍用同一个持有者
        const now = Date.now() / 1000;
        writeFileSync(s.lock, String(HOLDER));
        utimesSync(s.lock, now - 30, now - 30);
        utimesSync(s.yaml, now - 3600, now - 3600);
        const second = runHeal(s);
        assert.equal(existsSync(s.lock), true, '冷却期内不该再清');
        assert.equal(second.code, 2, `冷却期退出码应 2，实际 ${second.code}`);
        assert.match(second.stdout, /owner-live-cooldown/, `应落到 cooldown 分支；stdout=${second.stdout.slice(0, 300)}`);
    });

    // ⑤ 启动窗口内冷却必须失效。
    //    现场：2026-12-28 00:40 锁龄 36s→76s 一路 owner-live / owner-live-cooldown 交替，
    //    端点三个全 503。持锁者就是刚启动的 DSH，那时清锁是唯一能救活的手段，
    //    冷却在这里是反向作用。用 HEAL_STARTUP_WINDOW_MS 把窗口放大到 24 小时来模拟
    //    「持锁者刚启动」——explorer 本身跑了几小时，正常判据会当它老，放大后才算 fresh。
    t('持锁者处于启动窗口内 → 冷却失效，仍要清（否则鉴权起不来）', () => {
        const s = scene({ lockAgeSec: 30, yamlAgeSec: 3600 });
        writeFileSync(s.state, JSON.stringify({ healedPid: HOLDER, healedAt: Date.now() }));
        const r = runHeal(s, ['--apply'], { HEAL_STARTUP_WINDOW_MS: '86400000' });
        assert.equal(existsSync(s.lock), false, '启动窗口内应无视冷却清掉，实际还在');
        assert.equal(r.code, 0, `退出码应 0，实际 ${r.code}`);
        assert.match(r.stdout, /"holderFresh":true/, `应标出 holderFresh；stdout=${r.stdout.slice(0, 300)}`);
    });

    // ⑥ 冷却状态不能被 confirmStuck 冲掉。
    //    原 bug 直接覆盖 state.json，把 healedPid/healedAt 丢了，冷却隔一轮失效一次。
    //    这里把 HEAL_LIVE_MIN_AGE_MS 压到 1 秒，逼它真的走到 confirmStuck 那条路径
    //    （否则 age 30s 会在 6 分钟闸那一步就 return、根本不写 sig），
    //    这样同时验到「confirmStuck 写了它自己的 sig/count」和「rememberHealed 的字段还在」——
    //    两个写入者共用一份 state 文件，任一方贪心覆盖这条断言就红。
    t('冷却记账在 confirmStuck 之后仍保留（同一份 state 文件）', () => {
        const s = scene({ lockAgeSec: 30, yamlAgeSec: 1 });
        writeFileSync(s.state, JSON.stringify({ healedPid: HOLDER, healedAt: Date.now() }));
        runHeal(s, ['--apply'], { HEAL_LIVE_MIN_AGE_MS: '1' });
        const st = JSON.parse(readFileSync(s.state, 'utf8'));
        assert.equal(Number(st.healedPid), HOLDER, 'healedPid 被冲掉了');
        assert.ok(Number(st.healedAt) > 0, 'healedAt 被冲掉了');
        assert.ok(st.sig, 'confirmStuck 没真正走到（sig 缺失），这条用例没验到它');
        assert.ok(Number(st.count) >= 1, 'confirmStuck 的 count 缺失');
    });

    // ⑦ 静态防回退：死判据不该再出现。
    //    这两个阈值原本挂在 6 分钟闸后面，从来没被走过；谁把它们加回来就是在重挖这个坑。
    t('死判据 STALE_CANDIDATE_MS / STALE_CONFIRM_SCANS 不再出现在代码里', () => {
        assert.ok(!/const\s+STALE_CANDIDATE_MS/.test(HEAL_SRC), 'STALE_CANDIDATE_MS 又被加回来了');
        assert.ok(!/const\s+STALE_CONFIRM_SCANS/.test(HEAL_SRC), 'STALE_CONFIRM_SCANS 又被加回来了');
    });

    // ⑧ 静态防回退：第二证人必须排在 6 分钟闸之前。
    //    判据顺序是这次根修的全部内容；顺序一换，启动窗口立刻又漏掉。
    t('判据顺序：第二证人写在 LIVE_MIN_AGE_MS 之前', () => {
        const iWrote = HEAL_SRC.indexOf('wroteAfterLock');
        const iLive = HEAL_SRC.indexOf('ageMs <= LIVE_MIN_AGE_MS');
        assert.ok(iWrote > 0, '找不到 wroteAfterLock');
        assert.ok(iLive > 0, '找不到 LIVE_MIN_AGE_MS 判据');
        assert.ok(iWrote < iLive, '第二证人被排到了 6 分钟闸后面，启动窗口又会被漏掉');
    });

    // ⑨ 第三证人：端点报「鉴权钩子没注册」时，写完凭据忘释放的锁也必须清。
    //    现场（2026-12-28 一天三次）：lock 与 yaml 同一时刻写（写完不释放），
    //    此后 /api/* 全 503；上面第二证人只看「yaml 比锁新」就放行 6 分钟，
    //    而这 6 分钟里桥接一直 dshReady=False、她不理人。
    //    用 HEAL_API_PROBE 注入一个只会打印 503 指纹的假探针，不依赖真 DSH。
    t('端点 503 + 锁龄 60s（凭据同时刻写过）→ 也清掉（第三证人）', () => {
        const s = scene({ lockAgeSec: 60, yamlAgeSec: 60 });
        const fake = path.join(s.dir, 'fake-probe-503.mjs');
        writeFileSync(fake, "process.stdout.write('not-ready  503 authentication unavailable —— 宿主鉴权钩子没注册\\n');process.exit(1);\n");
        const r = runHeal(s, ['--apply'], { HEAL_API_PROBE: fake });
        assert.equal(existsSync(s.lock), false, '端点 503 时应清掉，实际还在');
        assert.equal(r.code, 0, `退出码应 0，实际 ${r.code}；stdout=${r.stdout.slice(0, 300)}`);
        assert.match(r.stdout, /owner-live-endpoint-down/, `应落到第三证人分支；stdout=${r.stdout.slice(0, 300)}`);
    });

    // ⑩ 反例：同样的锁与凭据时刻，但端点能用 → 不许动（保守档继续有效）。
    //    没有这条，第三证人会把「正常写完还没释放锁」的毫秒级窗口也当成卡死。
    t('端点正常 + 同场景 → 不动（保守档不被第三证人越权）', () => {
        const s = scene({ lockAgeSec: 60, yamlAgeSec: 60 });
        const fake = path.join(s.dir, 'fake-probe-ok.mjs');
        writeFileSync(fake, "process.stdout.write('ready  端点与鉴权都在服务\\n');process.exit(0);\n");
        const r = runHeal(s, ['--apply'], { HEAL_API_PROBE: fake });
        assert.equal(existsSync(s.lock), true, '端点正常时不该清锁');
        assert.equal(r.code, 2, `退出码应 2（活锁不动），实际 ${r.code}`);
        assert.match(r.stdout, /"state":"owner-live"/, `应留在 owner-live；stdout=${r.stdout.slice(0, 300)}`);
    });

    // ⑪ 静态防回退：第三证人必须排在 6 分钟闸之前，否则永远走不到。
    t('判据顺序：第三证人写在 LIVE_MIN_AGE_MS 之前', () => {
        const iEndpoint = HEAL_SRC.indexOf('endpointSaysAuthDown()');
        const iLive = HEAL_SRC.indexOf('ageMs <= LIVE_MIN_AGE_MS');
        assert.ok(iEndpoint > 0, '找不到第三证人调用');
        assert.ok(iLive > 0, '找不到 LIVE_MIN_AGE_MS 判据');
        assert.ok(iEndpoint < iLive, '第三证人被排到了 6 分钟闸后面，等于没有');
    });

    // ⑫ 现网真实形态（2026-12-28 14:23 实测）：持锁者反复重建锁却不释放，
    //    锁 mtime 一路刷新、yaml 停在 147 秒前 ⇒ wroteAfterLock=false，
    //    原来会落 !wroteAfterLock 分支并**被 10 分钟冷却拦住不动**（现场 healedAgo=293s<600s），
    //    于是 DSH 一直 503。第三证人必须不受冷却约束。
    t('锁比凭据新（反复重建锁）+ 端点 503 + 冷却期内 → 仍要清', () => {
        const s = scene({ lockAgeSec: 40, yamlAgeSec: 190 });
        const fake = path.join(s.dir, 'fake-probe-503b.mjs');
        writeFileSync(fake, "process.stdout.write('not-ready  503 authentication unavailable\\n');process.exit(1);\n");
        // 造「5 分钟前刚清过同一个 pid」的冷静期
        writeFileSync(s.state, JSON.stringify({ healedPid: HOLDER, healedAt: Date.now() - 293_000 }));
        const r = runHeal(s, ['--apply'], { HEAL_API_PROBE: fake });
        assert.equal(existsSync(s.lock), false, '端点 503 时冷却不该拦住清锁，实际还在');
        assert.equal(r.code, 0, `退出码应 0，实际 ${r.code}；stdout=${r.stdout.slice(0, 300)}`);
        assert.match(r.stdout, /owner-live-endpoint-down/, `应被第三证人接走；stdout=${r.stdout.slice(0, 300)}`);
    });

    console.log(`--- ${pass}/${total} 通过 ---`);
}
