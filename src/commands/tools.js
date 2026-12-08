/**
 * Ferramentas completas do dia a dia (midia, efeitos MP3, TTS ilimitado,
 * clima, cotacoes, traducao, Wikipedia, letras, utilitarios e lembretes).
 */

import crypto from 'node:crypto'
import dns from 'node:dns/promises'
import fs from 'node:fs'
import QRCode from 'qrcode'
import { config } from '../config.js'
import { remindersStore, settings } from '../store.js'
import { extractText, jidNumber } from '../wa/send.js'
import { downloadRecentMedia, getRecentContext, sendWizardPoll } from '../core/wizard.js'
import { chunkText, getJson, getText, humanBytes, humanTime, humanUptime, readBytes, removeFiles, request, shortId, tempPath } from '../utils/helpers.js'
import { buildSticker } from '../media/sticker.js'
import { computeWaveform, opusDuration } from '../media/audio.js'
import { probe } from '../media/probe.js'
import { runFfmpeg } from '../media/ffmpeg.js'
import { extrairRecorte, rotuloRecorte } from '../media/recorte.js'
import { aviso, barra, cartao, cmd, criarStatusAnimado, montar, secao, tabela, titulo } from '../ui/format.js'
import { extractThumb } from '../ui/gif.js'

const URL_RE = /https?:\/\/[^\s<>"']+/i
const needText = (ctx) => !ctx.query || ctx.query.length < 1

/** Avaliador seguro de expressoes matematicas (%, sqrt, trig, log, potencias, pi). */
function evalMath(expr) {
	let clean = String(expr || '')
		.replace(/,/g, '.')
		.replace(/[×xX](?=\s*\d|\s*\()/g, '*')
		.replace(/÷/g, '/')
		.replace(/\bpi\b/gi, `(${Math.PI})`)
		.replace(/\be\b(?![+\-\d])/gi, `(${Math.E})`)
		.replace(/(\d+(?:\.\d+)?)\s*%\s*(?:de|of)\s*(\d+(?:\.\d+)?)/gi, '(($1/100)*$2)')
		.replace(/\bsqrt\s*\(/gi, 'Math.sqrt(')
		.replace(/\babs\s*\(/gi, 'Math.abs(')
		.replace(/\bsin\s*\(/gi, 'Math.sin(')
		.replace(/\bcos\s*\(/gi, 'Math.cos(')
		.replace(/\btan\s*\(/gi, 'Math.tan(')
		.replace(/\blog\s*\(/gi, 'Math.log10(')
		.replace(/\bln\s*\(/gi, 'Math.log(')
		.replace(/\bround\s*\(/gi, 'Math.round(')
		.replace(/\bfloor\s*\(/gi, 'Math.floor(')
		.replace(/\bceil\s*\(/gi, 'Math.ceil(')
		.replace(/\^/g, '**')
		.trim()

	const stripped = clean.replace(/Math\.(sqrt|abs|sin|cos|tan|log10|log|round|floor|ceil)/g, '')
	if (!stripped || !/^[0-9+\-*/().%\s]+$/.test(stripped)) return null
	try {
		const result = Function(`"use strict"; return (${clean})`)()
		if (typeof result !== 'number' || !Number.isFinite(result)) return null
		return Math.round(result * 1e10) / 1e10
	} catch {
		return null
	}
}

function parseDuration(token) {
	const m = /^(\d+(?:[.,]\d+)?)(s|seg|m|min|h|hr|d|dia|dias)?$/i.exec(String(token || '').trim())
	if (!m) return null
	const val = Number.parseFloat(m[1].replace(',', '.'))
	const unit = (m[2] || 'm').toLowerCase()
	const mult = unit.startsWith('s') ? 1000 : unit.startsWith('h') ? 3600_000 : unit.startsWith('d') ? 86_400_000 : 60_000
	const ms = Math.round(val * mult)
	if (ms < 5000 || ms > 7 * 86_400_000) return null
	return ms
}

function buildAtempoFilter(factor) {
	const stages = []
	let f = factor
	while (f > 2.0) {
		stages.push('atempo=2.0')
		f /= 2.0
	}
	while (f < 0.5) {
		stages.push('atempo=0.5')
		f /= 0.5
	}
	stages.push(`atempo=${Number(f.toFixed(4))}`)
	return stages.join(',')
}

// ── lembretes persistentes ──────────────────────────────────

const scheduledTimers = new Map()

async function deliverReminder(sock, item) {
	scheduledTimers.delete(item.id)
	const list = remindersStore.get('items', [])
	remindersStore.set(
		'items',
		list.filter((entry) => entry.id !== item.id),
	)
	const num = jidNumber(item.sender)
	const text = montar(titulo('⏰', 'Lembrete Disparado!'), `▸ @${num}\n▸ _${item.text}_`)
	await sock.sendMessage(item.chat, { text, mentions: [item.sender] }).catch(() => {})
}

function armReminderTimer(sock, item) {
	if (!sock || scheduledTimers.has(item.id)) return
	const delay = Math.max(500, item.dueAt - Date.now())
	const timer = setTimeout(() => {
		deliverReminder(sock, item).catch(() => {})
	}, delay)
	timer.unref?.()
	scheduledTimers.set(item.id, timer)
}

export async function flushDueReminders(sock) {
	const items = remindersStore.get('items', [])
	if (!Array.isArray(items) || !items.length) return
	for (const item of items) {
		if (!item?.id || !item.chat || !item.sender) continue
		if (item.dueAt <= Date.now()) {
			await deliverReminder(sock, item)
		} else {
			armReminderTimer(sock, item)
		}
	}
}

const LANG_ALIASES = {
	pt: 'pt', portugues: 'pt', br: 'pt',
	en: 'en', ingles: 'en', english: 'en',
	es: 'es', espanhol: 'es', spanish: 'es',
	fr: 'fr', frances: 'fr',
	de: 'de', alemao: 'de',
	it: 'it', italiano: 'it',
	ja: 'ja', japones: 'ja',
	ko: 'ko', coreano: 'ko',
	ru: 'ru', russo: 'ru',
	ar: 'ar', arabe: 'ar',
	zh: 'zh-CN', chines: 'zh-CN',
}

const LANG_NAMES = {
	pt: 'Portugues',
	'pt-BR': 'Portugues',
	en: 'Ingles',
	es: 'Espanhol',
	fr: 'Frances',
	de: 'Alemao',
	it: 'Italiano',
	ja: 'Japones',
	ko: 'Coreano',
	ru: 'Russo',
	ar: 'Arabe',
	'zh-CN': 'Chines',
	zh: 'Chines',
}

const AUDIO_FX = {
	bass: { label: '🔊 Bass Boost', filter: 'equalizer=f=65:width_type=h:width=60:g=11,acompressor=threshold=-14dB:ratio=3' },
	grave: { label: '🎙️ Voz Grave', filter: 'asetrate=48000*0.78,aresample=48000,atempo=1.22' },
	agudo: { label: '🐿️ Voz Aguda', filter: 'asetrate=48000*1.32,aresample=48000,atempo=0.76' },
	'8d': { label: '🎧 Audio 8D', filter: 'apulsator=hz=0.18,aecho=0.8:0.85:40:0.3' },
	eco: { label: '🏛️ Eco / Reverb', filter: 'aecho=0.8:0.88:220:0.45' },
	estourado: { label: '💥 Estourado (70%)', filter: 'lowshelf=f=85:g=11,volume=5dB,asoftclip=type=tanh,alimiter=limit=0.94' },
	robo: { label: '🤖 Voz Robo', filter: 'flanger=delay=12:depth=6:regen=60:width=80:speed=4,vibrato=f=45:d=0.5,aecho=0.8:0.8:25|45:0.45|0.35' },
	radio: { label: '📻 Radio / Walkie', filter: 'highpass=f=450,lowpass=f=2800,acompressor=threshold=-18dB:ratio=6,volume=4dB' },
}

const MP3_FX = {
	estourado: {
		label: '🔊 Estourado com Grave (70%)',
		filter: 'lowshelf=f=85:g=11,equalizer=f=55:width_type=h:width=45:g=5,volume=5dB,asoftclip=type=tanh,alimiter=limit=0.94',
	},
	graveextremo: {
		label: '💥 Grave Extremo',
		filter: 'lowshelf=f=90:g=16,equalizer=f=55:width_type=h:width=50:g=8,volume=8dB,asoftclip=type=tanh,alimiter=limit=0.96',
	},
	estouradovoz: {
		label: '🔥 Voz Alta + Grave Estourado',
		filter: 'highpass=f=65,lowshelf=f=90:g=10,equalizer=f=2500:width_type=h:width=1000:g=4,volume=6dB,asoftclip=type=tanh,alimiter=limit=0.94',
	},
	vozalta: {
		label: '📢 Voz Alta (Limpa)',
		filter: 'highpass=f=90,equalizer=f=2800:width_type=h:width=1200:g=6,acompressor=threshold=-18dB:ratio=4:attack=5:release=60,volume=8dB,alimiter=limit=0.95',
	},
	bass: {
		label: '🎛️ Bass Boost Limpo',
		filter: 'lowshelf=f=85:g=11,acompressor=threshold=-14dB:ratio=3,alimiter=limit=0.95',
	},
	subgrave: {
		label: '🔉 Sub-grave Pesado',
		filter: 'lowshelf=f=60:g=13,equalizer=f=42:width_type=h:width=35:g=6,acompressor=threshold=-16dB:ratio=3,alimiter=limit=0.95',
	},
	'8d': {
		label: '🎧 Audio 8D',
		filter: 'apulsator=hz=0.18,aecho=0.8:0.85:40:0.3',
	},
	nightcore: {
		label: '⚡ Nightcore (Acelerado)',
		filter: 'asetrate=48000*1.18,aresample=48000',
	},
	slowed: {
		label: '🌙 Slowed + Reverb',
		filter: 'asetrate=48000*0.85,aresample=48000,aecho=0.8:0.88:120:0.35',
	},
	reverb: {
		label: '🏛️ Reverb / Estudio',
		filter: 'aecho=0.8:0.88:140:0.42',
	},
}

const MP3_FX_ALIASES = {
	estourado: 'estourado',
	estourar: 'estourado',
	estouradao: 'graveextremo',
	extremo: 'graveextremo',
	earrape: 'graveextremo',
	graveextremo: 'graveextremo',
	estouradovoz: 'estouradovoz',
	vozalta: 'vozalta',
	alto: 'vozalta',
	alta: 'vozalta',
	bass: 'bass',
	bassboost: 'bass',
	subgrave: 'subgrave',
	sub: 'subgrave',
	grave: 'estourado',
	'8d': '8d',
	nightcore: 'nightcore',
	slowed: 'slowed',
	reverb: 'reverb',
}

async function applyAudioEffect(ctx, fxKey, mediaOverride = null) {
	const fx = AUDIO_FX[fxKey]
	if (!fx) return
	const media = mediaOverride || (await downloadRecentMedia(ctx, ['audio', 'video']))
	if (!media || !['audio', 'video'].includes(media.kind)) {
		if (media?.path) removeFiles(media.path)
		return ctx.replyTemp(aviso('responda uma musica, audio ou video.'), 12_000)
	}
	const info = await probe(media.path).catch(() => ({ hasAudio: true }))
	if (!info.hasAudio) {
		removeFiles(media.path)
		return ctx.replyTemp(aviso('esse video nao tem trilha de audio.'), 12_000)
	}
	await ctx.react('⏳')
	const anim = criarStatusAnimado(ctx, [
		`🎧 *Aplicando efeito...*\n▸ _${fx.label}_`,
		`🎧 *Renderizando audio...*\n\`[${barra(75, 100)}] 75%\``,
	], 950)
	await anim.iniciar()
	const out = tempPath('.ogg', `fx-${fxKey}`)
	try {
		await runFfmpeg([
			'-i', media.path,
			'-vn',
			'-af', fx.filter,
			'-c:a', 'libopus',
			'-b:a', '64k',
			'-ac', fxKey === '8d' || fxKey === 'eco' ? '2' : '1',
			out,
		])
		const [waveform, seconds] = await Promise.all([
			computeWaveform(out).catch(() => undefined),
			opusDuration(out).catch(() => 0),
		])
		await ctx.send({
			audio: fs.readFileSync(out),
			mimetype: 'audio/ogg; codecs=opus',
			ptt: fxKey !== '8d',
			...(seconds > 0 ? { seconds: Math.max(1, Math.round(seconds)) } : {}),
			...(waveform ? { waveform } : {}),
		})
		await anim.finalizar(null, { apagar: true })
		await ctx.react('✅')
	} catch (err) {
		await anim.finalizar(null, { apagar: true })
		throw err
	} finally {
		removeFiles(media.path, out)
	}
}

async function applyMp3Effect(ctx, fxKey, mediaOverride = null) {
	const fx = MP3_FX[fxKey]
	if (!fx) return
	const media = mediaOverride || (await downloadRecentMedia(ctx, ['audio', 'video']))
	if (!media || !['audio', 'video'].includes(media.kind)) {
		if (media?.path) removeFiles(media.path)
		return ctx.replyTemp(aviso('responda uma musica, audio ou video.'), 12_000)
	}
	const info = await probe(media.path).catch(() => ({ hasAudio: true }))
	if (!info.hasAudio) {
		removeFiles(media.path)
		return ctx.replyTemp(aviso('esse video nao tem trilha de audio.'), 12_000)
	}
	await ctx.react('⏳')
	const anim = criarStatusAnimado(ctx, [
		`🎚️ *Processando MP3...*\n▸ _${fx.label}_`,
		`🎚️ *Masterizando audio...*\n\`[${barra(75, 100)}] 75%\` aplicando filtro`,
	], 1000)
	await anim.iniciar()
	const out = tempPath('.mp3', `mp3fx-${fxKey}`)
	try {
		await runFfmpeg([
			'-i', media.path,
			'-vn',
			'-af', fx.filter,
			'-ar', '48000',
			'-ac', '2',
			'-c:a', 'libmp3lame',
			'-b:a', '192k',
			out,
		])
		const outSize = fs.statSync(out).size
		const outInfo = await probe(out).catch(() => ({ duration: info.duration }))
		await ctx.send({
			audio: fs.readFileSync(out),
			mimetype: 'audio/mpeg',
			ptt: false,
			fileName: `ZapForge-${fxKey}.mp3`,
		})
		await anim.finalizar(
			cartao('🎚️', 'Efeito Aplicado', [
				['efeito', fx.label.replace(/^[^\s]+\s/, '')],
				outInfo.duration ? ['duracao', humanTime(outInfo.duration)] : null,
				['tamanho', humanBytes(outSize)],
				['qualidade', '192 kbps MP3'],
			]),
			{ delayApagar: 20_000 },
		)
		await ctx.react('✅')
	} catch (err) {
		await anim.finalizar(null, { apagar: true })
		throw err
	} finally {
		removeFiles(media.path, out)
	}
}

function splitTtsChunks(text, maxLen = 185) {
	const chunks = []
	let current = ''
	for (const part of String(text).split(/([.!?\n]+|\s+)/)) {
		if (!part) continue
		if ((current + part).length <= maxLen) {
			current += part
		} else {
			if (current.trim()) chunks.push(current.trim())
			if (part.length > maxLen) {
				for (let i = 0; i < part.length; i += maxLen) {
					chunks.push(part.slice(i, i + maxLen))
				}
				current = ''
			} else {
				current = part
			}
		}
	}
	if (current.trim()) chunks.push(current.trim())
	return chunks.slice(0, 8)
}

export default [
	{
		name: 'qrcode',
		aliases: ['qr', 'qrcode2'],
		category: 'ferramentas',
		description: 'Gera um QR Code em imagem ou figurinha (aceita mensagem respondida).',
		usage: '<texto ou responda msg> [sticker]',
		example: '.qr https://exemplo.com   |   .qr pix... sticker',
		cooldown: 3000,
		exec: async (ctx) => {
			const asSticker = /^(sticker|fig)$/i.test(ctx.args.at(-1) || '') && ctx.args.length >= 1
			const rawArgs = asSticker ? ctx.args.slice(0, -1).join(' ').trim() : ctx.query
			const quotedText = ctx.quoted?.message ? extractText(ctx.quoted.message) : ''
			const text = rawArgs || quotedText
			if (!text) return ctx.replyTemp(aviso('manda o texto/link ou responda uma mensagem.', `ex: ${cmd(ctx, 'qr', 'https://exemplo.com')}`), 12_000)

			const buffer = await QRCode.toBuffer(text.slice(0, 1000), { width: 512, margin: 2, color: { dark: '#000000', light: '#ffffff' } })
			if (asSticker) {
				const png = tempPath('.png', 'qr')
				fs.writeFileSync(png, buffer)
				try {
					const sticker = await buildSticker(png, {
						pack: settings.get('stickerPack', config.media.stickerPack),
						author: settings.get('stickerAuthor', config.media.stickerAuthor),
					})
					return await ctx.send({ sticker: sticker.buffer })
				} finally {
					removeFiles(png)
				}
			}
			await ctx.send({
				image: buffer,
				mimetype: 'image/png',
				caption: cartao('📱', 'QR Code Gerado', [['conteudo', text.slice(0, 80)], ['tamanho', '512x512']]),
			})
		},
	},

	{
		name: 'tourl',
		aliases: ['upload', 'catbox'],
		category: 'ferramentas',
		description: 'Sobe a midia respondida e devolve um link direto.',
		usage: '<responda uma imagem/video/audio>',
		example: '.tourl',
		cooldown: 10_000,
		slow: true,
		exec: async (ctx) => {
			const media = await downloadRecentMedia(ctx)
			if (!media) return ctx.replyTemp(aviso('responda uma midia (imagem, video, audio ou arquivo).'), 12_000)
			await ctx.react('⏳')
			const anim = criarStatusAnimado(ctx, [
				`☁️ *Subindo arquivo (${humanBytes(media.bytes)})...*\n\`[${barra(35, 100)}]\``,
				`☁️ *Finalizando link...*\n\`[${barra(80, 100)}]\``,
			], 1200)
			await anim.iniciar()
			try {
				const ext = media.extension || '.bin'
				const buf = fs.readFileSync(media.path)
				let link = ''

				// 1. Catbox
				try {
					const form = new FormData()
					form.append('reqtype', 'fileupload')
					form.append('fileToUpload', new Blob([buf]), `zapforge${ext}`)
					const response = await request('https://catbox.moe/user/api.php', {
						method: 'POST',
						body: form,
						timeout: 30_000,
						totalTimeout: 30_000,
						redirect: 'error',
					})
					const txt = (await readBytes(response, 64 * 1024)).toString('utf8').trim()
					if (response.ok && /^https?:\/\//.test(txt)) link = txt
				} catch {
					/* cai no fallback */
				}

				// 2-5. Fallbacks: 0x0.st e espelhos recusam UA de navegador, então usamos
				// um UA de curl (aceito). uguu.se e tmpfiles.org entram como reforço.
				if (!link) {
					const uploadTo = async (endpoint, field, parse) => {
						const form = new FormData()
						form.append(field, new Blob([buf]), `zapforge${ext}`)
						const res = await request(endpoint, {
							method: 'POST',
							body: form,
							headers: { 'User-Agent': 'curl/8.5.0' },
							timeout: 30_000,
							totalTimeout: 30_000,
							redirect: 'error',
						})
						const text = (await readBytes(res, 64 * 1024)).toString('utf8').trim()
						return res.ok ? parse(text) : ''
					}
					const plainUrl = (text) => (/^https?:\/\//.test(text) ? text : '')
					const jsonUrl = (text) => {
						try {
							const json = JSON.parse(text)
							return plainUrl(json?.files?.[0]?.url || json?.data?.url || '')
						} catch {
							return ''
						}
					}
					const providers = [
						['https://0x0.st', 'file', plainUrl],
						['https://envs.sh', 'file', plainUrl],
						['https://uguu.se/upload.php', 'files[]', jsonUrl],
						['https://tmpfiles.org/api/v1/upload', 'file', (t) => jsonUrl(t).replace('tmpfiles.org/', 'tmpfiles.org/dl/')],
					]
					for (const [endpoint, field, parse] of providers) {
						try {
							const found = await uploadTo(endpoint, field, parse)
							if (found) {
								link = found
								break
							}
						} catch {
							/* proximo provedor */
						}
					}
				}

				if (!link) throw new Error('nenhum servidor de upload respondeu agora')
				await anim.finalizar(cartao('🔗', 'Upload Concluido', [['link', link], ['tamanho', humanBytes(media.bytes)]]))
				await ctx.react('✅')
			} catch (error) {
				await anim.finalizar(null, { apagar: true })
				await ctx.react('❌')
				throw error
			} finally {
				removeFiles(media.path)
			}
		},
	},

	{
		name: 'revelar',
		aliases: ['vv', 'viewonce', 'ver'],
		category: 'ferramentas',
		description: 'Reenvia uma midia de "ver uma vez" quando solicitado.',
		usage: '<responda uma midia ver-uma-vez>',
		example: '.vv',
		cooldown: 3000,
		exec: async (ctx) => {
			if (!ctx.quoted?.message || !ctx.quoted?.kind) {
				return ctx.replyTemp(aviso('responda uma foto, video, figurinha ou audio de "ver uma vez".'), 12_000)
			}

			let media
			try {
				media = await ctx.downloadMedia()
				await ctx.react('⏳')
			} catch (err) {
				if (/empty media key|media key|not found|404|410/i.test(err?.message || '')) {
					return ctx.replyTemp(aviso('essa midia expirou ou ja foi visualizada e nao pode mais ser acessada.'), 20_000)
				}
				throw err
			}

			if (!media) return ctx.replyTemp(aviso('responda uma foto, video, figurinha ou audio de "ver uma vez".'), 12_000)

			const origCaption = ctx.quoted?.message ? extractText(ctx.quoted.message) : ''
			const caption = origCaption ? montar(titulo('👁️', 'Midia Revelada'), origCaption) : '👁️ *midia revelada*'
			const isGif = Boolean(ctx.quoted?.message?.videoMessage?.gifPlayback)

			try {
				const buffer = fs.readFileSync(media.path)

				if (media.kind === 'image') {
					await ctx.send({ image: buffer, caption })
				} else if (media.kind === 'video') {
					const jpegThumbnail = await extractThumb(media.path).catch(() => undefined)
					await ctx.send({ video: buffer, ...(jpegThumbnail ? { jpegThumbnail } : {}), ...(isGif ? { gifPlayback: true } : {}), caption })
				} else if (media.kind === 'audio') {
					await ctx.send({ audio: buffer, mimetype: media.mimetype || 'audio/ogg; codecs=opus', ptt: true })
				} else if (media.kind === 'sticker') {
					await ctx.send({ sticker: buffer })
				} else {
					await ctx.send({ document: buffer, mimetype: media.mimetype || 'application/octet-stream', fileName: `revelado${media.extension}`, caption })
				}

				await ctx.react('✅')

			} finally {
				if (media.path) removeFiles(media.path)
			}
		},
	},

	{
		name: 'toaudio',
		aliases: ['tomp3', 'extrairaudio'],
		category: 'ferramentas',
		description: 'Extrai o audio em MP3 192k de um video ou audio (com trecho opcional).',
		usage: '<responda video/audio> [trecho: 10s-80s]',
		example: '.toaudio 0:30-1:20',
		cooldown: 5000,
		slow: true,
		exec: async (ctx) => {
			const media = await downloadRecentMedia(ctx, ['video', 'audio'])
			if (!media || !['video', 'audio'].includes(media.kind)) {
				if (media?.path) removeFiles(media.path)
				return ctx.replyTemp(aviso('responda um video ou audio.'), 12_000)
			}
			const info = await probe(media.path).catch(() => ({ hasAudio: true }))
			if (!info.hasAudio) {
				removeFiles(media.path)
				return ctx.replyTemp(aviso('esse video nao tem trilha de audio.'), 12_000)
			}
			await ctx.react('⏳')
			const anim = criarStatusAnimado(ctx, [`🎵 *Extraindo MP3 192kbps...*`], 1000)
			await anim.iniciar()
			const recorte = extrairRecorte(ctx.argText)
			const out = tempPath('.mp3', 'toaudio')
			try {
				const args = []
				if (recorte?.inicio != null) args.push('-ss', String(recorte.inicio))
				args.push('-i', media.path)
				if (recorte?.fim != null) args.push('-t', String(Math.max(0.1, recorte.fim - (recorte.inicio ?? 0))))
				args.push('-vn', '-c:a', 'libmp3lame', '-b:a', '192k', out)
				await runFfmpeg(args)
				await ctx.send({ audio: fs.readFileSync(out), mimetype: 'audio/mpeg', fileName: 'ZapForge-audio.mp3' })
				await anim.finalizar(null, { apagar: true })
				await ctx.react('✅')
			} catch (err) {
				await anim.finalizar(null, { apagar: true })
				throw err
			} finally {
				removeFiles(media.path, out)
			}
		},
	},

	{
		name: 'ptt',
		aliases: ['voz', 'audionormal'],
		category: 'ferramentas',
		description: 'Converte audio ou video em nota de voz do WhatsApp (com waveform real).',
		usage: '<responda um audio ou video>',
		example: '.ptt',
		cooldown: 5000,
		slow: true,
		exec: async (ctx) => {
			const media = await downloadRecentMedia(ctx, ['video', 'audio'])
			if (!media || !['video', 'audio'].includes(media.kind)) {
				if (media?.path) removeFiles(media.path)
				return ctx.replyTemp(aviso('responda um audio ou video.'), 12_000)
			}
			const info = await probe(media.path).catch(() => ({ hasAudio: true }))
			if (!info.hasAudio) {
				removeFiles(media.path)
				return ctx.replyTemp(aviso('esse arquivo nao tem trilha de audio.'), 12_000)
			}
			await ctx.react('⏳')
			const out = tempPath('.ogg', 'ptt')
			try {
				await runFfmpeg(['-i', media.path, '-vn', '-c:a', 'libopus', '-b:a', '48k', '-ac', '1', '-ar', '48000', out])
				const [waveform, seconds] = await Promise.all([
					computeWaveform(out).catch(() => undefined),
					opusDuration(out).catch(() => 0),
				])
				await ctx.send({
					audio: fs.readFileSync(out),
					mimetype: 'audio/ogg; codecs=opus',
					ptt: true,
					...(seconds > 0 ? { seconds: Math.max(1, Math.round(seconds)) } : {}),
					...(waveform ? { waveform } : {}),
				})
				await ctx.react('✅')
			} finally {
				removeFiles(media.path, out)
			}
		},
	},

	{
		name: 'comprimir',
		aliases: ['compress', 'reduzir'],
		category: 'ferramentas',
		description: 'Comprime um video pesado mantendo nitidez e som.',
		usage: '<responda um video> [leve|medio|forte]',
		example: '.comprimir medio',
		cooldown: 8000,
		slow: true,
		exec: async (ctx) => {
			const media = await downloadRecentMedia(ctx, ['video'])
			if (!media || media.kind !== 'video') {
				if (media?.path) removeFiles(media.path)
				return ctx.replyTemp(aviso('responda um video para comprimir.'), 12_000)
			}
			const mode = /^(leve|medio|forte)$/i.test(ctx.args[0] || '') ? ctx.args[0].toLowerCase() : 'medio'
			const crf = mode === 'leve' ? '24' : mode === 'forte' ? '32' : '28'
			const maxW = mode === 'forte' ? '540' : '720'
			await ctx.react('⏳')
			const anim = criarStatusAnimado(ctx, [
				`📦 *Comprimindo video (modo ${mode})...*\n\`[${barra(30, 100)}] 30%\``,
				`📦 *Recodificando H.264...*\n\`[${barra(75, 100)}] 75%\``,
			], 1200)
			await anim.iniciar()
			const out = tempPath('.mp4', 'comp')
			try {
				await runFfmpeg([
					'-i', media.path,
					'-vf', `scale='min(${maxW},trunc(iw/2)*2)':-2:flags=lanczos`,
					'-c:v', 'libx264',
					'-preset', 'veryfast',
					'-crf', crf,
					'-pix_fmt', 'yuv420p',
					'-c:a', 'aac',
					'-b:a', '96k',
					'-movflags', '+faststart',
					out,
				])
				const buf = fs.readFileSync(out)
				const jpegThumbnail = await extractThumb(out).catch(() => undefined)
				const economia = media.bytes > 0 ? Math.round(((media.bytes - buf.length) / media.bytes) * 100) : 0
				const caption = cartao('📦', 'Video Comprimido', [
					['original', humanBytes(media.bytes)],
					['final', humanBytes(buf.length)],
					['economia', economia > 0 ? `${economia}% menor` : 'ja otimizado'],
					['nivel', mode],
				])
				await ctx.send({
					video: buf,
					mimetype: 'video/mp4',
					...(jpegThumbnail ? { jpegThumbnail } : {}),
					caption,
				})
				await anim.finalizar(null, { apagar: true })
				await ctx.react('✅')
			} catch (err) {
				await anim.finalizar(null, { apagar: true })
				throw err
			} finally {
				removeFiles(media.path, out)
			}
		},
	},

	{
		name: 'speed',
		aliases: ['velocidade', 'acelerar'],
		category: 'ferramentas',
		description: 'Muda a velocidade de um video ou audio (0.25x ate 4.0x).',
		usage: '<fator> <responda video/audio>',
		example: '.speed 1.5',
		cooldown: 6000,
		slow: true,
		exec: async (ctx) => {
			const factor = Number.parseFloat((ctx.args[0] || '').replace(',', '.'))
			if (!Number.isFinite(factor) || factor < 0.25 || factor > 4.0) {
				return ctx.replyTemp(aviso('informe um fator entre 0.25 e 4.0.', `ex: ${cmd(ctx, 'speed', '1.5')}`), 12_000)
			}
			const media = await downloadRecentMedia(ctx, ['video', 'audio'])
			if (!media || !['video', 'audio'].includes(media.kind)) {
				if (media?.path) removeFiles(media.path)
				return ctx.replyTemp(aviso('responda um video ou audio.'), 12_000)
			}
			await ctx.react('⏳')
			const info = await probe(media.path).catch(() => ({ hasAudio: true }))
			const isVideo = media.kind === 'video'
			const out = tempPath(isVideo ? '.mp4' : '.ogg', 'speed')
			try {
				if (isVideo) {
					const pts = (1 / factor).toFixed(4)
					const args = [
						'-i', media.path,
						'-vf', `scale=trunc(iw/2)*2:trunc(ih/2)*2,setpts=${pts}*PTS`,
						...(info.hasAudio ? ['-af', buildAtempoFilter(factor), '-c:a', 'aac'] : ['-an']),
						'-c:v', 'libx264',
						'-preset', 'veryfast',
						'-crf', '23',
						'-pix_fmt', 'yuv420p',
						'-movflags', '+faststart',
						out,
					]
					await runFfmpeg(args)
					const jpegThumbnail = await extractThumb(out).catch(() => undefined)
					await ctx.send({
						video: fs.readFileSync(out),
						mimetype: 'video/mp4',
						...(jpegThumbnail ? { jpegThumbnail } : {}),
						...(info.hasAudio ? {} : { gifPlayback: true }),
						caption: `⚡ velocidade ajustada para *${factor}x*`,
					})
				} else {
					if (!info.hasAudio) return ctx.replyTemp(aviso('nao achei trilha de audio nesse arquivo.'), 12_000)
					await runFfmpeg(['-i', media.path, '-af', buildAtempoFilter(factor), '-c:a', 'libopus', '-b:a', '48k', out])
					const [waveform, seconds] = await Promise.all([
						computeWaveform(out).catch(() => undefined),
						opusDuration(out).catch(() => 0),
					])
					await ctx.send({
						audio: fs.readFileSync(out),
						mimetype: 'audio/ogg; codecs=opus',
						ptt: true,
						...(seconds > 0 ? { seconds: Math.max(1, Math.round(seconds)) } : {}),
						...(waveform ? { waveform } : {}),
					})
				}
				await ctx.react('✅')
			} finally {
				removeFiles(media.path, out)
			}
		},
	},

	{
		name: 'reverso',
		aliases: ['reverse', 'invertido'],
		category: 'ferramentas',
		description: 'Inverte um video ou audio de tras pra frente.',
		usage: '<responda um video ou audio>',
		example: '.reverso',
		cooldown: 6000,
		slow: true,
		exec: async (ctx) => {
			const media = await downloadRecentMedia(ctx, ['video', 'audio'])
			if (!media || !['video', 'audio'].includes(media.kind)) {
				if (media?.path) removeFiles(media.path)
				return ctx.replyTemp(aviso('responda um video ou audio curto.'), 12_000)
			}
			await ctx.react('⏳')
			const anim = criarStatusAnimado(ctx, [`⏪ *Invertendo ${media.kind === 'audio' ? 'audio' : 'video'}...*`], 1100)
			await anim.iniciar()
			const info = await probe(media.path).catch(() => ({ hasAudio: media.kind === 'audio' }))
			const isVideo = media.kind === 'video'
			const out = tempPath(isVideo ? '.mp4' : '.ogg', 'rev')
			try {
				if (isVideo) {
					await runFfmpeg([
						'-i', media.path,
						'-t', '12',
						'-vf', `scale='min(720,trunc(iw/2)*2)':-2,fps=24,reverse`,
						...(info.hasAudio ? ['-af', 'areverse', '-c:a', 'aac'] : ['-an']),
						'-c:v', 'libx264',
						'-preset', 'veryfast',
						'-crf', '23',
						'-pix_fmt', 'yuv420p',
						'-movflags', '+faststart',
						out,
					])
					const jpegThumbnail = await extractThumb(out).catch(() => undefined)
					await ctx.send({
						video: fs.readFileSync(out),
						mimetype: 'video/mp4',
						...(jpegThumbnail ? { jpegThumbnail } : {}),
						...(info.hasAudio ? { caption: '⏪ video invertido' } : { gifPlayback: true }),
					})
				} else {
					await runFfmpeg(['-i', media.path, '-t', '45', '-af', 'areverse', '-c:a', 'libopus', '-b:a', '48k', '-ac', '1', out])
					const [waveform, seconds] = await Promise.all([
						computeWaveform(out).catch(() => undefined),
						opusDuration(out).catch(() => 0),
					])
					await ctx.send({
						audio: fs.readFileSync(out),
						mimetype: 'audio/ogg; codecs=opus',
						ptt: true,
						...(seconds > 0 ? { seconds: Math.max(1, Math.round(seconds)) } : {}),
						...(waveform ? { waveform } : {}),
					})
				}
				await anim.finalizar(null, { apagar: true })
				await ctx.react('✅')
			} catch (err) {
				await anim.finalizar(null, { apagar: true })
				throw err
			} finally {
				removeFiles(media.path, out)
			}
		},
	},

	{
		name: 'silenciar',
		aliases: ['mudo', 'mutevid', 'semaudio'],
		category: 'ferramentas',
		description: 'Remove o audio de qualquer video mantendo a qualidade original.',
		usage: '<responda um video>',
		example: '.silenciar',
		cooldown: 4000,
		slow: true,
		exec: async (ctx) => {
			const media = await downloadRecentMedia(ctx, ['video'])
			if (!media || media.kind !== 'video') {
				if (media?.path) removeFiles(media.path)
				return ctx.replyTemp(aviso('responda um video para remover o audio.'), 12_000)
			}
			await ctx.react('🔇')
			const out = tempPath('.mp4', 'mute')
			try {
				await runFfmpeg(['-i', media.path, '-c:v', 'copy', '-an', '-movflags', '+faststart', out])
				const buf = fs.readFileSync(out)
				const jpegThumbnail = await extractThumb(out).catch(() => undefined)
				await ctx.send({
					video: buf,
					mimetype: 'video/mp4',
					...(jpegThumbnail ? { jpegThumbnail } : {}),
					caption: `🔇 audio removido (${humanBytes(buf.length)})`,
				})
				await ctx.react('✅')
			} finally {
				removeFiles(media.path, out)
			}
		},
	},

	{
		name: 'frame',
		aliases: ['printvideo', 'captura', 'thumb'],
		category: 'ferramentas',
		description: 'Tira uma foto PNG em HD de qualquer instante de um video.',
		usage: '[tempo ex: 0:15] <responda um video>',
		example: '.frame   |   .frame 0:12',
		cooldown: 4000,
		slow: true,
		exec: async (ctx) => {
			const media = await downloadRecentMedia(ctx, ['video'])
			if (!media || media.kind !== 'video') {
				if (media?.path) removeFiles(media.path)
				return ctx.replyTemp(aviso('responda um video para capturar o quadro.'), 12_000)
			}
			await ctx.react('📸')
			const out = tempPath('.png', 'frame')
			try {
				const info = await probe(media.path).catch(() => ({ duration: 2 }))
				const rec = extrairRecorte(`0-${ctx.args[0] || ''}`)
				let ts = 0
				if (ctx.args[0]) {
					const parsed = rec?.fim ?? Number.parseFloat(ctx.args[0].replace(',', '.'))
					if (Number.isFinite(parsed) && parsed >= 0) ts = parsed
				} else if (info.duration && info.duration > 1) {
					ts = Number((info.duration / 2).toFixed(2))
				}
				await runFfmpeg(['-ss', String(ts), '-i', media.path, '-frames:v', '1', out])
				await ctx.send({
					image: fs.readFileSync(out),
					mimetype: 'image/png',
					caption: `📸 quadro capturado em *${humanTime(ts)}*`,
				})
				await ctx.react('✅')
			} finally {
				removeFiles(media.path, out)
			}
		},
	},

	{
		name: 'enquete',
		aliases: ['poll', 'votacao'],
		category: 'ferramentas',
		description: 'Cria uma enquete nativa (aceita multipla escolha e texto citado).',
		usage: '<pergunta> | <op1> | <op2> ...  (ou prefixe com multi |)',
		example: '.enquete Qual jogo hoje? | Valorant | CS2 | Minecraft',
		cooldown: 4000,
		exec: async (ctx) => {
			let rawParts = ctx.query
				.split('|')
				.map((s) => s.trim())
				.filter(Boolean)

			let selectableCount = 1
			if (/^(multi|multipla|multiplo|\+)$/i.test(rawParts[0] || '')) {
				selectableCount = 0
				rawParts = rawParts.slice(1)
			} else if (rawParts[0]?.startsWith('+')) {
				selectableCount = 0
				rawParts[0] = rawParts[0].slice(1).trim()
			}

			const quotedText = ctx.quoted?.message ? extractText(ctx.quoted.message) : ''
			if (rawParts.length === 2 && quotedText) {
				rawParts.unshift(quotedText)
			}

			if (rawParts.length < 3) {
				return ctx.replyTemp(
					aviso(
						'mande a pergunta e pelo menos 2 opcoes separadas por |.',
						`ex: ${cmd(ctx, 'enquete', 'Pizza ou Hamburguer? | Pizza | Hamburguer')} (use *multi |* no inicio para multipla escolha)`,
					),
					14_000,
				)
			}

			const name = rawParts[0].slice(0, 255)
			const values = rawParts.slice(1, 13).map((v) => v.slice(0, 100))
			await ctx.send({ poll: { name, values, selectableCount } })
		},
	},

	{
		name: 'lembrete',
		aliases: ['remind', 'alarme'],
		category: 'ferramentas',
		description: 'Agenda um lembrete persistente (aceita resposta citada, listar, cancelar, limpar).',
		usage: '<tempo (ex: 30s, 10m, 2h)> <mensagem>  |  listar  |  cancelar <n>  |  limpar',
		example: '.lembrete 15m tirar o bolo do forno',
		cooldown: 3000,
		exec: async (ctx) => {
			const sub = (ctx.args[0] || '').toLowerCase()
			if (sub === 'listar' || sub === 'lista') {
				const mine = remindersStore
					.get('items', [])
					.filter((item) => item.chat === ctx.chat && item.sender === ctx.sender)
					.sort((a, b) => a.dueAt - b.dueAt)
				if (!mine.length) return ctx.replyTemp('⏰ voce nao tem nenhum lembrete ativo aqui.', 12_000)
				const rows = mine.map((item, i) => [
					`#${i + 1} (${humanUptime(Math.max(1000, item.dueAt - Date.now()))})`,
					item.text.slice(0, 40),
				])
				return ctx.replyTemp(cartao('⏰', 'Seus Lembretes', rows, `apagar: ${cmd(ctx, 'lembrete', 'cancelar 1')} · limpar tudo: ${cmd(ctx, 'lembrete', 'limpar')}`), 25_000)
			}

			if (sub === 'limpar') {
				const all = remindersStore.get('items', [])
				const mine = all.filter((item) => item.chat === ctx.chat && item.sender === ctx.sender)
				for (const item of mine) {
					const t = scheduledTimers.get(item.id)
					if (t) clearTimeout(t)
					scheduledTimers.delete(item.id)
				}
				remindersStore.set(
					'items',
					all.filter((item) => !(item.chat === ctx.chat && item.sender === ctx.sender)),
				)
				return ctx.replyTemp(`🗑️ ${mine.length} lembrete(s) apagado(s).`, 12_000)
			}

			if (sub === 'cancelar' || sub === 'del' || sub === 'apagar') {
				const idx = Number.parseInt(ctx.args[1], 10) - 1
				const all = remindersStore.get('items', [])
				const mine = all.filter((item) => item.chat === ctx.chat && item.sender === ctx.sender).sort((a, b) => a.dueAt - b.dueAt)
				const target = Number.isFinite(idx) && idx >= 0 ? mine[idx] : null
				if (!target) return ctx.replyTemp(aviso('numero invalido.', `veja os ativos com ${cmd(ctx, 'lembrete', 'listar')}.`), 12_000)
				const timer = scheduledTimers.get(target.id)
				if (timer) clearTimeout(timer)
				scheduledTimers.delete(target.id)
				remindersStore.set(
					'items',
					all.filter((item) => item.id !== target.id),
				)
				return ctx.replyTemp(`🗑️ lembrete cancelado: _${target.text}_`, 12_000)
			}

			const ms = parseDuration(ctx.args[0])
			const ownMsg = ctx.args.slice(1).join(' ').trim()
			const quotedMsg = ctx.quoted?.message ? extractText(ctx.quoted.message) : ''
			const msg = ownMsg || quotedMsg
			if (!ms || !msg) {
				return ctx.replyTemp(
					aviso('uso: tempo (5s a 7d) + mensagem.', `ex: ${cmd(ctx, 'lembrete', '10m beber agua')} · ${cmd(ctx, 'lembrete', 'listar')}`),
					12_000,
				)
			}

			const item = {
				id: shortId(4),
				chat: ctx.chat,
				sender: ctx.sender,
				text: msg,
				dueAt: Date.now() + ms,
			}
			const all = remindersStore.get('items', [])
			all.push(item)
			remindersStore.set('items', all)
			armReminderTimer(ctx.sock, item)

			const eta = new Date(item.dueAt).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })
			await ctx.replyTemp(
				cartao('⏰', 'Lembrete Agendado', [['quando', `daqui ${humanUptime(ms)} (${eta})`], ['aviso', msg.slice(0, 60)]]),
				15_000,
			)
		},
	},

	{
		name: 'calc',
		aliases: ['calcular', 'conta'],
		category: 'ferramentas',
		description: 'Calculadora cientifica (%, sqrt, sin, cos, log, potencias, pi).',
		usage: '<expressao>',
		example: '.calc (150 * 3) / 4   |   .calc 15% de 280   |   .calc sqrt(144)',
		cooldown: 1500,
		exec: async (ctx) => {
			if (needText(ctx)) return ctx.replyTemp(aviso('manda a conta.', `ex: ${cmd(ctx, 'calc', '25 * 4 + 10')}`), 12_000)
			const result = evalMath(ctx.query)
			if (result === null) return ctx.replyTemp(aviso('expressao invalida.', 'use numeros, + - * / ^ ( ) sqrt() sin() cos() log() pi ou "15% de 200"'), 12_000)
			await ctx.reply(
				cartao('🧮', 'Calculadora', [
					['conta', ctx.query.slice(0, 50)],
					['resultado', result.toLocaleString('pt-BR', { maximumFractionDigits: 8 })],
				]),
			)
		},
	},

	{
		name: 'clima',
		aliases: ['weather', 'tempo'],
		category: 'ferramentas',
		description: 'Previsao completa de hoje e amanha com temperatura, chuva, vento e UV.',
		usage: '<cidade>',
		example: '.clima Sao Paulo',
		cooldown: 5000,
		exec: async (ctx) => {
			if (needText(ctx)) return ctx.replyTemp(aviso('qual cidade?', `ex: ${cmd(ctx, 'clima', 'Sao Paulo')}`), 12_000)
			const anim = criarStatusAnimado(ctx, [`🌤️ *Consultando clima de ${ctx.query}...*`, `🌤️ *Lendo temperatura, umidade e vento...*`], 850)
			await anim.iniciar()
			const data = await getJson(`https://wttr.in/${encodeURIComponent(ctx.query)}?format=j1&lang=pt`, { timeout: 20_000 })
			const current = data.current_condition?.[0]
			if (!current) {
				await anim.finalizar(null, { apagar: true })
				return ctx.replyTemp('nao achei essa cidade.', 12_000)
			}
			const today = data.weather?.[0]
			const tomorrow = data.weather?.[1]
			const area = data.nearest_area?.[0]
			const place = [area?.areaName?.[0]?.value, area?.country?.[0]?.value].filter(Boolean).join(', ')
			const desc = current.lang_pt?.[0]?.value || current.weatherDesc?.[0]?.value || '-'
			const rain = today?.hourly?.[4]?.chanceofrain ?? current.precipMM

			const card = montar(
				titulo('🌤️', place || ctx.query, desc),
				secao(
					'Agora & Hoje',
					tabela([
						['temperatura', `${current.temp_C}°C (sensacao ${current.FeelsLikeC}°C)`],
						today ? ['hoje', `min ${today.mintempC}°C · max ${today.maxtempC}°C`] : null,
						['umidade', `${barra(current.humidity, 100, 6)} ${current.humidity}%`],
						['vento', `${current.windspeedKmph} km/h (${current.winddir16Point || '-'})`],
						rain != null ? ['chuva', `${rain}%`] : null,
						current.uvIndex ? ['indice UV', current.uvIndex] : null,
					]),
				),
				tomorrow
					? secao(
							'Amanha',
							tabela([['previsao', `min ${tomorrow.mintempC}°C · max ${tomorrow.maxtempC}°C`]]),
						)
					: null,
			)
			await anim.finalizar(card)
		},
	},

	{
		name: 'encurtar',
		aliases: ['short', 'shorturl'],
		category: 'ferramentas',
		description: 'Encurta um link longo com multiplos provedores.',
		usage: '<link>',
		example: '.encurtar https://um-link-muito-longo.com/...',
		cooldown: 4000,
		exec: async (ctx) => {
			const quotedUrl = ctx.quoted?.message ? extractText(ctx.quoted.message).match(URL_RE)?.[0] : ''
			const recentUrl = getRecentContext(ctx, 45_000)?.url || ''
			const url = ctx.argText.match(URL_RE)?.[0] || quotedUrl || recentUrl
			if (!url) return ctx.replyTemp(aviso('manda o link.', `ex: ${cmd(ctx, 'encurtar', 'https://exemplo.com')}`), 12_000)

			const anim = criarStatusAnimado(ctx, ['🔗 *Encurtando link...*', '🔗 *Gerando URL compacta...*'], 800)
			await anim.iniciar()
			const encoded = encodeURIComponent(url)
			const providers = [
				`https://is.gd/create.php?format=simple&url=${encoded}`,
				`https://v.gd/create.php?format=simple&url=${encoded}`,
				`https://tinyurl.com/api-create.php?url=${encoded}`,
				`https://clck.ru/--?url=${encoded}`,
			]
			for (const endpoint of providers) {
				try {
					const short = (await getText(endpoint, { timeout: 10_000 })).trim()
					if (/^https?:\/\/\S+$/i.test(short) && !/error/i.test(short)) {
						return await anim.finalizar(cartao('🔗', 'Link Encurtado', [['curto', short], ['original', url.slice(0, 48)]]))
					}
				} catch {
					/* proximo */
				}
			}
			await anim.finalizar(null, { apagar: true })
			return ctx.replyTemp('❌ nenhum encurtador respondeu agora — tenta de novo em instantes.', 12_000)
		},
	},

	{
		name: 'id',
		aliases: ['infoid', 'jid'],
		category: 'ferramentas',
		description: 'Mostra os IDs completos do chat, remetente e grupo.',
		usage: '',
		example: '.id',
		cooldown: 2000,
		exec: async (ctx) => {
			await ctx.replyTemp(
				cartao('🪪', 'Identificadores', [
					['chat', ctx.chat],
					['voce', ctx.sender],
					['numero', ctx.senderNumber],
					ctx.quoted?.participant ? ['citado', ctx.quoted.participant] : null,
					ctx.isGroup ? ['grupo', ctx.groupMeta?.subject || '-'] : null,
				]),
				30_000,
			)
		},
	},

	{
		name: 'perfil',
		aliases: ['profile', 'foto'],
		category: 'ferramentas',
		description: 'Mostra foto de perfil e recado de um usuario (ou seu proprio).',
		usage: '[mencione alguem ou responda]',
		example: '.perfil @fulano',
		cooldown: 6000,
		slow: true,
		exec: async (ctx) => {
			const mentioned = ctx.mentions?.[0]
			const target = ctx.quoted?.participant || ctx.quoted?.key?.participant || mentioned || ctx.sender
			await ctx.react('⏳')
			try {
				const [url, statusRes] = await Promise.all([
					ctx.sock.profilePictureUrl(target, 'image'),
					ctx.sock.fetchStatus(target).catch(() => null),
				])
				const bio = Array.isArray(statusRes) ? statusRes[0]?.status?.status || statusRes[0]?.status : statusRes?.status
				const response = await request(url, { timeout: 20_000, totalTimeout: 20_000 })
				if (!response.ok) throw new Error(`HTTP ${response.status}`)
				const buffer = await readBytes(response)
				const infoCard = montar(
					titulo('🖼️', `Perfil de @${jidNumber(target)}`),
					bio ? `▸ *recado:* _${String(bio).slice(0, 120)}_` : null,
				)
				await ctx.send({ image: buffer, caption: infoCard, mentions: [target] })
				await ctx.react('✅')
			} catch {
				await ctx.react('❌')
				await ctx.replyTemp('nao consegui ver a foto desse usuario (pode estar privada).', 12_000)
			}
		},
	},

	{
		name: 'cortar',
		aliases: ['trim', 'recortar', 'corte'],
		category: 'ferramentas',
		description: 'Corta um trecho exato de qualquer video ou audio por tempo.',
		usage: '<inicio-fim> <responda video/audio>',
		example: '.cortar 0:10-0:35',
		cooldown: 6000,
		slow: true,
		exec: async (ctx) => {
			const recorte = extrairRecorte(ctx.argText)
			if (!recorte || (recorte.inicio == null && recorte.fim == null)) {
				return ctx.replyTemp(aviso('informe o trecho.', `ex: ${cmd(ctx, 'cortar', '0:10-0:30')} ou ${cmd(ctx, 'cortar', '15s-45s')}`), 12_000)
			}
			const media = await downloadRecentMedia(ctx, ['video', 'audio'])
			if (!media || !['video', 'audio'].includes(media.kind)) {
				if (media?.path) removeFiles(media.path)
				return ctx.replyTemp(aviso('responda um video ou audio para cortar.'), 12_000)
			}
			await ctx.react('⏳')
			const anim = criarStatusAnimado(ctx, [`✂️ *Cortando trecho ${rotuloRecorte(recorte)}...*`], 1000)
			await anim.iniciar()
			const isVideo = media.kind === 'video'
			const info = await probe(media.path).catch(() => ({ hasAudio: true }))
			const out = tempPath(isVideo ? '.mp4' : '.ogg', 'trim')
			const args = []
			if (recorte.inicio != null) args.push('-ss', String(recorte.inicio))
			args.push('-i', media.path)
			if (recorte.fim != null) args.push('-t', String(Math.max(0.2, recorte.fim - (recorte.inicio ?? 0))))
			try {
				if (isVideo) {
					args.push(
						'-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2',
						'-c:v', 'libx264', '-preset', 'veryfast', '-crf', '22', '-pix_fmt', 'yuv420p',
						...(info.hasAudio ? ['-c:a', 'aac'] : ['-an']),
						'-movflags', '+faststart',
						out,
					)
					await runFfmpeg(args)
					const jpegThumbnail = await extractThumb(out).catch(() => undefined)
					await ctx.send({
						video: fs.readFileSync(out),
						mimetype: 'video/mp4',
						...(jpegThumbnail ? { jpegThumbnail } : {}),
						...(info.hasAudio ? {} : { gifPlayback: true }),
						caption: `✂️ trecho ${rotuloRecorte(recorte)}`,
					})
				} else {
					args.push('-vn', '-c:a', 'libopus', '-b:a', '64k', '-ac', '1', out)
					await runFfmpeg(args)
					const [waveform, seconds] = await Promise.all([
						computeWaveform(out).catch(() => undefined),
						opusDuration(out).catch(() => 0),
					])
					await ctx.send({
						audio: fs.readFileSync(out),
						mimetype: 'audio/ogg; codecs=opus',
						ptt: true,
						...(seconds > 0 ? { seconds: Math.max(1, Math.round(seconds)) } : {}),
						...(waveform ? { waveform } : {}),
					})
				}
				await anim.finalizar(null, { apagar: true })
				await ctx.react('✅')
			} catch (err) {
				await anim.finalizar(null, { apagar: true })
				throw err
			} finally {
				removeFiles(media.path, out)
			}
		},
	},

	{
		name: 'efeito',
		aliases: ['audiofx', 'fx', 'bass', '8d'],
		category: 'ferramentas',
		description: 'Aplica efeito em nota de voz/audio (abre enquete se nao informar o efeito).',
		usage: '[bass|grave|agudo|8d|eco|estourado] <responda audio/video>',
		example: '.efeito   |   .efeito 8d   |   .bass',
		cooldown: 5000,
		slow: true,
		exec: async (ctx) => {
			const usedFx = AUDIO_FX[ctx.usedName] ? ctx.usedName : null
			const argFx = (ctx.args[0] || '').toLowerCase()
			const fxKey = AUDIO_FX[argFx] ? argFx : usedFx

			const recent = getRecentContext(ctx, 45_000)
			const hasDirectMedia = Boolean(
				['audio', 'video'].includes(ctx.quoted?.kind) || (recent?.message && ['audio', 'video'].includes(recent.kind)),
			)
			if (!hasDirectMedia) {
				return ctx.replyTemp(aviso('responda um audio ou video.', `efeitos: ${Object.keys(AUDIO_FX).join(', ')}`), 12_000)
			}

			if (fxKey) return applyAudioEffect(ctx, fxKey)

			const targetMsg = ctx.quoted?.message ? { key: ctx.quoted.key, message: ctx.quoted.message } : recent.message
			await sendWizardPoll(ctx, {
				title: '🎧 Escolha o efeito de audio:',
				options: Object.entries(AUDIO_FX).map(([id, fx]) => ({ id, label: fx.label })),
				onSelect: async (choice) => {
					const media = await ctx.downloadMedia({ message: targetMsg })
					await applyAudioEffect(ctx, choice.id, media)
				},
			})
		},
	},

	{
		name: 'traduzir',
		aliases: ['tr', 'trad', 'translate'],
		category: 'ferramentas',
		description: 'Traduz texto ou mensagem respondida (detecta o idioma automaticamente).',
		usage: '[idioma (pt|en|es|fr|ja...)] <texto>',
		example: '.tr en bom dia   |   .tr (respondendo uma mensagem)',
		cooldown: 3000,
		exec: async (ctx) => {
			const first = (ctx.args[0] || '').toLowerCase()
			const mapped = LANG_ALIASES[first]
			const hasExplicitLang = Boolean(mapped && (ctx.args.length > 1 || ctx.quoted?.message))
			const tl = hasExplicitLang ? mapped : 'pt'
			const ownBody = hasExplicitLang ? ctx.args.slice(1).join(' ').trim() : ctx.query
			const quotedBody = ctx.quoted?.message ? extractText(ctx.quoted.message) : ''
			const source = ownBody || quotedBody
			if (!source) {
				return ctx.replyTemp(aviso('manda o texto ou responda uma mensagem.', `ex: ${cmd(ctx, 'tr', 'en boa noite')}`), 12_000)
			}
			const anim = criarStatusAnimado(ctx, ['🌐 *Detectando idioma...*', '🌐 *Traduzindo texto...*'], 800)
			await anim.iniciar()
			const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=${encodeURIComponent(tl)}&dt=t&q=${encodeURIComponent(source.slice(0, 2500))}`
			const data = await getJson(url, { timeout: 15_000 })
			const translated = Array.isArray(data?.[0]) ? data[0].map((part) => part?.[0] || '').join('') : ''
			if (!translated) {
				await anim.finalizar(null, { apagar: true })
				return ctx.replyTemp('❌ nao consegui traduzir esse texto agora.', 12_000)
			}
			const detected = data?.[2] || '?'
			const fromLabel = LANG_NAMES[detected] || detected
			const toLabel = LANG_NAMES[tl] || tl
			await anim.finalizar(montar(titulo('🌐', 'Traducao', `${fromLabel} → ${toLabel}`), translated))
		},
	},

	{
		name: 'cotacao',
		aliases: ['dolar', 'euro', 'btc', 'cripto', 'brl', 'converter'],
		category: 'ferramentas',
		description: 'Cotacao ao vivo (Dolar, Euro, Libra, Peso, Bitcoin) e conversor bidirecional.',
		usage: '[valor] [usd|eur|btc|gbp|ars] [brl]',
		example: '.cotacao   |   .cotacao 50 usd   |   .dolar 100   |   .cotacao 500 brl usd',
		cooldown: 4000,
		exec: async (ctx) => {
			const anim = criarStatusAnimado(ctx, ['💱 *Buscando cotacoes ao vivo...*', '💱 *Calculando cambio e variacoes...*'], 800)
			await anim.iniciar()
			const pairs = 'USD-BRL,EUR-BRL,BTC-BRL,GBP-BRL,ARS-BRL'
			const data = await getJson(`https://economia.awesomeapi.com.br/json/last/${pairs}`, { timeout: 15_000 })

			const shortcutMap = { dolar: 'USD', euro: 'EUR', btc: 'BTC' }
			const numArg = ctx.args.find((a) => /^\d+(?:[.,]\d+)?$/.test(a))
			const curMap = { usd: 'USD', dolar: 'USD', eur: 'EUR', euro: 'EUR', btc: 'BTC', bitcoin: 'BTC', gbp: 'GBP', libra: 'GBP', ars: 'ARS', peso: 'ARS' }
			const codeArg = ctx.args.find((a) => curMap[a.toLowerCase()])
			const brlFirst = /^(brl|real|reais)$/i.test(ctx.args[1] || '')
			const aliasCur = shortcutMap[ctx.usedName] || null
			const chosenCur = (codeArg ? curMap[codeArg.toLowerCase()] : aliasCur) || null

			if (numArg || chosenCur) {
				const cur = chosenCur || 'USD'
				const amount = numArg ? Number.parseFloat(numArg.replace(',', '.')) : 1
				const quote = data[`${cur}BRL`]
				if (!quote) {
					await anim.finalizar(null, { apagar: true })
					return ctx.replyTemp('❌ moeda nao suportada.', 12_000)
				}
				const unitPrice = Number.parseFloat(quote.bid)
				const pct = Number.parseFloat(quote.pctChange)
				const trend = `${pct >= 0 ? '📈 +' : '📉 '}${quote.pctChange}%`

				if (brlFirst) {
					const inCur = (amount / unitPrice).toLocaleString('pt-BR', { minimumFractionDigits: cur === 'BTC' ? 6 : 2, maximumFractionDigits: cur === 'BTC' ? 6 : 2 })
					return anim.finalizar(
						cartao('💱', `${amount} BRL → ${cur}`, [
							['resultado', `${inCur} ${cur}`],
							['cotacao', `R$ ${unitPrice.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 4 })}`],
							['variacao', trend],
						]),
					)
				}

				const converted = (amount * unitPrice).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
				return anim.finalizar(
					cartao('💱', `${amount} ${cur} → BRL`, [
						['resultado', `R$ ${converted}`],
						['unitario', `R$ ${unitPrice.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 4 })}`],
						['variacao', trend],
						['min / max', `${quote.low} / ${quote.high}`],
					]),
				)
			}

			const fmt = (entry) => {
				const bid = Number.parseFloat(entry.bid).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
				const pct = Number.parseFloat(entry.pctChange)
				return `R$ ${bid} (${pct >= 0 ? '📈+' : '📉'}${entry.pctChange}%)`
			}
			await anim.finalizar(
				cartao(
					'💱',
					'Cotacoes ao Vivo',
					[
						data.USDBRL ? ['Dolar (USD)', fmt(data.USDBRL)] : null,
						data.EURBRL ? ['Euro (EUR)', fmt(data.EURBRL)] : null,
						data.GBPBRL ? ['Libra (GBP)', fmt(data.GBPBRL)] : null,
						data.ARSBRL ? ['Peso (ARS)', fmt(data.ARSBRL)] : null,
						data.BTCBRL ? ['Bitcoin (BTC)', fmt(data.BTCBRL)] : null,
					],
					`converta com ${cmd(ctx, 'cotacao', '100 usd')} ou ${cmd(ctx, 'cotacao', '500 brl usd')}`,
				),
			)
		},
	},

	{
		name: 'cep',
		aliases: ['endereco'],
		category: 'ferramentas',
		description: 'Consulta endereco completo + DDD + link no Maps de um CEP brasileiro.',
		usage: '<cep>',
		example: '.cep 01001-000',
		cooldown: 3000,
		exec: async (ctx) => {
			const digits = ctx.query.replace(/\D/g, '')
			if (digits.length !== 8) {
				return ctx.replyTemp(aviso('informe um CEP valido com 8 digitos.', `ex: ${cmd(ctx, 'cep', '01001-000')}`), 12_000)
			}
			const anim = criarStatusAnimado(ctx, [`📍 *Consultando CEP ${digits}...*`], 800)
			await anim.iniciar()
			const info = await getJson(`https://viacep.com.br/ws/${digits}/json/`, { timeout: 12_000 })
			if (info.erro) {
				await anim.finalizar(null, { apagar: true })
				return ctx.replyTemp('❌ CEP nao encontrado.', 12_000)
			}
			const mapQuery = encodeURIComponent([info.logradouro, info.localidade, info.uf, 'Brasil'].filter(Boolean).join(', '))
			await anim.finalizar(
				cartao(
					'📍',
					`CEP ${info.cep || digits}`,
					[
						['logradouro', info.logradouro || '-'],
						['bairro', info.bairro || '-'],
						['cidade', `${info.localidade || '-'} / ${info.uf || '-'}`],
						info.ddd ? ['DDD', info.ddd] : null,
						info.regiao ? ['regiao', info.regiao] : null,
						info.complemento ? ['complemento', info.complemento] : null,
					],
					`🗺️ https://maps.google.com/?q=${mapQuery}`,
				),
			)
		},
	},

	{
		name: 'tts',
		aliases: ['falar', 'narrar', 'voztexto'],
		category: 'ferramentas',
		description: 'Converte qualquer texto (curto ou longo) em nota de voz realista.',
		usage: '[idioma: pt|en|es...] <texto ou responda msg>',
		example: '.tts boa noite galera   |   .tts en hello everyone',
		cooldown: 4000,
		slow: true,
		exec: async (ctx) => {
			const first = (ctx.args[0] || '').toLowerCase()
			const lang = LANG_ALIASES[first]
			const hasLang = Boolean(lang && (ctx.args.length > 1 || ctx.quoted?.message))
			const tl = hasLang ? lang : 'pt-BR'
			const own = hasLang ? ctx.args.slice(1).join(' ').trim() : ctx.query
			const quoted = ctx.quoted?.message ? extractText(ctx.quoted.message) : ''
			const text = (own || quoted).trim()
			if (!text) return ctx.replyTemp(aviso('manda o texto ou responda uma mensagem.', `ex: ${cmd(ctx, 'tts', 'salve galera')}`), 12_000)

			await ctx.react('⏳')
			const chunks = splitTtsChunks(text, 185)
			const partFiles = []
			const ogg = tempPath('.ogg', 'tts')
			try {
				for (const piece of chunks) {
					const url = `https://translate.google.com/translate_tts?ie=UTF-8&client=tw-ob&tl=${encodeURIComponent(tl)}&q=${encodeURIComponent(piece)}`
					const res = await request(url, {
						headers: { 'User-Agent': config.download.userAgent },
						timeout: 15_000,
						totalTimeout: 15_000,
					})
					if (!res.ok) throw new Error(`HTTP ${res.status}`)
					const partMp3 = tempPath('.mp3', 'ttsp')
					fs.writeFileSync(partMp3, await readBytes(res))
					partFiles.push(partMp3)
				}

				if (partFiles.length === 1) {
					await runFfmpeg(['-i', partFiles[0], '-c:a', 'libopus', '-b:a', '48k', '-ac', '1', '-ar', '48000', ogg])
				} else {
					const args = []
					for (const pf of partFiles) args.push('-i', pf)
					const concatIn = partFiles.map((_, i) => `[${i}:a]`).join('')
					args.push('-filter_complex', `${concatIn}concat=n=${partFiles.length}:v=0:a=1[aout]`, '-map', '[aout]', '-c:a', 'libopus', '-b:a', '48k', '-ac', '1', '-ar', '48000', ogg)
					await runFfmpeg(args)
				}

				const [waveform, seconds] = await Promise.all([
					computeWaveform(ogg).catch(() => undefined),
					opusDuration(ogg).catch(() => 0),
				])
				await ctx.send({
					audio: fs.readFileSync(ogg),
					mimetype: 'audio/ogg; codecs=opus',
					ptt: true,
					...(seconds > 0 ? { seconds: Math.max(1, Math.round(seconds)) } : {}),
					...(waveform ? { waveform } : {}),
				})
				await ctx.react('✅')
			} finally {
				removeFiles(...partFiles, ogg)
			}
		},
	},

	{
		name: 'wiki',
		aliases: ['wikipedia', 'resumo'],
		category: 'ferramentas',
		description: 'Busca resumo completo com foto na Wikipedia (PT com fallback em EN).',
		usage: '<assunto>',
		example: '.wiki Alan Turing',
		cooldown: 4000,
		exec: async (ctx) => {
			if (needText(ctx)) return ctx.replyTemp(aviso('sobre o que voce quer pesquisar?', `ex: ${cmd(ctx, 'wiki', 'Brasil')}`), 12_000)

			const anim = criarStatusAnimado(ctx, [`📚 *Pesquisando "${ctx.query}" na Wikipedia...*`, `📚 *Carregando resumo e imagem...*`], 850)
			await anim.iniciar()
			const lookup = async (lang) => {
				const search = await getJson(
					`https://${lang}.wikipedia.org/w/api.php?action=opensearch&search=${encodeURIComponent(ctx.query)}&limit=1&format=json`,
					{ timeout: 12_000 },
				)
				const pageTitle = search?.[1]?.[0] || ctx.query
				return getJson(
					`https://${lang}.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(pageTitle.replace(/\s+/g, '_'))}`,
					{ timeout: 12_000 },
				).catch(() => null)
			}

			let data = await lookup('pt')
			if (!data?.extract) data = await lookup('en')
			if (!data?.extract) {
				await anim.finalizar(null, { apagar: true })
				return ctx.replyTemp('❌ nao achei nada sobre isso na Wikipedia.', 12_000)
			}

			const link = data.content_urls?.desktop?.page || ''
			const caption = montar(titulo('📚', data.title || ctx.query, data.description || null), data.extract.slice(0, 900), link && `_${link}_`)
			if (data.thumbnail?.source) {
				try {
					const imgRes = await request(data.thumbnail.source, { timeout: 12_000, totalTimeout: 12_000 })
					if (imgRes.ok) {
						await anim.finalizar(null, { apagar: true })
						return await ctx.send({ image: await readBytes(imgRes), caption })
					}
				} catch {
					/* cai no texto */
				}
			}
			await anim.finalizar(caption)
		},
	},

	{
		name: 'letra',
		aliases: ['lyrics', 'letramusica'],
		category: 'ferramentas',
		description: 'Busca a letra completa de uma musica.',
		usage: '<nome da musica ou artista>',
		example: '.letra Evidencias',
		cooldown: 4000,
		exec: async (ctx) => {
			if (needText(ctx)) return ctx.replyTemp(aviso('qual musica?', `ex: ${cmd(ctx, 'letra', 'Evidencias Chitaozinho')}`), 12_000)
			const anim = criarStatusAnimado(ctx, [`🎵 *Buscando letra de "${ctx.query}"...*`, `🎵 *Formatando estrofes...*`], 850)
			await anim.iniciar()
			const list = await getJson(`https://lrclib.net/api/search?q=${encodeURIComponent(ctx.query)}`, { timeout: 15_000 })
			const hit = Array.isArray(list) ? list.find((item) => item?.plainLyrics) : null
			if (!hit) {
				await anim.finalizar(null, { apagar: true })
				return ctx.replyTemp('❌ nao encontrei a letra dessa musica.', 12_000)
			}

			const subtitle = [hit.artistName, hit.albumName, hit.duration ? humanTime(hit.duration) : null].filter(Boolean).join(' · ')
			const head = titulo('🎵', hit.trackName || ctx.query, subtitle || null)
			const parts = chunkText(hit.plainLyrics.trim(), 3000)
			await anim.finalizar(montar(head, parts[0]))
			for (const extra of parts.slice(1, 3)) {
				await ctx.send({ text: extra })
			}
		},
	},

	{
		name: 'senha',
		aliases: ['gerarsenha', 'pass'],
		category: 'ferramentas',
		description: 'Gera senha criptograficamente segura ou PIN numerico com nivel de forca.',
		usage: '[tamanho 8-64 | pin]',
		example: '.senha 20   |   .senha pin 6',
		cooldown: 1500,
		exec: async (ctx) => {
			const isPin = ctx.args.some((a) => /^pin$/i.test(a))
			const numArg = ctx.args.find((a) => /^\d+$/.test(a))
			const len = isPin
				? Math.min(Math.max(Number.parseInt(numArg || '6', 10), 4), 16)
				: Math.min(Math.max(Number.parseInt(numArg || '16', 10), 8), 64)
			const charset = isPin
				? '0123456789'
				: 'abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789!@#$%&*_-+='
			let out = ''
			for (let i = 0; i < len; i++) {
				out += charset[crypto.randomInt(0, charset.length)]
			}
			const bits = Math.round(len * Math.log2(charset.length))
			const forca = bits >= 100 ? '🛡️ altissima' : bits >= 64 ? '🔒 forte' : bits >= 40 ? '🟡 media' : '⚠️ basica'
			await ctx.replyTemp(
				montar(
					titulo('🔐', isPin ? 'PIN Gerado' : 'Senha Gerada'),
					`\`${out}\``,
					tabela([
						['tamanho', `${len} caracteres`],
						['entropia', `${bits} bits`],
						['forca', forca],
					]),
				),
				45_000,
			)
		},
	},

	{
		name: 'times',
		aliases: ['equipes', 'sorteartimes'],
		category: 'ferramentas',
		description: 'Divide jogadores (ou membros do grupo) em times equilibrados com animacao.',
		usage: '[qtd_times] <nome1, nome2, ... | grupo>',
		example: '.times 2 Joao, Pedro, Lucas, Ana   |   .times 2 grupo',
		cooldown: 3000,
		exec: async (ctx) => {
			let numTeams = 2
			const rest = [...ctx.args]
			if (/^\d+$/.test(rest[0] || '')) {
				numTeams = Math.min(Math.max(Number.parseInt(rest.shift(), 10), 2), 8)
			}

			let pool = []
			let useMentions = false
			const restText = rest.join(' ').trim()

			if (ctx.isGroup && (!restText || /^(grupo|todos|aqui)$/i.test(restText))) {
				pool = (ctx.groupMeta?.participants || []).map((p) => p.id || p.jid).filter(Boolean)
				useMentions = true
			} else {
				pool = restText
					.split(/[,\n;|]+/)
					.map((s) => s.trim())
					.filter(Boolean)
				if (pool.length <= 1 && rest.length >= 2) pool = rest
			}

			if (pool.length < numTeams) {
				return ctx.replyTemp(
					aviso(
						`preciso de pelo menos ${numTeams} pessoas.`,
						`ex: ${cmd(ctx, 'times', '2 Ana, Joao, Bia, Pedro')}${ctx.isGroup ? ` ou ${cmd(ctx, 'times', '2 grupo')}` : ''}`,
					),
					12_000,
				)
			}

			for (let i = pool.length - 1; i > 0; i--) {
				const j = crypto.randomInt(0, i + 1)
				;[pool[i], pool[j]] = [pool[j], pool[i]]
			}

			const teams = Array.from({ length: numTeams }, () => [])
			pool.forEach((item, idx) => teams[idx % numTeams].push(item))

			const blocks = teams.map((members, i) => {
				const list = members.map((m) => (useMentions ? `@${m.split('@')[0]}` : m)).join(', ')
				return `*Time ${i + 1}* _(${members.length})_\n▸ ${list}`
			})

			await ctx.animate(
				[
					`⚽ embaralhando ${pool.length} jogadores...`,
					`🔀 montando ${numTeams} equipes equilibradas...`,
					montar(titulo('⚽', `${numTeams} Times Sorteados`), blocks.join('\n\n')),
				],
				420,
				useMentions ? { mentions: pool } : {},
			)
		},
	},

	{
		name: 'efeitomp3',
		aliases: ['mp3fx', 'fxmp3', 'estourado', 'estourar', 'vozalta', 'bassboost'],
		category: 'ferramentas',
		description: 'Aplica grave estourado (70%), voz alta, 8D, subgrave, nightcore ou slowed em musicas.',
		usage: '[estourado|graveextremo|estouradovoz|vozalta|bass|subgrave|8d|nightcore|slowed|reverb] <responda audio/video>',
		example: '.efeitomp3   |   .estourado   |   .efeitomp3 vozalta',
		cooldown: 5000,
		slow: true,
		exec: async (ctx) => {
			const usedKey = MP3_FX_ALIASES[ctx.usedName] || null
			const argKey = MP3_FX_ALIASES[(ctx.args[0] || '').toLowerCase()] || null
			const chosenKey = argKey || usedKey

			const recent = getRecentContext(ctx, 45_000)
			const hasDirectMedia = Boolean(
				['audio', 'video'].includes(ctx.quoted?.kind) ||
					(recent?.message && ['audio', 'video'].includes(recent.kind)),
			)
			if (!hasDirectMedia) {
				const ownMedia = await ctx.downloadMedia({ which: 'own' }).catch(() => null)
				if (ownMedia && ['audio', 'video'].includes(ownMedia.kind)) {
					if (chosenKey) return applyMp3Effect(ctx, chosenKey, ownMedia)
					removeFiles(ownMedia.path)
					return ctx.replyTemp(
						aviso('mande o efeito junto da legenda ou responda o audio com *.efeitomp3*.', `ex: ${cmd(ctx, 'efeitomp3', 'estourado')}`),
						12_000,
					)
				}
				if (ownMedia?.path) removeFiles(ownMedia.path)
				return ctx.replyTemp(aviso('responda uma musica, audio ou video com *.efeitomp3*.'), 12_000)
			}

			if (chosenKey) return applyMp3Effect(ctx, chosenKey)

			const targetMsg = ctx.quoted?.message ? { key: ctx.quoted.key, message: ctx.quoted.message } : recent.message
			await sendWizardPoll(ctx, {
				title: '🎚️ Escolha o efeito pro MP3:',
				options: Object.entries(MP3_FX).map(([id, fx]) => ({ id, label: fx.label })),
				onSelect: async (choice) => {
					const media = await ctx.downloadMedia({ message: targetMsg })
					await applyMp3Effect(ctx, choice.id, media)
				},
			})
		},
	},

	{
		name: 'dns',
		aliases: ['nslookup', 'registros'],
		category: 'ferramentas',
		description: 'Consulta registros DNS (A, AAAA, MX, TXT, NS) de um dominio com animacao.',
		usage: '<dominio>',
		example: '.dns google.com',
		cooldown: 3000,
		exec: async (ctx) => {
			if (needText(ctx)) return ctx.replyTemp(aviso('mande um dominio.', `ex: ${cmd(ctx, 'dns', 'google.com')}`), 10_000)
			const host = ctx.args[0].replace(/^https?:\/\//i, '').split('/')[0].trim()
			const anim = criarStatusAnimado(ctx, [`🌐 *Consultando DNS de ${host}...*`, `🌐 *Resolvendo A, AAAA, MX, NS e TXT...*`], 800)
			await anim.iniciar()
			try {
				const [a, aaaa, mx, ns, txt] = await Promise.all([
					dns.resolve4(host).catch(() => []),
					dns.resolve6(host).catch(() => []),
					dns.resolveMx(host).catch(() => []),
					dns.resolveNs(host).catch(() => []),
					dns.resolveTxt(host).catch(() => []),
				])
				if (!a.length && !aaaa.length && !mx.length && !ns.length && !txt.length) {
					return anim.finalizar(aviso(`nenhum registro DNS encontrado para *${host}*.`))
				}
				const rows = []
				if (a.length) rows.push(['A (IPv4)', a.slice(0, 4).join(', ')])
				if (aaaa.length) rows.push(['AAAA', aaaa.slice(0, 2).join(', ')])
				if (mx.length) rows.push(['MX', mx.slice(0, 3).map((m) => `${m.exchange} (${m.priority})`).join(', ')])
				if (ns.length) rows.push(['NS', ns.slice(0, 3).join(', ')])
				if (txt.length) rows.push(['TXT', txt.slice(0, 2).map((t) => t.join('')).join(' | ').slice(0, 90)])
				return anim.finalizar(cartao('🌐', `DNS · ${host}`, rows))
			} catch (err) {
				return anim.finalizar(aviso(`falha ao consultar DNS de *${host}*: ${err.message}`))
			}
		},
	},

	{
		name: 'ipinfo',
		aliases: ['ip', 'geoip', 'asn'],
		category: 'ferramentas',
		description: 'Consulta infraestrutura publica de um IP ou servidor (ASN, provedor, pais/cidade).',
		usage: '<ip ou dominio>',
		example: '.ipinfo 1.1.1.1   |   .ip cloudflare.com',
		cooldown: 3000,
		exec: async (ctx) => {
			if (needText(ctx)) return ctx.replyTemp(aviso('mande um IP ou dominio.', `ex: ${cmd(ctx, 'ipinfo', '1.1.1.1')}`), 10_000)
			const target = ctx.args[0].replace(/^https?:\/\//i, '').split('/')[0].trim()
			const anim = criarStatusAnimado(ctx, [`🛰️ *Consultando roteamento de ${target}...*`, `🛰️ *Buscando ASN, provedor e regiao...*`], 800)
			await anim.iniciar()
			try {
				const data = await getJson(`http://ip-api.com/json/${encodeURIComponent(target)}?fields=status,message,country,regionName,city,isp,org,as,proxy,hosting,query&lang=pt-BR`)
				if (data?.status !== 'success') return anim.finalizar(aviso(`nao foi possivel consultar *${target}* (${data?.message || 'invalido'}).`))
				return anim.finalizar(
					cartao('🛰️', `Rede · ${data.query}`, [
						['pais/regiao', `${data.city || '?'}, ${data.regionName || '?'} (${data.country || '?'})`],
						['provedor', data.isp || '-'],
						['organizacao', data.org || '-'],
						['asn', data.as || '-'],
						['flags', `${data.hosting ? 'datacenter' : 'residencial/corp'}${data.proxy ? ' · proxy/vpn' : ''}`],
					]),
				)
			} catch (err) {
				return anim.finalizar(aviso(`erro ao consultar rede: ${err.message}`))
			}
		},
	},

	{
		name: 'base64',
		aliases: ['b64', 'codificar', 'decodificar'],
		category: 'ferramentas',
		description: 'Codifica/decodifica Base64, Hex e gera hashes SHA-256 e MD5 com animacao.',
		usage: '<enc|dec> <texto>  (ou apenas <texto>)',
		example: '.base64 enc ola mundo   |   .b64 dec b2xhIG11bmRv',
		cooldown: 2000,
		exec: async (ctx) => {
			if (needText(ctx)) return ctx.replyTemp(aviso('mande um texto.', `ex: ${cmd(ctx, 'base64', 'enc zapforge')}`), 10_000)
			const first = (ctx.args[0] || '').toLowerCase()
			const isDec = ['dec', 'decode', 'decodificar', 'd'].includes(first) || ctx.usedName === 'decodificar'
			const isEnc = ['enc', 'encode', 'codificar', 'e'].includes(first)
			const text = (isDec || isEnc) && ctx.args.length > 1 ? ctx.args.slice(1).join(' ') : ctx.argText

			if (isDec) {
				const decoded = Buffer.from(text.trim(), 'base64').toString('utf8')
				return ctx.animate(
					['🔐 _decodificando Base64..._', cartao('🔓', 'Base64 Decodificado', [['entrada', text.slice(0, 60)], ['saida', decoded.slice(0, 800)]])],
					260,
				)
			}
			const b64 = Buffer.from(text, 'utf8').toString('base64')
			const hex = Buffer.from(text, 'utf8').toString('hex')
			const sha256 = crypto.createHash('sha256').update(text).digest('hex').slice(0, 32) + '…'
			const md5 = crypto.createHash('md5').update(text).digest('hex')
			return ctx.animate(
				[
					'🔐 _calculando Base64, Hex e hashes..._',
					cartao('🔐', 'Codificacao & Hash', [
						['base64', b64.slice(0, 300)],
						['hex', hex.slice(0, 120)],
						['md5', md5],
						['sha256', sha256],
					]),
				],
				280,
			)
		},
	},

	{
		name: 'lerimagem',
		aliases: ['ocr', 'textoimg'],
		category: 'ferramentas',
		description: 'Extrai todo o texto de uma imagem usando OCR.',
		usage: '<responda uma imagem>',
		example: '.ocr',
		cooldown: 5000,
		slow: true,
		exec: async (ctx) => {
			const media = await downloadRecentMedia(ctx, ['image'])
			if (!media || media.kind !== 'image') {
				return ctx.replyTemp(aviso('responda uma imagem com *.ocr* para extrair o texto.'), 12_000)
			}
			const anim = criarStatusAnimado(ctx, ['🔎 *Lendo imagem...*', '🔎 *Extraindo texto (OCR)...*'], 900)
			await anim.iniciar()
			try {
				const buf = fs.readFileSync(media.path)
				const form = new FormData()
				form.append('apikey', 'helloworld')
				form.append('language', 'por')
				form.append('isOverlayRequired', 'false')
				form.append('OCREngine', '2')
				form.append('file', new Blob([buf], { type: media.mime || 'image/jpeg' }), 'image.jpg')

				const res = await request('https://api.ocr.space/parse/image', {
					method: 'POST',
					body: form,
					timeout: 25_000,
					totalTimeout: 25_000,
					redirect: 'error',
				})
				const json = JSON.parse((await readBytes(res, 2 * 1024 * 1024)).toString('utf8'))
				const parsed = json?.ParsedResults?.[0]?.ParsedText?.trim()
				if (!parsed) return anim.finalizar(aviso('nao encontrei texto legivel nessa imagem.'))
				return anim.finalizar(montar(titulo('🔎', 'Texto Extraido (OCR)'), `\`\`\`\n${parsed.slice(0, 3000)}\n\`\`\``))
			} catch (err) {
				return anim.finalizar(aviso(`erro no OCR: ${err.message}`))
			} finally {
				removeFiles(media.path)
			}
		},
	},
]