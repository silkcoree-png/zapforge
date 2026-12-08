/**
 * yt-dlp — o "backbone" universal do bot.
 *
 * O yt-dlp resolve Instagram, Facebook, X/Twitter, YouTube, Reddit, Twitch e
 * centenas de outros sites com um unico binario, e ja sabe lidar com headers,
 * tokens e fragmentacao. Por isso ele e o fallback de todas as plataformas:
 * os raspadores nativos existem para ser rapidos, o yt-dlp existe para sempre
 * funcionar.
 *
 * O binario e buscado em:
 *   1. YTDLP_PATH
 *   2. <raiz>/bin/yt-dlp[.exe]
 *   3. PATH do sistema
 * E, se estiver faltando, pode ser baixado automaticamente (AUTO_INSTALL_TOOLS).
 *
 * Robustez: todo processo roda com timeout que MATA o processo (no Windows a
 * arvore inteira, porque o yt-dlp.exe empacotado cria um processo filho), e o
 * download sempre limpa o arquivo final e os intermediarios (.part, .fNNN,
 * .ytdl), com sucesso ou erro.
 */

import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { spawn } from 'node:child_process'
import config, { exeName } from '../config.js'
import { log } from '../logger.js'
import { assertPublicHttpUrl, getJson, HttpError, briefError, errorText, humanBytes, removeFiles, removeFilesRetry, tempPath } from '../utils/helpers.js'
import { downloadToFile, sniffFile } from '../media/download.js'
import { cortarAudio, secaoYtDlp } from '../media/recorte.js'
import { getBinaries } from '../media/ffmpeg.js'

const MAX_STDOUT = 128 * 1024 * 1024
const STDERR_TAIL = 64 * 1024
const KILL_GRACE_MS = 5_000
const INSTALL_RETRY_MS = 5 * 60_000
const MIN_BINARY_BYTES = 1_000_000

const RELEASE_API = 'https://api.github.com/repos/yt-dlp/yt-dlp/releases/latest'
const RELEASE_BASE = 'https://github.com/yt-dlp/yt-dlp/releases/download'

const DOWNLOAD_NAMES = {
	win32: 'yt-dlp.exe',
	linux: 'yt-dlp_linux',
	darwin: 'yt-dlp_macos',
}

let resolved = null
let installPromise = null
let lastInstallFailure = 0

/* ───────────────────────── processo com timeout real ───────────────────────── */

/** Encerra o processo e, no Windows, a arvore inteira (o .exe empacotado tem filho). */
function killTree(child) {
	if (!child.pid) return
	if (process.platform === 'win32') {
		try {
			const killer = spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
			killer.on('error', () => {
				try {
					child.kill()
				} catch {
					/* ja morreu */
				}
			})
		} catch {
			try {
				child.kill()
			} catch {
				/* ja morreu */
			}
		}
		return
	}
	// O bootloader do PyInstaller repassa o SIGTERM ao filho; SIGKILL e o plano B.
	try {
		child.kill('SIGTERM')
	} catch {
		/* ja morreu */
	}
	setTimeout(() => {
		try {
			child.kill('SIGKILL')
		} catch {
			/* ja morreu */
		}
	}, 3_000).unref()
}

/**
 * Roda um binario sem shell, com limite de tempo e de saida.
 * Rejeita com `error.timedOut`, `error.exitCode` e `error.stderrTail` quando aplicavel.
 *
 * @returns {Promise<{ stdout: string, stderr: string }>}
 */
function runProcess(binary, args, { timeout, maxStdout = MAX_STDOUT }) {
	return new Promise((resolve, reject) => {
		let child
		try {
			child = spawn(binary, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
		} catch (error) {
			reject(error)
			return
		}

		const out = []
		let outSize = 0
		let stderrTail = ''
		let settled = false
		let timedOut = false
		let overflow = false
		let forceTimer = null

		const timeoutError = () => {
			const error = new Error(`timeout de ${Number((timeout / 1000).toFixed(1))}s: o yt-dlp demorou demais e foi encerrado`)
			error.timedOut = true
			error.stderrTail = stderrTail
			return error
		}
		const finish = (settle, value) => {
			if (settled) return
			settled = true
			clearTimeout(timer)
			clearTimeout(forceTimer)
			settle(value)
		}

		const timer = setTimeout(() => {
			timedOut = true
			killTree(child)
			// Se o processo nao fechar nem depois de morto, nao deixa o chamador preso.
			forceTimer = setTimeout(() => finish(reject, timeoutError()), KILL_GRACE_MS)
		}, timeout)

		child.stdout.on('data', (chunk) => {
			outSize += chunk.length
			if (outSize > maxStdout) {
				overflow = true
				killTree(child)
				return
			}
			out.push(chunk)
		})
		child.stderr.on('data', (chunk) => {
			stderrTail = (stderrTail + chunk.toString('utf8')).slice(-STDERR_TAIL)
		})
		child.on('error', (error) => finish(reject, error))
		child.on('close', (code, signal) => {
			if (timedOut) return finish(reject, timeoutError())
			if (overflow) return finish(reject, Object.assign(new Error('a saida do yt-dlp passou do limite'), { stderrTail }))
			const stdout = Buffer.concat(out).toString('utf8')
			if (code === 0) return finish(resolve, { stdout, stderr: stderrTail })
			const error = new Error(`saiu com codigo ${code ?? signal}`)
			error.exitCode = code
			error.stderrTail = stderrTail
			error.stdout = stdout
			finish(reject, error)
		})
	})
}

/** Ultimas linhas uteis da saida de erro, sem cores ANSI, em uma linha so. */
function lastLines(text, count = 3) {
	return String(text || '')
		.replace(/\u001b\[[0-9;]*m/g, '')
		.split(/\r?\n/)
		.map((line) => line.trim())
		.filter(Boolean)
		.slice(-count)
		.join(' | ')
}

/* ───────────────────────── localizar / instalar ───────────────────────── */

/** Procura o binario nos tres lugares conhecidos. */
export async function findYtDlp() {
	if (resolved) return resolved
	const candidates = [config.download.ytdlpPath, path.join(config.binDir, exeName('yt-dlp')), exeName('yt-dlp')]
	for (const candidate of candidates) {
		if (!candidate) continue
		if ((candidate.includes(path.sep) || candidate.includes('/')) && !fs.existsSync(candidate)) continue
		try {
			await runProcess(candidate, ['--version'], { timeout: 20_000, maxStdout: 1024 * 1024 })
			resolved = candidate
			return resolved
		} catch {
			/* tenta o proximo */
		}
	}
	return null
}

/** Garante um yt-dlp utilizavel, baixando se necessario. */
export async function ensureYtDlp() {
	const found = await findYtDlp()
	if (found) return found
	if (!config.download.autoInstallTools) {
		throw new Error(
			'yt-dlp nao encontrado.\n' +
				'  Rode:  npm run setup\n' +
				'  ou baixe em https://github.com/yt-dlp/yt-dlp/releases e aponte YTDLP_PATH no .env',
		)
	}
	// Varios comandos ao mesmo tempo compartilham UMA instalacao em andamento.
	if (installPromise) return installPromise
	// Depois de uma falha, so tenta de novo apos um intervalo (nao martela o GitHub).
	if (lastInstallFailure && Date.now() - lastInstallFailure < INSTALL_RETRY_MS) {
		throw new Error('yt-dlp continua indisponivel apos a tentativa de instalacao')
	}
	installPromise = (async () => {
		try {
			return await installYtDlp()
		} catch (error) {
			lastInstallFailure = Date.now()
			log.warn(`instalacao do yt-dlp falhou: ${errorText(error)}`)
			throw error
		} finally {
			installPromise = null
		}
	})()
	return installPromise
}

/**
 * Baixa o binario oficial para <raiz>/bin.
 * O arquivo e validado (tamanho, nao e HTML, responde a --version) numa copia
 * de preparo e so entao publicado; qualquer falha remove os temporarios.
 */
export async function installYtDlp() {
	const name = DOWNLOAD_NAMES[process.platform]
	if (!name) throw new Error(`plataforma sem binario do yt-dlp: ${process.platform}`)

	const release = await getJson(RELEASE_API, {
		timeout: 30_000,
		headers: { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' },
	})
	const tag = String(release.tag_name || '')
	if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,80}$/.test(tag)) throw new Error('tag de release do yt-dlp invalida')
	const asset = release.assets?.find((item) => item.name === name)
	const digest = /^sha256:([a-f0-9]{64})$/i.exec(String(asset?.digest || ''))
	if (!digest) throw new Error('digest SHA-256 oficial do binario nao encontrado na release do yt-dlp')
	const expectedHash = digest[1].toLowerCase()
	const releaseBase = `${RELEASE_BASE}/${encodeURIComponent(tag)}`
	const url = `${releaseBase}/${name}`
	const target = path.join(config.binDir, exeName('yt-dlp'))
	const staging = path.join(config.binDir, exeName('yt-dlp.new'))
	let downloaded = null

	log.info(`baixando yt-dlp (${name})...`, 'dl')
	try {
		downloaded = await downloadToFile(url, {
			maxBytes: 200 * 1024 * 1024,
			extension: process.platform === 'win32' ? '.exe' : '',
			prefix: 'ytdlp',
			timeout: 120_000,
		})
		const hash = crypto.createHash('sha256')
		for await (const chunk of fs.createReadStream(downloaded.path)) hash.update(chunk)
		if (hash.digest('hex') !== expectedHash) throw new Error('checksum SHA-256 do yt-dlp nao confere')
		if (downloaded.bytes < MIN_BINARY_BYTES || sniffFile(downloaded.path) === 'html') {
			throw new Error(`o download do yt-dlp veio incompleto (${humanBytes(downloaded.bytes)})`)
		}

		fs.mkdirSync(config.binDir, { recursive: true })
		fs.copyFileSync(downloaded.path, staging)
		if (process.platform !== 'win32') fs.chmodSync(staging, 0o755)
		await runProcess(staging, ['--version'], { timeout: 60_000, maxStdout: 1024 * 1024 })

		fs.renameSync(staging, target)
		log.ok(`yt-dlp instalado em ${target}`)
		resolved = target
		return target
	} finally {
		removeFiles(downloaded?.path, staging)
	}
}

/* ───────────────────────── execucao ───────────────────────── */

/** Monta os argumentos comuns (cookies, ffmpeg, silencio, timeouts de rede). */
async function commonArgs() {
	const args = [
		'--no-warnings',
		'--no-playlist',
		'--no-progress',
		'--restrict-filenames',
		'--force-overwrites',
		// Conexao parada vira erro dentro do yt-dlp, sem esperar o timeout global.
		'--socket-timeout',
		'30',
		'--retries',
		'3',
		'--fragment-retries',
		'3',
	]
	if (config.cookiesFile && fs.existsSync(config.cookiesFile)) args.push('--cookies', config.cookiesFile)
	const { ffmpeg } = await getBinaries()
	// Nome puro ("ffmpeg", vindo do PATH) tem dirname ".": nesse caso o yt-dlp procura sozinho.
	if (ffmpeg && path.isAbsolute(ffmpeg)) args.push('--ffmpeg-location', path.dirname(ffmpeg))
	// Alguns CDNs exigem um User-Agent de navegador.
	args.push('--user-agent', config.download.userAgent)
	return args
}

/** O alvo vai para o yt-dlp como argumento: nada de vazio, gigante ou com quebra de linha. */
function sanitizeTarget(url) {
	const text = String(url ?? '').trim()
	if (!text || text.length > 2048 || /[\u0000-\u001f]/.test(text)) throw new Error('link nao reconhecido pelo yt-dlp')
	return text
}

async function runYtDlp(args, timeout = 10 * 60_000) {
	const binary = await ensureYtDlp()
	try {
		return await runProcess(binary, args, { timeout })
	} catch (error) {
		// O binario sumiu depois de encontrado: esquece o cache para reencontrar/reinstalar.
		if (error.code === 'ENOENT') resolved = null

		const tail = error.stderrTail || error.stdout || ''
		log.warn(`yt-dlp falhou (${error.timedOut ? 'timeout' : error.exitCode ?? error.code ?? 'erro'}): ${String(tail).trim().slice(-1500) || errorText(error)}`)

		if (error.timedOut) throw new Error(error.message)
		const detail = briefError(lastLines(tail) || errorText(error), 300)
		throw new Error(`yt-dlp falhou: ${detail}`)
	}
}

/**
 * Metadados completos sem baixar (`-J`).
 * @param {string} url
 * @param {{ timeout?: number }} [options]
 */
export async function info(url, { timeout = 90_000 } = {}) {
	const target = (await assertPublicHttpUrl(sanitizeTarget(url))).target.href
	const args = [...(await commonArgs()), '-J', '--no-download', '--', target]
	const { stdout } = await runYtDlp(args, timeout)
	if (!stdout.trim()) throw new Error('o yt-dlp devolveu resposta vazia')
	let meta
	try {
		meta = JSON.parse(stdout)
	} catch {
		log.warn(`yt-dlp -J devolveu algo que nao e JSON: ${stdout.slice(0, 300)}`)
		throw new Error('nao entendi a resposta do yt-dlp')
	}
	if (!meta || typeof meta !== 'object') throw new Error('nao entendi a resposta do yt-dlp')
	return meta
}

/**
 * Busca rapida via `--flat-playlist -J` (ideal para `scsearch8:` / `ytsearch8:`).
 * @param {string} target
 * @param {{ timeout?: number }} [options]
 */
export async function search(target, { timeout = 30_000 } = {}) {
	const clean = sanitizeTarget(target)
	const args = ['--no-warnings', '--flat-playlist', '-J', '--', clean]
	const { stdout } = await runYtDlp(args, timeout)
	if (!stdout.trim()) return []
	let meta
	try {
		meta = JSON.parse(stdout)
	} catch {
		return []
	}
	const entries = Array.isArray(meta?.entries) ? meta.entries : meta ? [meta] : []
	return entries
		.filter((e) => e && (e.webpage_url || e.url))
		.map((e) => ({
			title: String(e.title || 'sem titulo').trim(),
			artist: String(e.uploader || e.channel || e.artist || '').trim(),
			duration: Number(e.duration) || 0,
			url: String(e.webpage_url || e.url),
		}))
}

/**
 * Executa uma resolucao generica com yt-dlp e devolve o formato do bot
 * (itens "virtuais", baixados depois por `downloadItem`).
 *
 * @param {string} url
 * @returns {Promise<import('./tiktok.js').ResolvedMedia>}
 */
export async function resolve(url) {
	const meta = await info(url)
	const isPlaylist = Array.isArray(meta.entries) && meta.entries.length
	const entry = isPlaylist ? meta.entries.find(Boolean) : meta
	if (!entry || typeof entry !== 'object') throw new Error('o yt-dlp nao encontrou midia nesse link')

	const items = []
	if (entry.vcodec && entry.vcodec !== 'none') items.push({ type: 'video', via: 'yt-dlp', quality: 'best', label: entry.height ? `ate ${entry.height}p` : 'video' })
	if (entry.acodec && entry.acodec !== 'none') items.push({ type: 'audio', via: 'yt-dlp', label: 'audio' })
	if (!items.length && entry.url) items.push({ type: entry.ext === 'mp4' ? 'video' : 'audio', via: 'yt-dlp' })

	return {
		platform: 'generic',
		provider: 'yt-dlp',
		title: String(entry.title || 'midia'),
		author: String(entry.uploader || entry.channel || ''),
		duration: Number(entry.duration) || 0,
		cover: typeof entry.thumbnail === 'string' ? entry.thumbnail : null,
		items,
		meta: { extractor: meta.extractor_key || meta.extractor, height: entry.height || 0, ext: entry.ext },
	}
}

/**
 * Remove o arquivo final e tudo que o yt-dlp deixa ao lado dele (`.part`,
 * `.fNNN.mp4`, `.ytdl`...). Todos comecam pelo nome-base, que e unico
 * (timestamp + id aleatorio). Opcionalmente preserva um arquivo.
 */
async function cleanupOutput(stem, keep = null) {
	let entries = []
	try {
		entries = fs.readdirSync(config.tempDir)
	} catch {
		return
	}
	const leftovers = entries.filter((entry) => entry.startsWith(stem)).map((entry) => path.join(config.tempDir, entry)).filter((file) => file !== keep)
	if (leftovers.length) await removeFilesRetry(leftovers)
}

/**
 * Baixa uma midia resolvida pelo yt-dlp.
 * Em qualquer falha (erro, timeout, arquivo vazio ou grande demais) nao sobra
 * nenhum arquivo temporario.
 *
 * @param {string} url
 * @param {'video'|'audio'} mode
 * @param {{ maxHeight?: number, timeout?: number, section?: { inicio: number|null, fim: number|null } }} [options]
 *   `timeout` em ms (padrao 10 min); `section` corta um trecho por tempo.
 * @returns {Promise<{ path: string, mimetype: string, kind: string, title: string, height?: number }>}
 */
export async function downloadItem(url, mode = 'video', options = {}) {
	const target = (await assertPublicHttpUrl(sanitizeTarget(url))).target.href
	const ext = mode === 'audio' ? '.mp3' : '.mp4'
	const output = tempPath(ext, mode === 'audio' ? 'yt-audio' : 'yt-video')
	const stem = path.basename(output, ext)
	const maxBytes = config.media.maxDownloadBytes
	const recorte = options.section && (options.section.inicio != null || options.section.fim != null) ? options.section : null
	const args = [...(await commonArgs()), '--max-filesize', String(maxBytes), '-o', output]

	if (mode === 'audio') {
		args.push('-x', '--audio-format', 'mp3', '--audio-quality', '0')
	} else {
		const height = clampHeight(options.maxHeight)
		const selector = height ? `bv*[height<=${height}]+ba/b[height<=${height}]/bv*+ba/b` : 'bv*+ba/b'
		// Prefere H.264/AAC: e o que o WhatsApp reproduz sem reclamar (AV1/VP9
		// costumam virar tela preta no celular de muita gente).
		args.push('-S', 'vcodec:h264,acodec:aac,res', '-f', selector, '--merge-output-format', 'mp4')
	}

	const rodar = (extras = []) => runYtDlp([...args, ...extras, '--', target], options.timeout > 0 ? options.timeout : undefined)

	let keep = false
	let finalPath = output
	const avulsos = []
	try {
		let run
		try {
			if (recorte) {
				const secao = ['--download-sections', secaoYtDlp(recorte)]
				if (mode !== 'audio') secao.push('--force-keyframes-at-cuts')
				try {
					run = await rodar(secao)
				} catch {
					// Site sem suporte a corte por tempo: baixa inteiro e corta aqui.
					run = await rodar()
					if (mode === 'audio' && fs.existsSync(output) && fs.statSync(output).size > 0) {
						const cortado = await cortarAudio(output, recorte)
						avulsos.push(cortado)
						finalPath = cortado
					}
				}
			} else {
				run = await rodar()
			}
		} catch (error) {
			throw new HttpError(error.message, 0)
		}

		if (!fs.existsSync(finalPath)) {
			// Com --max-filesize o yt-dlp pula o arquivo e sai com codigo 0.
			if (/larger than max-filesize/i.test(`${run.stdout}\n${run.stderr}`)) {
				throw new HttpError(`arquivo grande demais (limite de ${humanBytes(maxBytes)})`, 413)
			}
			throw new HttpError('yt-dlp terminou sem gerar arquivo', 0)
		}
		const bytes = fs.statSync(finalPath).size
		if (bytes === 0) throw new HttpError('yt-dlp gerou arquivo vazio', 0)
		if (bytes > maxBytes) throw new HttpError(`arquivo grande demais (${humanBytes(bytes)} > ${humanBytes(maxBytes)})`, 413)

		keep = true
		return {
			path: finalPath,
			mimetype: mode === 'audio' ? 'audio/mpeg' : 'video/mp4',
			kind: mode === 'audio' ? 'audio' : 'video',
		}
	} finally {
		// Sucesso: some so com os intermediarios. Falha: some com tudo.
		await cleanupOutput(stem, keep ? finalPath : null)
		if (!keep && avulsos.length) removeFiles(...avulsos)
	}
}

/** Aplica o maxHeight no seletor de formato (usado por ".yt 720"). */
export function clampHeight(value) {
	const height = Number.parseInt(value, 10)
	if (!Number.isFinite(height) || height <= 0) return null
	return Math.min(Math.max(height, 144), 2160)
}
