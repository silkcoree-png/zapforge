/**
 * Leitura do container WebP (RIFF) e gravacao do chunk EXIF usado pelo
 * WhatsApp para guardar o nome/autor do pacote de figurinhas.
 *
 * O formato do chunk EXIF do WhatsApp e um TIFF minimo (little-endian) com uma
 * unica entrada de IFD na tag 0x5741 ("WA") do tipo UNDEFINED, cujo valor e o
 * JSON de metadados. E o mesmo layout escrito pelo wa-sticker-formatter e
 * aceito pelos clientes oficiais.
 */

import fs from 'node:fs'
import { runFfmpeg } from './ffmpeg.js'
import { removeFiles, tempPath } from '../utils/helpers.js'

const RIFF_HEADER = 12

/**
 * @typedef {object} WebpInfo
 * @property {number|null} width
 * @property {number|null} height
 * @property {boolean} animated
 * @property {number} frames
 * @property {number} durationMs
 * @property {number} duration Segundos.
 * @property {Array<{type: string, size: number, offset: number}>} chunks
 */

/** Verifica a assinatura "RIFF....WEBP". */
export function isWebp(buffer) {
	return (
		Buffer.isBuffer(buffer) &&
		buffer.length >= RIFF_HEADER &&
		buffer.toString('ascii', 0, 4) === 'RIFF' &&
		buffer.toString('ascii', 8, 12) === 'WEBP'
	)
}

/**
 * Le largura, altura, flag de animacao, numero de quadros e duracao total
 * percorrendo os chunks do arquivo.
 * @param {Buffer} buffer
 * @returns {WebpInfo|null}
 */
export function parseWebp(buffer) {
	if (!isWebp(buffer)) return null
	/** @type {WebpInfo} */
	const info = { width: null, height: null, animated: false, frames: 0, durationMs: 0, duration: 0, chunks: [] }

	let position = RIFF_HEADER
	while (position + 8 <= buffer.length) {
		const type = buffer.toString('ascii', position, position + 4)
		const size = buffer.readUInt32LE(position + 4)
		const dataStart = position + 8
		info.chunks.push({ type, size, offset: dataStart })

		if (type === 'VP8X' && dataStart + 10 <= buffer.length) {
			info.animated = Boolean(buffer[dataStart] & 0x02)
			info.width = 1 + buffer.readUIntLE(dataStart + 4, 3)
			info.height = 1 + buffer.readUIntLE(dataStart + 7, 3)
		} else if (type === 'ANMF' && dataStart + 15 <= buffer.length) {
			info.frames++
			info.durationMs += buffer.readUIntLE(dataStart + 12, 3)
		}
		position = dataStart + size + (size & 1)
	}
	info.duration = info.durationMs / 1000
	return info
}

/** Flags do chunk VP8X. */
const FLAG_ANIMATION = 0x02
const FLAG_EXIF = 0x08
const FLAG_ALPHA = 0x10

/** Monta os bytes EXIF (TIFF minimo) com o JSON de metadados. */
function buildExifChunk(metadata) {
	const json = Buffer.from(JSON.stringify(metadata), 'utf8')
	const header = Buffer.from([
		0x49, 0x49, 0x2a, 0x00, // "II*\0"  — TIFF little-endian
		0x08, 0x00, 0x00, 0x00, // offset do primeiro IFD = 8
		0x01, 0x00, // 1 entrada
		0x41, 0x57, // tag 0x5741 ("WA")
		0x07, 0x00, // tipo 7 = UNDEFINED
		0x00, 0x00, 0x00, 0x00, // quantidade de bytes do valor (preenchida abaixo)
		0x16, 0x00, 0x00, 0x00, // offset do valor = 22 (fim do cabecalho)
	])
	// O cliente do WhatsApp le o JSON usando este tamanho; com 0 ele ve metadado
	// vazio/invalido e a figurinha nao baixa. Mesmo layout do wa-sticker-formatter.
	header.writeUInt32LE(json.length, 14)
	return Buffer.concat([header, json])
}

/** Quebra o WebP em chunks { type, data }. Lanca erro se o arquivo estiver truncado. */
function readChunks(buffer) {
	const chunks = []
	let position = RIFF_HEADER
	while (position + 8 <= buffer.length) {
		const type = buffer.toString('ascii', position, position + 4)
		const size = buffer.readUInt32LE(position + 4)
		const dataStart = position + 8
		if (dataStart + size > buffer.length) throw new Error(`webp truncado no chunk ${type}`)
		chunks.push({ type, data: buffer.subarray(dataStart, dataStart + size) })
		position = dataStart + size + (size & 1)
	}
	return chunks
}

/** Largura, altura e alfa de um WebP "simples" (VP8 ou VP8L), sem VP8X. */
function bitstreamInfo(chunks) {
	const vp8 = chunks.find((chunk) => chunk.type === 'VP8 ')
	if (vp8 && vp8.data.length >= 10 && vp8.data[3] === 0x9d && vp8.data[4] === 0x01 && vp8.data[5] === 0x2a) {
		return { width: vp8.data.readUInt16LE(6) & 0x3fff, height: vp8.data.readUInt16LE(8) & 0x3fff, alpha: false }
	}
	const vp8l = chunks.find((chunk) => chunk.type === 'VP8L')
	if (vp8l && vp8l.data.length >= 5 && vp8l.data[0] === 0x2f) {
		const bits = vp8l.data.readUInt32LE(1)
		return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1, alpha: Boolean((bits >>> 28) & 1) }
	}
	return null
}

/** Serializa os chunks de volta num arquivo RIFF/WEBP com o tamanho certo. */
function writeChunks(chunks) {
	const parts = [Buffer.from('RIFF\0\0\0\0WEBP', 'latin1')]
	for (const { type, data } of chunks) {
		const header = Buffer.alloc(8)
		header.write(type, 0, 'ascii')
		header.writeUInt32LE(data.length, 4)
		parts.push(header, data)
		if (data.length & 1) parts.push(Buffer.alloc(1))
	}
	const out = Buffer.concat(parts)
	out.writeUInt32LE(out.length - 8, 4)
	return out
}

/**
 * Devolve uma copia do WebP com o chunk EXIF de metadados.
 *
 * Remonta o container no formato estendido: garante um VP8X (criando um quando o
 * arquivo e "simples"), liga a flag de EXIF nele, troca qualquer EXIF antigo pelo
 * novo (sem acumular) e deixa o EXIF depois dos dados de imagem, como manda a
 * especificacao. Sem a flag, decoders baseados em libwebp ignoram o EXIF e o
 * cliente do WhatsApp recusa o arquivo.
 *
 * @param {Buffer} webp
 * @param {object} metadata Ex.: { 'sticker-pack-name': '...', emojis: [...] }
 * @returns {Buffer}
 */
export function attachExif(webp, metadata) {
	if (!isWebp(webp)) throw new Error('arquivo nao e um WebP valido')
	const chunks = readChunks(webp)

	let vp8x = chunks.find((chunk) => chunk.type === 'VP8X')?.data
	const body = chunks.filter((chunk) => chunk.type !== 'VP8X' && chunk.type !== 'EXIF')

	if (vp8x && vp8x.length >= 10) {
		vp8x = Buffer.from(vp8x)
	} else {
		const size = bitstreamInfo(body)
		if (!size) throw new Error('arquivo nao e um WebP valido (sem dados de imagem)')
		vp8x = Buffer.alloc(10)
		vp8x[0] = size.alpha || body.some((chunk) => chunk.type === 'ALPH') ? FLAG_ALPHA : 0
		vp8x.writeUIntLE(size.width - 1, 4, 3)
		vp8x.writeUIntLE(size.height - 1, 7, 3)
	}
	vp8x[0] |= FLAG_EXIF
	if (body.some((chunk) => chunk.type === 'ANIM' || chunk.type === 'ANMF')) vp8x[0] |= FLAG_ANIMATION

	// EXIF vem antes do XMP, se houver; senao, no fim.
	const xmp = body.findIndex((chunk) => chunk.type === 'XMP ')
	const exif = { type: 'EXIF', data: buildExifChunk(metadata) }
	if (xmp === -1) body.push(exif)
	else body.splice(xmp, 0, exif)

	return writeChunks([{ type: 'VP8X', data: vp8x }, ...body])
}

/**
 * Confere se o WebP esta em ordem para virar figurinha. Devolve a lista de
 * problemas (vazia = ok). Pega o que o `readExif` permissivo deixaria passar.
 *
 * @param {Buffer} webp
 * @returns {string[]}
 */
export function webpProblems(webp) {
	if (!isWebp(webp)) return ['nao e um arquivo RIFF/WEBP']
	const problems = []
	if (webp.readUInt32LE(4) !== webp.length - 8) problems.push('tamanho do RIFF nao bate com o arquivo')

	let chunks
	try {
		chunks = readChunks(webp)
	} catch (error) {
		return [...problems, error.message]
	}

	const vp8x = chunks.find((chunk) => chunk.type === 'VP8X')
	const exifs = chunks.filter((chunk) => chunk.type === 'EXIF')
	if (exifs.length > 1) problems.push('mais de um chunk EXIF')
	if (exifs.length && !vp8x) problems.push('EXIF sem VP8X')
	if (vp8x && exifs.length && !(vp8x.data[0] & FLAG_EXIF)) problems.push('EXIF presente, mas a flag de EXIF do VP8X esta desligada')
	if (vp8x && chunks.some((chunk) => chunk.type === 'ANMF') && !(vp8x.data[0] & FLAG_ANIMATION)) problems.push('quadros animados, mas a flag de animacao do VP8X esta desligada')
	if (vp8x && chunks[0] !== vp8x) problems.push('VP8X nao e o primeiro chunk')

	for (const { data } of exifs) {
		const declared = data.length >= 22 ? data.readUInt32LE(14) : -1
		const json = data.subarray(22).toString('utf8')
		if (declared !== data.length - 22) problems.push(`tamanho do valor no EXIF (${declared}) nao bate com o JSON (${data.length - 22})`)
		try {
			JSON.parse(json)
		} catch {
			problems.push('o JSON do EXIF nao e valido')
		}
	}
	return problems
}

/** Le o JSON de metadados de um WebP (se houver chunk EXIF). */
export function readExif(webp) {
	const info = parseWebp(webp)
	if (!info) return null
	const chunk = info.chunks.find((entry) => entry.type === 'EXIF')
	if (!chunk) return null
	const raw = webp.subarray(chunk.offset, chunk.offset + chunk.size)
	const text = raw.toString('utf8')
	const start = text.indexOf('{')
	const end = text.lastIndexOf('}')
	if (start === -1 || end === -1) return null
	try {
		return JSON.parse(text.slice(start, end + 1))
	} catch {
		return null
	}
}

/** Metadados padrao no formato que o WhatsApp le. */
export function stickerMetadata({ pack, author, emojis = [], packId }) {
	return {
		'sticker-pack-id': packId || 'com.zapforge.sticker',
		'sticker-pack-name': pack,
		'sticker-pack-publisher': author,
		emojis: emojis.length ? emojis : ['🙂'],
		'android-app-store-link': 'https://play.google.com/store/apps/details?id=com.whatsapp',
		'ios-app-store-link': 'https://itunes.apple.com/app/whatsapp-messenger/id310633997',
	}
}

/**
 * Desempacota um WebP animado (`ANMF` chunks) em WebPs individuais estaticos
 * + arquivo `ffconcat` para que o FFmpeg possa ler cada quadro sem falhar com
 * "Decoding error: Invalid data found".
 *
 * @param {string} inputPath
 * @returns {{ animated: boolean, width: number|null, height: number|null, firstFrame: string|null, concatFile: string|null, uniform: boolean, frames: Array<{ path: string, x: number, y: number, w: number, h: number, durationSec: number }>, cleanup: () => void }}
 */
export function unpackAnimatedWebp(inputPath) {
	const buf = fs.readFileSync(inputPath)
	const info = parseWebp(buf)
	const files = []
	const cleanup = () => removeFiles(...files)

	if (!info || (!info.animated && info.frames <= 1)) {
		return {
			animated: false,
			width: info?.width || null,
			height: info?.height || null,
			firstFrame: null,
			concatFile: null,
			uniform: true,
			frames: [],
			cleanup,
		}
	}

	const canvasW = info.width || 512
	const canvasH = info.height || 512
	const frames = []
	let pos = RIFF_HEADER
	let uniform = true

	while (pos + 8 <= buf.length) {
		const type = buf.toString('ascii', pos, pos + 4)
		const size = buf.readUInt32LE(pos + 4)
		const ds = pos + 8
		if (type === 'ANMF' && ds + 16 < buf.length && ds + size <= buf.length) {
			const x = buf.readUIntLE(ds, 3) * 2
			const y = buf.readUIntLE(ds + 3, 3) * 2
			const w = 1 + buf.readUIntLE(ds + 6, 3)
			const h = 1 + buf.readUIntLE(ds + 9, 3)
			const durMs = Math.max(16, buf.readUIntLE(ds + 12, 3))
			const inner = buf.subarray(ds + 16, ds + size)
			if (x !== 0 || y !== 0 || w !== canvasW || h !== canvasH) uniform = false

			const vp8x = Buffer.alloc(10)
			const hasAlpha = inner.toString('ascii', 0, 4) === 'ALPH' || (buf[ds + 15] & 0x02) === 0
			vp8x[0] = hasAlpha ? FLAG_ALPHA : 0
			vp8x.writeUIntLE(w - 1, 4, 3)
			vp8x.writeUIntLE(h - 1, 7, 3)

			const vp8xHdr = Buffer.from([0x56, 0x50, 0x38, 0x58, 0x0a, 0x00, 0x00, 0x00])
			const body = Buffer.concat([Buffer.from('WEBP', 'ascii'), vp8xHdr, vp8x, inner])
			const riffHdr = Buffer.alloc(8)
			riffHdr.write('RIFF', 0, 'ascii')
			riffHdr.writeUInt32LE(body.length, 4)

			const fp = tempPath('.webp', `wfr${frames.length}`)
			fs.writeFileSync(fp, Buffer.concat([riffHdr, body]))
			files.push(fp)
			frames.push({ path: fp, x, y, w, h, durationSec: durMs / 1000 })
		}
		pos = ds + size + (size & 1)
	}

	if (!frames.length) {
		cleanup()
		return { animated: false, width: canvasW, height: canvasH, firstFrame: null, concatFile: null, uniform: true, frames: [], cleanup: () => {} }
	}

	const lines = ['ffconcat version 1.0']
	const esc = (p) => p.replace(/\\/g, '/').replace(/'/g, "'\\''")
	for (const fr of frames) {
		lines.push(`file '${esc(fr.path)}'`)
		lines.push(`duration ${fr.durationSec.toFixed(4)}`)
	}
	lines.push(`file '${esc(frames[frames.length - 1].path)}'`)
	const concatFile = tempPath('.txt', 'wconcat')
	fs.writeFileSync(concatFile, lines.join('\n'), 'utf8')
	files.push(concatFile)

	return {
		animated: true,
		width: canvasW,
		height: canvasH,
		firstFrame: frames[0].path,
		concatFile,
		uniform,
		frames,
		cleanup,
	}
}

/**
 * Converte um WebP animado em um arquivo intermediario legivel pelo FFmpeg
 * (`.mp4` para video/GIF ou `.mov` qtrle com alpha RGBA para figurinhas).
 * Se o WebP for estatico, devolve `null`.
 */
export async function animatedWebpToIntermediate(inputPath, { preserveAlpha = false } = {}) {
	const unpacked = unpackAnimatedWebp(inputPath)
	if (!unpacked.animated) {
		unpacked.cleanup()
		return null
	}

	const normFiles = []
	try {
		let concatTarget = unpacked.concatFile
		if (!unpacked.uniform) {
			const esc = (p) => p.replace(/\\/g, '/').replace(/'/g, "'\\''")
			const normLines = ['ffconcat version 1.0']
			const BATCH = 12
			const normPaths = []

			for (let start = 0; start < unpacked.frames.length; start += BATCH) {
				const slice = unpacked.frames.slice(start, start + BATCH)
				const args = []
				const filterParts = []
				const maps = []
				slice.forEach((fr, idx) => {
					args.push('-i', fr.path)
					const outPng = tempPath('.png', `wnorm${start + idx}`)
					normPaths.push(outPng)
					normFiles.push(outPng)
					filterParts.push(`[${idx}:v]format=rgba,pad=${unpacked.width}:${unpacked.height}:${fr.x}:${fr.y}:color=0x00000000[v${idx}]`)
					maps.push({ map: `[v${idx}]`, out: outPng })
				})
				args.push('-filter_complex', filterParts.join(';'))
				for (const m of maps) {
					args.push('-map', m.map, '-frames:v', '1', m.out)
				}
				await runFfmpeg(args)
			}

			for (let i = 0; i < unpacked.frames.length; i++) {
				normLines.push(`file '${esc(normPaths[i])}'`)
				normLines.push(`duration ${unpacked.frames[i].durationSec.toFixed(4)}`)
			}
			normLines.push(`file '${esc(normPaths[normPaths.length - 1])}'`)
			concatTarget = tempPath('.txt', 'wnormcat')
			fs.writeFileSync(concatTarget, normLines.join('\n'), 'utf8')
			normFiles.push(concatTarget)
		}

		const out = tempPath(preserveAlpha ? '.mov' : '.mp4', 'wdec')
		if (preserveAlpha) {
			await runFfmpeg([
				'-f', 'concat', '-safe', '0', '-i', concatTarget,
				'-vf', 'fps=24,format=rgba',
				'-c:v', 'qtrle', '-an', out,
			])
		} else {
			await runFfmpeg([
				'-f', 'concat', '-safe', '0', '-i', concatTarget,
				'-vf', 'fps=20,scale=trunc(iw/2)*2:trunc(ih/2)*2:flags=lanczos,format=yuv420p',
				'-c:v', 'libx264', '-preset', 'veryfast', '-crf', '22', '-movflags', '+faststart', '-an', out,
			])
		}
		return out
	} finally {
		unpacked.cleanup()
		removeFiles(...normFiles)
	}
}
