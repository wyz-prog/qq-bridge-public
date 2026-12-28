// 搬家闸：一个模块搬到新路径，旧路径必须同笔删掉——否则 git 里新旧两套同名模块共存，
// import 走哪份取决于路径，而本地看不出问题（工作区文件早被物理删掉了）。
//
// 2026-12-28 现场：fde48e19 把 life-recap 搬进 src/lib，commit-own 走隔离索引、只提交批次清单
//   files 里列出的文件，于是旧路径的删除被丢掉；同期别人搬 credentials 也是同样的半边。
//   后果是干净检出上 check-placement 报 2 个新平铺文件，ci-sync 连续拒推镜像好几天。
//   本地跑 check-all 全绿，因为本地文件是真删过的——这类「只加不减」只有比 git 才看得见。
//
// 判据用 blob hash 相等：内容一模一样的同名代码文件，就是搬家的另一半被丢了。
// 故意并存的同名文件（如 preset 树里多份 qq-tool-restrict.mjs）内容不同，不会误报；
// 真要放行内容完全相同的复制品，走 docs/rename-leftover-allow.json 白名单。
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const EXTS = ['.js', '.mjs', '.cjs']
const ALLOW_FILE = path.join(ROOT, 'docs', 'rename-leftover-allow.json')

/** 纯判据，便于自测：staged/headBlobs 都是 Map<path, blobHash>。
 *
 * 只认「新路径的某个上级目录 + 同名」这种搬家形态（src/lib/a.js ←→ src/a.js）。
 * 光看同名同内容会误报：preset 树里 qq-tool-restrict.mjs 本来就有 4 份内容一致的副本
 * （每个会话一份，故意的），它们不在彼此的祖先目录下，不该拦。
 */
export function findLeftoverCopies({ staged, deleted, headBlobs, exts = EXTS }) {
  const out = []
  for (const [p, h] of staged) {
    if (!exts.some((e) => p.endsWith(e))) continue
    if (deleted.has(p)) continue
    const base = p.split('/').pop()
    const dirs = p.split('/').slice(0, -1)
    const ancestors = new Set()
    for (let i = dirs.length; i > 0; i -= 1) ancestors.add(dirs.slice(0, i).join('/'))
    for (const [q, hq] of headBlobs) {
      if (q === p || deleted.has(q)) continue
      if (q.split('/').pop() !== base) continue
      if (hq !== h) continue
      const qDir = q.split('/').slice(0, -1).join('/')
      if (!ancestors.has(qDir)) continue
      out.push({ added: p, leftover: q })
    }
  }
  return out
}

/** 白名单过滤也做成纯函数，便于钉住「登记的放行、没登记的不放行」。 */
export function applyAllow(hits, allow = []) {
  const set = new Set(allow)
  return hits.filter((h) => !set.has(`${h.added}|${h.leftover}`))
}

function git(args) {
  return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' })
}

function readStaged() {
  const staged = new Map()
  const deleted = new Set()
  // --no-renames 让 rename 展开成 D + A 两行，删除集才拿得到旧路径；-z 避免中文路径被转义。
  const status = git(['diff', '--cached', '--name-status', '--no-renames', '-z'])
  const parts = status.split('\0').filter(Boolean)
  for (let i = 0; i < parts.length; i += 2) {
    const kind = parts[i]
    const p = parts[i + 1]
    if (!p) continue
    if (kind.startsWith('D')) deleted.add(p)
  }
  // 新增/修改文件的暂存 blob hash
  const ls = git(['ls-files', '-s', '-z'])
  for (const rec of ls.split('\0').filter(Boolean)) {
    const m = /^\d+ ([0-9a-f]+) \d+\t(.+)$/.exec(rec)
    if (!m) continue
    staged.set(m[2].replace(/\\/g, '/'), m[1])
  }
  return { staged, deleted }
}

function readHeadBlobs() {
  const map = new Map()
  // 必须带 -z：不带的话 git 会把非 ASCII 路径按 C 风格转义（"\346\226\207..."），
  // 与 readStaged（ls-files -s -z，真实路径）的 basename 永不相等，闸会在中文路径下静默放行
  // （2026-12-28 审查指出）。
  for (const rec of git(['ls-tree', '-r', '-z', 'HEAD']).split('\0').filter(Boolean)) {
    const m = /^\d+ blob ([0-9a-f]+)\t(.+)$/.exec(rec)
    if (m) map.set(m[2], m[1])
  }
  return map
}

const argv = process.argv.slice(2)

if (argv.includes('--self-test')) {
  const cases = [
    {
      name: '搬家只加新的、旧的没删 → 必须报',
      input: { staged: new Map([['src/lib/a.js', 'h1']]), deleted: new Set(), headBlobs: new Map([['src/a.js', 'h1']]) },
      want: 1,
    },
    {
      name: '搬家两头都在（旧的同笔删了）→ 不该报',
      input: { staged: new Map([['src/lib/a.js', 'h1']]), deleted: new Set(['src/a.js']), headBlobs: new Map([['src/a.js', 'h1']]) },
      want: 0,
    },
    {
      name: '同名但内容不同 → 不该报',
      input: { staged: new Map([['src/lib/a.js', 'h2']]), deleted: new Set(), headBlobs: new Map([['src/a.js', 'h1']]) },
      want: 0,
    },
    {
      name: '内容相同但名字不同 → 不该报',
      input: { staged: new Map([['src/lib/b.js', 'h1']]), deleted: new Set(), headBlobs: new Map([['src/a.js', 'h1']]) },
      want: 0,
    },
    {
      name: '非代码文件（md）不参与判定',
      input: { staged: new Map([['docs/a.md', 'h1']]), deleted: new Set(), headBlobs: new Map([['a.md', 'h1']]) },
      want: 0,
    },
    {
      name: '同名同内容但不在祖先目录（preset 树故意多份副本）→ 不该报',
      input: { staged: new Map([['dsh/qq-chat-v2/prune.mjs', 'h1']]), deleted: new Set(), headBlobs: new Map([['dsh/qq-chat/prune.mjs', 'h1']]) },
      want: 0,
    },
    {
      name: '搬进更深的子目录、旧的还没删 → 必须报',
      input: { staged: new Map([['src/identity/identity-anchor.mjs', 'h1']]), deleted: new Set(), headBlobs: new Map([['src/identity-anchor.mjs', 'h1']]) },
      want: 1,
    },
    {
      name: '非 ASCII 路径（中文目录）同形态搬家 → 必须报',
      input: { staged: new Map([['src/lib/生活摘要.js', 'h1']]), deleted: new Set(), headBlobs: new Map([['src/生活摘要.js', 'h1']]) },
      want: 1,
    },
  ]
  let bad = 0
  for (const c of cases) {
    const got = findLeftoverCopies({ ...c.input, exts: EXTS }).length
    if (got !== c.want) { bad += 1; console.log(`  ✗ ${c.name}：期望 ${c.want} 实际 ${got}`) }
  }
  // 白名单：登记的放行、没登记的不放行（两条都必须对，否则白名单要么形同虚设要么吞掉真问题）
  const allowHits = [{ added: 'src/lib/a.js', leftover: 'src/a.js' }, { added: 'src/lib/b.js', leftover: 'src/b.js' }]
  const allowCases = [
    ['登记的那一对放行', applyAllow(allowHits, ['src/lib/a.js|src/a.js']).length, 1],
    ['没登记的那一对仍拦', applyAllow(allowHits, []).length, 2],
    ['路径写反了不算命中', applyAllow(allowHits, ['src/a.js|src/lib/a.js']).length, 2],
  ]
  for (const [name, got, want] of allowCases) {
    if (got !== want) { bad += 1; console.log(`  ✗ 白名单 ${name}：期望 ${want} 实际 ${got}`) }
  }
  const total = cases.length + allowCases.length
  console.log(bad ? `✗ 搬家判据 ${bad} 条不符` : `✓ 搬家判据 ${total}/${total} 全过`)
  process.exit(bad ? 1 : 0)
}

let allow = []
try {
  allow = JSON.parse(fs.readFileSync(ALLOW_FILE, 'utf8')).allow ?? []
} catch { /* 没白名单文件就是空 */ }

const { staged, deleted } = readStaged()
if (staged.size === 0) {
  console.log('[rename-leftover] 暂存区没有改动，跳过')
  process.exit(0)
}
const headBlobs = readHeadBlobs()
const hits = applyAllow(findLeftoverCopies({ staged, deleted, headBlobs }), allow)

if (hits.length === 0) {
  console.log('[rename-leftover] ✓ 没有「搬了新的、留着旧的」')
  process.exit(0)
}
console.log(`[rename-leftover] ✗ ${hits.length} 处搬家只做了半边（新路径进了库、旧路径还在 HEAD 里，内容完全一致）：`)
for (const h of hits) console.log(`    ${h.added}  ←→  ${h.leftover}（旧路径未删）`)
console.log('  删掉旧路径同笔提交；确实要并存内容相同的副本，写进 docs/rename-leftover-allow.json')
process.exit(1)