/**
 * Download de midia para arquivo, com streaming e limite de tamanho.
 *
 * Nunca carrega um video inteiro na memoria: o corpo da resposta e canalizado
 * direto para o disco. Se o arquivo ultrapassar `maxBytes`, o download e
 * abortado e o parcial e removido — evitando que um link malicioso (ou um
 * "4K" de verdade) encha o disco.
 */

import fs from 'node:fs'
import path from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import config from '../config.js'
import { HttpError, readBytes, removeFiles, request, tempPath } from '../utils/helpers.js'

/** Mapeia content-type para extensao. */
const EXTENSIONS = {
	'video/mp4': '.mp4',
	'video/quicktime': '.mov',
	'video/webm': '.webm',
	'audio/mpeg': '.mp3',
	'audio/mp4': '.m4a',
	'audio/aac': '.aac',
	'audio/ogg': '.ogg',
	'image/jpeg': '.jpg',
	'image/png': '.png',
	'image/webp': '.webp',
	'image/gif': '.gif',
}

const extensionFrom = (contentType = '', fallback = '.bin') => {
	const clean = String(contentType).split(';')[0].trim().toLowerCase()
	return EXTENSIONS[clean] || fallback
}

/**
 * @typedef {object} DownloadedFile
 * @property {string} path
 * @property {number} bytes
 * @property {string} contentType
 * @property {string} url
 */

/**
 * Baixa `url` para um arquivo temporario.
 *
 * @param {string} url
 * @param {object} [options]
 * @param {number} [options.maxBytes] Limite em bytes (default do .env).
 * @param {string} [options.extension] Forca uma extensao (ex.: ".mp4").
 * @param {Record<string,string>} [options.headers]
 * @param {string} [options.referer] Enviado como Referer (varios CDNs exigem).
 * @param {string} [options.prefix] Prefixo do nome temporario.
 * @param {number} [options.timeout] Timeout de conexao (ms).
 * @returns {Promise<DownloadedFile>}
 */
export async function downloadToFile(url, options = {}) {
	const {
		maxBytes = config.media.maxDownloadBytes,
		extension,
		headers = {},
		referer,
		prefix = 'dl',
		timeout = 60_000,
	} = options

	const response = await request(url, {
		headers: {
			Accept: '*/*',
			...(referer ? { Referer: referer } : {}),
			...headers,
		},
		timeout,
	})

	if (!response.ok) {
		throw new HttpError(`servidor respondeu HTTP ${response.status} para o download`, response.status)
	}
	if (!response.body) throw new HttpError('resposta sem corpo', response.status)

	const declared = Number(response.headers.get('content-length') || 0)
	if (declared && declared > maxBytes) {
		throw new HttpError(`arquivo grande demais (${declared} bytes > ${maxBytes})`, 413)
	}

	const contentType = response.headers.get('content-type') || ''
	const ext = extension || extensionFrom(contentType, path.extname(new URL(url).pathname) || '.bin')
	const target = tempPath(ext, prefix)

	let written = 0
	const counted = new TransformStream({
		transform(chunk, controller) {
			written += chunk.byteLength
			if (written > maxBytes) {
				controller.error(new HttpError(`download passou do limite de ${maxBytes} bytes`, 413))
				return
			}
			controller.enqueue(chunk)
		},
	})

	try {
		await pipeline(Readable.fromWeb(response.body.pipeThrough(counted)), fs.createWriteStream(target))
	} catch (error) {
		removeFiles(target)
		if (error instanceof HttpError) throw error
		throw new HttpError(`download interrompido: ${error.message}`, 0)
	}

	if (written === 0) {
		removeFiles(target)
		throw new HttpError('download veio vazio', 204)
	}

	return { path: target, bytes: written, contentType, url }
}

/** Baixa para memoria (use so em arquivos pequenos: imagem, preview, JSON). */
export async function downloadToBuffer(
	url,
	{ maxBytes = 32 * 1024 * 1024, headers = {}, referer, timeout = 30_000 } = {},
) {
	const response = await request(url, {
		headers: { Accept: '*/*', ...(referer ? { Referer: referer } : {}), ...headers },
		timeout,
		totalTimeout: timeout,
	})
	if (!response.ok) throw new HttpError(`HTTP ${response.status}`, response.status)
	const buffer = await readBytes(response, maxBytes)
	return { buffer, contentType: response.headers.get('content-type') || '' }
}

/**
 * Verifica o tipo real do arquivo baixado pela assinatura (magic bytes).
 * Barra o caso classico de um scraper que devolve HTML de erro.
 *
 * @param {string} file
 * @returns {'video'|'image'|'audio'|'webp'|'html'|'unknown'}
 */
export function sniffFile(file) {
	let fd
	try {
		fd = fs.openSync(file, 'r')
		const head = Buffer.alloc(16)
		fs.readSync(fd, head, 0, 16, 0)
		const ascii = head.toString('ascii')
		if (ascii.startsWith('RIFF') && ascii.slice(8, 12) === 'WEBP') return 'webp'
		if (head.subarray(4, 8).toString('ascii') === 'ftyp') return 'video'
		if (head[0] === 0x1a && head[1] === 0x45 && head[2] === 0xdf && head[3] === 0xa3) return 'video'
		if (head[0] === 0xff && head[1] === 0xd8) return 'image'
		if (head[0] === 0x89 && ascii.startsWith('\x89PNG')) return 'image'
		if (ascii.startsWith('GIF8')) return 'image'
		if (ascii.startsWith('OggS') || ascii.startsWith('ID3') || (head[0] === 0xff && (head[1] & 0xe0) === 0xe0)) return 'audio'
		if (/<(!doctype|html|\?xml)/i.test(head.toString('utf8').trim())) return 'html'
		return 'unknown'
	} catch {
		return 'unknown'
	} finally {
		if (fd !== undefined) fs.closeSync(fd)
	}
}
