/**
 * Formatacao padrao das mensagens no WhatsApp.
 *
 * Visual limpo com molduras modernas, barras visuais, selos de status,
 * tabelas monoespacadas alinhadas e animacoes fluidas por edicao de mensagem.
 */

import config from '../config.js'
import { settings } from '../store.js'

/** Prefixo em uso: o que o usuario digitou ou o configurado. */
export const prefixoAtual = (ctx) => ctx?.prefix || settings.get('prefix', config.prefixes[0])

/** Cabecalho em moldura elegante para cartoes e menus. */
export function titulo(icone, nome, subtitulo) {
	const head = icone ? `╭━〔 ${icone} *${nome}* 〕` : `╭━〔 *${nome}* 〕`
	if (!subtitulo) return head
	return `${head}\n┃ _${subtitulo}_\n╰━━━━━━━━━━━━━━━━━━━`
}

/** Cabecalho de bloco largo (usado no menu principal e paineis). */
export function cabecalhoLargo(icone, nome, subtitulo, linhasExtra = []) {
	const linhas = [`╭━━━〔 ${icone ? `${icone} ` : ''}*${nome}* 〕━━━╮`]
	if (subtitulo) linhas.push(`┃ _${subtitulo}_`)
	for (const extra of linhasExtra.filter(Boolean)) linhas.push(`┃ ${extra}`)
	linhas.push('╰━━━━━━━━━━━━━━━━━━━━━━━╯')
	return linhas.join('\n')
}

/** Barra de progresso / porcentagem visual. */
export function barra(valor, max = 100, tamanho = 10, { on = '█', off = '░' } = {}) {
	const ratio = max > 0 ? Math.min(1, Math.max(0, Number(valor) / Number(max))) : 0
	const cheios = Math.round(ratio * tamanho)
	return `${on.repeat(cheios)}${off.repeat(Math.max(0, tamanho - cheios))}`
}

/** Selo/badge estilizado em texto. */
export const selo = (texto) => `【 *${texto}* 】`

/** Secao com marcador geometrico. */
export const secao = (nome, corpo) => `◈ *${nome}*\n${corpo}`

/** Junta blocos com linha em branco, ignorando vazios. */
export const montar = (...blocos) => blocos.filter(Boolean).join('\n\n')

/** Numero formatado em pt-BR (1.234). */
export const num = (valor) => Number(valor || 0).toLocaleString('pt-BR')

/**
 * Tabela em monoespaco com colunas alinhadas.
 * Remove quebras de linha e crases dos valores para nao quebrar o bloco.
 */
export function tabela(linhas, { direita = false } = {}) {
	const validas = (linhas || []).filter((linha) => Array.isArray(linha) && linha.length >= 2)
	if (!validas.length) return ''
	const limpo = (valor) => String(valor ?? '').replace(/\s+/g, ' ').replaceAll('`', "'")
	const largura = Math.max(...validas.map(([rotulo]) => String(rotulo).length))
	const larguraValor = direita ? Math.max(...validas.map(([, valor]) => limpo(valor).length)) : 0
	const corpo = validas
		.map(([rotulo, valor]) => `${String(rotulo).padEnd(largura)}  ${limpo(valor).padStart(larguraValor)}`)
		.join('\n')
	return `\`\`\`\n${corpo}\n\`\`\``
}

/** Aviso curto quando falta argumento ou midia, com dica opcional. */
export const aviso = (texto, dica) => [`⚠️ ${texto}`, dica && `▸ _${dica}_`].filter(Boolean).join('\n')

/** Comando formatado para citar em mensagens: `.ss`, `.take pack | autor`. */
export function cmd(ctx, nome = ctx?.usedName || ctx?.command?.name, argumentos) {
	return `\`${prefixoAtual(ctx)}${nome}${argumentos ? ` ${argumentos}` : ''}\``
}

/** Dica de uso e exemplo baseada na definicao do comando. */
export function avisoDeUso(ctx, falta, dica) {
	const { command } = ctx
	const prefix = prefixoAtual(ctx)
	const nome = ctx.usedName || command?.name || ''
	const exemplo = command?.example ? command.example.replace(/(^|\s)\./g, `$1${prefix}`) : null
	return montar(
		aviso(falta, dica),
		[
			`▸ *uso:* \`${prefix}${nome}${command?.usage ? ` ${command.usage}` : ''}\``,
			exemplo ? `▸ *exemplo:* \`${exemplo}\`` : null,
		]
			.filter(Boolean)
			.join('\n'),
	)
}

/** Cartao padrao com titulo, tabela de dados e nota opcional. */
export const cartao = (icone, nome, dados = [], nota) => {
	const validos = (dados || []).filter((linha) => Array.isArray(linha) && linha.length >= 2)
	return montar(titulo(icone, nome), validos.length ? tabela(validos) : null, nota && `_${nota}_`)
}

/**
 * Controlador de status animado em uma unica mensagem editavel.
 * Evita poluir o chat e exibe animacao suave enquanto tarefas pesadas rodam.
 */
export function criarStatusAnimado(ctx, etapas = ['⏳ processando...'], intervalMs = 900) {
	let key = null
	let idx = 0
	let stopped = false
	let timer = null

	const iniciar = async () => {
		if (!ctx?.send || !etapas.length) return null
		try {
			const sent = await ctx.send({ text: etapas[0] }, ctx.message ? { quoted: ctx.message } : {})
			key = sent?.key || null
			if (key && etapas.length > 1) {
				timer = setInterval(() => {
					if (stopped || !key) return
					idx++
					if (idx >= etapas.length) return
					ctx.sock?.sendMessage(ctx.chat, { text: etapas[idx], edit: key }).catch(() => {})
				}, intervalMs)
				timer.unref?.()
			}
		} catch {
			/* segue sem status vivo */
		}
		return key
	}

	const atualizar = async (texto) => {
		if (stopped || !key) return
		await ctx.sock?.sendMessage(ctx.chat, { text: texto, edit: key }).catch(() => {})
	}

	const finalizar = async (textoFinal = null, { apagar = false, delayApagar = 0 } = {}) => {
		stopped = true
		if (timer) clearInterval(timer)
		if (!key) return
		if (apagar) {
			await ctx.sock?.sendMessage(ctx.chat, { delete: key }).catch(() => {})
			return
		}
		if (textoFinal) {
			await ctx.sock?.sendMessage(ctx.chat, { text: textoFinal, edit: key }).catch(() => {})
		}
		if (delayApagar > 0 && settings.get('autoDelete', true)) {
			const t = setTimeout(() => {
				ctx.sock?.sendMessage(ctx.chat, { delete: key }).catch(() => {})
			}, delayApagar)
			t.unref?.()
		}
	}

	return { iniciar, atualizar, finalizar }
}

/** Quebra um texto grande por linhas, sem passar do limite. */
export function quebrarLinhas(texto, limite) {
	const partes = []
	let atual = ''
	for (const linha of texto.split('\n')) {
		if (atual && atual.length + 1 + linha.length > limite) {
			partes.push(atual)
			atual = ''
		}
		atual = atual ? `${atual}\n${linha}` : linha
	}
	if (atual) partes.push(atual)
	return partes
}

/** Agrupa blocos em mensagens de ate `limite` caracteres, sem cortar no meio. */
export function empacotar(blocos, limite = 3300) {
	const mensagens = []
	let atual = ''
	for (const bloco of blocos) {
		for (const parte of bloco.length > limite ? quebrarLinhas(bloco, limite) : [bloco]) {
			if (atual && atual.length + 2 + parte.length > limite) {
				mensagens.push(atual)
				atual = ''
			}
			atual = atual ? `${atual}\n\n${parte}` : parte
		}
	}
	if (atual) mensagens.push(atual)
	return mensagens
}
