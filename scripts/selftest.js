#!/usr/bin/env node
/**
 * ZapForge — autoteste (`npm run selftest`).
 *
 * Verifica, sem precisar conectar no WhatsApp, as partes mais delicadas:
 *
 *   1. o ffmpeg tem libwebp + libopus;
 *   2. gera um video de teste (com video e audio) e monta a figurinha animada
 *      em WebP 512x512, conferindo o EXIF de pacote/autor;
 *   3. extrai o audio do mesmo video em Ogg/Opus;
 *   4. o teste central — monta o envelope 134 -> 1 -> 26 -> 26 da figurinha com
 *      som, confirma que o audio sobrevive ate a mensagem codificada, que o
 *      valor aninhado decodifica como AudioMessage (sem streamingSidecar) e que
 *      uma figurinha normal NAO recebe o envelope por engano;
 *   5. carrega todos os modulos de comando.
 *
 * Todo arquivo temporario e removido no final.
 */

import fs from 'node:fs'
import { randomBytes } from 'node:crypto'
import { proto } from '@whiskeysockets/baileys'
import config from '../src/config.js'
import { banner, frame, log, paint as chalk } from '../src/logger.js'
import { runFfmpeg, assertReady } from '../src/media/ffmpeg.js'
import { buildSticker } from '../src/media/sticker.js'
import { extractOpus, opusDuration } from '../src/media/audio.js'
import { probe } from '../src/media/probe.js'
import { parseWebp, readExif, webpProblems } from '../src/media/webp.js'
import {
	buildSoundStickerWrapper,
	installSoundStickerPatch,
	SOUND_STICKER_BYTES,
	SOUND_WRAPPER_FIELD,
	soundStickerAudioSize,
	STICKER_AUDIO_FIELD,
} from '../src/wa/soundSticker.js'
import { findBytesField, parseRawFields } from '../src/wa/protobuf.js'
import { findCommand, loadCommands } from '../src/core/registry.js'
import { assertPublicHttpUrl, escapeMd, humanBytes, HttpError, readBytes, removeFiles, request, tempPath } from '../src/utils/helpers.js'
import { info as ytdlpInfo } from '../src/scrape/ytdlp.js'

const MESSAGE_STICKER_FIELD = 26
const noBanner = process.argv.includes('--no-banner') || process.env.ZF_NO_BANNER === '1'

const results = []
async function step(label, fn) {
	try {
		const detail = await fn()
		results.push({ ok: true, label, detail: String(detail ?? '') })
	} catch (error) {
		results.push({ ok: false, label, detail: error.message })
	}
}

async function main() {
	if (!noBanner) banner()
	log.info('rodando o autoteste...\n', 'test')

	const cleanup = []
	const video = tempPath('.mp4', 'selftest')
	const ogg = tempPath('.ogg', 'selftest')
	cleanup.push(video, ogg)

	try {
		await step('ffmpeg com libwebp + libopus', async () => {
			const ready = await assertReady()
			if (ready.missing.length) throw new Error(`faltando: ${ready.missing.join(', ')}`)
			return ready.version.replace('ffmpeg version ', '')
		})

		await step('gera video de teste (2s, com audio)', async () => {
			await runFfmpeg([
				'-f', 'lavfi', '-i', 'testsrc=size=320x240:rate=15:duration=2',
				'-f', 'lavfi', '-i', 'sine=frequency=440:duration=2',
				'-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest',
				video,
			])
			const info = await probe(video)
			if (!info.hasVideo || !info.hasAudio) throw new Error('o video de teste nao tem video + audio')
			return `${info.width}x${info.height} · ${info.duration.toFixed(2)}s`
		})

		let sticker = null
		await step('monta a figurinha (WebP animado) e grava o EXIF', async () => {
			sticker = await buildSticker(video, { pack: 'ZapForge Test', author: 'selftest', maxSeconds: 2 })
			if (!sticker.animated) throw new Error('esperava uma animacao')
			const info = parseWebp(sticker.buffer)
			if (info.width !== 512 || info.height !== 512) throw new Error(`esperava 512x512, veio ${info.width}x${info.height}`)
			const exif = readExif(sticker.buffer)
			if (exif?.['sticker-pack-name'] !== 'ZapForge Test') throw new Error('o EXIF do pacote nao sobreviveu')

			// O que faz o WhatsApp aceitar (ou recusar) a figurinha: o container tem de
			// ficar integro e o EXIF tem de declarar o tamanho real do JSON. Sem isso o
			// cliente ve metadado invalido e a figurinha "nao baixa" no celular.
			const problems = webpProblems(sticker.buffer)
			if (problems.length) throw new Error(`container WebP fora do padrao: ${problems.join('; ')}`)
			const exifChunk = info.chunks.find((chunk) => chunk.type === 'EXIF')
			const vp8x = info.chunks.find((chunk) => chunk.type === 'VP8X')
			if (exifChunk && vp8x && !(sticker.buffer[vp8x.offset] & 0x08))
				throw new Error('a flag de EXIF do VP8X esta desligada')
			const valor = sticker.buffer.readUInt32LE(exifChunk.offset + 14)
			if (valor !== exifChunk.size - 22) throw new Error(`o EXIF declara ${valor} bytes, mas o JSON tem ${exifChunk.size - 22}`)

			return `${info.frames} quadros · ${sticker.fps}fps · ${humanBytes(sticker.buffer.length)}`
		})

		await step('extrai o audio em Ogg/Opus', async () => {
			await extractOpus(video, ogg, sticker?.duration ?? 2, { mode: 'wav48', kbps: 32 })
			const seconds = await opusDuration(ogg)
			if (!(seconds > 0.5)) throw new Error(`duracao suspeita: ${seconds}`)
			return `${seconds.toFixed(2)}s · ${humanBytes(fs.statSync(ogg).size)}`
		})

		await step('monta a figurinha com som (134 -> 1 -> 26 -> 26)', async () => {
			installSoundStickerPatch()
			const fake = (size) => randomBytes(size)

			const audioMessage = proto.Message.AudioMessage.create({
				url: 'https://example.invalid/audio',
				mimetype: config.media.audioMimetype,
				fileSha256: fake(32),
				fileLength: 1234,
				seconds: 2,
				mediaKey: fake(32),
				fileEncSha256: fake(32),
				directPath: '/o1/v/t62/example',
				mediaKeyTimestamp: Math.floor(Date.now() / 1000),
			})

			const message = proto.Message.create({
				stickerMessage: proto.Message.StickerMessage.create({
					url: 'https://example.invalid/sticker',
					fileSha256: fake(32),
					mediaKey: fake(32),
					fileEncSha256: fake(32),
					fileLength: 999,
					isAnimated: true,
					width: 512,
					height: 512,
					directPath: '/o1/v/t62/sticker',
					mediaKeyTimestamp: Math.floor(Date.now() / 1000),
				}),
			})
			message[SOUND_STICKER_BYTES] = buildSoundStickerWrapper(message.stickerMessage, audioMessage)

			const encoded = Buffer.from(proto.Message.encode(message).finish())

			// o campo 26 de cima NAO pode aparecer: o que sai e o envelope 134
			if (findBytesField(parseRawFields(encoded), MESSAGE_STICKER_FIELD))
				throw new Error('a figurinha ainda saiu no campo 26 de cima')

			const wrapper = findBytesField(parseRawFields(encoded), SOUND_WRAPPER_FIELD)
			if (!wrapper) throw new Error('o envelope 134 nao apareceu na mensagem')

			const inner = findBytesField(parseRawFields(wrapper.payload), 1)
			if (!inner) throw new Error('o FutureProofMessage nao tem o campo message (1)')

			const stickerField = findBytesField(parseRawFields(inner.payload), MESSAGE_STICKER_FIELD)
			if (!stickerField) throw new Error('a StickerMessage sumiu do envelope')

			const stickerFields = parseRawFields(stickerField.payload)
			const marker = stickerFields.find((entry) => entry.field === 24 && entry.type === 'varint')
			if (!marker || marker.value !== '0') throw new Error('o marcador (campo 24 = 0) da figurinha com som sumiu')

			const audioField = findBytesField(stickerFields, STICKER_AUDIO_FIELD)
			if (!audioField) throw new Error('o campo 26 (audio) nao esta dentro da StickerMessage')

			const decoded = proto.Message.AudioMessage.decode(audioField.payload)
			if (decoded.mimetype !== config.media.audioMimetype) throw new Error('o AudioMessage embutido nao decodifica direito')
			if (!decoded.mediaKey || decoded.seconds !== 2) throw new Error('o AudioMessage embutido nao decodifica direito')
			if (decoded.streamingSidecar) throw new Error('o audio nao deve levar streamingSidecar')

			const size = soundStickerAudioSize(encoded)
			if (size !== audioField.length) throw new Error(`tamanho do audio inconsistente (${size} != ${audioField.length})`)

			return `envelope 134 com ${humanBytes(size)} de audio (decodifica ok)`
		})

		await step('figurinha normal sai intacta, sem envelope de som', async () => {
			const fileSha256 = randomBytes(32)
			const message = proto.Message.create({
				stickerMessage: proto.Message.StickerMessage.create({ fileSha256, isAnimated: false, width: 512, height: 512 }),
			})
			const encoded = Buffer.from(proto.Message.encode(message).finish())
			if (soundStickerAudioSize(encoded) !== null) throw new Error('uma figurinha comum recebeu o envelope de som')
			if (!findBytesField(parseRawFields(encoded), MESSAGE_STICKER_FIELD))
				throw new Error('a figurinha comum perdeu o campo 26')
			return 'campo 26 no lugar, sem envelope, como esperado'
		})

		await step('escapa caracteres especiais do WhatsApp', async () => {
			const escaped = escapeMd('*_~`\\')
			if (escaped !== '\\*\\_\\~\\`\\\\') throw new Error(`resultado inesperado: ${escaped}`)
			return 'Markdown escapado sem alterar o texto'
		})

		await step('limita downloads em buffer durante a leitura', async () => {
			let failure
			try {
				await readBytes(new Response(Buffer.alloc(4096, 1)), 1024)
			} catch (error) {
				failure = error
			}
			if (failure?.status !== 413) throw new Error('download acima do limite nao foi rejeitado com HTTP 413')
			return 'resposta acima do limite rejeitada durante a leitura'
		})

		await step('bloqueia destinos locais em requisicoes HTTP', async () => {
			for (const url of [
				'http://127.0.0.1:8080/',
				'http://169.254.169.254/latest/meta-data/',
				'http://[::7f00:1]:8080/',
				'http://[::ffff:7f00:1]:8080/',
				'http://[64:ff9b::7f00:1]:8080/',
			]) {
				let failure
				try {
					await request(url)
				} catch (error) {
					failure = error
				}
				if (!(failure instanceof HttpError) || !/destino (local|privado|reservado)/i.test(failure.message)) {
					throw new Error('uma URL local ou reservada nao foi bloqueada')
				}
				try {
					await ytdlpInfo(url)
					throw new Error('yt-dlp aceitou uma URL local ou reservada')
				} catch (error) {
					if (error.message === 'yt-dlp aceitou uma URL local ou reservada') throw error
					if (!/destino (local|privado|reservado)/i.test(error.message)) throw error
				}
			}
			await assertPublicHttpUrl('https://93.184.216.34')
			await assertPublicHttpUrl('https://[::ffff:5db8:d822]')
			return 'bloqueia IPs locais em HTTP/yt-dlp, incluindo mapeamentos IPv6, e aceita IPv4 publico'
		})

		await step('carrega todos os modulos de comando', async () => {
			const count = await loadCommands()
			if (count < 20) throw new Error(`poucos comandos carregados: ${count}`)
			if (!findCommand('code')?.ownerOnly) throw new Error('o comando code precisa ser restrito ao dono')
			return `${count} comandos`
		})
	} finally {
		removeFiles(cleanup)
	}

	// ── relatorio ─────────────────────────────────────────────
	process.stdout.write('\n')
	for (const result of results) {
		const icon = result.ok ? chalk.green('✓') : chalk.red('✗')
		const detail = result.detail ? chalk.gray(` — ${result.detail}`) : ''
		log.info(`${icon} ${result.label}${detail}`, result.ok ? 'ok' : 'err')
	}

	const failed = results.filter((result) => !result.ok)
	process.stdout.write('\n')
	log.info(
		frame('autoteste', [`${chalk.green(`${results.length - failed.length} ok`)}   ${chalk.red(`${failed.length} falha(s)`)}`]),
		'test',
	)

	if (failed.length) {
		process.exitCode = 1
		return
	}
	process.stdout.write('\n')
	log.ok('tudo funcionando: a figurinha com som esta pronta para usar.')
}

main().catch((error) => {
	log.error(`o autoteste falhou: ${error.stack || error.message}`)
	removeFiles(tempPath('.mp4', 'selftest'), tempPath('.ogg', 'selftest'))
	process.exitCode = 1
})