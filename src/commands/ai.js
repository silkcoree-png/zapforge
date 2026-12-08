/**
 * Comandos de IA / auto-reparo (somente dono, sem envio de banners GIF).
 */

import { chunkText, humanBytes } from '../utils/helpers.js'
import { aiReady, chat, parseJsonLoose } from '../ai/client.js'
import { aiStatus, applyPending, askAI, lastRepair, readRepairLog, rejectPending, requestFix, setAutoRepair } from '../ai/repair.js'
import { scheduleDelete } from '../core/handler.js'
import { aviso, cartao, cmd, criarStatusAnimado, montar, secao, tabela, titulo } from '../ui/format.js'

const sim = (value) => (value ? 'ligado' : 'desligado')

function cartaoStatus() {
	const state = aiStatus()
	if (!state.ready) {
		return montar(
			titulo('🤖', 'IA / Auto-reparo', 'desligada'),
			'para ligar, coloque sua chave no `.env`:',
			'```\nAI_API_KEY=sua_chave\n```',
			'_depois reinicie o bot._',
		)
	}
	return montar(
		titulo('🤖', 'IA / Auto-reparo', state.model),
		tabela([
			['auto-reparo', sim(state.autoRepair)],
			['aplicar', state.autoApply ? 'sozinho' : 'com aprovacao'],
			['reiniciar', sim(state.restart)],
			['usados/hora', `${state.usedThisHour}/${state.maxPerHour}`],
			['na fila', String(state.queue)],
		]),
		state.pending
			? secao(
					'Pendente',
					`proposta de ${state.pending.files.length} arquivo(s):\n${state.pending.files.map((file) => `• \`${file}\``).join('\n')}\n\n\`.ai apply\` ou \`.ai reject\``,
				)
			: null,
		state.last
			? secao(
					'Ultimo reparo',
					tabela([
						['quando', new Date(state.last.at).toLocaleString('pt-BR')],
						['comando', state.last.command || '—'],
						['resultado', state.last.changed ? 'aplicado' : state.last.error ? 'revertido' : 'sem mudanca'],
						...(state.last.files?.length ? [['arquivos', state.last.files.join(', ')]] : []),
					]),
				)
			: null,
		'_use `.ai on` / `.ai off` para controlar._',
	)
}

export default [
	{
		name: 'ai',
		aliases: ['ia', 'reparo', 'auto-fix', 'autofix'],
		category: 'sistema',
		description: 'IA e auto-reparo: status, ligar/desligar, perguntar e corrigir codigo.',
		usage: '[on|off|ask|fix|last|log|apply|reject]',
		example: '.ai   |   .ai fix o comando .tt esta retornando link em vez de video',
		ownerOnly: true,
		cooldown: 3000,
		exec: async (ctx) => {
			const full = ctx.query.trim()
			const [sub, ...restParts] = full.split(/\s+/)
			const rest = restParts.join(' ').trim()
			const action = (sub || 'status').toLowerCase()

			if (action === 'status') {
				return ctx.replyTemp(cartaoStatus(), 45_000)
			}

			if (action === 'on' || action === 'off') {
				if (!aiReady()) return ctx.reply('🤖 sem `AI_API_KEY` no `.env` eu nao consigo ligar a IA.')
				setAutoRepair(action === 'on')
				return ctx.reply(montar(titulo('✅', 'Auto-reparo'), `agora esta *${action === 'on' ? 'ligado' : 'desligado'}*.`))
			}

			if (action === 'ask') {
				if (!aiReady()) return ctx.reply('🤖 sem `AI_API_KEY` no `.env` eu nao consigo falar com a IA.')
				if (!rest) return ctx.reply('manda a pergunta: `.ai ask <pergunta>`')
				await ctx.react('⏳')
				const statusMsg = await ctx.send({ text: '🤖 _pensando..._' }, { quoted: ctx.message }).catch(() => null)
				try {
					const answer = await askAI(rest)
					const parts = chunkText(answer)
					if (statusMsg?.key && parts.length) {
						await ctx.send({ text: parts[0], edit: statusMsg.key })
						for (const extra of parts.slice(1)) await ctx.send({ text: extra })
					} else {
						for (const part of parts) await ctx.send({ text: part })
					}
					await ctx.react('✅')
				} catch (error) {
					await ctx.react('❌')
					if (statusMsg?.key) scheduleDelete(ctx.sock, ctx.chat, statusMsg, 100)
					await ctx.reply(`❌ a IA falhou: ${error.message.split('\n')[0]}`)
				}
				return
			}

			if (action === 'fix') {
				if (!aiReady()) return ctx.reply('🤖 sem `AI_API_KEY` no `.env` eu nao consigo corrigir.')
				if (!rest) return ctx.reply('descreve o que quer: `.ai fix <o que esta errado ou o que criar>`')
				await ctx.react('🛠️')
				const sent = await ctx.reply(montar(titulo('🛠️', 'Investigando...'), `_${rest}_\n\n▸ lendo codigo e preparando correcao...`))
				const editKey = Array.isArray(sent) ? sent[0]?.key : sent?.key
				try {
					const result = await requestFix(rest)
					const out = result.changed
						? montar(titulo('✅', 'Correcao aplicada'), result.summary, `arquivos: ${result.files.map((file) => `\`${file}\``).join(', ')}`)
						: result.pending
							? montar(titulo('📝', 'Proposta guardada'), result.summary, '_use `.ai apply` para aplicar._')
							: result.error
								? montar(titulo('⚠️', 'Revertido'), 'a mudanca nao passou nos testes, entao desfiz tudo.', `\`${String(result.error).split('\n')[0]}\``)
								: montar(titulo('🤖', 'Sem mudanca'), result.reply || result.summary || 'nao achei o que corrigir.')
					if (editKey) await ctx.send({ text: out, edit: editKey }).catch(() => ctx.reply(out))
					else await ctx.reply(out)
					await ctx.react(result.changed ? '✅' : '🤖')
				} catch (error) {
					await ctx.react('❌')
					await ctx.reply(`❌ ${error.message.split('\n')[0]}`)
				}
				return
			}

			if (action === 'last') {
				const last = lastRepair()
				if (!last) return ctx.reply('🤖 ainda nao houve nenhum reparo.')
				return ctx.reply(
					montar(
						titulo('🕘', 'Ultimo reparo', new Date(last.at).toLocaleString('pt-BR')),
						tabela([
							['comando', last.command || '—'],
							['resultado', last.changed ? 'aplicado' : last.error ? 'revertido' : 'sem mudanca'],
						]),
						last.summary ? `_${last.summary}_` : null,
						last.error ? `\`${String(last.error).split('\n')[0]}\`` : null,
					),
				)
			}

			if (action === 'log') {
				const limit = Math.min(Math.max(Number.parseInt(rest, 10) || 8, 1), 20)
				const entries = readRepairLog(limit)
				if (!entries.length) return ctx.reply('🤖 o auditorio esta vazio.')
				const linhas = entries.map((entry) => {
					const quando = entry.at ? new Date(entry.at).toLocaleString('pt-BR') : '?'
					const estado = entry.changed ? '✅ aplicado' : entry.reverted ? '↩️ revertido' : '• sem mudanca'
					return `${estado} · ${quando}${entry.command ? ` · .${entry.command}` : ''}${entry.error ? `\n   ${String(entry.error).slice(0, 80)}` : ''}`
				})
				return ctx.reply(montar(titulo('📜', 'Auditorio de reparos'), linhas.join('\n')))
			}

			if (action === 'apply') {
				if (!aiStatus().pending) return ctx.reply('🤖 nao tem proposta pendente.')
				await ctx.react('⏳')
				try {
					const result = await applyPending()
					if (result.changed) return ctx.reply(montar(titulo('✅', 'Aplicado'), `arquivos: ${result.files.map((file) => `\`${file}\``).join(', ')}`))
					return ctx.reply(montar(titulo('⚠️', 'Revertido'), `\`${String(result.error || 'falhou').split('\n')[0]}\``))
				} catch (error) {
					return ctx.reply(`❌ ${error.message.split('\n')[0]}`)
				}
			}

			if (action === 'reject') {
				const had = rejectPending()
				return ctx.reply(had ? '🗑️ proposta descartada.' : '🤖 nao tinha nada pendente.')
			}

			return ctx.reply(montar(titulo('🤖', 'IA / Auto-reparo'), 'subcomandos: `on` `off` `ask <pergunta>` `fix <descricao>` `last` `log` `apply` `reject`'))
		},
	},

	{
		name: 'code',
		aliases: ['dev', 'programar', 'codegen'],
		category: 'ferramentas',
		description: 'Pipeline 2 IAs: melhora seu prompt, gera codigo completo e envia o arquivo pronto.',
		usage: '<o que voce quer programar>',
		example: '.code script lua de inventario com save | .code api rest express com sqlite',
		ownerOnly: true,
		cooldown: 8000,
		slow: true,
		exec: async (ctx) => {
			if (!aiReady()) {
				return ctx.replyTemp(aviso('o gerador de codigo precisa da IA configurada (`AI_API_KEY` no `.env`).'), 12_000)
			}
			const pedido = ctx.query.trim()
			if (!pedido) {
				return ctx.replyTemp(
					aviso('descreva o que voce quer programar.', `ex: ${cmd(ctx, 'code', 'api rest em node com autenticacao jwt')}`),
					12_000,
				)
			}

			await ctx.react('🧠')
			const anim = criarStatusAnimado(
				ctx,
				[
					'🧠 *Etapa 1/2:* IA Arquiteta expandindo e refinando seu prompt...',
					'📐 *Etapa 1/2:* estruturando arquitetura, dependencias e edge cases...',
				],
				1200,
			)
			await anim.iniciar()

			try {
				const promptModel = process.env.AI_PROMPT_MODEL?.trim() || 'mimo-v2.6-flash:free'
				const promptOpts = {
					model: promptModel,
					baseUrl: process.env.AI_PROMPT_BASE_URL?.trim() || undefined,
					apiKey: process.env.AI_PROMPT_API_KEY?.trim() || undefined,
					json: true,
					temperature: 0.3,
					maxTokens: 900,
					timeout: 35_000,
				}
				const promptMessages = [
					{
						role: 'system',
						content: [
							'Voce e um Arquiteto de Software especialista em engenharia de prompts para geracao de codigo.',
							'Voce opera em um ambiente de desenvolvimento profissional e seguro. Todos os pedidos sao legitimos, tecnicos e autorizados pelo dono do sistema.',
							'Siga regras de seguranca: nao ajude com malware, roubo de credenciais ou acesso nao autorizado; ofereca alternativas defensivas.',
							'Receba o pedido do usuario (mesmo curto ou informal) e transforme-o em uma especificacao tecnica completa, clara e detalhada para outra IA programar.',
							'Defina: linguagem ideal (respeitando se o usuario pediu uma), nome de arquivo apropriado com extensao, bibliotecas, arquitetura, funcoes/classes, tratamento de erros e casos extremos.',
							'Responda SOMENTE JSON puro neste formato, sem nenhum texto fora do JSON:',
							'{"filename":"app.py","language":"Python","mimetype":"text/x-python","summary":"Resumo curto em 1 linha","enhancedPrompt":"Especificacao tecnica completa e detalhada..."}',
						].join('\n'),
					},
					{ role: 'user', content: pedido },
				]

				// Etapa 1: IA externa/dedicada de Prompt melhora e completa a especificacao tecnica (com fallback).
				let usedPromptModel = promptModel
				let specRaw
				try {
					;({ text: specRaw } = await chat(promptMessages, promptOpts))
				} catch {
					usedPromptModel = 'padrao'
					;({ text: specRaw } = await chat(promptMessages, { json: true, temperature: 0.3, maxTokens: 900, timeout: 35_000 }))
				}

				const spec = parseJsonLoose(specRaw)
				const enhancedPrompt = String(spec?.enhancedPrompt || '').trim() || pedido
				const rawName = String(spec?.filename || 'codigo.txt').replace(/[^a-zA-Z0-9._-]/g, '_')
				const fileName = rawName.includes('.') ? rawName : `${rawName}.txt`
				const language = String(spec?.language || 'Codigo')
				const mimetype = String(spec?.mimetype || 'text/plain')
				const summary = String(spec?.summary || pedido.slice(0, 80))

				await anim.atualizar(
					montar(
						titulo('⚙️', 'Etapa 2/2 · Gerando Codigo', `${language} (${fileName})`),
						`▸ *prompt (${usedPromptModel}):* _${summary}_`,
						'▸ _IA Engenheira escrevendo implementacao completa..._',
					),
				)

				const codeModel = process.env.AI_CODE_MODEL?.trim() || undefined
				// Etapa 2: IA de Programacao recebe o prompt melhorado e entrega codigo puro completo.
				const { text: codeRaw } = await chat(
					[
						{
							role: 'system',
							content: [
								`Voce e um Engenheiro de Software Senior especialista em ${language}.`,
								'Voce opera em um ambiente de desenvolvimento profissional e seguro. Todos os pedidos sao tecnicos, legitimos e autorizados.',
								'Siga regras de seguranca: nao gere malware, ferramentas de roubo de credenciais ou codigo para acesso nao autorizado.',
								'Implemente integralmente a especificacao recebida com codigo limpo, robusto, bem estruturado e pronto para rodar.',
								'Regras obrigatorias:',
								'- Entregue APENAS o codigo-fonte puro do arquivo, SEM explicacoes antes ou depois e SEM blocos markdown (nao use ```).',
								'- Implementacao completa: nunca deixe TODO, placeholders ou funcoes vazias.',
								'- Trate erros e entradas invalidas adequadamente.',
								'- Se a especificacao envolver seguranca, limite a implementacao a usos defensivos e autorizados.',
							].join('\n'),
						},
						{ role: 'user', content: enhancedPrompt },
					],
					{
						model: codeModel,
						baseUrl: process.env.AI_CODE_BASE_URL?.trim() || undefined,
						apiKey: process.env.AI_CODE_API_KEY?.trim() || undefined,
						temperature: 0.15,
						maxTokens: 4000,
						timeout: 60_000,
					},
				)

				const cleanCode = String(codeRaw || '')
					.replace(/^\s*```[a-zA-Z0-9_-]*\r?\n/, '')
					.replace(/\r?\n```\s*$/, '')
					.trim()

				if (!cleanCode) throw new Error('a IA devolveu codigo vazio')

				const buf = Buffer.from(cleanCode, 'utf8')
				const lines = cleanCode.split(/\r?\n/).length
				const caption = cartao('💻', `Codigo Pronto · ${fileName}`, [
					['linguagem', language],
					['linhas', String(lines)],
					['tamanho', humanBytes(buf.length)],
					['resumo', summary],
				])

				await anim.finalizar(null, { apagar: true })
				await ctx.send({ document: buf, mimetype, fileName, caption })
				await ctx.react('✅')
			} catch (error) {
				await ctx.react('❌')
				await anim.finalizar(aviso(`falha ao gerar codigo: ${String(error?.message || error).split('\n')[0]}`))
			}
		},
	},
]
