import fs from 'node:fs'
import path from 'node:path'
import { configPath, HOME, WHALE_HOME } from './paths.mjs'

const CONFIG = 'bili-whale.config.json'
const items = [CONFIG, 'whale-night.config.json', 'whale-listen.json', 'whale-life']

function entry(file) {
  try { return fs.lstatSync(file) }
  catch (error) { if (error.code !== 'ENOENT') throw error; return null }
}

function canonical(file) {
  if (entry(file)) return fs.realpathSync(file)
  return path.join(canonical(path.dirname(file)), path.basename(file))
}

function contains(parent, file) {
  const relative = path.relative(parent, file)
  return relative === '' || (relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative))
}

function copyTree(from, to) {
  const stat = fs.lstatSync(from)
  if (stat.isDirectory()) {
    fs.mkdirSync(to, { mode: 0o700 })
    for (const name of fs.readdirSync(from)) copyTree(path.join(from, name), path.join(to, name))
  } else if (stat.isFile()) {
    fs.copyFileSync(from, to)
  } else {
    throw Error('旧数据中含有不是普通文件或目录的条目：' + from)
  }
}

export function importDsh({ source = path.join(HOME, '.dsh'), dry = false } = {}) {
  const from = fs.realpathSync(source)
  if (!fs.statSync(from).isDirectory()) throw Error('旧 DSH 数据路径必须是目录。')
  const target = canonical(path.resolve(WHALE_HOME))
  const config = canonical(path.resolve(configPath))
  if (contains(from, target) || contains(target, from) || contains(from, config)) {
    throw Error('请把 WHALE_HOME 和配置文件设在独立于旧 DSH 数据的目录。')
  }
  const results = []
  for (const name of items) {
    const src = path.join(from, name)
    const dest = name === CONFIG ? path.resolve(configPath) : path.join(target, name)
    const info = entry(src)
    const directory = name === 'whale-life'
    if (info && !(directory ? info.isDirectory() : info.isFile())) throw Error('旧数据类型无效：' + src)
    let status = !info ? 'missing' : entry(dest) ? 'skipped-existing' : 'planned'
    if (status === 'planned' && !dry) {
      const parent = path.dirname(dest)
      fs.mkdirSync(parent, { recursive: true, mode: 0o700 })
      const staging = fs.mkdtempSync(path.join(parent, '.whale-dsh-import-'))
      const snapshot = path.join(staging, name)
      try {
        copyTree(src, snapshot)
        if (entry(dest)) status = 'skipped-existing'
        else {
          try {
            if (directory) fs.renameSync(snapshot, dest)
            else fs.linkSync(snapshot, dest)
            status = 'copied'
          } catch (error) {
            if (!entry(dest)) throw error
            status = 'skipped-existing'
          }
        }
      } finally {
        fs.rmSync(staging, { recursive: true, force: true })
      }
    }
    results.push({ name, status })
  }
  return { ok: true, dry, source: from, target, results }
}
