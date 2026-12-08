/**
 * Ajudantes de envio e normalizacao de mensagens.
 */

import fs from 'node:fs'
import path from 'node:path'
import { Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { downloadContentFromMessage, getContentType, jidNormalizedUser } from '@whiskeysockets/baileys'
import config from '../config.js'
import { chunkText, removeFiles, tempPath } from '../utils/helpers.js'
import { log } from '../logger.js'

/** Desembrulha camadas comuns (efemera, ver-uma-vez, documento com legenda). */
export function unwrapMessage(message) {
	if (!message) return message
	let current = message
	for (let depth = 0; depth < 5; depth++) {
		const type = getContentType(current)
		if (!type) return current
		switch (type) {
			case 'ephemeralMessage':
			case 'viewOnceMessage':
			case 'viewOnceMessageV2':
			case 'viewOnceMessageV2Extension':
			case 'documentWithCaptionMessage':
				current = current[type].message
				break
			case 'editedMessage':
				current = current[type].message
				break
			default:
				return current
		}
	}
	return current
}

/** Extrai o texto de qualquer mensagem (inclusive legendas). */
export function extractText(message) {
	const content = unwrapMessage(message) || {}
	const direct =
		content.conversation ||
		content.extendedTextMessage?.text ||
		content.imageMessage?.caption ||
		content.videoMessage?.caption ||
		content.documentMessage?.caption ||
		content.buttonsResponseMessage?.selectedDisplayText ||
		content.listResponseMessage?.title ||
		content.templateButtonReplyMessage?.selectedDisplayText ||
		content.interactiveResponseMessage?.nativeFlowResponseMessage?.paramsJson ||
		''
	return typeof direct === 'string' ? direct.trim() : ''
}

/** Tipo "logico" da mensagem de midia. */
export function mediaKind(message) {
	const content = unwrapMessage(asContent(message))
	const type = getContentType(content || {})
	if (!type) return null
	if (type === 'imageMessage') return 'image'
	if (type === 'videoMessage') return 'video'
	if (type === 'audioMessage') return 'audio'
	if (type === 'stickerMessage') return 'sticker'
	if (type === 'documentMessage') return 'document'
	return null
}

const TYPE_FOR_DOWNLOAD = {
	imageMessage: 'image',
	videoMessage: 'video',
	audioMessage: 'audio',
	stickerMessage: 'sticker',
	documentMessage: 'document',
}

/** Reduz um WAMessage ao seu conteudo (IMessage), aceitando os dois formatos. */
function asContent(message) {
	if (!message) return message
	if (getContentType(message)) return message
	if (message.message) return message.message
	return message
}

/**
 * Baixa a midia de uma mensagem para um arquivo temporario, em streaming.
 * Nunca carrega o arquivo inteiro na memoria.
 *
 * Aceita tanto um WAMessage (com .message) quanto o proprio conteudo (IMessage).
 *
 * @param {import('@whiskeysockets/baileys').WAMessage|object} message
 * @param {object} [options]
 * @param {number} [options.maxBytes]
 * @param {string} [options.extension]
 * @returns {Promise<{ path: string, bytes: number, kind: string|null, mimetype: string, extension: string }|null>}
 */
export async function downloadMessageMedia(message, options = {}) {
	const content = unwrapMessage(asContent(message))
	const type = getContentType(content || {})
	if (!type || !TYPE_FOR_DOWNLOAD[type]) return null

	const content_ = content[type]
	const stream = await downloadContentFromMessage(content_, TYPE_FOR_DOWNLOAD[type])
	const mimetype = content_.mimetype || ''
	const extension =
		options.extension ||
		guessExtension(mimetype, type, content_.fileName) ||
		'.bin'
	const target = tempPath(extension, 'in')
	const maxBytes = options.maxBytes ?? config.media.maxDownloadBytes

	let written = 0
	const limiter = new Transform({
		transform(chunk, encoding, callback) {
			written += chunk.length
			if (written > maxBytes) {
				callback(new Error(`midia maior que o limite (${maxBytes} bytes)`))
				return
			}
			callback(null, chunk)
		},
	})
	try {
		await pipeline(stream, limiter, fs.createWriteStream(target))
	} catch (error) {
		removeFiles(target)
		throw error
	}

	return { path: target, bytes: written, kind: mediaKind(message), mimetype, extension }
}

/** Deduz a extensao pelo mimetype/nome. */
export function guessExtension(mimetype = '', type = '', fileName = '') {
	if (fileName && path.extname(fileName)) return path.extname(fileName)
	const clean = String(mimetype).split(';')[0].trim().toLowerCase()
	const map = {
		'image/jpeg': '.jpg',
		'image/png': '.png',
		'image/webp': '.webp',
		'image/gif': '.gif',
		'video/mp4': '.mp4',
		'video/3gpp': '.3gp',
		'video/quicktime': '.mov',
		'video/webm': '.webm',
		'audio/mpeg': '.mp3',
		'audio/mp4': '.m4a',
		'audio/ogg': '.ogg',
		'audio/ogg; codecs=opus': '.ogg',
		'audio/wav': '.wav',
		'application/pdf': '.pdf',
	}
	if (map[clean]) return map[clean]
	const fallback = { image: '.jpg', video: '.mp4', audio: '.ogg', sticker: '.webp', document: '.bin' }
	return fallback[type] || '.bin'
}

/**
 * Envia um texto, quebrando em varias mensagens quando passa do limite.
 * @param {import('@whiskeysockets/baileys').WASocket} sock
 * @param {string} jid
 * @param {string} text
 * @param {object} [options] Opcoes extras do sendMessage (quoted, mentions...).
 */
export async function sendText(sock, jid, text, options = {}) {
	const chunks = chunkText(text)
	const sent = []
	for (const chunk of chunks) {
		sent.push(await sock.sendMessage(jid, { text: chunk }, options))
	}
	return sent
}

/**
 * Envia um arquivo local como video/imagem/audio/documento, escolhendo o tipo
 * pelo mimetype. Devolve a mensagem enviada.
 */
export async function sendMedia(sock, jid, file, { mimetype = '', caption, ptt = false, fileName, asDocument = false, ...options } = {}) {
	const buffer = fs.readFileSync(file)
	const size = buffer.length
	const clean = String(mimetype).split(';')[0].trim().toLowerCase()
	const name = fileName || path.basename(file)

	if (asDocument || (size > 60 * 1024 * 1024 && !clean.startsWith('video'))) {
		return sock.sendMessage(jid, { document: buffer, mimetype: mimetype || 'application/octet-stream', fileName: name, caption }, options)
	}
	if (clean.startsWith('video/')) {
		return sock.sendMessage(jid, { video: buffer, mimetype: mimetype || 'video/mp4', caption, gifPlayback: false }, options)
	}
	if (clean.startsWith('audio/')) {
		return sock.sendMessage(jid, { audio: buffer, mimetype: mimetype || 'audio/mpeg', ptt, fileName: name }, options)
	}
	if (clean.startsWith('image/')) {
		return sock.sendMessage(jid, { image: buffer, mimetype: mimetype || 'image/jpeg', caption }, options)
	}
	return sock.sendMessage(jid, { document: buffer, mimetype: mimetype || 'application/octet-stream', fileName: name, caption }, options)
}

/** Normaliza um JID (removendo device) para comparacoes. */
export const normalizeJid = (jid) => {
	try {
		return jidNormalizedUser(jid)
	} catch {
		return jid
	}
}

/** Numero (somente digitos) de um JID. */
export const jidNumber = (jid) => normalizeJid(jid || '').split('@')[0].split(':')[0]

/** Menciona um usuario dentro de um texto. */
export const mention = (jid) => `@${jidNumber(jid)}`

/** Loga e ignora erros de limpeza. */
export function safeRemove(...files) {
	try {
		removeFiles(...files)
	} catch (error) {
		log.debug(`limpeza falhou: ${error.message}`)
	}
}
