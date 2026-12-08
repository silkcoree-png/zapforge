/**
 * Persistencia simples em JSON.
 *
 * Um arquivo por "colecao" (settings, warns, stats, groups), com escrita
 * adiada (debounce) para nao tocar no disco a cada mensagem.
 */

import fs from 'node:fs'
import path from 'node:path'
import config from './config.js'
import { log } from './logger.js'

class JsonStore {
	/**
	 * @param {string} name Nome do arquivo (sem extensao).
	 * @param {object} defaults Estado inicial quando o arquivo nao existe.
	 */
	constructor(name, defaults = {}) {
		this.file = path.join(config.dataDir, `${name}.json`)
		this.defaults = defaults
		this.loadFailed = false
		this.data = this.#load()
		this.timer = null
	}

	#load() {
		let raw
		try {
			raw = fs.readFileSync(this.file, 'utf8')
		} catch (error) {
			if (error.code === 'ENOENT') return structuredClone(this.defaults)
			this.loadFailed = true
			log.error(`nao consegui ler ${path.basename(this.file)}: ${error.message}; os dados nao serao sobrescritos`)
			return structuredClone(this.defaults)
		}

		try {
			const parsed = JSON.parse(raw)
			if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
				throw new Error('a raiz do JSON precisa ser um objeto')
			}
			return { ...structuredClone(this.defaults), ...parsed }
		} catch (error) {
			const backup = `${this.file}.corrupt-${Date.now()}`
			try {
				fs.copyFileSync(this.file, backup)
				log.warn(`${path.basename(this.file)} esta invalido (${error.message}); copia preservada em ${path.basename(backup)}`)
			} catch (backupError) {
				this.loadFailed = true
				log.error(`nao consegui preservar ${path.basename(this.file)} (${backupError.message}); os dados nao serao sobrescritos`)
			}
			return structuredClone(this.defaults)
		}
	}

	/** Le uma chave (aceita caminho com ponto, ex.: "a.b"). */
	get(key, fallback) {
		if (!key) return this.data
		const value = key.split('.').reduce((acc, part) => (acc == null ? acc : acc[part]), this.data)
		return value === undefined ? fallback : value
	}

	/** Escreve uma chave e agenda a persistencia. */
	set(key, value) {
		const parts = key.split('.')
		const last = parts.pop()
		let target = this.data
		for (const part of parts) {
			if (typeof target[part] !== 'object' || target[part] === null) target[part] = {}
			target = target[part]
		}
		target[last] = value
		this.#schedule()
		return value
	}

	/** Atualiza o objeto inteiro (merge raso). */
	update(patch) {
		this.data = { ...this.data, ...patch }
		this.#schedule()
		return this.data
	}

	#schedule() {
		if (this.timer) clearTimeout(this.timer)
		this.timer = setTimeout(() => this.flush(), 1500)
		this.timer.unref?.()
	}

	/** Grava imediatamente. */
	flush() {
		if (this.loadFailed) return
		try {
			fs.writeFileSync(this.file, JSON.stringify(this.data, null, 2))
		} catch (error) {
			log.warn(`nao consegui salvar ${path.basename(this.file)}: ${error.message}`)
		}
	}
}

const toNumberMap = (obj) => Object.fromEntries(Object.entries(obj || {}).map(([k, v]) => [k, Number(v) || 0]))

export const settings = new JsonStore('settings', {
	prefix: config.prefixes[0],
	mode: config.selfMode ? 'self' : 'public',
	ownerNoPrefix: config.ownerNoPrefix,
	stickerPack: config.media.stickerPack,
	stickerAuthor: config.media.stickerAuthor,
})

export const groupStore = new JsonStore('groups', {
	antilink: {},
	welcome: {},
})

export const warnStore = new JsonStore('warns', {
	counts: {},
})

export const statsStore = new JsonStore('stats', {
	messages: 0,
	commands: {},
	downloads: {},
	stickers: 0,
	soundStickers: 0,
	perDay: {},
})

export const remindersStore = new JsonStore('reminders', {
	items: [],
})

/** Incrementa o contador de um comando. */
export function countCommand(name) {
	const counts = statsStore.get('commands', {})
	counts[name] = (counts[name] || 0) + 1
	statsStore.set('commands', counts)
	const day = new Date().toISOString().slice(0, 10)
	const perDay = statsStore.get('perDay', {})
	perDay[day] = (perDay[day] || 0) + 1
	statsStore.set('perDay', perDay)
}

/** Incrementa o contador de downloads por plataforma. */
export function countDownload(platform) {
	const counts = statsStore.get('downloads', {})
	counts[platform] = (counts[platform] || 0) + 1
	statsStore.set('downloads', counts)
}

/** Contadores de aviso (warn) por grupo e usuario. */
export function addWarn(groupId, userId) {
	const counts = warnStore.get('counts', {})
	counts[groupId] ||= {}
	counts[groupId][userId] = (counts[groupId][userId] || 0) + 1
	warnStore.set('counts', counts)
	return counts[groupId][userId]
}

export function getWarns(groupId, userId) {
	return toNumberMap(warnStore.get('counts', {})[groupId])[userId] || 0
}

export function clearWarns(groupId, userId) {
	const counts = warnStore.get('counts', {})
	if (counts[groupId]) {
		if (userId) delete counts[groupId][userId]
		else delete counts[groupId]
		warnStore.set('counts', counts)
	}
}

export function groupSettings(groupId) {
	const state = groupStore.get('antilink', {})
	const welcome = groupStore.get('welcome', {})
	return {
		antilink: state[groupId] ?? config.group.antilinkDefault,
		welcome: welcome[groupId] || { enabled: false, message: '' },
	}
}

export function setGroupSetting(groupId, key, value) {
	const state = groupStore.get(key, {})
	state[groupId] = value
	groupStore.set(key, state)
	return value
}

/** Persiste tudo antes de sair. */
export function flushAll() {
	for (const store of [settings, groupStore, warnStore, statsStore, remindersStore]) store.flush()
}
