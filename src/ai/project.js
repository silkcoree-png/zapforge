/**
 * Acesso seguro aos arquivos do proprio projeto.
 *
 * Regras (valem para leitura E escrita feitas pela IA):
 *   - so dentro de src/ e scripts/;
 *   - nunca .env, session/, node_modules/, bin/, data/, _backup/ ou .git;
 *   - toda escrita guarda backup do arquivo original antes.
 *
 * Isso evita que um reparo maluco apague a sessao, vaze a chave ou mexa no
 * executavel do yt-dlp.
 */

import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import config from '../config.js'
import { log } from '../logger.js'

/** Diretorios em que a IA pode ler e escrever. */
const EDITABLE = ['src', 'scripts']

/** Qualquer caminho que contenha um destes segmentos e recusado. */
const BLOCKED = /(^|[/\\])(\.env[^/\\]*|node_modules|session|bin|_backup|data|\.git)([/\\]|$)/i

/** Teto de leitura por arquivo (evita estourar o contexto com um arquivo enorme). */
const MAX_FILE_BYTES = 200 * 1024

/** Caminho relativo seguro, ou null se estiver fora da area permitida. */
export function safeRelPath(relPath) {
	const clean = String(relPath || '')
		.replace(/\\/g, '/')
		.replace(/^\.?\//, '')
		.trim()
	if (!clean || clean.includes('..') || path.isAbsolute(clean)) return null
	if (clean.startsWith('/')) return null
	if (BLOCKED.test(clean)) return null
	if (!EDITABLE.includes(clean.split('/')[0])) return null
	if (!/\.(js|json|md)$/i.test(clean)) return null
	return clean
}

/** Caminho absoluto (dentro da raiz), ou null. */
export function absolutePath(relPath) {
	const clean = safeRelPath(relPath)
	if (!clean) return null
	const abs = path.resolve(config.root, clean)
	if (!abs.startsWith(path.resolve(config.root) + path.sep)) return null
	return abs
}

/** Le um arquivo permitido (texto), ou null. */
export function readFile(relPath) {
	const abs = absolutePath(relPath)
	if (!abs || !fs.existsSync(abs)) return null
	try {
		const stat = fs.statSync(abs)
		if (!stat.isFile() || stat.size > MAX_FILE_BYTES) return null
		return fs.readFileSync(abs, 'utf8')
	} catch {
		return null
	}
}

/** Arvore dos arquivos que a IA pode enxergar (caminhos relativos, ordenados). */
export function fileTree() {
	const out = []
	for (const top of EDITABLE) {
		const dir = path.join(config.root, top)
		if (fs.existsSync(dir)) walk(dir, out)
	}
	out.push('package.json')
	return out.sort()
}

function walk(dir, out) {
	let entries
	try {
		entries = fs.readdirSync(dir, { withFileTypes: true })
	} catch {
		return
	}
	for (const entry of entries) {
		if (entry.name.startsWith('.')) continue
		const full = path.join(dir, entry.name)
		if (entry.isDirectory()) walk(full, out)
		else if (/\.(js|json)$/i.test(entry.name)) out.push(path.relative(config.root, full).replace(/\\/g, '/'))
	}
}

/** `node --check` num arquivo. Devolve o erro (curto) quando a sintaxe esta quebrada. */
export function checkSyntax(absPath) {
	const result = spawnSync(process.execPath, ['--check', absPath], { encoding: 'utf8', timeout: 20_000 })
	if (result.status === 0) return { ok: true, error: '' }
	const error = `${result.stderr || result.stdout || ''}`.split('\n').slice(0, 6).join('\n').trim()
	return { ok: false, error: error || `codigo de saida ${result.status}` }
}

/**
 * Escreve um arquivo permitido, guardando backup do original em `backupDir`.
 * @param {string} relPath
 * @param {string} content
 * @param {string} backupDir
 * @returns {{ abs: string, existed: boolean }}
 */
export function writeFile(relPath, content, backupDir) {
	const abs = absolutePath(relPath)
	if (!abs) throw new Error(`caminho nao permitido: ${relPath}`)
	const existed = fs.existsSync(abs)
	if (existed && backupDir) {
		const backup = path.join(backupDir, relPath.replace(/[/\\]/g, '__'))
		fs.mkdirSync(path.dirname(backup), { recursive: true })
		fs.copyFileSync(abs, backup)
	}
	fs.mkdirSync(path.dirname(abs), { recursive: true })
	fs.writeFileSync(abs, content)
	return { abs, existed }
}

/**
 * Restaura um arquivo a partir do backup. Se nao havia backup, o arquivo era
 * novo e e apagado.
 */
export function restoreFile(relPath, backupDir) {
	const abs = absolutePath(relPath)
	if (!abs) return
	const backup = path.join(backupDir, relPath.replace(/[/\\]/g, '__'))
	try {
		if (fs.existsSync(backup)) fs.copyFileSync(backup, abs)
		else fs.rmSync(abs, { force: true })
	} catch (error) {
		log.warn(`nao consegui restaurar ${relPath}: ${error.message}`)
	}
}

/** Cria a pasta de backup de um reparo. */
export function makeBackupDir() {
	const stamp = new Date().toISOString().replace(/[:.]/g, '-')
	const dir = path.join(config.root, '_backup', 'ai', stamp)
	fs.mkdirSync(dir, { recursive: true })
	return dir
}