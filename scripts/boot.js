#!/usr/bin/env node
/**
 * ZapForge — Bootstrap & Runtime Check (executado pelos .bat).
 *
 * Roda antes do npm install usando apenas modulos nativos do Node + ANSI RGB.
 * Modos:
 *   node scripts/boot.js                    abertura completa
 *   node scripts/boot.js --mini "Titulo"    cabecalho curto
 *   node scripts/boot.js --fim "texto"      encerramento (--erro = falha)
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const out = process.stdout
const argv = process.argv.slice(2)

const COLUNAS = out.columns || 86
const LINHAS = out.rows || 30
const ANIMAR = Boolean(out.isTTY) && !argv.includes('--rapido') && !process.env.ZF_SEMANIM && process.env.TERM !== 'dumb'
const COR = !process.env.NO_COLOR
const BONITO = Boolean(process.env.WT_SESSION || process.env.TERM_PROGRAM || process.platform !== 'win32')
const SPINNER = BONITO ? ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'] : ['|', '/', '-', '\\']
const PULSE = ['▁▃▅▇▅▃', '▃▅▇▅▃▁', '▅▇▅▃▁▃', '▇▅▃▁▃▅', '▅▃▁▃▅▇', '▃▁▃▅▇▅']

const ANSI = /\u001b\[[0-9;?<]*[A-Za-z]/g
const ESC = '\u001b['

const PALETA = {
	ciano: '#06b6d4',
	cianoClaro: '#67e8f9',
	esmeralda: '#10b981',
	borda: '#1e293b',
	ardosia: '#64748b',
	branco: '#f8fafc',
	ambar: '#f59e0b',
	vermelho: '#ef4444',
}

function pintar(cor, texto, negrito = false) {
	if (!COR) return texto
	const hex = PALETA[cor] || PALETA.branco
	const n = Number.parseInt(hex.slice(1), 16)
	return `${negrito ? `${ESC}1m` : ''}${ESC}38;2;${n >> 16};${(n >> 8) & 255};${n & 255}m${texto}${ESC}0m`
}

const largura = (texto) => [...String(texto).replace(ANSI, '')].length
const alinhar = (texto, n) => texto + ' '.repeat(Math.max(0, n - largura(texto)))
const cortar = (texto, n) => (texto.length > n ? `${texto.slice(0, Math.max(0, n - 1))}…` : texto)
const dormir = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function degrade(texto, de, ate, shift = 0) {
	if (!COR) return texto
	const a = [1, 3, 5].map((i) => Number.parseInt(PALETA[de].slice(i, i + 2), 16))
	const b = [1, 3, 5].map((i) => Number.parseInt(PALETA[ate].slice(i, i + 2), 16))
	const letras = [...texto]
	const len = Math.max(1, letras.length)
	const passo = Math.max(1, len - 1)
	return (
		letras
			.map((ch, i) => {
				if (ch === ' ') return ch
				const t = shift ? 0.5 - 0.5 * Math.cos(((i + shift) / len) * Math.PI * 2) : i / passo
				const [r, g, bl] = a.map((v, k) => Math.round(v + (b[k] - v) * t))
				return `${ESC}38;2;${r};${g};${bl}m${ch}`
			})
			.join('') + `${ESC}0m`
	)
}

function lerJson(arquivo) {
	try {
		return JSON.parse(fs.readFileSync(path.join(ROOT, arquivo), 'utf8'))
	} catch {
		return null
	}
}

function lerEnv() {
	const valores = {}
	try {
		for (const linha of fs.readFileSync(path.join(ROOT, '.env'), 'utf8').split(/\r?\n/)) {
			const m = /^\s*(BOT_NAME|PREFIX|SELF_MODE|SESSION_DIR)\s*=\s*(.*?)\s*$/.exec(linha)
			if (m) valores[m[1]] = m[2].replace(/^["']|["']$/g, '')
		}
	} catch {
		/* sem .env */
	}
	return valores
}

function rotuloSessao(env) {
	const dir = env.SESSION_DIR ? path.resolve(ROOT, env.SESSION_DIR) : path.join(ROOT, 'session')
	try {
		const creds = JSON.parse(fs.readFileSync(path.join(dir, 'creds.json'), 'utf8'))
		if (creds.me?.id) {
			const numero = String(creds.me.id).split('@')[0].split(':')[0]
			return `conectada (${creds.me.name || `…${numero.slice(-4)}`})`
		}
		if (creds.registered) return 'registrada'
	} catch {
		/* sem sessao */
	}
	return 'nao conectada'
}

const existe = (...partes) => fs.existsSync(path.join(ROOT, ...partes))

function rodar(comando, aoLinha) {
	return new Promise((resolve) => {
		const tail = []
		const alimentar = (buf) => {
			for (const bruta of String(buf).split(/\r?\n/)) {
				const linha = bruta.replace(ANSI, '').trim()
				if (!linha) continue
				tail.push(linha)
				if (tail.length > 40) tail.shift()
				aoLinha?.(linha)
			}
		}
		const filho = spawn(comando, { cwd: ROOT, shell: true, windowsHide: true, env: { ...process.env, FORCE_COLOR: '0' } })
		filho.stdout.on('data', alimentar)
		filho.stderr.on('data', alimentar)
		filho.on('error', (erro) => resolve({ code: 1, tail: [...tail, erro.message] }))
		filho.on('close', (code) => resolve({ code: code ?? 1, tail }))
	})
}

const WORDMARK = [
	'███████╗ █████╗ ██████╗ ███████╗ ██████╗ ██████╗  ██████╗ ███████╗',
	'╚══███╔╝██╔══██╗██╔══██╗██╔════╝██╔═══██╗██╔══██╗██╔════╝ ██╔════╝',
	'  ███╔╝ ███████║██████╔╝█████╗  ██║   ██║██████╔╝██║  ███╗█████╗  ',
	' ███╔╝  ██╔══██║██╔═══╝ ██╔══╝  ██║   ██║██╔══██╗██║   ██║██╔══╝  ',
	'███████╗██║  ██║██║     ██║     ╚██████╔╝██║  ██║╚██████╔╝███████╗',
	'╚══════╝╚═╝  ╚═╝╚═╝     ╚═╝      ╚═════╝ ╚═╝  ╚═╝ ╚═════╝ ╚══════╝',
]

function barraProgresso(fracao, tamanho) {
	const cheio = Math.round(fracao * tamanho)
	const ativa = cheio > 0 ? degrade('━'.repeat(cheio), 'ciano', 'esmeralda') : ''
	const vazio = pintar('borda', '─'.repeat(Math.max(0, tamanho - cheio)))
	return `${ativa}${vazio}`
}

const ICONES = {
	espera: () => pintar('ardosia', '○'),
	andando: (tick) => pintar('cianoClaro', SPINNER[tick % SPINNER.length], true),
	ok: () => pintar('esmeralda', '✔', true),
	aviso: () => pintar('ambar', '▲', true),
	erro: () => pintar('vermelho', '✖', true),
}

function caixa(titulo, linhas, larguraTotal, corBorda = 'borda') {
	const interno = larguraTotal - 4
	const b = (t) => pintar(corBorda, t)
	const head = ` ${titulo} `
	const topo = `${b('┌─')}${pintar('cianoClaro', head, true)}${b(`${'─'.repeat(Math.max(1, larguraTotal - head.length - 3))}┐`)}`
	const corpo = linhas.map((l) => `${b('│')} ${alinhar(l, interno)} ${b('│')}`)
	const base = b(`└${'─'.repeat(larguraTotal - 2)}┘`)
	return [topo, ...corpo, base]
}

function montarQuadro(s) {
	const larguraTotal = Math.min(Math.max(COLUNAS - 6, 62), 78)
	const compacto = COLUNAS < 74 || LINHAS < 24
	const linhas = []

	if (!compacto) {
		for (const l of WORDMARK) {
			linhas.push(`  ${degrade(l, 'ciano', 'esmeralda')}`)
		}
		const pulso = pintar('ciano', PULSE[s.tick % PULSE.length], true)
		const memPct = Math.round(((os.totalmem() - os.freemem()) / os.totalmem()) * 100)
		const meta = `${pintar('branco', `ENGINE v${s.info.versao || '1.0.0'}`, true)}  ${pintar('ardosia', '│')}  ${pintar('cianoClaro', 'ZapForge', true)}  ${pintar('ardosia', '│')}  ${pintar('ardosia', `RAM ${memPct}%`)}  ${pintar('ardosia', '│')}  ${pulso}`
		linhas.push(`  ${meta}`)
		linhas.push('')
	} else {
		linhas.push(`  ${degrade('ZAPFORGE', 'ciano', 'esmeralda')}  ${pintar('ardosia', `v${s.info.versao || '1.0.0'} · ${process.version}`)}`)
		linhas.push('')
	}

	const checkLines = s.etapas.map((etapa) => {
		const icone = ICONES[etapa.estado](s.tick)
		const cor = { espera: 'ardosia', andando: 'cianoClaro', ok: 'esmeralda', aviso: 'ambar', erro: 'vermelho' }[etapa.estado]
		const nome = pintar(etapa.estado === 'espera' ? 'ardosia' : 'branco', etapa.nome.padEnd(13))
		const detalhe = cortar(etapa.detalhe || 'aguardando...', larguraTotal - 24)
		return `${icone}  ${nome} ${pintar(cor, detalhe)}`
	})
	linhas.push(...caixa('INICIALIZACAO DO SISTEMA', checkLines, larguraTotal).map((l) => `  ${l}`))
	linhas.push('')

	const pronto = s.etapas.filter((e) => ['ok', 'aviso'].includes(e.estado)).length
	const fracao = pronto / s.etapas.length
	const pct = `${String(Math.round(fracao * 100)).padStart(3)}%`
	linhas.push(`  ${barraProgresso(fracao, larguraTotal - 8)}  ${pintar('cianoClaro', pct, true)}`)
	linhas.push(`  ${pintar('ardosia', 'TIP')}  ${pintar('ardosia', cortar(s.dicas[Math.floor(s.tick / 35) % s.dicas.length], larguraTotal - 7))}`)
	return linhas
}

function criarEtapas(env) {
	const prefixo = () => lerJson('data/settings.json')?.prefix || env.PREFIX || '.'
	return [
		{
			nome: 'runtime',
			async rodar(ctx) {
				const maior = Number.parseInt(process.versions.node, 10)
				ctx.info.node = process.version
				if (maior < 20) return { estado: 'erro', detalhe: `${process.version} — exige Node 20+`, dica: 'instale Node 20+ em https://nodejs.org' }
				return { estado: 'ok', detalhe: `Node ${process.version} · ${Math.round(os.totalmem() / 1073741824)}GB RAM` }
			},
		},
		{
			nome: 'pacotes',
			async rodar(ctx) {
				if (existe('node_modules')) return { estado: 'ok', detalhe: 'dependencias verificadas' }
				ctx.detalhe('instalando modulos via npm...')
				const r = await rodar('npm install --no-fund --no-audit --loglevel=error', (linha) => ctx.detalhe(linha))
				if (r.code !== 0) return { estado: 'erro', detalhe: 'npm install falhou', cauda: r.tail, dica: 'verifique sua internet e rode novamente.' }
				return { estado: 'ok', detalhe: 'dependencias instaladas' }
			},
		},
		{
			nome: 'ambiente',
			async rodar(ctx) {
				if (existe('.env')) return { estado: 'ok', detalhe: '.env carregado' }
				ctx.detalhe('gerando .env e configurando ambiente...')
				const r = await rodar('npm run setup --silent', (linha) => ctx.detalhe(linha))
				if (r.code !== 0) return { estado: 'erro', detalhe: 'setup falhou', cauda: r.tail, dica: 'rode "npm run setup" para diagnosticar.' }
				return { estado: 'ok', detalhe: '.env criado' }
			},
		},
		{
			nome: 'binarios',
			async rodar() {
				const ffmpeg = existe('node_modules', 'ffmpeg-static', 'ffmpeg.exe') || existe('node_modules', 'ffmpeg-static', 'ffmpeg') || Boolean(process.env.FFMPEG_PATH)
				const ytdlp = existe('bin', 'yt-dlp.exe') || existe('bin', 'yt-dlp') || Boolean(process.env.YTDLP_PATH)
				if (ffmpeg && ytdlp) return { estado: 'ok', detalhe: 'ffmpeg + yt-dlp operacionais' }
				return { estado: 'aviso', detalhe: `${ffmpeg ? '' : 'ffmpeg ausente  '}${ytdlp ? '' : 'yt-dlp pendente'}`.trim() }
			},
		},
		{
			nome: 'sessao',
			async rodar() {
				const rotulo = rotuloSessao(lerEnv())
				return { estado: rotulo.startsWith('nao') ? 'aviso' : 'ok', detalhe: rotulo }
			},
		},
		{
			nome: 'engine',
			async rodar(ctx) {
				const env2 = lerEnv()
				const cfg = lerJson('data/settings.json') || {}
				const modo = (cfg.mode || (/^(true|1)$/i.test(env2.SELF_MODE || '') ? 'self' : 'public')) === 'self' ? 'privado' : 'publico'
				await dormir(ctx.rapido ? 0 : 180)
				return { estado: 'ok', detalhe: `prefixo "${prefixo()}" · modo ${modo}` }
			},
		},
	]
}

async function abertura() {
	const env = lerEnv()
	const pacote = lerJson('package.json') || {}
	const prefixoInicial = lerJson('data/settings.json')?.prefix || env.PREFIX || '.'
	const s = {
		tick: 0,
		info: { versao: pacote.version || '1.0.0' },
		etapas: criarEtapas(env).map((e) => ({ ...e, estado: 'espera', detalhe: '' })),
		dicas: [
			`${prefixoInicial}iniciar abre o painel interativo por enquete`,
			`ZapForge.bat --direto inicia o bot sem passar pelo painel`,
			`Diagnostico.bat valida ffmpeg, yt-dlp, rede e 115 comandos`,
			`${prefixoInicial}menu lista todas as categorias organizadas`,
		],
	}

	if (!ANIMAR) {
		out.write(`\n  ${degrade('ZAPFORGE', 'ciano', 'esmeralda')} v${s.info.versao}\n\n`)
		for (const etapa of s.etapas) {
			const ctx = { info: s.info, detalhe: () => {}, rapido: true }
			const r = await etapa.rodar(ctx)
			out.write(`  ${ICONES[r.estado](0)} ${etapa.nome.padEnd(13)} ${r.detalhe}\n`)
			if (r.estado === 'erro') return falhar(r)
		}
		out.write('\n')
		return 0
	}

	let pulou = false
	const stdin = process.stdin
	const limpar = () => {
		out.write(`${ESC}?25h`)
		try {
			if (stdin.isTTY) stdin.setRawMode(false)
		} catch {
			/* ignora */
		}
		stdin.pause()
	}
	process.on('exit', limpar)

	if (stdin.isTTY) {
		stdin.setRawMode(true)
		stdin.resume()
		stdin.on('data', (buf) => {
			if (buf.toString('utf8') === '\u0003') {
				limpar()
				process.exit(130)
			}
			pulou = true
		})
	}

	out.write(`${ESC}2J${ESC}H${ESC}?25l`)
	let desenhadas = 0
	const desenhar = () => {
		const linhas = montarQuadro(s)
		let buf = desenhadas ? `${ESC}${desenhadas}A` : ''
		for (const linha of linhas) buf += `\r${ESC}2K${linha}\n`
		out.write(buf)
		desenhadas = linhas.length
	}

	const relogio = setInterval(() => {
		s.tick++
		desenhar()
	}, 75)

	const espera = (ms) => (pulou ? Promise.resolve() : dormir(ms))
	await espera(220)

	let falha = null
	for (const etapa of s.etapas) {
		etapa.estado = 'andando'
		const ctx = {
			info: s.info,
			rapido: pulou,
			detalhe: (texto) => {
				etapa.detalhe = texto
			},
		}
		const r = await etapa.rodar(ctx)
		etapa.estado = r.estado
		etapa.detalhe = r.detalhe
		if (r.estado === 'erro') {
			falha = r
			break
		}
		await espera(110)
	}

	await espera(falha ? 300 : 500)
	clearInterval(relogio)
	desenhar()
	limpar()
	return falha ? falhar(falha) : 0
}

function falhar(r) {
	out.write('\n')
	out.write(`  ${pintar('vermelho', '✖ FALHA NO BOOT', true)} ${pintar('ardosia', '—')} ${r.detalhe}\n`)
	for (const linha of (r.cauda || []).slice(-8)) out.write(`    ${pintar('ardosia', cortar(linha, Math.min(COLUNAS - 8, 100)))}\n`)
	if (r.dica) out.write(`\n  ${pintar('ambar', 'ACAO:')} ${r.dica}\n`)
	out.write('\n')
	return 1
}

async function mini(titulo) {
	if (!ANIMAR) {
		out.write(`\n  ZAPFORGE // ${titulo}\n\n`)
		return 0
	}
	out.write(`\n  ${degrade('ZAPFORGE', 'ciano', 'esmeralda')} ${pintar('ardosia', '//')} ${pintar('branco', titulo, true)}\n  ${pintar('borda', '─'.repeat(56))}\n\n`)
	return 0
}

function fim(texto, erro) {
	const badge = erro ? pintar('vermelho', '[ ERRO ]', true) : pintar('esmeralda', '[ OK ]', true)
	out.write(`\n  ${badge} ${pintar(erro ? 'vermelho' : 'branco', texto)}\n\n`)
	return erro ? 1 : 0
}

async function main() {
	const i = argv.indexOf('--mini')
	if (i !== -1) return mini(argv[i + 1] || 'ZapForge')
	const f = argv.indexOf('--fim')
	if (f !== -1) return fim(argv[f + 1] || 'pronto', argv.includes('--erro'))
	return abertura()
}

export { montarQuadro, mini, fim }

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	main().then(
		(codigo) => process.exit(codigo),
		(erro) => {
			out.write(`${ESC}?25h\n  ${pintar('vermelho', '✖ erro no bootstrap:')} ${erro?.message || erro}\n`)
			process.exit(0)
		},
	)
}
