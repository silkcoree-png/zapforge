/**
 * Instagram — Reels, posts, carrossel e IGTV.
 *
 * O Instagram fecha cada vez mais o acesso sem login, entao o bot trabalha com
 * uma cadeia de provedores, do mais confiavel para o mais improvisado:
 *
 *   1. Cobalt (se voce configurar uma instancia)
 *   2. templates de API cadastrados no .env (`DL_APIS_INSTAGRAM`)
 *   3. raspagem da pagina de embed (`/embed/captioned/`), que costuma liberar
 *      a midia de posts publicos sem cookie
 *   4. yt-dlp (tratado na camada de orquestracao, em scrape/index.js)
 *
 * Stories exigem sessao autenticada: nesse caso a mensagem de erro explica
 * como usar cookies com o yt-dlp.
 */

import { briefError, getText } from '../utils/helpers.js'
import { log } from '../logger.js'
import { cobaltResolve, collectMediaUrls, dedupe, tryTemplates } from './providers.js'

const IG_URL = /instagram\.com|instagr\.am/i
export const isInstagramUrl = (url) => IG_URL.test(String(url))

/** Extrai tipo e shortcode de qualquer formato de link. */
export function parseLink(url) {
	const stories = String(url).match(/instagram\.com\/stories\/([^/]+)\/(\d+)/i)
	if (stories) return { kind: 'stories', storyId: stories[2], username: stories[1] }

	const match = String(url).match(/instagram\.com\/(?:[^/]+\/)?(p|reel|reels|tv|share)\/([A-Za-z0-9_-]{5,})/i)
	if (!match) return null
	const kind = match[1].toLowerCase().replace(/s$/, '')
	return { kind, shortcode: match[2] }
}

const headers = () => ({
	Accept: 'text/html,application/xhtml+xml,*/*;q=0.8',
	'Accept-Language': 'en-US,en;q=0.9',
	'X-IG-App-ID': '936619743392459',
})

/**
 * @param {string} url
 * @returns {Promise<import('./tiktok.js').ResolvedMedia>}
 */
export async function resolve(url) {
	const link = parseLink(url)
	if (!link) throw new Error('link do Instagram nao reconhecido')
	if (link.kind === 'stories') {
		throw new Error(
			'stories do Instagram exigem login. Exporte seus cookies em cookies.txt, aponte COOKIES_FILE no .env e use *.dl <link>* (o yt-dlp usa os cookies).',
		)
	}

	const errors = []
	for (const attempt of [tryCobalt, tryTemplatesProvider, tryEmbed]) {
		try {
			const result = await attempt(url, link)
			if (result?.items?.length) return result
		} catch (error) {
			// Um provedor que falha nao impede o proximo; o detalhe completo vai para o log.
			log.debug(`instagram: ${attempt.name} falhou: ${error?.stack || error}`)
			errors.push(briefError(error, 120))
		}
	}
	throw new Error(`nao consegui extrair a midia do Instagram (${errors.slice(0, 2).join(' | ') || 'sem provedor configurado'})`)
}

async function tryCobalt(url) {
	const result = await cobaltResolve(url)
	return result ? { ...result, platform: 'instagram', title: '', author: '', duration: 0, cover: null } : null
}

async function tryTemplatesProvider(url) {
	const result = await tryTemplates('instagram', url)
	return result ? { ...result, platform: 'instagram', provider: 'api', duration: 0, cover: null } : null
}

/** Raspagem da pagina de embed, que nao exige login para posts publicos. */
async function tryEmbed(url, link) {
	const kind = link.kind === 'tv' ? 'tv' : link.kind === 'reel' ? 'reel' : 'p'
	const embedUrl = `https://www.instagram.com/${kind}/${link.shortcode}/embed/captioned/`
	const html = await getText(embedUrl, { headers: headers(), timeout: 25_000 })

	/** @type {Array<{type:'video'|'image',url:string}>} */
	const items = []
	const pushUnique = (type, raw) => {
		const clean = String(raw || '').replace(/\\u0026/g, '&').replace(/\\\//g, '/')
		if (!clean.startsWith('http')) return
		if (items.some((entry) => entry.url === clean)) return
		items.push({ type, url: clean })
	}

	// Campos diretos, quando presentes
	for (const match of html.matchAll(/"video_url":"(https:[^"]+)"/g)) pushUnique('video', match[1])
	for (const match of html.matchAll(/"display_url":"(https:[^"]+)"/g)) pushUnique('image', match[1])

	// Varredura generica do HTML (pega CDN do Instagram em qualquer formato)
	if (!items.length) {
		const found = collectMediaUrls(html)
		for (const video of found.videos) pushUnique('video', video)
		for (const image of found.images) pushUnique('image', image)
	}

	if (!items.length) throw new Error('pagina de embed nao expoe midia')

	const caption = (html.match(/"caption":"([^"]*)"/) || [])[1] || ''
	const username = (html.match(/"username":"([^"]+)"/) || [])[1] || ''

	return {
		platform: 'instagram',
		provider: 'embed',
		title: decode(caption).slice(0, 200),
		author: username ? `@${username}` : '',
		duration: 0,
		cover: null,
		items: dedupe(items),
	}
}

const decode = (text) =>
	String(text || '')
		.replace(/\\u[\dA-Fa-f]{4}/g, (match) => String.fromCharCode(Number.parseInt(match.slice(2), 16)))
		.replace(/\\n/g, ' ')
		.replace(/\\"/g, '"')
