/**
 * Spotify — metadados da faixa + preview de 30 segundos.
 *
 * O Spotify nao entrega o audio na API publica sem OAuth. O que funciona sem
 * nenhuma chave: pegar titulo, artista e capa pelo endpoint oEmbed oficial e,
 * em seguida, localizar a mesma faixa no catalogo da Apple (iTunes Search), que
 * oferece um preview de 30s em MP3 aberto. O resultado e uma "ficha" bonita com
 * a capa e o trecho da musica.
 */

import { briefError, getJson } from '../utils/helpers.js'
import { log } from '../logger.js'

const SPOTIFY_URL = /open\.spotify\.com|spotify\.link/i
export const isSpotifyUrl = (url) => SPOTIFY_URL.test(String(url))

/** So aceita links http(s); o resto vira null. */
const httpUrl = (value) => (typeof value === 'string' && /^https?:\/\//i.test(value.trim()) ? value.trim() : null)

const TYPE_NAMES = { track: 'Faixa', album: 'Album', playlist: 'Playlist', artist: 'Artista', episode: 'Episodio' }

/**
 * @param {string} url
 * @returns {Promise<object>}
 */
export async function resolve(url) {
	const oembed = await getJson(`https://open.spotify.com/oembed?url=${encodeURIComponent(String(url ?? ''))}`, { timeout: 20_000 })
	const rawTitle = decodeHtml(oembed.title || '')
	const provider = String(oembed.provider_name || 'Spotify')
	const type = detectType(url)
	let [title, artist] = splitTitle(rawTitle)
	if (!artist && oembed.author_name) artist = decodeHtml(oembed.author_name)

	const items = []
	let cover = httpUrl(oembed.thumbnail_url)

	// Busca o preview no iTunes (sem chave, sem login).
	try {
		const query = [title, artist].filter(Boolean).join(' ')
		const search = await getJson(`https://itunes.apple.com/search?term=${encodeURIComponent(query)}&entity=song&limit=5`, {
			timeout: 20_000,
		})
		const results = Array.isArray(search.results) ? search.results : []
		const best = pickBest(results, title, artist)
		if (best) {
			if (!artist && best.artistName) artist = best.artistName
			if (!title && best.trackName) title = best.trackName
			cover = httpUrl(upscale(best.artworkUrl100)) || cover
			if (httpUrl(best.previewUrl)) items.push({ type: 'audio', url: best.previewUrl, label: 'preview 30s' })
		}
	} catch (error) {
		// O preview e um bonus: sem ele a ficha ainda e enviada.
		log.debug(`spotify: sem preview do iTunes (${briefError(error, 120)})`)
	}

	if (cover) items.unshift({ type: 'image', url: cover, label: 'capa' })

	return {
		platform: 'spotify',
		provider: 'oembed+itunes',
		title,
		author: artist || provider,
		duration: 0,
		cover,
		type: TYPE_NAMES[type] || 'Faixa',
		items,
		hasPreview: items.some((item) => item.type === 'audio'),
	}
}

const detectType = (url) => {
	const match = String(url).match(/spotify\.com\/(track|album|playlist|artist|episode)\//i)
	return match ? match[1].toLowerCase() : 'track'
}

/** O titulo do oEmbed vem como "Faixa · Artista". */
function splitTitle(raw) {
	const parts = raw.split(/\s+[·•]\s+/)
	if (parts.length >= 2) return [parts[0].trim(), parts.slice(1).join(' · ').trim()]
	return [raw.trim(), '']
}

/** Escolhe o resultado mais parecido (nome do artista/faixa normalizado). */
function pickBest(results, title, artist) {
	const norm = (text) =>
		String(text || '')
			.toLowerCase()
			.normalize('NFD')
			.replace(/[\u0300-\u036f]/g, '')
			.replace(/[^a-z0-9 ]/g, ' ')
			.replace(/\s+/g, ' ')
			.trim()
	const wantedTitle = norm(title)
	const wantedArtist = norm(artist)
	let best = null
	let bestScore = -1
	for (const track of results) {
		if (!track.previewUrl) continue
		let score = 0
		if (norm(track.trackName) === wantedTitle) score += 3
		else if (norm(track.trackName).includes(wantedTitle.split(' ')[0] || '\u0000')) score += 1
		if (wantedArtist && norm(track.artistName).includes(wantedArtist.split(' ')[0])) score += 2
		if (score > bestScore) {
			bestScore = score
			best = track
		}
	}
	return best || results.find((track) => track.previewUrl)
}

/** Troca o sufixo 100x100 pelo 600x600 na capa da Apple. */
const upscale = (url) => (url ? String(url).replace(/\/100x100bb/, '/600x600bb') : null)

const decodeHtml = (text) =>
	String(text || '')
		.replace(/&amp;/g, '&')
		.replace(/&#0?39;/g, "'")
		.replace(/&quot;/g, '"')
		.replace(/&lt;/g, '<')
		.replace(/&gt;/g, '>')

function formatTrack(track) {
	const cover = httpUrl(upscale(track.artworkUrl100))
	const preview = httpUrl(track.previewUrl)
	return {
		platform: 'spotify',
		provider: 'itunes',
		title: String(track.trackName || ''),
		author: String(track.artistName || ''),
		album: String(track.collectionName || ''),
		duration: Math.round((Number(track.trackTimeMillis) || 0) / 1000),
		cover,
		type: 'Faixa',
		items: [
			...(cover ? [{ type: 'image', url: cover, label: 'capa' }] : []),
			...(preview ? [{ type: 'audio', url: preview, label: 'preview 30s' }] : []),
		],
		hasPreview: Boolean(preview),
	}
}

/** Pesquisa uma musica por termo livre (usada por ".sp <termo>"). */
export async function search(query) {
	const term = String(query ?? '').trim()
	if (!term) throw new Error('nao achei essa musica')
	const response = await getJson(`https://itunes.apple.com/search?term=${encodeURIComponent(term)}&entity=song&limit=1`, {
		timeout: 20_000,
	})
	const track = Array.isArray(response.results) ? response.results[0] : null
	if (!track) throw new Error('nao achei essa musica')
	return formatTrack(track)
}

/** Pesquisa varias musicas por termo para exibicao em enquete. */
export async function searchMany(query, limit = 7) {
	const term = String(query ?? '').trim()
	if (!term) throw new Error('nao achei essa musica')
	const response = await getJson(`https://itunes.apple.com/search?term=${encodeURIComponent(term)}&entity=song&limit=12`, {
		timeout: 20_000,
	})
	const raw = Array.isArray(response.results) ? response.results : []
	if (!raw.length) throw new Error('nao achei essa musica')
	const seen = new Set()
	const out = []
	for (const track of raw) {
		const formatted = formatTrack(track)
		const key = `${formatted.title.toLowerCase()}|${formatted.author.toLowerCase()}`
		if (seen.has(key)) continue
		seen.add(key)
		out.push(formatted)
		if (out.length >= limit) break
	}
	return out
}
