/**
 * Utilitarios pequenos e sem dependencias: semaforo, textos, bytes, tempo,
 * arquivos temporarios e requisicoes HTTP.
 */

import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import dns from 'node:dns/promises'
import { BlockList, isIP } from 'node:net'
import { Agent } from 'undici'
import config from '../config.js'
import { log } from '../logger.js'

/* ───────────────────────────── semaforo ───────────────────────────── */

/**
 * Limita quantas tarefas pesadas (ffmpeg) rodam ao mesmo tempo.
 * Tarefas excedentes ficam em fila, na ordem de chegada.
 */
export class Semaphore {
	#slots
	#queue = []

	constructor(slots) {
		this.#slots = Math.max(1, slots)
	}

	async acquire() {
		if (this.#slots > 0) {
			this.#slots--
			return
		}
		await new Promise((resolve) => this.#queue.push(resolve))
	}

	release() {
		const next = this.#queue.shift()
		if (next) next()
		else this.#slots++
	}

	/** Executa `fn` respeitando o limite de concorrencia. */
	async run(fn) {
		await this.acquire()
		try {
			return await fn()
		} finally {
			this.release()
		}
	}
}

/** Semaforo global para encodes/decodes de midia. */
export const mediaSemaphore = new Semaphore(config.concurrency)

/* ─────────────────────────────── texto ─────────────────────────────── */

/** Quebra um texto longo em pedacos, sem cortar palavras quando possivel. */
export function chunkText(text, limit = 3500) {
	if (!text) return []
	const size = Math.max(1, Math.floor(Number(limit)) || 3500)
	const chunks = []
	let current = ''
	for (const rawLine of String(text).split('\n')) {
		let line = rawLine
		if (current.length + line.length + 1 > size) {
			if (current) chunks.push(current)
			current = ''
		}
		while (line.length > size) {
			chunks.push(line.slice(0, size))
			line = line.slice(size)
		}
		current = current ? `${current}\n${line}` : line
	}
	if (current) chunks.push(current)
	return chunks.length ? chunks : ['']
}

/** Junta um array com virgula e "e" antes do ultimo item. */
export function joinList(items) {
	const list = items.filter(Boolean)
	if (list.length <= 1) return list.join('')
	return `${list.slice(0, -1).join(', ')} e ${list.at(-1)}`
}

/** Formata bytes em unidade legivel. */
export function humanBytes(bytes) {
	if (!Number.isFinite(bytes)) return '0 B'
	const units = ['B', 'KB', 'MB', 'GB']
	let value = bytes
	let unit = 0
	while (value >= 1024 && unit < units.length - 1) {
		value /= 1024
		unit++
	}
	return `${value.toFixed(value < 10 && unit > 0 ? 1 : 0)} ${units[unit]}`
}

/** Formata segundos em mm:ss (ou h:mm:ss). */
export function humanTime(seconds) {
	const total = Math.max(0, Math.floor(Number(seconds) || 0))
	const h = Math.floor(total / 3600)
	const m = Math.floor((total % 3600) / 60)
	const s = total % 60
	const pad = (n) => String(n).padStart(2, '0')
	return h ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`
}

/** Formata duracao de processo (uptime) de forma humana. */
export function humanUptime(ms) {
	const seconds = Math.floor(ms / 1000)
	const days = Math.floor(seconds / 86400)
	const hours = Math.floor((seconds % 86400) / 3600)
	const minutes = Math.floor((seconds % 3600) / 60)
	return [days && `${days}d`, hours && `${hours}h`, minutes && `${minutes}m`, `${seconds % 60}s`].filter(Boolean).join(' ')
}

/** Escapa caracteres especiais do Markdown do WhatsApp. */
export function escapeMd(text) {
	return String(text || '').replace(/([\\*_~`])/g, '\\$1')
}

/** Trunca um texto adicionando reticencias. */
export function truncate(text, size = 120) {
	const value = String(text || '')
	return value.length <= size ? value : `${value.slice(0, size - 1)}…`
}

/** Texto de erro sempre legivel, venha de onde vier. */
export function errorText(error) {
	if (!error) return 'erro desconhecido'
	if (typeof error === 'string') return error
	return String(error.message || error.toString?.() || 'erro desconhecido')
}

/**
 * Versao curta e segura de um erro: uma linha, sem links (podem carregar
 * tokens) e com tamanho limitado. E o que pode ir para mensagens agregadas;
 * o detalhe completo fica no log do terminal.
 */
export function briefError(error, size = 200) {
	const text = errorText(error)
		.replace(/https?:\/\/\S+/gi, '<link>')
		.replace(/\s+/g, ' ')
		.trim()
	return truncate(text, size) || 'erro desconhecido'
}

/* ───────────────────── tempo / arquivos / id ───────────────────────── */

/** Espera N milissegundos. */
export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/** Id curto e aleatorio, para nomear arquivos temporarios. */
export const shortId = (size = 8) => crypto.randomBytes(size).toString('hex')

/** Converte um "seed" textual em id base64 estavel (usado no pack da figurinha). */
export function stableId(seed) {
	return crypto.createHash('sha256').update(String(seed)).digest('base64')
}

/** Cria (e retorna) um caminho livre dentro do diretorio temporario do bot. */
export function tempPath(extension, prefix = 'tmp') {
	try {
		// Se alguem apagou a pasta com o bot rodando, recria em vez de falhar na escrita.
		fs.mkdirSync(config.tempDir, { recursive: true })
	} catch {
		/* a escrita seguinte vai reportar o erro real */
	}
	return path.join(config.tempDir, `${prefix}-${Date.now()}-${shortId(4)}${extension}`)
}

/** Remove arquivos silenciosamente, aceitando varios caminhos. */
export function removeFiles(...files) {
	for (const file of files.flat()) {
		if (!file) continue
		try {
			fs.rmSync(file, { force: true, recursive: true })
		} catch {
			/* ignora: limpeza e best-effort */
		}
	}
}

/**
 * Como `removeFiles`, mas insiste um pouco quando o arquivo ainda esta em uso
 * (comum no Windows logo depois de matar um processo). Nao bloqueia o event loop.
 *
 * @param {string[]} files
 * @returns {Promise<boolean>} true se tudo foi removido
 */
export async function removeFilesRetry(files, { tries = 4, delay = 250 } = {}) {
	const pending = new Set([files].flat().filter(Boolean))
	for (let attempt = 1; pending.size && attempt <= tries; attempt++) {
		for (const file of [...pending]) {
			try {
				fs.rmSync(file, { force: true, recursive: true })
				pending.delete(file)
			} catch {
				/* em uso: tenta de novo na proxima rodada */
			}
		}
		if (pending.size && attempt < tries) await sleep(delay)
	}
	if (pending.size) log.warn(`nao consegui remover ${pending.size} temporario(s); o sweep periodico remove depois`)
	return pending.size === 0
}

/**
 * Remove arquivos temporarios mais antigos que `maxAgeMs`.
 * Chamado periodicamente para o diretorio nao crescer sem limite.
 * Cada entrada e tratada isoladamente: um arquivo que sumiu ou esta em uso
 * nao interrompe a varredura das demais.
 */
export function sweepTemp(maxAgeMs = 30 * 60 * 1000) {
	let removed = 0
	let entries = []
	try {
		entries = fs.readdirSync(config.tempDir)
	} catch {
		return 0
	}
	for (const entry of entries) {
		try {
			const full = path.join(config.tempDir, entry)
			const stat = fs.lstatSync(full)
			if (Date.now() - stat.mtimeMs > maxAgeMs) {
				fs.rmSync(full, { force: true, recursive: true })
				removed++
			}
		} catch {
			/* sumiu no meio do caminho ou esta em uso: fica para a proxima */
		}
	}
	return removed
}

/* ─────────────────────────────── HTTP ──────────────────────────────── */

/** Teto padrao para respostas de texto/JSON lidas em memoria. */
const MAX_TEXT_BYTES = 8 * 1024 * 1024

/** Teto de seguranca para qualquer requisicao (inclui o corpo inteiro). */
const DEFAULT_TOTAL_TIMEOUT = 15 * 60_000

/** Erro de HTTP com o status anexado, para classificacao pelo chamador. */
export class HttpError extends Error {
	constructor(message, status = 0, body) {
		super(message)
		this.name = 'HttpError'
		this.status = status
		// So para log: nunca vai inteiro para a memoria nem para o usuario.
		this.body = typeof body === 'string' ? body.slice(0, 2000) : body
	}
}

/** Segundos legiveis para mensagens de timeout (800 ms -> "0.8s", 30000 ms -> "30s"). */
const seconds = (ms) => `${Number((ms / 1000).toFixed(1))}s`

/** Valida que `url` e http(s) e devolve o URL ja interpretado. */
export function assertHttpUrl(url) {
	let parsed
	try {
		parsed = new URL(String(url))
	} catch {
		throw new HttpError('link invalido', 0)
	}
	if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new HttpError('link invalido (so http/https)', 0)
	if (parsed.username || parsed.password) throw new HttpError('credenciais na URL nao sao permitidas', 0)
	return parsed
}

const blockedAddresses = new BlockList()
for (const [address, prefix] of [
	['0.0.0.0', 8],
	['10.0.0.0', 8],
	['100.64.0.0', 10],
	['127.0.0.0', 8],
	['169.254.0.0', 16],
	['172.16.0.0', 12],
	['192.0.0.0', 24],
	['192.0.2.0', 24],
	['192.88.99.0', 24],
	['192.168.0.0', 16],
	['198.18.0.0', 15],
	['198.51.100.0', 24],
	['203.0.113.0', 24],
	['224.0.0.0', 4],
	['240.0.0.0', 4],
]) {
	blockedAddresses.addSubnet(address, prefix, 'ipv4')
}
for (const [address, prefix] of [
	['::', 128],
	['::', 96],
	['64:ff9b::', 96],
	['64:ff9b:1::', 48],
	['100::', 64],
	['2001::', 23],
	['2001:db8::', 32],
	['2002::', 16],
	['fc00::', 7],
	['fe80::', 10],
	['fec0::', 10],
	['ff00::', 8],
]) {
	blockedAddresses.addSubnet(address, prefix, 'ipv6')
}

function mappedIpv4(address) {
	const match = /^::ffff:(?:(\d{1,3}(?:\.\d{1,3}){3})|([a-f0-9]{1,4}):([a-f0-9]{1,4}))$/i.exec(address)
	if (!match) return null
	if (match[1]) return match[1]
	const high = Number.parseInt(match[2], 16)
	const low = Number.parseInt(match[3], 16)
	return `${high >>> 8}.${high & 255}.${low >>> 8}.${low & 255}`
}

function isBlockedAddress(address, family) {
	if (family === 6) {
		const mapped = mappedIpv4(address)
		if (mapped) return blockedAddresses.check(mapped, 'ipv4')
	}
	return blockedAddresses.check(address, family === 6 ? 'ipv6' : 'ipv4')
}

/** Rejeita destinos locais/privados, inclusive nomes que resolvem para IPs reservados. */
export async function assertPublicHttpUrl(url) {
	const target = assertHttpUrl(url)
	const hostname = target.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '').toLowerCase()
	if (!hostname || hostname === 'localhost' || /\.(localhost|local|internal)$/.test(hostname)) {
		throw new HttpError('destino local nao permitido', 0)
	}

	const family = isIP(hostname)
	if (family) {
		if (isBlockedAddress(hostname, family)) {
			throw new HttpError('destino privado ou reservado nao permitido', 0)
		}
		return { target, hostname, addresses: [{ address: hostname, family }] }
	}

	let addresses
	try {
		addresses = await dns.lookup(hostname, { all: true, verbatim: true })
	} catch {
		throw new HttpError('nao foi possivel validar o destino do link', 0)
	}
	if (!addresses.length || addresses.some(({ address, family: version }) => isBlockedAddress(address, version))) {
		throw new HttpError('destino privado ou reservado nao permitido', 0)
	}
	return { target, hostname, addresses }
}

/**
 * `fetch` com timeout de verdade, headers padrao de navegador e erro amigavel.
 *
 * Tres limites, todos abortam a conexao e viram `HttpError` com a palavra
 * "timeout" na mensagem:
 *  - `timeout`      ate chegarem os headers e, depois, entre um pedaco do corpo
 *                   e o proximo (conexao parada = erro). Padrao 30s.
 *  - `idleTimeout`  se quiser um limite diferente para o corpo.
 *  - `totalTimeout` teto da requisicao inteira, corpo incluido. Padrao 15 min.
 *
 * O corpo da resposta retornada e monitorado: quem le (`text()`, `json()`,
 * `arrayBuffer()` ou streaming) recebe o erro de timeout em vez de ficar preso.
 */
export async function request(
	url,
	{ method = 'GET', headers = {}, body, timeout = 30_000, idleTimeout, totalTimeout = DEFAULT_TOTAL_TIMEOUT, redirect = 'follow', signal } = {},
) {
	let target = assertHttpUrl(url)
	const host = target.host
	const connectMs = timeout > 0 ? timeout : 30_000
	const idleMs = idleTimeout > 0 ? idleTimeout : connectMs
	if (!['follow', 'manual', 'error'].includes(redirect)) throw new TypeError('redirect precisa ser follow, manual ou error')

	const controller = new AbortController()
	const requestSignal = signal ? AbortSignal.any([controller.signal, signal]) : controller.signal
	const validatedAddresses = new Map()
	let dispatcherClosed = false
	const dispatcher = new Agent({
		connect: {
			lookup(hostname, options, callback) {
				if (typeof options === 'function') {
					callback = options
					options = {}
				}
				const records = validatedAddresses.get(String(hostname).toLowerCase())
				if (!records) {
					callback(new Error('destino sem validacao DNS'))
					return
				}
				const matching = options?.family ? records.filter((record) => record.family === options.family) : records
				if (!matching.length) {
					callback(new Error('familia de endereco sem validacao DNS'))
					return
				}
				if (options?.all) callback(null, matching)
				else callback(null, matching[0].address, matching[0].family)
			},
		},
	})
	let phaseTimer = null
	let totalTimer = null

	const abortWith = (message) => controller.abort(new HttpError(message, 0))
	const armPhase = (ms, what) => {
		clearTimeout(phaseTimer)
		phaseTimer = setTimeout(() => abortWith(`timeout de ${seconds(ms)} ${what} ${host}`), ms)
		phaseTimer.unref?.()
	}
	const disarm = () => {
		clearTimeout(phaseTimer)
		clearTimeout(totalTimer)
		if (!dispatcherClosed) {
			dispatcherClosed = true
			dispatcher.close().catch((error) => log.debug(`http dispatcher close falhou: ${error.message}`))
		}
	}
	const abortReason = () => (controller.signal.aborted && controller.signal.reason instanceof HttpError ? controller.signal.reason : null)

	armPhase(connectMs, 'ao conectar em')
	if (totalTimeout > 0) {
		totalTimer = setTimeout(() => abortWith(`timeout total de ${seconds(totalTimeout)} com ${host}`), totalTimeout)
		totalTimer.unref?.()
	}

	let response
	try {
		let requestMethod = method.toUpperCase()
		let requestBody = body
		const requestHeaders = {
			'User-Agent': config.download.userAgent,
			'Accept-Language': 'pt-BR,pt;q=0.9,en;q=0.8',
			...headers,
		}

		for (let redirects = 0; ; redirects++) {
			const validated = await assertPublicHttpUrl(target)
			target = validated.target
			validatedAddresses.set(validated.hostname, validated.addresses)
			validatedAddresses.set(target.hostname.toLowerCase(), validated.addresses)
			armPhase(connectMs, 'ao conectar em')
			response = await fetch(target.href, {
				method: requestMethod,
				headers: requestHeaders,
				body: requestBody,
				redirect: 'manual',
				signal: requestSignal,
				dispatcher,
			})
			clearTimeout(phaseTimer)

			const location = response.headers.get('location')
			const isRedirect = [301, 302, 303, 307, 308].includes(response.status) && Boolean(location)
			if (!isRedirect || redirect === 'manual') break
			if (redirect === 'error') {
				await response.body?.cancel().catch(() => {})
				throw new HttpError('redirecionamento nao permitido', response.status)
			}
			if (redirects >= 10) {
				await response.body?.cancel().catch(() => {})
				throw new HttpError('limite de redirecionamentos excedido', response.status)
			}

			let nextTarget
			try {
				const validated = await assertPublicHttpUrl(new URL(location, target))
				nextTarget = validated.target
				validatedAddresses.set(validated.hostname, validated.addresses)
				validatedAddresses.set(nextTarget.hostname.toLowerCase(), validated.addresses)
			} catch (error) {
				await response.body?.cancel().catch(() => {})
				throw error
			}
			if (nextTarget.origin !== target.origin) {
				for (const key of Object.keys(requestHeaders)) {
					if (/^(authorization|cookie|proxy-authorization|host)$/i.test(key)) delete requestHeaders[key]
				}
			}
			if ((response.status === 303 && !['GET', 'HEAD'].includes(requestMethod)) || ([301, 302].includes(response.status) && requestMethod === 'POST')) {
				requestMethod = 'GET'
				requestBody = undefined
				for (const key of Object.keys(requestHeaders)) {
					if (/^(content-encoding|content-language|content-length|content-location|content-type)$/i.test(key)) {
						delete requestHeaders[key]
					}
				}
			}
			await response.body?.cancel().catch(() => {})
			target = nextTarget
		}
	} catch (error) {
		disarm()
		const reason = abortReason()
		if (reason) throw reason
		if (error instanceof HttpError) throw error
		const cause = error?.cause?.code || error?.cause?.message || error?.message || 'erro'
		log.debug(`http ${method} ${url} falhou: ${cause}`)
		throw new HttpError(`falha de rede: ${cause} (${host})`, 0)
	}

	// Sem corpo para monitorar (HEAD, 204, 304) ou redirecionamento manual:
	// quem chamou cuida de descartar o corpo, se houver.
	const nullBodyStatus = response.status < 200 || [204, 205, 304].includes(response.status)
	if (!response.body || nullBodyStatus) {
		disarm()
		return response
	}

	const reader = response.body.getReader()
	const stream = new ReadableStream({
		async pull(streamController) {
			armPhase(idleMs, 'sem receber dados de')
			try {
				const { done, value } = await reader.read()
				clearTimeout(phaseTimer)
				if (done) {
					disarm()
					streamController.close()
					return
				}
				streamController.enqueue(value)
			} catch (error) {
				disarm()
				streamController.error(abortReason() || error)
			}
		},
		cancel(reason) {
			disarm()
			return reader.cancel(reason).catch(() => {})
		},
	})

	const monitored = new Response(stream, { status: response.status, statusText: response.statusText, headers: response.headers })
	Object.defineProperties(monitored, {
		url: { value: response.url },
		redirected: { value: response.redirected },
	})
	return monitored
}

/**
 * Le o corpo inteiro para a memoria, com teto de tamanho.
 * Falhas de leitura (timeout, conexao cortada) viram `HttpError`.
 *
 * @param {Response} response
 * @param {number} [maxBytes]
 * @returns {Promise<Buffer>}
 */
export async function readBytes(response, maxBytes = MAX_TEXT_BYTES) {
	const declared = Number(response.headers.get('content-length') || 0)
	if (declared > maxBytes) {
		response.body?.cancel().catch(() => {})
		throw new HttpError(`resposta fora do tamanho esperado (${declared} bytes)`, 413)
	}
	if (!response.body) return Buffer.alloc(0)

	const chunks = []
	let total = 0
	try {
		for await (const chunk of response.body) {
			total += chunk.byteLength
			if (total > maxBytes) throw new HttpError(`resposta fora do tamanho esperado (mais de ${maxBytes} bytes)`, 413)
			chunks.push(chunk)
		}
	} catch (error) {
		if (error instanceof HttpError) throw error
		throw new HttpError(`leitura interrompida: ${error?.message || 'erro'}`, 0)
	}
	return Buffer.concat(chunks, total)
}

/** Corpo de uma resposta de erro, so para log (nunca falha, nunca passa de 64 KB). */
async function errorBody(response) {
	try {
		return (await readBytes(response, 64 * 1024)).toString('utf8')
	} catch {
		response.body?.cancel().catch(() => {})
		return ''
	}
}

/** Interpreta texto como JSON de objeto/array, com mensagens claras para vazio e HTML. */
function parseJson(text, status) {
	const clean = String(text).replace(/^\uFEFF/, '').trim()
	if (!clean) throw new HttpError('resposta vazia (esperava JSON)', status)
	if (clean[0] === '<') throw new HttpError('resposta em HTML no lugar de JSON (bloqueio ou pagina de erro)', status, clean)
	let parsed
	try {
		parsed = JSON.parse(clean)
	} catch {
		throw new HttpError('resposta nao e JSON valido', status, clean)
	}
	if (parsed === null || typeof parsed !== 'object') throw new HttpError('JSON em formato inesperado', status, clean)
	return parsed
}

/**
 * Requisicao que espera JSON. Nao lanca por status HTTP de erro: devolve
 * `{ ok, status, json, text }` (o `json` de um erro e `null` se o corpo nao for JSON).
 * Lanca `HttpError` para rede, timeout, corpo vazio/HTML/invalido em respostas OK.
 * `timeout` vale como limite da requisicao inteira (conexao + corpo).
 */
export async function requestJson(url, options = {}) {
	const { maxBytes = MAX_TEXT_BYTES, ...rest } = options
	const timeout = rest.timeout ?? 30_000
	const response = await request(url, {
		totalTimeout: timeout,
		...rest,
		timeout,
		headers: { Accept: 'application/json', ...(rest.headers || {}) },
	})
	const text = (await readBytes(response, maxBytes)).toString('utf8')
	if (!response.ok) {
		let json = null
		try {
			json = parseJson(text, response.status)
		} catch {
			/* corpo de erro que nao e JSON: so o status importa */
		}
		return { ok: false, status: response.status, json, text }
	}
	return { ok: true, status: response.status, json: parseJson(text, response.status), text }
}

/** GET que retorna JSON, com status verificado. */
export async function getJson(url, options = {}) {
	const result = await requestJson(url, options)
	if (!result.ok) throw new HttpError(`HTTP ${result.status}`, result.status, result.text)
	return result.json
}

/** POST com corpo JSON; mesmo contrato de `requestJson`. */
export function postJson(url, payload, options = {}) {
	return requestJson(url, {
		...options,
		method: 'POST',
		body: JSON.stringify(payload),
		headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
	})
}

/** GET que retorna texto puro, com status verificado e teto de tamanho. */
export async function getText(url, options = {}) {
	const { maxBytes = MAX_TEXT_BYTES, ...rest } = options
	const timeout = rest.timeout ?? 30_000
	const response = await request(url, { totalTimeout: timeout, ...rest, timeout })
	if (!response.ok) throw new HttpError(`HTTP ${response.status}`, response.status, await errorBody(response))
	return (await readBytes(response, maxBytes)).toString('utf8')
}

/**
 * Corre `promise` contra um relogio. Se o tempo acabar primeiro, rejeita com
 * um erro "timeout" claro. Nao cancela o trabalho de fundo (quem o criou deve
 * ter o proprio limite), mas garante que uma falha tardia dele nao vire
 * `unhandledRejection` e derrube o processo.
 */
export function withTimeout(promise, ms, label = 'operacao') {
	let timer
	const guarded = Promise.resolve(promise)
	guarded.catch(() => {})
	const clock = new Promise((_, reject) => {
		timer = setTimeout(() => reject(new HttpError(`timeout de ${seconds(ms)} em ${label}`, 0)), Math.max(1, ms))
		timer.unref?.()
	})
	return Promise.race([guarded, clock]).finally(() => clearTimeout(timer))
}

/**
 * Resolve o destino final de um link curto (pin.it, vm.tiktok, etc.)
 * sem baixar o corpo da pagina. Em qualquer falha devolve o proprio link.
 */
export async function resolveRedirect(url, timeout = 15_000) {
	try {
		const response = await request(url, { redirect: 'manual', timeout, totalTimeout: timeout })
		response.body?.cancel().catch(() => {})
		const location = response.headers.get('location')
		return location ? new URL(location, url).toString() : url
	} catch (error) {
		log.debug(`nao resolvi o redirecionamento de ${url}: ${errorText(error)}`)
		return url
	}
}
