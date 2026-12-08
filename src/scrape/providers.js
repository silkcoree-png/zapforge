/**
 * Provedores de download.
 *
 * A ideia e nao depender de um servico unico (todos quebram algum dia). Cada
 * plataforma tenta uma cadeia de provedores, do mais rapido/especifico para o
 * mais generico:
 *
 *   1. endpoint proprio da plataforma (ex.: API do TikTok, HTML do Pinterest)
 *   2. yt-dlp local (cobre Instagram, Facebook, X, YouTube, e muito mais)
 *   3. instancia propria do Cobalt (opcional, configurada no .env)
 *   4. templates de API que VOCE pode cadastrar no .env
 *
 * Os templates sao URLs com o marcador `{url}`. Qualquer resposta JSON e
 * varrida recursivamente em busca de midia, entao praticamente qualquer API
 * publica serve:
 *
 *   DL_APIS_INSTAGRAM=https://minha-api.com/ig?url={url}
 *   DL_APIS_PINTEREST=https://minha-api.com/pin?url={url}
 */

import config from '../config.js'
import { briefError, getJson, postJson } from '../utils/helpers.js'

const VIDEO_EXT = /\.(mp4|mov|webm|mkv|m4v)(\?|$)/i
const IMAGE_EXT = /\.(jpe?g|png|webp|gif|avif)(\?|$)/i
const MEDIA_HOST = /(pinimg\.com|cdninstagram\.com|fbcdn\.net|tiktokcdn|ttwstatic|akamaized|cloudfront|video\.twimg|ytimg\.com|ggpht)/i
const JUNK = /(sprite|favicon|logo|avatar|profile|thumb(?!nail)|\/rsrc|\/webapp|\.js(\?|$)|\.css(\?|$))/i

/**
 * Percorre um JSON/HTML-embedded JSON e devolve todas as URLs de midia.
 * Ordena videos antes de imagens e descarta miniaturas/sprites obvios.
 *
 * @param {any} node
 * @param {{ videos?: string[], images: string[] }} [acc]
 * @returns {{ videos: string[], images: string[] }}
 */
export function collectMediaUrls(node, acc = { videos: [], images: [] }, depth = 0) {
	if (depth > 24 || node == null) return acc

	if (typeof node === 'string') {
		for (const url of node.match(/https?:\/\/[^\s"'<>\\)]+/g) || []) {
			const clean = url.replace(/\\u0026/g, '&').replace(/\\\//g, '/')
			if (JUNK.test(clean)) continue
			if (VIDEO_EXT.test(clean) || /\/videos?\//.test(clean)) {
				if (!acc.videos.includes(clean)) acc.videos.push(clean)
			} else if ((IMAGE_EXT.test(clean) && MEDIA_HOST.test(clean)) || /pinimg\.com\/originals/.test(clean)) {
				if (!acc.images.includes(clean)) acc.images.push(clean)
			}
		}
		return acc
	}

	if (Array.isArray(node)) {
		for (const entry of node) collectMediaUrls(entry, acc, depth + 1)
		return acc
	}

	if (typeof node === 'object') {
		// Video do Pinterest: video_list com varias qualidades.
		if (node.video_list && typeof node.video_list === 'object') {
			const ranked = Object.entries(node.video_list)
				.map(([key, value]) => ({ key, url: value?.url }))
				.filter((entry) => entry.url)
				.sort((a, b) => rankVideo(b.key) - rankVideo(a.key))
			for (const entry of ranked) if (!acc.videos.includes(entry.url)) acc.videos.push(entry.url)
		}
		for (const value of Object.values(node)) collectMediaUrls(value, acc, depth + 1)
	}
	return acc
}

/** Peso de qualidade de uma variante do Pinterest. */
function rankVideo(key) {
	const table = { V_HLSV4: 5, V_720P: 4, V_HLSV3_WEB: 3, V_HLSV3_MOBILE: 3, V_EXP7: 2, V_480P: 2 }
	return table[key] ?? 1
}

/** Extrai um bloco JSON embutido na pagina por id de <script>. */
export function extractJsonScript(html, id) {
	if (typeof html !== 'string' || !html) return null
	const marker = new RegExp(`<script[^>]+id="${id}"[^>]*>([\\s\\S]*?)<\\/script>`, 'i')
	const match = html.match(marker)
	if (!match) return null
	try {
		return JSON.parse(match[1])
	} catch {
		return null
	}
}

/**
 * POST JSON na instancia do Cobalt configurada (se houver).
 * Sem instancia configurada devolve null; com instancia, qualquer falha
 * (rede, timeout, HTTP de erro, resposta vazia/HTML) lanca um erro curto para
 * a cadeia registrar e seguir para o proximo provedor.
 */
export async function cobaltResolve(url) {
	if (!config.download.cobaltApi) return null
	const result = await postJson(
		config.download.cobaltApi.replace(/\/?$/, '/'),
		{ url, videoQuality: 'max', audioFormat: 'mp3' },
		{ timeout: 30_000, headers: { Accept: 'application/json' } },
	)
	const json = result.json
	if (!result.ok || !json) {
		const code = json?.error?.code || json?.error || json?.text
		throw new Error(`cobalt respondeu ${result.status}${code ? `: ${briefError(String(code), 80)}` : ''}`)
	}
	if (json.status === 'error') {
		const code = json.error?.code || json.error || 'erro'
		throw new Error(`cobalt recusou: ${briefError(String(code), 80)}`)
	}
	const found = collectMediaUrls(json)
	const items = [
		...(json.url ? [{ type: videoish(json.url) ? 'video' : 'audio', url: json.url }] : []),
		...found.videos.map((u) => ({ type: 'video', url: u })),
		...found.images.map((u) => ({ type: 'image', url: u })),
	]
	const unique = dedupe(items)
	return unique.length ? { provider: 'cobalt', title: json.filename || 'midia', items: unique } : null
}

const videoish = (url) => VIDEO_EXT.test(url)

/** Remove itens duplicados por URL, preservando os "virtuais" (sem URL). */
export function dedupe(items) {
	const seen = new Set()
	const out = []
	for (const item of items) {
		if (!item) continue
		// Itens virtuais (ex.: tarefas do yt-dlp) nao tem URL para comparar.
		if (!item.url) {
			out.push(item)
			continue
		}
		if (seen.has(item.url)) continue
		seen.add(item.url)
		out.push(item)
	}
	return out
}

/**
 * Templates de API cadastrados no .env para uma plataforma.
 * `DL_APIS_<PLATAFORMA>=url1,url2`
 */
export function templateProviders(platform) {
	const raw = process.env[`DL_APIS_${platform.toUpperCase()}`]
	if (!raw) return []
	return raw
		.split(',')
		.map((entry) => entry.trim())
		.filter((entry) => entry.includes('{url}'))
}

/**
 * Tenta cada template cadastrado, varrendo qualquer JSON por midia.
 * @param {string} platform
 * @param {string} url
 */
export async function tryTemplates(platform, url) {
	const errors = []
	const encoded = encodeURIComponent(String(url ?? ''))
	for (const template of templateProviders(platform)) {
		try {
			// Funcao como substituto: `$&` e afins no template nao sao interpretados.
			const json = await getJson(template.replace('{url}', () => encoded), { timeout: 25_000 })
			const found = collectMediaUrls(json)
			const items = dedupe([
				...found.videos.map((u) => ({ type: 'video', url: u })),
				...found.images.map((u) => ({ type: 'image', url: u })),
			])
			if (items.length) return { provider: templateHost(template), title: 'midia', items }
		} catch (error) {
			errors.push(`${templateHost(template)}: ${briefError(error, 120)}`)
		}
	}
	if (errors.length) throw new Error(errors.join(' | '))
	return null
}

const templateHost = (template) => {
	try {
		return new URL(template).host
	} catch {
		return 'api'
	}
}
