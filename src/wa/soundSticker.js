/**
 * FIGURINHA COM SOM — o recurso do WhatsApp que toca um audio curto junto da figurinha.
 *
 * Formato no protocolo
 * --------------------
 * O WhatsApp NAO manda a figurinha com som no campo `stickerMessage` (26) do
 * nivel de cima. Ela viaja embrulhada num `FutureProofMessage` no campo **134**:
 *
 *   Message
 *    └─ 134 FutureProofMessage
 *         └─ 1 Message
 *              └─ 26 StickerMessage (WebP animado)
 *                   ├─ 24 = 0   (marcador obrigatorio)
 *                   └─ 26 AudioMessage (Ogg/Opus)
 *
 * Nem o campo 134 nem o audio dentro da figurinha existem no schema gerado do
 * Baileys, entao os bytes sao montados na mao e anexados na codificacao: este
 * modulo troca `proto.Message.encode` por uma versao que, apenas nas mensagens
 * marcadas com `SOUND_STICKER_BYTES`, escreve o envelope 134 no lugar do campo
 * 26. Todas as demais mensagens passam intactas pelo encoder original.
 *
 * Depois dos campos da figurinha vem o marcador `24 = 0` e so entao o audio no
 * campo 26. O audio NAO e uma mensagem de voz: vai como midia comum, sem `ptt`,
 * sem waveform e SEM `streamingSidecar` — e assim que o cliente real baixa o
 * audio pelo caminho normal de midia (receita confirmada na issue #2932 do
 * Baileys, testada em producao).
 *
 * Fluxo de envio
 * --------------
 *   1. sobe o WebP como figurinha animada;
 *   2. sobe o Ogg/Opus como midia de audio;
 *   3. monta a mensagem (citando a pedida, se houver) e retransmite com `relayMessage`.
 */

import fs from 'node:fs'
import { proto, prepareWAMessageMedia, generateWAMessageFromContent } from '@whiskeysockets/baileys'
import config from '../config.js'
import { log } from '../logger.js'
import { findBytesField, describeRawFields, parseRawFields } from './protobuf.js'

/** Numero do campo do audio dentro de `StickerMessage` (o mesmo numero da figurinha). */
export const STICKER_AUDIO_FIELD = 26

/** Numero do campo do envelope da figurinha com som dentro de `Message`. */
export const SOUND_WRAPPER_FIELD = 134

/** Numero do campo `message` dentro do `FutureProofMessage`. */
const FUTURE_PROOF_FIELD = 1

/** Numero do campo `stickerMessage` dentro de `Message`. */
const MESSAGE_STICKER_FIELD = 26

/** Marcador (varint = 0) que o cliente espera dentro da StickerMessage de som, antes do audio. */
const SOUND_MARKER_FIELD = 24

/**
 * Marca o `Message` que deve sair no formato sonoro. Um Symbol enumeravel de
 * proposito: sobrevive aos `{ ...mensagem }` que o Baileys faz ao copiar a
 * mensagem para os outros aparelhos e para cada destinatario, e o protobufjs
 * ignora chaves Symbol, entao a marca nunca vaza para o fio nem para outras
 * mensagens.
 */
export const SOUND_STICKER_BYTES = Symbol.for('zapforge.sound-sticker.wrapper')

const ENCODER_FLAG = Symbol.for('zapforge.sound-sticker.encoder')

/** Escreve um varint base-128. */
function varint(value) {
	const bytes = []
	do {
		let byte = value % 128
		value = Math.floor(value / 128)
		if (value) byte |= 0x80
		bytes.push(byte)
	} while (value)
	return Buffer.from(bytes)
}

/** Campo protobuf de tipo length-delimited (wire type 2). */
function lengthField(field, payload) {
	return Buffer.concat([varint(field * 8 + 2), varint(payload.length), payload])
}

/** Campo protobuf de tipo varint (wire type 0). */
function varintField(field, value) {
	return Buffer.concat([varint(field * 8), varint(value)])
}

/**
 * Monta os bytes do envelope 134: `FutureProofMessage.message` (1) contendo uma
 * `StickerMessage` (26) que carrega a `AudioMessage` no campo 26.
 *
 * @param {object} sticker `StickerMessage` ja enviada (WebP).
 * @param {object} audio `AudioMessage` ja enviada (Ogg/Opus).
 * @returns {Buffer}
 */
export function buildSoundStickerWrapper(sticker, audio) {
	// O campo 24 = 0 e o marcador que o cliente espera antes do audio. Sem ele a
	// figurinha ate e reconhecida como "com som", mas nao renderiza (fica cinza).
	const stickerBytes = Buffer.concat([
		proto.Message.StickerMessage.encode(sticker).finish(),
		varintField(SOUND_MARKER_FIELD, 0),
		lengthField(STICKER_AUDIO_FIELD, proto.Message.AudioMessage.encode(audio).finish()),
	])
	const innerMessage = lengthField(MESSAGE_STICKER_FIELD, stickerBytes)
	return lengthField(FUTURE_PROOF_FIELD, innerMessage)
}

/**
 * Instala o patch no encoder do protobuf. Seguro chamar mais de uma vez.
 *
 * @returns {boolean} true apenas na primeira instalacao.
 */
export function installSoundStickerPatch() {
	if (proto.Message.encode[ENCODER_FLAG]) return false

	const originalEncode = proto.Message.encode
	const patchedEncode = function (message, writer) {
		const wrapper = message?.[SOUND_STICKER_BYTES]
		if (!wrapper) return originalEncode.call(this, message, writer)
		// `stickerMessage` fica no objeto so para o Baileys marcar mediatype="sticker"
		// na stanza; o que realmente vai no fio e o envelope 134.
		const { stickerMessage: _visibleToBaileys, ...rest } = message
		const result = originalEncode.call(this, rest, writer)
		result.uint32(SOUND_WRAPPER_FIELD * 8 + 2).bytes(wrapper)
		return result
	}
	patchedEncode[ENCODER_FLAG] = true
	proto.Message.encode = patchedEncode
	return true
}

/**
 * Confere se a mensagem codificada realmente carrega o audio dentro da
 * figurinha, caminhando 134 -> 1 -> 26 -> 26.
 *
 * @param {Buffer} encoded
 * @returns {number|null} tamanho do audio embutido, ou null se ausente.
 */
export function soundStickerAudioSize(encoded) {
	const wrapper = findBytesField(parseRawFields(encoded), SOUND_WRAPPER_FIELD)
	if (!wrapper) return null
	const inner = findBytesField(parseRawFields(wrapper.payload), FUTURE_PROOF_FIELD)
	if (!inner) return null
	const sticker = findBytesField(parseRawFields(inner.payload), MESSAGE_STICKER_FIELD)
	if (!sticker) return null
	const audio = findBytesField(parseRawFields(sticker.payload), STICKER_AUDIO_FIELD)
	return audio ? audio.length : null
}

/** O JID com o qual "falamos". Em chats @lid, o proprio LID deve ser usado. */
function ownJidFor(sock, chatJid) {
	const me = sock.user || {}
	return chatJid.endsWith('@lid') && me.lid ? me.lid : me.id
}

/**
 * Sobe o audio e a figurinha e envia a figurinha com som.
 *
 * @param {import('@whiskeysockets/baileys').WASocket} sock
 * @param {string} chatJid
 * @param {object} params
 * @param {Buffer} params.webp Figurinha (WebP, ja com EXIF).
 * @param {string} params.oggPath Caminho do audio Ogg/Opus.
 * @param {number} params.seconds Duracao do audio em segundos (inteiro >= 1).
 * @param {boolean} [params.animated] Figurinha animada (padrao true).
 * @param {any} [params.quoted] Mensagem a citar.
 * @param {boolean} [params.debug] Imprime a mensagem crua de saida.
 */
export async function sendSoundSticker(sock, chatJid, { webp, oggPath, seconds, animated = true, quoted, debug = false }) {
	installSoundStickerPatch()

	const uploadOptions = { upload: sock.waUploadToServer }
	const audioSeconds = Math.max(1, Math.round(seconds))
	const ogg = fs.readFileSync(oggPath)

	// 1. a figurinha
	const uploadedSticker = await prepareWAMessageMedia({ sticker: webp, isAnimated: animated }, uploadOptions)
	const sticker = uploadedSticker.stickerMessage
	if (!sticker?.url) throw new Error('o upload da figurinha falhou')
	sticker.isAnimated = animated
	sticker.width = config.media.stickerSize
	sticker.height = config.media.stickerSize

	// 2. o audio, como midia comum (o Baileys ja preenche o mediaKeyTimestamp)
	const uploadedAudio = await prepareWAMessageMedia(
		{ audio: ogg, mimetype: config.media.audioMimetype, seconds: audioSeconds },
		uploadOptions,
	)
	const audio = uploadedAudio.audioMessage
	if (!audio?.url || !audio.mediaKey || !audio.fileEncSha256) throw new Error('o upload do audio falhou')

	// 3. monta a mensagem e marca para sair no formato 134 -> 1 -> 26 -> 26
	const content = generateWAMessageFromContent(
		chatJid,
		{ stickerMessage: sticker },
		{ quoted, userJid: ownJidFor(sock, chatJid) },
	)
	content.message[SOUND_STICKER_BYTES] = buildSoundStickerWrapper(content.message.stickerMessage, audio)

	// Verificacao: garante que o envelope e o audio sobreviveram ate a codificacao final.
	const encoded = Buffer.from(proto.Message.encode(content.message).finish())
	const embedded = soundStickerAudioSize(encoded)
	if (debug) log.debug(`mensagem de saida:\n${describeRawFields(encoded)}`)
	if (embedded === null) log.warn('o audio NAO foi embutido na figurinha; ela vai chegar muda')

	await sock.relayMessage(chatJid, content.message, { messageId: content.key.id })
	return { embedded, key: content.key, stickerBytes: webp.length, audioBytes: ogg.length }
}

/** Texto de erro amigavel quando o video nao tem audio para a figurinha. */
export const NO_AUDIO_MESSAGE =
	'este video nao tem trilha de audio — mande um video com som, ou use *.s* para uma figurinha sem audio.'