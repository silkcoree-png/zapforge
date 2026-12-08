/**
 * Comando .banner — envia banners do Discord EDITADOS com texto customizado.
 *
 * .banner                  → menu com preview visual enviado
 * .banner <número> <texto> → gera o banner com o texto customizado
 * .banner r <texto>        → banner aleatório com texto
 * .banner preview <página> → envia grid com 6 banners de preview visual
 *
 * O texto é aplicado usando drawtext do FFmpeg com tamanho PROPORCIONAL
 * à resolução do banner — fonte automaticamente ajustada.
 */

import fs from 'node:fs'
import path from 'node:path'
import config from '../config.js'
import { aviso, cartao, montar, titulo } from '../ui/format.js'
import { removeFiles, tempPath, humanBytes } from '../utils/helpers.js'
import { runFfmpeg } from '../media/ffmpeg.js'
import { findFont, wrapText } from '../media/text.js'

function resolveBannerDir() {
	const candidates = [
		process.env.BANNER_DIR?.trim(),
		path.join(config.root, 'assets', 'banners'),
	].filter(Boolean)
	return candidates.find((dir) => fs.existsSync(dir)) || path.join(config.root, 'assets', 'banners')
}

const BANNER_DIR = resolveBannerDir()

/* ───────────────── detecção de dimensões ───────────────── */

const dimensionsCache = new Map()

async function getBannerDimensions(filePath) {
	if (dimensionsCache.has(filePath)) return dimensionsCache.get(filePath)

	const { getBinaries } = await import('../media/ffmpeg.js')
	const { execFile } = await import('node:child_process')
	const { promisify } = await import('node:util')
	const exec = promisify(execFile)
	const { ffprobe } = await getBinaries()

	try {
		const { stdout } = await exec(ffprobe, [
			'-v', 'error',
			'-select_streams', 'v:0',
			'-show_entries', 'stream=width,height',
			'-of', 'csv=p=0',
			filePath
		], { maxBuffer: 10 * 1024 * 1024 })
		const [width, height] = stdout.trim().split(',').map(Number)
		const dims = { width, height }
		dimensionsCache.set(filePath, dims)
		return dims
	} catch {
		return { width: 512, height: 512 }
	}
}

/* ───────────────── estilos adaptativos ───────────────── */

function calculateFontSize(width) {
	// fontSize = 6.5% da largura do banner
	// 290px → ~19px | 512px → ~33px | 1920px → ~125px
	return Math.max(24, Math.round(width * 0.065))
}

const TEXT_STYLES = {
	default: {
		fontColor: 'white',
		borderColor: 'black',
		borderWidthRatio: 0.04,
		shadowColor: 'black@0.6',
		shadowXRatio: 0.03,
		shadowYRatio: 0.03,
		position: 'center',
		yOffset: 0,
	},
	neon: {
		fontColor: '#00ffff',
		borderColor: '#ff00ff',
		borderWidthRatio: 0.025,
		shadowColor: '#00ffff@0.8',
		shadowXRatio: 0,
		shadowYRatio: 0,
		position: 'center',
		yOffset: 0,
	},
	dark: {
		fontColor: 'white',
		borderColor: 'black',
		borderWidthRatio: 0.055,
		shadowColor: 'black@0.8',
		shadowXRatio: 0.04,
		shadowYRatio: 0.04,
		position: 'center',
		yOffset: 0,
	},
	colorful: {
		fontColor: 'white',
		borderColor: 'black',
		borderWidthRatio: 0.065,
		shadowColor: 'black@0.7',
		shadowXRatio: 0.03,
		shadowYRatio: 0.03,
		position: 'center',
		yOffset: 0,
	},
}

function detectBannerStyle(filename) {
	const name = filename.toLowerCase()
	if (name.includes('neon') || name.includes('cyber') || name.includes('glow')) return 'neon'
	if (name.includes('dark') || name.includes('gothic') || name.includes('black')) return 'dark'
	if (name.includes('color') || name.includes('rainbow') || name.includes('gradient')) return 'colorful'
	return 'default'
}

/* ───────────────── catálogo ───────────────── */

function loadCatalog() {
	let files
	try {
		files = fs.readdirSync(BANNER_DIR)
	} catch {
		return []
	}

	return files
		.filter((f) => /\.(gif|png)$/i.test(f))
		.map((f, index) => {
			const parsed = Number.parseInt(f.split('-')[0], 10)
			const num = Number.isFinite(parsed) && parsed > 0 ? parsed : index + 1
			const ext = path.extname(f).toLowerCase().replace('.', '')
			return { file: f, num, ext, fullPath: path.join(BANNER_DIR, f) }
		})
		.sort((a, b) => a.num - b.num)
}

/* ───────────────── aplicação de texto ───────────────── */

async function applyTextToBanner(inputPath, text, isGif, outputPath) {
	const font = findFont()
	if (!font) throw new Error('nenhuma fonte encontrada (defina FONT_FILE no .env)')

	const { width } = await getBannerDimensions(inputPath)
	const fontSize = calculateFontSize(width)

	const styleName = detectBannerStyle(path.basename(inputPath))
	const styleTemplate = TEXT_STYLES[styleName]

	const borderWidth = Math.max(1, Math.round(fontSize * styleTemplate.borderWidthRatio))
	const shadowX = Math.round(fontSize * styleTemplate.shadowXRatio)
	const shadowY = Math.round(fontSize * styleTemplate.shadowYRatio)

	const maxChars = Math.max(10, Math.floor(width / (fontSize * 0.6)))
	const lines = wrapText(text, maxChars)
	const textFile = tempPath('.txt', 'bnrtxt')
	fs.writeFileSync(textFile, lines.join('\n'), 'utf8')

	const escapeFilterPath = (file) => path.resolve(file).replace(/\\/g, '/').replace(/:/g, '\\:').replace(/'/g, "\\'")

	const yPos = styleTemplate.position === 'top'
		? `50+${styleTemplate.yOffset}`
		: styleTemplate.position === 'bottom'
		? `h-text_h-50+${styleTemplate.yOffset}`
		: `(h-text_h)/2+${styleTemplate.yOffset}`

	const evenScale = 'scale=trunc(iw/2)*2:trunc(ih/2)*2:flags=lanczos'

	const drawTextFilter = [
		`fontfile='${escapeFilterPath(font)}'`,
		`textfile='${escapeFilterPath(textFile)}'`,
		`fontcolor=${styleTemplate.fontColor}`,
		`fontsize=${fontSize}`,
		`bordercolor=${styleTemplate.borderColor}`,
		`borderw=${borderWidth}`,
		`x=(w-text_w)/2`,
		`y=${yPos}`,
		`shadowcolor=${styleTemplate.shadowColor}`,
		`shadowx=${shadowX}`,
		`shadowy=${shadowY}`,
		'text_align=C',
	].join(':')

	try {
		if (isGif) {
			await runFfmpeg([
				'-i', inputPath,
				'-vf', `${evenScale},drawtext=${drawTextFilter}`,
				'-c:v', 'libx264',
				'-pix_fmt', 'yuv420p',
				'-movflags', '+faststart',
				'-crf', '23',
				'-preset', 'medium',
				'-an',
				outputPath,
			])
		} else {
			await runFfmpeg([
				'-i', inputPath,
				'-vf', `drawtext=${drawTextFilter}`,
				'-frames:v', '1',
				outputPath,
			])
		}
	} catch {
		const simpleFilter = [
			`fontfile='${escapeFilterPath(font)}'`,
			`textfile='${escapeFilterPath(textFile)}'`,
			`fontcolor=${styleTemplate.fontColor}`,
			`fontsize=${fontSize}`,
			`bordercolor=${styleTemplate.borderColor}`,
			`borderw=${borderWidth}`,
			`x=(w-text_w)/2`,
			`y=${yPos}`,
		].join(':')

		if (isGif) {
			await runFfmpeg([
				'-i', inputPath,
				'-vf', `${evenScale},drawtext=${simpleFilter}`,
				'-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', '-crf', '23', '-preset', 'medium', '-an',
				outputPath,
			])
		} else {
			await runFfmpeg(['-i', inputPath, '-vf', `drawtext=${simpleFilter}`, '-frames:v', '1', outputPath])
		}
	} finally {
		removeFiles(textFile)
	}
}

/* ───────────────── envio ───────────────── */

async function sendBanner(ctx, item, customText = null) {
	const isGif = item.ext === 'gif'
	const needsText = Boolean(customText && customText.trim())

	if (isGif) {
		const mp4 = tempPath('.mp4', 'bnr')
		const edited = needsText ? tempPath('.mp4', 'bnredit') : null
		try {
			const sourceFile = needsText ? edited : item.fullPath
			if (needsText) {
				await applyTextToBanner(item.fullPath, customText, isGif, edited)
			}

			if (!needsText || sourceFile === item.fullPath) {
				await runFfmpeg([
					'-i', sourceFile,
					'-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2:flags=lanczos,fps=20',
					'-c:v', 'libx264',
					'-pix_fmt', 'yuv420p',
					'-movflags', '+faststart',
					'-crf', '23',
					'-preset', 'medium',
					'-an',
					mp4,
				])
			} else {
				fs.copyFileSync(sourceFile, mp4)
			}

			const thumbPath = tempPath('.jpg', 'bnrth')
			let jpegThumbnail
			try {
				await runFfmpeg(['-i', mp4, '-frames:v', '1', '-vf', 'scale=320:-2', '-q:v', '6', thumbPath])
				jpegThumbnail = fs.readFileSync(thumbPath)
			} catch { /* opcional */ } finally {
				removeFiles(thumbPath)
			}

			const mp4Buf = fs.readFileSync(mp4)
			await ctx.send({
				video: mp4Buf,
				mimetype: 'video/mp4',
				gifPlayback: true,
				...(jpegThumbnail ? { jpegThumbnail } : {}),
			})
		} finally {
			removeFiles(mp4, edited)
		}
	} else {
		if (needsText) {
			const edited = tempPath('.png', 'bnredit')
			try {
				await applyTextToBanner(item.fullPath, customText, false, edited)
				const buf = fs.readFileSync(edited)
				await ctx.send({ image: buf, mimetype: 'image/png' })
			} finally {
				removeFiles(edited)
			}
		} else {
			const buf = fs.readFileSync(item.fullPath)
			await ctx.send({ image: buf, mimetype: 'image/png' })
		}
	}
}

/* ───────────────── preview grid ───────────────── */

async function sendPreviewGrid(ctx, items, page) {
	const GRID_SIZE = 6
	const start = page * GRID_SIZE
	const slice = items.slice(start, start + GRID_SIZE)

	if (!slice.length) {
		return ctx.reply(aviso('página de preview vazia.'))
	}

	await ctx.react('⏳')

	// Envia os 6 banners (ou quantos tiver na página) em sequência
	for (const item of slice) {
		try {
			await sendBanner(ctx, item, null)
			await ctx.replyTemp(`*#${item.num}* — ${item.ext.toUpperCase()}`, 10_000).catch(() => {})
		} catch {
			await ctx.reply(`❌ erro no banner #${item.num}`).catch(() => {})
		}
	}

	const totalPages = Math.ceil(items.length / GRID_SIZE)
	await ctx.replyTemp(
		montar(
			titulo('✅', `Preview pagina ${page + 1}/${totalPages}`, `${items.length} banners`),
			totalPages > 1 ? `_proxima:_ \`${ctx.prefix}banner preview ${page + 2}\`` : null,
		),
		30_000,
	)
}

/* ───────────────── comando ───────────────── */

export default [
	{
		name: 'banner',
		aliases: ['banners', 'bnr', 'discordbanner', 'db'],
		category: 'diversao',
		description: 'Envia banners do Discord editados com seu texto.',
		usage: '[preview <página> | <número> <texto> | r <texto>]',
		example: '.banner 103 MEU SERVIDOR  |  .banner r ZAPFORGE  |  .banner preview 1',
		cooldown: 3000,
		slow: true,
		exec: async (ctx) => {
			const catalog = loadCatalog()

			if (!catalog.length) {
				return ctx.reply(aviso('nenhum banner disponível. Coloque seus GIFs/PNGs em assets/banners ou configure BANNER_DIR no .env.'))
			}

			const arg = (ctx.args[0] || '').toLowerCase().trim()

			/* ── preview grid ── */
			if (arg === 'preview' || arg === 'p') {
				const page = Math.max(0, (Number.parseInt(ctx.args[1], 10) || 1) - 1)
				return sendPreviewGrid(ctx, catalog, page)
			}

			/* ── aleatório ── */
			if (arg === 'r' || arg === 'random' || arg === 'aleatorio') {
				const item = catalog[Math.floor(Math.random() * catalog.length)]
				const customText = ctx.args.slice(1).join(' ').trim()
				await ctx.react('⏳')
				await sendBanner(ctx, item, customText)
				await ctx.replyTemp(
					cartao('🎨', customText ? 'Banner Customizado' : 'Banner Aleatório', [
						['id', `#${item.num}`],
						['tipo', item.ext.toUpperCase()],
						['tamanho', humanBytes(fs.statSync(item.fullPath).size)],
						customText ? ['texto', customText.slice(0, 30)] : null,
					].filter(Boolean)),
					15_000,
				).catch(() => {})
				return
			}

			/* ── envio por número ── */
			const numArg = Number.parseInt(arg, 10)
			if (!Number.isNaN(numArg) && numArg > 0) {
				const item = catalog.find((b) => b.num === numArg)
				if (!item) {
					return ctx.reply(aviso(`banner *#${numArg}* não encontrado.`, `use *.banner preview 1* para ver os banners.`))
				}
				const customText = ctx.args.slice(1).join(' ').trim()
				await ctx.react('⏳')
				await sendBanner(ctx, item, customText)
				await ctx.replyTemp(
					cartao('🎨', customText ? 'Banner Customizado' : 'Banner', [
						['id', `#${item.num}`],
						['tipo', item.ext.toUpperCase()],
						['tamanho', humanBytes(fs.statSync(item.fullPath).size)],
						customText ? ['texto', customText.slice(0, 30)] : null,
					].filter(Boolean)),
					15_000,
				).catch(() => {})
				return
			}

			/* ── menu de ajuda ── */
			const totalPages = Math.ceil(catalog.length / 6)
			await ctx.replyTemp(
				montar(
					titulo('🎨', 'Banners Discord', `${catalog.length} banners · ${totalPages} paginas`),
					[
						`▸ \`${ctx.prefix}banner preview <pagina>\` — ver banners (6 por vez)`,
						`▸ \`${ctx.prefix}banner <numero> <texto>\` — gerar com seu texto`,
						`▸ \`${ctx.prefix}banner r <texto>\` — aleatorio com texto`,
					].join('\n'),
					`_exemplo:_ \`${ctx.prefix}banner 1 MEU SERVIDOR\``,
				),
				30_000,
			)
		},
	},
]