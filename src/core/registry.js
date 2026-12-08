/**
 * Registro de comandos.
 *
 * Cada modulo em src/commands exporta um array de definicoes. O registro indexa
 * por nome e por todos os apelidos, valida os campos obrigatorios e monta o
 * menu por categoria.
 *
 * Definicao de comando:
 * {
 *   name: 'sticker',                   // nome canonico
 *   aliases: ['s', 'fig'],             // alternativos
 *   category: 'figurinhas',            // agrupamento no menu
 *   description: '...',                // explicacao curta
 *   usage: '<responda uma midia>',     // como usar
 *   example: '.s',                     // exemplo
 *   ownerOnly / groupOnly / adminOnly / botAdmin / slow / hidden: false,
 *   cooldown: 3000,                    // ms entre usos por usuario
 *   exec: async (ctx) => {}            // o comportamento
 * }
 */

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { log } from '../logger.js'

const commands = new Map()
const aliases = new Map()

const CATEGORY_ORDER = ['figurinhas', 'download', 'ferramentas', 'grupo', 'diversao', 'sistema']

/**
 * Registra um comando, validando o minimo necessario.
 * @param {object} definition
 */
export function register(definition) {
	if (!definition?.name) throw new Error('comando sem nome')
	if (typeof definition.exec !== 'function') throw new Error(`comando ${definition.name} sem exec()`)
	if (commands.has(definition.name)) throw new Error(`comando duplicado: ${definition.name}`)

	const command = {
		category: 'geral',
		aliases: [],
		description: '',
		usage: '',
		cooldown: 2500,
		ownerOnly: false,
		groupOnly: false,
		adminOnly: false,
		botAdmin: false,
		slow: false,
		hidden: false,
		...definition,
	}
	commands.set(command.name, command)

	for (const alias of command.aliases) {
		const clean = String(alias).toLowerCase()
		if (aliases.has(clean)) continue
		aliases.set(clean, command)
	}
	return command
}

/** Carrega todos os modulos de src/commands/*.js. */
export async function loadCommands({ reload = false, silent = false } = {}) {
	commands.clear()
	aliases.clear()
	const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'commands')
	const files = fs.readdirSync(dir).filter((file) => file.endsWith('.js')).sort()
	let loaded = 0
	const bust = reload ? `?t=${Date.now()}` : ''
	for (const file of files) {
		const module = await import(`${pathToFileURL(path.join(dir, file)).href}${bust}`)
		const list = module.default
		if (!Array.isArray(list)) {
			if (!silent) log.warn(`src/commands/${file} nao exporta um array de comandos; ignorado`)
			continue
		}
		for (const definition of list) {
			definition.file = `src/commands/${file}`
			register(definition)
			loaded++
		}
	}
	if (!silent) log.ok(`${loaded} comandos carregados de ${files.length} modulos`)
	return loaded
}

/** Busca por nome ou apelido. */
export function findCommand(name) {
	const clean = String(name || '').toLowerCase()
	return commands.get(clean) || aliases.get(clean) || null
}

/** Todos os comandos, ordenados por categoria. */
export function allCommands() {
	const order = (command) => {
		const index = CATEGORY_ORDER.indexOf(command.category)
		return index === -1 ? CATEGORY_ORDER.length : index
	}
	return [...commands.values()].sort((a, b) => order(a) - order(b) || a.name.localeCompare(b.name))
}

/** Comandos agrupados por categoria, na ordem definida. */
export function byCategory({ includeHidden = false } = {}) {
	const groups = new Map()
	for (const command of allCommands()) {
		if (!includeHidden && command.hidden) continue
		if (!groups.has(command.category)) groups.set(command.category, [])
		groups.get(command.category).push(command)
	}
	return groups
}

/**
 * Separa um comando colado ao argumento numerico (ex.: "ss10" -> comando "ss",
 * argumento "10"). So vale quando ha um digito, para nao capturar palavras
 * comuns que apenas comecam com o nome de um comando (ex.: ".salgado").
 * @returns {{ command: object, head: string, rest: string }|null}
 */
function splitGluedArg(name) {
	const match = /^([a-z][a-z0-9_]*?)(\d.*)$/i.exec(name)
	if (!match) return null
	const command = findCommand(match[1])
	if (!command) return null
	return { command, head: match[1], rest: match[2] }
}

/**
 * Interpreta o texto recebido e devolve comando + argumentos.
 *
 * @param {string} text
 * @param {string[]} prefixes
 * @param {boolean} allowNoPrefix
 * @returns {{ command: object, args: string[], argText: string, prefix: string, usedName: string }|null}
 */
export function resolve(text, prefixes, allowNoPrefix = false) {
	const body = String(text || '').trim()
	if (!body) return null

	const montar = (name, args, prefix) => {
		const command = findCommand(name)
		if (command) return { command, args, argText: args.join(' '), prefix, usedName: name.toLowerCase() }
		// Comando colado no argumento: ".ss10" passa a valer como ".ss 10".
		const glued = splitGluedArg(name)
		if (glued) {
			const gluedArgs = [glued.rest, ...args]
			return { command: glued.command, args: gluedArgs, argText: gluedArgs.join(' '), prefix, usedName: glued.head.toLowerCase() }
		}
		return null
	}

	for (const prefix of prefixes) {
		if (!prefix || !body.startsWith(prefix)) continue
		const [name, ...args] = body.slice(prefix.length).trim().split(/\s+/)
		return montar(name, args, prefix)
	}

	if (allowNoPrefix) {
		const [name, ...args] = body.split(/\s+/)
		return montar(name, args, '')
	}
	return null
}

function levenshtein(a, b) {
	const m = a.length
	const n = b.length
	const dp = Array.from({ length: m + 1 }, (_, i) => [i])
	for (let j = 1; j <= n; j++) dp[0][j] = j
	for (let i = 1; i <= m; i++) {
		for (let j = 1; j <= n; j++) {
			const cost = a[i - 1] === b[j - 1] ? 0 : 1
			dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost)
		}
	}
	return dp[m][n]
}

/** Sugere o comando mais parecido quando o usuario digita um typo curto. */
export function suggestCommand(input) {
	const clean = String(input || '').toLowerCase().trim()
	if (!/^[a-z0-9-]{3,20}$/.test(clean)) return null
	let best = null
	let bestDist = 3
	for (const cmd of commands.values()) {
		if (cmd.hidden) continue
		for (const cand of [cmd.name, ...(cmd.aliases || [])]) {
			if (Math.abs(cand.length - clean.length) > 2) continue
			const d = levenshtein(clean, cand)
			if (d > 0 && d < bestDist) {
				bestDist = d
				best = cand
			}
		}
	}
	return best
}

export const commandCount = () => commands.size
export const commandNames = () => [...commands.keys()]
