/**
 * Comandos de download completos com progresso animado, enquetes de busca
 * para Spotify / SoundCloud / YouTube e fallback automatico contra DRM.
 */

import fs from 'node:fs'
import config from '../config.js'
import { log } from '../logger.js'
import { countDownload, statsStore } from '../store.js'
import { extractText } from '../wa/send.js'
import { getRecentContext, sendWizardPoll } from '../core/wizard.js'
import { errorText, getJson, getText, humanBytes, humanTime, removeFiles, truncate } from '../utils/helpers.js'
import { downloadToFile } from '../media/download.js'
import { extrairRecorte, rotuloRecorte } from '../media/recorte.js'
import { probe } from '../media/probe.js'
import { materializeItem, pinterest, platformLabel, resolveMedia, spotify, ytdlp } from '../scrape/index.js'
import { clampHeight } from '../scrape/ytdlp.js'
import { avisoDeUso, barra, criarStatusAnimado, montar, prefixoAtual, tabela, titulo } from '../ui/format.js'
import { extractThumb } from '../ui/gif.js'

const URL_PATTERN = /https?:\/\/[^\s<>"']+/i
const MAX_ITEMS = 10
const LIMITE_VIDEO = 60 * 1024 * 1024

const REACAO = { espera: '⏳', ok: '✅', erro: '❌' }
const ICONES = { video: '🎬', audio: '🎵', image: '🖼️' }

function cartaoArquivo({ icone, plataforma, autor, texto, dados = [], nota }) {
	const cabecalho = [`${titulo(icone, plataforma)}${autor ? ` · ${autor}` : ''}`, texto && truncate(texto, 180)].filter(Boolean).join('\n')
	return montar(cabecalho, dados.length ? tabela(dados) : null, nota && `_${nota}_`)
}

async function cartaoDoArquivo(resolved, sent, { index = 0, total = 1, nota } = {}) {
	const dados = []
	let temDuracao = false
	if (sent?.path && (sent.kind === 'video' || sent.kind === 'audio')) {
		try {
			const info = await probe(sent.path)
			if (info.width && info.height) dados.push(['resolucao', `${info.width}x${info.height}`])
			if (info.duration) {
				dados.push(['duracao', humanTime(info.duration)])
				temDuracao = true
			}
		} catch {
			/* segue sem detalhes tecnicos */
		}
	}
	if (resolved.duration && !temDuracao) dados.push(['duracao', humanTime(resolved.duration)])
	if (sent?.bytes) dados.push(['tamanho', humanBytes(sent.bytes)])
	if (total > 1) dados.push(['item', `${index + 1}/${total}`])
	dados.push(['via', resolved.provider])

	return cartaoArquivo({
		icone: ICONES[sent?.kind] || ICONES.video,
		plataforma: platformLabel(resolved.platform),
		autor: resolved.author,
		texto: resolved.title,
		dados,
		nota,
	})
}

const faltaLink = (ctx, alvo) =>
	avisoDeUso(ctx, `falta o link${alvo ? ` do ${alvo}` : ''}.`, 'manda junto do comando ou responde uma mensagem que tenha o link.')

const CAUSAS = [
	{
		teste: /grande demais|passou do limite/i,
		erro: () => `o arquivo passa do limite de ${humanBytes(config.media.maxDownloadBytes)}.`,
		dica: (ctx) =>
			ctx.command.name === 'youtube'
				? `tente uma qualidade menor, ex: \`${prefixoAtual(ctx)}${ctx.usedName} <link> 480\`.`
				: 'esse link tem um arquivo maior do que consigo baixar.',
	},
	{
		teste: /media upload|upload failed|connection closed|rate-overlimit|not-acceptable/i,
		erro: 'nao consegui enviar o arquivo no WhatsApp.',
		dica: 'tenta de novo em instantes.',
	},
	{
		teste: /^(yt-dlp nao encontrado|yt-dlp continua indisponivel|plataforma sem binario)/i,
		erro: 'estou sem a ferramenta de download.',
		dica: 'avise o dono do bot para instalar o yt-dlp.',
	},
	{
		teste: /nao achei essa musica/i,
		erro: 'nao achei essa musica.',
		dica: 'tente o link da faixa ou o nome com o artista.',
	},
	{
		teste: /busca do Pinterest/i,
		erro: 'a busca do Pinterest nao respondeu.',
		dica: (ctx) => `tente com o link de um pin: \`${prefixoAtual(ctx)}pin <link>\`.`,
	},
	{
		teste: /nada encontrado para esse termo/i,
		erro: 'nao achei nada para esse termo.',
		dica: 'tente outras palavras.',
	},
	{
		teste: /nao reconhecido/i,
		erro: 'nao reconheci esse link.',
		dica: 'confira se ele foi copiado inteiro.',
	},
	{
		teste: /nenhuma midia|nao achei (midia|video)|nao expoe midia|sem midia/i,
		erro: 'nao achei nenhuma midia nesse link.',
		dica: 'confira se o post e publico e se o link esta completo.',
	},
	{
		teste: /login|sign in|private|privado|cookies|members.only|age.restrict|confirm your age/i,
		erro: 'esse conteudo e privado ou pede login.',
		dica: 'so consigo baixar o que e publico.',
	},
	{
		teste: /unavailable|nao esta (mais )?disponivel|removed|deleted|nao existe|does not exist|expirado|expirou|devolveu HTML/i,
		erro: 'o link expirou ou o conteudo foi removido.',
		dica: 'pega o link de novo no app e manda outra vez.',
	},
	{
		teste: /\b429\b|rate.?limit|too many requests|muitas requisicoes/i,
		erro: 'o site limitou os acessos por agora.',
		dica: 'espera um pouco e tenta de novo.',
	},
	{
		teste: /timeout|falha de rede|interrompido|econnreset|etimedout|enotfound|fetch failed|veio vazio|sem corpo/i,
		erro: 'a conexao falhou no meio do caminho.',
		dica: 'tenta de novo em instantes.',
	},
]

const CAUSA_PADRAO = {
	erro: 'nao consegui baixar isso.',
	dica: 'tenta de novo em instantes; se repetir, manda outro link.',
}

const resolverTexto = (valor, ctx) => (typeof valor === 'function' ? valor(ctx) : valor)

function mensagemDeErro(ctx, error) {
	const bruto = errorText(error)
	const causa = CAUSAS.find(({ teste }) => teste.test(bruto)) || CAUSA_PADRAO
	return montar(`❌ ${resolverTexto(causa.erro, ctx)}`, `_${resolverTexto(causa.dica, ctx)}_`)
}

function contarDownload(plataforma) {
	try {
		const atual = statsStore.get('downloads', {})
		if (!atual || typeof atual !== 'object') statsStore.set('downloads', {})
		countDownload(plataforma)
	} catch (error) {
		log.warn(`nao consegui contar o download (${plataforma}): ${errorText(error)}`)
	}
}

async function executar(ctx, tarefa) {
	await ctx.react(REACAO.espera)
	try {
		await tarefa()
		await ctx.react(REACAO.ok)
	} catch (error) {
		log.error(`falha em .${ctx.command.name}: ${error?.stack || errorText(error)}`)
		await ctx.react(REACAO.erro)
		await ctx.reply(mensagemDeErro(ctx, error)).catch(() => {})
	}
}

async function enviarLote(ctx, itens, enviar) {
	let enviados = 0
	let seguidas = 0
	const falhas = []
	for (const [index, item] of itens.entries()) {
		try {
			await enviar(item, index)
			enviados++
			seguidas = 0
		} catch (error) {
			falhas.push(error)
			seguidas++
			log.warn(`item ${index + 1}/${itens.length} falhou em .${ctx.command.name}: ${errorText(error)}`)
			if (seguidas >= 2) break
		}
	}
	if (!enviados) throw falhas[0] ?? new Error('nenhuma midia disponivel nesse link')
	if (enviados < itens.length) {
		await ctx.reply(
			montar(`⚠️ ${itens.length - enviados} de ${itens.length} arquivos nao foram enviados.`, '_manda o link de novo para tentar pegar o que faltou._'),
		)
	}
	return enviados
}

function urlDosArgs(ctx) {
	const match = ctx.argText.match(URL_PATTERN)
	return match ? match[0].replace(/[),.]+$/, '') : null
}

function urlDaCitacao(ctx) {
	if (!ctx.quoted?.message) return null
	const text = extractText(ctx.quoted.message)
	const match = String(text).match(URL_PATTERN)
	return match ? match[0].replace(/[),.]+$/, '') : null
}

function extractUrl(ctx) {
	const direct = urlDosArgs(ctx) || urlDaCitacao(ctx)
	if (direct) return direct
	const recent = getRecentContext(ctx, 45_000)
	return recent?.url ? recent.url.replace(/[),.]+$/, '') : null
}

async function sendResolvedItem(ctx, item, sent, caption) {
	if (sent.kind === 'image') {
		return ctx.send({ image: fs.readFileSync(sent.path), caption })
	}
	if (sent.kind === 'audio') {
		const asPtt = /audio original|voz|nota de voz/i.test(item.label || '')
		return ctx.send({
			audio: fs.readFileSync(sent.path),
			mimetype: sent.mimetype || 'audio/mpeg',
			ptt: asPtt,
			fileName: 'ZapForge-audio.mp3',
			caption,
		})
	}
	const buffer = fs.readFileSync(sent.path)
	if (buffer.length > LIMITE_VIDEO) {
		return ctx.send({ document: buffer, mimetype: 'video/mp4', fileName: 'video.mp4', caption })
	}
	const jpegThumbnail = await extractThumb(sent.path).catch(() => undefined)
	return ctx.send({
		video: buffer,
		mimetype: sent.mimetype || 'video/mp4',
		...(jpegThumbnail ? { jpegThumbnail } : {}),
		caption,
	})
}

const decodeHtmlEntities = (s) =>
	String(s || '')
		.replace(/&amp;/g, '&')
		.replace(/&#0?39;|&#x27;/gi, "'")
		.replace(/&quot;/g, '"')
		.replace(/&lt;/g, '<')
		.replace(/&gt;/g, '>')

export async function extractSoundCloudQuery(url) {
	// 1. oEmbed oficial do SoundCloud devolve titulo + autor limpos.
	try {
		const oe = await getJson(`https://soundcloud.com/oembed?format=json&url=${encodeURIComponent(url)}`, { timeout: 6000 })
		const combined = [oe?.title, oe?.author_name].filter(Boolean).join(' ').trim()
		if (combined) return combined
	} catch {
		/* tenta HTML */
	}
	// 2. HTML <title>
	try {
		const html = await getText(url, { headers: { 'User-Agent': config.download.userAgent }, timeout: 8000, maxBytes: 2 * 1024 * 1024 })
		const m = html.match(/<title>([\s\S]*?)<\/title>/i)
		if (m?.[1]) {
			const clean = decodeHtmlEntities(m[1])
				.replace(/^Stream\s+/i, '')
				.replace(/\s*\|\s*Listen online.*$/i, '')
				.replace(/\s+by\s+/i, ' ')
				.replace(/\s+/g, ' ')
				.trim()
			if (clean && !/^soundcloud$/i.test(clean)) return clean
		}
	} catch {
		/* cai no slug */
	}
	// 3. Slug da URL
	try {
		const parts = new URL(url).pathname.split('/').filter(Boolean)
		return parts.slice(0, 2).join(' ').replace(/[-_]+/g, ' ').trim()
	} catch {
		return ''
	}
}

/**
 * Nucleo do download: resolve o link, baixa com status animado, faz fallback
 * automatico se um link do SoundCloud tiver DRM, e envia cada item.
 */
async function baixar(ctx, url, options = {}) {
	const anim =
		options.silentStatus
			? null
			: criarStatusAnimado(
					ctx,
					[
						`📥 *Conectando...*\n\`[${barra(25, 100)}] 25%\` localizando midia`,
						`⬇️ *Baixando arquivo...*\n\`[${barra(65, 100)}] 65%\` transferindo da origem`,
					],
					1600,
				)
	if (anim) await anim.iniciar()

	try {
		let resolved
		try {
			resolved = await resolveMedia(url, { mode: options.mode || 'auto', preferYtDlp: options.preferYtDlp === true })
		} catch (error) {
			if (/soundcloud\.com/i.test(url) && /DRM protected/i.test(errorText(error))) {
				return await fallbackSoundCloudMirror(ctx, url, { ...options, anim })
			}
			throw error
		}

		if (options.platformOverride) resolved.platform = options.platformOverride
		const items = resolved.items.slice(0, options.limit || MAX_ITEMS)
		if (!items.length) throw new Error('nenhuma midia disponivel nesse link')

		try {
			const enviados = await enviarLote(ctx, items, async (item, index) => {
				const sent = await materializeItem(item, resolved, { maxHeight: options.maxHeight, section: options.section })
				try {
					const nota = options.notaOverride || (options.section ? `trecho ${rotuloRecorte(options.section)}` : undefined)
					const caption = await cartaoDoArquivo(resolved, sent, { index, total: items.length, nota })
					await sendResolvedItem(ctx, item, sent, caption)
				} finally {
					removeFiles(sent.path)
				}
			})
			await anim?.finalizar(null, { apagar: true })
			contarDownload(resolved.platform)
			log.info(`${resolved.platform} · ${enviados} arquivo(s) · ${truncate(url, 60)}`, 'dl')
		} catch (error) {
			if ((/soundcloud\.com/i.test(url) || resolved.platform === 'soundcloud') && /DRM protected/i.test(errorText(error))) {
				return await fallbackSoundCloudMirror(ctx, url, { ...options, anim, resolvedMeta: resolved })
			}
			throw error
		}
	} catch (error) {
		await anim?.finalizar(null, { apagar: true })
		throw error
	}
}

async function fallbackSoundCloudMirror(ctx, url, options = {}) {
	const query =
		options.fallbackQuery ||
		(options.resolvedMeta?.title ? `${options.resolvedMeta.title} ${options.resolvedMeta.author || ''}`.trim() : '') ||
		(await extractSoundCloudQuery(url))
	if (!query) throw new Error('nao consegui baixar esse link (DRM sem metadados)')
	log.warn(`soundcloud DRM para "${query}" — buscando versao completa equivalente...`, 'dl')
	await options.anim?.atualizar(`☁️ *Faixa com DRM no SoundCloud*\n▸ baixando versao completa equivalente...`)
	return baixar(ctx, `ytsearch1:${query}`, {
		...options,
		mode: 'audio',
		limit: 1,
		silentStatus: true,
		platformOverride: 'soundcloud',
		notaOverride: options.section
			? `espelho completo (SoundCloud DRM) · trecho ${rotuloRecorte(options.section)}`
			: 'faixa original bloqueada por DRM — entregue versao completa equivalente',
	})
}

async function runDownload(ctx, options = {}) {
	const url = options.url || extractUrl(ctx)
	if (!url) return ctx.reply(faltaLink(ctx, options.alvo))
	return executar(ctx, () => baixar(ctx, url, options))
}

const asSearch = (term, platform) => (platform === 'soundcloud' ? `scsearch1:${term}` : platform === 'youtube' ? `ytsearch1:${term}` : term)

function formatTrackOption(title, artist, duration = 0) {
	const dur = duration > 0 ? ` (${humanTime(duration)})` : ''
	const maxBody = 100 - dur.length
	const label = artist ? `${title} - ${artist}` : title
	const trimmed = label.length > maxBody ? `${label.slice(0, Math.max(10, maxBody - 1))}…` : label
	return `${trimmed}${dur}`
}

async function sendSpotifyTrack(ctx, result, { forceMp3 = false } = {}) {
	const audio = result.items.find((item) => item.type === 'audio')
	const dados = [
		result.album ? ['album', truncate(result.album, 36)] : null,
		result.duration ? ['duracao', humanTime(result.duration)] : null,
		['audio', forceMp3 || !audio ? 'faixa completa (MP3)' : 'preview 30s'],
	].filter(Boolean)

	const ficha = cartaoArquivo({
		icone: ICONES.audio,
		plataforma: 'Spotify',
		autor: result.author,
		texto: result.title,
		dados,
	})

	if (result.cover) await ctx.send({ image: { url: result.cover }, caption: ficha })
	else await ctx.reply(ficha)

	if (audio && !forceMp3) {
		const file = await downloadToFile(audio.url, { prefix: 'sp', extension: '.mp3' })
		try {
			await ctx.send({ audio: fs.readFileSync(file.path), mimetype: 'audio/mpeg', ptt: false, fileName: `${result.title || 'spotify'}.mp3` })
		} finally {
			removeFiles(file.path)
		}
		contarDownload('spotify')
		return
	}

	// Se nao houve preview ou o usuario pediu `mp3`, entrega a faixa completa via espelho.
	const query = [result.title, result.author].filter(Boolean).join(' ')
	if (query) {
		await baixar(ctx, `ytsearch1:${query}`, {
			mode: 'audio',
			limit: 1,
			platformOverride: 'spotify',
			notaOverride: forceMp3 ? 'musica completa solicitada' : 'sem preview 30s na origem — entregue versao completa',
		})
	} else {
		contarDownload('spotify')
	}
}

export default [
	/* ──────────────────────────────── TikTok ──────────────────────────────── */
	{
		name: 'tiktok',
		aliases: ['tt', 'tk'],
		category: 'download',
		description: 'Baixa TikTok sem marca d\'agua em HD.',
		usage: '<link>',
		example: '.tt https://vm.tiktok.com/xxxxx',
		cooldown: 8000,
		slow: true,
		exec: (ctx) => runDownload(ctx, { mode: 'video', alvo: 'TikTok', preferYtDlp: true }),
	},
	{
		name: 'tiktok4k',
		aliases: ['tt4k', 'tthd', 'ttfull', 'ttmax'],
		category: 'download',
		description: 'Baixa o TikTok na MAIOR qualidade disponivel (4K/2K/1080p).',
		usage: '<link>',
		example: '.tt4k https://vm.tiktok.com/xxxxx',
		cooldown: 10_000,
		slow: true,
		exec: async (ctx) => {
			const url = extractUrl(ctx)
			if (!url) return ctx.reply(faltaLink(ctx, 'TikTok'))
			return executar(ctx, async () => {
				const anim = criarStatusAnimado(ctx, [
					`💎 *TikTok 4K* · analisando streams...`,
					`💎 *TikTok 4K* · escolhendo maior resolucao...`,
				], 1500)
				await anim.iniciar()
				try {
					const resolved = await resolveMedia(url, { mode: 'video', preferYtDlp: true })
					const videoItems = resolved.items.filter((item) => item.type === 'video').slice(0, 3)

					if (!videoItems.length) {
						const images = resolved.items.filter((item) => item.type === 'image').slice(0, MAX_ITEMS)
						if (!images.length) throw new Error('nao achei midia nesse link')
						await enviarLote(ctx, images, async (item, index) => {
							const sent = await materializeItem(item, resolved)
							try {
								const caption = await cartaoDoArquivo(resolved, sent, { index, total: images.length })
								await sendResolvedItem(ctx, item, sent, caption)
							} finally {
								removeFiles(sent.path)
							}
						})
						await anim.finalizar(null, { apagar: true })
						contarDownload(resolved.platform)
						return
					}

					let melhor = null
					let ultimoErro = null
					try {
						for (const item of videoItems) {
							let sent
							try {
								sent = await materializeItem(item, resolved, { maxHeight: 2160 })
							} catch (error) {
								ultimoErro = error
								continue
							}
							const info = await probe(sent.path).catch(() => ({}))
							const pixels = (info.width || 0) * (info.height || 0)
							if (!melhor || pixels > melhor.pixels) {
								if (melhor) removeFiles(melhor.sent.path)
								melhor = { item, sent, pixels }
							} else {
								removeFiles(sent.path)
							}
						}
						if (!melhor) throw ultimoErro

						const caption = await cartaoDoArquivo(resolved, melhor.sent, { nota: 'melhor qualidade disponivel na origem' })
						await sendResolvedItem(ctx, melhor.item, melhor.sent, caption)
					} finally {
						if (melhor) removeFiles(melhor.sent.path)
					}
					await anim.finalizar(null, { apagar: true })
					contarDownload(resolved.platform)
				} catch (err) {
					await anim.finalizar(null, { apagar: true })
					throw err
				}
			})
		},
	},
	{
		name: 'ttmp3',
		aliases: ['tikaudio', 'ttaudio'],
		category: 'download',
		description: 'Extrai o audio do TikTok (com trecho opcional).',
		usage: '<link> [trecho: 10s-80s]',
		example: '.ttmp3 https://vm.tiktok.com/xxxxx 10s-30s',
		cooldown: 8000,
		slow: true,
		exec: (ctx) => runDownload(ctx, { mode: 'audio', alvo: 'TikTok', section: extrairRecorte(ctx.argText) }),
	},

	/* ─────────────────────────────── Instagram ─────────────────────────────── */
	{
		name: 'instagram',
		aliases: ['ig', 'insta', 'reels'],
		category: 'download',
		description: 'Baixa Reels, post, carrossel e IGTV.',
		usage: '<link>',
		example: '.ig https://www.instagram.com/reel/xxxxx/',
		cooldown: 8000,
		slow: true,
		exec: (ctx) => runDownload(ctx, { alvo: 'Instagram' }),
	},

	/* ─────────────────────────────── Pinterest ─────────────────────────────── */
	{
		name: 'pinterest',
		aliases: ['pin', 'pint'],
		category: 'download',
		description: 'Baixa video ou imagem do Pinterest.',
		usage: '<link do pin>',
		example: '.pin https://pin.it/xxxxx',
		cooldown: 6000,
		slow: true,
		exec: (ctx) => runDownload(ctx, { limit: 4, alvo: 'pin' }),
	},
	{
		name: 'pinsearch',
		aliases: ['pins', 'buscar_pin'],
		category: 'download',
		description: 'Busca imagens e videos no Pinterest por termo.',
		usage: '<termo> [quantidade]',
		example: '.pinsearch gatos fofos 5',
		cooldown: 10_000,
		slow: true,
		exec: async (ctx) => {
			const parts = ctx.query.split(/\s+/).filter(Boolean)
			const last = Number.parseInt(parts.at(-1), 10)
			const limit = Number.isFinite(last) ? Math.min(Math.max(last, 1), 10) : 5
			const term = Number.isFinite(last) ? parts.slice(0, -1).join(' ') : ctx.query
			if (!term) return ctx.reply(avisoDeUso(ctx, 'falta o termo da busca.'))

			return executar(ctx, async () => {
				const items = await pinterest.search(term, limit)
				if (!items.length) throw new Error('nada encontrado para esse termo')

				await enviarLote(ctx, items, async (item, index) => {
					const file = await downloadToFile(item.url, { prefix: 'pin', referer: 'https://www.pinterest.com/' })
					try {
						const dados = [['tamanho', humanBytes(file.bytes)]]
						if (items.length > 1) dados.push(['item', `${index + 1}/${items.length}`])
						const caption = cartaoArquivo({ icone: ICONES[item.type === 'video' ? 'video' : 'image'], plataforma: 'Pinterest', autor: `busca "${term}"`, dados })
						if (item.type === 'video') await ctx.send({ video: fs.readFileSync(file.path), mimetype: 'video/mp4', caption })
						else await ctx.send({ image: fs.readFileSync(file.path), caption })
					} finally {
						removeFiles(file.path)
					}
				})
				contarDownload('pinterest')
			})
		},
	},

	/* ─────────────────────────────── YouTube ─────────────────────────────── */
	{
		name: 'youtube',
		aliases: ['yt', 'ytv', 'video'],
		category: 'download',
		description: 'Baixa video (ou MP3) do YouTube por link ou nome, com trecho opcional.',
		usage: '<link ou termo> [480|720|1080|4k] [mp3] [trecho]',
		example: '.yt lofi hip hop mp3   |   .yt <link> 720p',
		cooldown: 12_000,
		slow: true,
		exec: async (ctx) => {
			const audio = ctx.args.some((arg) => /^(mp3|audio|som)$/i.test(arg))
			const recorte = extrairRecorte(ctx.argText)

			if (audio) {
				const term = (recorte ? recorte.texto : ctx.args.join(' '))
					.split(/\s+/)
					.filter((arg) => arg && !/^(mp3|audio|som)$/i.test(arg))
					.join(' ')
					.trim()
				const url = urlDosArgs(ctx) || (term ? asSearch(term, 'youtube') : urlDaCitacao(ctx))
				if (!url) return ctx.reply(avisoDeUso(ctx, 'falta o link ou o nome do video.', 'ex: mp3 0:30-1:20'))
				return runDownload(ctx, { url, mode: 'audio', limit: 1, section: recorte })
			}

			const heightMatch = (arg) => /^(144|240|360|480|720|1080|1440|2160)p?$/i.exec(arg) || /^(2k|4k|fullhd|hd)$/i.exec(arg)
			const heightArg = ctx.args.find((arg) => heightMatch(arg))
			const heightMap = { '2k': 1440, '4k': 2160, fullhd: 1080, hd: 720 }
			const maxHeight = heightArg ? heightMap[heightArg.toLowerCase()] || clampHeight(heightArg) : null
			const term = ctx.args.filter((arg) => arg !== heightArg && !/^(mp3|audio|som)$/i.test(arg)).join(' ').trim()
			const url = urlDosArgs(ctx) || (term ? asSearch(term, 'youtube') : urlDaCitacao(ctx))
			if (!url) return ctx.reply(avisoDeUso(ctx, 'falta o link ou o nome do video.', 'a qualidade e opcional, ex: 720p, 1080p ou 4k.'))
			return runDownload(ctx, { url, mode: 'video', maxHeight, limit: 1 })
		},
	},
	{
		name: 'ytmp3',
		aliases: ['yta', 'playmp3', 'mp3', 'musica'],
		category: 'download',
		description: 'Extrai o audio em MP3 do YouTube (aceita nome da musica e trecho).',
		usage: '<link ou nome> [trecho: 10s-80s | 0:30-1:20]',
		example: '.ytmp3 lofi hip hop   |   .ytmp3 <link> 0:30-1:20',
		cooldown: 12_000,
		slow: true,
		exec: async (ctx) => {
			const recorte = extrairRecorte(ctx.argText)
			const termo = (recorte ? recorte.texto : ctx.query).trim()
			const url = urlDosArgs(ctx) || (termo ? asSearch(termo, 'youtube') : urlDaCitacao(ctx))
			if (!url) return ctx.reply(avisoDeUso(ctx, 'falta o link ou o nome da musica.', 'o trecho e opcional, ex: 0:30-1:20'))
			return runDownload(ctx, { url, mode: 'audio', limit: 1, section: recorte })
		},
	},
	{
		name: 'ytsearch',
		aliases: ['yts', 'buscar', 'play'],
		category: 'download',
		description: 'Pesquisa no YouTube, mostra resultados em enquete e deixa escolher Video ou MP3.',
		usage: '<nome da musica ou video>',
		example: '.play hard natalino pierrereal',
		cooldown: 10_000,
		slow: true,
		exec: async (ctx) => {
			if (!ctx.query) return ctx.reply(avisoDeUso(ctx, 'manda o que quer pesquisar no YouTube.', `ex: ${cmd(ctx, 'play', 'linkin park numb')}`))
			return executar(ctx, async () => {
				const hits = await ytdlp.search(`ytsearch7:${ctx.query}`)
				if (!hits.length) throw new Error('nao achei essa musica')

				await sendWizardPoll(ctx, {
					title: `▶️ YouTube: "${truncate(ctx.query, 45)}"`,
					options: hits.map((h, idx) => ({
						id: String(idx),
						label: formatTrackOption(h.title, h.artist, h.duration),
						hit: h,
					})),
					onSelect: async (choice) => {
						const h = choice.hit
						await sendWizardPoll(ctx, {
							title: `📥 ${truncate(h.title, 45)} — como baixar?`,
							options: [
								{ id: 'audio', label: '🎧 Audio MP3' },
								{ id: 'video', label: '🎬 Video MP4 (720p)' },
								{ id: 'hd', label: '💎 Video MP4 (Maxima)' },
							],
							onSelect: async (fmt) => {
								if (fmt.id === 'audio') {
									return executar(ctx, () => baixar(ctx, h.url, { mode: 'audio', limit: 1 }))
								}
								return executar(ctx, () =>
									baixar(ctx, h.url, { mode: 'video', maxHeight: fmt.id === 'hd' ? 1080 : 720, limit: 1 }),
								)
							},
						})
					},
				})
			})
		},
	},

	/* ────────────────────────── outras redes sociais ────────────────────────── */
	{
		name: 'facebook',
		aliases: ['fb', 'fbdl', 'facebookdl'],
		category: 'download',
		description: 'Baixa video/reel do Facebook.',
		usage: '<link>',
		example: '.fb https://www.facebook.com/watch?v=...',
		cooldown: 10_000,
		slow: true,
		exec: (ctx) => runDownload(ctx, { limit: 2, alvo: 'Facebook' }),
	},
	{
		name: 'twitter',
		aliases: ['x', 'tw', 'xdl'],
		category: 'download',
		description: 'Baixa video/gif do X (Twitter).',
		usage: '<link>',
		example: '.x https://x.com/user/status/123',
		cooldown: 10_000,
		slow: true,
		exec: (ctx) => runDownload(ctx, { limit: 4, alvo: 'X' }),
	},
	{
		name: 'reddit',
		aliases: ['rd'],
		category: 'download',
		description: 'Baixa video do Reddit.',
		usage: '<link>',
		example: '.rd https://www.reddit.com/r/...',
		cooldown: 10_000,
		slow: true,
		exec: (ctx) => runDownload(ctx, { limit: 2, alvo: 'Reddit' }),
	},
	{
		name: 'spotify',
		aliases: ['sp', 'spot'],
		category: 'download',
		description: 'Busca no Spotify (mostra enquete com artistas) e baixa capa/preview ou MP3 completo.',
		usage: '<link ou nome da musica> [mp3]',
		example: '.spotify hard natalino pierrereal   |   .sp numb mp3',
		cooldown: 8000,
		slow: true,
		exec: async (ctx) => {
			const forceMp3 = /\b(mp3|completa|completo|full)\b/i.test(ctx.argText)
			const cleanQuery = ctx.query.replace(/\b(mp3|completa|completo|full)\b/gi, '').replace(/\s+/g, ' ').trim()
			const url = extractUrl(ctx)
			const effectiveUrl = url && spotify.isSpotifyUrl(url) ? url : null
			if (!effectiveUrl && !cleanQuery) return ctx.reply(avisoDeUso(ctx, 'falta o link ou o nome da musica.'))

			return executar(ctx, async () => {
				if (effectiveUrl) {
					const result = await spotify.resolve(effectiveUrl)
					return sendSpotifyTrack(ctx, result, { forceMp3 })
				}

				const results = await spotify.searchMany(cleanQuery, 7)
				if (results.length === 1) return sendSpotifyTrack(ctx, results[0], { forceMp3 })

				await sendWizardPoll(ctx, {
					title: `🟢 Spotify: "${truncate(cleanQuery, 45)}"`,
					options: results.map((r, idx) => ({
						id: String(idx),
						label: formatTrackOption(r.title, r.author, r.duration),
						track: r,
					})),
					onSelect: async (choice) => {
						await executar(ctx, () => sendSpotifyTrack(ctx, choice.track, { forceMp3 }))
					},
				})
			})
		},
	},
	{
		name: 'soundcloud',
		aliases: ['sc', 'scdl', 'sound'],
		category: 'download',
		description: 'Baixa audio completo do SoundCloud (mostra resultados em enquete ao buscar).',
		usage: '<link ou nome da musica> [trecho: 0:15-1:30]',
		example: '.sc hard natalino pierrereal',
		cooldown: 10_000,
		slow: true,
		exec: async (ctx) => {
			const recorte = extrairRecorte(ctx.argText)
			const termo = (recorte ? recorte.texto : ctx.query).trim()
			const directUrl = urlDosArgs(ctx) || urlDaCitacao(ctx)

			if (directUrl) {
				return executar(ctx, () => baixar(ctx, directUrl, { mode: 'audio', limit: 1, section: recorte }))
			}
			if (!termo) {
				return ctx.reply(avisoDeUso(ctx, 'falta o link ou o nome da musica no SoundCloud.', 'ex: .sc hard natalino pierrereal'))
			}

			return executar(ctx, async () => {
				const hits = await ytdlp.search(`scsearch7:${termo}`)
				if (!hits.length) throw new Error('nao achei essa musica')
				if (hits.length === 1) {
					return baixar(ctx, hits[0].url, {
						mode: 'audio',
						limit: 1,
						section: recorte,
						fallbackQuery: `${hits[0].title} ${hits[0].artist}`.trim(),
					})
				}

				await sendWizardPoll(ctx, {
					title: `☁️ SoundCloud: "${truncate(termo, 45)}"`,
					options: hits.map((h, idx) => ({
						id: String(idx),
						label: formatTrackOption(h.title, h.artist, h.duration),
						hit: h,
					})),
					onSelect: async (choice) => {
						const h = choice.hit
						await executar(ctx, () =>
							baixar(ctx, h.url, {
								mode: 'audio',
								limit: 1,
								section: recorte,
								fallbackQuery: `${h.title} ${h.artist}`.trim(),
							}),
						)
					},
				})
			})
		},
	},

	/* ─────────────────────────────── genérico ─────────────────────────────── */
	{
		name: 'dl',
		aliases: ['baixar', 'download', 'media', 'url'],
		category: 'download',
		description: 'Baixa de qualquer site suportado (detecta a plataforma sozinho).',
		usage: '<link>',
		example: '.dl https://qualquer.site/video',
		cooldown: 10_000,
		slow: true,
		exec: (ctx) => runDownload(ctx),
	},

	{
		name: 'tiktok-search',
		aliases: ['ttsearch'],
		category: 'download',
		description: 'Busca videos no TikTok e baixa o escolhido em enquete.',
		usage: '<termo>',
		example: '.ttsearch gato engracado',
		cooldown: 10_000,
		slow: true,
		exec: async (ctx) => {
			if (!ctx.query) return ctx.reply(avisoDeUso(ctx, 'falta o termo da busca.'))
			return executar(ctx, async () => {
				let items = []
				try {
					const json = await getJson(`${config.download.tiktokApi}feed/search?keywords=${encodeURIComponent(ctx.query)}&count=6`, {
						timeout: 8000,
					})
					items = (json?.data?.videos || [])
						.filter((v) => v?.play)
						.map((v) => ({
							url: v.play,
							label: formatTrackOption(v.title || 'TikTok', v.author?.unique_id ? `@${v.author.unique_id}` : '', v.duration || 0),
							platformOverride: 'tiktok',
						}))
				} catch {
					/* tikwm pode retornar HTTP 403 via Cloudflare — cai no fallback via yt-dlp */
				}

				if (!items.length) {
					const hits = await ytdlp.search(`ytsearch6:${ctx.query} tiktok`)
					items = hits.map((h) => ({
						url: h.url,
						label: formatTrackOption(h.title, h.artist, h.duration),
						platformOverride: null,
					}))
				}

				if (!items.length) throw new Error('nada encontrado para esse termo')
				if (items.length === 1) {
					return baixar(ctx, items[0].url, { mode: 'video', limit: 1, platformOverride: items[0].platformOverride })
				}
				await sendWizardPoll(ctx, {
					title: `🎵 TikTok: "${truncate(ctx.query, 45)}"`,
					options: items.slice(0, 6).map((it, idx) => ({
						id: String(idx),
						label: it.label,
						item: it,
					})),
					onSelect: async (choice) => {
						await executar(ctx, () =>
							baixar(ctx, choice.item.url, { mode: 'video', limit: 1, platformOverride: choice.item.platformOverride }),
						)
					},
				})
			})
		},
	},
]
