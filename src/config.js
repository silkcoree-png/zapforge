/**
 * Configuracao central do ZapForge.
 *
 * Tudo vem de variaveis de ambiente (.env) com defaults seguros, de modo que o
 * bot roda sem nenhuma configuracao. Os caminhos derivados (sessao, dados,
 * temporarios) sao criados na primeira importacao.
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import dotenv from 'dotenv'

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

dotenv.config({ path: path.join(ROOT, '.env'), quiet: true })

/** Interpreta booleanos textuais ("1", "true", "sim", "on"). */
const bool = (value, fallback = false) =>
	value === undefined || value === '' ? fallback : /^(1|true|yes|on|sim)$/i.test(String(value).trim())

/** Interpreta inteiros, caindo no default quando o valor e invalido. */
const int = (value, fallback) => {
	const parsed = Number.parseInt(value, 10)
	return Number.isFinite(parsed) ? parsed : fallback
}

/** Divide uma lista separada por virgulas, removendo espacos e vazios. */
const list = (value, fallback = []) => {
	if (!value) return fallback
	const items = String(value)
		.split(',')
		.map((entry) => entry.trim())
		.filter(Boolean)
	return items.length ? items : fallback
}

const resolveDir = (value, fallback) => {
	const dir = value ? path.resolve(ROOT, value) : fallback
	fs.mkdirSync(dir, { recursive: true })
	return dir
}

const tempDir = resolveDir(process.env.TEMP_DIR, path.join(os.tmpdir(), 'zapforge'))
const sessionDir = resolveDir(process.env.SESSION_DIR, path.join(ROOT, 'session'))
const dataDir = resolveDir(process.env.DATA_DIR, path.join(ROOT, 'data'))
const binDir = resolveDir('bin', path.join(ROOT, 'bin'))

/** Nome do executavel conforme a plataforma. */
export const exeName = (name) => (process.platform === 'win32' ? `${name}.exe` : name)

export const config = {
	botName: process.env.BOT_NAME?.trim() || 'ZapForge',
	prefixes: list(process.env.PREFIX, ['.']),
	selfMode: bool(process.env.SELF_MODE, false),
	ownerNumber: (process.env.OWNER_NUMBER || '').replace(/\D/g, ''),
	// Por padrao o prefixo e obrigatorio para todos, inclusive o dono. Ligue
	// (ou use ".sem-prefixo on") para o dono poder chamar comando sem prefixo.
	ownerNoPrefix: bool(process.env.OWNER_NO_PREFIX, false),

	root: ROOT,
	sessionDir,
	dataDir,
	tempDir,
	binDir,
	cookiesFile: process.env.COOKIES_FILE ? path.resolve(ROOT, process.env.COOKIES_FILE) : '',

	ffmpeg: {
		path: process.env.FFMPEG_PATH?.trim() || '',
		probePath: process.env.FFPROBE_PATH?.trim() || '',
		threads: int(process.env.FFMPEG_THREADS, 0),
	},

	media: {
		stickerPack: process.env.STICKER_PACK?.trim() || 'ZapForge',
		stickerAuthor: process.env.STICKER_AUTHOR?.trim() || 'ZapForge',
		stickerSize: 512,
		// STICKER_EXIF=false envia a figurinha sem nome de pacote/autor (util para isolar problemas).
		stickerExif: bool(process.env.STICKER_EXIF, true),
		stickerBudgetBytes: int(process.env.STICKER_MAX_BYTES, 480 * 1024),
		stickerMaxSeconds: int(process.env.STICKER_MAX_SECONDS, 8),
		// Duracao padrao; SOUND_STICKER_MAX_SECONDS define o limite configuravel.
		soundSeconds: int(process.env.SOUND_STICKER_SECONDS, 10),
		// Teto do trecho da figurinha com som (ate 50s usando FPS adaptativo para caber no limite de 500KB).
		soundMaxSeconds: int(process.env.SOUND_STICKER_MAX_SECONDS, 50),
		soundBitrateKbps: int(process.env.SOUND_BITRATE, 32),
		audioMimetype: 'audio/ogg; codecs=opus',
		maxDownloadBytes: int(process.env.MAX_DOWNLOAD_MB, 160) * 1024 * 1024,
	},

	download: {
		tiktokApi: (process.env.TIKTOK_API?.trim() || 'https://tikwm.com/api/').replace(/\/?$/, '/'),
		cobaltApi: process.env.COBALT_API?.trim() || '',
		ytdlpPath: process.env.YTDLP_PATH?.trim() || '',
		autoInstallTools: bool(process.env.AUTO_INSTALL_TOOLS, false),
		userAgent:
			'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
	},

	group: {
		antilinkDefault: bool(process.env.ANTILINK_DEFAULT, false),
	},

	/**
	 * IA (DeepSeek V4.1 Flash via Token Harbor, compativel com OpenAI).
	 * Alimenta o auto-reparo e os comandos `.ai`.
	 */
	ai: {
		apiKey: (process.env.AI_API_KEY || process.env.TOKENHARBOR_API_KEY || '').trim(),
		baseUrl: (process.env.AI_BASE_URL?.trim() || 'https://tokenharbor.ai/v1').replace(/\/?$/, ''),
		model: process.env.AI_MODEL?.trim() || 'deepseek-v4.1-flash:free',
		/** Liga/desliga a IA por completo (sem chave, nao ha como ligar). */
		enabled: bool(process.env.AI_ENABLED, true),
		/** Auto-reparo: erro no WhatsApp vira investigacao + correcao. */
		autoRepair: bool(process.env.AI_AUTO_REPAIR, false),
		/** Aplicar sozinho. Se false, manda a proposta pro dono aprovar. */
		autoApply: bool(process.env.AI_AUTO_APPLY, false),
		/** Reiniciar o bot depois de aplicar uma correcao (necessario em ESM). */
		restart: bool(process.env.AI_RESTART, true),
		/** Teto de reparos por hora (protege de loop). */
		maxPerHour: Math.max(1, int(process.env.AI_MAX_REPAIRS_PER_HOUR, 5)),
		/** Rodadas de "ler arquivo -> decidir" que o agente pode dar por reparo. */
		maxSteps: Math.max(2, int(process.env.AI_MAX_STEPS, 10)),
		timeoutMs: Math.max(10_000, int(process.env.AI_TIMEOUT_MS, 120_000)),
		maxTokens: Math.max(1024, int(process.env.AI_MAX_TOKENS, 8000)),
	},

	concurrency: Math.max(1, int(process.env.MAX_JOBS, 2)),
	logLevel: (process.env.LOG_LEVEL || 'info').toLowerCase(),
	debug: bool(process.env.DEBUG, false),
}

/** Prefixo ativo (pode ser trocado em tempo de execucao pelo comando .prefix). */
export default config
