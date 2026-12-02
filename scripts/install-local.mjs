#!/usr/bin/env node
import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO_ROOT = fs.realpathSync(fileURLToPath(new URL('../', import.meta.url)))
const argv = process.argv.slice(2)

if (argv.includes('--help') || argv.includes('-h')) {
  console.log('Usage: node scripts/install-local.mjs [--dest <dir>] [--no-stickers] [--validate]')
  process.exit(0)
}

let dest = path.join(os.homedir(), '.gemini', 'config', 'plugins', 'bili-whale')
const di = argv.indexOf('--dest')
if (di >= 0) {
  if (!argv[di + 1]) throw new Error('--dest requires a directory path')
  dest = path.resolve(argv[di + 1])
}
const noStickers = argv.includes('--no-stickers')
const validate = argv.includes('--validate')

if (!fs.existsSync(path.join(REPO_ROOT, 'package.json')) || !fs.existsSync(path.join(REPO_ROOT, 'plugin.json'))) {
  throw new Error(`Invalid plugin source root: ${REPO_ROOT}`)
}

// Safety: remove legacy Windows NTFS Junction without touching source repository files.
try {
  const st = fs.lstatSync(dest)
  if (st.isSymbolicLink()) {
    if (process.platform === 'win32') {
      execFileSync('cmd.exe', ['/d', '/s', '/c', 'rmdir', dest], { windowsHide: true })
    } else {
      fs.unlinkSync(dest)
    }
  }
} catch (err) {
  if (err?.code !== 'ENOENT') throw err
}

fs.mkdirSync(dest, { recursive: true })

const entries = [
  'plugin.json',
  'assets',
  'mcp_config.json',
  'mcp',
  'sidecars',
  'skills',
  'hooks.json',
  'rules',
  'lib',
  'tools',
  'behavior',
  'vendor',
  'README.md',
  'LICENSE',
  'NOTICE.md',
  'LIFE-STATE-CONTRACT.md',
  'package.json',
]
if (!noStickers) entries.push('stickers')

let copied = 0
let skipped = 0

function syncTree(srcPath, dstPath) {
  const srcStat = fs.statSync(srcPath)
  if (srcStat.isDirectory()) {
    fs.mkdirSync(dstPath, { recursive: true })
    for (const name of fs.readdirSync(srcPath)) {
      syncTree(path.join(srcPath, name), path.join(dstPath, name))
    }
    return
  }

  fs.mkdirSync(path.dirname(dstPath), { recursive: true })
  try {
    const dstStat = fs.statSync(dstPath)
    if (
      dstStat.isFile() &&
      dstStat.size === srcStat.size &&
      Math.abs(dstStat.mtimeMs - srcStat.mtimeMs) < 1000
    ) {
      skipped++
      return
    }
  } catch (err) {
    if (err?.code !== 'ENOENT') throw err
  }

  fs.copyFileSync(srcPath, dstPath)
  try {
    fs.utimesSync(dstPath, srcStat.atime, srcStat.mtime)
  } catch {}
  copied++
}

const syncedEntries = []
for (const entry of entries) {
  const src = path.join(REPO_ROOT, entry)
  if (!fs.existsSync(src)) continue
  syncTree(src, path.join(dest, entry))
  syncedEntries.push(entry)
}

let validateOk = null
let validateOutput = null
if (validate) {
  const res = spawnSync('agy', ['plugin', 'validate', dest], {
    encoding: 'utf8',
    timeout: 20000,
    windowsHide: true,
  })
  validateOk = !res.error && res.status === 0
  validateOutput = [res.stdout, res.stderr, res.error?.message].filter(Boolean).join('\n').trim()
  if (!validateOk) process.exitCode = 1
}

console.log(
  JSON.stringify(
    {
      installed: true,
      source: REPO_ROOT,
      dest,
      syncedEntries,
      copied,
      skipped,
      validateOk,
      validateOutput,
    },
    null,
    2
  )
)
