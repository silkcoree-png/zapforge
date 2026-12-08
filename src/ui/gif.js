/**
 * Geracao de GIFs animados (MP4 com gifPlayback + jpegThumbnail) via FFmpeg.
 *
 * Usa os GIFs reais de `assets/banners/` como fundo animado, ajusta para
 * proporcao widescreen (640x200), aplica o nome/subtitulo por cima e extrai
 * `jpegThumbnail` para o WhatsApp exibir e reproduzir direto no chat.
 */

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import config from '../config.js'
import { runFfmpeg } from '../media/ffmpeg.js'
import { findFont, findMonoFont, wrapText } from '../media/text.js'
import { animatedWebpToIntermediate } from '../media/webp.js'
import { removeFiles, tempPath } from '../utils/helpers.js'

const escapeFilterPath = (file) => path.resolve(file).replace(/\\/g, '/').replace(/:/g, '\\:').replace(/'/g, "\\'")

const CACHE_DIR = path.join(config.dataDir, 'cache')

/**
 * Paletas do banner — alto contraste com visual de terminal/HUD.
 * Suporta nomes em portugues e os aliases de tema usados nos comandos.
 */
const PALETTES = {
	verde: { bg: '0x05080a', primary: '0x3ddc84', bright: '0x8ef0b4', dim: '0x27593b' },
	ambar: { bg: '0x0a0803', primary: '0xe0b341', bright: '0xf5d98a', dim: '0x4a3a12' },
	gelo: { bg: '0x04080c', primary: '0x8fd6ff', bright: '0xd6ecff', dim: '0x274152' },
	branco: { bg: '0x060808', primary: '0xd9ffe6', bright: '0xffffff', dim: '0x3a4a40' },
	cyber: { bg: '0x07060f', primary: '0x8b5cf6', bright: '0x22d3ee', dim: '0x3b2c68' },
	emerald: { bg: '0x040b08', primary: '0x34d399', bright: '0xa7f3d0', dim: '0x1e523f' },
	cyan: { bg: '0x040a0e', primary: '0x22d3ee', bright: '0xa5f3fc', dim: '0x1c4b5c' },
	crimson: { bg: '0x0d0507', primary: '0xf43f5e', bright: '0xfda4af', dim: '0x591c28' },
	neon: { bg: '0x080510', primary: '0xc084fc', bright: '0x67e8f9', dim: '0x432366' },
	gold: { bg: '0x0b0803', primary: '0xfbbf24', bright: '0xfde68a', dim: '0x523c10' },
	pink: { bg: '0x0c050a', primary: '0xf472b6', bright: '0xfbcfe8', dim: '0x591e3e' },
}

export const BANNER_THEMES = PALETTES

const CATEGORY_THEME_MAP = {
	figurinhas: 'neon',
	download: 'cyan',
	ferramentas: 'gold',
	grupo: 'crimson',
	diversao: 'pink',
	sistema: 'emerald',
	geral: 'verde',
}

export const themeForCategory = (category) => CATEGORY_THEME_MAP[String(category || '').toLowerCase()] || 'cyber'

const VERSAO = (() => {
	try {
		return JSON.parse(fs.readFileSync(new URL('../../package.json', import.meta.url), 'utf8')).version || '1.0'
	} catch {
		return '1.0'
	}
})()

/** Cor ffmpeg com alfa opcional: ('0x3ddc84', 0.4) -> '0x3ddc84@0.4'. */
const corA = (cor, alfa = 1) => (alfa >= 1 ? cor : `${cor}@${alfa}`)

/** Extrai o primeiro quadro em JPEG (320px) para o WhatsApp exibir sem precisar abrir. */
export async function extractThumb(videoPath) {
	const thumbOut = tempPath('.jpg', 'thumb')
	try {
		await runFfmpeg([
			'-i',
			videoPath,
			'-frames:v',
			'1',
			'-vf',
			'scale=320:-2',
			'-q:v',
			'6',
			thumbOut,
		])
		return fs.readFileSync(thumbOut)
	} catch {
		return undefined
	} finally {
		removeFiles(thumbOut)
	}
}

/** Monta o objeto de envio pronto pro Baileys com thumbnail e gifPlayback. */
export function gifPayload(banner, caption) {
	if (!banner) return null
	const buffer = Buffer.isBuffer(banner) ? banner : banner.buffer
	const jpegThumbnail = Buffer.isBuffer(banner) ? undefined : banner.jpegThumbnail
	return {
		video: buffer,
		...(jpegThumbnail ? { jpegThumbnail } : {}),
		gifPlayback: true,
		mimetype: 'video/mp4',
		...(caption ? { caption } : {}),
	}
}

/**
 * Gera um banner animado (640x200) usando os GIFs de `assets/banners/` + titulo.
 * Retorna `{ buffer, jpegThumbnail }` ou `null`.
 */
export async function renderBannerGif({ title, subtitle = '', badge = '', theme = 'verde', useCache = true } = {}) {
	const font = findMonoFont()
	if (!font) return null

	const palette = BANNER_THEMES[theme] || BANNER_THEMES.verde
	const cleanTitle = String(title || 'ZapForge').trim().toUpperCase().slice(0, 18)
	const cleanSub = String(subtitle || '').trim().slice(0, 42)
	const cleanBadge = String(badge || '').trim().toUpperCase().slice(0, 16)

	const hash = crypto
		.createHash('sha1')
		.update(JSON.stringify({ v: 6, cleanTitle, cleanSub, cleanBadge, theme, versao: VERSAO }))
		.digest('hex')
		.slice(0, 14)

	fs.mkdirSync(CACHE_DIR, { recursive: true })
	const cacheMp4 = path.join(CACHE_DIR, `banner-${hash}.mp4`)
	const cacheJpg = path.join(CACHE_DIR, `banner-${hash}.jpg`)
	if (useCache && fs.existsSync(cacheMp4) && fs.statSync(cacheMp4).size > 1024) {
		return {
			buffer: fs.readFileSync(cacheMp4),
			jpegThumbnail: fs.existsSync(cacheJpg) ? fs.readFileSync(cacheJpg) : undefined,
		}
	}

	const titleFile = tempPath('.txt', 'bn-title')
	const subFile = tempPath('.txt', 'bn-sub')
	const badgeFile = tempPath('.txt', 'bn-badge')
	const promptFile = tempPath('.txt', 'bn-prompt')
	const verFile = tempPath('.txt', 'bn-ver')
	const out = tempPath('.mp4', 'bn-out')

	fs.writeFileSync(titleFile, cleanTitle, 'utf8')
	fs.writeFileSync(subFile, cleanSub || ' ', 'utf8')
	fs.writeFileSync(badgeFile, cleanBadge || ' ', 'utf8')
	fs.writeFileSync(promptFile, `> ${(cleanBadge || 'menu').toLowerCase()} --abrir`, 'utf8')
	fs.writeFileSync(verFile, `v${VERSAO}`, 'utf8')

	const fFont = escapeFilterPath(font)
	const fTitle = escapeFilterPath(titleFile)
	const fSub = escapeFilterPath(subFile)
	const fBadge = escapeFilterPath(badgeFile)
	const fPrompt = escapeFilterPath(promptFile)
	const fVer = escapeFilterPath(verFile)

	const titleSize = cleanTitle.length > 13 ? 38 : cleanTitle.length > 9 ? 46 : 52

	const P = palette.primary // moldura / robo
	const B = palette.bright // titulo / olhos
	const D = palette.dim // texto secundario

	// Tudo desenhado por ffmpeg: fundo chapado + grade, robo de blocos a esquerda,
	// titulo monoespacado a direita. Expressoes com virgula ficam entre aspas
	// simples para o parser do filtro nao confundir com separador.
	const filters = [
		`drawgrid=w=32:h=32:t=1:color=${corA(D, 0.35)}`,
		`drawbox=x=0:y='mod(t*70,200)':w=640:h=2:color=${corA(P, 0.14)}:t=fill`,
		`drawbox=x=8:y=8:w=624:h=184:color=${corA(P, 0.45)}:t=2`,
		`drawbox=x=0:y=0:w=640:h=2:color=${corA(P, 0.85)}:t=fill`,
		`drawbox=x=0:y=198:w=640:h=2:color=${corA(D, 0.9)}:t=fill`,

		// robo — antena, casco, olhos (piscam), boca, pescoco, tronco, led, equalizador, pes
		`drawbox=x=86:y=28:w=8:h=8:color=${P}:t=fill:enable='lt(mod(t,1.4),0.7)'`,
		`drawbox=x=89:y=36:w=2:h=12:color=${corA(P, 0.9)}:t=fill`,
		`drawbox=x=56:y=48:w=68:h=52:color=${corA(P, 0.95)}:t=2`,
		`drawbox=x=72:y=68:w=10:h=10:color=${B}:t=fill:enable='gt(mod(t,3),0.12)'`,
		`drawbox=x=98:y=68:w=10:h=10:color=${B}:t=fill:enable='gt(mod(t,3),0.12)'`,
		`drawbox=x=78:y=88:w=24:h=2:color=${corA(D, 0.9)}:t=fill`,
		`drawbox=x=88:y=100:w=4:h=8:color=${corA(P, 0.9)}:t=fill`,
		`drawbox=x=58:y=108:w=64:h=52:color=${corA(P, 0.95)}:t=2`,
		`drawbox=x=87:y=116:w=6:h=6:color=${B}:t=fill:enable='lt(mod(t,1),0.5)'`,
		`drawbox=x=67:y=138:w=6:h=8:color=${corA(P, 0.8)}:t=fill`,
		`drawbox=x=77:y=134:w=6:h=12:color=${corA(P, 0.8)}:t=fill`,
		`drawbox=x=87:y=128:w=6:h=18:color=${corA(B, 0.8)}:t=fill`,
		`drawbox=x=97:y=134:w=6:h=12:color=${corA(P, 0.8)}:t=fill`,
		`drawbox=x=107:y=138:w=6:h=8:color=${corA(P, 0.8)}:t=fill`,
		`drawbox=x=66:y=160:w=14:h=4:color=${P}:t=fill`,
		`drawbox=x=100:y=160:w=14:h=4:color=${P}:t=fill`,

		// texto — filete, titulo (com sombra curta), subtitulo, prompt, badge, versao
		`drawbox=x=160:y=96:w=200:h=2:color=${corA(D, 0.9)}:t=fill`,
		`drawtext=fontfile='${fFont}':textfile='${fTitle}':fontcolor=black@0.55:fontsize=${titleSize}:x=162:y=41`,
		`drawtext=fontfile='${fFont}':textfile='${fTitle}':fontcolor=${B}:fontsize=${titleSize}:x=160:y=38`,
		`drawtext=fontfile='${fFont}':textfile='${fSub}':fontcolor=${corA(P, 0.9)}:fontsize=16:x=161:y=110`,
		`drawtext=fontfile='${fFont}':textfile='${fPrompt}':fontcolor=${corA(D, 1)}:fontsize=14:x=161:y=148`,
		`drawtext=fontfile='${fFont}':textfile='${fBadge}':fontcolor=${P}:fontsize=12:x=20:y=18`,
		`drawtext=fontfile='${fFont}':textfile='${fVer}':fontcolor=${corA(D, 1)}:fontsize=12:x=w-text_w-20:y=18`,
	]

	try {
		await runFfmpeg([
			'-f',
			'lavfi',
			'-i',
			`color=c=${palette.bg}:s=640x200:r=20:d=3`,
			'-t',
			'3',
			'-r',
			'20',
			'-vf',
			filters.join(','),
			'-c:v',
			'libx264',
			'-preset',
			'veryfast',
			'-crf',
			'20',
			'-pix_fmt',
			'yuv420p',
			'-movflags',
			'+faststart',
			'-an',
			out,
		])
		const buffer = fs.readFileSync(out)
		const jpegThumbnail = await extractThumb(out)
		if (useCache) {
			fs.writeFileSync(cacheMp4, buffer)
			if (jpegThumbnail) fs.writeFileSync(cacheJpg, jpegThumbnail)
		}
		return { buffer, jpegThumbnail }
	} catch {
		return null
	} finally {
		removeFiles(titleFile, subFile, badgeFile, promptFile, verFile, out)
	}
}

/** Banner animado principal do `.menu`. */
export async function getMenuBannerGif({ botName = 'ZapForge', commandCount = 0, prefix = '.' } = {}) {
	return renderBannerGif({
		title: botName,
		subtitle: `${commandCount} comandos   •   prefixo ${prefix}`,
		badge: 'MENU',
		theme: 'cyber',
		useCache: true,
	})
}

export const GIF_STYLES = ['neon', 'pulse', 'arco', 'glitch']

/**
 * Gera um GIF animado (MP4 + jpegThumbnail) a partir de um texto.
 */
export async function createTextGif(text, style = 'neon') {
	const font = findFont()
	if (!font) throw new Error('nenhuma fonte encontrada no sistema para gerar o GIF.')

	const clean = String(text || '').trim().slice(0, 140)
	if (!clean) throw new Error('manda um texto para virar GIF.')

	const lines = wrapText(clean, 16)
	const textFile = tempPath('.txt', 'giftext')
	const out = tempPath('.mp4', 'gifout')
	fs.writeFileSync(textFile, lines.join('\n'), 'utf8')

	const fontSize = lines.length >= 4 ? 42 : lines.length === 3 ? 52 : lines.length === 2 ? 62 : 72
	const fFont = escapeFilterPath(font)
	const fText = escapeFilterPath(textFile)

	let bg = 'color=c=0x0b0a12:s=512x512:r=24:d=2.5'
	let vf

	switch (style) {
		case 'arco': {
			vf = [
				'hue=h=t*144',
				'drawbox=x=16:y=16:w=480:h=480:color=white@0.25:t=3',
				`drawtext=fontfile='${fFont}':textfile='${fText}':fontcolor=white:fontsize=${fontSize}:x=(w-text_w)/2:y=(h-text_h)/2+6*sin(t*5):shadowcolor=black@0.7:shadowx=3:shadowy=3`,
			].join(',')
			bg = 'color=c=0x7c3aed:s=512x512:r=24:d=2.5'
			break
		}
		case 'glitch': {
			vf = [
				'drawbox=x=0:y=mod(t*480\\,512):w=512:h=8:color=0x22d3ee@0.25:t=fill',
				`drawtext=fontfile='${fFont}':textfile='${fText}':fontcolor=0x22d3ee@0.75:fontsize=${fontSize}:x=(w-text_w)/2+4*sin(t*28):y=(h-text_h)/2-2`,
				`drawtext=fontfile='${fFont}':textfile='${fText}':fontcolor=0xf43f5e@0.75:fontsize=${fontSize}:x=(w-text_w)/2-4*sin(t*28):y=(h-text_h)/2+2`,
				`drawtext=fontfile='${fFont}':textfile='${fText}':fontcolor=white:fontsize=${fontSize}:x=(w-text_w)/2:y=(h-text_h)/2`,
			].join(',')
			break
		}
		case 'pulse': {
			vf = [
				'drawbox=x=20:y=20:w=472:h=472:color=0xf472b6@0.5:t=4',
				`drawtext=fontfile='${fFont}':textfile='${fText}':fontcolor=white:fontsize=${fontSize}:x=(w-text_w)/2:y=(h-text_h)/2+8*sin(t*5):shadowcolor=0xf472b6@0.9:shadowx=0:shadowy=4`,
			].join(',')
			break
		}
		case 'neon':
		default: {
			vf = [
				'drawbox=x=18:y=18:w=476:h=476:color=0x8b5cf6@0.75:t=4',
				"drawbox=x='mod(t*450,600)-120':y=18:w=120:h=4:color=0x22d3ee@0.95:t=fill",
				`drawtext=fontfile='${fFont}':textfile='${fText}':fontcolor=white:fontsize=${fontSize}:x=(w-text_w)/2:y=(h-text_h)/2+4*sin(t*4):shadowcolor=0x8b5cf6@0.95:shadowx=0:shadowy=4`,
			].join(',')
			break
		}
	}

	try {
		await runFfmpeg([
			'-f',
			'lavfi',
			'-i',
			bg,
			'-vf',
			vf,
			'-c:v',
			'libx264',
			'-preset',
			'veryfast',
			'-crf',
			'22',
			'-pix_fmt',
			'yuv420p',
			'-movflags',
			'+faststart',
			'-an',
			out,
		])
		const buffer = fs.readFileSync(out)
		const jpegThumbnail = await extractThumb(out)
		return { buffer, jpegThumbnail }
	} finally {
		removeFiles(textFile, out)
	}
}

/**
 * Converte um video, gif ou figurinha animada (.webp) para MP4 mudo (gifPlayback).
 */
export async function mediaToGif(inputPath) {
	const out = tempPath('.mp4', 'togif')
	let decodedWebp = null
	try {
		decodedWebp = await animatedWebpToIntermediate(inputPath, { preserveAlpha: false }).catch(() => null)
		if (decodedWebp) {
			const buffer = fs.readFileSync(decodedWebp)
			const jpegThumbnail = await extractThumb(decodedWebp)
			return { buffer, jpegThumbnail }
		}
		await runFfmpeg([
			'-i',
			inputPath,
			'-t',
			'10',
			'-vf',
			'fps=20,scale=trunc(iw/2)*2:trunc(ih/2)*2:flags=lanczos',
			'-c:v',
			'libx264',
			'-preset',
			'veryfast',
			'-crf',
			'23',
			'-pix_fmt',
			'yuv420p',
			'-movflags',
			'+faststart',
			'-an',
			out,
		])
		const buffer = fs.readFileSync(out)
		const jpegThumbnail = await extractThumb(out)
		return { buffer, jpegThumbnail }
	} finally {
		removeFiles(out, decodedWebp)
	}
}
