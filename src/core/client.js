/**
 * Cliente WhatsApp (Baileys).
 *
 * Cuida do login por codigo de pareamento OU QR Code, da reconexao com backoff,
 * do cache de mensagens e do registro dos ids enviados pelo proprio bot.
 */

import fs from 'node:fs'
import path from 'node:path'
import makeWASocket, {
	DisconnectReason,
	fetchLatestBaileysVersion,
	jidNormalizedUser,
	makeCacheableSignalKeyStore,
	useMultiFileAuthState,
} from '@whiskeysockets/baileys'
import qrcode from 'qrcode-terminal'
import config from '../config.js'
import { baileysLogger, bigCodeBox, connectedDashboard, createSpinner, frame, log, paint } from '../logger.js'
import { settings, groupStore, flushAll } from '../store.js'
import { sleep } from '../utils/helpers.js'
import { jidNumber } from '../wa/send.js'
import { handleMessage, invalidateGroupCache, markSent } from './handler.js'
import { rememberSentMedia } from './wizard.js'
import { commandCount } from './registry.js'
import { installSoundStickerPatch } from '../wa/soundSticker.js'
import { configureAI } from '../ai/repair.js'
import { flushDueReminders } from '../commands/tools.js'

const messageCache = new Map()
const CACHE_LIMIT = 400
const PROCESSED_FILE = path.join(config.dataDir, 'processed_ids.json')
const MAX_PROCESSED_IDS = 1500
const processedIds = new Set(
	(() => {
		try {
			const arr = JSON.parse(fs.readFileSync(PROCESSED_FILE, 'utf8'))
			return Array.isArray(arr) ? arr.slice(-MAX_PROCESSED_IDS) : []
		} catch {
			return []
		}
	})(),
)
let processedDirty = false
setInterval(() => {
	if (!processedDirty) return
	processedDirty = false
	try {
		fs.writeFileSync(PROCESSED_FILE, JSON.stringify([...processedIds].slice(-MAX_PROCESSED_IDS)))
	} catch {
		/* ignora falha eventual de disco */
	}
}, 5000).unref?.()

function flushProcessedIds() {
	if (!processedDirty) return
	processedDirty = false
	try {
		fs.writeFileSync(PROCESSED_FILE, JSON.stringify([...processedIds].slice(-MAX_PROCESSED_IDS)))
	} catch {
		/* ignora */
	}
}

function markProcessed(id) {
	if (!id) return false
	if (processedIds.has(id)) return true
	processedIds.add(id)
	if (processedIds.size > MAX_PROCESSED_IDS) processedIds.delete(processedIds.values().next().value)
	processedDirty = true
	return false
}

function msgTimestampSec(message) {
	const raw = message?.messageTimestamp
	if (!raw) return 0
	if (typeof raw === 'number') return raw > 1e12 ? Math.floor(raw / 1000) : raw
	if (typeof raw === 'object' && typeof raw.toNumber === 'function') {
		const n = raw.toNumber()
		return n > 1e12 ? Math.floor(n / 1000) : n
	}
	const n = Number(raw)
	if (!Number.isFinite(n)) return 0
	return n > 1e12 ? Math.floor(n / 1000) : n
}

/** Cache simples compatível com CacheStore do Baileys para rastrear retries de decriptacao. */
function createRetryCache(limit = 1000) {
	const map = new Map()
	return {
		get: (key) => map.get(key),
		set: (key, val) => {
			map.set(key, val)
			if (map.size > limit) map.delete(map.keys().next().value)
		},
		del: (key) => map.delete(key),
		flushAll: () => map.clear(),
	}
}
const globalRetryCache = createRetryCache()

/**
 * Remove apenas arquivos de sessao Signal (`session-*.json`, `sender-key-*.json`)
 * preservando `creds.json` e `pre-key-*`. Recupera bots travados em Bad MAC
 * sem precisar escanear QR ou parear de novo.
 */
export function pruneSignalSessions() {
	let removed = 0
	try {
		for (const name of fs.readdirSync(config.sessionDir)) {
			if (/^(session-|sender-key-)/.test(name) && name.endsWith('.json')) {
				try {
					fs.rmSync(path.join(config.sessionDir, name), { force: true })
					removed++
				} catch {
					/* ignora arquivo bloqueado */
				}
			}
		}
	} catch {
		/* pasta ausente */
	}
	return removed
}

let signalFilterInstalled = false
let onSignalDesync = null
let failTimestamps = []
let lastSignalHealAt = 0

function installSignalNoiseFilter() {
	if (signalFilterInstalled) return
	signalFilterInstalled = true
	const NOISE = /^(Removing old closed session|Closing (open )?session|Failed to decrypt message with any known session|Session error:(MessageCounterError|Error: Bad MAC)|Decrypted message with closed session)/
	const DESYNC = /^(Failed to decrypt message with any known session|Session error:(MessageCounterError|Error: Bad MAC))/
	for (const method of ['log', 'info', 'warn', 'error']) {
		const orig = console[method].bind(console)
		console[method] = (...args) => {
			const first = typeof args[0] === 'string' ? args[0] : ''
			if (NOISE.test(first)) {
				log.debug(`signal: ${first.split('\n')[0]}`)
				if (DESYNC.test(first) && onSignalDesync) {
					const now = Date.now()
					if (now - lastSignalHealAt < 900_000) return
					failTimestamps = failTimestamps.filter((t) => now - t < 30_000)
					failTimestamps.push(now)
					if (failTimestamps.length >= 30) {
						failTimestamps = []
						onSignalDesync()
					}
				}
				return
			}
			orig(...args)
		}
	}
}

function cacheMessage(message) {
	if (!message?.key?.id) return
	messageCache.set(message.key.id, message.message)
	if (messageCache.size > CACHE_LIMIT) messageCache.delete(messageCache.keys().next().value)
}

function trackOutgoing(sock) {
	for (const method of ['sendMessage', 'relayMessage']) {
		const original = sock[method].bind(sock)
		sock[method] = async (...args) => {
			// Registra antes do envio quando o ID ja e conhecido (ex.: relayMessage do .ss)
			// para que retries do Signal encontrem a mensagem no getMessage sem demora.
			const preId = method === 'relayMessage' ? args?.[2]?.messageId : null
			if (preId) {
				markSent(preId)
				if (args?.[1]) cacheMessage({ key: { id: preId }, message: args[1] })
			}
			let result
			try {
				result = await original(...args)
			} catch (err) {
				const msg = String(err?.message || '')
				if (/timed out/i.test(msg)) {
					await new Promise((r) => setTimeout(r, 450))
					result = await original(...args)
				} else {
					throw err
				}
			}
			try {
				// Guarda a ultima midia que o bot mandou (ex.: o audio do `.estourado`)
				// para comandos como `.trocasom` reaproveitarem sem baixar de novo.
				if (method === 'sendMessage' && args?.[1] && args?.[0]) {
					rememberSentMedia(String(args[0]), args[1], Math.min(config.media.maxDownloadBytes, 24 * 1024 * 1024))
				}
				if (result?.key?.id && result?.message) cacheMessage(result)
				const id = method === 'relayMessage' ? preId || result : result?.key?.id
				if (method === 'relayMessage' && id && args?.[1]) {
					cacheMessage({ key: { id: String(id) }, message: args[1] })
				}
				markSent(typeof id === 'string' ? id : result?.key?.id)
			} catch {
				/* sem problema */
			}
			return result
		}
	}
}

const recuar = (texto) =>
	texto
		.split('\n')
		.map((linha) => `  ${linha}`)
		.join('\n')

function printQrBox(qr) {
	qrcode.generate(qr, { small: true }, (art) => {
		const qrLines = frame('QR CODE WHATSAPP', art.trimEnd().split('\n'), { borderColor: '#06b6d4', titleColor: '#67e8f9' }).split('\n')
		const guideLines = frame(
			'COMO CONECTAR // BY SILKCORE_',
			[
				['1.', paint.white('Abra o WhatsApp no celular')],
				['2.', paint.white('Toque em Aparelhos conectados')],
				['3.', paint.white('Toque em Conectar um aparelho')],
				['4.', paint.hex('#10b981')('Aponte a camera para o QR ao lado')],
				['', ''],
				['status', paint.hex('#06b6d4')('aguardando leitura...')],
				['validade', paint.gray('renova automaticamente a cada ~60s')],
				['dica', paint.gray('Ctrl+C cancela · ou use Pareamento')],
			],
			{ borderColor: '#10b981', titleColor: '#6ee7b7' },
		).split('\n')

		const cols = process.stdout.columns || 90
		const visLen = (s) => s.replace(/\u001b\[[0-9;]*m/g, '').length
		const qrW = Math.max(...qrLines.map(visLen))
		const guideW = Math.max(...guideLines.map(visLen))
		let outLines
		if (qrW + guideW + 6 <= cols) {
			const total = Math.max(qrLines.length, guideLines.length)
			outLines = Array.from({ length: total }, (_, i) => {
				const l = qrLines[i] || ''
				const r = guideLines[i] || ''
				return `  ${l}${' '.repeat(Math.max(0, qrW - visLen(l)))}   ${r}`
			})
		} else {
			outLines = [...qrLines, '', ...guideLines].map((l) => `  ${l}`)
		}
		process.stdout.write(`\n${outLines.join('\n')}\n\n`)
	})
}

/**
 * Cria a conexao. Retorna o socket; o ciclo de vida e tratado aqui dentro.
 */
export async function createClient({ authMode = 'qr', phoneNumber = '', onEvent = () => {}, _attempt = 0 } = {}) {
	installSoundStickerPatch()
	installSignalNoiseFilter()

	const connectSpin = _attempt === 0 ? createSpinner('conectando ao WhatsApp...', 'wa') : null

	const { state, saveCreds } = await useMultiFileAuthState(config.sessionDir)
	const { version } = await Promise.race([
		fetchLatestBaileysVersion().catch(() => ({ version: undefined })),
		sleep(3500).then(() => ({ version: undefined })),
	])

	const sock = makeWASocket({
		version,
		logger: baileysLogger,
		printQRInTerminal: false,
		auth: {
			creds: state.creds,
			keys: makeCacheableSignalKeyStore(state.keys, baileysLogger),
		},
		browser: ['ZapForge', 'Chrome', '1.0.0'],
		markOnlineOnConnect: false,
		syncFullHistory: false,
		connectTimeoutMs: 30_000,
		keepAliveIntervalMs: 20_000,
		retryRequestDelayMs: 350,
		msgRetryCounterCache: globalRetryCache,
		generateHighQualityLinkPreview: true,
		shouldIgnoreJid: (jid) => typeof jid === 'string' && jid.endsWith('@broadcast') && jid !== 'status@broadcast',
		getMessage: async (key) => messageCache.get(key.id),
	})

	trackOutgoing(sock)
	configureAI({ sock })

	let pairingRequested = false
	let reconnectAttempts = _attempt
	let stopped = false
	let healing = false
	const startedAt = Date.now()
	let connectedAtSec = Math.floor(Date.now() / 1000)

	onSignalDesync = () => {
		if (stopped || healing || Date.now() - startedAt < 45_000) return
		stopped = true
		healing = true
		lastSignalHealAt = Date.now()
		connectSpin?.stop()
		const pruned = pruneSignalSessions()
		log.warn(`dessincronia Signal detectada (${pruned} chave(s) antiga(s) renovada(s)) — reconectando sem perder o login...`, 'wa')
		cleanupSignals()
		try {
			sock.ev.removeAllListeners()
			sock.end(undefined)
		} catch {
			/* ignora */
		}
		setTimeout(() => {
			createClient({ authMode, phoneNumber, onEvent, _attempt: 0 }).catch((error) =>
				log.error(`reconexao pos-renovacao falhou: ${error.message}`),
			)
		}, 1200)
	}

	sock.ev.on('creds.update', saveCreds)

	sock.ev.on('messages.upsert', async ({ messages, type }) => {
		if (type !== 'notify') return
		for (const message of messages) {
			cacheMessage(message)
			const msgId = message?.key?.id
			if (markProcessed(msgId)) continue
			const ts = msgTimestampSec(message)
			if (!ts || ts < connectedAtSec - 5) continue
			handleMessage(sock, message).catch((error) => log.error(`roteador: ${error.stack || error.message}`))
		}
	})

	sock.ev.on('connection.update', async (update) => {
		const { connection, lastDisconnect, qr } = update

		if (qr && !state.creds.registered) {
			connectSpin?.stop()
			if (authMode === 'qr') {
				onEvent({ type: 'qr' })
				printQrBox(qr)
			} else if (!pairingRequested && phoneNumber) {
				pairingRequested = true
				const pairSpin = createSpinner('gerando codigo de pareamento...', 'wa')
				try {
					const code = await sock.requestPairingCode(phoneNumber.replace(/\D/g, ''))
					pairSpin.succeed('codigo de pareamento gerado')
					onEvent({ type: 'pairing', code })
					const box = bigCodeBox(code, [
						'abra o WhatsApp no celular',
						'toque em Aparelhos conectados > Conectar aparelho',
						'escolha Conectar com numero de telefone e digite o codigo acima',
					])
					process.stdout.write(`\n${recuar(box)}\n\n`)
				} catch (error) {
					pairingRequested = false
					pairSpin.fail(`nao consegui gerar o codigo: ${error.message}`)
				}
			} else {
				onEvent({ type: 'qr' })
				printQrBox(qr)
			}
		}

		if (connection === 'open') {
			connectedAtSec = Math.floor(Date.now() / 1000)
			reconnectAttempts = 0
			if (!state.creds.registered) {
				state.creds.registered = true
				saveCreds()
			}
			const me = sock.user || {}
			if (!config.ownerNumber) config.ownerNumber = jidNumber(me.id)
			if (connectSpin) {
				connectSpin.succeed(`conectado como ${me.name || 'WhatsApp'} (${jidNumber(me.id)})`)
			} else {
				log.ok(`conectado como ${me.name || 'WhatsApp'} (${jidNumber(me.id)})`)
			}
			connectedDashboard({
				name: me.name || 'WhatsApp',
				number: jidNumber(me.id),
				mode: settings.get('mode', 'public'),
				prefix: settings.get('prefix', config.prefixes[0]),
				commands: commandCount(),
			})
			onEvent({ type: 'open', user: me })
			flushDueReminders(sock).catch(() => {})
			// Garante que `creds.me.lid` fique preenchido mesmo logo apos pareamento novo.
			if (!me.lid && me.id && typeof sock.onWhatsApp === 'function') {
				sock
					.onWhatsApp(jidNormalizedUser(me.id))
					.then((res) => {
						const lid = res?.[0]?.lid
						if (lid && sock.authState?.creds?.me) {
							sock.authState.creds.me.lid = lid
							saveCreds()
						}
					})
					.catch(() => {})
			}
			sock.sendPresenceUpdate('available').catch(() => {})
		}

		if (connection === 'close') {
			connectSpin?.stop()
			const statusCode = lastDisconnect?.error?.output?.statusCode
			const loggedOut = statusCode === DisconnectReason.loggedOut
			const reason = lastDisconnect?.error?.message || 'desconhecido'
			const replaced = statusCode === DisconnectReason.connectionReplaced || /conflict/i.test(reason)

			if (stopped) return

			if (loggedOut) {
				log.error('sessao encerrada no celular (logout). Apague a pasta "session" ou rode Sair.bat.', 'wa')
				flushAll()
				onEvent({ type: 'logged-out' })
				stopped = true
				setTimeout(() => process.exit(1), 500)
				return
			}

			if (replaced) {
				log.warn('outra janela/sessao assumiu a conexao (conflict) — encerrando esta para nao spammar.', 'wa')
				flushAll()
				stopped = true
				setTimeout(() => process.exit(0), 500)
				return
			}

			reconnectAttempts++
			const isRestart = statusCode === DisconnectReason.restartRequired
			const wait = isRestart ? 500 : Math.min(30_000, 2500 * reconnectAttempts)
			log.warn(`conexao caiu (${reason}) — reconectando em ${(wait / 1000).toFixed(1)}s [tentativa ${reconnectAttempts}]`)
			onEvent({ type: 'reconnect', attempt: reconnectAttempts })
			cleanupSignals()
			try {
				sock.ev.removeAllListeners()
				sock.end(undefined)
			} catch {
				/* ignora */
			}
			await sleep(wait)
			if (stopped || healing) return
			createClient({ authMode, phoneNumber, onEvent, _attempt: isRestart ? 0 : reconnectAttempts }).catch((error) =>
				log.error(`reconexao falhou: ${error.message}`),
			)
		}
	})

	sock.ev.on('messages.update', (updates) => {
		for (const update of updates) {
			if (update.update?.messageStubType) continue
		}
	})

	sock.ev.on('groups.update', (updates) => {
		for (const u of updates) if (u?.id) invalidateGroupCache(u.id)
	})

	sock.ev.on('group-participants.update', async ({ id, participants, action }) => {
		if (id) invalidateGroupCache(id)
		if (action !== 'add' || !id?.endsWith('@g.us') || !participants?.length) return
		const cfg = groupStore.get('welcome', {})?.[id]
		if (!cfg?.enabled) return
		try {
			const meta = await sock.groupMetadata(id).catch(() => null)
			const groupName = meta?.subject || 'grupo'
			const template = cfg.message || '👋 Bem-vindo(a) {user} ao *{grupo}*!'
			for (const jid of participants) {
				const num = jidNumber(jid)
				const text = template.replace(/\{user\}/gi, `@${num}`).replace(/\{grupo\}/gi, groupName)
				await sock.sendMessage(id, { text, mentions: [jid] }).catch(() => {})
			}
		} catch {
			/* ignora falha eventual de boas-vindas */
		}
	})

	const shutdown = async () => {
		stopped = true
		connectSpin?.stop()
		cleanupSignals()
		await saveCreds().catch(() => {})
		flushProcessedIds()
		flushAll()
		try {
			sock.ev.removeAllListeners()
			sock.end(new Error('desligando'))
		} catch {
			/* ignora */
		}
	}
	const onSigint = () => {
		log.warn('encerrando (SIGINT)...')
		shutdown().finally(() => process.exit(0))
	}
	const onSigterm = () => {
		shutdown().finally(() => process.exit(0))
	}
	const cleanupSignals = () => {
		process.off('SIGINT', onSigint)
		process.off('SIGTERM', onSigterm)
	}
	process.once('SIGINT', onSigint)
	process.once('SIGTERM', onSigterm)

	return sock
}

/** Apaga a sessao salva (usado pelo --logout). */
export async function logoutSession() {
	const { state } = await useMultiFileAuthState(config.sessionDir)
	const sock = makeWASocket({ auth: state, logger: baileysLogger, printQRInTerminal: false })
	await sock.logout().catch(() => {})
	return true
}
