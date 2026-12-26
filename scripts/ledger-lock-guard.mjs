// 账本锁守卫：每次运行先确保锁补丁在位（DSH 升级会覆盖），再清一次可证的失效锁。
// 由计划任务 DSH-LedgerLockHeal 每 10 分钟调用。
import { execFileSync } from 'node:child_process'
import { appendFileSync, mkdirSync } from 'node:fs'

const LOG = 'D:/agent-data/.dsh/logs/ledger-lock-guard.log'
const stamp = () => new Date().toISOString()
const log = line => {
  try { mkdirSync('D:/agent-data/.dsh/logs', { recursive: true }); appendFileSync(LOG, `[${stamp()}] ${line}\n`) } catch {}
}

const run = (script, args = []) => {
  try {
    const out = execFileSync(process.execPath, [script, ...args], { encoding: 'utf8', windowsHide: true })
    return { ok: true, out: out.trim() }
  } catch (error) {
    return { ok: false, out: String((error.stdout || '') + (error.stderr || error.message)).trim() }
  }
}

const patch = run('D:/qq-bridge/scripts/patch-cost-meter-lock.mjs')
log(`patch ${patch.ok ? 'ok' : 'FAIL'} ${patch.out.replace(/\n/g, ' | ')}`)

const heal = run('D:/qq-bridge/scripts/heal-ledger-lock.mjs', ['--apply'])
log(`heal ${heal.ok ? 'ok' : 'exit-nonzero'} ${heal.out.replace(/\n/g, ' | ')}`)