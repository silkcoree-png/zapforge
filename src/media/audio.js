/**
 * Extracao da faixa de audio das figurinhas com som.
 *
 * O objetivo e um arquivo Ogg/Opus mono, com exatamente a mesma duracao da
 * animacao da figurinha (o WhatsApp comeca a tocar o audio junto com o quadro
 * 0, entao qualquer diferenca aparece como dessincronia).
 *
 * Os modos disponiveis existem por um motivo pratico: o decoder dos diferentes
 * clientes reage de formas distintas a timestamps iniciais e a trilhas
 * multiplas, entao o modo `wav48` (padrao) decodifica para PCM limpo em 48kHz,
 * completa com silencio ate a duracao exata e so entao codifica em Opus.
 */

import fs from 'node:fs'
import { runFfmpeg, runFfmpegBuffer } from './ffmpeg.js'
import { removeFiles } from '../utils/helpers.js'

export const AUDIO_MODES = ['direct', 'clean', 'wav48', 'wav16', 'voip']

/**
 * Extrai `duration` segundos de audio para um arquivo Ogg/Opus.
 *
 * @param {string} input Video de origem.
 * @param {string} output Destino ".ogg".
 * @param {number} duration Segundos.
 * @param {{ mode?: string, kbps?: number, leadMs?: number, gainDb?: number }} [options]
 */
export async function extractOpus(input, output, duration, options = {}) {
	const { mode = 'wav48', kbps = 32, leadMs = 0, gainDb = 0 } = options
	const seconds = duration.toFixed(3)
	const gain = gainDb ? [`volume=${gainDb}dB`] : []

	if (mode === 'direct') {
		await runFfmpeg([
			'-t', seconds, '-i', input,
			'-vn', '-c:a', 'libopus', '-b:a', `${kbps}k`, '-ar', '48000', '-ac', '1',
			...gain, output,
		])
		return output
	}

	if (mode === 'clean') {
		await runFfmpeg([
			...(leadMs > 0 ? ['-ss', (leadMs / 1000).toFixed(3)] : []),
			'-i', input,
			'-t', seconds,
			'-vn', '-map', '0:a:0',
			'-af', ['aresample=48000:first_pts=0', `apad=whole_dur=${seconds}`, ...gain].join(','),
			'-ac', '1', '-c:a', 'libopus', '-b:a', `${kbps}k`,
			'-avoid_negative_ts', 'make_zero', '-map_metadata', '-1',
			output,
		])
		return output
	}

	if (!AUDIO_MODES.includes(mode)) throw new Error(`modo de audio desconhecido: ${mode}`)

	const sampleRate = mode === 'wav16' ? 16_000 : 48_000
	const intermediate = `${output}.pcm.wav`
	try {
		await runFfmpeg([
			...(leadMs > 0 ? ['-ss', (leadMs / 1000).toFixed(3)] : []),
			'-i', input,
			'-vn', '-map', '0:a:0',
			'-af', [`aresample=${sampleRate}:first_pts=0`, `apad=whole_dur=${seconds}`, ...gain].join(','),
			'-ac', '1', '-c:a', 'pcm_s16le', '-t', seconds,
			intermediate,
		])

		const encodeArgs =
			mode === 'wav16'
				? ['-b:a', '24k']
				: mode === 'voip'
					? ['-b:a', '24k', '-application', 'voip']
					: ['-b:a', `${kbps}k`]

		await runFfmpeg(['-i', intermediate, '-c:a', 'libopus', ...encodeArgs, '-map_metadata', '-1', output])
	} finally {
		removeFiles(intermediate)
	}
	return output
}

/**
 * Reduz PCM mono s16le a `bars` valores de volume (0-100), com o mais alto
 * sempre em 100. Funcao pura — a barra desenhada pelo WhatsApp no player.
 *
 * @param {Buffer} pcm
 * @param {number} [bars]
 * @returns {Uint8Array}
 */
export function waveformFromPcm(pcm, bars = 64) {
	const samples = Math.floor(pcm.length / 2)
	const levels = new Array(bars).fill(0)
	if (samples === 0) return Uint8Array.from(levels)

	const perBar = Math.max(1, Math.floor(samples / bars))
	for (let bar = 0; bar < bars; bar++) {
		const from = bar * perBar
		const to = Math.min(samples, from + perBar)
		let sum = 0
		for (let index = from; index < to; index++) sum += Math.abs(pcm.readInt16LE(index * 2))
		levels[bar] = to > from ? sum / (to - from) : 0
	}
	const peak = Math.max(...levels) || 1
	return Uint8Array.from(levels.map((value) => Math.round((value / peak) * 100)))
}

/**
 * Calcula a waveform de 64 barras de um arquivo de audio.
 * @param {string} file
 * @returns {Promise<Uint8Array>}
 */
export async function computeWaveform(file) {
	const pcm = await runFfmpegBuffer(['-i', file, '-vn', '-f', 's16le', '-ac', '1', '-ar', '8000', '-'])
	return waveformFromPcm(pcm)
}

/** Duracao real do Ogg/Opus gerado (confere se bateu com a animacao). */
export async function opusDuration(file) {
	const { runFfprobeJson } = await import('./ffmpeg.js')
	const info = await runFfprobeJson(['-show_entries', 'format=duration', file])
	return Number.parseFloat(info.format?.duration) || 0
}

/** Descarta um audio (usado quando o video nao tem trilha sonora). */
export function hasAudioTrack(info) {
	return Boolean(info?.hasAudio)
}

/** Le o arquivo inteiro em memoria (o envio precisa do Buffer completo). */
export const readFile = (file) => fs.readFileSync(file)
