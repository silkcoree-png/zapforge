/**
 * Inspecao de midia com FFprobe: duracao, dimensoes, presenca de audio e
 * deteccao de animacao. Tudo o que o pipeline de figurinha precisa saber antes
 * de escolher o caminho de encode.
 */

import { runFfprobeJson, runFfmpegVerbose } from './ffmpeg.js'

/**
 * @typedef {object} MediaInfo
 * @property {number|null} duration
 * @property {number|null} width
 * @property {number|null} height
 * @property {boolean} hasAudio
 * @property {boolean} hasVideo
 * @property {boolean} animated
 * @property {string|null} videoCodec
 * @property {string|null} audioCodec
 * @property {string|null} pixFmt
 * @property {boolean} hasAlpha
 * @property {number|null} frames
 * @property {number|null} fps
 * @property {string|null} format
 */

const ANIMATED_FORMATS = new Set(['gif', 'webp', 'apng'])
const ANIMATED_CONTAINERS = new Set(['gif', 'webp', 'apng', 'mp4', 'mov', 'matroska', 'webm', 'mkv', 'avi', '3gp'])

/** Converte taxa do ffprobe ("30000/1001", "24/1") em FPS numerico. */
function parseRate(raw) {
	if (!raw) return null
	const [num, den = '1'] = String(raw).split('/')
	const n = Number.parseFloat(num)
	const d = Number.parseFloat(den)
	if (!Number.isFinite(n) || !Number.isFinite(d) || d <= 0 || n <= 0) return null
	const val = n / d
	return val > 0 && val <= 240 ? Math.round(val * 100) / 100 : null
}

/**
 * Le os dados de um arquivo de midia em uma unica chamada de ffprobe.
 * @param {string} file
 * @returns {Promise<MediaInfo>}
 */
export async function probe(file) {
	const info = await runFfprobeJson([
		'-show_entries',
		'format=duration,format_name:stream=codec_type,codec_name,pix_fmt,width,height,nb_frames,duration,avg_frame_rate,r_frame_rate',
		file,
	])
	const streams = info.streams || []
	const video = streams.find((stream) => stream.codec_type === 'video') || null
	const audio = streams.find((stream) => stream.codec_type === 'audio') || null
	const formatName = String(info.format?.format_name || '')
	const pixFmt = video?.pix_fmt ?? null
	const hasAlpha = Boolean(pixFmt && /^(yuva|rgba|bgra|argb|abgr|pal8|graya)/i.test(pixFmt))

	const containerNames = formatName.split(',').map((name) => name.trim())
	const duration = Number.parseFloat(info.format?.duration ?? video?.duration ?? '')
	const frames = video?.nb_frames ? Number.parseInt(video.nb_frames, 10) : null
	const fps = parseRate(video?.avg_frame_rate) || parseRate(video?.r_frame_rate)

	const animatedByFormat = containerNames.some((name) => ANIMATED_FORMATS.has(name))
	const animatedByFrames = Number.isFinite(frames) && frames > 1
	const animatedByContainer = containerNames.some((name) => ANIMATED_CONTAINERS.has(name))

	return {
		duration: Number.isFinite(duration) && duration > 0 ? duration : null,
		width: video?.width ?? null,
		height: video?.height ?? null,
		hasAudio: Boolean(audio),
		hasVideo: Boolean(video),
		animated: animatedByFormat || animatedByFrames || (animatedByContainer && Boolean(video)),
		videoCodec: video?.codec_name ?? null,
		audioCodec: audio?.codec_name ?? null,
		pixFmt,
		hasAlpha,
		frames,
		fps,
		format: formatName || null,
	}
}

/** Resumo de uma linha, para log. */
export function describe(info) {
	const video = info.hasVideo ? `${info.width}x${info.height} ${info.videoCodec}` : 'sem video'
	const audio = info.hasAudio ? `${info.audioCodec}` : 'sem audio'
	return `${video} | audio=${audio} | ${info.duration ? `${info.duration.toFixed(2)}s` : 'duracao desconhecida'}${info.animated ? ' | animado' : ''}`
}

/**
 * Mede o volume medio/pico de um arquivo decodificando-o por completo.
 * Serve tambem como teste de integridade: qualquer corrupcao aparece como erro.
 * @param {string} file
 */
export async function inspectLoudness(file) {
	const log = await runFfmpegVerbose(['-i', file, '-af', 'volumedetect', '-f', 'null', '-'])
	const read = (key) => {
		const match = log.match(new RegExp(`${key}:\\s*(-?[\\d.]+|-?inf) dB`))
		if (!match) return null
		return /inf/.test(match[1]) ? -Infinity : Number.parseFloat(match[1])
	}
	return {
		meanDb: read('mean_volume'),
		peakDb: read('max_volume'),
		errors: log.split('\n').filter((line) => /error|invalid|corrupt|truncat/i.test(line) && !/volumedetect/i.test(line)),
	}
}
