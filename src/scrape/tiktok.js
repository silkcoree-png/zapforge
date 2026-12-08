/**
 * TikTok — video sem marca d'agua, em HD quando disponivel, posts de fotos,
 * audio original e capa.
 *
 * Provedor principal: a API publica do tikwm, que devolve `play` (sem marca
 * d'agua), `hdplay` (quando o upload tem versao HD), `music` (audio) e, para
 * posts de fotos, o array `images`. Quando o HD nao existe, o bot avisa no
 * cabecalho e informa a resolucao real medida depois do download — em vez de
 * prometer 4K que a origem nao tem.
 */

import config from '../config.js'
import { HttpError, briefError, getJson, sleep } from '../utils/helpers.js'

const TIKTOK_URL = /tiktok\.com|douyin\.com|vt\.tiktok|vm\.tiktok|tiktokv/i

export const isTikTokUrl = (url) => TIKTOK_URL.test(String(url))

/**
 * @typedef {object} ResolvedMedia
 * @property {string} platform
 * @property {string} provider
 * @property {string} title
 * @property {string} author
 * @property {number} duration
 * @property {string|null} cover
 * @property {Array<{type:'video'|'image'|'audio', url:string, label?:string, quality?:string}>} items
 * @property {object} [raw]
 */

/** Consulta o tikwm; se ele reclamar de limite de requisicoes, espera um instante e tenta uma vez mais. */
async function query(endpoint) {
	for (let attempt = 1; ; attempt++) {
		const json = await getJson(endpoint, { timeout: 30_000 })
		if (json.code === 0 && json.data && typeof json.data === 'object') return json.data

		const message = typeof json.msg === 'string' ? json.msg : ''
		if (/limit|too many|frequen/i.test(message)) {
			if (attempt === 1) {
				await sleep(1_300)
				continue
			}
			throw new HttpError('muitas requisicoes ao servico do TikTok (limite de uso)', 429)
		}
		throw new Error(message ? briefError(message, 120) : 'o TikTok nao devolveu dados para este link')
	}
}

/**
 * @param {string} url
 * @returns {Promise<ResolvedMedia>}
 */
export async function resolve(url) {
	const endpoint = `${config.download.tiktokApi}?url=${encodeURIComponent(String(url ?? ''))}&hd=1`
	const data = await query(endpoint)
	const items = []

	// Post de fotos (carrossel)
	if (Array.isArray(data.images) && data.images.length) {
		for (const image of data.images) items.push({ type: 'image', url: normalize(image) })
	} else if (data.play || data.hdplay) {
		// Sempre o melhor stream SEM marca d'agua: `hdplay` quando existe,
		// senao `play`. O `wmplay` (marca d'agua queimada no video) nunca entra
		// — era ele que fazia o `.tiktok` mandar um segundo arquivo pior.
		const hd = typeof data.hdplay === 'string' && data.hdplay ? data.hdplay : ''
		const sd = typeof data.play === 'string' && data.play ? data.play : ''
		const best = hd || sd
		if (best) items.push({ type: 'video', url: normalize(best), quality: hd ? 'hd' : 'sd', label: hd ? 'HD' : 'SD' })
	}

	if (data.music) items.push({ type: 'audio', url: normalize(data.music), label: 'audio original' })

	// Descarta o que nao virou um link http(s) utilizavel.
	const usable = items.filter((item) => /^https?:\/\//i.test(item.url || ''))
	if (!usable.length) throw new Error('nenhuma midia encontrada neste post')

	const unique = [...new Map(usable.map((item) => [item.url, item])).values()]

	return {
		platform: 'tiktok',
		provider: 'tikwm',
		title: String(data.title || '').trim(),
		author: data.author?.unique_id ? `@${data.author.unique_id}` : String(data.author?.nickname || ''),
		duration: Number(data.duration) || 0,
		cover: typeof data.cover === 'string' && data.cover ? data.cover : null,
		items: unique,
		raw: data,
	}
}

/** Origem da API configurada (o tikwm costuma devolver caminhos relativos em alguns campos). */
const apiOrigin = () => {
	try {
		return new URL(config.download.tiktokApi).origin
	} catch {
		return 'https://tikwm.com'
	}
}

/** Torna absoluta uma URL relativa; qualquer coisa que nao seja texto vira vazio. */
function normalize(url) {
	if (typeof url !== 'string' || !url.trim()) return ''
	const clean = url.trim()
	if (/^https?:\/\//i.test(clean)) return clean
	return `${apiOrigin()}${clean.startsWith('/') ? '' : '/'}${clean}`
}

/** URL de busca a partir de um termo (usada para "baixar esse som/video"). */
export const searchUrl = (term) => `https://www.tiktok.com/search?q=${encodeURIComponent(term)}`
