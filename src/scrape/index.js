/**
 * Orquestracao de download.
 *
 * `resolveMedia` descobre a plataforma e roda uma cadeia de provedores ate um
 * deles devolver midia. `materializeItem` transforma um item "virtual" (URL ou
 * tarefa do yt-dlp) em um arquivo local, respeitando limite de tamanho.
 */

import fs from 'node:fs'
import { log } from '../logger.js'
import { HttpError, assertHttpUrl, briefError, errorText, removeFiles, withTimeout } from '../utils/helpers.js'
import { downloadToFile, sniffFile } from '../media/download.js'
import { cortarAudio } from '../media/recorte.js'
import { cobaltResolve, dedupe, tryTemplates } from './providers.js'
import * as tiktok from './tiktok.js'
import * as pinterest from './pinterest.js'
import * as instagram from './instagram.js'
import * as spotify from './spotify.js'
import * as ytdlp from './ytdlp.js'

const PLATFORMS = [
	['tiktok', /tiktok\.com|douyin\.com|tiktokv|vm\.tiktok|vt\.tiktok/i, 'https://www.tiktok.com/'],
	['instagram', /instagram\.com|instagr\.am/i, 'https://www.instagram.com/'],
	['pinterest', /pinterest\.[a-z.]+|pin\.it/i, 'https://www.pinterest.com/'],
	['spotify', /open\.spotify\.com|spotify\.link/i, 'https://open.spotify.com/'],
	['youtube', /youtube\.com|youtu\.be|music\.youtube/i, 'https://www.youtube.com/'],
	['facebook', /facebook\.com|fb\.watch|fb\.me|fb\.com/i, 'https://www.facebook.com/'],
	['twitter', /twitter\.com|x\.com|t\.co/i, 'https://x.com/'],
	['reddit', /reddit\.com|redd\.it/i, 'https://www.reddit.com/'],
	['twitch', /twitch\.tv/i, 'https://www.twitch.tv/'],
	['kwai', /kwai\.com|kw\.ai/i, 'https://www.kwai.com/'],
	['soundcloud', /soundcloud\.com/i, 'https://soundcloud.com/'],
	['vimeo', /vimeo\.com/i, 'https://vimeo.com/'],
]

/** Hosts extras cadastrados no .env: NOME|regex|referer  (separados por virgula). */
const EXTRA_HOSTS = (process.env.EXTRA_HOSTS || '')
	.split(',')
	.map((entry) => entry.trim())
	.filter(Boolean)
	.map((entry) => {
		const [name, pattern, referer] = entry.split('|')
		// Sem nome ou sem regex, `new RegExp(undefined)` casaria com QUALQUER link.
		if (!name?.trim() || !pattern?.trim()) return null
		try {
			return [name.trim(), new RegExp(pattern.trim(), 'i'), referer?.trim() || '']
		} catch {
			return null
		}
	})
	.filter(Boolean)

/**
 * Descobre a plataforma de uma URL.
 * @param {string} url
 * @returns {{ name: string, referer: string }}
 */
export function detectPlatform(url) {
	const text = String(url || '')
	for (const [name, pattern, referer] of [...PLATFORMS, ...EXTRA_HOSTS]) {
		if (pattern.test(text)) return { name, referer }
	}
	return { name: 'generic', referer: '' }
}

/** Nome amigavel para o cabecalho da mensagem. */
export function platformLabel(name) {
	const labels = {
		tiktok: 'TikTok',
		instagram: 'Instagram',
		pinterest: 'Pinterest',
		spotify: 'Spotify',
		youtube: 'YouTube',
		facebook: 'Facebook',
		twitter: 'X / Twitter',
		reddit: 'Reddit',
		twitch: 'Twitch',
		kwai: 'Kwai',
		soundcloud: 'SoundCloud',
		vimeo: 'Vimeo',
		generic: 'link',
	}
	return labels[name] || name
}

/**
 * @typedef {object} ResolvedMedia
 * @property {string} url Link original.
 * @property {string} platform
 * @property {string} provider
 * @property {string} title
 * @property {string} author
 * @property {number} duration
 * @property {string|null} cover
 * @property {Array<object>} items
 * @property {{ name: string, referer: string }} source
 */

/** Tempo maximo de cada elo da cadeia e de todos juntos (ms). */
const STEP_LIMITS = { native: 120_000, 'yt-dlp': 150_000, cobalt: 45_000, api: 120_000 }
const TOTAL_BUDGET_MS = 4 * 60_000

/**
 * Resolve um link em uma lista de midias, tentando varios provedores.
 *
 * Cada elo roda isolado: erro ou timeout de um e registrado (log completo no
 * terminal, resumo curto na mensagem final) e a cadeia segue para o proximo.
 * Se nenhum servir, lanca um erro unico e curto.
 *
 * @param {string} url
 * @param {{ mode?: 'video'|'audio'|'auto', preferYtDlp?: boolean }} [options]
 * @returns {Promise<ResolvedMedia>}
 */
export async function resolveMedia(url, options = {}) {
	const link = String(url ?? '').trim()
	if (!link) throw new Error('link nao reconhecido')

	const source = detectPlatform(link)
	const errors = []
	const startedAt = Date.now()

	const attempt = async (name, fn, limitKey = 'native') => {
		const remaining = TOTAL_BUDGET_MS - (Date.now() - startedAt)
		if (remaining <= 0) {
			errors.push(`${name}: tempo total esgotado (timeout)`)
			return null
		}
		try {
			const result = await withTimeout(fn(), Math.min(STEP_LIMITS[limitKey], remaining), name)
			if (!result?.items?.length) return null
			// Deduplica ANTES de decidir se o provedor serviu: itens virtuais
			// (yt-dlp) nao tem URL, mas continuam validos.
			const items = dedupe(result.items)
			if (!items.length) return null
			log.debug(`midia resolvida via ${name}`)
			// O yt-dlp devolve "generic"; quando a plataforma foi detectada, o
			// rotulo certo e ela (senao o cartao diria "link" num TikTok).
			const platform = result.platform && result.platform !== 'generic' ? result.platform : source.name
			return { ...result, items, source, url: link, platform }
		} catch (error) {
			log.warn(`provedor ${name} falhou (${source.name}): ${errorText(error)}`)
			if (error?.stack) log.debug(String(error.stack))
			errors.push(`${name}: ${briefError(error, 240)}`)
			return null
		}
	}

	let result = null

	// Raspadores nativos por plataforma (o mais rapido/especifico). O Spotify
	// fica de fora do yt-dlp porque ali nao ha midia baixavel.
	const NATIVE = {
		tiktok: () => tiktok.resolve(link),
		pinterest: () => pinterest.resolve(link),
		instagram: () => instagram.resolve(link),
		spotify: () => spotify.resolve(link),
	}
	const nativeStep = () => (NATIVE[source.name] ? attempt(source.name, NATIVE[source.name]) : null)
	const ytdlpStep = () => (source.name === 'spotify' ? null : attempt('yt-dlp', () => ytdlp.resolve(link), 'yt-dlp'))

	if (options.preferYtDlp && source.name !== 'spotify') {
		// Qualidade maxima: o yt-dlp puxa o melhor stream da origem, sem marca
		// d'agua. So aceita quando veio um video de verdade, para nao trocar um
		// carrossel de fotos por um audio solto.
		const viaYtDlp = await ytdlpStep()
		if (viaYtDlp && (options.mode !== 'video' || viaYtDlp.items.some((item) => item.type === 'video'))) result = viaYtDlp
		if (!result) result = await nativeStep()
	} else {
		result = await nativeStep()
		if (!result) result = await ytdlpStep()
	}

	if (!result) result = await attempt('cobalt', () => cobaltResolve(link), 'cobalt')
	if (!result) result = await attempt('api', () => tryTemplates(source.name, link), 'api')

	if (!result) {
		const detail = errors.slice(0, 3).join(' | ')
		throw new Error(`nao consegui baixar esse link.${detail ? `\n_tentativas:_ ${detail}` : ''}`, { cause: errors })
	}

	if (options.mode === 'audio') {
		const filtered = result.items.filter((item) => item.type === 'audio' || item.type === 'image')
		if (filtered.length) result.items = filtered
	}
	if (options.mode === 'video') {
		const filtered = result.items.filter((item) => item.type !== 'audio')
		if (filtered.length) result.items = filtered
	}

	return result
}

/** Mimetype aceito para envio: so o que o servidor declarou de video/audio/imagem. */
const usableMime = (contentType) => {
	const clean = String(contentType || '').split(';')[0].trim().toLowerCase()
	return /^(video|audio|image)\//.test(clean) ? clean : ''
}

const DEFAULT_MIME = { video: 'video/mp4', audio: 'audio/mpeg', image: 'image/jpeg' }

/** Cabecalhos de Referer/Origin a partir do referer da plataforma, ignorando valores invalidos. */
function refererHeaders(referer) {
	try {
		const origin = new URL(referer).origin
		return { Referer: referer, Origin: origin }
	} catch {
		return {}
	}
}

/**
 * Transforma um item resolvido em um arquivo local.
 * Em qualquer erro depois que o arquivo existe (HTML no lugar da midia,
 * arquivo vazio), o temporario e removido antes de propagar o erro.
 *
 * @param {object} item
 * @param {ResolvedMedia} resolved
 * @param {{ maxHeight?: number, section?: { inicio: number|null, fim: number|null } }} [options]
 * @returns {Promise<{ path: string, mimetype: string, kind: string, bytes: number }>}
 */
export async function materializeItem(item, resolved, options = {}) {
	if (!item || typeof item !== 'object') throw new Error('item de midia invalido')

	if (item.via === 'yt-dlp') {
		const mode = item.type === 'audio' ? 'audio' : 'video'
		const downloaded = await ytdlp.downloadItem(resolved.url, mode, { maxHeight: options.maxHeight, section: options.section })
		const bytes = size(downloaded.path)
		if (!bytes) {
			removeFiles(downloaded.path)
			throw new HttpError('download veio vazio', 204)
		}
		return { ...downloaded, bytes }
	}

	const mediaUrl = assertHttpUrl(item.url).href
	const referer = resolved.source?.referer || ''
	const downloaded = await downloadToFile(mediaUrl, {
		referer,
		prefix: resolved.platform,
		headers: referer ? refererHeaders(referer) : {},
	})

	try {
		if (sniffFile(downloaded.path) === 'html') {
			throw new Error('o servidor devolveu HTML em vez da midia (link expirado ou protegido)')
		}
		// Audio de URL direta: o recorte e feito aqui, no ffmpeg (o yt-dlp nao
		// participou desse download).
		if (options.section && item.type === 'audio') {
			const cortado = await cortarAudio(downloaded.path, options.section)
			const bytes = size(cortado)
			removeFiles(downloaded.path)
			return {
				path: cortado,
				mimetype: 'audio/mpeg',
				kind: 'audio',
				bytes,
			}
		}
		return {
			path: downloaded.path,
			mimetype: usableMime(downloaded.contentType) || DEFAULT_MIME[item.type] || DEFAULT_MIME.video,
			kind: item.type,
			bytes: downloaded.bytes,
		}
	} catch (error) {
		removeFiles(downloaded.path)
		throw error
	}
}

const size = (file) => {
	try {
		return fs.statSync(file).size
	} catch {
		return 0
	}
}

/** Reexporta os resolvedores individuais, para comandos especificos. */
export { tiktok, pinterest, instagram, spotify, ytdlp }
