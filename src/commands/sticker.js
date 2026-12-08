/**
 * Comandos de figurinha — com animacoes de progresso, recorte inteligente,
 * suporte completo a WebP animado e audio sincronizado ate 50s no `.ss`.
 */

import fs from 'node:fs'
import config from '../config.js'
import { log } from '../logger.js'
import { settings, statsStore } from '../store.js'
import { errorText, getText, humanBytes, humanTime, readBytes, removeFiles, request, tempPath, truncate } from '../utils/helpers.js'
import { buildSticker } from '../media/sticker.js'
import { buildGlitchSticker } from '../media/glitchSticker.js'
import { extractOpus } from '../media/audio.js'
import { extrairRecorte, parseTempo } from '../media/recorte.js'
import { probe } from '../media/probe.js'
import { attachExif, parseWebp, readExif, stickerMetadata, unpackAnimatedWebp } from '../media/webp.js'
import { renderTextImage, TEXT_STYLES } from '../media/text.js'
import { runFfmpeg } from '../media/ffmpeg.js'
import { sendSoundSticker } from '../wa/soundSticker.js'
import { downloadRecentMedia, getRecentContext, getRecentMedia } from '../core/wizard.js'
import { materializeItem, platformLabel, resolveMedia } from '../scrape/index.js'
import { extractSoundCloudQuery } from './download.js'
import { aviso, barra, cartao, cmd, criarStatusAnimado, montar } from '../ui/format.js'
import { BANNER_THEMES, createTextGif, GIF_STYLES, gifPayload, mediaToGif, renderBannerGif } from '../ui/gif.js'

const meta = () => ({
	pack: settings.get('stickerPack', config.media.stickerPack),
	author: settings.get('stickerAuthor', config.media.stickerAuthor),
})

const ATTP_COLORS = {
	branco: 'attp',
	neon: 'neon',
	ciano: 'neon',
	roxo: 'roxo',
	ouro: 'ouro',
	dourado: 'ouro',
	fogo: 'fogo',
	vermelho: 'fogo',
	verde: 'verde',
	rosa: 'rosa',
}

/** Interpreta flags de enquadramento e trecho de tempo para `.s` e `.ss`. */
function parseStickerOptions(ctx, defaultMaxSeconds, hardMaxSeconds) {
	const tokens = ctx.args.map((a) => a.toLowerCase())
	let fit
	if (tokens.some((t) => /^(inteiro|semcortar|original|full|pad)$/.test(t))) fit = 'contain'
	else if (tokens.some((t) => /^(redondo|redonda|circular|circulo|bola)$/.test(t))) fit = 'circle'
	else if (tokens.some((t) => /^(corte|cortar|quadrado|cover)$/.test(t))) fit = 'cover'

	const cropPos = tokens.some((t) => /^(topo|top|cima)$/.test(t))
		? 'top'
		: tokens.some((t) => /^(baixo|bottom|pe)$/.test(t))
			? 'bottom'
			: 'center'

	const rawClean = ctx.args
		.filter((a) => !/^(inteiro|semcortar|original|full|pad|redondo|redonda|circular|circulo|bola|corte|cortar|quadrado|cover|topo|top|cima|baixo|bottom|pe)$/i.test(a))
		.join(' ')
	const recorte = extrairRecorte(rawClean)
	let startSeconds = 0
	let maxSeconds = defaultMaxSeconds
	if (recorte) {
		startSeconds = recorte.inicio ?? 0
		if (recorte.fim != null && recorte.fim > startSeconds) {
			maxSeconds = Math.min(Math.max(recorte.fim - startSeconds, 1), hardMaxSeconds)
		}
	} else {
		const single = parseTempo(rawClean.trim())
		if (single != null) maxSeconds = Math.min(Math.max(single, 1), hardMaxSeconds)
	}

	return { fit, cropPos, startSeconds, maxSeconds }
}

/**
 * Interpreta o `.trocasom`: separa o trecho da musica (inicio-fim, ou so o
 * inicio) do termo de busca. Sem trecho, pega o trecho maximo a partir do inicio.
 *
 * @returns {{ fit?: string, cropPos: string, startSeconds: number, durCap: number, term: string }}
 */
function parseTrocasom(ctx, hardMaxSeconds) {
	const tokens = ctx.args.map((a) => a.toLowerCase())
	let fit
	if (tokens.some((t) => /^(inteiro|semcortar|original|full|pad)$/.test(t))) fit = 'contain'
	else if (tokens.some((t) => /^(redondo|redonda|circular|circulo|bola)$/.test(t))) fit = 'circle'
	else if (tokens.some((t) => /^(corte|cortar|quadrado|cover)$/.test(t))) fit = 'cover'

	const cropPos = tokens.some((t) => /^(topo|top|cima)$/.test(t))
		? 'top'
		: tokens.some((t) => /^(baixo|bottom|pe)$/.test(t))
			? 'bottom'
			: 'center'

	const resto = ctx.args
		.filter((a) => !/^(inteiro|semcortar|original|full|pad|redondo|redonda|circular|circulo|bola|corte|cortar|quadrado|cover|topo|top|cima|baixo|bottom|pe)$/i.test(a))
		.join(' ')
		.trim()

	const recorte = extrairRecorte(resto)
	let startSeconds = 0
	let durCap = hardMaxSeconds
	let term = resto

	if (recorte) {
		startSeconds = recorte.inicio ?? 0
		if (recorte.fim != null) durCap = recorte.fim - startSeconds
		term = recorte.texto
	} else {
		// Numero solto no fim: sem "-" e o INICIO (ex.: "5s", "0:30", "12"); com "-" e o FIM ("ate N").
		const achado = resto.match(/(^|\s)(-)?(\d{1,3}:\d{1,2}(?::\d{1,2})?|\d+(?:\.\d{1,2})?[hms]|\d+)\s*$/i)
		if (achado) {
			const segundos = parseTempo(achado[3])
			if (segundos != null && segundos > 0) {
				if (achado[2]) durCap = segundos
				else startSeconds = segundos
				term = resto.slice(0, achado.index).trim()
			}
		}
	}

	durCap = Math.min(Math.max(durCap, 1), hardMaxSeconds)
	return { fit, cropPos, startSeconds, durCap, term: term.trim() }
}

/** Resolve e baixa um audio ja resolvido, cortando o trecho pedido. */
async function baixarUmAudio(alvo, section, rotulo) {
	const resolved = await resolveMedia(alvo, { mode: 'audio' })
	const item = resolved?.items?.find((i) => i.type === 'audio') || resolved?.items?.[0]
	if (!item) throw new Error('nao achei essa musica')
	const downloaded = await materializeItem(item, resolved, { section })
	return { path: downloaded.path, title: resolved.title || rotulo, via: platformLabel(resolved.platform) }
}

/**
 * Acha um nome de busca para uma faixa do SoundCloud. Segue o encurtador
 * (`on.soundcloud.com`) ate a URL canonica e usa o slug do caminho quando a
 * pagina devolve so o titulo generico da home.
 *
 * @param {string} url
 * @returns {Promise<string>}
 */
async function soundcloudQuery(url) {
	let final = url
	try {
		const res = await request(url, {
			headers: { 'User-Agent': config.download.userAgent },
			timeout: 10_000,
			totalTimeout: 10_000,
		})
		if (res.url) final = res.url
		await res.body?.cancel().catch(() => {})
	} catch {
		/* usa a url original */
	}

	let query = ''
	try {
		query = await extractSoundCloudQuery(final)
	} catch {
		/* segue para o slug */
	}
	if (query && !/hear the world|^soundcloud$/i.test(query.trim())) return query.trim()

	// slug do caminho canonico: soundcloud.com/<user>/<faixa> -> "<user> <faixa>"
	try {
		const partes = new URL(final).pathname
			.split('/')
			.filter(Boolean)
			.filter((p) => !/^(sets|tracks|albums|likes|reposts|discover|stream|you|search)$/i.test(p))
		if (partes.length >= 2) {
			const slug = partes.slice(-2).join(' ').replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim()
			if (slug && !/^soundcloud$/i.test(slug)) return slug
		}
	} catch {
		/* sem slug */
	}
	return ''
}

/**
 * Resolve E baixa o audio do trecho pedido. Sem link, tenta o SoundCloud e cai
 * para o YouTube quando a faixa vem com DRM. Link do SoundCloud que o yt-dlp
 * nao abre (404/DRM) vira uma busca pelo nome da faixa no YouTube.
 *
 * @param {string} term Link ou nome da musica.
 * @param {{ inicio: number, fim: number }} section Trecho a baixar (segundos).
 * @returns {Promise<{ path: string, title: string, via: string }>}
 */
async function baixarAudioTrocasom(term, section) {
	const link = /^https?:\/\//i.test(term)
	const alvos = link ? [term] : [`scsearch1:${term}`, `ytsearch1:${term}`]
	let ultimoErro
	for (const alvo of alvos) {
		try {
			return await baixarUmAudio(alvo, section, term)
		} catch (error) {
			ultimoErro = error
		}
	}
	// Link do SoundCloud que o yt-dlp nao consegue abrir: busca a faixa pelo nome.
	if (link && /soundcloud\.com/i.test(term)) {
		const query = await soundcloudQuery(term).catch(() => '')
		if (query) {
			try {
				return await baixarUmAudio(`ytsearch1:${query}`, section, query)
			} catch (error) {
				ultimoErro = error
			}
		}
	}
	throw ultimoErro || new Error('nao achei essa musica')
}

/** Extensao de arquivo a partir do mimetype (para gravar um Buffer da memoria). */
function extDoMime(mimetype) {
	const m = String(mimetype || '').toLowerCase()
	if (m.includes('mpeg') || m.includes('mp3')) return '.mp3'
	if (m.includes('ogg') || m.includes('opus')) return '.ogg'
	if (m.includes('mp4') || m.includes('m4a') || m.includes('aac')) return '.m4a'
	if (m.includes('wav')) return '.wav'
	if (m.includes('webp')) return '.webp'
	if (m.includes('gif')) return '.gif'
	if (m.includes('png')) return '.png'
	if (m.includes('jpe') || m.includes('jpg')) return '.jpg'
	return '.bin'
}

/**
 * Transforma uma entrada da memoria de midia (audio/figurinha que passou no chat)
 * num arquivo temporario. Se os bytes vierem guardados (Buffer, ex.: o audio do
 * `.estourado`), grava direto; senao baixa pela mensagem guardada.
 *
 * @param {object} ctx
 * @param {{ kind?: string, buffer?: Buffer, mimetype?: string, message?: object }|null} entrada
 * @param {string} sufixo
 * @returns {Promise<{ path: string, mimetype: string }|null>}
 */
async function materializarMemoria(ctx, entrada, sufixo) {
	if (!entrada) return null
	if (Buffer.isBuffer(entrada.buffer)) {
		const destino = tempPath(extDoMime(entrada.mimetype), sufixo)
		await fs.promises.writeFile(destino, entrada.buffer)
		return { path: destino, mimetype: entrada.mimetype || '' }
	}
	if (entrada.message) {
		const baixada = await ctx.downloadMedia({ message: entrada.message }).catch(() => null)
		if (baixada?.path) return { path: baixada.path, mimetype: entrada.mimetype || '' }
	}
	return null
}

const CAUSAS = [
	{
		teste: /nao achei essa musica/i,
		erro: 'nao achei essa musica.',
		dica: 'tenta o link da faixa ou o nome junto do cantor.',
	},
	{
		teste: /yt-dlp nao encontrado|plataforma sem binario|yt-dlp continua indisponivel/i,
		erro: 'estou sem a ferramenta de download.',
		dica: 'avise o dono do bot para instalar o yt-dlp.',
	},
	{
		teste: /ffmpeg\/ffprobe nao encontrados|ffmpeg nao encontrado|ffprobe nao encontrado/i,
		erro: 'estou sem o ffmpeg.',
		dica: 'avise o dono do bot para instalar o ffmpeg.',
	},
	{
		teste: /nenhuma fonte/i,
		erro: 'estou sem uma fonte para desenhar o texto.',
		dica: 'avise o dono do bot para configurar uma fonte.',
	},
	{
		teste: /midia maior que o limite/i,
		erro: () => `esse arquivo passa do limite de ${humanBytes(config.media.maxDownloadBytes)}.`,
		dica: 'manda um arquivo menor.',
	},
	{
		teste: /nao e um webp valido/i,
		erro: 'nao consegui ler essa figurinha.',
		dica: 'tenta com outra figurinha.',
	},
	{
		teste: /upload|connection closed|rate-overlimit|not-acceptable/i,
		erro: 'o WhatsApp recusou o envio.',
		dica: 'tenta de novo em instantes.',
	},
	{
		teste: /invalid data|moov atom|could not find codec|error while decoding|does not contain any stream|unsupported|corrupt|no such file|output file is empty/i,
		erro: 'nao consegui ler esse arquivo.',
		dica: 'ele pode estar corrompido ou em um formato incomum; tenta outro.',
	},
	{
		teste: (texto, error) => error?.killed === true || /timed out|timeout/i.test(texto),
		erro: 'a conversao demorou demais e foi cancelada.',
		dica: 'tenta um arquivo mais curto ou menor.',
	},
]

const DICA_PADRAO = 'tenta de novo; se repetir, manda outro arquivo.'
const resolverTexto = (valor, ctx) => (typeof valor === 'function' ? valor(ctx) : valor)
const bate = (teste, texto, error) => (typeof teste === 'function' ? teste(texto, error) : teste.test(texto))

function mensagemDeErro(ctx, error, { falha, dica = DICA_PADRAO }) {
	const bruto = errorText(error)
	const causa = CAUSAS.find(({ teste }) => bate(teste, bruto, error)) || { erro: falha, dica }
	return montar(`❌ ${resolverTexto(causa.erro, ctx)}`, `_${resolverTexto(causa.dica, ctx)}_`)
}

function protegido(exec, { falha, dica } = {}) {
	return async (ctx) => {
		const baixados = []
		const baixar = ctx.downloadMedia
		ctx.downloadMedia = async (...args) => {
			const media = await baixar(...args)
			if (media?.path) baixados.push(media.path)
			return media
		}
		try {
			return await exec(ctx)
		} catch (error) {
			log.error(`falha em .${ctx.command.name}: ${error?.stack || errorText(error)}`)
			await ctx.react('❌')
			await ctx.reply(mensagemDeErro(ctx, error, { falha, dica })).catch(() => {})
		} finally {
			removeFiles(baixados)
		}
	}
}

export default [
	/* ────────────────────────── figurinha normal ────────────────────────── */
	{
		name: 'sticker',
		aliases: ['s', 'fig', 'figurinha', 'f', 'stiker', 'sredondo'],
		category: 'figurinhas',
		description: 'Converte imagem, video, GIF ou figurinha animada em figurinha 1:1 (ou redonda/inteira).',
		usage: '<responda midia> [redondo|inteiro|topo|baixo] [trecho: 0:05-0:13]',
		example: '.s   |   .s redondo   |   .s inteiro   |   .s 0:10-0:18',
		cooldown: 4000,
		slow: true,
		exec: protegido(
			async (ctx) => {
				const media = await downloadRecentMedia(ctx, ['image', 'video', 'sticker'])
				if (!media) {
					return ctx.replyTemp(
						aviso(`responda uma *imagem*, um *video* ou um *GIF* com ${cmd(ctx)}.`, `para figurinha com som, use ${cmd(ctx, 'ss')} num video.`),
						14_000,
					)
				}
				if (media.kind === 'audio') {
					return ctx.replyTemp(aviso('isso e um audio, nao da para virar figurinha.', 'manda uma imagem, um video ou um GIF.'), 12_000)
				}

				const opts = parseStickerOptions(ctx, config.media.stickerMaxSeconds, config.media.stickerMaxSeconds)
				if (ctx.usedName === 'sredondo' && !opts.fit) opts.fit = 'circle'

				await ctx.react('⏳')
				const anim = criarStatusAnimado(
					ctx,
					[
						`🎨 *Forjando figurinha...*\n\`[${barra(30, 100)}] 30%\` preparando quadros`,
						`🎨 *Forjando figurinha...*\n\`[${barra(75, 100)}] 75%\` ajustando 512x512 e EXIF`,
					],
					850,
				)
				await anim.iniciar()

				try {
					const result = await buildSticker(media.path, {
						...meta(),
						fit: opts.fit,
						cropPos: opts.cropPos,
						startSeconds: opts.startSeconds,
						maxSeconds: opts.maxSeconds,
					})
					await ctx.send({ sticker: result.buffer })
					await ctx.react('✅')
					statsStore.set('stickers', (statsStore.get('stickers', 0) || 0) + 1)

					const dados = []
					if (opts.fit) dados.push(['corte', opts.fit === 'circle' ? 'redondo' : opts.fit === 'contain' ? 'inteiro' : '1:1'])
					if (result.animated) dados.push(['duracao', `${result.duration.toFixed(1)}s`], ['fps', `${result.fps} fps`], ['qualidade', `q${result.quality}`])
					dados.push(['tamanho', humanBytes(result.size)])
					const nota = result.trimmed ? 'cortei o video para a figurinha caber no limite de 500KB.' : null
					await anim.finalizar(cartao('🎨', `Figurinha ${result.animated ? 'animada' : 'estatica'}`, dados, nota), { delayApagar: 20_000 })
				} catch (err) {
					await anim.finalizar(null, { apagar: true })
					throw err
				}
			},
			{ falha: 'nao consegui criar a figurinha.' },
		),
	},

	{
		name: 'sticker-audio',
		aliases: ['ss', 'figaudio', 'soundsticker', 'sca', 'som', 'figsom'],
		category: 'figurinhas',
		description: 'Cria figurinha COM SOM 1:1 sincronizada (ate 50s ou trecho ex: 0:10-0:30).',
		usage: '<responda video> [segundos (1-50) | trecho] [redondo|inteiro|topo|baixo]',
		example: '.ss   |   .ss 20   |   .ss 0:12-0:32   |   .ss redondo 15',
		cooldown: 6000,
		slow: true,
		exec: protegido(
			async (ctx) => {
				const media = await downloadRecentMedia(ctx, ['video'])
				if (!media) {
					return ctx.replyTemp(
						aviso(
							`responda um *video com audio* com ${cmd(ctx)}.`,
							`aceita duracao ou trecho: ex ${cmd(ctx, undefined, '20')} ou ${cmd(ctx, undefined, '0:10-0:30')} (ate ${config.media.soundMaxSeconds}s).`,
						),
						14_000,
					)
				}

				const soundCap = Number(settings.get('soundMaxSeconds', config.media.soundMaxSeconds)) || config.media.soundMaxSeconds
				const opts = parseStickerOptions(
					ctx,
					Math.min(config.media.soundSeconds, soundCap),
					soundCap,
				)

				const info = await probe(media.path)
				if (!info.hasVideo) {
					return ctx.replyTemp(aviso('isso nao tem video.', 'a figurinha com som precisa de um video.'), 12_000)
				}
				if (!info.hasAudio) {
					return ctx.replyTemp(aviso('esse video nao tem trilha de audio.', `manda um video com som, ou use ${cmd(ctx, 's')} para uma figurinha sem audio.`), 12_000)
				}

				const available = Math.max(1, (info.duration ?? opts.maxSeconds) - opts.startSeconds)
				const clip = Math.min(available, opts.maxSeconds)

				await ctx.react('⏳')
				const anim = criarStatusAnimado(
					ctx,
					[
						`🔉 *Montando figurinha com som (${clip.toFixed(0)}s)...*\n\`[${barra(25, 100)}] 25%\` otimizando quadros WebP`,
						`🔉 *Montando figurinha com som (${clip.toFixed(0)}s)...*\n\`[${barra(60, 100)}] 60%\` extraindo audio Ogg/Opus`,
						`🔉 *Montando figurinha com som (${clip.toFixed(0)}s)...*\n\`[${barra(90, 100)}] 90%\` empacotando audio + enviando`,
					],
					1100,
				)
				await anim.iniciar()

				const oggPath = tempPath('.ogg', 'snd')
				try {
					const sticker = await buildSticker(media.path, {
						...meta(),
						fit: opts.fit || 'cover',
						cropPos: opts.cropPos,
						startSeconds: opts.startSeconds,
						maxSeconds: clip,
						_probeInfo: info,
					})

					const kbps = clip > 25 ? Math.min(config.media.soundBitrateKbps, 24) : config.media.soundBitrateKbps
					await extractOpus(media.path, oggPath, sticker.duration ?? clip, {
						mode: 'clean',
						leadMs: Math.round(opts.startSeconds * 1000),
						kbps,
						gainDb: 0,
					})

					const sent = await sendSoundSticker(ctx.sock, ctx.chat, {
						webp: sticker.buffer,
						oggPath,
						seconds: Math.max(1, Math.round(sticker.duration ?? clip)),
						animated: sticker.animated,
						quoted: ctx.message,
						debug: config.debug,
					})

					statsStore.set('stickers', (statsStore.get('stickers', 0) || 0) + 1)
					statsStore.set('soundStickers', (statsStore.get('soundStickers', 0) || 0) + 1)

					if (sent.embedded === null) {
						await anim.finalizar(aviso('enviei, mas o audio pode nao ter ido junto.', 'atualize o WhatsApp do celular para a versao mais recente.'))
					} else {
						ctx.react('🔉').catch(() => {})
						const entregue = sticker.duration ?? clip
						const nota = sticker.trimmed
							? `video longo: ajustei pra ${entregue.toFixed(0)}s para caber no limite do WhatsApp.`
							: 'toque na figurinha para ouvir.'
						await anim.finalizar(
							cartao(
								'🔉',
								'Figurinha com som',
								[
									['duracao', `${entregue.toFixed(1)}s`],
									['video', `${sticker.fps || 24} fps · q${sticker.quality || 64}`],
									['audio', `Opus ${kbps} kbps`],
									['tamanho', humanBytes(sticker.size)],
								],
								nota,
							),
							{ delayApagar: 20_000 },
						)
					}
				} catch (err) {
					await anim.finalizar(null, { apagar: true })
					throw err
				} finally {
					removeFiles(oggPath)
				}
			},
			{ falha: 'nao consegui criar a figurinha com som.' },
		),
	},

	{
		name: 'trocasom',
		aliases: ['trocarsom', 'novosom', 'mussom', 'putsom', 'embutirsom'],
		category: 'figurinhas',
		description: 'Coloca uma musica (Spotify/SoundCloud/YouTube) ou o ultimo audio do chat numa figurinha, no trecho que voce escolher.',
		usage: '<musica ou link> [trecho: 10s-30s | 5s]  |  (sem musica) usa o ultimo audio do chat',
		example: '.trocasom mc poze 10s-30s   |   .trocasom 0:35   |   .trocasom (respondendo a figurinha, usa o audio do .estourado)',
		cooldown: 8000,
		slow: true,
		exec: protegido(
			async (ctx) => {
				const hardMax = Number(settings.get('soundMaxSeconds', config.media.soundMaxSeconds)) || config.media.soundMaxSeconds
				const opts = parseTrocasom(ctx, hardMax)

				// 1) a figurinha/visual: anexada, citada ou a ultima midia do chat
				const own = await ctx.downloadMedia({ which: 'own' }).catch(() => null)
				const quotedMedia = ctx.quoted?.message ? await ctx.downloadMedia({ message: ctx.quoted.message }).catch(() => null) : null
				const visuais = [own, quotedMedia].filter((m) => m && ['sticker', 'image', 'video'].includes(m.kind))
				const audios = [own, quotedMedia].filter((m) => m && m.kind === 'audio')

				let visual = visuais[0] || null
				let visualCleanup = () => {}
				if (!visual) {
					const recent = getRecentContext(ctx, 60_000)
					if (recent?.message && ['sticker', 'image', 'video'].includes(recent.kind)) {
						visual = await ctx.downloadMedia({ message: recent.message }).catch(() => null)
					}
				}
				if (!visual) {
					// Ultima figurinha/imagem que passou no chat (inclusive a que o bot mandou).
					const mem = getRecentMedia(ctx.chat, 'visual')
					const baixada = await materializarMemoria(ctx, mem, 'trocavis')
					if (baixada) {
						visual = { path: baixada.path, kind: mem.kind }
						visualCleanup = () => removeFiles(baixada.path)
					}
				}
				if (!visual) {
					return ctx.replyTemp(
						aviso(
							`responda uma *figurinha* (ou mande ela junto) com ${cmd(ctx)}.`,
							`ex: ${cmd(ctx, undefined, 'mc poze 10s-30s')} · a musica vem do Spotify/SoundCloud/YouTube.`,
						),
						14_000,
					)
				}

				// 2) o audio: nome/link no comando tem prioridade; senao um audio citado/anexado
				let audioPath = null
				let audioLeadMs = 0
				let audioCleanup = () => {}
				let audioLabel = ''
				let audioVia = ''
				try {
					if (opts.term) {
						const baixado = await baixarAudioTrocasom(opts.term, {
							inicio: opts.startSeconds,
							fim: opts.startSeconds + opts.durCap + 2,
						})
						audioPath = baixado.path
						audioCleanup = () => removeFiles(baixado.path)
						audioLeadMs = 0
						audioLabel = baixado.title
						audioVia = baixado.via
					} else if (audios[0]) {
						audioPath = audios[0].path
						audioLeadMs = Math.round(opts.startSeconds * 1000)
						audioLabel = 'audio enviado'
						audioVia = 'anexo'
					} else if (getRecentMedia(ctx.chat, 'audio')) {
						// Reaproveita o ultimo audio do chat (ex.: o que o `.estourado` mandou).
						const mem = getRecentMedia(ctx.chat, 'audio')
						const baixada = await materializarMemoria(ctx, mem, 'trocaaudio')
						if (baixada) {
							audioPath = baixada.path
							audioCleanup = () => removeFiles(baixada.path)
							audioLeadMs = Math.round(opts.startSeconds * 1000)
							audioLabel = mem.fileName || 'audio do chat'
							audioVia = 'audio do chat'
						}
					}

					if (!audioPath) {
						return ctx.replyTemp(
							aviso(
								`manda o *nome ou o link da musica* junto com ${cmd(ctx)}.`,
								`ex: ${cmd(ctx, undefined, 'mc poze 10s-30s')} · ou mande um audio no chat (ex: .estourado) e tente de novo.`,
							),
							14_000,
						)
					}

					await ctx.react('⏳')
					const anim = criarStatusAnimado(
						ctx,
						[
							`🎵 *Trocando o som (${opts.durCap.toFixed(0)}s)...*\n\`[${barra(25, 100)}] 25%\` preparando a figurinha`,
							`🎵 *Trocando o som (${opts.durCap.toFixed(0)}s)...*\n\`[${barra(60, 100)}] 60%\` ajustando o audio Ogg/Opus`,
							`🎵 *Trocando o som (${opts.durCap.toFixed(0)}s)...*\n\`[${barra(90, 100)}] 90%\` empacotando e enviando`,
						],
						1100,
					)
					await anim.iniciar()

					const oggPath = tempPath('.ogg', 'snd')
					try {
						const sticker = await buildSticker(visual.path, {
							...meta(),
							fit: opts.fit || 'cover',
							cropPos: opts.cropPos,
							startSeconds: 0,
							maxSeconds: opts.durCap,
						})

						// A figurinha animada tem o seu proprio tamanho; o audio acompanha essa duracao.
						const entregue = sticker.animated ? (sticker.duration ?? opts.durCap) : Math.min(opts.durCap, config.media.soundSeconds)
						const kbps = entregue > 25 ? Math.min(config.media.soundBitrateKbps, 24) : config.media.soundBitrateKbps
						await extractOpus(audioPath, oggPath, entregue, { mode: 'clean', leadMs: audioLeadMs, kbps, gainDb: 0 })

						const sent = await sendSoundSticker(ctx.sock, ctx.chat, {
							webp: sticker.buffer,
							oggPath,
							seconds: Math.max(1, Math.round(entregue)),
							animated: sticker.animated,
							quoted: ctx.message,
							debug: config.debug,
						})

						statsStore.set('stickers', (statsStore.get('stickers', 0) || 0) + 1)
						statsStore.set('soundStickers', (statsStore.get('soundStickers', 0) || 0) + 1)

						if (sent.embedded === null) {
							await anim.finalizar(aviso('enviei, mas o audio pode nao ter ido junto.', 'atualize o WhatsApp do celular para a versao mais recente.'))
						} else {
							ctx.react('🔉').catch(() => {})
							await anim.finalizar(
								cartao(
									'🎵',
									'Som trocado',
									[
										['musica', truncate(audioLabel, 32)],
										['trecho', `${humanTime(opts.startSeconds)} - ${humanTime(opts.startSeconds + entregue)}`],
										['figurinha', `${entregue.toFixed(1)}s · ${sticker.animated ? `${sticker.fps || 24} fps` : 'estatica'}`],
										['audio', `Opus ${kbps} kbps`],
										['via', audioVia || 'musica'],
										['tamanho', humanBytes(sticker.size)],
									],
									sticker.animated ? 'toque na figurinha para ouvir.' : 'figurinha estatica: se nao tocar som, mande uma figurinha animada.',
								),
								{ delayApagar: 20_000 },
							)
						}
					} catch (err) {
						await anim.finalizar(null, { apagar: true })
						throw err
					} finally {
						removeFiles(oggPath)
					}
				} finally {
					audioCleanup()
					visualCleanup()
				}
			},
			{ falha: 'nao consegui trocar o som da figurinha.' },
		),
	},

	/* ──────────────────────── FIGURINHA GLITCH ──────────────────────── */
	{
		name: 'sticker-glitch',
		aliases: ['sg', 'glitch', 'figglitch', 'travazap', 'bugsticker'],
		category: 'figurinhas',
		description: 'Cria uma figurinha glitch com thumbnail disfarcada.',
		usage: '<responda imagem ou video>',
		example: '.sg',
		cooldown: 8000,
		slow: true,
		exec: protegido(
			async (ctx) => {
				const media = await downloadRecentMedia(ctx, ['image', 'video'])
				if (!media) {
					return ctx.replyTemp(
						aviso(`responda uma *imagem* ou *video* com ${cmd(ctx)}.`, 'a figurinha vai parecer normal, com payload pesado embutido.'),
						14_000,
					)
				}
				if (media.kind === 'audio' || media.kind === 'sticker') {
					return ctx.replyTemp(aviso('manda uma *imagem* ou *video* comum para gerar a figurinha glitch.'), 12_000)
				}

				await ctx.react('💀')
				const anim = criarStatusAnimado(
					ctx,
					[
						`💀 *Injetando payload glitch...*\n\`[${barra(35, 100)}] 35%\` gerando quadros de ruido`,
						`💀 *Injetando payload glitch...*\n\`[${barra(80, 100)}] 80%\` empacotando EXIF pesado`,
					],
					900,
				)
				await anim.iniciar()

				try {
					const glitchBuf = await buildGlitchSticker(media.path, meta())
					await ctx.send({ sticker: glitchBuf })
					statsStore.set('stickers', (statsStore.get('stickers', 0) || 0) + 1)
					await anim.finalizar(
						cartao('💀', 'Figurinha Glitch', [
							['quadros', '30 (ruido + capa)'],
							['tamanho', humanBytes(glitchBuf.length)],
							['status', 'enviada'],
						]),
						{ delayApagar: 20_000 },
					)
				} catch (err) {
					await anim.finalizar(null, { apagar: true })
					throw err
				}
			},
			{ falha: 'nao consegui criar a figurinha glitch.' },
		),
	},

	/* ───────────────────────────── take / rename ───────────────────────────── */
	{
		name: 'take',
		aliases: ['rename', 'roubar', 'assinar'],
		category: 'figurinhas',
		description: 'Troca o nome do pacote e o autor de uma figurinha (com ou sem som).',
		usage: 'pack | autor  (respondendo uma figurinha)',
		example: '.take ZapForge | Joao',
		cooldown: 4000,
		exec: protegido(
			async (ctx) => {
				const media = await downloadRecentMedia(ctx, ['sticker'])
				if (!media || media.kind !== 'sticker') {
					return ctx.replyTemp(aviso(`responda uma *figurinha* com ${cmd(ctx)}.`, `ex: ${cmd(ctx, undefined, 'pack | autor')}.`), 12_000)
				}

				const [packArg, authorArg] = ctx.query.split('|').map((part) => part?.trim())
				const pack = packArg || settings.get('stickerPack', config.media.stickerPack)
				const author = authorArg || settings.get('stickerAuthor', config.media.stickerAuthor)

				const webp = fs.readFileSync(media.path)
				const updated = attachExif(stripExif(webp), stickerMetadata({ pack, author, emojis: readExif(webp)?.emojis || ['🙂'] }))
				await ctx.send({ sticker: updated })
				await ctx.react('✅')
				await ctx.replyTemp(cartao('✍️', 'Figurinha assinada', [['pacote', pack], ['autor', author], ['tamanho', humanBytes(updated.length)]]), 20_000).catch(() => {})
			},
			{ falha: 'nao consegui trocar o pacote dessa figurinha.' },
		),
	},

	/* ────────────────────────────── info ────────────────────────────── */
	{
		name: 'sticker-info',
		aliases: ['sinfo', 'figinfo', 'stk'],
		category: 'figurinhas',
		description: 'Mostra pacote, autor e detalhes tecnicos da figurinha.',
		usage: '<responda uma figurinha>',
		example: '.sinfo',
		cooldown: 3000,
		exec: protegido(
			async (ctx) => {
				const media = await downloadRecentMedia(ctx, ['sticker'])
				if (!media || media.kind !== 'sticker') return ctx.replyTemp(aviso(`responda uma *figurinha* com ${cmd(ctx)}.`), 12_000)
				const buffer = fs.readFileSync(media.path)
				const info = parseWebp(buffer)
				const exif = readExif(buffer) || {}
				const hasAudio = Boolean(ctx.quoted?.message?.stickerMessage?.isAnimated && (ctx.quoted?.message?.stickerMessage?.seconds || 0) > 0)
				await ctx.replyTemp(
					cartao(
						'🔎',
						'Raio-X da Figurinha',
						[
							['pacote', exif['sticker-pack-name'] || '(sem nome)'],
							['autor', exif['sticker-pack-publisher'] || '(sem autor)'],
							['emojis', (exif.emojis || []).join(' ') || '(nenhum)'],
							['tipo', info?.animated ? `animada (${info.frames} quadros)` : 'estatica'],
							['resolucao', `${info?.width || '?'}x${info?.height || '?'}`],
							['tamanho', humanBytes(media.bytes)],
							info?.animated ? ['duracao', `${info.duration.toFixed(2)}s`] : null,
							hasAudio ? ['audio', 'sim (embutido)'] : null,
						].filter(Boolean),
					),
					30_000,
				)
			},
			{ falha: 'nao consegui ler essa figurinha.' },
		),
	},

	/* ──────────────────────────── figurinha -> foto / GIF ──────────────────────────── */
	{
		name: 'toimage',
		aliases: ['toimg', 'tofoto', 't2i'],
		category: 'figurinhas',
		description: 'Converte figurinha (estatica ou animada) em PNG ou GIF animado.',
		usage: '[gif]  (respondendo uma figurinha)',
		example: '.toimg   |   .toimg gif',
		cooldown: 4000,
		slow: true,
		exec: protegido(
			async (ctx) => {
				const media = await downloadRecentMedia(ctx, ['sticker'])
				if (!media || media.kind !== 'sticker') {
					return ctx.replyTemp(aviso(`responda uma *figurinha* com ${cmd(ctx)}.`, `para virar GIF animado: ${cmd(ctx, undefined, 'gif')}.`), 12_000)
				}

				const info = parseWebp(fs.readFileSync(media.path))
				const wantsGif = /gif|anim/i.test(ctx.query)
				await ctx.react('⏳')

				if (wantsGif && info?.animated) {
					const gif = await mediaToGif(media.path)
					await ctx.send(gifPayload(gif))
					await ctx.react('✅')
					return
				}

				const unpacked = info?.animated ? unpackAnimatedWebp(media.path) : null
				const sourceForPng = unpacked?.firstFrame || media.path
				const output = tempPath('.png', 'toimg')
				try {
					await runFfmpeg(['-i', sourceForPng, '-frames:v', '1', output])
					await ctx.send({
						image: fs.readFileSync(output),
						mimetype: 'image/png',
						caption: info?.animated ? '🖼️ primeiro quadro da figurinha _(use `.toimg gif` para animada)_' : '🖼️ figurinha convertida em imagem',
					})
					await ctx.react('✅')
				} finally {
					unpacked?.cleanup?.()
					removeFiles(output)
				}
			},
			{ falha: 'nao consegui converter a figurinha.' },
		),
	},

	/* ────────────────────────────── texto -> sticker ────────────────────────────── */
	{
		name: 'attp',
		aliases: ['textosticker', 'txtfig'],
		category: 'figurinhas',
		description: 'Transforma texto em figurinha transparente com cores.',
		usage: '[branco|neon|roxo|ouro|fogo|verde|rosa] <texto>',
		example: '.attp bom dia   |   .attp neon zapforge',
		cooldown: 4000,
		slow: true,
		exec: protegido(
			async (ctx) => {
				if (!ctx.query) {
					return ctx.replyTemp(
						aviso('manda um texto pra virar figurinha.', `ex: ${cmd(ctx, 'attp', 'neon salve')} · cores: ${Object.keys(ATTP_COLORS).join(', ')}`),
						12_000,
					)
				}
				const first = (ctx.args[0] || '').toLowerCase()
				const hasColor = Boolean(ATTP_COLORS[first] && ctx.args.length > 1)
				const styleKey = hasColor ? ATTP_COLORS[first] : 'attp'
				const text = hasColor ? ctx.args.slice(1).join(' ') : ctx.query

				await ctx.react('✨')
				const png = await renderTextImage(text, TEXT_STYLES[styleKey])
				try {
					const sticker = await buildSticker(png, meta())
					await ctx.send({ sticker: sticker.buffer })
				} finally {
					removeFiles(png)
				}
			},
			{ falha: 'nao consegui criar a figurinha de texto.', dica: 'tenta de novo com um texto mais curto.' },
		),
	},

	{
		name: 'brat',
		aliases: ['bratgenerator', 'bratdark'],
		category: 'figurinhas',
		description: 'Faz figurinha estilo "brat" (branco, escuro ou verde lima).',
		usage: '[dark|verde] <texto>',
		example: '.brat zapforge   |   .brat dark modo noturno   |   .brat verde charli',
		cooldown: 4000,
		slow: true,
		exec: protegido(
			async (ctx) => {
				if (!ctx.query) return ctx.replyTemp(aviso('manda um texto pra figurinha brat.', `ex: ${cmd(ctx, 'brat', 'zapforge')} ou ${cmd(ctx, 'brat', 'dark texto')}`), 12_000)
				const first = (ctx.args[0] || '').toLowerCase()
				let styleKey = ctx.usedName === 'bratdark' ? 'bratdark' : 'brat'
				let text = ctx.query
				if ((first === 'dark' || first === 'preto' || first === 'escuro') && ctx.args.length > 1) {
					styleKey = 'bratdark'
					text = ctx.args.slice(1).join(' ')
				} else if ((first === 'verde' || first === 'lime' || first === 'lima') && ctx.args.length > 1) {
					styleKey = 'bratverde'
					text = ctx.args.slice(1).join(' ')
				}

				await ctx.react('🖤')
				const png = await renderTextImage(text, TEXT_STYLES[styleKey])
				try {
					const sticker = await buildSticker(png, meta())
					await ctx.send({ sticker: sticker.buffer })
				} finally {
					removeFiles(png)
				}
			},
			{ falha: 'nao consegui criar a figurinha de texto.', dica: 'tenta de novo com um texto mais curto.' },
		),
	},

	/* ──────────────────────── pacote padrao da figurinha ──────────────────────── */
	{
		name: 'setmeta',
		aliases: ['setpack', 'pack'],
		category: 'figurinhas',
		description: 'Define o nome do pacote e o autor das proximas figurinhas.',
		usage: 'pack | autor  (sem argumentos, volta ao padrao)',
		example: '.setmeta Meu Pack | Joao',
		cooldown: 2000,
		exec: protegido(
			async (ctx) => {
				if (!ctx.query) {
					settings.set('stickerPack', config.media.stickerPack)
					settings.set('stickerAuthor', config.media.stickerAuthor)
					return ctx.reply(cartao('✅', 'Padrao restaurado', [['pacote', config.media.stickerPack], ['autor', config.media.stickerAuthor]]))
				}
				const [pack, author] = ctx.query.split('|').map((part) => part?.trim())
				settings.set('stickerPack', pack || config.media.stickerPack)
				settings.set('stickerAuthor', author || settings.get('stickerAuthor', config.media.stickerAuthor))
				await ctx.reply(
					cartao('✅', 'Padrao atualizado', [['pacote', settings.get('stickerPack')], ['autor', settings.get('stickerAuthor')]], 'vale para as proximas figurinhas.'),
				)
			},
			{ falha: 'nao consegui salvar o pacote.', dica: 'tenta de novo em instantes.' },
		),
	},

	/* ──────────────────────── GIFs animados ──────────────────────── */
	{
		name: 'gif',
		aliases: ['giftext', 'textoanimado'],
		category: 'figurinhas',
		description: 'Cria um GIF animado a partir de um texto.',
		usage: '[neon|pulse|arco|glitch] <texto>',
		example: '.gif neon salve',
		cooldown: 5000,
		slow: true,
		exec: protegido(
			async (ctx) => {
				if (!ctx.query) {
					return ctx.replyTemp(aviso('manda um texto pra virar GIF.', `ex: ${cmd(ctx, 'gif', 'neon salve')} · estilos: ${GIF_STYLES.join(', ')}`), 12_000)
				}
				const first = (ctx.args[0] || '').toLowerCase()
				const hasStyle = GIF_STYLES.includes(first) && ctx.args.length > 1
				const style = hasStyle ? first : 'neon'
				const text = hasStyle ? ctx.args.slice(1).join(' ') : ctx.query

				await ctx.react('⏳')
				const gif = await createTextGif(text, style)
				await ctx.send(gifPayload(gif))
				ctx.react('✨').catch(() => {})
			},
			{ falha: 'nao consegui gerar o GIF.', dica: 'tenta um texto mais curto.' },
		),
	},

	{
		name: 'togif',
		aliases: ['gifar', 'videotogif'],
		category: 'figurinhas',
		description: 'Converte figurinha animada ou video em GIF do WhatsApp.',
		usage: '<responda uma figurinha ou video>',
		example: '.togif',
		cooldown: 5000,
		slow: true,
		exec: protegido(
			async (ctx) => {
				const media = await downloadRecentMedia(ctx, ['sticker', 'video'])
				if (!media || !['sticker', 'video'].includes(media.kind)) {
					return ctx.replyTemp(aviso('responda uma figurinha animada ou um video.', `ex: responda e mande ${cmd(ctx, 'togif')}`), 12_000)
				}
				await ctx.react('⏳')
				const gif = await mediaToGif(media.path)
				await ctx.send(gifPayload(gif))
				ctx.react('✅').catch(() => {})
			},
			{ falha: 'nao consegui converter para GIF.', dica: 'confira se a figurinha ou video nao esta corrompido.' },
		),
	},

	{
		name: 'gifmaker',
		aliases: ['gifbanner', 'maker', 'makerbanner'],
		category: 'figurinhas',
		description: 'Gera um GIF animado estilizado sob demanda.',
		usage: '[tema] <titulo> | [subtitulo]',
		example: '.gifmaker cyber ZAPFORGE | bot de whatsapp',
		cooldown: 5000,
		slow: true,
		exec: protegido(
			async (ctx) => {
				const themes = Object.keys(BANNER_THEMES)
				if (!ctx.query) {
					return ctx.replyTemp(
						aviso(
							'manda o titulo do GIF.',
							`ex: ${cmd(ctx, 'gifmaker', 'cyber MEU SERVER | suporte 24h')} · temas: ${themes.join(', ')}`,
						),
						14_000,
					)
				}
				const first = (ctx.args[0] || '').toLowerCase()
				const hasTheme = themes.includes(first) && ctx.args.length > 1
				const theme = hasTheme ? first : 'cyber'
				const rawText = hasTheme ? ctx.args.slice(1).join(' ') : ctx.query
				const [title, subtitle = ''] = rawText.split('|').map((s) => s.trim())

				await ctx.react('⏳')
				const gif = await renderBannerGif({
					title: title || 'ZAPFORGE',
					subtitle,
					badge: theme.toUpperCase(),
					theme,
					useCache: false,
				})
				if (!gif) return ctx.replyTemp('nao consegui gerar o GIF (verifique se ha fonte instalada).', 12_000)
				await ctx.send(gifPayload(gif))
				ctx.react('✨').catch(() => {})
			},
			{ falha: 'nao consegui gerar o GIF.', dica: 'tenta um titulo mais curto.' },
		),
	},

	/* ──────────────────────── EMOJI MIX (Emoji Kitchen) ──────────────────────── */
	{
		name: 'emojimix',
		aliases: ['emix', 'mixemoji', 'juntaremoji'],
		category: 'figurinhas',
		description: 'Mistura dois emojis em uma figurinha (Google Emoji Kitchen).',
		usage: '<emoji1> + <emoji2>',
		example: '.emojimix 😀+😎   |   .emix 😭 💀',
		cooldown: 4000,
		slow: true,
		exec: protegido(
			async (ctx) => {
				const raw = ctx.query.replace(/\+/g, ' ').trim()
				const seg = new Intl.Segmenter('pt', { granularity: 'grapheme' })
				const tokens = [...seg.segment(raw)].map((s) => s.segment.trim()).filter((g) => g && /\p{Extended_Pictographic}/u.test(g))
				if (tokens.length < 2) {
					return ctx.replyTemp(aviso('mande dois emojis pra misturar.', `ex: ${cmd(ctx, 'emojimix', '😀+😎')} ou ${cmd(ctx, 'emix', '🔥 🧊')}`), 12_000)
				}

				const [e1, e2] = tokens
				await ctx.react('🧪')
				const url = await resolveEmojiKitchenUrl(e1, e2)
				if (!url) {
					return ctx.replyTemp(aviso(`a combinacao ${e1} + ${e2} nao existe no Emoji Kitchen.`, 'tenta outros dois emojis populares (ex: 😀 + 😎, 🔥 + 🧊, 😭 + 💀).'), 12_000)
				}

				const res = await request(url, { timeout: 15_000, totalTimeout: 15_000 })
				if (!res.ok) throw new Error(`HTTP ${res.status}`)
				const png = tempPath('.png', 'emix')
				fs.writeFileSync(png, await readBytes(res))
				try {
					const sticker = await buildSticker(png, { ...meta(), fit: 'contain' })
					await ctx.send({ sticker: sticker.buffer })
					statsStore.set('stickers', (statsStore.get('stickers', 0) || 0) + 1)
					await ctx.react('✨')
				} finally {
					removeFiles(png)
				}
			},
			{ falha: 'nao consegui misturar esses emojis.' },
		),
	},
]

const KITCHEN_DATES = [
	'20240530', '20240206', '20231113', '20230803', '20230418', '20230301',
	'20221107', '20220823', '20220506', '20220203', '20211115', '20210831',
	'20210521', '20210218', '20201001',
]

function emojiCodeVariants(emoji) {
	const full = [...emoji].map((c) => `u${c.codePointAt(0).toString(16).toLowerCase()}`)
	const noFe = full.filter((h) => h !== 'ufe0f')
	return [...new Set([full.join('-'), noFe.join('-')])]
}

async function resolveEmojiKitchenUrl(e1, e2) {
	const candidates = []
	for (const d of KITCHEN_DATES) {
		for (const p1 of emojiCodeVariants(e1)) {
			for (const p2 of emojiCodeVariants(e2)) {
				candidates.push(`https://www.gstatic.com/android/keyboard/emojikitchen/${d}/${p1}/${p1}_${p2}.png`)
				candidates.push(`https://www.gstatic.com/android/keyboard/emojikitchen/${d}/${p2}/${p2}_${p1}.png`)
			}
		}
	}
	const unique = [...new Set(candidates)]
	for (let i = 0; i < unique.length; i += 8) {
		const ac = new AbortController()
		const found = await Promise.any(
			unique.slice(i, i + 8).map(async (url) => {
				const response = await request(url, { method: 'HEAD', timeout: 6000, totalTimeout: 6000, signal: ac.signal })
				if (!response.ok) throw new Error('404')
				ac.abort()
				return url
			}),
		).catch(() => null)
		if (found) return found
	}
	return null
}

function stripExif(buffer) {
	const info = parseWebp(buffer)
	if (!info) return buffer
	const exif = info.chunks.find((chunk) => chunk.type === 'EXIF')
	if (!exif) return buffer
	const start = exif.offset - 8
	const end = exif.offset + exif.size + (exif.size % 2)
	const out = Buffer.concat([buffer.subarray(0, start), buffer.subarray(end)])
	out.writeUInt32LE(out.length - 8, 4)
	return out
}
