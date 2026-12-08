/**
 * Cliente do modelo (API compativel com OpenAI — Token Harbor).
 *
 * Um unico ponto de contato com a IA. O auto-reparo e os comandos `.ai` passam
 * tudo por aqui, entao timeout, chave e modelo ficam num lugar so.
 */

import config from '../config.js'
import { HttpError } from '../utils/helpers.js'

/** A IA esta configurada e ligada? */
export function aiReady() {
	return Boolean(config.ai.enabled && config.ai.apiKey)
}

/**
 * Manda uma conversa pro modelo e devolve o texto da resposta.
 *
 * @param {Array<{role: 'system'|'user'|'assistant', content: string}>} messages
 * @param {{ temperature?: number, maxTokens?: number, json?: boolean, timeout?: number }} [options]
 * @returns {Promise<{ text: string, usage: object|null }>}
 */
export async function chat(messages, options = {}) {
	const apiKey = (options.apiKey || config.ai.apiKey || '').trim()
	const baseUrl = (options.baseUrl || config.ai.baseUrl || 'https://tokenharbor.ai/v1').replace(/\/?$/, '')
	const model = options.model || config.ai.model
	if (!apiKey || (!options.apiKey && !config.ai.enabled)) throw new Error('IA desligada — defina AI_API_KEY no .env')

	const timeout = options.timeout ?? config.ai.timeoutMs
	const controller = new AbortController()
	const timer = setTimeout(() => controller.abort(), timeout)

	try {
		const response = await fetch(`${baseUrl}/chat/completions`, {
			method: 'POST',
			headers: {
				'Content-Type': 'application/json',
				Authorization: `Bearer ${apiKey}`,
			},
			body: JSON.stringify({
				model,
				messages,
				temperature: options.temperature ?? 0.2,
				max_tokens: options.maxTokens ?? config.ai.maxTokens,
				// Alguns modelos do Token Harbor aceitam o modo JSON nativo; se
				// recusarem, o parse tolerante abaixo ainda resolve.
				...(options.json ? { response_format: { type: 'json_object' } } : {}),
			}),
			signal: controller.signal,
		})

		const body = await response.text()
		if (!response.ok) throw new HttpError(`a IA respondeu HTTP ${response.status}`, response.status, body)

		let json
		try {
			json = JSON.parse(body)
		} catch {
			throw new HttpError('a resposta da IA nao e JSON valido', response.status, body)
		}

		const text = json.choices?.[0]?.message?.content ?? ''
		if (!text) throw new Error('a IA respondeu vazio')
		return { text, usage: json.usage || null }
	} catch (error) {
		if (error.name === 'AbortError') throw new Error(`a IA demorou mais de ${Math.round(timeout / 1000)}s para responder`)
		throw error
	} finally {
		clearTimeout(timer)
	}
}

/**
 * Extrai um objeto JSON da resposta, mesmo que venha cercado de ```json ou de
 * texto solto (modelo pequeno as vezes "enfeita" a saida).
 *
 * @param {string} text
 * @returns {object|null}
 */
export function parseJsonLoose(text) {
	if (!text) return null
	const cleaned = String(text)
		.replace(/^\s*```(?:json)?\s*/i, '')
		.replace(/\s*```\s*$/i, '')
		.trim()
	try {
		return JSON.parse(cleaned)
	} catch {
		/* tenta achar o primeiro bloco { ... } */
	}
	const start = cleaned.indexOf('{')
	const end = cleaned.lastIndexOf('}')
	if (start !== -1 && end > start) {
		try {
			return JSON.parse(cleaned.slice(start, end + 1))
		} catch {
			return null
		}
	}
	return null
}