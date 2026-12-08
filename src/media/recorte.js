/**
 * Recorte de midia por tempo — o "do minuto X ao minuto Y".
 *
 * O dono escreve o trecho depois do link/termo, no formato inicio-fim:
 *
 *   10s-80s       do segundo 10 ao 80
 *   0:30-1:20     de 30s a 1min20s
 *   1.22m-2m      de 1min22s a 2min
 *   1h-1h30m      de 1h a 1h30
 *   -80s          do comeco ate 80s
 *   10s-          de 10s ate o fim
 *
 * O ponto separa a unidade menor: `1.22m` = 1min e 22s (do mesmo jeito que
 * `1.22h` = 1h e 22min). Sem o hifen, so um numero depois de um LINK vira
 * tempo — assim "2000" numa busca continua sendo o termo "2000".
 */

import fs from 'node:fs'
import { humanTime, removeFiles, tempPath } from '../utils/helpers.js'
import { runFfmpeg } from './ffmpeg.js'

const URL_RE = /https?:\/\/[^\s<>"']+/i

const TOKEN = String.raw`\d+h\d{1,2}m\d{1,2}s|\d+h\d{1,2}m|\d+h\d{1,2}|\d+m\d{1,2}s|\d{1,3}:\d{1,2}(?::\d{1,2})?|\d+(?:\.\d{1,2})?[hms]|\d+(?:\.\d{1,2})?`
const RANGE_RE = new RegExp(`(${TOKEN})\\s*(?:-|~|\\.\\.|ate|até)\\s*(${TOKEN})`, 'i')
const SO_INI_RE = new RegExp(`(${TOKEN})\\s*(?:-|~|\\.\\.)\\s*$`, 'i')
const SO_FIM_RE = new RegExp(`^\\s*(?:-|~|\\.\\.)\\s*(${TOKEN})\\s*$`, 'i')

/**
 * Converte um texto de tempo em segundos.
 * Aceita `30`, `30s`, `5m`, `1.22m`, `1h`, `1.30h`, `2:30`, `1:02:03`.
 * @returns {number|null}
 */
export function parseTempo(input) {
	const t = String(input ?? '')
		.trim()
		.toLowerCase()
		.replace(/\s+/g, '')
	if (!t) return null

	let m
	// compostos: 1h30m, 1h30m05s, 1h30, 2m30s
	if ((m = /^(\d+)h(\d{1,2})m(\d{1,2})s$/.exec(t))) return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3])
	if ((m = /^(\d+)h(\d{1,2})m$/.exec(t))) return Number(m[1]) * 3600 + Number(m[2]) * 60
	if ((m = /^(\d+)h(\d{1,2})$/.exec(t))) return Number(m[1]) * 3600 + Number(m[2]) * 60
	if ((m = /^(\d+)m(\d{1,2})s$/.exec(t))) return Number(m[1]) * 60 + Number(m[2])
	if ((m = /^(\d{1,3}):(\d{1,2}):(\d{1,2})$/.exec(t))) return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3])
	if ((m = /^(\d{1,3}):(\d{1,2})$/.exec(t))) return Number(m[1]) * 60 + Number(m[2])

	// `1.22h` -> 1h22min / `1.22m` -> 1min22s: o ponto separa a unidade menor.
	if ((m = /^(\d+(?:\.\d{1,2})?)h$/.exec(t))) {
		const [h, resto] = t.slice(0, -1).split('.')
		return Number(h) * 3600 + (resto ? Number(resto.padEnd(2, '0')) * 60 : 0)
	}
	if ((m = /^(\d+(?:\.\d{1,2})?)m$/.exec(t))) {
		const [min, seg] = t.slice(0, -1).split('.')
		return Number(min) * 60 + (seg ? Number(seg) : 0)
	}
	if ((m = /^(\d+)s$/.exec(t))) return Number(m[1])
	if (/^\d+$/.test(t)) return Number(t)
	return null
}

/** Deixa o par em ordem e descarta valores impossiveis. */
function normalizar(inicio, fim, texto) {
	if (inicio != null && (!Number.isFinite(inicio) || inicio < 0)) inicio = null
	if (fim != null && (!Number.isFinite(fim) || fim <= 0)) fim = null
	if (inicio != null && fim != null && fim <= inicio) [inicio, fim] = [fim, inicio]
	if (inicio == null && fim == null) return null
	return { inicio, fim, texto }
}

/**
 * Acha o recorte dentro do texto do comando e devolve os segundos + o texto
 * que sobra (sem o link e sem o trecho), para o termo de busca continuar certo.
 *
 * @param {string} argText texto dos argumentos do comando
 * @returns {{ inicio: number|null, fim: number|null, texto: string }|null}
 */
export function extrairRecorte(argText) {
	const bruto = String(argText ?? '')
	const semUrl = bruto.replace(URL_RE, ' ').replace(/\s+/g, ' ').trim()

	// 1) inicio-fim (com ou sem unidades)
	let m = semUrl.match(RANGE_RE)
	if (m) {
		const recorte = normalizar(parseTempo(m[1]), parseTempo(m[2]), semUrl.replace(m[0], ' ').replace(/\s+/g, ' ').trim())
		if (recorte) return recorte
	}

	// 2) aberto: "10s-" (de 10s ate o fim) ou "-80s" (do comeco ate 80s)
	m = semUrl.match(SO_INI_RE)
	if (m) {
		const recorte = normalizar(parseTempo(m[1]), null, semUrl.replace(m[0], ' ').replace(/\s+/g, ' ').trim())
		if (recorte) return recorte
	}
	m = semUrl.match(SO_FIM_RE)
	if (m) {
		const recorte = normalizar(null, parseTempo(m[1]), semUrl.replace(m[0], ' ').replace(/\s+/g, ' ').trim())
		if (recorte) return recorte
	}

	// 3) sem hifen so vale quando veio um LINK junto (para nao comer termo de busca).
	if (URL_RE.test(bruto)) {
		const tokens = semUrl.split(' ').filter(Boolean)
		const tempos = tokens.map((tk) => ({ tk, s: parseTempo(tk) })).filter((x) => x.s !== null)
		const resto = tokens.filter((tk) => parseTempo(tk) === null).join(' ').trim()
		if (tempos.length === 1) return normalizar(tempos[0].s, null, resto)
		if (tempos.length >= 2) return normalizar(tempos[0].s, tempos[1].s, resto)
	}

	return null
}

/** Hora no formato que o yt-dlp entende (HH:MM:SS). */
const hms = (segundos) => {
	const total = Math.max(0, Math.floor(segundos))
	const h = Math.floor(total / 3600)
	const m = Math.floor((total % 3600) / 60)
	const s = total % 60
	return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
}

/** Argumento de `--download-sections` para o recorte (ex.: `*00:00:10-00:01:20`). */
export const secaoYtDlp = ({ inicio, fim }) => `*${inicio != null ? hms(inicio) : '0'}-${fim != null ? hms(fim) : 'inf'}`

/** Texto curto do recorte para o cartao: `0:10 - 1:20`. */
export function rotuloRecorte({ inicio, fim } = {}) {
	if (!inicio && !fim) return ''
	const de = humanTime(inicio || 0)
	const ate = fim ? humanTime(fim) : 'fim'
	return `${de} - ${ate}`
}

/**
 * Corta um arquivo de audio ja baixado, reencodando em MP3.
 * Usado quando o site nao aceita `--download-sections` (ou quando o item veio
 * de uma URL direta). Devolve o caminho do novo arquivo; quem chamou apaga.
 *
 * @param {string} file
 * @param {{ inicio: number|null, fim: number|null }} recorte
 * @returns {Promise<string>}
 */
export async function cortarAudio(file, { inicio = null, fim = null } = {}) {
	if (inicio == null && fim == null) return file
	const out = tempPath('.mp3', 'corte')
	const args = ['-ss', String(inicio ?? 0), '-i', file]
	if (fim != null) args.push('-t', String(Math.max(0.1, fim - (inicio ?? 0))))
	args.push('-vn', '-c:a', 'libmp3lame', '-q:a', '2', out)
	try {
		await runFfmpeg(args)
		if (!fs.existsSync(out) || fs.statSync(out).size === 0) throw new Error('o recorte saiu vazio')
		return out
	} catch (error) {
		removeFiles(out)
		throw error
	}
}