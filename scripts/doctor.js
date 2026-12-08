#!/usr/bin/env node
/**
 * ZapForge — diagnostico do ambiente (`npm run doctor`).
 *
 * Confere node, dependencias, ffmpeg/ffprobe (com os encoders exigidos),
 * yt-dlp, fonte para texto em imagem, pastas gravaveis, estado da sessao e a
 * alcancabilidade dos servicos externos usados pelos downloaders.
 *
 * Nada aqui derruba o bot: falhas que apenas degradam um recurso sao marcadas
 * como aviso. Somente o que impede o bot de funcionar vira erro.
 */

import fs from 'node:fs'
import path from 'node:path'
import config, { ROOT } from '../src/config.js'
import { banner, frame, log, paint as chalk } from '../src/logger.js'

const results = []
const noBanner = process.argv.includes('--no-banner') || process.env.ZF_NO_BANNER === '1'
const launchHint = process.platform === 'win32' ? 'ZapForge.bat' : 'npm start'

function readLivePid() {
	const pidFile = path.join(config.dataDir, 'bot.pid')
	try {
		const raw = JSON.parse(fs.readFileSync(pidFile, 'utf8'))
		if (!raw?.pid) return null
		process.kill(raw.pid, 0)
		return raw.pid
	} catch (err) {
		if (err?.code === 'ESRCH') {
			fs.rmSync(pidFile, { force: true })
			return null
		}
		return null
	}
}

async function check(label, fn, { warnOnly = false } = {}) {
	try {
		const detail = await fn()
		results.push({ ok: true, label, detail: String(detail ?? '') })
	} catch (error) {
		results.push({ ok: false, label, detail: error.message, warnOnly })
	}
}

/** Requisicao HTTP curta, so para medir alcancabilidade. */
async function reach(url) {
	const response = await fetch(url, {
		signal: AbortSignal.timeout(12_000),
		headers: { 'User-Agent': config.download.userAgent, Accept: '*/*' },
	})
	if (!response.ok && response.status >= 500) throw new Error(`HTTP ${response.status}`)
	return `HTTP ${response.status}`
}

async function main() {
	if (!noBanner) banner()
	log.info('conferindo o ambiente...\n', 'doctor')

	const deps = [
		'@whiskeysockets/baileys',
		'axios',
		'chalk',
		'dotenv',
		'ffmpeg-static',
		'ffprobe-static',
		'pino',
		'qrcode',
		'qrcode-terminal',
	]

	await check('versao do node', () => {
		const major = Number(process.versions.node.split('.')[0])
		if (major < 20) throw new Error(`node ${process.versions.node} — este bot precisa de node 20 ou mais novo`)
		return `node ${process.versions.node} (${process.platform}/${process.arch})`
	})

	await check('dependencias instaladas', () => {
		const missing = deps.filter((name) => !fs.existsSync(path.join(ROOT, 'node_modules', ...name.split('/'))))
		if (missing.length) throw new Error(`faltando: ${missing.join(', ')}  →  rode "npm install"`)
		return `${deps.length} pacotes presentes`
	})

	await check('ffmpeg + ffprobe (libwebp + libopus)', async () => {
		const { assertReady } = await import('../src/media/ffmpeg.js')
		const ready = await assertReady()
		if (ready.missing.length) throw new Error(`sem os encoders: ${ready.missing.join(', ')}  →  rode "npm run setup"`)
		return ready.version
	})

	await check(
		'yt-dlp (backbone dos downloads)',
		async () => {
			const { findYtDlp } = await import('../src/scrape/ytdlp.js')
			const bin = await findYtDlp()
			if (!bin) throw new Error('nao encontrado — rode "npm run setup" (ou sera baixado no primeiro download)')
			return bin
		},
		{ warnOnly: true },
	)

	await check(
		'fonte para texto em imagem (.attp / .brat)',
		async () => {
			const { findFont } = await import('../src/media/text.js')
			const font = findFont()
			if (!font) throw new Error('nenhuma fonte encontrada — defina FONT_FILE no .env')
			return path.basename(font)
		},
		{ warnOnly: true },
	)

	await check('pasta de temporarios gravavel', () => {
		const probe = path.join(config.tempDir, `.doctor-${Date.now()}`)
		fs.writeFileSync(probe, 'ok')
		fs.rmSync(probe, { force: true })
		return config.tempDir
	})

	await check('sessao do WhatsApp', () => {
		const file = path.join(config.sessionDir, 'creds.json')
		const pid = readLivePid()
		const pidNote = pid ? ` · bot ativo (PID ${pid})` : ''
		if (!fs.existsSync(file)) return `nenhuma sessao ainda — sera pedida ao abrir ${launchHint}${pidNote}`
		const creds = JSON.parse(fs.readFileSync(file, 'utf8'))
		return creds.registered ? `registrada (${creds.me?.id || 'conta conectada'})${pidNote}` : `incompleta (pareamento nao terminou)${pidNote}`
	})

	await check('arquivo .env', () => {
		if (!fs.existsSync(path.join(ROOT, '.env'))) return 'ausente — usando os padroes (rode "npm run setup" para criar)'
		return 'presente'
	})

	// Servicos externos (nao bloqueiam o bot se um deles cair).
	await check('rede: API do TikTok (tikwm)', () => reach('https://tikwm.com/api/'), { warnOnly: true })
	await check('rede: iTunes (preview do Spotify)', () => reach('https://itunes.apple.com/search?term=test&entity=song&limit=1'), { warnOnly: true })
	await check('rede: encurtador (tinyurl)', () => reach('https://tinyurl.com/api-create.php?url=https://example.com'), { warnOnly: true })
	await check('rede: clima (wttr.in)', () => reach('https://wttr.in/Sao+Paulo?format=%t'), { warnOnly: true })
	await check('rede: Pinterest', () => reach('https://www.pinterest.com/'), { warnOnly: true })

	// ── relatorio ─────────────────────────────────────────────
	const line = (r) => {
		const icon = r.ok ? chalk.green('✓') : r.warnOnly ? chalk.yellow('!') : chalk.red('✗')
		const detail = r.detail ? chalk.gray(` — ${r.detail}`) : ''
		return `${icon} ${r.label}${detail}`
	}

	process.stdout.write('\n')
	for (const result of results) log.info(line(result), result.ok ? 'ok' : result.warnOnly ? 'warn' : 'err')

	const failures = results.filter((r) => !r.ok && !r.warnOnly)
	const warnings = results.filter((r) => !r.ok && r.warnOnly)
	const passes = results.length - failures.length - warnings.length

	process.stdout.write('\n')
	log.info(
		frame('resultado', [
			`${chalk.green(`${passes} ok`)}   ${chalk.yellow(`${warnings.length} aviso(s)`)}   ${chalk.red(`${failures.length} erro(s)`)}`,
		]),
		'doctor',
	)

	if (failures.length) {
		process.stdout.write('\n')
		for (const failure of failures) log.error(`${failure.label}: ${failure.detail}`)
		log.error('corrija os itens acima e rode "npm run doctor" de novo.')
		process.exitCode = 1
		return
	}

	process.stdout.write('\n')
	log.ok(`tudo pronto. abra ${launchHint} para conectar o bot.`)
}

main().catch((error) => {
	log.error(`o diagnostico falhou: ${error.stack || error.message}`)
	process.exitCode = 1
})
