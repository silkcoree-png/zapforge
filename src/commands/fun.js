/**
 * Comandos de diversao — todos completos, bonitos e cheios de animacao ao vivo no chat.
 */

import { aiReady, chat, parseJsonLoose } from '../ai/client.js'
import { sendWizardPoll } from '../core/wizard.js'
import { getJson, readBytes, request, requestJson, truncate } from '../utils/helpers.js'
import { aviso, barra, cartao, cmd, montar, tabela, titulo } from '../ui/format.js'

const QUIZ_BANK = [
	{ q: 'Qual o maior planeta do Sistema Solar?', opts: ['Saturno', 'Jupiter', 'Netuno', 'Urano'], ans: 1, exp: 'Jupiter tem diametro de ~143 mil km, maior que todos os outros juntos.' },
	{ q: 'Em que ano o homem pisou na Lua pela primeira vez?', opts: ['1965', '1969', '1972', '1959'], ans: 1, exp: 'Apollo 11 pousou na Lua em 20 de julho de 1969.' },
	{ q: 'Qual o elemento quimico representado por Au?', opts: ['Prata', 'Aluminio', 'Ouro', 'Cobre'], ans: 2, exp: 'Au vem do latim "aurum" (ouro).' },
	{ q: 'Qual linguagem roda nativamente nos navegadores web?', opts: ['Python', 'JavaScript', 'C#', 'Go'], ans: 1, exp: 'JavaScript e a linguagem nativa de execucao no browser (junto ao WebAssembly).' },
	{ q: 'Quantos ossos tem o corpo humano adulto?', opts: ['186', '206', '226', '250'], ans: 1, exp: 'Um adulto possui exatamente 206 ossos.' },
	{ q: 'Qual pais tem o maior litoral do mundo?', opts: ['Brasil', 'Russia', 'Canada', 'Australia'], ans: 2, exp: 'O Canada possui mais de 202 mil km de linha costeira.' },
	{ q: 'Quem pintou "A Noite Estrelada"?', opts: ['Pablo Picasso', 'Claude Monet', 'Vincent van Gogh', 'Salvador Dali'], ans: 2, exp: 'Pintada por Vincent van Gogh em junho de 1889.' },
	{ q: 'Qual e o oceano mais profundo da Terra?', opts: ['Atlantico', 'Indico', 'Pacifico', 'Artico'], ans: 2, exp: 'A Fossa das Marianas, no Oceano Pacifico, passa dos 10.900 metros.' },
	{ q: 'Quantos bits existem em 1 Byte?', opts: ['4 bits', '8 bits', '16 bits', '32 bits'], ans: 1, exp: '1 byte e composto por exatamente 8 bits.' },
	{ q: 'Qual animal e conhecido por conseguir dormir ate 3 anos seguidos?', opts: ['Bicho-preguica', 'Caracol', 'Urso polar', 'Coala'], ans: 1, exp: 'Caracois podem entrar em hibernacao/estivacao por ate 3 anos.' },
]

const pick = (list) => list[Math.floor(Math.random() * list.length)]
const randomInt = (min, max) => Math.floor(Math.random() * (max - min + 1)) + min

const SHIP_LINES = [
	'melhor manter so na amizade mesmo 💔',
	'rolo timido... precisa de um empurrao 👀',
	'amizade colorida no ar 🤭',
	'tem muita quimica ai! 😍',
	'casalzao oficial — ja pode marcar o churrasco! 💞',
]

const PPT_CHOICES = { pedra: '🪨', papel: '📄', tesoura: '✂️' }
const PPT_ALIASES = {
	pedra: 'pedra', pe: 'pedra', '1': 'pedra', '🪨': 'pedra',
	papel: 'papel', pa: 'papel', '2': 'papel', '📄': 'papel',
	tesoura: 'tesoura', te: 'tesoura', '3': 'tesoura', '✂️': 'tesoura', '✂': 'tesoura',
}

const VERDADES = [
	'qual foi a maior mentira que voce ja contou pra escapar de um role?',
	'quem desse grupo voce chamaria primeiro se ficasse preso numa ilha?',
	'qual e a coisa mais vergonhosa no seu historico recente?',
	'voce ja fingiu nao ver mensagem pra nao responder?',
	'qual foi a pior compra por impulso que voce ja fez?',
	'se tivesse que apagar um app do celular pra sempre, qual seria?',
	'ja mandou print da conversa pra pessoa errada?',
	'qual mania sua que todo mundo acha estranha?',
	'quem do grupo voce acha mais provavel de sumir do nada e aparecer rico?',
	'ja stalkeou alguem ate dar like numa foto de 2018 sem querer?',
]

const DESAFIOS = [
	'mande um audio cantando o refrao da ultima musica que voce ouviu.',
	'mude sua foto de perfil para uma escolhida pelo grupo por 10 minutos.',
	'mande "to com saudade" pro penultimo contato do seu WhatsApp e mande print.',
	'escreva uma frase inteira sem usar a letra A.',
	'mande um trava-lingua em audio sem errar.',
	'faca um elogio exagerado para a ultima pessoa que falou no grupo.',
	'conte uma piada ruim em audio agora.',
	'mande a ultima foto da sua galeria (sem ser print de conversa).',
	'fique 5 minutos mandando apenas figurinhas sem escrever texto.',
	'mande um audio falando igual locutor de radio.',
]

const BALL_ANSWERS = [
	'com certeza absoluta sim.',
	'sem duvida nenhuma.',
	'tudo indica que sim.',
	'sim, mas vai com calma.',
	'os sinais apontam que sim.',
	'pergunta de novo mais tarde...',
	'melhor nao saber a resposta agora.',
	'dificil dizer, 50/50.',
	'nao conte com isso.',
	'minhas fontes dizem que nao.',
	'muito improvavel.',
	'definitivamente nao.',
]

const SLOT_ICONS = ['🍒', '🍋', '🔔', '🍀', '💎', '7️⃣']

function shipName(a, b) {
	const cleanA = a.replace(/^@/, '').trim()
	const cleanB = b.replace(/^@/, '').trim()
	if (cleanA.length < 2 || cleanB.length < 2) return `${cleanA}${cleanB}`
	const halfA = cleanA.slice(0, Math.ceil(cleanA.length / 2))
	const halfB = cleanB.slice(Math.floor(cleanB.length / 2))
	return halfA + halfB.toLowerCase()
}

export default [
	{
		name: 'dado',
		aliases: ['dice', 'd6', 'd20', 'rolar'],
		category: 'diversao',
		description: 'Rola dados animados (suporta RPG ex: 2d20, 3d6+5 ou apenas lados).',
		usage: '[lados | QtdDLados(+mod)]',
		example: '.dado   |   .dado 20   |   .dado 3d6+2',
		cooldown: 1500,
		exec: async (ctx) => {
			const raw = (ctx.args[0] || '6').toLowerCase().trim()
			const rpg = /^(\d{1,2})?d(\d{1,4})([+-]\d{1,3})?$/.exec(raw)
			const count = rpg ? Math.min(Math.max(Number.parseInt(rpg[1] || '1', 10), 1), 10) : 1
			const sides = rpg
				? Math.min(Math.max(Number.parseInt(rpg[2], 10), 2), 1000)
				: Math.min(Math.max(Number.parseInt(raw, 10) || 6, 2), 1000)
			const mod = rpg?.[3] ? Number.parseInt(rpg[3], 10) : 0

			const rolls = Array.from({ length: count }, () => randomInt(1, sides))
			const subtotal = rolls.reduce((a, b) => a + b, 0)
			const total = subtotal + mod
			const critTag =
				count === 1 && rolls[0] === sides ? ' 🔥 *CRITICO MAXIMO!*' : count === 1 && rolls[0] === 1 ? ' 💀 *FALHA CRITICA!*' : ''

			const fmtRoll = (arr) => arr.map((v) => `[ ${v} ]`).join(' ')
			const modStr = mod > 0 ? ` + ${mod}` : mod < 0 ? ` - ${Math.abs(mod)}` : ''

			await ctx.animate(
				[
					`🎲 jogando ${count}d${sides}${modStr}...`,
					`🎲 ${fmtRoll(Array.from({ length: count }, () => randomInt(1, sides)))}`,
					`🎲 ${fmtRoll(Array.from({ length: count }, () => randomInt(1, sides)))}`,
					montar(
						titulo('🎲', `Resultado (${count}d${sides}${modStr})`),
						`${fmtRoll(rolls)} → *Total: ${total}*${critTag}`,
					),
				],
				340,
			)
		},
	},

	{
		name: 'moeda',
		aliases: ['coin', 'caraoucoroa'],
		category: 'diversao',
		description: 'Joga uma moeda animada (aceita aposta: cara ou coroa).',
		usage: '[cara | coroa]',
		example: '.moeda   |   .moeda cara',
		cooldown: 1500,
		exec: async (ctx) => {
			const bet = /^(cara|coroa)$/i.test(ctx.args[0] || '') ? ctx.args[0].toLowerCase() : null
			const lado = pick(['cara', 'coroa'])
			const icon = lado === 'cara' ? '🪙' : '🟡'
			const betResult = bet ? (bet === lado ? '\n🎉 *voce acertou a aposta!*' : `\n💨 errou — voce apostou *${bet}*.`) : ''
			await ctx.animate(
				[
					'🪙 lancando a moeda pro alto...',
					'🔄 _girando no ar..._',
					'✨ _caindo na mesa..._',
					`${icon} deu *${lado.toUpperCase()}*!${betResult}`,
				],
				380,
			)
		},
	},

	{
		name: 'ppt',
		aliases: ['jokenpo', 'pedrapapeltesoura'],
		category: 'diversao',
		description: 'Joga pedra, papel e tesoura animado contra o bot.',
		usage: '<pedra|papel|tesoura>',
		example: '.ppt pedra',
		cooldown: 1500,
		exec: async (ctx) => {
			const raw = (ctx.args[0] || '').toLowerCase()
			const choice = PPT_ALIASES[raw]
			if (!choice) return ctx.replyTemp('escolhe: *.ppt pedra*, *.ppt papel* ou *.ppt tesoura*', 12_000)
			const bot = pick(Object.keys(PPT_CHOICES))
			const beats = { pedra: 'tesoura', papel: 'pedra', tesoura: 'papel' }
			const result = choice === bot ? '🙃 EMPATE!' : beats[choice] === bot ? '🎉 VOCE GANHOU!' : '😎 EU GANHEI!'
			await ctx.animate(
				[
					'✊ Jo...',
					'✋ Ken...',
					'✌️ Po!',
					montar(
						titulo('🥊', 'Jokenpo'),
						`${PPT_CHOICES[choice]} *Voce*  ×  ${PPT_CHOICES[bot]} *ZapForge*\n▸ *${result}*`,
					),
				],
				360,
			)
		},
	},

	{
		name: 'ship',
		aliases: ['shippar', 'casal'],
		category: 'diversao',
		description: 'Calcula sintonia, nome do casal, quimica e futuro entre duas pessoas.',
		usage: '<nome1> e <nome2>  (ou mencione / responda alguem)',
		example: '.ship Joao e Cecilia',
		cooldown: 2000,
		exec: async (ctx) => {
			const mentions = ctx.mentions || []
			let a
			let b
			let sendMentions = []

			if (mentions.length >= 2) {
				a = `@${mentions[0].split('@')[0]}`
				b = `@${mentions[1].split('@')[0]}`
				sendMentions = [mentions[0], mentions[1]]
			} else if (mentions.length === 1) {
				a = `@${mentions[0].split('@')[0]}`
				b = `@${ctx.senderNumber}`
				sendMentions = [mentions[0], ctx.sender]
			} else if (!ctx.query && ctx.quoted?.participant) {
				a = `@${ctx.senderNumber}`
				b = `@${ctx.quoted.participant.split('@')[0]}`
				sendMentions = [ctx.sender, ctx.quoted.participant]
			} else {
				const parts = ctx.query
					.split(/\s+(?:e|com|\+|x|&)\s+|,\s*/i)
					.map((s) => s.trim())
					.filter(Boolean)
				if (parts.length < 2) {
					return ctx.replyTemp(aviso('usa: *.ship nome1 e nome2*', 'ou mencione / responda uma mensagem.'), 12_000)
				}
				;[a, b] = parts
			}

			const pairKey = [a, b].map((s) => s.toLowerCase()).sort().join('+')
			const seed = [...pairKey].reduce((acc, char, i) => acc + char.charCodeAt(0) * (i + 1), 0)
			const percent = (seed * 7 + 13) % 101
			const quimica = (seed * 11 + 29) % 101
			const zoeira = (seed * 17 + 7) % 101
			const ciume = (seed * 23 + 3) % 101

			const line = SHIP_LINES[Math.min(SHIP_LINES.length - 1, Math.floor(percent / 20))]
			const nomeCasal = sendMentions.length ? null : shipName(a, b)
			const opts = sendMentions.length ? { mentions: sendMentions } : {}

			const header = `💘 *${a}*  +  *${b}*`
			const finalCard = [
				header,
				`\`[${barra(percent, 100, 12)}]\` *${percent}%*`,
				nomeCasal ? `▸ _casal:_ *${nomeCasal}*` : null,
				`▸ quimica ${quimica}% · zoeira ${zoeira}% · ciume ${ciume}%`,
				`_${line}_`,
			]
				.filter(Boolean)
				.join('\n')

			await ctx.animate(
				[
					`${header}\n\`[░░░░░░░░░░░░]\` lendo coracoes...`,
					`${header}\n\`[${barra(Math.round(percent * 0.45), 100, 12)}]\` ${Math.round(percent * 0.45)}%`,
					`${header}\n\`[${barra(Math.round(percent * 0.8), 100, 12)}]\` ${Math.round(percent * 0.8)}%`,
					finalCard,
				],
				360,
				opts,
			)
		},
	},

	{
		name: 'duelo',
		aliases: ['x1', 'batalha', 'pvp'],
		category: 'diversao',
		description: 'Batalha RPG animada em turnos contra alguem do grupo ou contra o bot.',
		usage: '[mencione, responda ou digite o nome]',
		example: '.duelo @fulano',
		cooldown: 3500,
		exec: async (ctx) => {
			const targetJid = ctx.mentions?.[0] || ctx.quoted?.participant || null
			const p1 = `@${ctx.senderNumber}`
			const p2 = targetJid ? `@${targetJid.split('@')[0]}` : ctx.query || 'ZapForge'
			const mentions = targetJid ? [ctx.sender, targetJid] : [ctx.sender]

			let hp1 = 100
			let hp2 = 100
			const golpes = ['soco direto', 'voadora', 'chute giratorio', 'raio plasma', 'combo supremo', 'contra-ataque']

			const frameText = (logLine) =>
				[
					`⚔️ *ARENA DUELO:* ${p1} vs ${p2}`,
					`▸ ${p1}: \`${barra(hp1, 100, 10)}\` ${hp1}%`,
					`▸ ${p2}: \`${barra(hp2, 100, 10)}\` ${hp2}%`,
					logLine ? `\n_${logLine}_` : '',
				].join('\n')

			const frames = [frameText('entrando na arena...')]

			let round = 1
			while (hp1 > 0 && hp2 > 0 && round <= 5) {
				const miss1 = randomInt(1, 10) === 1
				const atk1 = miss1 ? 0 : randomInt(16, 40)
				const crit1 = atk1 >= 34 ? ' *(CRITICO!)*' : ''
				hp2 = Math.max(0, hp2 - atk1)

				let logMsg = miss1
					? `R${round}: ${p1} tentou atacar mas ${p2} desviou!`
					: `R${round}: ${p1} acertou *${pick(golpes)}* (-${atk1} HP)${crit1}`
				if (hp2 > 0) {
					const miss2 = randomInt(1, 10) === 1
					const atk2 = miss2 ? 0 : randomInt(16, 40)
					const crit2 = atk2 >= 34 ? ' *(CRITICO!)*' : ''
					hp1 = Math.max(0, hp1 - atk2)
					logMsg += miss2
						? `\nR${round}: ${p2} errou o golpe!`
						: `\nR${round}: ${p2} respondeu com *${pick(golpes)}* (-${atk2} HP)${crit2}`
				}
				frames.push(frameText(logMsg))
				round++
			}

			const winner = hp1 === hp2 ? '🤝 *EMPATE TECNICO!*' : hp1 > hp2 ? `🏆 *${p1} VENCEU O DUELO!*` : `🏆 *${p2} VENCEU O DUELO!*`
			frames[frames.length - 1] += `\n\n${winner}`

			await ctx.animate(frames, 600, { mentions })
		},
	},

	{
		name: 'cassino',
		aliases: ['slots', 'slot', 'caca-niquel'],
		category: 'diversao',
		description: 'Maquina caca-niquel animada com travamento progressivo.',
		usage: '',
		example: '.cassino',
		cooldown: 2500,
		exec: async (ctx) => {
			const r1 = pick(SLOT_ICONS)
			const r2 = pick(SLOT_ICONS)
			const r3 = pick(SLOT_ICONS)
			const winAll = r1 === r2 && r2 === r3
			const winPair = r1 === r2 || r2 === r3 || r1 === r3
			const status = winAll
				? r1 === '7️⃣'
					? '💰 *MEGA JACKPOT 777! (100x)*'
					: '🎉 *TRIPLO! Voce ganhou! (10x)*'
				: winPair
					? '✨ *QUASE! Deu par (2x)*'
					: '💨 nao foi dessa vez — tente de novo.'

			const box = (a, b, c, foot) => `🎰 *ZAPFORGE CASSINO*\n╔═══╦═══╦═══╗\n║ ${a} ║ ${b} ║ ${c} ║\n╚═══╩═══╩═══╝\n${foot}`

			await ctx.animate(
				[
					box(pick(SLOT_ICONS), pick(SLOT_ICONS), pick(SLOT_ICONS), '_girando rolos..._'),
					box(r1, pick(SLOT_ICONS), pick(SLOT_ICONS), '_travou o 1o rolo..._'),
					box(r1, r2, pick(SLOT_ICONS), '_travou o 2o rolo..._'),
					box(r1, r2, r3, status),
				],
				400,
			)
		},
	},

	{
		name: 'top5',
		aliases: ['ranking', 'topgrupo'],
		category: 'diversao',
		description: 'Ranking animado com os 5 membros do grupo para qualquer tema.',
		usage: '[tema]',
		example: '.top5 mais brabos',
		groupOnly: true,
		cooldown: 4000,
		exec: async (ctx) => {
			const tema = ctx.query || 'mais brabos do grupo'
			const participants = (ctx.groupMeta?.participants || []).map((entry) => entry.id || entry.jid).filter(Boolean)
			if (!participants.length) return ctx.replyTemp(aviso('nao consegui listar os membros.'), 10_000)

			const pool = [...participants]
			const chosen = []
			while (chosen.length < 5 && pool.length) {
				chosen.push(pool.splice(Math.floor(Math.random() * pool.length), 1)[0])
			}
			const scores = chosen.map((jid) => ({ jid, pct: randomInt(40, 100) })).sort((a, b) => b.pct - a.pct)
			const medals = ['🥇', '🥈', '🥉', '4️⃣', '5️⃣']
			const lines = scores.map((item, i) => `${medals[i]} @${item.jid.split('@')[0]} — \`${barra(item.pct, 100, 6)}\` *${item.pct}%*`)

			await ctx.animate(
				[
					`🏆 calculando *TOP ${scores.length}: ${tema}*...`,
					montar(titulo('🏆', `TOP ${scores.length}: ${tema}`), lines.join('\n')),
				],
				450,
				{ mentions: scores.map((s) => s.jid) },
			)
		},
	},

	{
		name: 'vd',
		aliases: ['verdade', 'desafio', 'verdadedesafio'],
		category: 'diversao',
		description: 'Gira a garrafa animado e sorteia uma verdade ou desafio.',
		usage: '[verdade|desafio]',
		example: '.vd  |  .verdade  |  .desafio',
		cooldown: 2000,
		exec: async (ctx) => {
			const used = ctx.usedName
			const arg = (ctx.args[0] || '').toLowerCase()
			let tipo = null
			if (used === 'verdade' || arg === 'verdade' || arg === 'v') tipo = 'verdade'
			else if (used === 'desafio' || arg === 'desafio' || arg === 'd') tipo = 'desafio'
			else tipo = Math.random() < 0.5 ? 'verdade' : 'desafio'

			const pergunta = tipo === 'verdade' ? pick(VERDADES) : pick(DESAFIOS)
			const target = ctx.mentions?.[0] || ctx.quoted?.participant || null
			const who = target ? `@${target.split('@')[0]}, ` : ''
			const icon = tipo === 'verdade' ? '🤫' : '🔥'
			await ctx.animate(
				[
					'🍾 _girando a garrafa..._',
					`🎯 parou em *${tipo.toUpperCase()}*!`,
					montar(titulo(icon, tipo.toUpperCase()), `${who}${pergunta}`),
				],
				400,
				target ? { mentions: [target] } : {},
			)
		},
	},

	{
		name: 'bola8',
		aliases: ['8ball', 'oraculo'],
		category: 'diversao',
		description: 'Bola 8 magica animada para responder qualquer pergunta.',
		usage: '<pergunta>',
		example: '.8ball hoje da bom?',
		cooldown: 1800,
		exec: async (ctx) => {
			if (!ctx.query) return ctx.replyTemp(aviso('faca uma pergunta.', `ex: ${cmd(ctx, '8ball', 'hoje da bom?')}`), 12_000)
			await ctx.animate(
				[
					`🎱 _"${ctx.query}"_\nchacoalhando a bola 8...`,
					`🎱 _"${ctx.query}"_\n🔮 consultando o destino...`,
					montar(titulo('🎱', 'Oraculo Bola 8', ctx.query), `▸ *${pick(BALL_ANSWERS)}*`),
				],
				450,
			)
		},
	},

	{
		name: 'hack',
		aliases: ['hackear'],
		category: 'diversao',
		description: 'Simula uma invasao terminal animada (zoeira) em um membro.',
		usage: '<mencione, responda ou nome>',
		example: '.hack @fulano',
		cooldown: 3500,
		exec: async (ctx) => {
			const targetJid = ctx.mentions?.[0] || ctx.quoted?.participant || null
			const alvo = targetJid ? `@${targetJid.split('@')[0]}` : ctx.query || `@${ctx.senderNumber}`
			const mentions = targetJid ? [targetJid] : []
			const fakeIp = `192.168.${randomInt(0, 255)}.${randomInt(2, 254)}`
			const senhas = ['123456', 'senha123', 'amopao', 'batman99', 'wifi_gratis', 'zapzap2026']
			const segredos = [
				'mandou audio de 5 minutos e apagou',
				'pesquisou "como ficar rico rapido"',
				'salvou o proprio contato como "Amor"',
				'dormiu no meio da call',
				'ainda joga no modo facil',
				'salva figurinha dos outros sem dar like',
			]
			await ctx.animate(
				[
					`💻 *SCANNER* · localizando ${alvo}...\n\`[${barra(20, 100)}] 20%\``,
					`🔓 *BYPASS* · quebrando firewall (${fakeIp})...\n\`[${barra(55, 100)}] 55%\``,
					`📂 *DUMP* · extraindo dados secretos...\n\`[${barra(85, 100)}] 85%\``,
					montar(
						titulo('💻', 'Relatorio do Alvo'),
						`▸ *alvo:* ${alvo}`,
						tabela([
							['ip', fakeIp],
							['wifi', pick(senhas)],
							['segredo', pick(segredos)],
						]),
						'_brincadeira — nenhum dado real foi acessado._',
					),
				],
				460,
				mentions.length ? { mentions } : {},
			)
		},
	},

	{
		name: 'sorteio',
		aliases: ['sortear', 'escolher'],
		category: 'diversao',
		description: 'Sorteio animado entre todos os membros do grupo.',
		usage: '[quantidade] [premio]',
		example: '.sorteio 2 VIP do grupo',
		groupOnly: true,
		cooldown: 3000,
		exec: async (ctx) => {
			const firstIsNum = /^\d+$/.test(ctx.args[0] || '')
			const amount = firstIsNum ? Math.min(Math.max(Number.parseInt(ctx.args[0], 10) || 1, 1), 10) : 1
			const prize = firstIsNum ? ctx.args.slice(1).join(' ').trim() : ctx.query
			const participants = (ctx.groupMeta?.participants || []).map((entry) => entry.id || entry.jid).filter(Boolean)
			if (!participants.length) return ctx.reply('nao consegui listar os membros.')
			const chosen = []
			const pool = [...participants]
			for (let index = 0; index < amount && pool.length; index++) {
				chosen.push(pool.splice(Math.floor(Math.random() * pool.length), 1)[0])
			}
			const list = chosen.map((jid, i) => `${i + 1}. @${jid.split('@')[0]}`).join('\n')
			await ctx.animate(
				[
					'🎲 _preparando sorteio..._',
					'🥁 _rufando os tambores..._',
					montar(titulo('🎉', prize ? `Sorteio: ${prize}` : 'Sorteio Realizado'), list),
				],
				450,
				{ mentions: chosen },
			)
		},
	},

	{
		name: 'roleta',
		aliases: ['chance', 'porcento'],
		category: 'diversao',
		description: 'Calcula uma probabilidade com barra animada e veredito.',
		usage: '<pergunta>',
		example: '.roleta eu vou passar de ano?',
		cooldown: 2000,
		exec: async (ctx) => {
			const percent = randomInt(0, 100)
			const verdict = percent > 75 ? 'com certeza sim!' : percent > 50 ? 'provavelmente sim' : percent > 25 ? 'talvez...' : 'melhor nao contar com isso'
			const title = ctx.query || 'chance agora'
			await ctx.animate(
				[
					`🎰 _${title}_\n\`[░░░░░░░░░░]\` girando...`,
					`🎰 _${title}_\n\`[${barra(50, 100)}]\` calculando...`,
					montar(titulo('💫', 'Roleta de Chances', title), `\`[${barra(percent, 100)}]\` *${percent}%*\n▸ _${verdict}_`),
				],
				380,
			)
		},
	},

	{
		name: 'roletarussa',
		aliases: ['rr', 'revolver'],
		category: 'diversao',
		description: 'Roleta russa animada com tambor de 6 camaras.',
		usage: '[mencione alguem]',
		example: '.roletarussa',
		cooldown: 2500,
		exec: async (ctx) => {
			const target = ctx.mentions?.[0] || ctx.quoted?.participant || ctx.sender
			const shot = randomInt(1, 6) === 1
			await ctx.animate(
				[
					`🔫 @${target.split('@')[0]} pegou o revolver...`,
					'🔄 _girando o tambor de 6 camaras..._',
					'☝️ _puxando o gatilho..._',
					shot
						? `💥 *BANG!* @${target.split('@')[0]} foi eliminado(a) na roleta russa! 💀`
						: `😮‍💨 *click...* camara vazia! @${target.split('@')[0]} sobreviveu!`,
				],
				520,
				{ mentions: [target] },
			)
		},
	},

	{
		name: 'nick',
		aliases: ['apelido', 'ship-nome', 'titulo'],
		category: 'diversao',
		description: 'Gera um titulo/apelido epico aleatorio com animacao.',
		usage: '[nome]',
		example: '.nick joao',
		cooldown: 1500,
		exec: async (ctx) => {
			const adjectives = ['Sombrio', 'Dourado', 'Veloz', 'Misterioso', 'Lendario', 'Furioso', 'Sereno', 'Astuto', 'Supremo', 'Imortal']
			const nouns = ['Lobo', 'Falcao', 'Dragao', 'Tigre', 'Corvo', 'Pantera', 'Lince', 'Tubarao', 'Fenix', 'Samurai']
			const base = ctx.query || `@${ctx.senderNumber}`
			await ctx.animate(
				[
					'🏷️ _forjando titulo..._',
					cartao('🏷️', 'Titulo Desbloqueado', [['usuario', base], ['titulo', `${pick(adjectives)} ${pick(nouns)}`]]),
				],
				360,
				!ctx.query ? { mentions: [ctx.sender] } : {},
			)
		},
	},

	{
		name: 'quiz',
		aliases: ['trivia', 'pergunta'],
		category: 'diversao',
		description: 'Desafio interativo de perguntas e respostas por enquete.',
		usage: '',
		example: '.quiz',
		cooldown: 3000,
		exec: async (ctx) => {
			const item = pick(QUIZ_BANK)
			await ctx.animate(['🧠 _sorteando desafio..._', `🧠 *QUIZ ZAPFORGE*\n_${item.q}_`], 320)
			await sendWizardPoll(ctx, {
				title: `🧠 ${item.q}`,
				options: item.opts.map((label, idx) => ({ id: String(idx), label })),
				onSelect: async (choice) => {
					const idx = Number(choice.id)
					const acertou = idx === item.ans
					await ctx.reply(
						montar(
							titulo(acertou ? '✅' : '❌', acertou ? 'Acertou na mosca!' : 'Errou!'),
							`▸ *resposta certa:* ${item.opts[item.ans]}\n▸ _${item.exp}_`,
						),
					)
				},
			})
		},
	},

	{
		name: 'akinator',
		aliases: ['aki', 'genio', 'adivinhar'],
		category: 'diversao',
		description: 'Genio interativo por enquete que adivinha quem voce esta pensando e envia a foto.',
		usage: '[tema opcional: futebol | anime | youtuber | jogo...]',
		example: '.akinator   |   .aki anime',
		cooldown: 4000,
		exec: async (ctx) => {
			if (!aiReady()) {
				return ctx.replyTemp(aviso('o Akinator precisa da IA configurada (`AI_API_KEY` no `.env`).'), 12_000)
			}

			const tema = ctx.query.trim()
			const state = {
				step: 1,
				maxSteps: 16,
				history: [],
				rejected: [],
				tema,
				boardKey: null,
				lastGuessKey: null,
			}

			const boardMsg = await ctx.animate(
				[
					'🧞 _invocando o Genio..._',
					renderAkiBoard(state, tema ? `Tema: ${tema}` : 'Pense em alguem real ou ficticio', 5),
				],
				300,
			)
			state.boardKey = boardMsg?.key || null

			const firstQuestion = tema
				? await nextAkinatorTurn(state)
				: { action: 'ask', question: 'Essa pessoa (ou personagem) existe na vida real?', confidence: 5 }

			await runAkinatorStep(ctx, state, firstQuestion)
		},
	},

	{
		name: 'jogodavelha',
		aliases: ['velha', 'ttt', 'tictactoe'],
		category: 'diversao',
		description: 'Jogo da Velha contra a IA (Minimax) com tabuleiro ao vivo e enquete.',
		usage: '',
		example: '.jogodavelha',
		cooldown: 3000,
		exec: async (ctx) => {
			await sendWizardPoll(ctx, {
				title: '❌⭕ Jogo da Velha — Escolha a dificuldade da IA:',
				keepPoll: true,
				options: [
					{ id: 'easy', label: '🟢 Facil (aleatorio)' },
					{ id: 'medium', label: '🟡 Medio (esperto)' },
					{ id: 'hard', label: '🔴 Impossivel (Minimax)' },
				],
				onSelect: async (diff) => {
					const board = Array(9).fill(null)
					const boardMsg = await ctx.animate(
						['🎮 _preparando tabuleiro..._', renderTTTBoard(board, `Dificuldade: *${diff.label}*`)],
						280,
					)
					await playTTTRound(ctx, board, diff.id, boardMsg?.key || null)
				},
			})
		},
	},

	{
		name: 'forca',
		aliases: ['hangman'],
		category: 'diversao',
		description: 'Jogo da Forca interativo por enquete com boneco animado.',
		usage: '[tema opcional]',
		example: '.forca   |   .forca tecnologia',
		cooldown: 3000,
		exec: async (ctx) => {
			const tema = ctx.query.trim()
			let entry = null
			if (tema && aiReady()) {
				try {
					const { text } = await chat(
						[
							{ role: 'system', content: 'Gere uma palavra em portugues (sem acento, 5-10 letras, sem espacos) para Jogo da Forca. JSON: {"word":"PALAVRA","hint":"Dica curta"}' },
							{ role: 'user', content: `Tema: ${tema}` },
						],
						{ json: true, temperature: 0.7, maxTokens: 100, timeout: 10_000 },
					)
					const p = parseJsonLoose(text)
					if (p?.word && /^[a-zA-Z]{4,12}$/.test(p.word.trim())) {
						entry = { word: p.word.trim().toUpperCase(), hint: p.hint || tema }
					}
				} catch {
					/* usa banco local */
				}
			}
			if (!entry) entry = pick(FORCA_WORDS)

			const state = {
				word: entry.word.toUpperCase(),
				hint: entry.hint,
				guessed: new Set(),
				errors: 0,
				maxErrors: 6,
				boardKey: null,
			}

			const boardMsg = await ctx.animate(
				['🪢 _armando a forca..._', renderForcaBoard(state, 'Escolha um grupo de letras ou chute!')],
				300,
			)
			state.boardKey = boardMsg?.key || null
			await runForcaStep(ctx, state)
		},
	},

	{
		name: 'rpg',
		aliases: ['arena', 'dungeon', 'masmorra'],
		category: 'diversao',
		description: 'Batalha RPG por turnos contra monstros com HP, Mana, critico e pocoes.',
		usage: '',
		example: '.rpg',
		cooldown: 4000,
		exec: async (ctx) => {
			const foe = { ...pick(RPG_MONSTERS) }
			const state = {
				turn: 1,
				playerHp: 100,
				playerMaxHp: 100,
				mana: 50,
				maxMana: 50,
				potions: 2,
				defending: false,
				foe,
				foeMaxHp: foe.hp,
				log: `Um *${foe.emoji} ${foe.name}* selvagem apareceu!`,
				boardKey: null,
			}
			const msg = await ctx.animate(
				['⚔️ _entrando na masmorra..._', renderRpgBoard(state)],
				320,
			)
			state.boardKey = msg?.key || null
			await runRpgStep(ctx, state)
		},
	},

	{
		name: 'compatibilidade',
		aliases: ['match', 'amizade'],
		category: 'diversao',
		description: 'Medidor animado de energia, amizade, quimica e caos entre duas pessoas.',
		usage: '@p1 @p2  (ou nome1 / nome2)',
		example: '.match @joao @maria',
		cooldown: 3000,
		exec: async (ctx) => {
			const parts = ctx.mentions.length >= 2
				? ctx.mentions.slice(0, 2).map((j) => `@${j.split('@')[0]}`)
				: ctx.argText.split(/\s*(?:e|com|&|\/|\+)\s*/i).filter(Boolean)

			const a = parts[0] || ctx.pushName || 'Pessoa A'
			const b = parts[1] || (ctx.mentions[0] ? `@${ctx.mentions[0].split('@')[0]}` : 'ZapForge')
			const amor = randomInt(10, 100)
			const amizade = randomInt(25, 100)
			const caos = randomInt(5, 100)
			const media = Math.round((amor + amizade + (100 - Math.abs(50 - caos))) / 3)

			await ctx.animate(
				[
					montar(titulo('🔮', 'Scanner de Energia', `${a} × ${b}`), `▸ _calibrando sensores..._\n\`[${barra(20, 100, 12)}] 20%\``),
					montar(titulo('🔮', 'Scanner de Energia', `${a} × ${b}`), `▸ _medindo quimica e caos..._\n\`[${barra(65, 100, 12)}] 65%\``),
					cartao('🔮', 'Resultado da Conexao', [
						['dupla', `${a} × ${b}`],
						['quimica', `\`[${barra(amor, 100, 10)}] ${amor}%\``],
						['amizade', `\`[${barra(amizade, 100, 10)}] ${amizade}%\``],
						['caos', `\`[${barra(caos, 100, 10)}] ${caos}%\``],
						['sintonia', `*${media}%*`],
					]),
				],
				480,
				{ mentions: ctx.mentions },
			)
		},
	},
]

function renderAkiBoard(state, statusLine, confidence = 5) {
	const last = state.history.at(-1)
	return montar(
		titulo('🧞', 'Akinator ZapForge', `Pergunta ${state.step}/${state.maxSteps}`),
		[
			`▸ *certeza:* \`[${barra(confidence, 100, 10)}] ${confidence}%\``,
			last ? `▸ *ultima:* _${truncate(last.q, 40)}_ → *${last.a}*` : null,
			statusLine ? `▸ ${statusLine}` : null,
		]
			.filter(Boolean)
			.join('\n'),
	)
}

async function updateAkiBoard(ctx, state, text) {
	if (!state.boardKey) return
	await ctx.sock.sendMessage(ctx.chat, { text, edit: state.boardKey }).catch(() => {})
}

async function deleteMsg(ctx, key) {
	if (!key) return
	await ctx.sock.sendMessage(ctx.chat, { delete: key }).catch(() => {})
}

const AKI_SYSTEM_PROMPT = `Voce e um mestre do Akinator em Portugues (Brasil). Descubra em 7-12 perguntas.

Estrategia obrigatoria:
1. Liste mentalmente "candidates" (3-5 nomes que combinam com as respostas ate agora).
2. Escolha a pergunta que divide os candidatos ao meio (genero, BR/gringo, vivo/morto, area: futebol/musica/games/anime/youtube/cinema/politica).
3. Se a resposta for "Nao sei", mude de angulo completamente.
4. NUNCA repita perguntas nem palpite alguem que ja esta em rejected.
5. Palpite a partir da rodada 5 se certeza >= 96%, ou a partir da rodada 7 se certeza >= 82%.
6. Responda SOMENTE JSON puro, em um dos dois formatos:
   - Pergunta: {"candidates":["A","B"],"action":"ask","question":"...","confidence":40}
   - Palpite:  {"candidates":["X"],"action":"guess","name":"X","description":"...","wiki":"X","confidence":93}`

async function nextAkinatorTurn(state) {
	const lines = [
		state.tema ? `Tema escolhido pelo jogador: ${state.tema}` : 'Tema livre (pessoa real ou personagem ficticio)',
		`Rodada atual: ${state.step}/${state.maxSteps}`,
		state.rejected.length ? `Palpites ja rejeitados (NAO repetir): ${state.rejected.join(', ')}` : null,
		state.history.length
			? `Historico de perguntas e respostas:\n${state.history.map((h, i) => `${i + 1}. ${h.q} -> ${h.a}`).join('\n')}`
			: 'Ainda nao houve perguntas — faca a primeira pergunta estrategica.',
		state.step >= state.maxSteps ? 'Ultima rodada: faca seu melhor palpite final agora com action "guess".' : null,
	]
		.filter(Boolean)
		.join('\n\n')

	const { text } = await chat(
		[
			{ role: 'system', content: AKI_SYSTEM_PROMPT },
			{ role: 'user', content: lines },
		],
		{ json: true, temperature: 0.15, maxTokens: 220, timeout: 25_000 },
	)

	const parsed = parseJsonLoose(text)
	if (!parsed || !parsed.action) {
		return { action: 'ask', question: 'Essa pessoa e muito famosa na internet?', confidence: 30 }
	}
	// guarda só os campos necessários, descarta candidates
	const { action, question, name, description, wiki, confidence } = parsed
	if (action === 'guess' && state.step < 5 && (confidence || 0) < 96) {
		// IA tentou palpitar cedo demais sem certeza — força mais uma pergunta
		return { action: 'ask', question: question || 'Essa pessoa aparece muito nas redes sociais?', confidence: Math.min(confidence || 50, 80) }
	}
	return { action, question, name, description, wiki, confidence }
}

const AKI_UA = 'ZapForgeBot/1.0 (WhatsApp Bot)'

async function fetchCharacterImage(name, wikiHint = '') {
	const queries = [...new Set([wikiHint, name].map((s) => String(s || '').trim()).filter(Boolean))]
	for (const lang of ['pt', 'en']) {
		for (const q of queries) {
			try {
				const url = `https://${lang}.wikipedia.org/w/api.php?action=query&generator=search&gsrsearch=${encodeURIComponent(q)}&gsrlimit=3&prop=pageimages&piprop=thumbnail&pithumbsize=640&format=json`
				const json = await getJson(url, { headers: { 'User-Agent': AKI_UA }, timeout: 8000 })
				const pages = Object.values(json?.query?.pages || {}).sort((a, b) => (a.index ?? 99) - (b.index ?? 99))
				const imgUrl = pages.find((p) => p.thumbnail?.source)?.thumbnail?.source
				if (imgUrl) {
					const imgRes = await request(imgUrl, { headers: { 'User-Agent': AKI_UA }, timeout: 10_000, totalTimeout: 10_000 })
					if (imgRes.ok) return await readBytes(imgRes)
				}
			} catch {
				/* tenta proximo */
			}
		}
	}

	// Fallback AniList (otimo para personagens de anime/manga)
	try {
		const result = await requestJson('https://graphql.anilist.co', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
			body: JSON.stringify({
				query: 'query($s:String){Character(search:$s){image{large}}}',
				variables: { s: name },
			}),
			timeout: 8000,
		})
		if (result.ok) {
			const json = result.json
			const imgUrl = json?.data?.Character?.image?.large
			if (imgUrl) {
				const imgRes = await request(imgUrl, { timeout: 10_000, totalTimeout: 10_000 })
				if (imgRes.ok) return await readBytes(imgRes)
			}
		}
	} catch {
		/* sem imagem */
	}
	return null
}

async function runAkinatorStep(ctx, state, turn) {
	if (turn.action === 'guess' && turn.name) {
		await ctx.react('🔮')
		const confidence = Math.min(99, Math.max(50, Number(turn.confidence) || 88))
		await updateAkiBoard(ctx, state, renderAkiBoard(state, `🔮 *Palpite pronto: ${turn.name}*`, confidence))

		const imgBuf = await fetchCharacterImage(turn.name, turn.wiki)
		const caption = montar(
			titulo('🔮', 'Eu acho que e...', turn.name),
			turn.description ? `▸ _${turn.description}_` : null,
			`▸ *certeza:* \`[${barra(confidence, 100, 10)}] ${confidence}%\``,
		)

		const guessSent = imgBuf
			? await ctx.send({ image: imgBuf, caption })
			: await ctx.send({ text: caption })
		state.lastGuessKey = guessSent?.key || null

		if (state.step >= state.maxSteps) {
			await deleteMsg(ctx, state.boardKey)
			return
		}

		return sendWizardPoll(ctx, {
			title: `🧞 Acertei que era ${truncate(turn.name, 45)}?`,
			keepPoll: true,
			options: [
				{ id: 'yes', label: '🎉 Sim! Acertou em cheio!' },
				{ id: 'continue', label: '🔄 Nao! Continuar perguntando' },
				{ id: 'giveup', label: '🏳️ Encerrar jogo' },
			],
			onSelect: async (choice) => {
				if (choice.id === 'yes') {
					await ctx.react('🏆')
					await updateAkiBoard(
						ctx,
						state,
						cartao('🏆', 'O Genio Venceu!', [
							['personagem', turn.name],
							['perguntas', String(state.step)],
							['certeza', `${confidence}%`],
						]),
					)
					return
				}
				if (choice.id === 'giveup') {
					await deleteMsg(ctx, state.lastGuessKey)
					await updateAkiBoard(ctx, state, '🧞 _boa! voce me venceu dessa vez — manda `.aki` pra revanche!_')
					return
				}
				// Apaga o palpite errado para manter o chat limpo e continua perguntando.
				await deleteMsg(ctx, state.lastGuessKey)
				state.lastGuessKey = null
				state.rejected.push(turn.name)
				state.history.push({ q: `Palpite: ${turn.name}?`, a: 'Nao e essa pessoa' })
				state.step++
				await updateAkiBoard(ctx, state, renderAkiBoard(state, '⏳ _recalculando nova pergunta..._', Math.max(20, confidence - 25)))
				const next = await nextAkinatorTurn(state)
				return runAkinatorStep(ctx, state, next)
			},
		})
	}

	const question = truncate(String(turn.question || 'Essa pessoa e famosa no Brasil?'), 90)
	const conf = Math.min(95, Math.max(5, Number(turn.confidence) || Math.min(80, state.step * 7)))
	await updateAkiBoard(ctx, state, renderAkiBoard(state, '_vote na enquete abaixo 👇_', conf))

	const title = `🧞 [${state.step}/${state.maxSteps}] ${question}`.slice(0, 250)

	return sendWizardPoll(ctx, {
		title,
		keepPoll: true,
		options: [
			{ id: 'Sim', label: '✅ Sim' },
			{ id: 'Nao', label: '❌ Nao' },
			{ id: 'Nao sei', label: '🤷 Nao sei' },
			{ id: 'Provavelmente sim', label: '🤔 Provavelmente sim' },
			{ id: 'Provavelmente nao', label: '😕 Provavelmente nao' },
			{ id: 'quit', label: '🚪 Desistir' },
		],
		onSelect: async (choice) => {
			if (choice.id === 'quit') {
				await updateAkiBoard(ctx, state, '🧞 _jogo encerrado! use `.akinator` quando quiser tentar de novo._')
				return
			}
			state.history.push({ q: question, a: choice.id })
			state.step++
			await updateAkiBoard(ctx, state, renderAkiBoard(state, '⏳ _pensando na proxima pergunta..._', conf))
			const next = await nextAkinatorTurn(state)
			return runAkinatorStep(ctx, state, next)
		},
	})
}

// ── Jogo da Velha (Minimax) ─────────────────────────────────

const TTT_NUMS = ['1️⃣', '2️⃣', '3️⃣', '4️⃣', '5️⃣', '6️⃣', '7️⃣', '8️⃣', '9️⃣']
const TTT_WINS = [
	[0, 1, 2], [3, 4, 5], [6, 7, 8],
	[0, 3, 6], [1, 4, 7], [2, 5, 8],
	[0, 4, 8], [2, 4, 6],
]

function tttWinner(b) {
	for (const [a, c, d] of TTT_WINS) {
		if (b[a] && b[a] === b[c] && b[a] === b[d]) return b[a]
	}
	return b.every(Boolean) ? 'draw' : null
}

function tttMinimax(b, isAi, depth = 0) {
	const w = tttWinner(b)
	if (w === 'O') return 10 - depth
	if (w === 'X') return depth - 10
	if (w === 'draw') return 0
	let best = isAi ? -Infinity : Infinity
	for (let i = 0; i < 9; i++) {
		if (b[i]) continue
		b[i] = isAi ? 'O' : 'X'
		const score = tttMinimax(b, !isAi, depth + 1)
		b[i] = null
		best = isAi ? Math.max(best, score) : Math.min(best, score)
	}
	return best
}

function tttBotMove(b, diff) {
	const empty = b.map((v, i) => (v ? -1 : i)).filter((i) => i >= 0)
	if (!empty.length) return -1
	if (diff === 'easy' || (diff === 'medium' && Math.random() < 0.45)) return pick(empty)
	let bestScore = -Infinity
	let bestMove = empty[0]
	for (const idx of empty) {
		b[idx] = 'O'
		const score = tttMinimax(b, false, 0)
		b[idx] = null
		if (score > bestScore) {
			bestScore = score
			bestMove = idx
		}
	}
	return bestMove
}

function renderTTTBoard(b, status) {
	const cell = (i) => (b[i] === 'X' ? '❌' : b[i] === 'O' ? '⭕' : TTT_NUMS[i])
	const grid = [
		`   ${cell(0)} │ ${cell(1)} │ ${cell(2)}`,
		'   ───┼───┼───',
		`   ${cell(3)} │ ${cell(4)} │ ${cell(5)}`,
		'   ───┼───┼───',
		`   ${cell(6)} │ ${cell(7)} │ ${cell(8)}`,
	].join('\n')
	return montar(titulo('❌⭕', 'Jogo da Velha', 'Voce: ❌ · IA: ⭕'), grid, `▸ ${status}`)
}

async function playTTTRound(ctx, board, diff, boardKey) {
	const free = board.map((v, i) => (v ? -1 : i)).filter((i) => i >= 0)
	if (!free.length) return
	const opts = free.slice(0, 11).map((i) => ({ id: String(i), label: `${TTT_NUMS[i]} Casa ${i + 1}` }))
	opts.push({ id: 'quit', label: '🚪 Desistir' })

	return sendWizardPoll(ctx, {
		title: '❌⭕ Sua vez! Escolha uma casa livre:',
		keepPoll: true,
		options: opts,
		onSelect: async (choice) => {
			if (choice.id === 'quit') {
				if (boardKey) await ctx.sock.sendMessage(ctx.chat, { text: renderTTTBoard(board, '🏳️ _jogo encerrado._'), edit: boardKey }).catch(() => {})
				return
			}
			const pos = Number(choice.id)
			board[pos] = 'X'
			let w = tttWinner(board)
			if (!w) {
				const aiPos = tttBotMove(board, diff)
				if (aiPos >= 0) board[aiPos] = 'O'
				w = tttWinner(board)
			}
			const status =
				w === 'X'
					? '🏆 *VOCE VENCEU!* Manda `.velha` pra revanche!'
					: w === 'O'
						? '🤖 *A IA VENCEU!* Tente outra vez com `.velha`.'
						: w === 'draw'
							? '🤝 *EMPATE!* Deu velha!'
							: '_sua vez na enquete abaixo 👇_'

			if (boardKey) await ctx.sock.sendMessage(ctx.chat, { text: renderTTTBoard(board, status), edit: boardKey }).catch(() => {})
			if (w) {
				await ctx.react(w === 'X' ? '🏆' : w === 'draw' ? '🤝' : '🤖')
				return
			}
			return playTTTRound(ctx, board, diff, boardKey)
		},
	})
}

// ── Jogo da Forca ───────────────────────────────────────────

const FORCA_WORDS = [
	{ word: 'WHATSAPP', hint: 'App de mensagens mais usado do Brasil' },
	{ word: 'JAVASCRIPT', hint: 'Linguagem que move este bot' },
	{ word: 'FIGURINHA', hint: 'Sticker animado com som' },
	{ word: 'NEBULOSA', hint: 'Nuvem gigante de gas no espaco' },
	{ word: 'ALGORITMO', hint: 'Sequencia logica de instrucoes' },
	{ word: 'CHURRASCO', hint: 'Tradicao de domingo com carne na brasa' },
	{ word: 'CIBERNETICA', hint: 'Estudo de sistemas e controle' },
	{ word: 'RELAMPAGO', hint: 'Claridade rapida durante tempestade' },
	{ word: 'ORQUESTRA', hint: 'Conjunto grande de musicos e instrumentos' },
	{ word: 'SUBMARINO', hint: 'Embarcacao que navega embaixo da agua' },
	{ word: 'LABIRINTO', hint: 'Lugar cheio de caminhos sem saida' },
	{ word: 'DINOSAURIO', hint: 'Reptil gigante pre-historico' },
]

const FORCA_STAGES = [
	'  ┌───┐\n  │   │\n      │\n      │\n      │\n══════╧═',
	'  ┌───┐\n  │   │\n  😟  │\n      │\n      │\n══════╧═',
	'  ┌───┐\n  │   │\n  😟  │\n  │   │\n      │\n══════╧═',
	'  ┌───┐\n  │   │\n  😟  │\n /│   │\n      │\n══════╧═',
	'  ┌───┐\n  │   │\n  😟  │\n /│\\  │\n      │\n══════╧═',
	'  ┌───┐\n  │   │\n  😰  │\n /│\\  │\n /    │\n══════╧═',
	'  ┌───┐\n  │   │\n  💀  │\n /│\\  │\n / \\  │\n══════╧═',
]

function renderForcaBoard(state, status) {
	const mask = [...state.word].map((ch) => (state.guessed.has(ch) ? ch : '_')).join(' ')
	const used = [...state.guessed].sort().join(' ') || 'nenhuma'
	const stage = FORCA_STAGES[Math.min(state.errors, FORCA_STAGES.length - 1)]
	return montar(
		titulo('🪢', 'Jogo da Forca', `Erros: ${state.errors}/${state.maxErrors}`),
		`\`\`\`\n${stage}\n\`\`\`\n*${mask}*`,
		[
			`▸ *dica:* _${state.hint}_`,
			`▸ *letras:* \`${used}\``,
			`▸ ${status}`,
		].join('\n'),
	)
}

async function runForcaStep(ctx, state) {
	const groups = [
		{ id: 'AEIOU', label: '🔤 Vogais (A E I O U)' },
		{ id: 'BCDFG', label: '🔡 B · C · D · F · G' },
		{ id: 'HJKLM', label: '🔡 H · J · K · L · M' },
		{ id: 'NPQRS', label: '🔡 N · P · Q · R · S' },
		{ id: 'TVWXYZ', label: '🔡 T · V · W · X · Y · Z' },
		{ id: 'quit', label: '🚪 Desistir' },
	]

	return sendWizardPoll(ctx, {
		title: `🪢 Escolha um bloco de letras (${state.errors}/${state.maxErrors} erros):`,
		keepPoll: true,
		options: groups,
		onSelect: async (grp) => {
			if (grp.id === 'quit') {
				if (state.boardKey) {
					await ctx.sock.sendMessage(ctx.chat, { text: renderForcaBoard(state, `🏳️ _desistiu! A palavra era *${state.word}*._`), edit: state.boardKey }).catch(() => {})
				}
				return
			}
			const avail = [...grp.id].filter((l) => !state.guessed.has(l))
			if (!avail.length) return runForcaStep(ctx, state)

			return sendWizardPoll(ctx, {
				title: `🔡 Qual letra de ${grp.id}?`,
				keepPoll: true,
				options: avail.map((l) => ({ id: l, label: `🔠 Letra ${l}` })),
				onSelect: async (pickLetter) => {
					const ch = pickLetter.id
					state.guessed.add(ch)
					const hit = state.word.includes(ch)
					if (!hit) state.errors++

					const won = [...state.word].every((c) => state.guessed.has(c))
					const lost = state.errors >= state.maxErrors

					const status = won
						? `🎉 *ACERTOU!* A palavra era *${state.word}*!`
						: lost
							? `💀 *ENFORCADO!* A palavra era *${state.word}*.`
							: hit
								? `✅ Boa! A letra *${ch}* existe na palavra.`
								: `❌ Nao tem *${ch}*!`

					if (state.boardKey) {
						await ctx.sock.sendMessage(ctx.chat, { text: renderForcaBoard(state, status), edit: state.boardKey }).catch(() => {})
					}
					if (won || lost) {
						await ctx.react(won ? '🎉' : '💀')
						return
					}
					return runForcaStep(ctx, state)
				},
			})
		},
	})
}

// ── RPG Arena por Turnos ────────────────────────────────────

const RPG_MONSTERS = [
	{ name: 'Goblin Saqueador', emoji: '👺', hp: 85, atk: 14 },
	{ name: 'Esqueleto Guerreiro', emoji: '💀', hp: 95, atk: 16 },
	{ name: 'Golem de Pedra', emoji: '🗿', hp: 120, atk: 15 },
	{ name: 'Dragao Jovem', emoji: '🐉', hp: 135, atk: 20 },
	{ name: 'Necromante Sombrio', emoji: '🧙‍♂️', hp: 105, atk: 18 },
]

function renderRpgBoard(s) {
	return montar(
		titulo('⚔️', 'Arena RPG ZapForge', `Turno ${s.turn}`),
		[
			`🧑 *Voce*     HP \`[${barra(s.playerHp, s.playerMaxHp, 10)}] ${s.playerHp}/${s.playerMaxHp}\``,
			`✨ *Mana*     MP \`[${barra(s.mana, s.maxMana, 10)}] ${s.mana}/${s.maxMana}\`  ·  🧪 Pocoes: *${s.potions}*`,
			`${s.foe.emoji} *${s.foe.name}*  HP \`[${barra(s.foe.hp, s.foeMaxHp, 10)}] ${s.foe.hp}/${s.foeMaxHp}\``,
		].join('\n'),
		`▸ ${s.log}`,
	)
}

async function runRpgStep(ctx, s) {
	return sendWizardPoll(ctx, {
		title: `⚔️ Turno ${s.turn} — Escolha sua acao:`,
		keepPoll: true,
		options: [
			{ id: 'atk', label: '⚔️ Ataque Rapido (12-22 dano)' },
			{ id: 'magic', label: '🔥 Bola de Fogo (20 MP · 28-38 dano)' },
			{ id: 'def', label: '🛡️ Defender (reduz 70% dano + +10 MP)' },
			{ id: 'heal', label: `🧪 Pocao de Cura (+35 HP · ${s.potions} rest.)` },
			{ id: 'flee', label: '🏃 Fugir da Arena' },
		],
		onSelect: async (act) => {
			if (act.id === 'flee') {
				if (s.boardKey) await ctx.sock.sendMessage(ctx.chat, { text: montar(titulo('🏃', 'Fuga!'), `Voce recuou diante de *${s.foe.name}*.`), edit: s.boardKey }).catch(() => {})
				return
			}
			const logs = []
			s.defending = false
			if (act.id === 'atk') {
				const crit = Math.random() < 0.22
				const dmg = randomInt(12, 22) * (crit ? 2 : 1)
				s.foe.hp = Math.max(0, s.foe.hp - dmg)
				logs.push(crit ? `💥 *CRITICO!* Voce causou *${dmg}* de dano!` : `⚔️ Voce atacou e causou *${dmg}* de dano.`)
			} else if (act.id === 'magic') {
				if (s.mana >= 20) {
					s.mana -= 20
					const dmg = randomInt(28, 38)
					s.foe.hp = Math.max(0, s.foe.hp - dmg)
					logs.push(`🔥 *Bola de Fogo!* Causou *${dmg}* de dano!`)
				} else {
					logs.push('⚠️ Mana insuficiente — voce perdeu o foco!')
				}
			} else if (act.id === 'def') {
				s.defending = true
				s.mana = Math.min(s.maxMana, s.mana + 10)
				logs.push('🛡️ Voce levantou o escudo e recuperou *+10 MP*.')
			} else if (act.id === 'heal') {
				if (s.potions > 0) {
					s.potions--
					s.playerHp = Math.min(s.playerMaxHp, s.playerHp + 35)
					logs.push('🧪 Voce bebeu uma pocao e recuperou *+35 HP*!')
				} else {
					logs.push('⚠️ Sem pocoes restantes!')
				}
			}

			if (s.foe.hp > 0) {
				let enemyDmg = randomInt(Math.max(6, s.foe.atk - 4), s.foe.atk + 5)
				if (s.defending) enemyDmg = Math.max(2, Math.round(enemyDmg * 0.3))
				s.playerHp = Math.max(0, s.playerHp - enemyDmg)
				logs.push(`${s.foe.emoji} *${s.foe.name}* contra-atacou (*-${enemyDmg} HP*).`)
			}

			const won = s.foe.hp <= 0
			const lost = s.playerHp <= 0
			if (won) logs.push(`🏆 *VITORIA!* Voce derrotou *${s.foe.name}* em ${s.turn} turnos!`)
			else if (lost) logs.push(`💀 *DERROTA!* *${s.foe.name}* venceu a batalha.`)

			s.log = logs.join('\n▸ ')
			s.turn++

			if (s.boardKey) await ctx.sock.sendMessage(ctx.chat, { text: renderRpgBoard(s), edit: s.boardKey }).catch(() => {})
			if (won || lost) {
				await ctx.react(won ? '🏆' : '💀')
				return
			}
			return runRpgStep(ctx, s)
		},
	})
}
