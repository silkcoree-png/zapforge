/**
 * Comandos de sistema: .menu organizado e animado, .status, .stats, .ping
 * e configuracoes em tempo real (sem envio de banners GIF automaticos).
 */

import fs from 'node:fs'
import os from 'node:os'
import config from '../config.js'
import { log } from '../logger.js'
import { settings, statsStore, flushAll } from '../store.js'
import { humanBytes, humanUptime } from '../utils/helpers.js'
import { byCategory, commandCount, findCommand } from '../core/registry.js'
import { scheduleDelete } from '../core/handler.js'
import { sendWizardPoll } from '../core/wizard.js'
import { barra, cartao, cmd, empacotar, montar, num, prefixoAtual, secao, tabela, titulo } from '../ui/format.js'

const LIMITE_MENSAGEM = 3400

const VERSAO = (() => {
	try {
		return JSON.parse(fs.readFileSync(new URL('../../package.json', import.meta.url), 'utf8')).version || '1.0'
	} catch {
		return '1.0'
	}
})()

const CATEGORY_TITLES = {
	figurinhas: 'Figurinhas & GIFs',
	download: 'Downloads',
	ferramentas: 'Ferramentas',
	grupo: 'Grupo & Moderacao',
	diversao: 'Diversao & Jogos',
	sistema: 'Sistema',
	geral: 'Geral',
}

const CATEGORY_ICONS = {
	figurinhas: '🎨',
	download: '📥',
	ferramentas: '🧰',
	grupo: '🛡️',
	diversao: '🎲',
	sistema: '⚙️',
	geral: '📦',
}

const CATEGORY_ALIASES = {
	fig: 'figurinhas',
	figurinha: 'figurinhas',
	sticker: 'figurinhas',
	stickers: 'figurinhas',
	gifs: 'figurinhas',
	dl: 'download',
	downloads: 'download',
	baixar: 'download',
	musica: 'download',
	video: 'download',
	tool: 'ferramentas',
	tools: 'ferramentas',
	ferramenta: 'ferramentas',
	util: 'ferramentas',
	audio: 'ferramentas',
	grupo: 'grupo',
	grupos: 'grupo',
	adm: 'grupo',
	admin: 'grupo',
	mod: 'grupo',
	fun: 'diversao',
	jogos: 'diversao',
	brincadeiras: 'diversao',
	sys: 'sistema',
	bot: 'sistema',
	config: 'sistema',
}

const modoTexto = (mode) => (mode === 'self' ? '🔒 privado' : '🌐 publico')

function formatUsageHint(usage = '') {
	const short = String(usage || '').split('|')[0].trim()
	return short && short.length <= 22 ? ` _${short}_` : ''
}

function renderCategoryBox(categoria, comandos, prefix, detailed = false) {
	const icon = CATEGORY_ICONS[categoria] || '📦'
	const nome = CATEGORY_TITLES[categoria] || categoria
	const header = `╭━〔 ${icon} *${nome.toUpperCase()}* · ${comandos.length} 〕`
	const lines = comandos.map((c) => {
		const badges = [c.ownerOnly ? '🔒' : '', c.adminOnly ? '🛡️' : ''].filter(Boolean).join('')
		const aliasPreview = detailed && c.aliases?.length ? ` _(${c.aliases.slice(0, 3).map((a) => `${prefix}${a}`).join(', ')})_` : ''
		const usageHint = detailed ? formatUsageHint(c.usage) : ''
		const desc = c.description ? ` — ${c.description}` : ''
		return `┃ ▸ *${prefix}${c.name}*${usageHint}${aliasPreview}${badges ? ` ${badges}` : ''}\n┃    _${c.description || 'sem descricao'}_`
	})
	if (!detailed) {
		const compactLines = comandos.map((c) => {
			const badges = [c.ownerOnly ? '🔒' : '', c.adminOnly ? '🛡️' : ''].filter(Boolean).join('')
			return `┃ ▸ \`${prefix}${c.name}\`${c.description ? ` — ${c.description}` : ''}${badges ? ` ${badges}` : ''}`
		})
		return `${header}\n${compactLines.join('\n')}\n╰━━━━━━━━━━━━━━━━━━━━`
	}
	return `${header}\n${lines.join('\n')}\n╰━━━━━━━━━━━━━━━━━━━━`
}

function blocosDoMenu(prefix, filterCategory = null) {
	const canon = filterCategory ? CATEGORY_ALIASES[filterCategory] || filterCategory : null
	const grupos = [...byCategory()].filter(([cat]) => !canon || cat.toLowerCase() === canon)
	if (!grupos.length) return null

	const total = grupos.reduce((soma, [, lista]) => soma + lista.length, 0)
	const temDono = grupos.some(([, lista]) => lista.some((c) => c.ownerOnly))
	const temAdmin = grupos.some(([, lista]) => lista.some((c) => c.adminOnly))

	const resumoCats = !canon
		? grupos.map(([cat, lista]) => `${CATEGORY_ICONS[cat] || '📦'} ${lista.length}`).join(' · ')
		: null

	const cabecalho = [
		`╭━━━〔 ⚡ *${config.botName}* v${VERSAO} 〕━━━╮`,
		`┃ 📊 *${total} comandos*  ·  prefixo \`${prefix}\``,
		`┃ 📡 ${modoTexto(settings.get('mode', 'public'))}  ·  ⏱️ ${humanUptime(process.uptime() * 1000)}`,
		resumoCats ? `┃ ${resumoCats}` : null,
		`╰━━━━━━━━━━━━━━━━━━━━━━━╯`,
	]
		.filter(Boolean)
		.join('\n')

	const blocos = [cabecalho]
	const detailed = Boolean(canon)
	for (const [categoria, comandos] of grupos) {
		blocos.push(renderCategoryBox(categoria, comandos, prefix, detailed))
	}

	blocos.push(
		[
			`╭━〔 💡 *Navegacao rapida* 〕`,
			`┃ ▸ \`${prefix}iniciar\` — painel interativo por enquete`,
			`┃ ▸ \`${prefix}menu <categoria>\` — detalhes e apelidos`,
			`┃ ▸ \`${prefix}menu nav\` — escolher categoria por enquete`,
			`┃ ▸ \`${prefix}help <comando>\` — manual e exemplos`,
			temDono || temAdmin ? `┃ _legenda: ${temAdmin ? '🛡️ admin  ' : ''}${temDono ? '🔒 dono' : ''}_` : null,
			`╰━━━━━━━━━━━━━━━━━━━━`,
		]
			.filter(Boolean)
			.join('\n'),
	)
	return blocos
}

function ajudaDoComando(command, prefix) {
	const exemplo = command.example ? command.example.replace(/(^|\s)\./g, `$1${prefix}`) : null
	const icon = CATEGORY_ICONS[command.category] || '📦'
	const permissoes = [
		command.ownerOnly ? '🔒 apenas o dono do bot' : null,
		command.groupOnly ? '👥 exclusivo de grupos' : null,
		command.adminOnly ? '🛡️ exige admin do grupo' : null,
		command.botAdmin ? '🤖 exige bot como admin' : null,
	].filter(Boolean)

	return montar(
		titulo(icon, `${prefix}${command.name}`, command.description),
		[
			`◈ *Categoria:* ${CATEGORY_TITLES[command.category] || command.category}`,
			`▸ *Uso:* \`${prefix}${command.name}${command.usage ? ` ${command.usage}` : ''}\``,
			exemplo ? `▸ *Exemplos:* \`${exemplo}\`` : null,
			command.aliases?.length ? `▸ *Apelidos:* ${command.aliases.map((a) => `\`${prefix}${a}\``).join(', ')}` : null,
			`▸ *Cooldown:* ${((command.cooldown || 2500) / 1000).toFixed(1)}s`,
		]
			.filter(Boolean)
			.join('\n'),
		permissoes.length ? secao('Permissoes', permissoes.join('\n')) : null,
	)
}

async function sendMenuMessages(ctx, blocos, ttlMs = 120_000) {
	const mensagens = empacotar(blocos, LIMITE_MENSAGEM)
	if (!mensagens.length) return

	const firstSent = await ctx.animate(
		[
			`⚡ *${config.botName}* · carregando menu...`,
			`⚡ \`[${barra(60, 100)}] 60%\` organizando categorias...`,
			mensagens[0],
		],
		260,
	)
	if (firstSent) scheduleDelete(ctx.sock, ctx.chat, firstSent, ttlMs)

	for (let i = 1; i < mensagens.length; i++) {
		await ctx.sendTemp({ text: mensagens[i] }, ttlMs)
	}
}

export default [
	{
		name: 'menu',
		aliases: ['help', 'ajuda', 'comandos'],
		category: 'sistema',
		description: 'Lista todos os comandos organizados por categoria ou mostra ajuda detalhada.',
		usage: '[categoria | comando | nav]',
		example: '.menu   |   .menu download   |   .help ss   |   .menu nav',
		cooldown: 3500,
		exec: async (ctx) => {
			const prefix = settings.get('prefix', config.prefixes[0])
			const query = ctx.query.replace(/^[.!\/]+/, '').toLowerCase()

			if (query === 'nav' || query === 'interativo' || query === 'enquete') {
				const grupos = [...byCategory()]
				return sendWizardPoll(ctx, {
					title: `⚡ ${config.botName} — Escolha uma categoria:`,
					options: grupos.map(([cat, list]) => ({
						id: cat,
						label: `${CATEGORY_ICONS[cat] || '📦'} ${CATEGORY_TITLES[cat] || cat} (${list.length})`,
					})),
					onSelect: async (choice) => {
						const byCat = blocosDoMenu(prefix, choice.id)
						if (byCat) await sendMenuMessages(ctx, byCat, 90_000)
					},
				})
			}

			if (query) {
				const canonCat = CATEGORY_ALIASES[query] || query
				const byCat = blocosDoMenu(prefix, canonCat)
				if (byCat) {
					await sendMenuMessages(ctx, byCat, 90_000)
					return
				}
				const command = findCommand(query)
				if (!command) {
					return ctx.replyTemp(
						montar(`🔎 nao encontrei *${ctx.query}*.`, `_veja todas as categorias com \`${prefix}menu\` ou \`${prefix}menu nav\`._`),
						12_000,
					)
				}
				return ctx.replyTemp(ajudaDoComando(command, prefix), 45_000)
			}

			const blocos = blocosDoMenu(prefix)
			await sendMenuMessages(ctx, blocos, 120_000)
		},
	},

	{
		name: 'ping',
		aliases: ['pong', 'latencia'],
		category: 'sistema',
		description: 'Mede latencia, memoria e saude em tempo real.',
		usage: '',
		example: '.ping',
		cooldown: 2000,
		exec: async (ctx) => {
			const t0 = Date.now()
			const sent = await ctx.send({ text: '📡 *ping...* `⠋`' }, { quoted: ctx.message })
			const rtt = Date.now() - t0
			await ctx.send({ text: `📡 *medindo resposta...* \`${rtt}ms\``, edit: sent?.key }).catch(() => {})
			const mem = process.memoryUsage()
			const heapPct = Math.round((mem.heapUsed / Math.max(1, mem.heapTotal)) * 100)
			const carga = process.platform === 'win32' ? null : os.loadavg()[0].toFixed(2)
			const nota = rtt < 250 ? '⚡ conexao excelente' : rtt < 700 ? '🟡 conexao estavel' : '🟠 latencia elevada'
			await ctx.send({
				text: montar(
					titulo('🏓', 'Pong!', nota),
					tabela(
						[
							['latencia', `${rtt} ms`],
							['uptime', humanUptime(process.uptime() * 1000)],
							['heap', `${humanBytes(mem.heapUsed)} [${barra(heapPct, 100, 6)}] ${heapPct}%`],
							['rss', humanBytes(mem.rss)],
							carga ? ['cpu load', carga] : null,
						].filter(Boolean),
					),
				),
				edit: sent?.key,
			})
			scheduleDelete(ctx.sock, ctx.chat, sent, 25_000)
		},
	},

	{
		name: 'status',
		aliases: ['uptime', 'info', 'botinfo'],
		category: 'sistema',
		description: 'Painel completo do sistema: uptime, RAM, ferramentas e atividade.',
		usage: '',
		example: '.status',
		cooldown: 3000,
		exec: async (ctx) => {
			const sent = await ctx.send({ text: '🔎 *coletando telemetria do sistema...*' }, { quoted: ctx.message })

			const { assertReady } = await import('../media/ffmpeg.js')
			let ffmpeg = 'nao encontrado'
			try {
				ffmpeg = (await assertReady()).version.replace('ffmpeg version ', '').split(' ')[0]
			} catch {
				/* mantem */
			}
			let ytdlp = 'nao encontrado'
			try {
				const { findYtDlp } = await import('../scrape/ytdlp.js')
				ytdlp = (await findYtDlp()) ? 'pronto' : 'nao encontrado'
			} catch {
				/* mantem */
			}

			const memory = process.memoryUsage()
			const totalSys = os.totalmem()
			const freeSys = os.freemem()
			const usedPct = Math.round(((totalSys - freeSys) / totalSys) * 100)
			const today = new Date().toISOString().slice(0, 10)
			const perDay = statsStore.get('perDay', {})
			const cmdsToday = Number(perDay[today] || 0)
			const allCmds = statsStore.get('commands', {})
			const topCmd = Object.entries(allCmds).sort((a, b) => b[1] - a[1])[0]

			const caption = montar(
				titulo('🟢', `${config.botName} v${VERSAO}`, `online ha ${humanUptime(process.uptime() * 1000)}`),
				secao(
					'Sistema & Memoria',
					tabela([
						['processo', `${humanBytes(memory.rss)} (heap ${humanBytes(memory.heapUsed)})`],
						['ram host', `${barra(usedPct, 100, 8)} ${usedPct}%`],
						['node / os', `${process.version} · ${process.platform} ${os.arch()}`],
					]),
				),
				secao(
					'Motores de Midia',
					tabela([
						['ffmpeg', ffmpeg],
						['yt-dlp', ytdlp],
					]),
				),
				secao(
					'Configuracao & Uso',
					tabela([
						['modo', settings.get('mode') === 'self' ? 'privado' : 'publico'],
						['prefixo', settings.get('prefix')],
						['auto-del', settings.get('autoDelete', true) ? 'ligado' : 'desligado'],
						['comandos', `${commandCount()} ativos (${num(cmdsToday)} hoje)`],
						['mensagens', num(statsStore.get('messages', 0))],
						topCmd ? ['top cmd', `.${topCmd[0]} (${num(topCmd[1])}x)`] : null,
					]),
				),
			)

			await ctx.send({ text: caption, edit: sent?.key }).catch(async () => {
				await ctx.replyTemp(caption, 45_000)
			})
			scheduleDelete(ctx.sock, ctx.chat, sent, 45_000)
		},
	},

	{
		name: 'stats',
		aliases: ['estatisticas', 'top'],
		category: 'sistema',
		description: 'Estatisticas de uso com graficos de barras.',
		usage: '',
		example: '.stats',
		cooldown: 4000,
		exec: async (ctx) => {
			const commands = statsStore.get('commands', {})
			const topRaw = Object.entries(commands)
				.sort((a, b) => b[1] - a[1])
				.slice(0, 6)
			const maxCmd = topRaw[0]?.[1] || 1
			const top = topRaw.map(([name, count], index) => [
				`${index + 1}. ${name}`,
				`${barra(count, maxCmd, 6)} ${num(count)}`,
			])

			const bruto = statsStore.get('downloads', {})
			const porPlataforma = bruto && typeof bruto === 'object' ? Object.entries(bruto).filter(([, count]) => Number(count) > 0) : []
			const totalDownloads = porPlataforma.length ? porPlataforma.reduce((soma, [, count]) => soma + Number(count), 0) : Number(bruto) || 0
			const sortedDl = porPlataforma.sort((a, b) => b[1] - a[1])
			const maxDl = sortedDl[0]?.[1] || 1
			const plataformas = sortedDl.map(([name, count]) => [name, `${barra(count, maxDl, 6)} ${num(count)}`])

			const totalStk = Number(statsStore.get('stickers', 0) || 0)
			const soundStk = Number(statsStore.get('soundStickers', 0) || 0)

			const caption = montar(
				titulo('📊', 'Painel de Estatisticas'),
				secao(
					'Resumo Geral',
					tabela([
						['mensagens', num(statsStore.get('messages', 0))],
						['figurinhas', `${num(totalStk)} (${num(soundStk)} com som)`],
						['downloads', num(totalDownloads)],
					]),
				),
				top.length ? secao('Comandos Mais Usados', tabela(top)) : null,
				plataformas.length ? secao('Downloads por Rede', tabela(plataformas)) : null,
			)
			await ctx.animate([`📊 *compilando estatisticas...*`, caption], 250)
		},
	},

	{
		name: 'mode',
		aliases: ['modo'],
		category: 'sistema',
		description: 'Alterna entre modo publico e privado.',
		usage: '<public|self>',
		example: '.mode self',
		ownerOnly: true,
		cooldown: 2000,
		exec: async (ctx) => {
			const option = (ctx.args[0] || '').toLowerCase()
			if (!['public', 'self', 'privado', 'publico'].includes(option)) {
				const prefix = prefixoAtual(ctx)
				return ctx.replyTemp(
					montar(
						titulo('🔐', 'Modo do bot', `atual: ${modoTexto(settings.get('mode'))}`),
						[`▸ \`${prefix}mode public\` — todo mundo usa`, `▸ \`${prefix}mode self\` — so voce usa`].join('\n'),
					),
					15_000,
				)
			}
			const mode = ['self', 'privado'].includes(option) ? 'self' : 'public'
			settings.set('mode', mode)
			await ctx.replyTemp(
				cartao('🔐', 'Modo atualizado', [['estado', mode === 'self' ? 'privado (dono)' : 'publico (geral)']]),
				15_000,
			)
		},
	},

	{
		name: 'autodel',
		aliases: ['autodelete', 'limparchat'],
		category: 'sistema',
		description: 'Liga/desliga a exclusao automatica de mensagens temporarias.',
		usage: '<on|off>',
		example: '.autodel on',
		ownerOnly: true,
		cooldown: 2000,
		exec: async (ctx) => {
			const option = (ctx.args[0] || '').toLowerCase()
			const on = ['on', 'ligar', 'sim', 'true', '1'].includes(option)
			const off = ['off', 'desligar', 'nao', 'false', '0'].includes(option)
			if (!on && !off) {
				const atual = settings.get('autoDelete', true) ? 'ligado' : 'desligado'
				const prefix = prefixoAtual(ctx)
				return ctx.replyTemp(
					montar(titulo('🧹', 'Auto-delete', `atual: ${atual}`), `▸ \`${prefix}autodel on\` / \`${prefix}autodel off\``),
					15_000,
				)
			}
			settings.set('autoDelete', on)
			await ctx.replyTemp(
				cartao('🧹', 'Auto-delete', [['estado', on ? 'ligado (apaga avisos/menus)' : 'desligado']]),
				15_000,
			)
		},
	},

	{
		name: 'prefix',
		aliases: ['prefixo'],
		category: 'sistema',
		description: 'Troca o prefixo dos comandos.',
		usage: '<novo prefixo>',
		example: '.prefix !',
		ownerOnly: true,
		cooldown: 2000,
		exec: async (ctx) => {
			const novo = (ctx.args[0] || '').trim()
			if (!novo) {
				const atual = settings.get('prefix')
				return ctx.replyTemp(montar(titulo('🔤', 'Prefixo'), `atual: \`${atual}\`\npara trocar: \`${atual}prefix <novo>\``), 15_000)
			}
			if (novo.length > 3) return ctx.replyTemp('⚠️ o prefixo pode ter no maximo 3 caracteres.', 10_000)
			settings.set('prefix', novo)
			await ctx.replyTemp(cartao('🔤', 'Prefixo trocado', [['novo prefixo', novo], ['teste', `${novo}menu`]]), 15_000)
		},
	},

	{
		name: 'sem-prefixo',
		aliases: ['noprefix', 'prefixo-livre'],
		category: 'sistema',
		description: 'Permite o dono chamar comandos sem prefixo.',
		usage: '<on|off>',
		example: '.sem-prefixo off',
		ownerOnly: true,
		cooldown: 2000,
		exec: async (ctx) => {
			const option = (ctx.args[0] || '').toLowerCase()
			const on = ['on', 'ligar', 'sim', 'true', '1'].includes(option)
			const off = ['off', 'desligar', 'nao', 'false', '0'].includes(option)
			if (!on && !off) {
				const atual = settings.get('ownerNoPrefix', config.ownerNoPrefix)
				const prefix = prefixoAtual(ctx)
				return ctx.replyTemp(
					montar(
						titulo('🔡', 'Sem prefixo', atual ? 'ativado' : 'desativado'),
						[
							`▸ \`${prefix}sem-prefixo on\` — dono chama sem prefixo`,
							`▸ \`${prefix}sem-prefixo off\` — prefixo obrigatorio`,
						].join('\n'),
					),
					15_000,
				)
			}
			settings.set('ownerNoPrefix', on)
			await ctx.replyTemp(
				cartao('🔡', 'Sem prefixo', [['estado', on ? 'ativado para o dono' : 'desativado (prefixo obrigatorio)']]),
				15_000,
			)
		},
	},

	{
		name: 'reiniciar',
		aliases: ['restart', 'reboot'],
		category: 'sistema',
		description: 'Reinicia o processo do bot.',
		usage: '',
		example: '.reiniciar',
		ownerOnly: true,
		cooldown: 5000,
		exec: async (ctx) => {
			await ctx.animate(
				[
					'🔄 salvando estado e cache...',
					'🔄 reiniciando ZapForge... _(volto em instantes)_',
				],
				450,
			)
			flushAll()
			log.warn('reiniciando por comando do dono')
			const code = process.env.ZF_SUPERVISED === '1' ? 42 : 0
			setTimeout(() => process.exit(code), 800)
		},
	},

	{
		name: 'reload',
		aliases: ['recarregar'],
		category: 'sistema',
		description: 'Recarrega todos os modulos de comando sem reiniciar.',
		usage: '',
		example: '.reload',
		ownerOnly: true,
		cooldown: 5000,
		exec: async (ctx) => {
			const { loadCommands } = await import('../core/registry.js')
			const sent = await ctx.send({ text: '🔄 recarregando modulos de comando...' }, { quoted: ctx.message })
			await loadCommands({ reload: true })
			await ctx.send({
				text: cartao('✅', 'Modulos recarregados', [['comandos ativos', String(commandCount())]]),
				edit: sent?.key,
			})
			scheduleDelete(ctx.sock, ctx.chat, sent, 15_000)
		},
	},
]
