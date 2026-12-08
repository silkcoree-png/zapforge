#!/usr/bin/env node
/**
 * ZapForge — ponto de entrada.
 *
 * Fluxo ao rodar `npm start` (ou ZapForge.bat):
 *   1. exibe o banner animado e, se nao houver sessao, abre o menu de conexao;
 *   2. confere as ferramentas (ffmpeg/ffprobe, yt-dlp) com spinners;
 *   3. carrega os comandos de src/commands;
 *   4. conecta no WhatsApp e fica escutando (reconexao automatica).
 *
 * Flags:
 *   --login    forca o fluxo de autenticacao
 *   --logout   desconecta e apaga a sessao salva
 */

import fs from 'node:fs'
import path from 'node:path'
import readline from 'node:readline/promises'
import { stdin as input, stdout as output } from 'node:process'
import config from './config.js'
import { animateBanner, banner, createSpinner, frame, G, log, paint as chalk } from './logger.js'
import { assertReady } from './media/ffmpeg.js'
import { loadCommands, commandCount } from './core/registry.js'
import { createClient, logoutSession } from './core/client.js'
import { flushAll, settings } from './store.js'
import { humanBytes, sweepTemp } from './utils/helpers.js'
import { findYtDlp } from './scrape/ytdlp.js'

const args = process.argv.slice(2)
const hasFlag = (name) => args.includes(name)
const startHint = process.platform === 'win32' ? 'ZapForge.bat' : 'npm start'
const pidFile = path.join(config.dataDir, 'bot.pid')

function writePidLock() {
	try {
		fs.writeFileSync(pidFile, JSON.stringify({ pid: process.pid, startedAt: Date.now() }))
	} catch {
		/* segue sem lock */
	}
}

function clearPidLock() {
	try {
		if (!fs.existsSync(pidFile)) return
		const data = JSON.parse(fs.readFileSync(pidFile, 'utf8'))
		if (data?.pid === process.pid) fs.rmSync(pidFile, { force: true })
	} catch {
		/* ignora */
	}
}

process.on('exit', clearPidLock)

const seta = chalk.hex('#22d3ee').bold(G.arrow)

const recuar = (texto) =>
	texto
		.split('\n')
		.map((linha) => `  ${linha}`)
		.join('\n')

/** A sessao ja foi autenticada alguma vez? (le o creds.json do Baileys). */
function sessionRegistered() {
	try {
		const raw = fs.readFileSync(path.join(config.sessionDir, 'creds.json'), 'utf8')
		const creds = JSON.parse(raw)
		return Boolean(creds.registered) || Boolean(creds.me?.id)
	} catch {
		return false
	}
}

/** Confere as ferramentas antes de conectar, sem nunca derrubar o bot. */
async function preflight() {
	const spinFf = createSpinner('checando ffmpeg e ffprobe...', 'boot')
	try {
		const ready = await assertReady()
		if (ready.missing.length) {
			spinFf.warn(`ffmpeg sem: ${ready.missing.join(', ')} — figurinhas com som podem falhar.`)
		} else {
			spinFf.succeed(`ffmpeg pronto ${chalk.gray(`(${ready.version.replace('ffmpeg version ', '').split(' ')[0]})`)}`)
		}
	} catch (error) {
		spinFf.warn(error.message.split('\n')[0])
	}

	const spinYt = createSpinner('checando yt-dlp...', 'boot')
	try {
		const ytdlp = await findYtDlp()
		if (ytdlp) {
			spinYt.succeed(`yt-dlp pronto ${chalk.gray(`(${path.basename(ytdlp)})`)}`)
		} else {
			spinYt.info(
				config.download.autoInstallTools ? 'yt-dlp sera baixado no primeiro download' : 'yt-dlp ausente; rode npm run setup para instalar',
				'boot',
			)
		}
	} catch (error) {
		spinYt.warn(`yt-dlp: ${error.message.split('\n')[0]}`)
	}
}

/** Seletor interativo no terminal (setas ↑/↓ + Enter ou tecla 1-N). */
async function selectMenu(title, options, { allowBack = false, infoBox = null } = {}) {
	if (!input.isTTY || !output.isTTY || typeof input.setRawMode !== 'function') {
		const rl = readline.createInterface({ input, output })
		try {
			const menu = frame(
				title,
				options.map((opt, idx) => [chalk.bold.white(String(idx + 1)), `${chalk.white(opt.label)} ${chalk.gray(opt.hint)}`]),
				{ borderColor: '#0891b2', titleColor: '#67e8f9' },
			)
			output.write(`${recuar(menu)}\n\n`)
			const ans = (await rl.question(`  ${seta} escolha ${chalk.gray('[1]')}: `)).trim()
			if (allowBack && (ans === '0' || /^voltar$/i.test(ans))) return 'back'
			const idx = Number.parseInt(ans, 10) - 1
			return options[idx >= 0 && idx < options.length ? idx : 0].value
		} finally {
			rl.close()
		}
	}

	let selected = 0
	const visLen = (s) => s.replace(/\u001b\[[0-9;]*m/g, '').length

	const render = () => {
		const rows = options.map((opt, idx) => {
			const active = idx === selected
			const bar = active ? chalk.hex('#06b6d4').bold('▌') : ' '
			const num = active ? chalk.bgHex('#06b6d4').black.bold(` ${idx + 1} `) : chalk.hex('#64748b')(`[${idx + 1}]`)
			const label = active ? chalk.white.bold(opt.label.padEnd(21)) : chalk.hex('#cbd5e1')(opt.label.padEnd(21))
			const hint = active ? chalk.hex('#67e8f9')(opt.hint) : chalk.hex('#64748b')(opt.hint)
			return `${bar} ${num}  ${label} ${hint}`
		})
		rows.push('')
		const backTip = allowBack ? `  ·  ${chalk.white('ESC/←')} voltar` : ''
		rows.push(chalk.hex('#64748b')(`setas ${chalk.white('↑/↓')} + ${chalk.white('Enter')}  ·  tecla ${chalk.white('1-' + options.length)}${backTip}`))

		const leftLines = frame(title.toUpperCase(), rows, { borderColor: '#0891b2', titleColor: '#67e8f9' }).split('\n')
		const cols = output.columns || 90
		const leftW = Math.max(...leftLines.map(visLen))
		const rightW = infoBox?.length ? Math.max(...infoBox.map(visLen)) : 0

		let composed
		if (infoBox?.length && leftW + rightW + 6 <= cols) {
			const total = Math.max(leftLines.length, infoBox.length)
			composed = Array.from({ length: total }, (_, i) => {
				const l = leftLines[i] || ''
				const r = infoBox[i] || ''
				return `  ${l}${' '.repeat(Math.max(0, leftW - visLen(l)))}   ${r}`
			}).join('\n')
		} else if (infoBox?.length) {
			composed = [...leftLines, '', ...infoBox].map((l) => `  ${l}`).join('\n')
		} else {
			composed = leftLines.map((l) => `  ${l}`).join('\n')
		}

		output.write('\u001b[2J\u001b[1;1H')
		output.write(`  ${chalk.hex('#06b6d4').bold('ZAPFORGE // CONECTAR WHATSAPP')}  ${chalk.hex('#64748b')('│')}  ${chalk.hex('#67e8f9').bold('ZapForge')}\n\n`)
		output.write(`${composed}\n`)
	}

	render()

	return new Promise((resolve) => {
		const wasRaw = input.isRaw
		input.setRawMode(true)
		input.resume()
		input.setEncoding('utf8')

		const cleanup = (value) => {
			input.removeListener('data', onData)
			input.setRawMode(Boolean(wasRaw))
			input.pause()
			output.write('\n')
			resolve(value)
		}

		const onData = (key) => {
			if (key === '\u0003') {
				input.setRawMode(Boolean(wasRaw))
				process.exit(0)
			}
			if (allowBack && (key === '\u001b' || key === '\u007f' || key === '\b' || key === '\u001b[D' || key === '0')) {
				return cleanup('back')
			}
			if (key === '\r' || key === '\n') return cleanup(options[selected].value)
			if (key === '\u001b[A' || key === 'k' || key === 'K') {
				selected = (selected - 1 + options.length) % options.length
				return render()
			}
			if (key === '\u001b[B' || key === 'j' || key === 'J') {
				selected = (selected + 1) % options.length
				return render()
			}
			const num = Number.parseInt(key, 10)
			if (num >= 1 && num <= options.length) {
				selected = num - 1
				render()
				return cleanup(options[selected].value)
			}
		}

		input.on('data', onData)
	})
}

/** Pergunta no terminal como o usuario quer entrar. */
async function chooseAuth() {
	while (true) {
		log.info('primeira conexao — escolha como entrar', 'auth')
		output.write('\n')

		const infoBox = frame(
			'GUIA RAPIDO // BY SILKCORE_',
			[
				['pareamento', chalk.hex('#10b981')('nao precisa de camera (codigo 8 digitos)')],
				['qr code', chalk.white('escaneie direto pelo WhatsApp no celular')],
				['sessao', chalk.gray('salva localmente em session/ (criptografada)')],
				['suporte', chalk.gray('Node ' + process.version + ' · multi-device')],
				['dica', chalk.hex('#67e8f9')('use Pareamento se a tela estiver pequena')],
			],
			{ borderColor: '#10b981', titleColor: '#6ee7b7' },
		).split('\n')

		const choice = await selectMenu(
			'conectar WhatsApp',
			[
				{ value: 'pairing', label: 'Codigo de pareamento', hint: '(recomendado — sem camera)' },
				{ value: 'qr', label: 'QR Code', hint: '(escaneie com o celular)' },
				{ value: 'doctor', label: 'Checar ambiente', hint: '(ffmpeg, yt-dlp e rede)' },
				{ value: 'selftest', label: 'Autoteste rapido', hint: '(figurinhas com som + modulos)' },
				{ value: 'back', label: '← Voltar', hint: '(voltar ao menu / sair)' },
			],
			{ allowBack: true, infoBox },
		)

		if (choice === 'back') return null

		if (choice === 'doctor') {
			const { spawnSync } = await import('node:child_process')
			spawnSync(process.execPath, ['scripts/doctor.js', '--no-banner'], { stdio: 'inherit', cwd: config.root })
			output.write('\n')
			continue
		}

		if (choice === 'selftest') {
			const { spawnSync } = await import('node:child_process')
			spawnSync(process.execPath, ['scripts/selftest.js', '--no-banner'], { stdio: 'inherit', cwd: config.root })
			output.write('\n')
			continue
		}

		if (choice === 'qr') return { mode: 'qr', phone: '' }

		const rl = readline.createInterface({ input, output })
		try {
			const box = recuar(
				frame(
					'NUMERO DO WHATSAPP',
					[
						chalk.white('digite com DDI + DDD + numero (so digitos)'),
						chalk.gray('exemplo: 5511999999999  ·  digite 0 ou vazio para voltar'),
					],
					{ borderColor: '#06b6d4', titleColor: '#67e8f9' },
				),
			)
			output.write(`${box}\n\n`)
			const raw = (await rl.question(`  ${seta} numero: `)).trim()
			if (!raw || raw === '0' || /^voltar$/i.test(raw)) {
				output.write('\n')
				continue
			}
			const phone = raw.replace(/\D/g, '')
			if (phone.length < 10) {
				log.warn('numero invalido — voltando ao menu de conexao.')
				output.write('\n')
				continue
			}
			return { mode: 'pairing', phone }
		} finally {
			rl.close()
			output.write('\n')
		}
	}
}

/** Limpeza periodica do diretorio temporario. */
function startHousekeeping() {
	sweepTemp()
	const timer = setInterval(() => {
		const removed = sweepTemp()
		if (removed) log.debug(`limpeza: ${removed} arquivo(s) temporario(s) removido(s)`)
	}, 10 * 60_000)
	timer.unref?.()
}

/** Desconecta e apaga a sessao salva. */
async function doLogout() {
	banner({ clear: true })
	const spin = createSpinner('desconectando a sessao salva...', 'auth')
	try {
		await logoutSession()
	} catch (error) {
		spin.warn(`logout remoto falhou (apagando arquivos locais): ${error.message}`)
	}
	fs.rmSync(config.sessionDir, { recursive: true, force: true })
	fs.mkdirSync(config.sessionDir, { recursive: true })
	clearPidLock()
	flushAll()
	spin.succeed(`sessao apagada. abra ${startHint} para conectar de novo.`)
}

async function main() {
	if (hasFlag('--logout')) return doLogout()

	writePidLock()
	await animateBanner({ clear: true })

	const registered = sessionRegistered()
	const forced = hasFlag('--login')
	if (registered && forced) log.warn('ja existe uma sessao salva — conectando com ela (use --logout para trocar de numero).')

	const auth = registered ? { mode: 'pairing', phone: '' } : await chooseAuth()
	if (!auth) return

	await preflight()

	if (config.ai.enabled && config.ai.apiKey) {
		const on = settings.get('aiAutoRepair', config.ai.autoRepair)
		log.ok(`auto-reparo ${on ? chalk.green('ligado') : chalk.yellow('desligado')} ${chalk.gray(`(${config.ai.model})`)}`)
	} else {
		log.info(chalk.gray('auto-reparo desligado (sem AI_API_KEY no .env)'), 'boot')
	}

	const spinCmd = createSpinner('carregando comandos...', 'boot')
	await loadCommands()
	spinCmd.succeed(`${commandCount()} comandos prontos`)
	output.write('\n')

	startHousekeeping()

	await createClient({
		authMode: auth.mode,
		phoneNumber: auth.phone,
		onEvent: (event) => {
			if (event.type === 'logged-out') {
				log.error(`faca login de novo com "${startHint}" (ou "npm run login").`)
			}
		},
	})
}

main().catch((error) => {
	log.error(`falha fatal: ${error.stack || error.message}`)
	log.error(`memoria: ${humanBytes(process.memoryUsage().rss)}`)
	flushAll()
	process.exit(1)
})

process.on('unhandledRejection', (reason) => {
	const msg = reason?.message || String(reason || '')
	if (/Connection Closed|Timed Out|Stream Errored/i.test(msg)) {
		log.debug(`promessa de socket encerrada: ${msg}`)
		return
	}
	log.error(`promessa rejeitada sem tratamento: ${reason?.stack || reason}`)
})
process.on('uncaughtException', (error) => {
	log.error(`excecao nao tratada: ${error.stack || error.message}`)
})
