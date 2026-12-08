/**
 * Pinterest — video e imagem ("qualquer coisa do Pinterest").
 *
 * O site e um app React: os dados do pin sao montados no navegador e o bloco
 * `__PWS_DATA__` (que existe no HTML) nao traz a midia. Os endpoints internos
 * (`/resource/...`) recusam acesso anonimo. O que resta, e funciona bem, e a
 * pagina renderizada no servidor, que expoe o pin nas meta tags `og:image` /
 * `og:video` — e a partir dai a imagem pode ser elevada para `/originals/`.
 *
 * Por isso a estrategia e:
 *   1. `og:video` e URLs `v1.pinimg.com/videos/...mp4` -> video, se houver;
 *   2. `og:image` -> imagem do pin, elevada para a maior qualidade;
 *   3. varredura do HTML como complemento (carrossel), filtrando miniaturas de
 *      pins relacionados e cartoes sociais.
 */

import { briefError, errorText, getText, resolveRedirect } from '../utils/helpers.js'
import { log } from '../logger.js'
import { collectMediaUrls, dedupe, extractJsonScript, tryTemplates } from './providers.js'

const PIN_ID = /\/pin\/([a-z0-9-]+)/i

export const isPinterestUrl = (url) => /pinterest\.[a-z.]+|pin\.it/i.test(String(url))

/** Imagens que nao sao conteudo de pin: cartao social, capas de pasta, etc. */
const PINTEREST_JUNK = /(facebook_share_image|\/d53b014d86a6b6761bf649a0ed813c2b\.|custom_covers|board_thumbnail|_board_)/i

const headers = () => ({
	Accept: 'text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8',
	'Accept-Language': 'en-US,en;q=0.9',
	'Cache-Control': 'no-cache',
})

/* ───────────────────────── URLs e tamanhos ───────────────────────── */

/** Desescapa `\/` e `\u0026` que aparecem em JSON embutido no HTML. */
const unescapeUrl = (text) => String(text || '').replace(/\\u0026/g, '&').replace(/\\\//g, '/')

/** Diretorio de tamanho do Pinterest: "736x", "originals", "30x30_RS". */
const SIZE_DIR = /\/(?:\d+x\d+_RS|\d+x)\//

/** Sobe uma URL do Pinterest para a maior qualidade (`/originals/`). */
export function upgrade(url) {
	const clean = unescapeUrl(url).trim()
	if (!/^https?:\/\//i.test(clean)) return null
	if (!/pinimg\.com/i.test(clean)) return clean
	return clean.replace(SIZE_DIR, '/originals/')
}

/** Largura declarada na URL (ou um valor simbolico alto para `originals`). */
function declaredSize(url) {
	const match = url.match(/\/(\d+)x\d+(?:_RS)?\//) || url.match(/\/(\d+)x\//)
	if (match) return Number(match[1])
	return /originals/.test(url) ? 1_000_000 : 1000
}

/** Base canonica (sem o tamanho) para deduplicar variantes da mesma imagem. */
function canonicalBase(url) {
	return url.replace(/\/originals\//, '/').replace(SIZE_DIR, '/').replace(/_RS(?=\.[a-z]+)/i, '')
}

/** Fica com a melhor variante de cada imagem, descartando miniaturas. */
function preferOriginals(items) {
	const pick = (minSize) => {
		const best = new Map()
		for (const item of items) {
			if (PINTEREST_JUNK.test(item.url)) continue
			const size = declaredSize(item.url)
			if (size < minSize) continue
			const base = canonicalBase(item.url)
			const current = best.get(base)
			if (!current || size > current.size) best.set(base, { ...item, size })
		}
		return [...best.values()].sort((a, b) => b.size - a.size).map(({ size, ...item }) => item)
	}
	const filtered = pick(200)
	return filtered.length ? filtered : pick(0)
}

/* ───────────────────────── resolvedor ───────────────────────── */

/** Segue o redirect de links curtos (pin.it) ate a pagina do pin. */
export async function canonicalize(url) {
	if (/pin\.it/i.test(url)) return resolveRedirect(url)
	const match = String(url).match(PIN_ID)
	if (match) return `https://www.pinterest.com/pin/${extractId(match[1])}/`
	return url
}

/** O id numerico vem depois do ultimo "--" em slugs do tipo "titulo--123". */
const extractId = (segment) => segment.split('--').pop()

/**
 * @param {string} url
 * @returns {Promise<import('./tiktok.js').ResolvedMedia>}
 */
export async function resolve(url) {
	if (typeof url !== 'string' || !url.trim()) throw new Error('link do Pinterest nao reconhecido')
	const target = await canonicalize(url.trim())
	const html = await getText(target, { headers: headers(), timeout: 30_000 })
	const meta = extractMeta(html)

	/** @type {Array<{type:'video'|'image', url:string}>} */
	const items = []
	const seenBases = new Set()
	const push = (type, raw) => {
		const clean = upgrade(raw)
		if (!clean || PINTEREST_JUNK.test(clean)) return
		const key = `${type}:${canonicalBase(clean)}`
		if (seenBases.has(key)) return
		seenBases.add(key)
		items.push({ type, url: clean })
	}

	// 1. video
	if (meta.video) push('video', meta.video)
	for (const match of html.matchAll(/https?:\\?\/\\?\/v1\.pinimg\.com\\?\/videos\\?\/[^"'\s\\]+?\.mp4/gi)) push('video', match[0])
	for (const match of html.matchAll(/"video_url":"(https:[^"]+)"/g)) push('video', match[1])

	// 2. imagem principal do pin
	if (meta.image) push('image', meta.image)

	// 3. complemento: varredura do HTML (carrossel), sem miniaturas
	const json = extractJsonScript(html, '__PWS_DATA__') || extractJsonScript(html, '__INITIAL_STATE__')
	const found = collectMediaUrls(json ?? html)
	for (const video of found.videos) push('video', video)
	const images = preferOriginals(dedupe(found.images.map((entry) => ({ type: 'image', url: entry }))))
	for (const image of images.slice(0, 5)) push('image', image.url)

	if (!items.length) throw new Error('nao achei midia neste pin (talvez seja privado ou um pin so com link externo)')

	// Videos primeiro, imagens depois.
	const ordered = [...items.filter((entry) => entry.type === 'video'), ...items.filter((entry) => entry.type === 'image')]

	return {
		platform: 'pinterest',
		provider: 'html',
		title: meta.title,
		author: meta.author,
		duration: 0,
		cover: meta.image || null,
		items: ordered.length ? ordered : await tryLegacy(target),
	}
}

/** Meta tags basicas da pagina, usadas para o cabecalho e para o video. */
function extractMeta(html) {
	const meta = (property) => {
		const patterns = [
			new RegExp(`<meta[^>]+(?:property|name)="${property}"[^>]+content="([^"]*)"`, 'i'),
			new RegExp(`<meta[^>]+content="([^"]*)"[^>]+(?:property|name)="${property}"`, 'i'),
		]
		for (const pattern of patterns) {
			const match = html.match(pattern)
			if (match) return decodeEntities(match[1])
		}
		return ''
	}
	const pinId = (html.match(/"id":"(\d{6,})"/) || [])[1] || ''
	return {
		title: meta('og:title') || meta('twitter:title') || (pinId ? `Pinterest ${pinId}` : 'Pinterest'),
		author: meta('og:site_name') || 'Pinterest',
		image: meta('og:image') || meta('og:image:secure_url') || meta('twitter:image'),
		video: meta('og:video') || meta('og:video:secure_url') || '',
	}
}

const decodeEntities = (text) =>
	text
		.replace(/&quot;/g, '"')
		.replace(/&#0?39;/g, "'")
		.replace(/&amp;/g, '&')
		.replace(/&lt;/g, '<')
		.replace(/&gt;/g, '>')

/** Ultimo recurso: pede a pagina como XHR e varre a resposta. */
async function tryLegacy(target) {
	const response = await getText(target, { headers: { ...headers(), 'X-Requested-With': 'XMLHttpRequest' }, timeout: 25_000 }).catch((error) => {
		log.debug(`pinterest: tentativa legada falhou: ${errorText(error)}`)
		return ''
	})
	if (!response) return []
	const found = collectMediaUrls(response)
	const images = preferOriginals(dedupe(found.images.map((url) => ({ type: 'image', url }))))
	return [...found.videos.map((url) => ({ type: 'video', url })), ...images.map((entry) => ({ type: 'image', url: entry.url }))]
}

/**
 * Busca pins por termo. Devolve ate `limit` midias (videos primeiro).
 *
 * A busca do Pinterest e montada no cliente e os endpoints internos recusam
 * acesso anonimo — aqui tentamos o HTML e, se falhar, uma API cadastrada em
 * `DL_APIS_PINTEREST`.
 *
 * @param {string} term
 * @param {number} [limit]
 * @returns {Promise<Array<{type:string, url:string, title?:string}>>}
 */
export async function search(term, limit = 5) {
	const query = String(term ?? '').trim()
	if (!query) throw new Error('nada encontrado para esse termo')
	const max = Math.min(Math.max(Math.floor(Number(limit)) || 5, 1), 20)

	const domain = process.env.PINTEREST_DOMAIN || 'www.pinterest.com'
	const searchUrl = `https://${domain}/search/pins/?q=${encodeURIComponent(query)}`

	// Falha de rede/HTTP na pagina nao encerra a busca: ainda ha a API cadastrada.
	try {
		const html = await getText(searchUrl, { headers: headers(), timeout: 30_000 })
		const json = extractJsonScript(html, '__PWS_DATA__')
		const found = collectMediaUrls(json ?? html)

		const videos = dedupe(found.videos.map((entry) => ({ type: 'video', url: entry })))
		const images = preferOriginals(dedupe(found.images.map((entry) => ({ type: 'image', url: entry }))))
		const items = [...videos, ...images].slice(0, max)
		if (items.length) return items
	} catch (error) {
		log.warn(`pinterest: busca na pagina falhou: ${errorText(error)}`)
	}

	const viaApi = await tryTemplates('pinterest', searchUrl).catch((error) => {
		log.warn(`pinterest: API cadastrada falhou: ${briefError(error, 200)}`)
		return null
	})
	if (viaApi?.items?.length) return viaApi.items.slice(0, max)

	throw new Error(
		'a busca do Pinterest e montada no navegador e recusa acesso anonimo.\n' +
			'opcional: use *.pin <link>* com um pin especifico, ou cadastre DL_APIS_PINTEREST no .env.',
	)
}
