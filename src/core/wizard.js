/**
 * Assistente interativo por Enquetes (`.iniciar`).
 *
 * Mantem:
 *   - historico curto da ultima midia/link enviado no chat
 *   - enquetes ativas aguardando voto (`pollUpdateMessage` -> `decryptPollVote`)
 *     com resolucao dinamica de PN/LID (creds.json, authState, key, grupo e onWhatsApp)
 *   - fallback por resposta numerica citada na enquete
 *   - modo "aguardando resposta" para capturar a proxima midia/link/texto
 */

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { decryptPollVote } from '@whiskeysockets/baileys'
import config from '../config.js'
import { log } from '../logger.js'
import { findCommand } from './registry.js'
import { extractText, mediaKind, normalizeJid, sendText, unwrapMessage } from '../wa/send.js'
import { scheduleDelete } from './handler.js'

const CONTEXT_TTL_MS = 3 * 60_000
const POLL_TTL_MS = 10 * 60_000
const WAIT_TTL_MS = 2 * 60_000

const URL_RE = /https?:\/\/[^\s<>"']+/i
const CANCEL_RE = /^(cancelar|cancela|parar|pare|sair|voltar|desistir|nao|não)$/i

/** Ultima midia ou link enviado por (chat:sender). */
const recentContext = new Map()

/** Ultimas midias por chat, em dois slots ('visual' e 'audio') — para juntar midias (ex.: .trocasom). */
const recentMedia = new Map()
const MEDIA_TTL_MS = 30 * 60_000

/** Enquetes ativas indexadas por `pollMsgId`. */
const activePolls = new Map()

/** Usuarios em modo de espera (chat:sender -> ...). */
const pendingWaits = new Map()

/** Cache em memoria PN <-> LID resolvidos durante a sessao. */
const lidCache = new Map()

const ctxKey = (chat, sender) => `${chat}:${normalizeJid(sender)}`

/**
 * Monta todas as variacoes de um conjunto de JIDs, sempre priorizando a forma
 * normalizada (sem `:device`), que e a esperada pelo HMAC/AAD do Poll Vote.
 */
function jidForms(...valores) {
	const out = []
	const push = (v) => {
		if (v && !out.includes(v)) out.push(v)
	}
	for (const valor of valores) {
		if (!valor) continue
		const str = String(valor)
		const norm = normalizeJid(str)
		push(norm)
		if (lidCache.has(norm)) push(lidCache.get(norm))
		if (lidCache.has(str)) push(lidCache.get(str))
		push(str)
	}
	return out
}

/** Le `me.id` e `me.lid` direto de `session/creds.json` como garantia extra. */
function readCredsMe() {
	try {
		const raw = fs.readFileSync(path.join(config.sessionDir, 'creds.json'), 'utf8')
		const creds = JSON.parse(raw)
		return creds?.me || null
	} catch {
		return null
	}
}

/** Consulta o servidor pelo LID correspondente a um PN (com cache). */
async function lookupLid(sock, jid) {
	if (!jid || !sock || typeof sock.onWhatsApp !== 'function') return null
	const norm = normalizeJid(jid)
	if (!norm || norm.endsWith('@lid') || norm.endsWith('@g.us')) return null
	if (lidCache.has(norm)) return lidCache.get(norm)
	try {
		const res = await sock.onWhatsApp(norm)
		const lid = res?.[0]?.lid ? normalizeJid(res[0].lid) : null
		if (lid) {
			lidCache.set(norm, lid)
			lidCache.set(lid, norm)
		}
		return lid
	} catch {
		return null
	}
}

/** Registra a ultima midia ou link enviado no chat (ignora mensagens do proprio bot). */
export function rememberUserContext(raw, chat, sender, isFromBot) {
	if (isFromBot || !raw?.message) return
	const content = unwrapMessage(raw.message)
	const kind = mediaKind(content)
	const text = extractText(raw.message)
	const url = text?.match(URL_RE)?.[0] || ''
	if (!kind && !url) return

	const key = ctxKey(chat, sender)
	recentContext.set(key, {
		at: Date.now(),
		message: raw,
		kind,
		url,
		text,
	})
}

/** Pega o contexto recente (citado tem prioridade sobre a mensagem anterior). */
export function getRecentContext(ctx, maxAgeMs = CONTEXT_TTL_MS) {
	if (ctx.quoted) {
		const qText = extractText(ctx.quoted.message)
		const qUrl = qText?.match(URL_RE)?.[0] || ''
		return {
			message: ctx.quoted.message,
			kind: ctx.quoted.kind,
			url: qUrl,
			text: qText,
			source: 'citada',
		}
	}
	const key = ctxKey(ctx.chat, ctx.sender)
	const entry = recentContext.get(key)
	if (entry && Date.now() - entry.at <= maxAgeMs) {
		return { ...entry, source: 'anterior' }
	}
	return null
}

/**
 * Baixa a ultima midia compativel que o usuario soltou no chat ha poucos
 * segundos sem marcar (fallback inteligente para `.s`, `.ss`, etc.).
 */
export async function downloadRecentMedia(ctx, allowedKinds = null, maxAgeMs = 45_000) {
	const direct = await ctx.downloadMedia()
	if (direct) return direct
	const recent = getRecentContext(ctx, maxAgeMs)
	if (!recent?.message || !recent.kind) return null
	if (allowedKinds && !allowedKinds.includes(recent.kind)) return null
	return ctx.downloadMedia({ message: recent.message })
}

/** Slot da memoria de midia: 'audio' ou 'visual' (figurinha/imagem/video). */
const mediaSlot = (kind) =>
	kind === 'audio' ? 'audio' : kind === 'sticker' || kind === 'image' || kind === 'video' ? 'visual' : null

/** Detecta a midia num conteudo de ENVIO (chaves amigaveis: audio/image/video/sticker). */
function outgoingMedia(content) {
	if (!content || typeof content !== 'object') return null
	const chaves = { audio: 'audio', image: 'image', video: 'video', sticker: 'sticker' }
	for (const [chave, kind] of Object.entries(chaves)) {
		const valor = content[chave]
		if (valor == null) continue
		const buffer = Buffer.isBuffer(valor) ? valor : Buffer.isBuffer(valor?.url) ? valor.url : null
		return {
			kind,
			buffer,
			mimetype: String(valor?.mimetype || content.mimetype || ''),
			fileName: String(valor?.fileName || content.fileName || ''),
		}
	}
	return null
}

/** Remove as entradas vencidas de vez em quando (os Buffers guardados precisam sair da memoria). */
let mediaSweepAt = 0
function sweepMedia(agora) {
	if (agora - mediaSweepAt < 60_000) return
	mediaSweepAt = agora
	for (const [chat, slots] of recentMedia) {
		for (const slot of Object.keys(slots)) {
			if (agora - slots[slot].at > MEDIA_TTL_MS) delete slots[slot]
		}
		if (!Object.keys(slots).length) recentMedia.delete(chat)
	}
}

function storeMedia(chat, slot, entrada) {
	if (!slot || !chat) return
	sweepMedia(Date.now())
	const atual = recentMedia.get(chat) || {}
	atual[slot] = entrada
	recentMedia.set(chat, atual)
}

/** Guarda a ultima midia recebida no chat (baixada depois pelo WAMessage guardado). */
export function rememberReceivedMedia(chat, message) {
	const kind = mediaKind(message)
	if (!kind) return
	storeMedia(chat, mediaSlot(kind), { at: Date.now(), kind, message, key: message?.key })
}

/**
 * Guarda a ultima midia que o bot enviou no chat (ex.: o audio do `.estourado`).
 * Quando os bytes ja vem em Buffer, guarda direto para nao precisar baixar de novo.
 *
 * @param {string} chat
 * @param {object} content Conteudo enviado ao `sendMessage` (`{ audio, image, ... }`).
 * @param {number} [limiteBytes] Ignora Buffers maiores que isso (protege a memoria).
 */
export function rememberSentMedia(chat, content, limiteBytes) {
	const info = outgoingMedia(content)
	if (!info) return
	if (info.buffer && limiteBytes && info.buffer.length > limiteBytes) return
	storeMedia(chat, mediaSlot(info.kind), { at: Date.now(), ...info, sent: true })
}

/** Recupera a ultima midia do slot ('visual' ou 'audio'), se ainda valida. */
export function getRecentMedia(chat, slot, maxAgeMs = MEDIA_TTL_MS) {
	const entrada = recentMedia.get(chat)?.[slot]
	return entrada && Date.now() - entrada.at <= maxAgeMs ? entrada : null
}

/** Envia uma enquete nativa do WhatsApp e registra o callback de voto. */
export async function sendWizardPoll(ctx, { title, options, onSelect, ttlMs = POLL_TTL_MS, keepPoll = false }) {
	const values = options.map((o) => o.label)
	const sent = await ctx.send({
		poll: {
			name: title,
			values,
			selectableCount: 1,
		},
	})
	const pollId = sent?.key?.id
	const encKey =
		sent?.message?.messageContextInfo?.messageSecret ||
		sent?.message?.pollCreationMessage?.encKey ||
		sent?.message?.pollCreationMessageV3?.encKey
	if (!pollId || !encKey) {
		log.warn('enquete enviada sem messageSecret — nao foi possivel escutar votos', 'wa')
		return sent
	}

	const hashToOption = new Map()
	for (const opt of options) {
		const hash = crypto.createHash('sha256').update(opt.label).digest('hex')
		hashToOption.set(hash, opt)
	}

	const meDisk = readCredsMe()
	const expiresAt = setTimeout(() => activePolls.delete(pollId), ttlMs)
	expiresAt.unref?.()

	activePolls.set(pollId, {
		chat: ctx.chat,
		owner: normalizeJid(ctx.sender),
		options,
		pollKey: sent.key,
		pollCreatorJids: jidForms(
			ctx.sock?.user?.lid,
			ctx.sock?.authState?.creds?.me?.lid,
			meDisk?.lid,
			ctx.sock?.user?.id,
			ctx.sock?.authState?.creds?.me?.id,
			meDisk?.id,
		),
		pollEncKey: encKey,
		hashToOption,
		onSelect,
		ctx,
		keepPoll,
		expiresAt,
	})
	return sent
}

function tryDecryptPairs(vote, pollId, encKey, creators, voters) {
	for (const creatorJid of creators) {
		for (const voterJid of voters) {
			try {
				const decrypted = decryptPollVote(vote, {
					pollCreatorJid: creatorJid,
					pollMsgId: pollId,
					pollEncKey: encKey,
					voterJid,
				})
				if (decrypted) return { decrypted, voterJid, creatorJid }
			} catch {
				/* tenta a proxima combinacao PN/LID */
			}
		}
	}
	return null
}

/** Trata um voto recebido em `pollUpdateMessage`. */
export async function handlePollVote(sock, raw) {
	const content = unwrapMessage(raw.message)
	const update = content?.pollUpdateMessage
	if (!update?.pollCreationMessageKey?.id || !update?.vote) return false

	const pollId = update.pollCreationMessageKey.id
	const poll = activePolls.get(pollId)
	if (!poll) {
		log.debug(`voto em enquete desconhecida (${pollId}) — expirada ou de outra sessao`)
		return false
	}

	// Reune dinamicamente todas as identidades possiveis do criador (inclui creds.json caso lid tenha chegado apos criar).
	const meDisk = readCredsMe()
	const creators = jidForms(
		...(poll.pollCreatorJids || []),
		sock?.user?.lid,
		sock?.authState?.creds?.me?.lid,
		meDisk?.lid,
		sock?.user?.id,
		sock?.authState?.creds?.me?.id,
		meDisk?.id,
		update.pollCreationMessageKey?.participantLid,
		update.pollCreationMessageKey?.participant,
		poll.pollKey?.participant,
	)

	// Reune identidades possiveis do votante (em DM proprio e em chats com terceiros/grupos).
	const baseVoters = jidForms(
		raw.key.participantLid,
		raw.key.senderLid,
		raw.key.participant,
		raw.key.participantPn,
		raw.key.senderPn,
		raw.key.remoteJid,
		raw.key.remoteJidAlt,
		raw.key.participantAlt,
		poll.owner,
		!poll.chat.endsWith('@g.us') ? poll.chat : null,
	)
	const voterForms = raw.key.fromMe ? jidForms(...creators, ...baseVoters) : baseVoters

	// Passada 1: rapida, com tudo que ja esta em memoria/disco.
	let match = tryDecryptPairs(update.vote, pollId, poll.pollEncKey, creators, voterForms)

	// Passada 2: se falhou, resolve LID via grupo ou USync (onWhatsApp) e tenta novamente.
	if (!match) {
		const extraCreators = [...creators]
		const extraVoters = [...voterForms]

		if (poll.chat.endsWith('@g.us')) {
			const meta = await sock.groupMetadata(poll.chat).catch(() => null)
			for (const p of meta?.participants || []) {
				const pId = p.id || p.jid
				const pLid = p.lid
				if (pId && pLid) {
					lidCache.set(normalizeJid(pId), normalizeJid(pLid))
					lidCache.set(normalizeJid(pLid), normalizeJid(pId))
				}
				const nums = [pId, pLid].filter(Boolean).map((j) => normalizeJid(j))
				if (nums.some((n) => voterForms.includes(n))) {
					for (const n of nums) if (!extraVoters.includes(n)) extraVoters.push(n)
				}
			}
		}

		for (const jid of [...creators]) {
			const lid = await lookupLid(sock, jid)
			if (lid && !extraCreators.includes(lid)) extraCreators.push(lid)
		}
		for (const jid of [...voterForms]) {
			const lid = await lookupLid(sock, jid)
			if (lid && !extraVoters.includes(lid)) extraVoters.push(lid)
		}
		if (raw.key.fromMe) {
			for (const c of extraCreators) if (!extraVoters.includes(c)) extraVoters.push(c)
		}

		match = tryDecryptPairs(update.vote, pollId, poll.pollEncKey, extraCreators, extraVoters)
		if (!match) {
			log.debug(
				`pollFail id=${pollId} fromMe=${raw.key.fromMe} creators=[${extraCreators.join(',')}] voters=[${extraVoters.join(',')}]`,
			)
			log.warn(`nao consegui decriptar o voto da enquete ${pollId}. votante=${extraVoters.join(', ') || '?'}`, 'wa')
			return true
		}
	}

	const selected = match.decrypted.selectedOptions || []
	if (!selected.length) return true

	const firstHex = Buffer.from(selected[0]).toString('hex')
	const chosen = poll.hashToOption.get(firstHex)
	if (!chosen) {
		log.warn(`voto na enquete ${pollId} nao bateu com nenhuma opcao`, 'wa')
		return true
	}

	clearTimeout(poll.expiresAt)
	activePolls.delete(pollId)
	if (!poll.keepPoll) sock.sendMessage(poll.chat, { delete: poll.pollKey }).catch(() => {})

	await poll.onSelect(chosen, match.voterJid)
	return true
}

/** Fallback: aceita resposta numerica (1..N) citando a enquete ativa caso o usuario prefira digitar. */
export async function handlePollQuotedReply(ctx, quotedId, text) {
	if (!quotedId || !text) return false
	const poll = activePolls.get(quotedId)
	if (!poll || poll.chat !== ctx.chat) return false
	const idx = Number.parseInt(text.trim(), 10) - 1
	if (!Number.isFinite(idx) || idx < 0 || idx >= poll.options.length) return false

	clearTimeout(poll.expiresAt)
	activePolls.delete(quotedId)
	ctx.sock.sendMessage(poll.chat, { delete: poll.pollKey }).catch(() => {})

	await poll.onSelect(poll.options[idx], ctx.sender)
	return true
}

/** Coloca o usuario em modo de espera pela proxima midia/link/texto. */
export async function waitForNextInput(ctx, { prompt, expect, commandName, extraArgs = [] }) {
	const key = ctxKey(ctx.chat, ctx.sender)
	const prev = pendingWaits.get(key)
	if (prev?.timer) clearTimeout(prev.timer)

	const sent = await ctx.reply(prompt)
	const promptKey = Array.isArray(sent) ? sent[0]?.key : sent?.key

	const timer = setTimeout(() => {
		pendingWaits.delete(key)
		if (promptKey) ctx.sock.sendMessage(ctx.chat, { delete: promptKey }).catch(() => {})
	}, WAIT_TTL_MS)
	timer.unref?.()

	pendingWaits.set(key, {
		expect, // 'media' | 'url' | 'text'
		commandName,
		extraArgs,
		promptKey,
		timer,
	})
}

/** Executa um comando programaticamente com contexto montado (usando midia/texto do wizard). */
export async function runWizardCommand(ctx, commandName, { targetMessage = null, argText = '' } = {}) {
	const command = findCommand(commandName)
	if (!command) return false

	const cleanArgText = String(argText || '').trim()
	const args = cleanArgText ? cleanArgText.split(/\s+/) : []

	const syntheticCtx = {
		...ctx,
		command,
		usedName: command.name,
		args,
		argText: cleanArgText,
		query: cleanArgText,
		downloadMedia: (options = {}) => {
			if (!options.message && targetMessage && options.which !== 'own') {
				return ctx.downloadMedia({ ...options, message: targetMessage })
			}
			return ctx.downloadMedia(options)
		},
	}

	try {
		await command.exec(syntheticCtx)
	} catch (error) {
		log.error(`wizard falha em .${command.name}: ${error?.stack || error?.message}`)
		const errSent = await sendText(ctx.sock, ctx.chat, `❌ erro em *.${command.name}*\n${String(error?.message || error).split('\n')[0]}`, {
			quoted: ctx.message,
		}).catch(() => null)
		scheduleDelete(ctx.sock, ctx.chat, errSent, 15_000)
	}
	return true
}

/** Verifica se o usuario tem uma espera ativa e consome a mensagem recebida. */
export async function consumePendingWait(ctx, raw) {
	const key = ctxKey(ctx.chat, ctx.sender)
	const wait = pendingWaits.get(key)
	if (!wait) return false

	const text = extractText(raw.message)
	const kind = mediaKind(unwrapMessage(raw.message))
	const url = text?.match(URL_RE)?.[0] || ''

	// Se o usuario mandou um comando com prefixo ou pediu para cancelar, encerra a espera.
	if (text && (CANCEL_RE.test(text.trim()) || ctx.prefixes?.some((p) => p && text.startsWith(p)))) {
		clearTimeout(wait.timer)
		pendingWaits.delete(key)
		if (wait.promptKey) ctx.sock.sendMessage(ctx.chat, { delete: wait.promptKey }).catch(() => {})
		if (CANCEL_RE.test(text.trim())) {
			await ctx.replyTemp('✖ operacao cancelada.', 6000).catch(() => {})
			return true
		}
		return false
	}

	if (wait.expect === 'media' && !kind) return false
	if (wait.expect === 'url' && !url) {
		const warn = await sendText(ctx.sock, ctx.chat, '⚠️ preciso de um link valido (http/https). manda o link ou digite *cancelar*.', {
			quoted: raw,
		}).catch(() => null)
		scheduleDelete(ctx.sock, ctx.chat, warn, 10_000)
		return true
	}
	if (wait.expect === 'text' && !text) return false

	clearTimeout(wait.timer)
	pendingWaits.delete(key)
	if (wait.promptKey) ctx.sock.sendMessage(ctx.chat, { delete: wait.promptKey }).catch(() => {})

	const argText = wait.expect === 'url' ? url : wait.expect === 'text' ? [...wait.extraArgs, text].filter(Boolean).join(' ') : wait.extraArgs.join(' ')
	await runWizardCommand(ctx, wait.commandName, {
		targetMessage: wait.expect === 'media' ? raw : null,
		argText,
	})
	return true
}
