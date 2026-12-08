#!/usr/bin/env node
/**
 * Painel interativo do ZapForge (chamado pelo ZapForge.bat).
 *
 * Navegacao por mouse (hover, clique, scroll), setas, teclas 1-9 e ESC para voltar.
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import readline from 'node:readline/promises'
import { spawn } from 'node:child_process'
import { stdin as input, stdout as output } from 'node:process'
import config from '../src/config.js'
import { animateBanner, banner, createSpinner, degrade, frame, G, largura, log, paint as chalk, progressBar, UNICODE } from '../src/logger.js'
import { flushAll, groupStore, settings, statsStore } from '../src/store.js'
import { humanBytes, humanUptime, sleep, sweepTemp } from '../src/utils/helpers.js'
import { commandCount, loadCommands } from '../src/core/registry.js'
import { pruneSignalSessions } from '../src/core/client.js'

const MOUSE_ON = '\u001b[?1003h\u001b[?1006h'
const MOUSE_OFF = '\u001b[?1003l\u001b[?1006l'
const HIDE = '\u001b[?25l'
const SHOW = '\u001b[?25h'
const PID_FILE = path.join(config.dataDir, 'bot.pid')
const BACKUPS_DIR = path.join(config.root, 'backups')

function restoreTerminal() {
	if (output.isTTY) output.write(MOUSE_OFF + SHOW)
	try {
		if (input.isTTY && typeof input.setRawMode === 'function') input.setRawMode(false)
	} catch {
		/* terminal ja fechou */
	}
}
process.on('exit', restoreTerminal)

const recuar = (texto) =>
	texto
		.split('\n')
		.map((l) => `  ${l}`)
		.join('\n')

function clockLabel() {
	const d = new Date()
	const hh = String(d.getHours()).padStart(2, '0')
	const mm = String(d.getMinutes()).padStart(2, '0')
	const ss = String(d.getSeconds()).padStart(2, '0')
	return `${hh}:${mm}:${ss}`
}

// ── estado da sessao, processo e disco ──

function readCreds() {
	try {
		return JSON.parse(fs.readFileSync(path.join(config.sessionDir, 'creds.json'), 'utf8'))
	} catch {
		return null
	}
}

function hasSession() {
	const creds = readCreds()
	return Boolean(creds?.registered || creds?.me?.id)
}

function sessionNumber() {
	const creds = readCreds()
	if (!creds?.me?.id) return null
	return String(creds.me.id).split('@')[0].split(':')[0]
}

function sessionLabel() {
	const creds = readCreds()
	if (!creds) return chalk.yellow('nao conectada')
	if (creds.me?.id) {
		const num = String(creds.me.id).split('@')[0].split(':')[0]
		return chalk.green(`conectada (${creds.me.name || num})`)
	}
	if (creds.registered) return chalk.green('registrada')
	return chalk.yellow('nao conectada')
}

/** Verifica via data/bot.pid se ha outra instancia viva e limpa lock orfao. */
function getRunningBot() {
	try {
		const data = JSON.parse(fs.readFileSync(PID_FILE, 'utf8'))
		const pid = Number(data?.pid)
		if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid) return null
		process.kill(pid, 0)
		return { pid, startedAt: data.startedAt || null }
	} catch (err) {
		if (err?.code === 'ESRCH') fs.rmSync(PID_FILE, { force: true })
		return null
	}
}

async function stopBotPid(pid) {
	try {
		process.kill(pid, 'SIGTERM')
	} catch {
		return false
	}
	for (let i = 0; i < 20; i++) {
		await sleep(120)
		try {
			process.kill(pid, 0)
		} catch {
			fs.rmSync(PID_FILE, { force: true })
			return true
		}
	}
	try {
		process.kill(pid, 'SIGKILL')
		fs.rmSync(PID_FILE, { force: true })
		return true
	} catch {
		return false
	}
}

function loadStats() {
	const messages = Number(statsStore.get('messages', 0) || 0)
	const stickers = Number(statsStore.get('stickers', 0) || 0)
	const soundStickers = Number(statsStore.get('soundStickers', 0) || 0)
	const cmds = statsStore.get('commands', {}) || {}
	const downs = statsStore.get('downloads', {}) || {}
	const perDay = statsStore.get('perDay', {}) || {}

	let totalCmds = 0
	for (const val of Object.values(cmds)) totalCmds += Number(val) || 0

	let totalDown = 0
	for (const val of Object.values(downs)) totalDown += Number(val) || 0

	const todayKey = new Date().toISOString().slice(0, 10)
	const todayCmds = Number(perDay[todayKey] || 0)
	const topEntry = Object.entries(cmds).sort((a, b) => b[1] - a[1])[0] || null

	return { messages, totalCmds, todayCmds, stickers, soundStickers, totalDown, topEntry, downs }
}

function countGroups() {
	const antilink = Object.keys(groupStore.get('antilink', {}) || {})
	const welcome = Object.keys(groupStore.get('welcome', {}) || {})
	return new Set([...antilink, ...welcome]).size
}

function folderSize(dir) {
	let total = 0
	try {
		for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
			const fp = path.join(dir, entry.name)
			try {
				if (entry.isFile()) total += fs.statSync(fp).size
				else if (entry.isDirectory()) total += folderSize(fp)
			} catch {
				/* ignora erro de leitura */
			}
		}
	} catch {
		/* pasta ausente */
	}
	return total
}

function diskUsage() {
	const sessao = folderSize(config.sessionDir)
	const dados = folderSize(config.dataDir)
	const temp = folderSize(config.tempDir)
	const backups = folderSize(BACKUPS_DIR)
	return { sessao, dados, temp, backups, total: sessao + dados + temp + backups }
}

// ── desenho do robo e tela ──

function renderRobot({ lookX = 0, lookY = 0, blink = false, tick = 0, mood = 'idle' } = {}) {
	const antennaTip =
		mood === 'happy'
			? chalk.hex('#34d399').bold('◉')
			: tick % 4 < 2
				? chalk.hex('#22d3ee').bold('◉')
				: chalk.hex('#a78bfa')('◎')
	const border = (t) => chalk.hex('#8b5cf6')(t)

	let eyeL = '●'
	let eyeR = '●'
	let mouth = '───'

	if (blink) {
		eyeL = '─'
		eyeR = '─'
	} else if (mood === 'happy') {
		eyeL = '^'
		eyeR = '^'
		mouth = ' ◡ '
	} else if (lookY < 0) {
		eyeL = '▀'
		eyeR = '▀'
	} else if (lookY > 0) {
		eyeL = '▄'
		eyeR = '▄'
	} else if (lookX < 0) {
		eyeL = '◐'
		eyeR = '◐'
	} else if (lookX > 0) {
		eyeL = '◑'
		eyeR = '◑'
	}

	const eyes = `${chalk.hex('#22d3ee').bold(eyeL)}   ${chalk.hex('#22d3ee').bold(eyeR)}`
	const mouthStyled = mood === 'happy' ? chalk.hex('#34d399').bold(mouth) : chalk.hex('#c4b5fd')(mouth)

	const antTop = lookX < 0 ? `   ${antennaTip}       ` : lookX > 0 ? `       ${antennaTip}   ` : `     ${antennaTip}     `
	const antStalk =
		lookX < 0 ? `    ${border('╲')}      ` : lookX > 0 ? `      ${border('╱')}    ` : `     ${border('│')}     `

	const head = [
		antTop,
		antStalk,
		border('╭─────────╮'),
		`${border('│')}  ${eyes}  ${border('│')}`,
		`${border('╰───')}${mouthStyled}${border('───╯')}`,
	]

	const xPad = ' '.repeat(lookX < 0 ? 0 : lookX > 0 ? 6 : 3)
	const xTail = ' '.repeat(lookX < 0 ? 6 : lookX > 0 ? 0 : 3)
	const shifted = head.map((line) => `${xPad}${line}${xTail}`)
	const emptyRow = '                 '

	if (lookY > 0) return [emptyRow, ...shifted]
	return [...shifted, emptyRow]
}

async function playBootAnimation() {
	await animateBanner({ clear: true })
	if (!output.isTTY) return
	const steps = ['carregando config', 'montando painel', 'checando sessao']
	for (let i = 0; i < steps.length; i++) {
		output.write(`\r\u001b[2K  ${progressBar(i + 1, steps.length, 22)}  ${chalk.gray(steps[i])}`)
		await sleep(65)
	}
	output.write('\r\u001b[2K')
}

function runNodeScript(args, extraEnv = {}) {
	restoreTerminal()
	return new Promise((resolve) => {
		const child = spawn(process.execPath, args, {
			cwd: config.root,
			stdio: 'inherit',
			env: { ...process.env, ...extraEnv },
		})
		child.on('exit', (code) => resolve(code ?? 0))
	})
}

async function pauseReturn() {
	if (!input.isTTY) return
	const rl = readline.createInterface({ input, output })
	try {
		await rl.question(chalk.gray('\n  Enter para voltar ao painel...'))
	} finally {
		rl.close()
	}
}

function degradeWave(text, hexA, hexB, shift = 0) {
	const parse = (h) => [1, 3, 5].map((i) => Number.parseInt(h.slice(i, i + 2), 16))
	const a = parse(hexA)
	const b = parse(hexB)
	const chars = [...text]
	const len = Math.max(1, chars.length)
	return chars
		.map((ch, i) => {
			if (ch === ' ') return ch
			const t = 0.5 - 0.5 * Math.cos(((i + shift) / len) * Math.PI * 2)
			const [r, g, bl] = a.map((v, k) => Math.round(v + (b[k] - v) * t))
			return chalk.rgb(r, g, bl)(ch)
		})
		.join('')
}

const WORDMARK = [
	'███████╗ █████╗ ██████╗ ███████╗ ██████╗ ██████╗  ██████╗ ███████╗',
	'╚══███╔╝██╔══██╗██╔══██╗██╔════╝██╔═══██╗██╔══██╗██╔════╝ ██╔════╝',
	'  ███╔╝ ███████║██████╔╝█████╗  ██║   ██║██████╔╝██║  ███╗█████╗  ',
	' ███╔╝  ██╔══██║██╔═══╝ ██╔══╝  ██║   ██║██╔══██╗██║   ██║██╔══╝  ',
	'███████╗██║  ██║██║     ██║     ╚██████╔╝██║  ██║╚██████╔╝███████╗',
	'╚══════╝╚═╝  ╚═╝╚═╝     ╚═╝      ╚═════╝ ╚═╝  ╚═╝ ╚═════╝ ╚══════╝',
]

function padRightVisible(str, width) {
	const vis = largura(str)
	return vis >= width ? str : str + ' '.repeat(width - vis)
}

function fixedBox(title, rows, totalWidth, { borderColor = '#8b5cf6', titleColor = '#c4b5fd' } = {}) {
	const inner = Math.max(20, totalWidth - 4)
	const border = (t) => chalk.hex(borderColor)(t)
	const items = rows.map((r) => (Array.isArray(r) ? { k: String(r[0] ?? ''), v: String(r[1] ?? '') } : { k: '', v: String(r ?? '') }))
	const kWidth = Math.max(0, ...items.map((i) => largura(i.k)))

	const titleStr = ` ${title} `
	const topFill = Math.max(1, totalWidth - 3 - largura(titleStr))
	const top = `${border('╭─')}${chalk.hex(titleColor).bold(titleStr)}${border(`${'─'.repeat(topFill)}╮`)}`
	const bottom = border(`╰${'─'.repeat(totalWidth - 2)}╯`)

	const body = items.map(({ k, v }) => {
		const line = k ? `${chalk.gray(padRightVisible(k, kWidth))}  ${v}` : v
		return `${border('│')} ${padRightVisible(line, inner)} ${border('│')}`
	})
	return [top, ...body, bottom]
}

async function selectOption(title, subtitleRows, options, { allowBack = false, rightCard = null } = {}) {
	if (!input.isTTY || !output.isTTY || typeof input.setRawMode !== 'function' || !UNICODE) {
		const rl = readline.createInterface({ input, output })
		try {
			if (subtitleRows?.length) output.write(`${recuar(frame('resumo', subtitleRows))}\n\n`)
			const box = frame(
				title,
				options.map((o, i) => [chalk.white.bold(String(i + 1)), `${chalk.white(o.label)} ${chalk.gray(o.hint)}`]),
			)
			output.write(`${recuar(box)}\n\n`)
			const ans = (await rl.question(`  ${chalk.hex('#22d3ee')(G.arrow)} escolha [1]${allowBack ? ' (0 = voltar)' : ''}: `)).trim()
			if (allowBack && (ans === '0' || /^voltar$/i.test(ans))) return 'back'
			const idx = Number.parseInt(ans, 10) - 1
			return options[idx >= 0 && idx < options.length ? idx : 0].value
		} finally {
			rl.close()
		}
	}

	let selected = 0
	let tick = 0
	let lookX = 0
	let lookY = 0
	let mood = 'idle'
	let optionStartLine = 0

	const buildScreen = () => {
		const cols = output.columns || 90
		const panelW = Math.min(Math.max(cols - 6, 68), 88)

		const running = getRunningBot()
		const statusPill = running
			? `${chalk.hex('#f59e0b')('●')} ${chalk.hex('#f59e0b').bold(`ONLINE (PID ${running.pid})`)}`
			: hasSession()
				? `${chalk.hex('#10b981')('●')} ${chalk.hex('#10b981').bold('PRONTO')}`
				: `${chalk.hex('#64748b')('○')} ${chalk.hex('#94a3b8')('OFFLINE')}`

		const pulseFrames = ['▁▃▅▇▅▃', '▃▅▇▅▃▁', '▅▇▅▃▁▃', '▇▅▃▁▃▅', '▅▃▁▃▅▇', '▃▁▃▅▇▅']
		const pulse = chalk.hex('#06b6d4')(pulseFrames[tick % pulseFrames.length])

		const totalMem = os.totalmem()
		const usedPct = Math.round(((totalMem - os.freemem()) / totalMem) * 100)
		const ramFill = Math.round((usedPct / 100) * 10)
		const ramBar = `${chalk.hex('#06b6d4')('━'.repeat(ramFill))}${chalk.hex('#1e293b')('─'.repeat(10 - ramFill))} ${chalk.hex('#94a3b8')(`${usedPct}% RAM`)}`

		const topLines = []
		if (panelW >= 74) {
			for (const w of WORDMARK) topLines.push(`  ${degrade(w, '#06b6d4', '#10b981')}`)
		} else {
			topLines.push(`  ${degrade('ZAPFORGE // DASHBOARD', '#06b6d4', '#10b981')}`)
		}
		topLines.push(
			`  ${statusPill}  ${chalk.hex('#334155')('│')}  ${chalk.white(clockLabel())}  ${pulse}  ${chalk.hex('#334155')('│')}  ${ramBar}  ${chalk.hex('#334155')('│')}  ${chalk.hex('#67e8f9').bold('ZapForge')}`,
		)

		// Cards lado a lado se houver espaco, ou um card unico.
		const cardLines = []
		if (subtitleRows?.length) {
			if (rightCard?.rows?.length && panelW >= 74) {
				const half = Math.floor((panelW - 2) / 2)
				const leftW = half
				const rightW = panelW - 2 - half
				const maxRows = Math.max(subtitleRows.length, rightCard.rows.length)
				const padRows = (arr) => [...arr, ...Array(Math.max(0, maxRows - arr.length)).fill(['', ''])]
				const c1 = fixedBox('CONEXAO & BOT', padRows(subtitleRows), leftW, { borderColor: '#1e293b', titleColor: '#06b6d4' })
				const c2 = fixedBox(rightCard.title.toUpperCase(), padRows(rightCard.rows), rightW, { borderColor: '#1e293b', titleColor: '#10b981' })
				for (let i = 0; i < c1.length; i++) cardLines.push(`  ${c1[i]}  ${c2[i]}`)
			} else {
				const c1 = fixedBox('RESUMO', subtitleRows.slice(0, 4), panelW, { borderColor: '#1e293b', titleColor: '#06b6d4' })
				for (const l of c1) cardLines.push(`  ${l}`)
			}
		}

		const labelCol = Math.max(22, ...options.map((o) => largura(o.label) + 2))
		const menuRows = options.map((opt, idx) => {
			const active = idx === selected
			const bar = active ? chalk.hex('#06b6d4').bold('▌') : ' '
			const keyNum = idx === 9 ? '0' : String(idx + 1)
			const num = active ? chalk.bgHex('#06b6d4').black.bold(` ${keyNum} `) : chalk.hex('#64748b')(`[${keyNum}]`)
			const labelText = padRightVisible(opt.label, labelCol)
			const label = active ? chalk.white.bold(labelText) : chalk.hex('#cbd5e1')(labelText)
			const hint = active ? chalk.hex('#67e8f9')(opt.hint || '') : chalk.hex('#64748b')(opt.hint || '')
			return `${bar} ${num}  ${label}${hint}`
		})
		const backTip = allowBack ? `  ·  ${chalk.white('ESC/←')} voltar` : ''
		const keyRange = options.length === 10 ? '1-9, 0' : `1-${options.length}`
		menuRows.push(chalk.hex('#64748b')(`setas ${chalk.white('↑/↓')} + ${chalk.white('Enter')}  ·  tecla ${chalk.white(keyRange)}  ·  mouse${backTip}`))

		const box = fixedBox(title.toUpperCase(), menuRows, panelW, { borderColor: '#0891b2', titleColor: '#67e8f9' }).map((l) => `  ${l}`)

		const between = cardLines.length ? [...cardLines] : []
		optionStartLine = topLines.length + between.length + 1

		return [...topLines, ...between, ...box]
	}

	const render = () => {
		const screen = buildScreen()
		let buf = '\u001b[1;1H'
		for (const line of screen) buf += `${line}\u001b[K\n`
		buf += '\u001b[J'
		output.write(buf)
	}

	output.write('\u001b[2J\u001b[3J\u001b[1;1H' + HIDE + MOUSE_ON)
	render()

	return new Promise((resolve) => {
		const wasRaw = input.isRaw
		input.setRawMode(true)
		input.resume()
		input.setEncoding('utf8')

		const animTimer = setInterval(() => {
			tick++
			render()
		}, 1000)
		animTimer.unref?.()

		const done = (val) => {
			clearInterval(animTimer)
			input.removeListener('data', onData)
			output.write(MOUSE_OFF + SHOW)
			input.setRawMode(Boolean(wasRaw))
			input.pause()
			output.write('\n')
			resolve(val)
		}

		const mapRowToOption = (termRow) => {
			const idx = termRow - 1 - optionStartLine
			return idx >= 0 && idx < options.length ? idx : -1
		}

		const onData = (chunk) => {
			if (chunk === '\u0003') {
				clearInterval(animTimer)
				restoreTerminal()
				process.exit(0)
			}

			const packets = [...chunk.matchAll(/\u001b\[<(\d+);(\d+);(\d+)([Mm])/g)]
			if (packets.length) {
				let clicked = false
				for (const m of packets) {
					const btn = Number.parseInt(m[1], 10)
					const col = Number.parseInt(m[2], 10)
					const row = Number.parseInt(m[3], 10)
					const kind = m[4]

					if (btn === 64) {
						selected = (selected - 1 + options.length) % options.length
						lookY = -1
						lookX = 0
						continue
					}
					if (btn === 65) {
						selected = (selected + 1) % options.length
						lookY = 1
						lookX = 0
						continue
					}

					lookX = col < 10 ? -1 : col > 19 ? 1 : 0
					const hovered = mapRowToOption(row)
					if (hovered !== -1) {
						lookY = hovered < selected ? -1 : hovered > selected ? 1 : 0
						selected = hovered
						if (btn === 0 && kind === 'M') clicked = true
					} else {
						lookY = row < 4 ? -1 : row > 8 ? 1 : 0
					}
				}
				if (clicked) {
					mood = 'happy'
					render()
					return setTimeout(() => done(options[selected].value), 90)
				}
				return render()
			}

			if (allowBack && (chunk === '\u001b' || chunk === '\u007f' || chunk === '\b' || chunk === '\u001b[D' || chunk === '0')) {
				return done('back')
			}
			if (chunk === '\r' || chunk === '\n') {
				mood = 'happy'
				render()
				return setTimeout(() => done(options[selected].value), 95)
			}
			if (chunk === '\u001b[A' || chunk === 'k' || chunk === 'K') {
				selected = (selected - 1 + options.length) % options.length
				lookY = -1
				lookX = 0
				return render()
			}
			if (chunk === '\u001b[B' || chunk === 'j' || chunk === 'J') {
				selected = (selected + 1) % options.length
				lookY = 1
				lookX = 0
				return render()
			}

			if (chunk === '0' && !allowBack && options.length === 10) {
				selected = 9
				mood = 'happy'
				render()
				return setTimeout(() => done(options[9].value), 95)
			}
			const n = Number.parseInt(chunk, 10)
			if (n >= 1 && n <= Math.min(9, options.length)) {
				selected = n - 1
				mood = 'happy'
				render()
				return setTimeout(() => done(options[selected].value), 95)
			}
		}

		input.on('data', onData)
	})
}

// ── submenus e acoes ──

async function startBotFlow() {
	const running = getRunningBot()
	if (running) {
		if (output.isTTY) output.write('\u001b[2J\u001b[H\n')
		const action = await selectOption(
			'bot ja esta rodando',
			[
				['pid', chalk.yellow(String(running.pid))],
				['desde', running.startedAt ? chalk.gray(humanUptime(Date.now() - running.startedAt)) : chalk.gray('-')],
			],
			[
				{ value: 'replace', label: 'Encerrar instancia anterior e abrir aqui', hint: '(evita conflito)' },
				{ value: 'force', label: 'Abrir mesmo assim', hint: '(pode desconectar a outra)' },
				{ value: 'back', label: '← Voltar', hint: '(painel)' },
			],
			{ allowBack: true },
		)
		if (action === 'back') return
		if (action === 'replace') await stopBotPid(running.pid)
	}

	while (true) {
		const code = await runNodeScript(['src/index.js'], { ZF_SUPERVISED: '1' })
		if (code === 42) {
			log.info('reiniciando bot...', 'boot')
			await sleep(500)
			continue
		}
		if (code === 0) {
			log.info('voltando ao painel...', 'boot')
			await sleep(450)
			return
		}
		await pauseReturn()
		return
	}
}

async function quickSettings() {
	while (true) {
		if (output.isTTY) output.write('\u001b[2J\u001b[H\n')
		const prefix = settings.get('prefix', config.prefixes[0])
		const mode = settings.get('mode', config.selfMode ? 'self' : 'public')
		const autoDel = settings.get('autoDelete', true)
		const pack = settings.get('stickerPack', config.media.stickerPack)
		const author = settings.get('stickerAuthor', config.media.stickerAuthor)
		const noPrefix = settings.get('ownerNoPrefix', config.ownerNoPrefix)
		const soundMax = settings.get('soundMaxSeconds', config.media.soundMaxSeconds)
		const aiRepair = settings.get('aiAutoRepair', config.ai.autoRepair)
		const hasAiKey = Boolean(config.ai.enabled && config.ai.apiKey)

		const summary = [
			['prefixo', `${chalk.cyan.bold(prefix)}  ${noPrefix ? chalk.gray('(dono sem prefixo)') : ''}`],
			['modo', mode === 'self' ? chalk.yellow('privado (so o dono)') : chalk.green('publico')],
			['auto-del', autoDel ? chalk.green('ligado') : chalk.gray('desligado')],
			['figurinha', chalk.white(`${pack} · ${author} (som ate ${soundMax}s)`)],
		]
		if (hasAiKey) summary.push(['auto-reparo', aiRepair ? chalk.green('ligado') : chalk.gray('desligado')])

		const opts = [
			{ value: 'prefix', label: 'Trocar prefixo', hint: `(atual: ${prefix})` },
			{ value: 'mode', label: 'Alternar modo', hint: mode === 'self' ? '(mudar pra publico)' : '(mudar pra privado)' },
			{ value: 'autodel', label: 'Alternar auto-delete', hint: autoDel ? '(desligar)' : '(ligar)' },
			{ value: 'noprefix', label: 'Dono sem prefixo', hint: noPrefix ? '(desligar)' : '(ligar)' },
			{ value: 'soundmax', label: 'Teto figurinha com som', hint: `(atual: ${soundMax}s → 10/20/35/50)` },
			{ value: 'pack', label: 'Editar pack e autor', hint: '(EXIF das figurinhas)' },
		]
		if (hasAiKey) {
			opts.push({ value: 'airepair', label: 'Alternar auto-reparo IA', hint: aiRepair ? '(desligar)' : '(ligar)' })
		}
		opts.push({ value: 'back', label: '← Voltar', hint: '(menu principal)' })

		const choice = await selectOption('configuracoes', summary, opts, { allowBack: true })
		if (choice === 'back') return

		if (choice === 'mode') {
			settings.set('mode', mode === 'self' ? 'public' : 'self')
			flushAll()
			continue
		}
		if (choice === 'autodel') {
			settings.set('autoDelete', !autoDel)
			flushAll()
			continue
		}
		if (choice === 'noprefix') {
			settings.set('ownerNoPrefix', !noPrefix)
			flushAll()
			continue
		}
		if (choice === 'soundmax') {
			const steps = [10, 20, 35, 50]
			const next = steps.find((s) => s > soundMax) || steps[0]
			settings.set('soundMaxSeconds', next)
			flushAll()
			continue
		}
		if (choice === 'airepair') {
			settings.set('aiAutoRepair', !aiRepair)
			flushAll()
			continue
		}

		const rl = readline.createInterface({ input, output })
		try {
			if (choice === 'prefix') {
				const ans = (await rl.question(`  ${chalk.hex('#22d3ee')(G.arrow)} novo prefixo (max 3 chars, Enter cancela): `)).trim()
				if (ans && ans.length <= 3) {
					settings.set('prefix', ans)
					flushAll()
				}
			} else if (choice === 'pack') {
				const p = (await rl.question(`  ${chalk.hex('#22d3ee')(G.arrow)} nome do pack [${pack}] (Enter mantem): `)).trim()
				const a = (await rl.question(`  ${chalk.hex('#22d3ee')(G.arrow)} autor [${author}] (Enter mantem): `)).trim()
				if (p) settings.set('stickerPack', p)
				if (a) settings.set('stickerAuthor', a)
				flushAll()
			}
		} finally {
			rl.close()
		}
	}
}

function createSessionSnapshot(prefixName = 'session') {
	fs.mkdirSync(BACKUPS_DIR, { recursive: true })
	const agora = new Date()
	const stamp = `${agora.getFullYear()}${String(agora.getMonth() + 1).padStart(2, '0')}${String(agora.getDate()).padStart(2, '0')}_${String(agora.getHours()).padStart(2, '0')}${String(agora.getMinutes()).padStart(2, '0')}${String(agora.getSeconds()).padStart(2, '0')}`
	const name = `${prefixName}_${stamp}`
	const dest = path.join(BACKUPS_DIR, name)
	fs.mkdirSync(dest, { recursive: true })

	let count = 0
	for (const file of fs.readdirSync(config.sessionDir)) {
		const src = path.join(config.sessionDir, file)
		try {
			if (fs.statSync(src).isFile()) {
				fs.copyFileSync(src, path.join(dest, file))
				count++
			}
		} catch {
			/* ignora arquivo bloqueado */
		}
	}
	return { name, dest, count }
}

function listBackups() {
	if (!fs.existsSync(BACKUPS_DIR)) return []
	return fs
		.readdirSync(BACKUPS_DIR, { withFileTypes: true })
		.filter((d) => d.isDirectory() && /^(session|pre_restore)_/.test(d.name))
		.sort((a, b) => b.name.localeCompare(a.name))
		.map((d) => ({
			name: d.name,
			label: d.name.replace(/^(session|pre_restore)_/, '').replace('_', ' '),
			tag: d.name.startsWith('pre_restore_') ? 'auto' : 'manual',
			bytes: folderSize(path.join(BACKUPS_DIR, d.name)),
		}))
}

async function sessionMenu() {
	while (true) {
		if (output.isTTY) output.write('\u001b[2J\u001b[H\n')
		const backups = listBackups()
		const running = getRunningBot()

		const summary = [
			['sessao', sessionLabel()],
			['numero', sessionNumber() ? chalk.white(sessionNumber()) : chalk.gray('-')],
			['backups', chalk.white(`${backups.length} salvo(s)`)],
			['processo', running ? chalk.yellow(`rodando (PID ${running.pid})`) : chalk.gray('parado')],
		]

		const choice = await selectOption(
			'sessao e backups',
			summary,
			[
				{ value: 'login', label: 'Conectar / Parear Conta', hint: '(QR Code ou codigo no numero)' },
				{ value: 'resetsig', label: 'Renovar Chaves Signal', hint: '(corrige bot mudo sem deslogar)' },
				{ value: 'backup', label: 'Criar Backup Agora', hint: '(salva creds atuais em backups/)' },
				{ value: 'restore', label: 'Restaurar Backup', hint: `(${backups.length} disponiveis)` },
				{ value: 'prune', label: 'Limpar Backups Antigos', hint: '(mantem os 3 mais recentes)' },
				{ value: 'logout', label: 'Desconectar Sessao', hint: '(apaga o login salvo)' },
				{ value: 'back', label: '← Voltar', hint: '(menu principal)' },
			],
			{ allowBack: true },
		)

		if (choice === 'back') return

		if (choice === 'login') {
			if (running) {
				log.warn(`bot rodando (PID ${running.pid}) — encerrando antes do pareamento...`, 'auth')
				await stopBotPid(running.pid)
			}
			await runNodeScript(['src/index.js', '--login'])
			await pauseReturn()
		} else if (choice === 'resetsig') {
			if (!hasSession()) {
				log.warn('nenhuma sessao conectada', 'auth')
				await pauseReturn()
				continue
			}
			if (running) {
				log.info(`fechando bot (PID ${running.pid}) antes de limpar chaves...`, 'auth')
				await stopBotPid(running.pid)
			}
			const removed = pruneSignalSessions()
			log.ok(`chaves Signal renovadas (${removed} arquivo(s) antigo(s) limpo(s)) — login mantido.`)
			await pauseReturn()
		} else if (choice === 'backup') {
			if (!hasSession()) {
				log.warn('nenhuma sessao conectada para salvar', 'backup')
				await pauseReturn()
				continue
			}
			const spin = createSpinner('salvando backup da sessao...', 'backup')
			const snap = createSessionSnapshot('session')
			spin.succeed(`backup criado: ${snap.count} arquivo(s) em backups/${snap.name}`)
			await pauseReturn()
		} else if (choice === 'restore') {
			if (!backups.length) {
				log.warn('nenhum backup encontrado em backups/', 'backup')
				await pauseReturn()
				continue
			}
			if (output.isTTY) output.write('\u001b[2J\u001b[H\n')
			const opts = [
				...backups.slice(0, 8).map((b) => ({
					value: b.name,
					label: `${b.label} [${b.tag}]`,
					hint: `(${humanBytes(b.bytes)})`,
				})),
				{ value: 'back', label: '← Cancelar', hint: '' },
			]
			const picked = await selectOption('escolher backup', [['aviso', chalk.yellow('crio um snapshot automatico antes de restaurar')]], opts, {
				allowBack: true,
			})
			if (picked === 'back') continue

			if (running) await stopBotPid(running.pid)
			const spin = createSpinner('restaurando sessao...', 'backup')
			if (hasSession()) createSessionSnapshot('pre_restore')

			fs.rmSync(config.sessionDir, { recursive: true, force: true })
			fs.mkdirSync(config.sessionDir, { recursive: true })

			const srcDir = path.join(BACKUPS_DIR, picked)
			let count = 0
			for (const file of fs.readdirSync(srcDir)) {
				try {
					fs.copyFileSync(path.join(srcDir, file), path.join(config.sessionDir, file))
					count++
				} catch {
					/* ignora */
				}
			}
			spin.succeed(`sessao restaurada: ${count} arquivo(s) de ${picked}`)
			await pauseReturn()
		} else if (choice === 'prune') {
			if (backups.length <= 3) {
				log.info('ja existem 3 ou menos backups — nada removido', 'backup')
				await pauseReturn()
				continue
			}
			const toRemove = backups.slice(3)
			let freed = 0
			for (const b of toRemove) {
				freed += b.bytes
				fs.rmSync(path.join(BACKUPS_DIR, b.name), { recursive: true, force: true })
			}
			log.ok(`removido(s) ${toRemove.length} backup(s) antigo(s) (${humanBytes(freed)})`)
			await pauseReturn()
		} else if (choice === 'logout') {
			if (!hasSession()) {
				log.info('nao ha sessao ativa para desconectar', 'auth')
				await pauseReturn()
				continue
			}
			if (output.isTTY) output.write('\u001b[2J\u001b[H\n')
			const confirm = await selectOption(
				'desconectar sessao?',
				[['aviso', chalk.yellow('apaga os arquivos de login em session/')]],
				[
					{ value: 'back', label: '← Cancelar', hint: '(manter conectado)' },
					{ value: 'yes', label: 'Sim, desconectar', hint: '(apagar agora)' },
				],
				{ allowBack: true },
			)
			if (confirm === 'yes') {
				if (running) {
					log.info(`fechando bot (PID ${running.pid})...`, 'auth')
					await stopBotPid(running.pid)
				}
				await runNodeScript(['src/index.js', '--logout'])
				await pauseReturn()
			}
		}
	}
}

async function viewStats() {
	if (output.isTTY) output.write('\u001b[2J\u001b[H\n')
	const st = loadStats()
	const du = diskUsage()
	const grupos = countGroups()
	const numero = sessionNumber()
	const running = getRunningBot()

	const downsText = Object.entries(st.downs)
		.sort((a, b) => b[1] - a[1])
		.map(([k, v]) => `${k}:${v}`)
		.join(' · ')

	const usoBox = frame(
		'estatisticas de uso',
		[
			['mensagens', chalk.white.bold(String(st.messages))],
			['comandos', `${chalk.cyan.bold(String(st.totalCmds))}  ${chalk.gray(`(${st.todayCmds} hoje)`)}`],
			['figurinhas', `${chalk.hex('#a78bfa').bold(String(st.stickers))}  ${chalk.gray(`(${st.soundStickers} com som)`)}`],
			['downloads', `${chalk.hex('#34d399').bold(String(st.totalDown))}${downsText ? `  ${chalk.gray(`(${downsText})`)}` : ''}`],
			['mais usado', st.topEntry ? chalk.white(`.${st.topEntry[0]} (${st.topEntry[1]}x)`) : chalk.gray('-')],
			['grupos cfg', chalk.white(String(grupos))],
		],
		{ borderColor: '#8b5cf6', titleColor: '#c4b5fd' },
	)

	const discoBox = frame(
		'sistema e disco',
		[
			['sessao', numero ? `${chalk.green(numero)}  ${chalk.gray(`(${humanBytes(du.sessao)})`)}` : chalk.yellow('nao conectada')],
			['processo', running ? chalk.yellow(`ativo (PID ${running.pid})`) : chalk.gray('parado')],
			['dados/temp', chalk.gray(`data ${humanBytes(du.dados)} · temp ${humanBytes(du.temp)} · bkp ${humanBytes(du.backups)}`)],
			['total disco', chalk.white.bold(humanBytes(du.total))],
			['ambiente', chalk.gray(`node ${process.version} · ${process.platform} ${process.arch} · uptime ${humanUptime(os.uptime() * 1000)}`)],
		],
		{ borderColor: '#22d3ee', titleColor: '#67e8f9' },
	)

	output.write(`${recuar(usoBox)}\n\n${recuar(discoBox)}\n`)
	await pauseReturn()
}

async function cleanCache() {
	const spin = createSpinner('limpando temporarios e cache...', 'boot')
	await sleep(150)

	const removedTemp = sweepTemp(0)
	let removedCache = 0
	let freedBytes = 0

	const cacheDir = path.join(config.dataDir, 'cache')
	if (fs.existsSync(cacheDir)) {
		for (const file of fs.readdirSync(cacheDir)) {
			const full = path.join(cacheDir, file)
			try {
				const st = fs.statSync(full)
				if (st.isFile()) {
					freedBytes += st.size
					fs.unlinkSync(full)
					removedCache++
				}
			} catch {
				/* bloqueado */
			}
		}
	}

	const thumbDir = path.join(config.dataDir, 'thumbs')
	let removedThumbs = 0
	if (fs.existsSync(thumbDir)) {
		for (const file of fs.readdirSync(thumbDir)) {
			const full = path.join(thumbDir, file)
			try {
				const st = fs.statSync(full)
				if (st.isFile() && Date.now() - st.mtimeMs > 3 * 24 * 3600_000) {
					freedBytes += st.size
					fs.unlinkSync(full)
					removedThumbs++
				}
			} catch {
				/* bloqueado */
			}
		}
	}

	const parts = [`${removedTemp} temp(s)`, `${removedCache} cache(s)`]
	if (removedThumbs) parts.push(`${removedThumbs} thumb(s)`)
	spin.succeed(`limpeza feita: ${parts.join(', ')} (${humanBytes(freedBytes)} liberados)`)
	await pauseReturn()
}

async function runDiagnostics() {
	banner({ clear: true })
	await runNodeScript(['scripts/doctor.js', '--no-banner'])
	output.write('\n')
	await runNodeScript(['scripts/selftest.js', '--no-banner'])
	await pauseReturn()
}

async function viewCredits() {
	if (output.isTTY) output.write('\u001b[2J\u001b[3J\u001b[H\n')
	const artPath = path.join(config.root, 'assets', 'credits_art.json')
	let artLines = []
	try {
		artLines = JSON.parse(fs.readFileSync(artPath, 'utf8'))
	} catch {
		artLines = ['  [ imagem nao encontrada em assets/credits_art.json ]']
	}

	const infoBox = frame(
		'CREDITOS // BY SILKCORE_',
		[
			['marca', chalk.hex('#67e8f9').bold('ZapForge')],
			['projeto', chalk.white.bold('ZapForge Engine')],
			['versao', chalk.hex('#10b981')(`v${JSON.parse(fs.readFileSync(path.join(config.root, 'package.json'), 'utf8')).version || '1.0.0'}`)],
			['runtime', chalk.gray(`Node ${process.version} · ${process.platform}`)],
			['recursos', chalk.white('Figurinhas c/ Som · Downloads 4K')],
			['jogos', chalk.white('Akinator · Velha · Forca · RPG')],
			['ia', chalk.hex('#06b6d4')('Auto-Reparo + .code (2 IAs)')],
			['', ''],
			['assinatura', chalk.hex('#10b981').bold('ZapForge')],
		],
		{ borderColor: '#0891b2', titleColor: '#67e8f9' },
	).split('\n')

	const totalRows = Math.max(artLines.length, infoBox.length)
	const artPad = ' '.repeat(64)
	output.write(`  ${degrade('ZAPFORGE // CREDITOS', '#06b6d4', '#10b981')}  ${chalk.hex('#67e8f9').bold('ZapForge')}\n\n`)
	for (let i = 0; i < totalRows; i++) {
		const left = artLines[i] || artPad
		const right = infoBox[i] || ''
		output.write(`  ${left}   ${right}\n`)
	}
	if (input.isTTY) {
		const rl = readline.createInterface({ input, output })
		try {
			const ans = (await rl.question(chalk.gray('\n  [V] abrir imagem HD original  ·  [Enter] voltar ao painel: '))).trim()
			if (/^v$/i.test(ans)) {
				const imgFile = path.join(config.root, 'assets', 'credits.jpg')
				if (process.platform === 'win32') {
					spawn('cmd', ['/c', 'start', '""', imgFile], { detached: true, stdio: 'ignore' }).unref()
				}
			}
		} finally {
			rl.close()
		}
	}
}

async function viewLogsAndAudit() {
	if (output.isTTY) output.write('\u001b[2J\u001b[H\n')
	const repairLog = path.join(config.dataDir, 'ai-repairs.jsonl')
	const procFile = path.join(config.dataDir, 'processed_ids.json')

	let procCount = 0
	try {
		const arr = JSON.parse(fs.readFileSync(procFile, 'utf8'))
		if (Array.isArray(arr)) procCount = arr.length
	} catch {
		/* ausente */
	}

	const entries = []
	try {
		const lines = fs.readFileSync(repairLog, 'utf8').trim().split(/\r?\n/).filter(Boolean).slice(-8)
		for (const line of lines.reverse()) {
			try {
				entries.push(JSON.parse(line))
			} catch {
				/* ignora linha invalida */
			}
		}
	} catch {
		/* sem logs ainda */
	}

	const rows = entries.length
		? entries.map((e) => {
				const dt = e.at ? new Date(e.at).toLocaleString('pt-BR') : '-'
				const st = e.changed ? chalk.green('aplicado') : e.reverted ? chalk.yellow('revertido') : chalk.gray('analisado')
				return [dt, `${st}  ${chalk.white(e.command ? `.${e.command}` : '')} ${chalk.gray((e.error || e.summary || '').slice(0, 38))}`]
			})
		: [['status', chalk.gray('nenhum incidente de IA registrado')]]

	const box = frame('auditoria ia & protecao replay', [['anti-replay', chalk.cyan(`${procCount} IDs protegidos em disco`)], ...rows], {
		borderColor: '#0891b2',
		titleColor: '#67e8f9',
	})
	output.write(`${recuar(box)}\n`)
	await pauseReturn()
}

async function updateTools() {
	if (output.isTTY) output.write('\u001b[2J\u001b[H\n')
	const ytdlp = path.join(config.binDir, process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp')
	if (!fs.existsSync(ytdlp)) {
		log.warn('yt-dlp nao encontrado em bin/ — rodando setup para baixar...', 'tools')
		await runNodeScript(['scripts/setup.js'])
		await pauseReturn()
		return
	}
	const spin = createSpinner('atualizando yt-dlp para a versao mais recente...', 'tools')
	const exitCode = await new Promise((resolve) => {
		const child = spawn(ytdlp, ['-U'], { cwd: config.root, stdio: 'inherit' })
		child.on('exit', (c) => resolve(c ?? 0))
		child.on('error', () => resolve(1))
	})
	if (exitCode === 0) spin.succeed('yt-dlp verificado/atualizado com sucesso')
	else spin.fail(`yt-dlp retornou codigo ${exitCode}`)
	await pauseReturn()
}

// ── entrada ──

async function main() {
	const skipIntro = process.argv.includes('--skip-intro') || process.env.ZF_SEMANIM === '1'
	let firstBoot = !skipIntro

	let cmdCount = 0
	try {
		await loadCommands({ silent: true })
		cmdCount = commandCount()
	} catch {
		/* dependencias ainda ausentes */
	}

	while (true) {
		if (firstBoot) {
			await playBootAnimation()
			firstBoot = false
		}
		if (output.isTTY) output.write('\u001b[2J\u001b[3J\u001b[H\n')

		const registered = hasSession()
		const prefix = settings.get('prefix', config.prefixes[0])
		const mode = settings.get('mode', config.selfMode ? 'self' : 'public')
		const st = loadStats()
		const du = diskUsage()
		const running = getRunningBot()

		const aiEnabled = Boolean(process.env.AI_API_KEY)
		const freeRam = humanBytes(os.freemem())
		const totalRam = humanBytes(os.totalmem())

		const summary = [
			['sessao', sessionLabel()],
			['prefixo', `${chalk.cyan.bold(prefix)}  ·  ${mode === 'self' ? chalk.yellow('privado') : chalk.green('publico')}`],
			['auto-del', settings.get('autoDelete', true) ? chalk.green('ligado') : chalk.gray('desligado')],
			['ia', aiEnabled ? chalk.green('ativa (auto-reparo)') : chalk.gray('desligada')],
			['comandos', chalk.white(`${cmdCount} ativos`)],
		]

		const rightCard = {
			title: 'atividade & sistema',
			rows: [
				['mensagens', `${chalk.white.bold(String(st.messages))}  ${chalk.gray(`(${st.todayCmds} hoje)`)}`],
				['figurinhas', `${chalk.hex('#a78bfa').bold(String(st.stickers))}  ${chalk.gray(`(${st.soundStickers} com som)`)}`],
				['downloads', chalk.hex('#34d399').bold(String(st.totalDown))],
				['grupos', chalk.white(`${countGroups()} configurado(s)`)],
				['disco/ram', `${chalk.white(humanBytes(du.total))}  ${chalk.gray(`· ${freeRam}/${totalRam}`)}`],
			],
		}

		const choice = await selectOption(
			'painel principal',
			summary,
			[
				{
					value: 'start',
					label: 'Iniciar Bot',
					hint: running ? chalk.yellow(`PID ${running.pid} ativo`) : registered ? 'conectar ao WhatsApp' : 'primeira conexao (QR / codigo)',
				},
				{ value: 'config', label: 'Configuracoes', hint: 'prefixo, modo, pack, auto-del' },
				{ value: 'session', label: 'Sessao e Backups', hint: 'parear, backup, restaurar, sair' },
				{ value: 'doctor', label: 'Diagnostico e Teste', hint: 'ffmpeg, yt-dlp, rede, figurinhas' },
				{ value: 'logs', label: 'Logs e Auditoria IA', hint: 'reparos da IA e protecao anti-replay' },
				{ value: 'update', label: 'Atualizar Ferramentas', hint: 'yt-dlp -U e checagem de binarios' },
				{ value: 'stats', label: 'Estatisticas e Disco', hint: `${st.totalCmds} comandos · ${countGroups()} grupo(s)` },
				{ value: 'clean', label: 'Limpar Cache e Temp', hint: `${humanBytes(du.temp)} temp` },
				{ value: 'credits', label: 'Creditos', hint: chalk.hex('#67e8f9')('ZapForge · imagem & infos') },
				{ value: 'exit', label: 'Sair', hint: 'fechar painel' },
			],
			{ rightCard },
		)

		if (choice === 'exit') {
			output.write(`  ${degrade('ate logo.', '#06b6d4', '#10b981')}\n\n`)
			process.exit(0)
		}

		if (choice === 'start') await startBotFlow()
		else if (choice === 'config') await quickSettings()
		else if (choice === 'session') await sessionMenu()
		else if (choice === 'doctor') await runDiagnostics()
		else if (choice === 'logs') await viewLogsAndAudit()
		else if (choice === 'update') await updateTools()
		else if (choice === 'stats') await viewStats()
		else if (choice === 'clean') await cleanCache()
		else if (choice === 'credits') await viewCredits()
	}
}

main().catch((err) => {
	restoreTerminal()
	log.error(err.stack || err.message)
	process.exit(1)
})
