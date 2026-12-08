/**
 * Leitor de protobuf sem schema.
 *
 * As mensagens do WhatsApp sao protobuf. O Baileys decodifica com um schema
 * gerado, que descarta silenciosamente qualquer campo que nao conhece — como o
 * audio embutido na figurinha com som (campo 26 de `StickerMessage`). Este
 * modulo caminha pelo formato de wire cru, permitindo inspecionar e conferir
 * esses campos depois de codificar a mensagem.
 */

const WIRE = { VARINT: 0, FIXED64: 1, BYTES: 2, FIXED32: 5 }

/** Le um varint base-128. */
export function readVarint(buffer, position) {
	let result = 0n
	let shift = 0n
	for (;;) {
		const byte = buffer[position++]
		if (byte === undefined) throw new Error('fim inesperado do buffer')
		result |= BigInt(byte & 0x7f) << shift
		if (!(byte & 0x80)) return [result, position]
		shift += 7n
	}
}

/**
 * @typedef {object} RawField
 * @property {number} field
 * @property {'varint'|'fixed64'|'fixed32'|'bytes'} type
 * @property {string} [value]
 * @property {number} [length]
 * @property {Buffer} [payload]
 */

/**
 * Separa uma mensagem protobuf em seus campos de primeiro nivel.
 * @param {Buffer} buffer
 * @returns {RawField[]}
 */
export function parseRawFields(buffer) {
	/** @type {RawField[]} */
	const fields = []
	let position = 0
	while (position < buffer.length) {
		let tag
		;[tag, position] = readVarint(buffer, position)
		const field = Number(tag >> 3n)
		const wire = Number(tag & 7n)
		if (field === 0) throw new Error('numero de campo invalido (0)')

		if (wire === WIRE.VARINT) {
			let value
			;[value, position] = readVarint(buffer, position)
			fields.push({ field, type: 'varint', value: value.toString() })
		} else if (wire === WIRE.FIXED64 || wire === WIRE.FIXED32) {
			const size = wire === WIRE.FIXED64 ? 8 : 4
			if (position + size > buffer.length) throw new Error('fim inesperado do buffer')
			fields.push({ field, type: wire === WIRE.FIXED64 ? 'fixed64' : 'fixed32' })
			position += size
		} else if (wire === WIRE.BYTES) {
			let length
			;[length, position] = readVarint(buffer, position)
			const size = Number(length)
			if (position + size > buffer.length) throw new Error('fim inesperado do buffer')
			fields.push({ field, type: 'bytes', length: size, payload: buffer.subarray(position, position + size) })
			position += size
		} else {
			throw new Error(`wire type nao suportado: ${wire}`)
		}
	}
	return fields
}

/** Primeiro campo length-delimited com o numero dado. */
export const findBytesField = (fields, number) => fields.find((entry) => entry.field === number && entry.type === 'bytes')

/** Primeiro campo varint com o numero dado, como number. */
export function findVarint(fields, number) {
	const found = fields.find((entry) => entry.field === number && entry.type === 'varint')
	return found ? Number(found.value) : null
}

/**
 * Arvore legivel de uma mensagem crua. URLs e caminhos de midia sao ocultados,
 * assim como chaves e hashes — a saida pode ser compartilhada sem vazar nada.
 *
 * @param {Buffer} buffer
 * @param {string} [indent]
 * @returns {string}
 */
export function describeRawFields(buffer, indent = '') {
	const lines = []
	for (const entry of parseRawFields(buffer)) {
		if (entry.type !== 'bytes') {
			lines.push(`${indent}#${entry.field} ${entry.type}${entry.value ? ` = ${entry.value}` : ''}`)
			continue
		}
		const payload = entry.payload
		const text = payload.toString('utf8')
		if (/^[\x20-\x7e]+$/.test(text) && entry.length < 400) {
			const sensitive = /^https?:|^\/[ov]\//.test(text)
			lines.push(`${indent}#${entry.field} text(${entry.length}) = ${sensitive ? '<url oculta>' : JSON.stringify(text)}`)
			continue
		}
		let nested = false
		try {
			if (entry.length > 1) {
				parseRawFields(payload)
				nested = true
			}
		} catch {
			/* nao e uma mensagem aninhada */
		}
		if (nested) lines.push(`${indent}#${entry.field} message(${entry.length}) {`, describeRawFields(payload, `${indent}  `), `${indent}}`)
		else lines.push(`${indent}#${entry.field} bytes(${entry.length}) <oculto>`)
	}
	return lines.join('\n')
}
