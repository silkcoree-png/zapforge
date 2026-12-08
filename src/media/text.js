/**
 * Renderizacao de texto em imagem (usada por .attp e .brat).
 *
 * Feito com o filtro `drawtext` do FFmpeg. O texto vai por `textfile=` em vez
 * de `text=`, o que evita completamente o inferno de escape de `:`, `'` e `%`
 * dentro do grafo de filtros — o arquivo carrega o texto cru, com quebras de
 * linha reais.
 *
 * A fonte e resolvida entre os caminhos conhecidos de cada sistema; se nenhuma
 * existir (build de ffmpeg sem fontconfig e sem fontes no disco), o chamador
 * pode cair para um servico de imagem online.
 */

import fs from 'node:fs'
import path from 'node:path'
import { runFfmpeg } from './ffmpeg.js'
import { removeFiles, tempPath } from '../utils/helpers.js'

const FONT_CANDIDATES = {
	win32: [
		'C:/Windows/Fonts/arialbd.ttf',
		'C:/Windows/Fonts/arial.ttf',
		'C:/Windows/Fonts/impact.ttf',
		'C:/Windows/Fonts/seguisb.ttf',
		'C:/Windows/Fonts/verdanab.ttf',
	],
	linux: [
		'/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf',
		'/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf',
		'/usr/share/fonts/truetype/freefont/FreeSansBold.ttf',
		'/usr/share/fonts/TTF/DejaVuSans-Bold.ttf',
	],
	darwin: [
		'/System/Library/Fonts/Supplemental/Arial Bold.ttf',
		'/Library/Fonts/Arial Bold.ttf',
		'/System/Library/Fonts/Helvetica.ttc',
		'/System/Library/Fonts/Supplemental/Impact.ttf',
	],
}

/** Primeira fonte existente no sistema (ou o caminho definido em FONT_FILE). */
export function findFont() {
	if (process.env.FONT_FILE && fs.existsSync(process.env.FONT_FILE)) return process.env.FONT_FILE
	for (const candidate of FONT_CANDIDATES[process.platform] || []) {
		if (fs.existsSync(candidate)) return candidate
	}
	return null
}

const MONO_CANDIDATES = {
	win32: ['C:/Windows/Fonts/consolab.ttf', 'C:/Windows/Fonts/consola.ttf', 'C:/Windows/Fonts/lucon.ttf', 'C:/Windows/Fonts/cour.ttf'],
	linux: [
		'/usr/share/fonts/truetype/dejavu/DejaVuSansMono-Bold.ttf',
		'/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf',
		'/usr/share/fonts/truetype/liberation/LiberationMono-Bold.ttf',
	],
	darwin: ['/System/Library/Fonts/Menlo.ttc', '/System/Library/Fonts/SFNSMono.ttf', '/Library/Fonts/Courier New Bold.ttf'],
}

/** Fonte monoespacada (cara de terminal). Cai para a fonte normal se nao houver. */
export function findMonoFont() {
	if (process.env.FONT_MONO && fs.existsSync(process.env.FONT_MONO)) return process.env.FONT_MONO
	for (const candidate of MONO_CANDIDATES[process.platform] || []) {
		if (fs.existsSync(candidate)) return candidate
	}
	return findFont()
}

/** Quebra o texto em linhas de no maximo `maxChars` caracteres, sem cortar palavras. */
export function wrapText(text, maxChars) {
	const lines = []
	for (const paragraph of String(text).split('\n')) {
		let current = ''
		for (const word of paragraph.split(/\s+/).filter(Boolean)) {
			if (!current) current = word
			else if (`${current} ${word}`.length <= maxChars) current = `${current} ${word}`
			else {
				lines.push(current)
				current = word
			}
			while (current.length > maxChars) {
				lines.push(current.slice(0, maxChars))
				current = current.slice(maxChars)
			}
		}
		lines.push(current)
	}
	return lines.filter((line, index, all) => line.length || index < all.length - 1)
}

/** Escapa um caminho para uso dentro de um filtro do FFmpeg. */
const escapeFilterPath = (file) => path.resolve(file).replace(/\\/g, '/').replace(/:/g, '\\:').replace(/'/g, "\\'")

/**
 * @typedef {object} TextStyle
 * @property {number} [width]
 * @property {number} [height]
 * @property {string} [background] Cor de fundo (use "black@0" para transparente).
 * @property {string} [color] Cor do texto.
 * @property {number} [fontSize]
 * @property {string} [align] left | center | right
 * @property {number} [maxCharsPorLinha]
 */

/**
 * Desenha o texto em um PNG quadrado.
 *
 * @param {string} text
 * @param {TextStyle} [style]
 * @returns {Promise<string>} caminho do PNG gerado
 */
export async function renderTextImage(text, style = {}) {
	const font = findFont()
	if (!font) throw new Error('nenhuma fonte encontrada no sistema (defina FONT_FILE no .env)')

	const width = style.width ?? 512
	const height = style.height ?? 512
	const background = style.background ?? 'black@0'
	const color = style.color ?? 'white'
	const align = style.align ?? 'center'
	const maxChars = style.maxChars ?? Math.max(8, Math.floor(width / (style.fontSize ? style.fontSize * 0.52 : 26)))
	const fontSize = style.fontSize ?? Math.max(28, Math.min(96, Math.floor(width / Math.max(6, Math.sqrt(text.length)) / 0.62)))

	const lines = wrapText(text, maxChars)
	const textFile = tempPath('.txt', 'text')
	const output = tempPath('.png', 'text')
	fs.writeFileSync(textFile, lines.join('\n'), 'utf8')

	const x = align === 'center' ? '(w-text_w)/2' : align === 'right' ? 'w-text_w-20' : '20'
	const lineHeight = Math.round(fontSize * 1.18)
	const y = '(h-text_h)/2'

	const filter = [
		`drawtext=fontfile='${escapeFilterPath(font)}'`,
		`textfile='${escapeFilterPath(textFile)}'`,
		`fontcolor=${color}`,
		`fontsize=${fontSize}`,
		`line_spacing=${Math.max(0, lineHeight - fontSize)}`,
		`x=${x}`,
		`y=${y}`,
		'text_align=' + (align === 'center' ? 'C' : align === 'right' ? 'R' : 'L'),
	].join(':')

	try {
		await runFfmpeg([
			'-f', 'lavfi',
			'-i', `color=c=${background}:s=${width}x${height},format=rgba`,
			'-vf', filter,
			'-frames:v', '1',
			output,
		])
		return output
	} catch {
		// Alguns builds nao aceitam text_align/line_spacing: tenta um filtro minimo.
		await runFfmpeg([
			'-f', 'lavfi',
			'-i', `color=c=${background}:s=${width}x${height},format=rgba`,
			'-vf', `drawtext=fontfile='${escapeFilterPath(font)}':textfile='${escapeFilterPath(textFile)}':fontcolor=${color}:fontsize=${fontSize}:x=${x}:y=${y}`,
			'-frames:v', '1',
			output,
		])
		return output
	} finally {
		removeFiles(textFile)
	}
}

/** Estilos prontos usados pelos comandos. */
export const TEXT_STYLES = {
	attp: { background: 'black@0', color: 'white', align: 'center' },
	neon: { background: 'black@0', color: '0x22d3ee', align: 'center' },
	roxo: { background: 'black@0', color: '0xc084fc', align: 'center' },
	ouro: { background: 'black@0', color: '0xfbbf24', align: 'center' },
	fogo: { background: 'black@0', color: '0xf87171', align: 'center' },
	verde: { background: 'black@0', color: '0x34d399', align: 'center' },
	rosa: { background: 'black@0', color: '0xf472b6', align: 'center' },
	brat: { background: 'white', color: 'black', align: 'left', fontSize: 58 },
	bratdark: { background: '0x0b0b0f', color: 'white', align: 'left', fontSize: 58 },
	bratverde: { background: '0x8ace00', color: 'black', align: 'left', fontSize: 58 },
}
