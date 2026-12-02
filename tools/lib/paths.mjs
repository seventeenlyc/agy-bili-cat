/**
 * 统一的路径解析（WHALE home 与用户主目录）。
 *
 * 默认数据根目录为 ~/.bili-whale，环境变量 WHALE_HOME 优先，
 * 并保留 DSH_HOME 作为兼容回退，确保插件宿主侧与 tools/ 脚本读取同一根目录。
 *
 * 保留既有行为：USERPROFILE 优先于 HOME，`BILI_WHALE_CONFIG` 仍可覆盖配置文件位置。
 */
import { resolveHome } from './home.mjs'
import path from 'node:path'

/** 用户主目录（Windows 优先 USERPROFILE，保持与原实现一致）。 */
export const HOME = resolveHome()

/** 插件数据根目录：WHALE_HOME 优先，兼容旧环境变量 DSH_HOME，默认 ~/.bili-whale。 */
export const WHALE_HOME = process.env.WHALE_HOME || process.env.DSH_HOME || path.join(HOME, '.bili-whale')

/** 拼一个位于 WHALE_HOME 下的路径。 */
export const whalePath = (...parts) => path.join(WHALE_HOME, ...parts)

// 兼容旧引用别名
export const DSH_HOME = WHALE_HOME
export const dshPath = whalePath

/** 拼一个位于用户主目录下的路径（.bili-ai 等凭据/状态目录用）。 */
export const homePath = (...parts) => path.join(HOME, ...parts)

/** 插件配置文件（保留 BILI_WHALE_CONFIG 覆盖）。 */
export const configPath = process.env.BILI_WHALE_CONFIG || whalePath('bili-whale.config.json')

/** Credentials are per OS user, independent of WHALE_HOME. */
export const credentialsPath = homePath('.bili-ai', 'credentials.json')
