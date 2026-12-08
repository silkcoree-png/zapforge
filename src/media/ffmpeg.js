/**
 * Localizacao e execucao do FFmpeg / FFprobe.
 *
 * Ordem de busca para cada binario:
 *   1. FFMPEG_PATH / FFPROBE_PATH (variavel de ambiente)
 *   2. <raiz do projeto>/bin/ffmpeg[.exe]   (permite usar um build "full")
 *   3. pacotes ffmpeg-static / ffprobe-static
 *   4. nome puro, confiando no PATH do sistema
 *
 * Na primeira execucao valida que os encoders necessarios existem
 * (libwebp para a figurinha, libopus para o audio do sound sticker).
 */

import fs from 'node:fs'
import path from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import config, { exeName } from '../config.js'
import { log } from '../logger.js'
import { mediaSemaphore } from '../utils/helpers.js'

const execFileAsync = promisify(execFile)
const MAX_BUFFER = 64 * 1024 * 1024
const REQUIRED_ENCODERS = ['libwebp', 'libopus']

let binariesPromise = null
let readyPromise = null

/** Extrai o caminho de um modulo CJS/ESM que exporta uma string ou { path }. */
async function optionalImport(name) {
	try {
		const mod = await import(name)
		const value = mod?.default ?? mod
		if (typeof value === 'string') return value
		if (value && typeof value.path === 'string') return value.path
		return null
	} catch {
		return null
	}
}

async function usable(binary) {
	if (!binary) return false
	if (binary.includes(path.sep) || binary.includes('/')) {
		if (!fs.existsSync(binary)) return false
	}
	try {
		await execFileAsync(binary, ['-version'], { maxBuffer: MAX_BUFFER, timeout: 15_000 })
		return true
	} catch {
		return false
	}
}

async function pick(candidates) {
	for (const candidate of candidates) {
		if (await usable(candidate)) return candidate
	}
	return null
}

/** Resolve e memoiza os caminhos de ffmpeg/ffprobe. */
export async function getBinaries() {
	if (!binariesPromise) {
		binariesPromise = (async () => {
			const ffmpegStatic = await optionalImport('ffmpeg-static')
			const ffprobeStatic = await optionalImport('ffprobe-static')

			const ffmpeg = await pick([
				config.ffmpeg.path,
				path.join(config.binDir, exeName('ffmpeg')),
				ffmpegStatic,
				exeName('ffmpeg'),
			])
			const ffprobe = await pick([
				config.ffmpeg.probePath,
				path.join(config.binDir, exeName('ffprobe')),
				ffprobeStatic,
				exeName('ffprobe'),
			])
			return { ffmpeg, ffprobe }
		})()
	}
	return binariesPromise
}

/** Base de argumentos comuns: silencioso e sempre sobrescrevendo. */
const baseArgs = () => ['-v', 'error', '-y', '-hide_banner']

/**
 * Executa o ffmpeg com os argumentos dados, respeitando o semaforo global.
 * @param {string[]} args
 * @returns {Promise<{ stdout: string, stderr: string }>}
 */
export function runFfmpeg(args, { serialized = true } = {}) {
	const task = async () => {
		const { ffmpeg } = await getBinaries()
		if (!ffmpeg) throw new Error('FFmpeg nao encontrado (veja o README)')
		const threads = config.ffmpeg.threads > 0 ? ['-threads', String(config.ffmpeg.threads)] : []
		return execFileAsync(ffmpeg, [...baseArgs(), ...threads, ...args], { maxBuffer: MAX_BUFFER, timeout: 15 * 60_000 })
	}
	return serialized ? mediaSemaphore.run(task) : task()
}

/** Executa o ffmpeg e devolve o stdout como Buffer (usado para PCM). */
export async function runFfmpegBuffer(args) {
	const { ffmpeg } = await getBinaries()
	if (!ffmpeg) throw new Error('FFmpeg nao encontrado (veja o README)')
	const { stdout } = await execFileAsync(ffmpeg, [...baseArgs(), ...args], {
		maxBuffer: MAX_BUFFER,
		encoding: 'buffer',
		timeout: 10 * 60_000,
	})
	return stdout
}

/** Executa o ffmpeg mantendo o log completo no stderr (para volumedetect etc.). */
export async function runFfmpegVerbose(args) {
	const { ffmpeg } = await getBinaries()
	if (!ffmpeg) throw new Error('FFmpeg nao encontrado (veja o README)')
	const { stderr } = await execFileAsync(ffmpeg, ['-hide_banner', '-nostats', ...args], {
		maxBuffer: MAX_BUFFER,
		timeout: 10 * 60_000,
	})
	return String(stderr)
}

/** Executa o ffprobe e devolve JSON ja parseado. */
export async function runFfprobeJson(args) {
	const { ffprobe } = await getBinaries()
	if (!ffprobe) throw new Error('FFprobe nao encontrado (veja o README)')
	const { stdout } = await execFileAsync(ffprobe, ['-v', 'error', ...args, '-of', 'json'], {
		maxBuffer: MAX_BUFFER,
		timeout: 2 * 60_000,
	})
	return JSON.parse(String(stdout))
}

/**
 * Verifica que ffmpeg e ffprobe existem e que tem os encoders exigidos.
 * Roda uma unica vez por processo; devolve a linha de versao.
 * @returns {Promise<{ ffmpeg: string, ffprobe: string, version: string, missing: string[] }>}
 */
export function assertReady() {
	if (!readyPromise) {
		readyPromise = (async () => {
			const { ffmpeg, ffprobe } = await getBinaries()
			if (!ffmpeg || !ffprobe) {
				throw new Error(
					'FFmpeg/FFprobe nao encontrados.\n' +
						'  Rode:  npm run setup\n' +
						'  ou instale um build completo e defina FFMPEG_PATH / FFPROBE_PATH no .env',
				)
			}
			const { stdout } = await execFileAsync(ffmpeg, ['-hide_banner', '-encoders'], { maxBuffer: MAX_BUFFER })
			const encoders = String(stdout)
			const missing = REQUIRED_ENCODERS.filter((encoder) => !new RegExp(`\\s${encoder}\\s`).test(encoders))
			const version = (
				await execFileAsync(ffmpeg, ['-hide_banner', '-version'], { maxBuffer: MAX_BUFFER })
			).stdout.split('\n')[0]
			return { ffmpeg, ffprobe, version: String(version), missing }
		})()
	}
	return readyPromise
}

/** Loga uma linha unica resumindo o estado do ffmpeg. */
export async function logToolchain() {
	try {
		const { version, ffmpeg } = await assertReady()
		log.info(`${version}  (${path.basename(ffmpeg)})`, 'ffmpeg')
	} catch (error) {
		log.warn(error.message)
	}
}
