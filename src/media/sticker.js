/**
 * Conversao de midia em figurinha do WhatsApp (WebP 512x512).
 *
 * Dois caminhos:
 *   - imagem estatica -> WebP de quadro unico (limite recomendado ~100KB)
 *   - video/GIF/WebP animado -> WebP animado com orcamento de 500KB
 *
 * O WebP animado e montado com o encoder `libwebp` do FFmpeg e NAO com o
 * `libwebp_anim`: o encoder animado reaproveita blocos do quadro anterior
 * descartando diferencas abaixo de uma tolerancia que cresce conforme a
 * qualidade cai, o que deixa "restos" de quadros antigos espalhados em cenas
 * com movimento. Cada quadro sendo uma imagem completa, o tamanho final cresce
 * de forma praticamente linear com o numero de quadros — e isso permite
 * planejar o encode com uma unica medicao em vez de tentativa e erro.
 */

import fs from 'node:fs'
import path from 'node:path'
import config from '../config.js'
import { runFfmpeg } from './ffmpeg.js'
import { attachExif, animatedWebpToIntermediate, isWebp, parseWebp, stickerMetadata, webpProblems } from './webp.js'
import { probe } from './probe.js'
import { removeFiles, tempPath } from '../utils/helpers.js'

const SIZE = config.media.stickerSize
const COMPRESSION_LEVEL = 2
// Teto de suavidade: 30fps (casado automaticamente com o FPS real do video).
const FPS_CEILING = 30
// Piso de suavidade antes de reduzir mais em cenas extremas.
const FPS_FLOOR = 14
// Qualidade minima antes de reduzir mais o FPS ou encurtar.
const QUALITY_MIN = 22
const STATIC_BUDGET = 100 * 1024

/** Gera e armazena em cache a mascara circular 512x512 para modo `circle`. */
async function ensureCircleMask(size = SIZE) {
	const cacheDir = path.join(config.dataDir, 'cache')
	fs.mkdirSync(cacheDir, { recursive: true })
	const maskFile = path.join(cacheDir, `circle-mask-${size}.png`)
	if (fs.existsSync(maskFile) && fs.statSync(maskFile).size > 200) return maskFile
	const half = size / 2
	const r2 = (half - 3) ** 2
	await runFfmpeg([
		'-f', 'lavfi',
		'-i', `color=c=black:s=${size}x${size}:d=1,format=gray,geq=lum='if(lte(pow(X-${half},2)+pow(Y-${half},2),${r2}),255,0)'`,
		'-frames:v', '1',
		maskFile,
	])
	return maskFile
}

/**
 * Filtro base da figurinha:
 *   - `cover` (padrao em foto/video): escala preenchendo e recorta no quadrado 512x512 perfeito
 *   - `circle`: igual `cover` + recorte circular transparente
 *   - `contain`: encaixa inteiro com borda transparente (para PNGs transparentes ou flag `.s inteiro`)
 */
const squareFilter = (fps, { size = SIZE, fit = 'cover', cropPos = 'center', detailScale = 0 } = {}) => {
	const fpsPrefix = fps ? `fps=${fps},` : ''
	const smooth = detailScale > 0 && detailScale < size ? `,scale=${detailScale}:${detailScale}:flags=bilinear,scale=${size}:${size}:flags=bilinear` : ''
	if (fit === 'contain') {
		return `${fpsPrefix}scale=${size}:${size}:force_original_aspect_ratio=decrease:flags=lanczos,setsar=1,format=rgba,pad=${size}:${size}:(ow-iw)/2:(oh-ih)/2:color=0x00000000${smooth}`
	}
	const cropY = cropPos === 'top' ? '0' : cropPos === 'bottom' ? 'ih-oh' : '(ih-oh)/2'
	return `${fpsPrefix}scale=${size}:${size}:force_original_aspect_ratio=increase:flags=lanczos,crop=${size}:${size}:(iw-ow)/2:${cropY},setsar=1,format=rgba${smooth}`
}

/** Codifica um WebP animado e devolve o tamanho em bytes. */
async function encodeAnimation(input, output, { fps, quality, duration, startSeconds = 0, fit = 'cover', cropPos = 'center', detailScale = 0 }) {
	const vf = squareFilter(fps, { fit, cropPos, detailScale })
	const seekArgs = startSeconds > 0 ? ['-ss', startSeconds.toFixed(3)] : []
	const comp = duration > 10 ? 6 : COMPRESSION_LEVEL

	if (fit === 'circle') {
		const mask = await ensureCircleMask(SIZE)
		await runFfmpeg([
			...seekArgs,
			'-t', duration.toFixed(3),
			'-i', input,
			'-loop', '1',
			'-t', duration.toFixed(3),
			'-i', mask,
			'-an',
			'-c:v', 'libwebp',
			'-lossless', '0',
			'-q:v', String(quality),
			'-compression_level', String(comp),
			'-filter_complex', `[0:v]${vf}[v];[v][1:v]alphamerge`,
			'-loop', '0',
			output,
		])
	} else {
		await runFfmpeg([
			...seekArgs,
			'-i', input,
			'-t', duration.toFixed(3),
			'-an',
			'-c:v', 'libwebp',
			'-lossless', '0',
			'-q:v', String(quality),
			'-compression_level', String(comp),
			'-vf', vf,
			'-loop', '0',
			output,
		])
	}
	return fs.statSync(output).size
}

const clamp = (value, min, max) => Math.min(max, Math.max(min, Math.round(value)))

/**
 * Planejador analitico em 1-4 passos para figurinha animada:
 * aproveita a linearidade aproximada de tamanho x quadros/qualidade do libwebp
 * com quadros completos, maximizando FPS (ate 30) e qualidade dentro do teto
 * sem cair em 10+ re-encodes lentos.
 */
async function encodeAnimationWithinBudget(input, output, duration, budget, maxFps = FPS_CEILING, encodeOpts = {}) {
	const safeBudget = Math.max(32 * 1024, budget - 1024)
	// Nunca derruba para 1 FPS em videos longos: garante >= 3 FPS ate ~38s sem precisar cortar a duracao.
	const minFps = duration > 38 ? 2 : duration > 22 ? 3 : duration > 14 ? 5 : 8
	const effFloor = duration > 35 ? 4 : duration > 20 ? 5 : duration > 12 ? 7 : FPS_FLOOR
	const startFps = Math.min(maxFps, duration > 35 ? 6 : duration > 20 ? 8 : duration > 10 ? 12 : maxFps)
	const startQ = duration > 25 ? 28 : duration > 15 ? 36 : duration > 10 ? 46 : 64
	const defaultDetailScale = duration > 28 ? 256 : duration > 16 ? 320 : 0
	const attempts = []

	const attempt = async (fps, quality, clip = duration, detailScale = defaultDetailScale) => {
		const f = clamp(fps, minFps, FPS_CEILING)
		const q = clamp(quality, 10, 92)
		const key = `${f}:${q}:${clip.toFixed(2)}:${detailScale}`
		const cached = attempts.find((e) => `${e.fps}:${e.quality}:${e.clip.toFixed(2)}:${e.detailScale}` === key)
		if (cached) return cached

		const file = tempPath('.webp', 'plan')
		const size = await encodeAnimation(input, file, { ...encodeOpts, fps: f, quality: q, duration: clip, detailScale })
		const entry = { fps: f, quality: q, size, clip, detailScale, file }
		attempts.push(entry)
		return entry
	}

	const bestValid = () =>
		attempts
			.filter((e) => e.size <= safeBudget && Math.abs(e.clip - duration) < 0.05)
			.sort((a, b) => b.fps - a.fps || b.quality - a.quality || b.size - a.size)[0] ||
		attempts.filter((e) => e.size <= safeBudget).sort((a, b) => b.clip - a.clip || b.fps - a.fps || b.quality - a.quality)[0] ||
		null

	const finish = (entry) => {
		const picked = bestValid() || entry || attempts.reduce((a, b) => (a.size < b.size ? a : b))
		fs.copyFileSync(picked.file, output)
		removeFiles(attempts.filter((item) => item !== picked).map((item) => item.file))
		return { fps: picked.fps, quality: picked.quality, size: picked.size, clip: picked.clip, attempts: attempts.length }
	}

	// Passo 1: testa direto no teto de FPS adaptado a duracao.
	const p1 = await attempt(startFps, startQ)
	if (p1.size <= safeBudget) {
		// Se sobrou espaco, sobe a qualidade (ou fps em videos longos) para entregar nitidez maxima.
		if (p1.size <= safeBudget * 0.72) {
			const qUp = clamp(startQ + ((safeBudget - p1.size) / safeBudget) * 38, startQ + 8, 92)
			await attempt(startFps, qUp)
		}
		return finish(p1)
	}

	// Passo 2: estima exatamente pelo ratio quanto ajustar.
	const ratio1 = safeBudget / p1.size
	if (ratio1 >= 0.48) {
		const qEst = clamp(startQ * Math.pow(ratio1, 1.35), 14, Math.max(14, startQ - 4))
		const p2 = await attempt(startFps, qEst)
		if (p2.size <= safeBudget) {
			if (p2.size <= safeBudget * 0.68 && qEst < 54) {
				await attempt(startFps, clamp((qEst + startQ) / 2, qEst + 4, 60))
			}
			return finish(p2)
		}
		// Passo 3: ajusta FPS proporcionalmente mantendo a duracao inteira.
		const fps3 = clamp(startFps * (safeBudget / p2.size) * 0.94, effFloor, Math.max(effFloor, startFps - 1))
		const p3 = await attempt(fps3, Math.max(14, qEst))
		if (p3.size <= safeBudget) return finish(p3)
	} else {
		// Cena pesada: reduz FPS + qualidade num unico salto proporcional.
		const fps2 = clamp(startFps * Math.min(0.85, ratio1 * 1.65), effFloor, Math.max(effFloor, startFps - 1))
		const q2 = ratio1 < 0.28 ? 22 : 36
		const p2 = await attempt(fps2, q2)
		if (p2.size <= safeBudget) {
			if (p2.size <= safeBudget * 0.68 && fps2 < startFps) {
				const fpsUp = clamp(fps2 * Math.sqrt(safeBudget / p2.size), fps2 + 1, startFps)
				await attempt(fpsUp, q2)
			}
			return finish(p2)
		}
		const ratio2 = safeBudget / p2.size
		const fps3 = clamp(fps2 * ratio2 * 0.9, minFps, Math.max(minFps, fps2 - 1))
		const q3 = clamp(q2 * 0.68, 10, 28)
		const p3 = await attempt(fps3, q3)
		if (p3.size <= safeBudget) return finish(p3)
	}

	// Ultimo recurso: reduz micro-detalhe (224px -> 160px) antes de cortar a duracao, mantendo FPS >= minFps.
	const floorDetail = duration > 16 ? 224 : 288
	const floor = await attempt(minFps, duration > 20 ? 12 : 16, duration, floorDetail)
	if (floor.size <= safeBudget) return finish(floor)

	const ultraDetail = duration > 16 ? 160 : 224
	const ultra = await attempt(minFps, 10, duration, ultraDetail)
	if (ultra.size <= safeBudget) return finish(ultra)

	let clip = Math.max(2, Math.min(duration - 0.3, (safeBudget / (ultra.size / duration)) * 0.94))
	let bestTrim = ultra
	for (let tries = 0; tries < 2 && clip >= 2; tries++) {
		const cand = await attempt(Math.max(minFps, 6), 16, clip, ultraDetail)
		if (cand.size < bestTrim.size) bestTrim = cand
		if (cand.size <= safeBudget) return finish(cand)
		clip = Math.max(2, clip * (safeBudget / cand.size) * 0.93)
	}
	return finish(bestTrim)
}

/** Codifica uma imagem estatica respeitando o limite de ~100KB. */
async function encodeStatic(input, output, budget = STATIC_BUDGET, { startSeconds = 0, fit = 'cover', cropPos = 'center' } = {}) {
	const vf = squareFilter(null, { fit, cropPos })
	const seekArgs = startSeconds > 0 ? ['-ss', startSeconds.toFixed(3)] : []
	const mask = fit === 'circle' ? await ensureCircleMask(SIZE) : null
	let last = null
	for (const quality of [88, 76, 64, 52, 40]) {
		if (mask) {
			await runFfmpeg([
				...seekArgs,
				'-i', input,
				'-i', mask,
				'-frames:v', '1',
				'-an',
				'-c:v', 'libwebp',
				'-lossless', '0',
				'-q:v', String(quality),
				'-compression_level', '6',
				'-filter_complex', `[0:v]${vf}[v];[v][1:v]alphamerge`,
				output,
			])
		} else {
			await runFfmpeg([
				...seekArgs,
				'-i', input,
				'-frames:v', '1',
				'-an',
				'-c:v', 'libwebp',
				'-lossless', '0',
				'-q:v', String(quality),
				'-compression_level', '6',
				'-vf', vf,
				output,
			])
		}
		last = { quality, size: fs.statSync(output).size }
		if (last.size <= budget) return last
	}
	return last
}

/** Metadados EXIF no formato esperado pelo WhatsApp. */
function buildMetadata(options) {
	const pack = options.pack || config.media.stickerPack
	const author = options.author || config.media.stickerAuthor
	return stickerMetadata({
		pack,
		author,
		emojis: options.emojis,
		packId: options.packId || `com.zapforge.${Buffer.from(pack).toString('hex').slice(0, 16)}`,
	})
}

/**
 * Fecha a figurinha: grava o EXIF (pacote/autor) e confere o container antes de
 * entregar. Um WebP malformado sobe normalmente, mas o WhatsApp nao consegue
 * baixar (a figurinha fica cinza), entao e melhor falhar aqui com o motivo.
 */
function finalizeWebp(raw, options) {
	const buffer = config.media.stickerExif ? attachExif(raw, buildMetadata(options)) : raw
	const problems = webpProblems(buffer)
	if (problems.length) throw new Error(`webp invalido para figurinha: ${problems.join('; ')}`)
	return buffer
}

/**
 * Gera a figurinha a partir de uma imagem estatica.
 * @returns {Promise<{ buffer: Buffer, animated: false, size: number, quality: number }>}
 */
export async function stickerFromImage(input, options = {}) {
	const output = tempPath('.webp', 'stk')
	try {
		const result = await encodeStatic(input, output, options.budget || STATIC_BUDGET, {
			startSeconds: options.startSeconds || 0,
			fit: options.fit || 'cover',
			cropPos: options.cropPos || 'center',
		})
		const buffer = finalizeWebp(fs.readFileSync(output), options)
		return { buffer, animated: false, size: buffer.length, quality: result.quality, width: SIZE, height: SIZE }
	} finally {
		removeFiles(output)
	}
}

/**
 * Gera a figurinha animada.
 * @param {string} input
 * @param {{ duration?: number, maxSeconds?: number, startSeconds?: number, fit?: 'cover'|'contain'|'circle', cropPos?: 'center'|'top'|'bottom', budget?: number, fps?: number, _probeInfo?: object } & object} options
 */
export async function stickerFromAnimation(input, options = {}) {
	const maxSeconds = options.maxSeconds ?? config.media.stickerMaxSeconds
	const budget = options.budget ?? config.media.stickerBudgetBytes
	const probeInfo = options._probeInfo ?? (await probe(input).catch(() => null))
	const startSeconds = Math.max(0, Number(options.startSeconds) || 0)
	const sourceTotal = options.duration ?? probeInfo?.duration ?? 5
	const available = Math.max(0.5, sourceTotal - startSeconds)
	const duration = Math.min(available, maxSeconds)
	// Evita duplicar quadros se o video de origem ja e <= 24fps (mais qualidade no mesmo teto).
	const sourceFps = probeInfo?.fps ? Math.max(10, Math.round(probeInfo.fps)) : FPS_CEILING
	const targetFps = Math.min(options.fps ?? FPS_CEILING, sourceFps)
	const output = tempPath('.webp', 'stk')
	try {
		const result = await encodeAnimationWithinBudget(input, output, duration, budget, targetFps, {
			startSeconds,
			fit: options.fit || 'cover',
			cropPos: options.cropPos || 'center',
		})
		const buffer = finalizeWebp(fs.readFileSync(output), options)
		return {
			buffer,
			animated: true,
			size: buffer.length,
			fps: result.fps,
			quality: result.quality,
			duration: result.clip,
			sourceDuration: sourceTotal,
			trimmed: result.clip < duration - 0.05,
			width: SIZE,
			height: SIZE,
		}
	} finally {
		removeFiles(output)
	}
}

/**
 * Decide o caminho (estatico ou animado) a partir do proprio arquivo e gera a
 * figurinha. Fotos e videos usam recorte 1:1 (`cover`) por padrao para encaixar
 * perfeito no quadrado; imagens estaticas com transparencia mantem `contain`.
 *
 * @param {string} input Caminho do arquivo local.
 * @param {object} [options] pack/author/emojis/maxSeconds/startSeconds/fit/cropPos/_probeInfo...
 */
export async function buildSticker(input, options = {}) {
	if (isWebpFile(input)) {
		const info = parseWebp(fs.readFileSync(input))
		const fit = options.fit || 'contain'
		if (info && (info.animated || info.frames > 1)) {
			const intermediate = await animatedWebpToIntermediate(input, { preserveAlpha: true })
			if (intermediate) {
				try {
					return await stickerFromAnimation(intermediate, { ...options, fit, duration: info.duration || options.duration })
				} finally {
					removeFiles(intermediate)
				}
			}
			return stickerFromAnimation(input, { ...options, fit, duration: info.duration || options.duration })
		}
		return stickerFromImage(input, { ...options, fit })
	}

	const info = options._probeInfo ?? (await probe(input))
	// Fotos transparentes (PNG sem fundo) mantem contornos por padrao; videos/fotos comuns encaixam no quadrado 1:1.
	const defaultFit = !info.animated && info.hasAlpha ? 'contain' : 'cover'
	const fit = options.fit || defaultFit
	if (info.animated && (info.duration ?? 0) > 0.08) {
		return stickerFromAnimation(input, { ...options, fit, duration: info.duration ?? options.duration, _probeInfo: info })
	}
	return stickerFromImage(input, { ...options, fit })
}

/** Detecta WebP pela assinatura do arquivo (sem depender da extensao). */
function isWebpFile(file) {
	let fd
	try {
		fd = fs.openSync(file, 'r')
		const head = Buffer.alloc(12)
		fs.readSync(fd, head, 0, 12, 0)
		return isWebp(head)
	} catch {
		return false
	} finally {
		if (fd !== undefined) fs.closeSync(fd)
	}
}

export { STATIC_BUDGET, FPS_CEILING }
