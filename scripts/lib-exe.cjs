// CJS 版：给 src/*.js 用（bridge.js 等是 CommonJS）
const fs = require('fs');

const SYS32 = `${process.env.SystemRoot || 'C:\\Windows'}\\System32\\`;
const DIRS = [SYS32, `${SYS32}WindowsPowerShell\\v1.0\\`];

function EXE(name) {
  const file = /\.exe$/i.test(name) ? name : `${name}.exe`;
  for (const dir of DIRS) {
    try { if (fs.existsSync(dir + file)) return dir + file; } catch {}
  }
  return name;
}

const CHILD_ENV = { ...process.env, PATH: `${SYS32};${process.env.PATH || ''}` };

module.exports = { EXE, CHILD_ENV, SYS32_DIR: SYS32 };
