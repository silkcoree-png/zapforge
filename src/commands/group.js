/**
 * Comandos de grupo completos (administracao, moderacao e utilitarios).
 * Sem envio de banners GIF automaticos — cartoes limpos e animacoes no chat.
 */

import { addWarn, clearWarns, getWarns, groupSettings, setGroupSetting } from '../store.js'
import { invalidateGroupCache } from '../core/handler.js'
import { jidNumber } from '../wa/send.js'
import { readBytes, request } from '../utils/helpers.js'
import { aviso, barra, cartao, cmd, montar, secao, tabela, titulo } from '../ui/format.js'

function targetsFrom(ctx) {
	const mentioned = (ctx.mentions || []).filter(Boolean)
	if (mentioned.length) return [...new Set(mentioned)]
	if (ctx.quoted?.participant) return [ctx.quoted.participant]
	if (ctx.quoted?.key?.participant) return [ctx.quoted.key.participant]
	const numbers = ctx.args
		.map((arg) => arg.replace(/\D/g, ''))
		.filter((digits) => digits.length >= 8 && digits.length <= 15)
		.map((digits) => `${digits}@s.whatsapp.net`)
	return [...new Set(numbers)]
}

function reasonFromArgs(ctx, targets) {
	const targetNums = new Set(targets.map((jid) => jidNumber(jid)))
	return ctx.args
		.filter((arg) => {
			if (arg.startsWith('@')) return false
			const digits = arg.replace(/\D/g, '')
			return !(digits.length >= 8 && targetNums.has(digits))
		})
		.join(' ')
		.trim()
}

const isSelfBot = (ctx, jid) => {
	const num = jidNumber(jid)
	const me = jidNumber(ctx.sock.user?.id || '')
	const meLid = jidNumber(ctx.sock.user?.lid || '')
	return Boolean(num && (num === me || (meLid && num === meLid)))
}

export default [
	{
		name: 'mutar',
		aliases: ['fechar', 'mute'],
		category: 'grupo',
		description: 'Fecha o grupo (so administradores enviam mensagens).',
		usage: '',
		example: '.mutar',
		groupOnly: true,
		adminOnly: true,
		botAdmin: true,
		cooldown: 3000,
		exec: async (ctx) => {
			await ctx.sock.groupSettingUpdate(ctx.chat, 'announcement')
			invalidateGroupCache(ctx.chat)
			await ctx.animate(
				[
					'🔒 _fechando o grupo..._',
					cartao('🔒', 'Grupo Fechado', [
						['grupo', ctx.groupMeta?.subject || '-'],
						['status', 'somente admins falam'],
						['por', `@${ctx.senderNumber}`],
					]),
				],
				260,
				{ mentions: [ctx.sender] },
			)
		},
	},
	{
		name: 'desmutar',
		aliases: ['abrir', 'unmute'],
		category: 'grupo',
		description: 'Abre o grupo para todos os membros falarem.',
		usage: '',
		example: '.desmutar',
		groupOnly: true,
		adminOnly: true,
		botAdmin: true,
		cooldown: 3000,
		exec: async (ctx) => {
			await ctx.sock.groupSettingUpdate(ctx.chat, 'not_announcement')
			invalidateGroupCache(ctx.chat)
			await ctx.animate(
				[
					'🔓 _abrindo o grupo..._',
					cartao('🔓', 'Grupo Aberto', [
						['grupo', ctx.groupMeta?.subject || '-'],
						['status', 'todos os membros falam'],
						['por', `@${ctx.senderNumber}`],
					]),
				],
				260,
				{ mentions: [ctx.sender] },
			)
		},
	},
	{
		name: 'add',
		aliases: ['adicionar', 'convidar'],
		category: 'grupo',
		description: 'Adiciona um numero ao grupo (ou envia o convite se for restrito).',
		usage: '<numero com DDD>',
		example: '.add 5511999999999',
		groupOnly: true,
		adminOnly: true,
		botAdmin: true,
		cooldown: 4000,
		exec: async (ctx) => {
			const digits = ctx.query.replace(/\D/g, '')
			if (digits.length < 10 || digits.length > 15) {
				return ctx.replyTemp(aviso('informe o numero com DDI + DDD.', `ex: ${cmd(ctx, 'add', '5511999999999')}`), 12_000)
			}
			const jid = `${digits}@s.whatsapp.net`
			const res = await ctx.sock.groupParticipantsUpdate(ctx.chat, [jid], 'add')
			invalidateGroupCache(ctx.chat)
			const status = String(res?.[0]?.status || '200')
			if (status === '200') {
				return ctx.reply(`✅ @${digits} adicionado ao grupo.`, { mentions: [jid] })
			}
			if (status === '403') {
				const code = await ctx.sock.groupInviteCode(ctx.chat)
				await ctx.sock.sendMessage(jid, { text: `📩 Convite para o grupo *${ctx.groupMeta?.subject || 'WhatsApp'}*:\nhttps://chat.whatsapp.com/${code}` }).catch(() => {})
				return ctx.replyTemp(`📩 @${digits} bloqueou adicao direta — enviei o link de convite no privado.`, 15_000, { mentions: [jid] })
			}
			if (status === '409') return ctx.replyTemp(`ℹ️ @${digits} ja esta no grupo.`, 10_000, { mentions: [jid] })
			return ctx.replyTemp(aviso(`nao consegui adicionar (${status}). confira se o numero tem WhatsApp.`), 12_000)
		},
	},
	{
		name: 'ban',
		aliases: ['kick', 'expulsar', 'remover'],
		category: 'grupo',
		description: 'Remove um ou mais membros do grupo.',
		usage: '<mencione, responda ou numero> [motivo]',
		example: '.ban @fulano flood',
		groupOnly: true,
		adminOnly: true,
		botAdmin: true,
		cooldown: 4000,
		exec: async (ctx) => {
			const targets = targetsFrom(ctx).filter((jid) => !isSelfBot(ctx, jid))
			if (!targets.length) {
				return ctx.replyTemp(aviso('quem eu removo?', `mencione, responda uma mensagem ou use ${cmd(ctx, 'ban', '5511...')}.`), 12_000)
			}
			const reason = reasonFromArgs(ctx, targets)
			await ctx.animate(
				[
					`👢 aplicando remocao de ${targets.map((j) => `@${jidNumber(j)}`).join(', ')}...`,
					montar(
						titulo('👢', targets.length > 1 ? 'Membros Removidos' : 'Membro Removido'),
						`▸ *alvo:* ${targets.map((j) => `@${jidNumber(j)}`).join(', ')}`,
						reason ? `▸ *motivo:* ${reason}` : null,
						`▸ *admin:* @${ctx.senderNumber}`,
					),
				],
				300,
				{ mentions: [...targets, ctx.sender] },
			)
			await ctx.sock.groupParticipantsUpdate(ctx.chat, targets, 'remove')
			invalidateGroupCache(ctx.chat)
		},
	},
	{
		name: 'promover',
		aliases: ['promote', 'admin'],
		category: 'grupo',
		description: 'Promove um membro a administrador.',
		usage: '<mencione ou responda>',
		example: '.promover @fulano',
		groupOnly: true,
		adminOnly: true,
		botAdmin: true,
		cooldown: 4000,
		exec: async (ctx) => {
			const targets = targetsFrom(ctx)
			if (!targets.length) return ctx.replyTemp(aviso('mencione ou responda quem promover.'), 12_000)
			await ctx.sock.groupParticipantsUpdate(ctx.chat, targets, 'promote')
			invalidateGroupCache(ctx.chat)
			await ctx.animate(
				[
					'⭐ _atualizando permissoes..._',
					montar(
						titulo('⭐', 'Novo Administrador'),
						`▸ ${targets.map((j) => `@${jidNumber(j)}`).join(', ')} agora administra o grupo.`,
					),
				],
				260,
				{ mentions: targets },
			)
		},
	},
	{
		name: 'rebaixar',
		aliases: ['demote', 'tiraradmin'],
		category: 'grupo',
		description: 'Remove o cargo de administrador.',
		usage: '<mencione ou responda>',
		example: '.rebaixar @fulano',
		groupOnly: true,
		adminOnly: true,
		botAdmin: true,
		cooldown: 4000,
		exec: async (ctx) => {
			const targets = targetsFrom(ctx).filter((jid) => !isSelfBot(ctx, jid))
			if (!targets.length) return ctx.replyTemp(aviso('mencione ou responda quem rebaixar.'), 12_000)
			await ctx.sock.groupParticipantsUpdate(ctx.chat, targets, 'demote')
			invalidateGroupCache(ctx.chat)
			await ctx.animate(
				[
					'⬇️ _atualizando permissoes..._',
					montar(
						titulo('⬇️', 'Cargo Removido'),
						`▸ ${targets.map((j) => `@${jidNumber(j)}`).join(', ')} deixou de ser admin.`,
					),
				],
				260,
				{ mentions: targets },
			)
		},
	},
	{
		name: 'link',
		aliases: ['linkgrupo', 'convite', 'resetlink'],
		category: 'grupo',
		description: 'Pega (ou revoga) o link de convite do grupo.',
		usage: '[revogar]',
		example: '.link   |   .link revogar',
		groupOnly: true,
		adminOnly: true,
		botAdmin: true,
		cooldown: 5000,
		exec: async (ctx) => {
			const revoke = ctx.usedName === 'resetlink' || /^(revogar|reset|novo|trocar)$/i.test(ctx.args[0] || '')
			const code = revoke ? await ctx.sock.groupRevokeInvite(ctx.chat) : await ctx.sock.groupInviteCode(ctx.chat)
			await ctx.animate(
				[
					revoke ? '🔄 _gerando novo link de convite..._' : '🔗 _buscando link do grupo..._',
					cartao(
						'🔗',
						ctx.groupMeta?.subject || 'Link do Grupo',
						[
							['status', revoke ? 'link anterior revogado' : 'link ativo'],
							['convite', `https://chat.whatsapp.com/${code}`],
						],
						revoke ? null : `para gerar outro link, use ${cmd(ctx, 'link', 'revogar')}`,
					),
				],
				260,
			)
		},
	},
	{
		name: 'admins',
		aliases: ['adms', 'moderadores'],
		category: 'grupo',
		description: 'Lista todos os administradores do grupo.',
		usage: '',
		example: '.admins',
		groupOnly: true,
		cooldown: 3000,
		exec: async (ctx) => {
			const meta = ctx.groupMeta || (await ctx.sock.groupMetadata(ctx.chat))
			const admins = (meta.participants || []).filter((p) => p.admin === 'admin' || p.admin === 'superadmin')
			const mentions = admins.map((p) => p.id || p.jid).filter(Boolean)
			const lines = admins.map((p) => {
				const jid = p.id || p.jid
				const tag = p.admin === 'superadmin' ? '👑 dono' : '🛡️ admin'
				return `▸ ${tag} — @${jidNumber(jid)}`
			})
			await ctx.animate(
				['🛡️ _listando administradores..._', montar(titulo('🛡️', `Admins (${admins.length})`, meta.subject), lines.join('\n'))],
				250,
				{ mentions },
			)
		},
	},
	{
		name: 'novonome',
		aliases: ['setname', 'nomegrupo'],
		category: 'grupo',
		description: 'Altera o nome (titulo) do grupo.',
		usage: '<novo nome>',
		example: '.novonome Resenha dos Cria',
		groupOnly: true,
		adminOnly: true,
		botAdmin: true,
		cooldown: 5000,
		exec: async (ctx) => {
			if (!ctx.query) return ctx.replyTemp(aviso('qual o novo nome do grupo?'), 10_000)
			await ctx.sock.groupUpdateSubject(ctx.chat, ctx.query.slice(0, 100))
			invalidateGroupCache(ctx.chat)
			await ctx.reply(cartao('✏️', 'Nome atualizado', [['novo nome', ctx.query.slice(0, 100)]]))
		},
	},
	{
		name: 'novadesc',
		aliases: ['setdesc', 'descgrupo'],
		category: 'grupo',
		description: 'Altera a descricao do grupo.',
		usage: '<nova descricao>',
		example: '.novadesc Regras: sem flood e sem link.',
		groupOnly: true,
		adminOnly: true,
		botAdmin: true,
		cooldown: 5000,
		exec: async (ctx) => {
			if (!ctx.query) return ctx.replyTemp(aviso('manda o texto da nova descricao.'), 10_000)
			await ctx.sock.groupUpdateDescription(ctx.chat, ctx.query.slice(0, 512))
			invalidateGroupCache(ctx.chat)
			await ctx.reply(cartao('📝', 'Descricao atualizada', [['status', 'salva no grupo']]))
		},
	},
	{
		name: 'todos',
		aliases: ['marcartodos', 'everyone', 'tagall'],
		category: 'grupo',
		description: 'Marca todos os membros do grupo.',
		usage: '[mensagem]',
		example: '.todos bora jogar',
		groupOnly: true,
		adminOnly: true,
		cooldown: 10_000,
		exec: async (ctx) => {
			const participants = (ctx.groupMeta?.participants || []).map((entry) => entry.id || entry.jid).filter(Boolean)
			if (!participants.length) return ctx.replyTemp(aviso('nao consegui listar os membros do grupo.'), 10_000)
			const header = titulo('📢', `Chamando Todos (${participants.length})`, ctx.query || ctx.groupMeta?.subject || 'Atencao geral')
			const body = participants.map((jid) => `▸ @${jidNumber(jid)}`).join('\n')
			await ctx.send({ text: montar(header, body), mentions: participants })
		},
	},
	{
		name: 'antilink',
		aliases: ['antilinks'],
		category: 'grupo',
		description: 'Liga/desliga a remocao automatica de links.',
		usage: '<on|off>',
		example: '.antilink on',
		groupOnly: true,
		adminOnly: true,
		cooldown: 2000,
		exec: async (ctx) => {
			const option = (ctx.args[0] || '').toLowerCase()
			if (!['on', 'off', '1', '0', 'ligar', 'desligar'].includes(option)) {
				const current = groupSettings(ctx.chat).antilink ? 'ligado' : 'desligado'
				return ctx.replyTemp(aviso(`o antilink esta *${current}*.`, `use ${cmd(ctx, 'antilink', 'on')} ou ${cmd(ctx, 'antilink', 'off')}.`), 12_000)
			}
			const value = ['on', '1', 'ligar'].includes(option)
			setGroupSetting(ctx.chat, 'antilink', value)
			invalidateGroupCache(ctx.chat)
			await ctx.replyTemp(
				cartao('🛡️', 'Antilink', [['estado', value ? 'ligado (apaga links + avisa)' : 'desligado']]),
				15_000,
			)
		},
	},
	{
		name: 'warn',
		aliases: ['avisar', 'advertir'],
		category: 'grupo',
		description: 'Da uma advertencia a um membro (3 avisos = remocao automatica).',
		usage: '<mencione ou responda> [motivo]',
		example: '.warn @fulano floodando',
		groupOnly: true,
		adminOnly: true,
		botAdmin: true,
		cooldown: 3000,
		exec: async (ctx) => {
			const targets = targetsFrom(ctx).filter((jid) => !isSelfBot(ctx, jid))
			if (!targets.length) return ctx.replyTemp(aviso('quem eu aviso?', `mencione ou responda alguem: ${cmd(ctx, 'warn', '@fulano motivo')}.`), 12_000)
			const target = targets[0]
			const total = addWarn(ctx.chat, target)
			const reason = reasonFromArgs(ctx, targets)
			const meter = barra(total, 3, 6)

			await ctx.send({
				text: montar(
					titulo('⚠️', 'Advertencia Aplicada'),
					`▸ *membro:* @${jidNumber(target)}\n▸ *nivel:* \`[${meter}] ${total}/3\`` + (reason ? `\n▸ *motivo:* ${reason}` : ''),
				),
				mentions: [target],
			})
			if (total >= 3) {
				await ctx.animate([`⏳ @${jidNumber(target)} atingiu 3/3 avisos — removendo...`, `👢 @${jidNumber(target)} atingiu 3/3 avisos e foi *removido* do grupo.`], 650, {
					mentions: [target],
				})
				await ctx.sock.groupParticipantsUpdate(ctx.chat, [target], 'remove').catch(() => {})
				clearWarns(ctx.chat, target)
				invalidateGroupCache(ctx.chat)
			}
		},
	},
	{
		name: 'warns',
		aliases: ['avisos'],
		category: 'grupo',
		description: 'Mostra quantas advertencias um membro tem.',
		usage: '<mencione ou responda>',
		example: '.warns @fulano',
		groupOnly: true,
		cooldown: 2000,
		exec: async (ctx) => {
			const targets = targetsFrom(ctx)
			const target = targets[0] || ctx.sender
			const count = getWarns(ctx.chat, target)
			await ctx.replyTemp(
				montar(
					titulo('⚠️', 'Historico de Avisos'),
					`▸ *membro:* @${jidNumber(target)}\n▸ *avisos:* \`[${barra(count, 3, 6)}] ${count}/3\``,
				),
				20_000,
				{ mentions: [target] },
			)
		},
	},
	{
		name: 'limparwarn',
		aliases: ['resetwarn', 'zerarwarn'],
		category: 'grupo',
		description: 'Zera os avisos de um membro (ou de todos do grupo).',
		usage: '[mencione ou responda]',
		example: '.limparwarn @fulano',
		groupOnly: true,
		adminOnly: true,
		cooldown: 2000,
		exec: async (ctx) => {
			const targets = targetsFrom(ctx)
			clearWarns(ctx.chat, targets[0])
			await ctx.reply(
				targets[0] ? `✅ avisos de @${jidNumber(targets[0])} zerados.` : '✅ todos os avisos do grupo foram zerados.',
				{ mentions: targets },
			)
		},
	},
	{
		name: 'grupoinfo',
		aliases: ['infogrupo'],
		category: 'grupo',
		description: 'Painel completo com detalhes e configuracoes do grupo.',
		usage: '',
		example: '.grupoinfo',
		groupOnly: true,
		cooldown: 3000,
		exec: async (ctx) => {
			const metadata = ctx.groupMeta || (await ctx.sock.groupMetadata(ctx.chat))
			const participants = metadata.participants || []
			const admins = participants.filter((entry) => entry.admin).length
			const created = metadata.creation ? new Date(metadata.creation * 1000).toLocaleDateString('pt-BR') : '-'
			const cfg = groupSettings(ctx.chat)
			const desc = metadata.desc ? String(metadata.desc).trim().slice(0, 160) : 'sem descricao'

			const card = montar(
				titulo('🛡️', metadata.subject || 'Grupo', desc),
				secao(
					'Resumo',
					tabela([
						['membros', `${participants.length} (${admins} admin${admins === 1 ? '' : 's'})`],
						['modo chat', metadata.announce ? 'fechado (so admins)' : 'aberto (todos)'],
						['criado em', created],
						['antilink', cfg.antilink ? 'ligado' : 'desligado'],
						['bem-vindo', cfg.welcome?.enabled ? 'ligado' : 'desligado'],
						['id', ctx.chat],
					]),
				),
			)

			await ctx.animate(['🔎 _lendo informacoes do grupo..._', card], 260)
		},
	},
	{
		name: 'hidetag',
		aliases: ['ht', 'avisogeral', 'marcarinvisivel'],
		category: 'grupo',
		description: 'Envia um aviso marcando todos sem poluir o texto com @numeros.',
		usage: '<mensagem>',
		example: '.hidetag reuniao as 20h',
		groupOnly: true,
		adminOnly: true,
		cooldown: 8000,
		exec: async (ctx) => {
			const text = ctx.query || (ctx.quoted ? '📢 aviso para o grupo' : '')
			if (!text) return ctx.replyTemp(aviso('manda a mensagem do aviso.', `ex: ${cmd(ctx, 'hidetag', 'reuniao as 20h')}`), 12_000)
			const mentions = (ctx.groupMeta?.participants || []).map((entry) => entry.id || entry.jid).filter(Boolean)
			if (!mentions.length) return ctx.replyTemp(aviso('nao consegui listar os membros.'), 10_000)
			await ctx.send({ text, mentions }, ctx.quoted ? { quoted: { key: ctx.quoted.key, message: ctx.quoted.message } } : {})
		},
	},
	{
		name: 'bemvindo',
		aliases: ['welcome', 'boasvindas'],
		category: 'grupo',
		description: 'Ativa/configura mensagem automatica de boas-vindas ({user} e {grupo}).',
		usage: '<on|off> [mensagem]',
		example: '.bemvindo on Salve {user}, bem-vindo ao {grupo}!',
		groupOnly: true,
		adminOnly: true,
		cooldown: 3000,
		exec: async (ctx) => {
			const option = (ctx.args[0] || '').toLowerCase()
			const current = groupSettings(ctx.chat).welcome
			if (!['on', 'off', '1', '0', 'ligar', 'desligar'].includes(option)) {
				return ctx.replyTemp(
					montar(
						titulo('👋', 'Boas-vindas', current.enabled ? 'ligado' : 'desligado'),
						[
							`▸ ${cmd(ctx, 'bemvindo', 'on [mensagem]')}`,
							`▸ ${cmd(ctx, 'bemvindo', 'off')}`,
							'_variaveis: `{user}` e `{grupo}`_',
						].join('\n'),
					),
					15_000,
				)
			}
			const enabled = ['on', '1', 'ligar'].includes(option)
			const customMsg = ctx.args.slice(1).join(' ').trim()
			const message = customMsg || current.message || '👋 Bem-vindo(a) {user} ao *{grupo}*!'
			setGroupSetting(ctx.chat, 'welcome', { enabled, message })
			const preview = message.replace(/\{user\}/gi, `@${ctx.senderNumber}`).replace(/\{grupo\}/gi, ctx.groupMeta?.subject || 'Grupo')
			await ctx.replyTemp(
				enabled
					? montar(titulo('👋', 'Boas-vindas ligado'), `▸ *preview:*\n${preview}`)
					: '👋 boas-vindas *desligado*.',
				20_000,
				enabled ? { mentions: [ctx.sender] } : {},
			)
		},
	},
	{
		name: 'apagar',
		aliases: ['del', 'deletar', 'apagamsg'],
		category: 'grupo',
		description: 'Apaga a mensagem respondida no chat.',
		usage: '<responda uma mensagem>',
		example: '.apagar',
		groupOnly: true,
		adminOnly: true,
		cooldown: 2000,
		exec: async (ctx) => {
			if (!ctx.quoted?.key?.id) return ctx.replyTemp(aviso('responda a mensagem que quer apagar.'), 10_000)
			if (!ctx.quoted.key.fromMe && !ctx.isBotAdmin) {
				return ctx.replyTemp(aviso('preciso ser admin do grupo para apagar mensagens de outros.'), 10_000)
			}
			await ctx.sock.sendMessage(ctx.chat, { delete: ctx.quoted.key })
			await ctx.sock.sendMessage(ctx.chat, { delete: ctx.message.key }).catch(() => {})
		},
	},
	{
		name: 'fotogrupo',
		aliases: ['setppgrupo', 'ppgrupo'],
		category: 'grupo',
		description: 'Mostra a foto atual do grupo ou altera respondendo uma imagem.',
		usage: '[responda uma imagem para trocar]',
		example: '.fotogrupo',
		groupOnly: true,
		cooldown: 5000,
		exec: async (ctx) => {
			const hasImg = ctx.quoted?.kind === 'image'
			if (hasImg) {
				if (!(ctx.isAdmin || ctx.isOwner)) return ctx.replyTemp(aviso('so admins podem trocar a foto do grupo.'), 10_000)
				if (!ctx.isBotAdmin) return ctx.replyTemp(aviso('preciso ser admin para alterar a foto do grupo.'), 10_000)
				const media = await ctx.downloadMedia()
				if (!media) return ctx.replyTemp(aviso('nao consegui baixar a imagem.'), 10_000)
				const fs = await import('node:fs')
				const { removeFiles } = await import('../utils/helpers.js')
				try {
					await ctx.sock.updateProfilePicture(ctx.chat, fs.readFileSync(media.path))
					await ctx.reply('✅ foto do grupo atualizada!')
				} finally {
					removeFiles(media.path)
				}
				return
			}
			const url = await ctx.sock.profilePictureUrl(ctx.chat, 'image').catch(() => null)
			if (!url) return ctx.replyTemp(aviso('esse grupo nao tem foto de perfil configurada.'), 12_000)
			const res = await request(url, { timeout: 15_000, totalTimeout: 15_000 })
			if (!res.ok) return ctx.replyTemp('❌ nao consegui baixar a foto do grupo.', 12_000)
			await ctx.send({ image: await readBytes(res), caption: `🖼️ *${ctx.groupMeta?.subject || 'Foto do Grupo'}*` })
		},
	},
]
