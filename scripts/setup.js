#!/usr/bin/env node
/**
 * ZapForge — preparacao do ambiente (`npm run setup`).
 *
 *   1. cria o .env a partir do .env.example, se ainda nao existir;
 *   2. garante as pastas de trabalho (temporarios, dados, bin, sessao);
 *   3. confere o ffmpeg/ffprobe e avisa se faltar libwebp/libopus;
 *   4. baixa o binario oficial do yt-dlp para ./bin, quando faltar;
 *   5. imprime os proximos passos.
 *
 * E idempotente: rodar varias vezes nao quebra nada.
 */

import fs from 'node:fs'
import path from 'node:path'
import config, { ROOT, exeName } from '../src/config.js'
import { banner, frame, log, paint as chalk } from '../src/logger.js'
import { assertReady } from '../src/media/ffmpeg.js'
import { findYtDlp, installYtDlp } from '../src/scrape/ytdlp.js'

async function main() {
	banner()
	log.info('preparando o ZapForge...\n', 'setup')

	// ── 1. .env ──────────────────────────────────────────────
	const envFile = path.join(ROOT, '.env')
	const example = path.join(ROOT, '.env.example')
	if (fs.existsSync(envFile)) {
		log.ok('arquivo .env ja existe — mantido como esta')
	} else if (fs.existsSync(example)) {
		fs.copyFileSync(example, envFile)
		log.ok('criei o arquivo .env (a partir do .env.example) — pode editar depois')
	} else {
		log.warn('nem .env nem .env.example encontrados — o bot usara os padroes internos')
	}

	// ── 2. pastas ────────────────────────────────────────────
	for (const dir of [config.tempDir, config.dataDir, config.binDir, config.sessionDir]) {
		fs.mkdirSync(dir, { recursive: true })
	}
	log.ok(`pastas prontas (dados, temporarios, bin, sessao)`)

	// ── 3. ffmpeg ────────────────────────────────────────────
	log.info('conferindo o ffmpeg...', 'setup')
	try {
		const ready = await assertReady()
		if (ready.missing.length) {
			log.warn(`faltam os encoders: ${ready.missing.join(', ')}`)
			log.warn('instale um build completo (com libwebp e libopus) e defina FFMPEG_PATH / FFPROBE_PATH no .env')
		} else {
			log.ok(`ffmpeg ok — ${ready.version}`)
		}
	} catch (error) {
		log.error(error.message)
	}

	// ── 4. yt-dlp ────────────────────────────────────────────
	log.info('conferindo o yt-dlp...', 'setup')
	try {
		const existing = await findYtDlp()
		if (existing) {
			log.ok(`yt-dlp ja disponivel (${path.basename(existing)})`)
		} else {
			const installed = await installYtDlp()
			log.ok(`yt-dlp baixado para ${installed}`)
		}
	} catch (error) {
		log.warn(`nao consegui preparar o yt-dlp automaticamente: ${error.message.split('\n')[0]}`)
		log.warn(`baixe manualmente em https://github.com/yt-dlp/yt-dlp/releases e coloque em ${chalk.gray(path.join(config.binDir, exeName('yt-dlp')))}`)
	}

	// ── 5. proximos passos ───────────────────────────────────
	const isWin = process.platform === 'win32'
	process.stdout.write('\n')
	log.info(
		frame('proximos passos', [
			`1) ${chalk.bold(isWin ? 'Diagnostico.bat' : 'npm run doctor')}  ${chalk.gray('confere se esta tudo no lugar')}`,
			`2) ${chalk.bold(isWin ? 'ZapForge.bat' : 'npm start')}         ${chalk.gray('abre o painel e conecta o WhatsApp')}`,
			`3) no WhatsApp: ${chalk.bold(`${config.prefixes[0]}menu`)} ou ${chalk.bold(`${config.prefixes[0]}iniciar`)}`,
			`dica: ${chalk.gray(`${config.prefixes[0]}ss`)} cria a figurinha ${chalk.bold('com som')} a partir de um video`,
		]),
		'setup',
	)
}

main().catch((error) => {
	log.error(`a preparacao falhou: ${error.stack || error.message}`)
	process.exitCode = 1
})
