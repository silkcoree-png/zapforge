/**
 * Logger e interface do terminal.
 *
 * Visual enxuto: hora discreta, icone colorido, tag alinhada em coluna fixa,
 * moldura com cantos arredondados, spinners animados e cartoes de conexao.
 *
 * Variaveis de ambiente opcionais:
 *   LOG_UNICODE=1  forca o visual unicode
 *   LOG_UNICODE=0  forca o visual ASCII
 */

import fs from 'node:fs'
import os from 'node:os'
import chalk from 'chalk'
import pino from 'pino'
import config from './config.js'

const LEVELS = { trace: 10, debug: 20, info: 30, warn: 40, error: 50, silent: 99 }
const activeLevel = LEVELS[config.logLevel] ?? LEVELS.info

// ── ajustes rapidos ─────────────────────────────────────────
const MOSTRAR_MS = false
const LARGURA_TAG = 6
const CINZA = '#6b7280'
const ROXO = '#8b5cf6'
const ROXO_CLARO = '#c4b5fd'
const CIANO = '#22d3ee'
const VERDE = '#34d399'

// ── suporte a unicode ───────────────────────────────────────

function suportaUnicode() {
	if (process.env.LOG_UNICODE === '1') return true
	if (process.env.LOG_UNICODE === '0') return false
	if (process.platform !== 'win32') return process.env.TERM !== 'linux'
	const winMajor = Number.parseInt(os.release().split('.')[0], 10) || 0
	if (winMajor >= 10) return true
	return Boolean(
		process.env.CI ||
			process.env.WT_SESSION ||
			process.env.TERMINUS_SUBLIME ||
			process.env.ConEmuTask === '{cmd::Cmder}' ||
			process.env.TERM_PROGRAM === 'vscode' ||
			process.env.TERM === 'xterm-256color' ||
			process.env.TERM === 'alacritty' ||
			process.env.TERMINAL_EMULATOR === 'JetBrains-JediTerm',
	)
}

export const UNICODE = suportaUnicode()

export const G = UNICODE
	? {
			info: '●',
			ok: '✓',
			warn: '▲',
			err: '✗',
			debug: '·',
			arrow: '▸',
			dot: '•',
			tl: '╭',
			tr: '╮',
			bl: '╰',
			br: '╯',
			h: '─',
			v: '│',
			barOn: '█',
			barOff: '░',
		}
	: {
			info: '*',
			ok: '+',
			warn: '!',
			err: 'x',
			debug: '.',
			arrow: '>',
			dot: '-',
			tl: '+',
			tr: '+',
			bl: '+',
			br: '+',
			h: '-',
			v: '|',
			barOn: '#',
			barOff: '-',
		}

// ── estilos por tag: [glifo, cor, rotulo opcional] ──────────
const TAGS = {
	info: ['info', '#60a5fa'],
	ok: ['ok', VERDE],
	warn: ['warn', '#fbbf24'],
	err: ['err', '#f87171', 'error'],
	debug: ['debug', CINZA],
	cmd: ['info', '#c084fc'],
	dl: ['info', CIANO],
	stk: ['info', '#f472b6'],
	wa: ['info', '#4ade80'],
	boot: ['info', '#a78bfa'],
	auth: ['info', '#fb923c'],
	setup: ['info', '#a78bfa'],
	doctor: ['info', '#2dd4bf'],
	test: ['info', '#38bdf8'],
	ffmpeg: ['info', '#86efac'],
}

// ── utilitarios de texto ────────────────────────────────────

const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]/g

const LARGOS = [
	[0x1100, 0x115f],
	[0x2e80, 0xa4cf],
	[0xac00, 0xd7a3],
	[0xf900, 0xfaff],
	[0xfe30, 0xfe6f],
	[0xff00, 0xff60],
	[0xffe0, 0xffe6],
	[0x1f300, 0x1f64f],
	[0x1f900, 0x1f9ff],
]

/** Largura visivel em colunas: ignora ANSI, marcas combinantes e conta emoji/CJK como 2. */
export function largura(text) {
	let total = 0
	for (const ch of String(text).replace(ANSI, '')) {
		const c = ch.codePointAt(0)
		if (c === 0x200d || (c >= 0xfe00 && c <= 0xfe0f) || (c >= 0x300 && c <= 0x36f)) continue
		total += LARGOS.some(([a, b]) => c >= a && c <= b) ? 2 : 1
	}
	return total
}

const pad2 = (n) => String(n).padStart(2, '0')

function clock() {
	const d = new Date()
	const base = `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`
	return MOSTRAR_MS ? `${base}.${String(d.getMilliseconds()).padStart(3, '0')}` : base
}

function paraTexto(message) {
	if (message instanceof Error) return message.stack || message.message
	return String(message)
}

// ── log ─────────────────────────────────────────────────────

function formatPrefix(tag, customGlyph) {
	const [glifo, cor, nome] = Object.hasOwn(TAGS, tag) ? TAGS[tag] : TAGS.info
	const rotulo = nome || String(tag)
	const icon = customGlyph || G[glifo]
	return `${chalk.hex(CINZA)(clock())}  ${chalk.hex(cor)(icon)} ${chalk.hex(cor).bold(rotulo.padEnd(LARGURA_TAG))}  `
}

let activeSpinner = null

function write(level, tag, message) {
	if (LEVELS[level] < activeLevel) return
	if (activeSpinner && process.stdout.isTTY) process.stdout.write('\r\u001b[2K')
	const prefixo = formatPrefix(tag)
	const recuo = ' '.repeat(largura(prefixo))
	const linhas = paraTexto(message)
		.split(/\r?\n/)
		.map((linha, i) => (i === 0 || !linha ? linha : recuo + linha))
	process.stdout.write(`${prefixo}${linhas.join('\n')}\n`)
	if (activeSpinner) activeSpinner()
}

export const log = {
	info: (message, tag = 'info') => write('info', tag, message),
	ok: (message) => write('info', 'ok', message),
	warn: (message) => write('warn', 'warn', message),
	error: (message) => write('error', 'err', message),
	debug: (message) => write('debug', 'debug', chalk.gray(message)),
}

/** Logger pino usado internamente pelo Baileys. */
export const baileysLogger = pino({
	level: config.debug ? 'debug' : 'silent',
	base: undefined,
	timestamp: false,
})

export const paint = chalk

// ── spinner animado ─────────────────────────────────────────

const SPINNER_FRAMES = UNICODE ? ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'] : ['|', '/', '-', '\\']

/**
 * Cria um spinner animado no terminal. Em terminais nao-TTY imprime apenas a
 * linha final ao concluir, sem poluir logs redirecionados.
 */
export function createSpinner(initialText, tag = 'boot') {
	let text = String(initialText || '')
	let frameIndex = 0
	let timer = null
	let active = true
	const isTTY = Boolean(process.stdout.isTTY)

	const render = () => {
		if (!active || !isTTY) return
		const frameChar = SPINNER_FRAMES[frameIndex % SPINNER_FRAMES.length]
		frameIndex++
		const prefixo = formatPrefix(tag, frameChar)
		process.stdout.write(`\r\u001b[2K${prefixo}${text}`)
	}

	if (isTTY) {
		activeSpinner = render
		render()
		timer = setInterval(render, 80)
		timer.unref?.()
	}

	const stopAndPrint = (level, finalTag, finalMsg) => {
		if (!active) return
		active = false
		if (activeSpinner === render) activeSpinner = null
		if (timer) clearInterval(timer)
		if (isTTY) process.stdout.write('\r\u001b[2K')
		write(level, finalTag, finalMsg ?? text)
	}

	return {
		update(nextText) {
			text = String(nextText)
			render()
		},
		succeed(msg) {
			stopAndPrint('info', 'ok', msg)
		},
		warn(msg) {
			stopAndPrint('warn', 'warn', msg)
		},
		fail(msg) {
			stopAndPrint('error', 'err', msg)
		},
		info(msg, nextTag = tag) {
			stopAndPrint('info', nextTag, msg)
		},
		stop() {
			if (!active) return
			active = false
			if (activeSpinner === render) activeSpinner = null
			if (timer) clearInterval(timer)
			if (isTTY) process.stdout.write('\r\u001b[2K')
		},
	}
}

/** Barra de progresso compacta com degrade. */
export function progressBar(current, total, width = 20) {
	const ratio = total > 0 ? Math.min(1, Math.max(0, current / total)) : 0
	const filled = Math.round(ratio * width)
	const empty = Math.max(0, width - filled)
	const bar = chalk.hex(ROXO)(G.barOn.repeat(filled)) + chalk.hex('#374151')(G.barOff.repeat(empty))
	const pct = `${Math.round(ratio * 100)}%`.padStart(4)
	return `${bar} ${chalk.hex(ROXO_CLARO)(pct)}`
}

// ── banner ──────────────────────────────────────────────────

const WORDMARK = [
	'███████╗ █████╗ ██████╗ ███████╗ ██████╗ ██████╗  ██████╗ ███████╗',
	'╚══███╔╝██╔══██╗██╔══██╗██╔════╝██╔═══██╗██╔══██╗██╔════╝ ██╔════╝',
	'  ███╔╝ ███████║██████╔╝█████╗  ██║   ██║██████╔╝██║  ███╗█████╗  ',
	' ███╔╝  ██╔══██║██╔═══╝ ██╔══╝  ██║   ██║██╔══██╗██║   ██║██╔══╝  ',
	'███████╗██║  ██║██║     ██║     ╚██████╔╝██║  ██║╚██████╔╝███████╗',
	'╚══════╝╚═╝  ╚═╝╚═╝     ╚═╝      ╚═════╝ ╚═╝  ╚═╝ ╚═════╝ ╚══════╝',
]

const hexParaRgb = (hex) => [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16))

/** Degrade horizontal caractere a caractere. */
export function degrade(texto, de, ate) {
	const a = hexParaRgb(de)
	const b = hexParaRgb(ate)
	const chars = [...texto]
	const passo = Math.max(1, chars.length - 1)
	return chars
		.map((ch, i) => {
			if (ch === ' ') return ch
			const [r, g, bl] = a.map((v, k) => Math.round(v + ((b[k] - v) * i) / passo))
			return chalk.rgb(r, g, bl)(ch)
		})
		.join('')
}

function versao() {
	try {
		return JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version || ''
	} catch {
		return ''
	}
}

/** Banner estatico exibido no boot/scripts. */
export function banner({ clear = false } = {}) {
	if (clear && process.stdout.isTTY) process.stdout.write('\u001b[2J\u001b[3J\u001b[H')
	const v = versao()
	const subtitulo = [
		chalk.hex('#06b6d4').bold(`ENGINE v${v || '1.0.0'}`),
		chalk.hex('#f8fafc').bold('ZapForge'),
		chalk.hex(CINZA)(`NODE ${process.version}`),
		chalk.hex('#10b981')('100% LOCAL'),
	].join(chalk.hex('#334155')('  │  '))
	const topo = UNICODE ? WORDMARK.map((linha) => `  ${degrade(linha, '#06b6d4', '#10b981')}`) : [`  ${chalk.hex('#06b6d4').bold('ZAPFORGE')}`]
	const linhaDiv = UNICODE ? `  ${degrade(G.h.repeat(68), '#06b6d4', '#1e293b')}` : ''
	process.stdout.write(`\n${topo.join('\n')}\n  ${subtitulo}\n${linhaDiv ? `${linhaDiv}\n` : ''}\n`)
}

/** Banner animado rapido (~220ms) para abertura interativa do bot. */
export async function animateBanner({ clear = false } = {}) {
	if (!process.stdout.isTTY || !UNICODE) return banner({ clear })
	if (clear) process.stdout.write('\u001b[2J\u001b[3J\u001b[H')
	const v = versao()
	const subtitulo = [
		chalk.hex('#06b6d4').bold(`ENGINE v${v || '1.0.0'}`),
		chalk.hex('#f8fafc').bold('ZapForge'),
		chalk.hex(CINZA)(`NODE ${process.version}`),
		chalk.hex('#10b981')('100% LOCAL'),
	].join(chalk.hex('#334155')('  │  '))
	process.stdout.write('\n')
	for (const linha of WORDMARK) {
		process.stdout.write(`  ${degrade(linha, '#06b6d4', '#10b981')}\n`)
		await new Promise((r) => setTimeout(r, 35))
	}
	process.stdout.write(`  ${subtitulo}\n`)
	process.stdout.write(`  ${degrade(G.h.repeat(68), '#06b6d4', '#1e293b')}\n\n`)
}

// ── frame e cartoes ─────────────────────────────────────────

const RE_ROTULO = /^(\p{L}[\p{L} ]{0,15}): (.+)$/u

function normalizaLinha(row) {
	if (Array.isArray(row)) return { rotulo: String(row[0] ?? ''), valor: String(row[1] ?? '') }
	const texto = String(row)
	const m = RE_ROTULO.exec(texto)
	return m ? { rotulo: m[1], valor: m[2] } : { rotulo: '', valor: texto }
}

/**
 * Moldura para blocos de status. Devolve a string pronta (nao imprime).
 */
export function frame(title, rows = [], { borderColor = ROXO, titleColor = ROXO_CLARO } = {}) {
	const borda = (t) => chalk.hex(borderColor)(t)
	const itens = rows.map(normalizaLinha)
	const colunaRotulo = Math.max(0, ...itens.map((i) => largura(i.rotulo)))
	const corpo = itens.map(({ rotulo, valor }) =>
		rotulo ? `${chalk.hex(CINZA)(rotulo)}${' '.repeat(colunaRotulo - largura(rotulo))}  ${valor}` : valor,
	)

	const nome = String(title)
	const larguraTitulo = largura(nome)
	const conteudo = Math.max(larguraTitulo + 2, ...corpo.map(largura))

	const topo = `${borda(`${G.tl}${G.h} `)}${chalk.hex(titleColor).bold(nome)}${borda(` ${G.h.repeat(conteudo - larguraTitulo - 1)}${G.tr}`)}`
	const linhas = corpo.map((c) => `${borda(G.v)} ${c}${' '.repeat(conteudo - largura(c))} ${borda(G.v)}`)
	const base = borda(`${G.bl}${G.h.repeat(conteudo + 2)}${G.br}`)
	return [topo, ...linhas, base].join('\n')
}

/** Cartao destacado para o codigo de pareamento do WhatsApp. */
export function bigCodeBox(code, steps = []) {
	const formatted = String(code || '').trim()
	const spaced = formatted.includes('-') ? formatted : formatted.length === 8 ? `${formatted.slice(0, 4)} - ${formatted.slice(4)}` : formatted
	const pill = chalk.bgHex('#7c3aed').white.bold(`   ${spaced}   `)
	const rows = ['', `  ${pill}`, '']
	for (let i = 0; i < steps.length; i++) {
		rows.push(`${chalk.hex(CIANO)(`${i + 1}.`)} ${chalk.white(steps[i])}`)
	}
	return frame('codigo de pareamento', rows, { borderColor: CIANO, titleColor: '#67e8f9' })
}

/** Painel exibido no terminal assim que o bot conecta ao WhatsApp. */
export function connectedDashboard({ name, number, mode, prefix, commands }) {
	const ramMb = Math.round(process.memoryUsage().rss / 1048576)
	const hostMemGb = Math.round(os.totalmem() / 1073741824)

	const leftBox = frame(
		'SESSAO & ENGINE',
		[
			['conta', `${chalk.white.bold(name || 'WhatsApp')} ${chalk.gray(`(${number})`)}`],
			['modo', mode === 'self' ? chalk.yellow('privado (so dono)') : chalk.hex('#10b981').bold('publico')],
			['prefixo', `${chalk.hex('#06b6d4').bold(prefix)}   ${chalk.gray(`·  ${commands} comandos ativos`)}`],
			['status', `${chalk.hex('#10b981')('● ONLINE')} ${chalk.gray('pronto para mensagens')}`],
		],
		{ borderColor: '#0891b2', titleColor: '#67e8f9' },
	).split('\n')

	const rightBox = frame(
		'SISTEMA & ATALHOS',
		[
			['memoria', `${chalk.white.bold(`${ramMb} MB`)} ${chalk.gray(`/ ${hostMemGb} GB host`)}`],
			['runtime', chalk.gray(`Node ${process.version} · ${process.platform}`)],
			['menu', chalk.gray(`mande ${chalk.white.bold(`${prefix}menu`)} no WhatsApp`)],
			['painel', chalk.gray(`mande ${chalk.white.bold(`${prefix}iniciar`)} para enquetes`)],
		],
		{ borderColor: '#10b981', titleColor: '#6ee7b7' },
	).split('\n')

	const leftW = Math.max(...leftBox.map(largura))
	const merged = leftBox.map((l, i) => `  ${l}${' '.repeat(Math.max(0, leftW - largura(l)))}   ${rightBox[i] || ''}`)
	const divider = `  ${degrade(G.h.repeat(Math.min(76, leftW + 38)), '#10b981', '#06b6d4')}`
	process.stdout.write(`\n${merged.join('\n')}\n${divider}\n  ${chalk.hex('#10b981').bold('[ ● ONLINE ]')}  ${chalk.gray('Escutando eventos em tempo real · Ctrl+C para encerrar')}\n\n`)
}

export default log
