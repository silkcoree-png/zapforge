/**
 * Comando `.iniciar` — hub interativo por enquetes nativas do WhatsApp (sem banners GIF).
 */

import config from '../config.js'
import { commandCount } from '../core/registry.js'
import { getRecentContext, runWizardCommand, sendWizardPoll, waitForNextInput } from '../core/wizard.js'
import { montar, titulo } from '../ui/format.js'

async function executeWithMedia(ctx, recent, commandName, waitPrompt, allowedKinds = null, extraArgs = []) {
	if (recent?.kind && recent.message && (!allowedKinds || allowedKinds.includes(recent.kind))) {
		return runWizardCommand(ctx, commandName, { targetMessage: recent.message, argText: extraArgs.join(' ') })
	}
	return waitForNextInput(ctx, { prompt: waitPrompt, expect: 'media', commandName, extraArgs })
}

async function executeWithUrl(ctx, recent, commandName, waitPrompt) {
	if (recent?.url) {
		return runWizardCommand(ctx, commandName, { argText: recent.url })
	}
	return waitForNextInput(ctx, { prompt: waitPrompt, expect: 'url', commandName })
}

async function executeWithText(ctx, commandName, waitPrompt, extraArgs = [], immediateText = '') {
	if (immediateText) {
		return runWizardCommand(ctx, commandName, { argText: [...extraArgs, immediateText].filter(Boolean).join(' ') })
	}
	return waitForNextInput(ctx, { prompt: waitPrompt, expect: 'text', commandName, extraArgs })
}

export default [
	{
		name: 'iniciar',
		aliases: ['start', 'painel', 'hub', 'opcoes'],
		category: 'sistema',
		description: 'Abre o painel interativo por enquete para usar qualquer funcao do bot.',
		usage: '',
		example: '.iniciar',
		cooldown: 3000,
		exec: async (ctx) => {
			const recent = getRecentContext(ctx)
			const detectado = recent?.kind
				? `📎 midia ${recent.source} detectada (${recent.kind}) — pronta pra usar!`
				: recent?.url
					? `🔗 link ${recent.source} detectado — pronto pra baixar!`
					: `${commandCount()} comandos prontos · vote na enquete abaixo`

			await ctx.replyTemp(
				montar(titulo('⚡', `Central ${config.botName}`, detectado)),
				90_000,
			).catch(() => {})

			await sendWizardPoll(ctx, {
				title: '⚡ O que você quer fazer agora?',
				options: [
					{ id: 'ss', label: '🔊 Figurinha com som (até 50s)' },
					{ id: 's', label: '🎨 Figurinha normal (1:1 / redonda)' },
					{ id: 'download', label: '📥 Baixar vídeo / música' },
					{ id: 'gif', label: '🎞️ Criar GIF / Texto animado' },
					{ id: 'tools', label: '🛠️ Editar mídia / Efeito MP3' },
					{ id: 'utils', label: '🌐 Traduzir / Cotação / Clima' },
					{ id: 'fun', label: '🎲 Jogos e Diversão' },
					{ id: 'status', label: '📊 Status e Menu completo' },
				],
				onSelect: async (choice) => {
					if (choice.id === 'ss') {
						return sendWizardPoll(ctx, {
							title: '🔊 Duração da figurinha com som:',
							options: [
								{ id: '10', label: '⚡ Padrão (10s)' },
								{ id: '20', label: '⏱️ Média (20s)' },
								{ id: '35', label: '🎞️ Longa (35s)' },
								{ id: '50', label: '🔥 Máxima (50s)' },
								{ id: 'redondo', label: '⭕ Redonda com som (10s)' },
							],
							onSelect: async (sub) =>
								executeWithMedia(
									ctx,
									recent,
									'sticker-audio',
									`🔊 manda o *vídeo com áudio* agora para figurinha (${sub.label})...`,
									['video'],
									[sub.id],
								),
						})
					}

					if (choice.id === 's') {
						return sendWizardPoll(ctx, {
							title: '🎨 Qual estilo de figurinha?',
							options: [
								{ id: 'cover', label: '⬜ Quadrada 1:1 (recorte automático)' },
								{ id: 'redondo', label: '⭕ Redonda' },
								{ id: 'inteiro', label: '🖼️ Inteira (sem cortar bordas)' },
								{ id: 'sg', label: '💀 Figurinha Glitch' },
								{ id: 'emojimix', label: '🧪 Misturar Emojis (.emojimix)' },
							],
							onSelect: async (sub) => {
								if (sub.id === 'emojimix') {
									return executeWithText(ctx, 'emojimix', '🧪 manda *2 emojis* juntos para misturar (ex: 😀+😎)...')
								}
								if (sub.id === 'sg') {
									return executeWithMedia(ctx, recent, 'sticker-glitch', '💀 manda a *imagem ou vídeo* para virar glitch...', ['image', 'video'])
								}
								return executeWithMedia(
									ctx,
									recent,
									'sticker',
									`🎨 manda a *imagem, vídeo ou GIF* agora (${sub.label})...`,
									['image', 'video', 'sticker'],
									sub.id === 'cover' ? [] : [sub.id],
								)
							},
						})
					}

					if (choice.id === 'status') {
						return sendWizardPoll(ctx, {
							title: '⚙️ Sistema:',
							options: [
								{ id: 'menu', label: '📜 Menu completo' },
								{ id: 'status', label: '🟢 Status e memória' },
								{ id: 'stats', label: '📊 Estatísticas' },
								{ id: 'ping', label: '🏓 Ping / Latência' },
							],
							onSelect: async (sub) => runWizardCommand(ctx, sub.id),
						})
					}

					if (choice.id === 'download') {
						if (recent?.url) {
							return sendWizardPoll(ctx, {
								title: '📥 Como quer baixar esse link?',
								options: [
									{ id: 'dl', label: '🎬 Baixar Vídeo (MP4)' },
									{ id: 'tiktok4k', label: '💎 Máxima Qualidade (4K/HD)' },
									{ id: 'ytmp3', label: '🎧 Extrair Áudio (MP3)' },
								],
								onSelect: async (sub) => runWizardCommand(ctx, sub.id, { argText: recent.url }),
							})
						}
						return sendWizardPoll(ctx, {
							title: '📥 De qual rede quer baixar?',
							options: [
								{ id: 'tiktok', label: '🎵 TikTok (sem marca / HD)' },
								{ id: 'tiktok4k', label: '💎 TikTok Máxima Qualidade' },
								{ id: 'instagram', label: '📸 Instagram (Reels / Post)' },
								{ id: 'youtube', label: '▶️ YouTube (Vídeo MP4)' },
								{ id: 'ytmp3', label: '🎧 YouTube Música (MP3)' },
								{ id: 'soundcloud', label: '☁️ SoundCloud (Áudio completo)' },
								{ id: 'spotify', label: '🟢 Spotify (Busca / Ficha)' },
								{ id: 'pinterest', label: '📌 Pinterest (Foto / Vídeo)' },
							],
							onSelect: async (sub) => {
								if (['soundcloud', 'spotify', 'ytmp3', 'youtube'].includes(sub.id)) {
									return executeWithText(ctx, sub.id, `🔎 manda o *link ou nome da música/vídeo* para *${sub.label.replace(/^[^\s]+\s/, '')}*...`)
								}
								return executeWithUrl(ctx, recent, sub.id, `🔗 manda o link do *${sub.label.replace(/^[^\s]+\s/, '')}* agora...`)
							},
						})
					}

					if (choice.id === 'gif') {
						return sendWizardPoll(ctx, {
							title: '🎞️ Criar GIF / Texto:',
							options: [
								{ id: 'gif', label: '✨ GIF de texto neon' },
								{ id: 'togif', label: '🔄 Converter figurinha/vídeo em GIF' },
								{ id: 'attp', label: '🌈 Figurinha de texto transparente' },
								{ id: 'brat', label: '🖤 Figurinha estilo brat' },
								{ id: 'bratdark', label: '🌑 Figurinha brat dark' },
							],
							onSelect: async (sub) => {
								if (sub.id === 'togif') {
									return executeWithMedia(ctx, recent, 'togif', '🔄 manda a *figurinha animada ou vídeo* para virar GIF...', ['video', 'sticker'])
								}
								return executeWithText(ctx, sub.id, '✍️ manda o *texto* agora aqui no chat...')
							},
						})
					}

					if (choice.id === 'tools') {
						return sendWizardPoll(ctx, {
							title: '🛠️ Ferramentas de mídia:',
							options: [
								{ id: 'efeitomp3', label: '🎛️ Efeito MP3 (estourado, voz alta, 8D...)' },
								{ id: 'revelar', label: '👁️ Revelar foto/vídeo ver-uma-vez' },
								{ id: 'ptt', label: '🎙️ Converter em áudio de voz' },
								{ id: 'toaudio', label: '🎵 Extrair áudio MP3' },
								{ id: 'comprimir', label: '📦 Comprimir vídeo pesado' },
								{ id: 'reverso', label: '⏪ Inverter vídeo/áudio (reverso)' },
								{ id: 'silenciar', label: '🔇 Remover áudio de vídeo' },
								{ id: 'frame', label: '📸 Capturar foto de vídeo' },
								{ id: 'lerimagem', label: '🔎 Ler texto de imagem (OCR)' },
							],
							onSelect: async (sub) => {
								const kindMap = {
									efeitomp3: ['audio', 'video'],
									revelar: ['image', 'video', 'audio', 'sticker'],
									ptt: ['video', 'audio'],
									toaudio: ['video', 'audio'],
									comprimir: ['video'],
									reverso: ['video', 'audio'],
									silenciar: ['video'],
									frame: ['video'],
									lerimagem: ['image'],
								}
								return executeWithMedia(
									ctx,
									recent,
									sub.id,
									`📎 manda a *mídia* agora para aplicar *${sub.label.replace(/^[^\s]+\s/, '')}*...`,
									kindMap[sub.id] || null,
								)
							},
						})
					}

					if (choice.id === 'utils') {
						return sendWizardPoll(ctx, {
							title: '🌐 Utilitários rápidos:',
							options: [
								{ id: 'traduzir', label: '🌐 Traduzir para Português' },
								{ id: 'traduzir-en', label: '🇺🇸 Traduzir para Inglês' },
								{ id: 'cotacao', label: '💱 Cotação Dólar / Euro / BTC' },
								{ id: 'clima', label: '🌤️ Clima de uma cidade' },
								{ id: 'letra', label: '🎵 Letra de música' },
								{ id: 'qrcode', label: '📱 Gerar QR Code' },
								{ id: 'cep', label: '📍 Consultar CEP' },
								{ id: 'dns', label: '🌐 Consultar DNS de domínio' },
								{ id: 'ipinfo', label: '🛰️ Info de rede / IP / ASN' },
								{ id: 'code', label: '💻 Gerar Código com IA (.code)' },
							],
							onSelect: async (sub) => {
								if (sub.id === 'cotacao') return runWizardCommand(ctx, 'cotacao')
								if (sub.id === 'traduzir') {
									const quotedText = recent?.source === 'citada' && !recent.url ? recent.text : ''
									return executeWithText(ctx, 'traduzir', '🌐 manda o *texto* que deseja traduzir para PT...', ['pt'], quotedText)
								}
								if (sub.id === 'traduzir-en') {
									const quotedText = recent?.source === 'citada' && !recent.url ? recent.text : ''
									return executeWithText(ctx, 'traduzir', '🇺🇸 manda o *texto* para traduzir para Inglês...', ['en'], quotedText)
								}
								const prompts = {
									clima: '🌤️ qual o nome da *cidade*?',
									letra: '🎵 qual o nome da *música ou artista*?',
									qrcode: '📱 manda o *link ou texto* para virar QR Code...',
									cep: '📍 manda o *CEP* (8 dígitos)...',
									dns: '🌐 manda o *domínio* (ex: google.com)...',
									ipinfo: '🛰️ manda o *IP ou domínio*...',
									code: '💻 descreva o *código ou sistema* que você quer criar...',
								}
								return executeWithText(ctx, sub.id, prompts[sub.id])
							},
						})
					}

					if (choice.id === 'fun') {
						return sendWizardPoll(ctx, {
							title: '🎲 Escolha um jogo:',
							options: [
								{ id: 'akinator', label: '🧞 Akinator (Adivinhar pessoa + foto)' },
								{ id: 'jogodavelha', label: '❌⭕ Jogo da Velha (IA Minimax)' },
								{ id: 'forca', label: '🪢 Jogo da Forca' },
								{ id: 'rpg', label: '⚔️ Arena RPG por turnos' },
								{ id: 'quiz', label: '🧠 Quiz Trivia (Enquete)' },
								{ id: 'cassino', label: '🎰 Cassino (Slots)' },
								{ id: 'duelo', label: '⚔️ Duelo PvP contra o bot' },
								{ id: 'vd', label: '🔥 Verdade ou Desafio' },
							],
							onSelect: async (sub) => {
								if (sub.id === 'dado') return runWizardCommand(ctx, 'dado', { argText: '20' })
								return runWizardCommand(ctx, sub.id)
							},
						})
					}
				},
			})
		},
	},
]
