/**
 * Roteador de mensagens.
 *
 * Responsabilidades:
 *   - ignorar o que nao deve ser tratado (status, reacoes, protocolo)
 *   - desembrulhar mensagens efemeras / "ver uma vez"
 *   - decidir quem pode falar com o bot (modo publico / privado)
 *   - checar permissoes (dono, admin do grupo, admin do bot)
 *   - resolver o comando, aplicar cooldown e executar
 *   - antilink em grupos
 *   - responder erros de forma curta no chat e completa no terminal
 */

import { getContentType } from '@whiskeysockets/baileys'
import config from '../config.js'
import { log } from '../logger.js'
import { addWarn, clearWarns, countCommand, groupSettings, settings, statsStore } from '../store.js'
import { errorText, humanUptime, sleep } from '../utils/helpers.js'
import { extractText, mediaKind, normalizeJid, jidNumber, sendText, unwrapMessage } from '../wa/send.js'
import { resolve as resolveCommand, suggestCommand } from './registry.js'
import { barra } from '../ui/format.js'
import { reportIncident } from '../ai/repair.js'
import { consumePendingWait, handlePollQuotedReply, handlePollVote, rememberReceivedMedia, rememberUserContext } from './wizard.js'

/** Ids das mensagens que o proprio bot enviou (evita responder a si mesmo). */
const sentIds = new Set()
const MAX_SENT_IDS = 500

export function markSent(id) {
	if (!id) return
	sentIds.add(id)
	if (sentIds.size > MAX_SENT_IDS) sentIds.delete(sentIds.values().next().value)
}

export const wasSent = (id) => sentIds.has(id)

/** Cooldown por comando + usuario. */
const cooldowns = new Map()

/** Cache de metadados de grupo (evita uma chamada por mensagem). */
const groupCache = new Map()
const GROUP_TTL = 60_000

/** Invalida o cache de um grupo apos alteracoes de admin/membros/config. */
export function invalidateGroupCache(jid) {
	if (jid) groupCache.delete(jid)
}

async function groupMeta(sock, jid, force = false) {
	const cached = groupCache.get(jid)
	if (!force && cached && Date.now() - cached.at < GROUP_TTL) return cached.value
	const value = await sock.groupMetadata(jid).catch(() => null)
	groupCache.set(jid, { at: Date.now(), value })
	return value
}

/** Verifica se um participante (aceita PN, LID ou array de JIDs) e admin no grupo. */
function isParticipantAdmin(metadata, jids) {
	if (!metadata?.participants) return false
	const targets = new Set(
		(Array.isArray(jids) ? jids : [jids])
			.map((j) => jidNumber(j))
			.filter(Boolean),
	)
	if (!targets.size) return false
	return metadata.participants.some((participant) => {
		if (participant.admin !== 'admin' && participant.admin !== 'superadmin') return false
		const candidates = [participant.id, participant.jid, participant.lid, participant.phoneNumber]
		return candidates.some((c) => c && targets.has(jidNumber(c)))
	})
}

const LINK_PATTERN = /(https?:\/\/|www\.|chat\.whatsapp\.com\/|t\.me\/)/i

/** Extrai o `contextInfo` e `quoted` de uma mensagem ja desembrulhada. */
function extractQuoted(sock, raw, content) {
	const contextInfo = Object.values(content || {}).find((node) => node && typeof node === 'object' && node.contextInfo)?.contextInfo || null
	const meNumber = jidNumber(sock.user?.id || '')
	const meLidNumber = jidNumber(sock.user?.lid || '')

	const quoted = contextInfo?.quotedMessage
		? {
				key: {
					remoteJid: raw.key.remoteJid,
					fromMe: Boolean(
						contextInfo.participant &&
							(jidNumber(contextInfo.participant) === meNumber || (meLidNumber && jidNumber(contextInfo.participant) === meLidNumber)),
					),
					id: contextInfo.stanzaId,
					participant: contextInfo.participant,
				},
				message: contextInfo.quotedMessage,
				participant: contextInfo.participant,
				kind: mediaKind(contextInfo.quotedMessage),
			}
		: null

	return { quoted, mentions: contextInfo?.mentionedJid || [] }
}

/** Monta o objeto `ctx` uniforme para comandos normais e fluxos do wizard. */
function buildContext({
	sock,
	raw,
	chat,
	sender,
	isGroup,
	fromMe,
	isOwner,
	prefixes,
	quoted,
	mentions,
	metadata = null,
	isAdmin = false,
	isBotAdmin = false,
	text = '',
	args = [],
	argText = '',
	prefix = prefixes[0] || '.',
	usedName = '',
	command = null,
}) {
	return {
		sock,
		message: raw,
		chat,
		chatId: chat,
		sender,
		senderNumber: jidNumber(sender),
		isGroup,
		fromMe,
		isOwner,
		isAdmin,
		isBotAdmin,
		groupMeta: metadata,
		text,
		args,
		argText: argText || '',
		query: (argText || '').trim(),
		prefix,
		usedName,
		command,
		quoted,
		mentions,
		prefixes,
		uptime: process.uptime() * 1000,

		send: (content, options = {}) => sock.sendMessage(chat, content, options),
		reply: async (content, options = {}) => {
			if (typeof content === 'string') return sendText(sock, chat, content, { quoted: raw, ...options })
			return sock.sendMessage(chat, content, { quoted: raw, ...options })
		},
		/** Envia e apaga automaticamente depois de `delayMs` (se autoDelete estiver ligado). */
		sendTemp: async (content, delayMs = 15_000, options = {}) => {
			const sent = await sock.sendMessage(chat, content, options)
			scheduleDelete(sock, chat, sent, delayMs)
			return sent
		},
		/** Responde e apaga automaticamente depois de `delayMs` (se autoDelete estiver ligado). */
		replyTemp: async (content, delayMs = 15_000, options = {}) => {
			const sent =
				typeof content === 'string'
					? await sendText(sock, chat, content, { quoted: raw, ...options })
					: await sock.sendMessage(chat, content, { quoted: raw, ...options })
			scheduleDelete(sock, chat, sent, delayMs)
			return sent
		},
		react: (emoji) => sock.sendMessage(chat, { react: { text: emoji, key: raw.key } }).catch(() => {}),
		presence: (state = 'composing') => sock.sendPresenceUpdate(state, chat).catch(() => {}),
		/** Envia o primeiro quadro e anima editando a mesma mensagem no chat. */
		animate: async (frames = [], delayMs = 450, options = {}) => {
			if (!frames.length) return null
			const first = await sendText(sock, chat, frames[0], { quoted: raw, ...options })
			const key = first?.[0]?.key
			if (!key) return null
			for (let i = 1; i < frames.length; i++) {
				await sleep(delayMs)
				await sock.sendMessage(chat, { text: frames[i], ...options, edit: key }).catch(() => {})
			}
			return first[0]
		},
		downloadMedia: (options = {}) => {
			const target = options.message || (options.which === 'own' || !quoted ? raw : quoted.message)
			return downloadMessageMedia(target, options)
		},
		log: (message) => log.info(message, 'cmd'),
	}
}

/**
 * Trata uma mensagem recebida.
 *
 * @param {import('@whiskeysockets/baileys').WASocket} sock
 * @param {import('@whiskeysockets/baileys').WAMessage} raw
 */
export async function handleMessage(sock, raw) {
	if (!raw?.message || !raw.key?.remoteJid) return
	if (wasSent(raw.key.id)) return

	const chat = raw.key.remoteJid
	const fromMe = Boolean(raw.key.fromMe)
	const isGroup = chat.endsWith('@g.us')

	const content = unwrapMessage(raw.message)
	const type = getContentType(content || {})

	if (type === 'pollUpdateMessage') {
		await handlePollVote(sock, raw).catch((error) => log.debug(`pollUpdate: ${error.message}`))
		return
	}

	// Reacoes, protocolo, recibos e afins nao sao comandos.
	if (!type || ['protocolMessage', 'reactionMessage', 'senderKeyDistributionMessage'].includes(type)) return
	if (chat === 'status@broadcast') return

	// Guarda a ultima midia recebida no chat (audio/figurinha) para juntar midias depois.
	rememberReceivedMedia(chat, raw)

	statsStore.set('messages', (statsStore.get('messages', 0) || 0) + 1)

	const sender = fromMe
		? normalizeJid(sock.user?.id || raw.key.participant || chat)
		: normalizeJid(raw.key.participant || chat)
	const senderNum = jidNumber(sender)
	const meLidNum = jidNumber(sock.user?.lid || '')
	const isOwner = Boolean(config.ownerNumber)
		? senderNum === config.ownerNumber || (Boolean(meLidNum) && senderNum === meLidNum)
		: fromMe

	const mode = settings.get('mode', 'public')
	if (mode === 'self' && !isOwner && !fromMe) return

	const text = extractText(raw.message)

	// ── antilink ────────────────────────────────────────────────
	if (isGroup && text && LINK_PATTERN.test(text)) {
		const handled = await handleAntilink(sock, raw, chat, sender, isOwner, text)
		if (handled) return
	}

	const prefixes = [settings.get('prefix', config.prefixes[0]), ...config.prefixes].filter(Boolean)
	const uniquePrefixes = [...new Set(prefixes)]
	const { quoted, mentions } = extractQuoted(sock, raw, content)

	// Se o usuario esta no modo de espera do `.iniciar`, consome a midia/link/texto dele.
	const waitCtx = buildContext({
		sock,
		raw,
		chat,
		sender,
		isGroup,
		fromMe,
		isOwner,
		prefixes: uniquePrefixes,
		quoted,
		mentions,
		text,
	})
	const consumed = await consumePendingWait(waitCtx, raw)
	if (consumed) return

	// Fallback: se o usuario respondeu uma enquete ativa do .iniciar com o numero da opcao (1..N).
	if (quoted?.key?.id && text && /^\d{1,2}$/.test(text.trim())) {
		const pollHandled = await handlePollQuotedReply(waitCtx, quoted.key.id, text)
		if (pollHandled) return
	}

	// Guarda a ultima midia/link enviado no chat caso o usuario digite `.iniciar` em seguida.
	if (!text || !uniquePrefixes.some((p) => p && text.startsWith(p))) {
		rememberUserContext(raw, chat, sender, false)
	}

	// ── comando ────────────────────────────────────────────────
	const allowNoPrefix = (mode === 'self' || isOwner) && settings.get('ownerNoPrefix', config.ownerNoPrefix)
	const parsed = resolveCommand(text, uniquePrefixes, allowNoPrefix && Boolean(text))
	if (!parsed) {
		const usedPref = uniquePrefixes.find((p) => p && text.startsWith(p))
		if (usedPref) {
			const token = text.slice(usedPref.length).trim().split(/\s+/)[0]
			const suggestion = suggestCommand(token)
			if (suggestion) replyNotice(sock, chat, raw, `🔎 quis dizer \`${usedPref}${suggestion}\`?`).catch(() => {})
		}
		return
	}

	const { command, args, argText, prefix, usedName } = parsed
	if (command.ownerOnly && !isOwner) return replyNotice(sock, chat, raw, 'esse comando e so do dono do bot.')

	const metadata = isGroup ? await groupMeta(sock, chat) : null
	const senderCandidates = [sender, raw.key.participant, raw.key.participantAlt, raw.key.participantPn, raw.key.participantLid]
	const botCandidates = [sock.user?.id, sock.user?.lid]
	const isAdmin = isGroup ? isParticipantAdmin(metadata, senderCandidates) : false
	const isBotAdmin = isGroup ? isParticipantAdmin(metadata, botCandidates) : false

	if (command.groupOnly && !isGroup) return replyNotice(sock, chat, raw, 'esse comando so funciona em grupo.')
	if (command.adminOnly && !(isAdmin || isOwner)) return replyNotice(sock, chat, raw, 'so administradores podem usar esse comando.')
	if (command.botAdmin && isGroup && !isBotAdmin) return replyNotice(sock, chat, raw, 'preciso ser admin do grupo para fazer isso.')

	// ── cooldown ───────────────────────────────────────────────
	const cooldownKey = `${command.name}:${sender}`
	const last = cooldowns.get(cooldownKey) || 0
	const wait = (command.cooldown || 2500) - (Date.now() - last)
	if (wait > 0 && !isOwner) {
		return replyNotice(sock, chat, raw, `calma la — espera ${(wait / 1000).toFixed(1)}s para usar *.${command.name}* de novo.`)
	}
	cooldowns.set(cooldownKey, Date.now())

	let presenceSent = false
	const presenceTimer = setTimeout(() => {
		presenceSent = true
		sock.sendPresenceUpdate('composing', chat).catch(() => {})
	}, 700)

	const ctx = buildContext({
		sock,
		raw,
		chat,
		sender,
		isGroup,
		fromMe,
		isOwner,
		prefixes: uniquePrefixes,
		quoted,
		mentions,
		metadata,
		isAdmin,
		isBotAdmin,
		text,
		args,
		argText,
		prefix,
		usedName,
		command,
	})

	try {
		await sock.readMessages([raw.key]).catch(() => {})
		const started = Date.now()
		await command.exec(ctx)
		countCommand(command.name)
		log.info(`${command.name}${ctx.argText ? ` ${ctx.argText}` : ''} · ${jidNumber(sender)} · ${Date.now() - started}ms`, 'cmd')
	} catch (error) {
		const errMsg = errorText(error)
		if (/Connection Closed|Timed Out|Stream Errored/i.test(errMsg)) {
			log.warn(`conexao oscilou durante .${command.name} (${errMsg.split('\n')[0]}) — reconectando...`)
			return
		}
		log.error(`falha em .${command.name}: ${error.stack || errMsg}`)
		const short = errMsg.split('\n')[0].slice(0, 250)
		const errSent = await sendText(sock, chat, `❌ erro em *.${command.name}*\n${short}`, { quoted: raw }).catch(() => null)
		scheduleDelete(sock, chat, errSent, 15_000)
		// Alimenta o auto-reparo (ignorado se a IA estiver desligada).
		try {
			reportIncident({ command: command.name, error, chat, text: ctx.text })
		} catch (reportError) {
			log.debug(`nao consegui reportar o incidente: ${reportError.message}`)
		}
	} finally {
		clearTimeout(presenceTimer)
		if (presenceSent) sock.sendPresenceUpdate('paused', chat).catch(() => {})
	}
}

/** Agenda a exclusao automatica de uma mensagem temporaria do bot. */
export function scheduleDelete(sock, chat, sent, delayMs = 15_000) {
	if (!sent || !delayMs || delayMs <= 0) return
	if (!settings.get('autoDelete', true)) return
	const list = Array.isArray(sent) ? sent : [sent]
	for (const item of list) {
		const key = item?.key
		if (!key?.id) continue
		const timer = setTimeout(() => {
			sock.sendMessage(chat, { delete: key }).catch(() => {})
		}, delayMs)
		timer.unref?.()
	}
}

async function replyNotice(sock, chat, raw, text) {
	const sent = await sendText(sock, chat, text, { quoted: raw }).catch(() => null)
	scheduleDelete(sock, chat, sent, 10_000)
}

/** Remove link de grupo nao autorizado e aplica advertencia com barra de avisos. */
async function handleAntilink(sock, raw, chat, sender, isOwner, text) {
	if (isOwner) return false
	const state = groupSettings(chat)
	if (!state.antilink) return false
	const metadata = await groupMeta(sock, chat)
	if (!metadata) return false
	const senderCandidates = [sender, raw.key.participant, raw.key.participantAlt, raw.key.participantPn, raw.key.participantLid]
	if (isParticipantAdmin(metadata, senderCandidates)) return false
	const botIsAdmin = isParticipantAdmin(metadata, [sock.user?.id, sock.user?.lid])
	if (botIsAdmin) {
		await sock.sendMessage(chat, { delete: raw.key }).catch(() => {})
	}
	const total = addWarn(chat, sender)
	const msg = await sendText(
		sock,
		chat,
		`🚫 @${jidNumber(sender)} enviou link proibido!\n▸ *avisos:* \`[${barra(total, 3, 6)}] ${total}/3\``,
		{ quoted: raw, mentions: [sender] },
	).catch(() => null)
	scheduleDelete(sock, chat, msg, 18_000)
	if (total >= 3 && botIsAdmin) {
		await sock.groupParticipantsUpdate(chat, [sender], 'remove').catch(() => {})
		clearWarns(chat, sender)
		invalidateGroupCache(chat)
		await sendText(sock, chat, `👢 @${jidNumber(sender)} atingiu 3 avisos por links e foi removido.`, { mentions: [sender] }).catch(() => {})
	}
	return true
}

/** Formata o uptime do processo. */
export const uptimeText = (startedAt = 0) => humanUptime(Date.now() - startedAt)
