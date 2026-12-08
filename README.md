<div align="center">

# ZapForge

**Bot de WhatsApp em Node.js para executar na sua própria conta como aparelho vinculado.**

Windows 10+ · Windows Terminal · PowerShell · CMD · Terminal integrado do VS Code

![Node.js 20+](https://img.shields.io/badge/Node.js-20%2B-339933?logo=node.js&logoColor=white)
![WhatsApp](https://img.shields.io/badge/WhatsApp-Baileys-25D366?logo=whatsapp&logoColor=white)
![Windows](https://img.shields.io/badge/Windows-10%2B-0078D4?logo=windows&logoColor=white)

</div>

---

O destaque é a **figurinha com som**, o formato novo do WhatsApp em que o áudio viaja embutido na própria figurinha. Além dela, o bot traz downloaders (TikTok, Instagram, Pinterest, YouTube, Facebook, X, Reddit e Spotify), comandos de figurinha, ferramentas, administração de grupo, brincadeiras e um assistente de IA opcional para investigar e corrigir problemas.

- ESM puro, sem build
- [Baileys](https://github.com/WhiskeySockets/Baileys) 6.7.24
- Login por código de pareamento ou QR Code
- Sessão salva em disco, com reconexão automática

## Início rápido no Windows

1. Instale o [Node.js 20 ou superior](https://nodejs.org/).
2. Baixe ou clone o projeto e abra a pasta no Windows Terminal, PowerShell, CMD ou VS Code.
3. Execute `npm install` e depois `npm run setup`.
4. Inicie com `.\ZapForge.bat` ou `npm start`.

Os lançadores `.bat` selecionam UTF-8 automaticamente. O primeiro início cria um `.env` local; mantenha esse arquivo privado.

---

## Índice

- [Figurinha com som](#figurinha-com-som)
- [Requisitos](#requisitos)
- [Instalação](#instalação)
- [Como conectar](#como-conectar)
- [Comandos](#comandos)
- [Configuração](#configuração)
- [Como os downloads funcionam](#como-os-downloads-funcionam)
- [IA e auto-reparo](#ia-e-auto-reparo)
- [Problemas comuns](#problemas-comuns)
- [Estrutura do projeto](#estrutura-do-projeto)
- [Aviso](#aviso)

---

## Figurinha com som

Responda um vídeo **com áudio** com o comando `.ss`:

```
.ss          trecho padrão de 10 segundos
.ss 10       trecho de 10 segundos
```

Também funciona mandando o vídeo com `.ss` na legenda.

O que o bot faz por baixo:

1. Converte o vídeo em uma figurinha animada em WebP, respeitando o limite de tamanho do WhatsApp.
2. Extrai a trilha de áudio em Ogg/Opus, com exatamente a mesma duração da animação, para o som não dessincronizar.
3. Embute o áudio na mensagem da figurinha e envia tudo como **uma única mensagem**.

Para ouvir, é só tocar na figurinha. Detalhes:

- O vídeo precisa ter trilha de áudio. Sem áudio, o bot avisa e sugere `.s` (figurinha normal).
- A duração padrão é `SOUND_STICKER_SECONDS` (10s) e o limite configurável é `SOUND_STICKER_MAX_SECONDS` (50s por padrão). Trechos longos podem reduzir a fluidez ou ser encurtados para caber no limite de mídia.
- Quem recebe precisa de um WhatsApp atualizado. Em versões antigas a figurinha chega, mas muda.

Apelidos do comando: `sticker-audio`, `figaudio`, `soundsticker`, `sca`, `som`, `figsom`.

---

## Requisitos

| Item | Versão | Observação |
|---|---|---|
| Node.js | 20 ou mais novo | o `npm run doctor` recusa versões abaixo disso |
| FFmpeg e FFprobe | com `libwebp` e `libopus` | já vêm pelos pacotes `ffmpeg-static` e `ffprobe-static`, instalados no `npm install` |
| yt-dlp | qualquer versão recente | baixado para `./bin` pelo `npm run setup` |

Você não precisa instalar o FFmpeg na mão. Se preferir usar um build seu, aponte `FFMPEG_PATH` e `FFPROBE_PATH` no `.env`. O build precisa ter os encoders `libwebp` (figurinha) e `libopus` (áudio da figurinha com som). O `npm run doctor` e o `npm run selftest` confirmam isso.

---

## Instalação

```bat
npm install
```
Instala as dependências, incluindo o FFmpeg.

```bat
npm run setup
```
Prepara o ambiente. É seguro rodar mais de uma vez:
- cria o `.env` a partir do `.env.example` (se ainda não existir);
- cria as pastas de trabalho (sessão, dados, temporários, `bin`);
- confere o FFmpeg e avisa se faltar `libwebp` ou `libopus`;
- baixa o yt-dlp para `./bin`, se não houver um disponível.

```bat
npm run doctor
```
Diagnóstico do ambiente (opcional, mas recomendado). Confere a versão do Node, as dependências, o FFmpeg/FFprobe com os encoders exigidos, o yt-dlp, a fonte usada nos comandos de texto, as pastas graváveis, o estado da sessão e se os serviços usados pelos downloaders estão respondendo. Só o que impede o bot de funcionar vira erro; o resto aparece como aviso.

```bat
npm run selftest
```
Testa a figurinha com som **sem usar o WhatsApp**. Gera um vídeo de teste, monta a figurinha animada, extrai o áudio em Opus, embute o áudio na mensagem e confirma que os bytes sobrevivem até a mensagem codificada. Também confirma que uma figurinha normal não recebe áudio por engano e que todos os módulos de comando carregam. Os arquivos temporários são apagados no final.

```bat
npm start
```
Liga o bot. Na primeira vez, abre o menu de login (próxima seção).

Outros scripts:

| Script | O que faz |
|---|---|
| `npm run dev` | liga o bot reiniciando sozinho quando um arquivo muda |
| `npm run login` | força o fluxo de login |
| `npm run logout` | desconecta e apaga a sessão salva |

---

## Como conectar

Se não existir sessão salva, o `npm start` mostra este menu:

```
primeira conexao — escolha como entrar
  1  código de pareamento (recomendado — não precisa de câmera)
  2  QR Code (escaneie com o celular)
```

A opção padrão é a `1` (basta dar Enter).

### Opção 1: código de pareamento (recomendado)

1. Escolha `1` e digite o número do WhatsApp com DDI e DDD, apenas dígitos.
2. O bot imprime um código no terminal.
3. No celular, abra **WhatsApp > Aparelhos conectados > Conectar com número de telefone**.
4. Digite o código.

Se o número tiver menos de 10 dígitos, o bot avisa que é inválido e cai para o QR Code.

### Opção 2: QR Code

1. Escolha `2`. O QR aparece no terminal.
2. No celular, abra **WhatsApp > Aparelhos conectados > Conectar aparelho**.
3. Escaneie o código.

### Depois de conectar

A sessão fica salva em `./session`. Nas próximas vezes o bot reconecta sozinho e não mostra o menu. Quando estiver pronto, ele avisa no terminal. Mande `.menu` no WhatsApp para ver os comandos.

### Trocar de número ou refazer o login

```bat
npm run logout
npm start
```

O `logout` desconecta o aparelho e apaga a pasta de sessão. No próximo `npm start` o menu aparece de novo.

---

## Comandos

Mande `.menu` no WhatsApp para ver a lista completa, ou `.menu <comando>` (por exemplo `.menu ss`) para ver o uso, o exemplo e os apelidos de um comando específico.

O prefixo padrão é `.` e pode ser trocado no `.env` (`PREFIX`) ou pelo comando `.prefix`. Para o dono (e no modo `self`) o prefixo é opcional.

### Figurinhas

| Comando | Apelidos | O que faz |
|---|---|---|
| **`.ss`** | `sticker-audio`, `figaudio`, `soundsticker`, `sca`, `som`, `figsom` | **Figurinha com som** a partir de um vídeo. `.ss [segundos]` |
| `.sticker` | `s`, `fig`, `figurinha`, `f`, `stiker` | Converte imagem, vídeo ou GIF em figurinha |
| `.take` | `rename`, `roubar`, `assinar` | Troca o pacote e o autor de uma figurinha. `.take pack \| autor` |
| `.sticker-info` | `sinfo`, `figinfo`, `stk` | Mostra pacote, autor e detalhes técnicos da figurinha |
| `.toimage` | `toimg`, `tofoto`, `t2i` | Figurinha para imagem (`.toimg gif` para animada) |
| `.attp` | `textosticker` | Texto vira figurinha com fundo transparente |
| `.brat` | `bratgenerator` | Figurinha no estilo "brat" (fundo branco, texto preto) |
| `.setmeta` | `setpack`, `pack` | Define pacote e autor das próximas figurinhas. Sem argumentos, volta ao padrão do `.env` |

### Downloads

Todos aceitam o link na própria mensagem ou respondendo uma mensagem que contenha o link. O bot reage com ⏳ enquanto trabalha e com ✅ ou ❌ no final.

| Comando | Apelidos | O que faz |
|---|---|---|
| `.tiktok` | `tt`, `tk` | Vídeo do TikTok sem marca d'água, na melhor qualidade (Full HD) |
| `.tiktok4k` | `tt4k`, `tthd`, `ttfull`, `ttmax` | TikTok na maior qualidade disponível |
| `.ttmp3` | `tikaudio`, `ttaudio` | Só o áudio de um vídeo do TikTok |
| `.instagram` | `ig`, `insta`, `reels` | Reels, posts, carrosséis e IGTV |
| `.pinterest` | `pin`, `pint` | Vídeo ou imagem de um pin |
| `.pinsearch` | `pins`, `buscar_pin` | Busca no Pinterest por termo. `.pinsearch gatos 5` |
| `.youtube` | `yt`, `ytv`, `video` | Vídeo do YouTube por link ou termo. Qualidade opcional: `360`, `480`, `720`, `1080`, `1440`, `2160` |
| `.ytmp3` | `yta`, `playmp3`, `mp3` | Áudio do YouTube em MP3, por link ou termo |
| `.facebook` | `fb`, `fbdl`, `facebookdl` | Vídeo ou reel do Facebook |
| `.twitter` | `x`, `tw`, `xdl` | Vídeo ou GIF do X (Twitter) |
| `.reddit` | `rd` | Vídeo do Reddit |
| `.spotify` | `sp`, `spot` | Ficha da faixa com capa e preview de 30s, por link ou termo |
| `.dl` | `baixar`, `download`, `media`, `link` | Qualquer site suportado, detectando a plataforma sozinho |

### Ferramentas

O comando `.revelar` só tenta acessar uma mídia de “ver uma vez” depois que você o solicita respondendo à mensagem; o bot não captura nem guarda essas mídias automaticamente.

| Comando | Apelidos | O que faz |
|---|---|---|
| `.qrcode` | `qr`, `qrcode2` | Gera um QR Code de um texto ou link (`sticker` no fim para virar figurinha) |
| `.tourl` | `upload`, `catbox` | Sobe a mídia respondida e devolve um link direto |
| `.clima` | `weather`, `tempo` | Clima de uma cidade |
| `.encurtar` | `short`, `shorturl` | Encurta um link |
| `.id` | `infoid`, `jid` | IDs do chat e do remetente |
| `.perfil` | `profile`, `foto` | Foto de perfil de alguém (ou a sua) |

### Grupo

Só funcionam em grupos. A coluna indica quem pode usar e se o bot precisa ser admin.

| Comando | Apelidos | O que faz | Requer |
|---|---|---|---|
| `.mutar` | `fechar`, `mute` | Fecha o grupo (só admins falam) | admin + bot admin |
| `.desmutar` | `abrir`, `unmute` | Abre o grupo | admin + bot admin |
| `.ban` | `kick`, `expulsar`, `remover` | Remove membros (menção, resposta ou número) | admin + bot admin |
| `.promover` | `promote`, `admin` | Torna alguém admin | admin + bot admin |
| `.rebaixar` | `demote`, `tiraradmin` | Remove o cargo de admin | admin + bot admin |
| `.link` | `linkgrupo`, `convite` | Link de convite do grupo | admin + bot admin |
| `.todos` | `marcartodos`, `everyone`, `tagall` | Marca todos os membros | admin |
| `.antilink` | `antilinks` | Liga ou desliga a remoção automática de links (`on` / `off`) | admin |
| `.warn` | `avisar`, `advertir` | Dá um aviso a um membro (3 avisos remove) | admin + bot admin |
| `.warns` | `avisos` | Mostra os avisos de um membro | qualquer membro |
| `.limparwarn` | `resetwarn`, `zerarwarn` | Zera os avisos de um membro ou de todos | admin |
| `.grupoinfo` | `infogrupo` | Informações do grupo | qualquer membro |

### Diversão

| Comando | Apelidos | O que faz |
|---|---|---|
| `.dado` | `dice`, `d6` | Joga um dado (`.dado 20` para escolher os lados) |
| `.moeda` | `coin`, `caraoucoroa` | Cara ou coroa |
| `.ppt` | `jokenpo`, `pedrapapeltesoura` | Pedra, papel e tesoura |
| `.ship` | `shippar`, `casal` | Sintonia entre duas pessoas |
| `.sorteio` | `sortear`, `escolher` | Sorteia membros do grupo (só em grupo) |
| `.roleta` | `chance`, `porcento` | Sorteia uma porcentagem para uma pergunta |

### Sistema

| Comando | Apelidos | O que faz |
|---|---|---|
| `.ai` | `ia`, `reparo`, `auto-fix`, `autofix` | IA e auto-reparo: status, ligar/desligar, perguntar, corrigir (só dono) |
| `.menu` | `help`, `ajuda`, `comandos` | Lista os comandos ou mostra a ajuda de um |
| `.ping` | `pong`, `latencia` | Latência do bot |
| `.status` | `uptime`, `info`, `botinfo` | Uptime, memória e ferramentas |
| `.stats` | `estatisticas`, `top` | Estatísticas de uso |
| `.mode` | `modo` | Alterna entre `public` e `self` (só dono) |
| `.prefix` | `prefixo` | Troca o prefixo dos comandos (só dono) |
| `.sem-prefixo` | `noprefix`, `prefixo-livre` | Deixa o dono usar comando sem o prefixo (só dono) |
| `.reiniciar` | `restart`, `reboot` | Reinicia o processo do bot (só dono) |

### Comandos ocultos

Três comandos existem mas não aparecem no `.menu`:

| Comando | Apelidos | O que faz |
|---|---|---|
| `.tiktok-search` | `ttsearch` | Busca no TikTok e manda o primeiro resultado |
| `.ship-nome` | `apelido`, `nick` | Gera um apelido aleatório |
| `.reload` | `recarregar` | Recarrega os módulos de comando sem reiniciar (só dono) |

---

## Configuração

O `npm run setup` cria o `.env`. Nada é obrigatório: tudo tem um valor padrão. Os ajustes mais usados:

```ini
BOT_NAME=ZapForge
PREFIX=.
OWNER_NUMBER=
SELF_MODE=false
OWNER_NO_PREFIX=false

STICKER_PACK=ZapForge
STICKER_AUTHOR=ZapForge
SOUND_STICKER_SECONDS=10
SOUND_STICKER_MAX_SECONDS=50

YTDLP_PATH=
AUTO_INSTALL_TOOLS=false
COBALT_API=
COOKIES_FILE=
MAX_DOWNLOAD_MB=160
LOG_LEVEL=info

# IA / auto-reparo (opcional; começa desligado)
AI_API_KEY=
AI_MODEL=deepseek-v4.1-flash:free
AI_AUTO_REPAIR=false
AI_AUTO_APPLY=false
```

| Variável | Para que serve |
|---|---|
| `PREFIX` | Prefixos aceitos, separados por vírgula |
| `OWNER_NUMBER` | Número do dono (DDI+DDD, só dígitos). Vazio: o dono é descoberto no login |
| `SELF_MODE` | `true` para só o dono usar o bot |
| `STICKER_PACK` / `STICKER_AUTHOR` | Pacote e autor padrão das figurinhas |
| `SOUND_STICKER_SECONDS` | Duração padrão da figurinha com som |
| `SOUND_STICKER_MAX_SECONDS` | Teto configurável (50 segundos por padrão) |
| `SOUND_BITRATE` | Bitrate do áudio Opus, em kbps |
| `STICKER_MAX_BYTES` | Limite de tamanho da figurinha (padrão do WhatsApp: 500 KB) |
| `MAX_DOWNLOAD_MB` | Tamanho máximo de download |
| `MAX_JOBS` / `FFMPEG_THREADS` | Quantos trabalhos de FFmpeg rodam juntos e quantas threads cada um usa |
| `FFMPEG_PATH` / `FFPROBE_PATH` | Usar um FFmpeg próprio |
| `YTDLP_PATH` | Caminho do yt-dlp. Vazio: procura em `bin/` e depois no PATH |
| `AUTO_INSTALL_TOOLS` | Baixa o yt-dlp automaticamente se estiver faltando (desligado por padrão; `npm run setup` instala com verificação SHA-256) |
| `BANNER_DIR` | Pasta local com GIFs/PNGs próprios para `.banner`; os arquivos de arte não são versionados |
| `COBALT_API` | Instância do Cobalt, como fallback opcional |
| `TIKTOK_API` | API usada para o TikTok (padrão: tikwm) |
| `COOKIES_FILE` | `cookies.txt` no formato Netscape, para conteúdo que exige login |
| `ANTILINK_DEFAULT` | Antilink ligado por padrão em grupos novos |
| `SESSION_DIR`, `DATA_DIR`, `TEMP_DIR` | Pastas de sessão, dados e temporários |
| `FONT_FILE` | Caminho de uma fonte `.ttf`, usada por `.attp` e `.brat` |
| `LOG_LEVEL` / `DEBUG` | Nível de log e log interno do Baileys |
| `AI_API_KEY` e demais `AI_*` | IA e auto-reparo (veja [IA e auto-reparo](#ia-e-auto-reparo)) |

---

## Como os downloads funcionam

Nenhum serviço dura para sempre, então cada plataforma tenta uma cadeia de provedores, do mais específico para o mais genérico:

1. o método próprio da plataforma (TikTok, Pinterest, Instagram, Spotify);
2. o yt-dlp local, que cobre Instagram, Facebook, X, YouTube, Reddit, Twitch, Vimeo, SoundCloud e centenas de outros sites;
3. uma instância do Cobalt, se você configurar `COBALT_API`;
4. APIs que você mesmo cadastra.

O cliente HTTP interno valida os destinos e cada redirecionamento, bloqueia endereços locais/reservados e conecta aos IPs públicos validados para reduzir risco de DNS rebinding. Links enviados ao yt-dlp também passam por validação antes da execução; em hospedagem pública, configure o firewall de saída para bloquear redes internas, pois o yt-dlp resolve DNS por conta própria.

### Cadastrando suas próprias APIs

Use `DL_APIS_<PLATAFORMA>` com um template contendo `{url}`. Dá para listar várias separadas por vírgula. A resposta JSON é varrida atrás de links de mídia.

```ini
DL_APIS_INSTAGRAM=https://minha-api.com/ig?url={url}
DL_APIS_PINTEREST=https://minha-api.com/pin?url={url}
```

### Adicionando um site novo ao `.dl`

Formato `nome|regex|referer`, com várias entradas separadas por vírgula:

```ini
EXTRA_HOSTS=meusite|meusite\.com|https://meusite.com/
```

---

## IA e auto-reparo

O bot tem um assistente opcional, o `.ai`, ligado a uma API compatível com a da OpenAI (por padrão o Token Harbor, modelo `deepseek-v4.1-flash:free`). Ele pode responder perguntas e analisar erros.

Para usar a IA, coloque a chave no `.env`:

```ini
AI_API_KEY=sua_chave
```

### Auto-reparo

O auto-reparo começa desligado. Se você ativá-lo com `.ai on`, erros de comandos podem ser enviados ao provedor de IA configurado para análise. Considere isso antes de usar em conversas com conteúdo privado.

Por padrão, a IA não aplica alterações automaticamente. Ela prepara uma proposta e o dono precisa aprová-la com `.ai apply`; use `.ai reject` para descartá-la.

### O que protege o projeto

- Só mexe em `src/` e `scripts/`. Qualquer caminho com `.env`, `session/`, `node_modules/`, `bin/`, `data/` ou `.git` é recusado.
- Guarda backup de cada arquivo alterado em `_backup/ai/<data>/` antes de escrever.
- Não encosta na figurinha com som (o campo do áudio) a menos que o erro seja comprovadamente ali.
- Tem teto de reparos por hora e não repete o mesmo erro em sequência (evita loop).
- Registra tudo em `data/ai-repairs.jsonl`.

### Comandos

Todos são só do dono.

| Comando | O que faz |
|---|---|
| `.ai` | Mostra o status (ligado?, modelo, reparos usados na hora, fila, último reparo) |
| `.ai on` / `.ai off` | Liga ou desliga o auto-reparo |
| `.ai ask <pergunta>` | Pergunta livre para a IA |
| `.ai fix <descrição>` | Pede uma correção ou uma feature na mão |
| `.ai last` | Detalhes da última tentativa de reparo |
| `.ai log [n]` | Últimas `n` entradas do histórico de reparos |
| `.ai apply` / `.ai reject` | Aprova ou descarta uma correção pendente |

### Configuração

| Variável | Para que serve |
|---|---|
| `AI_API_KEY` | Chave da API. Sem ela, a IA fica desligada |
| `AI_BASE_URL` | Endpoint compatível com OpenAI (padrão: Token Harbor) |
| `AI_MODEL` | Modelo usado |
| `AI_ENABLED` | Liga ou desliga a IA por completo |
| `AI_AUTO_REPAIR` | Permite investigar erros automaticamente (desligado por padrão) |
| `AI_AUTO_APPLY` | `false` exige aprovação do dono com `.ai apply` (padrão) |
| `AI_RESTART` | `true` reinicia o bot depois de aplicar |
| `AI_MAX_REPAIRS_PER_HOUR` | Teto de reparos por hora |
| `AI_MAX_STEPS` | Quantos passos de "ler arquivo e decidir" o agente pode dar |
| `AI_TIMEOUT_MS` / `AI_MAX_TOKENS` | Tempo limite por chamada e tamanho máximo da resposta |

A chave é uma credencial: mantenha o `.env` fora do Git (ele já está no `.gitignore`) e troque a chave se ela vazar.

---

## Problemas comuns

**O yt-dlp não baixa, ou o bot diz que está sem a ferramenta de download**
Rode `npm run setup` para baixar o binário em `./bin`. Se a rede bloquear o download, baixe manualmente em https://github.com/yt-dlp/yt-dlp/releases, coloque em `bin/` (no Windows, `yt-dlp.exe`) ou aponte `YTDLP_PATH`. Se o yt-dlp já existe mas está velho e os sites começaram a falhar, apague o arquivo de `bin/` e rode `npm run setup` de novo para baixar a versão atual.

**Instagram, YouTube ou outro site pede login**
Só conteúdo público é baixado por padrão. Para o resto, exporte seus cookies para um `cookies.txt` (formato Netscape) e aponte `COOKIES_FILE`, ou configure uma instância do Cobalt em `COBALT_API`. Stories exigem cookies.

**"estou sem o ffmpeg" / FFmpeg ou FFprobe não encontrados**
Rode `npm install` e depois `npm run setup`. Se você usa um FFmpeg próprio, confira `FFMPEG_PATH` e `FFPROBE_PATH` no `.env`. O `npm run doctor` mostra qual caminho está sendo usado.

**O FFmpeg não tem `libwebp` ou `libopus`**
O seu build é mínimo. Instale um build completo (full) e aponte `FFMPEG_PATH` e `FFPROBE_PATH`, ou volte para o `ffmpeg-static`. Rode `npm run selftest` para confirmar.

**A figurinha com som chega muda**
Atualize o WhatsApp do celular que recebe. O bot também avisa quando não consegue confirmar que o áudio foi embutido. Se o `npm run selftest` passa e mesmo assim chega muda, o problema é a versão do WhatsApp de quem recebe.

**"esse video nao tem trilha de audio"**
O `.ss` exige vídeo com som. Para vídeo sem áudio, use `.s`.

**`.attp` ou `.brat` reclamam de fonte**
O FFmpeg não achou uma fonte no sistema. Defina `FONT_FILE` com o caminho de um `.ttf`.

**O arquivo passa do limite**
Aumente `MAX_DOWNLOAD_MB` ou peça uma qualidade menor, por exemplo `.yt <link> 480`.

**"o site limitou os acessos" (erro 429)**
Espere alguns minutos e tente de novo.

**Sessão expirada, desconectada ou "logged out"**
Isso acontece se você remover o aparelho em Aparelhos conectados no celular. Refaça o login:

```bat
npm run logout
npm start
```

**O código de pareamento não aparece ou não é aceito**
Confira se o número está com DDI e DDD, só dígitos, e é o mesmo da conta que vai conectar. Se continuar falhando, use o QR Code (opção `2`).

**O bot está ligado mas não responde**
Confira se o prefixo é o esperado (`.prefix`) e se o modo está como você quer (`.mode`). No modo `self`, só o dono usa o bot. Veja também se o terminal mostra algum erro.

**Erro de versão do Node**
O projeto exige Node 20 ou mais novo. Confira com `node -v`.

**A IA não responde, ou o auto-reparo não age**
Confira se `AI_API_KEY` está preenchida no `.env` e se `AI_ENABLED` não está em `false`. O `.ai` mostra o estado atual. Se estiver tudo ligado e ainda assim nada acontecer, veja o teto `AI_MAX_REPAIRS_PER_HOUR` e o histórico com `.ai log`.

---

## Estrutura do projeto

```
zapforge/
├─ src/
│  ├─ index.js        ponto de entrada (banner, menu de login, boot)
│  ├─ config.js       configuração via .env
│  ├─ logger.js       logs e banner
│  ├─ store.js        persistência (configurações, avisos, estatísticas)
│  ├─ core/           cliente WhatsApp, roteador e registro de comandos
│  ├─ wa/             envio, protobuf e figurinha com som
│  ├─ media/          ffmpeg, WebP/EXIF, áudio Opus, probe, texto em imagem
│  ├─ ai/             cliente da IA, acesso seguro aos arquivos e auto-reparo
│  ├─ scrape/         resolvedores (TikTok, Pinterest, Instagram, Spotify, yt-dlp)
│  └─ commands/       comandos, um módulo por categoria
├─ scripts/
│  ├─ setup.js        npm run setup
│  ├─ doctor.js       npm run doctor
│  └─ selftest.js     npm run selftest
├─ session/           credenciais do WhatsApp (não versionar)
├─ data/              dados persistentes (não versionar)
└─ bin/               yt-dlp (não versionar)
```

Para criar um comando novo, adicione um objeto ao array exportado de um dos arquivos em `src/commands/`. O registro carrega todos automaticamente e o `.menu` já o inclui.

---

## Licença e distribuição

O código deste repositório é público para consulta e uso pessoal conforme a licença incluída. A licença não permite modificar, vender ou redistribuir o bot sem autorização.

Código publicado no GitHub fica visível e pode ser copiado tecnicamente. Uma licença registra as permissões, mas não consegue impedir downloads, forks ou cópias; ofuscação também não esconde o código de forma confiável. Para manter o código privado, use um repositório privado e distribua apenas uma versão executável ou ofereça o bot como serviço.

## Aviso

Projeto para uso pessoal. O Baileys é uma implementação não oficial do protocolo do WhatsApp, e o uso de automação em contas pessoais pode ter restrições nos termos do serviço. Use por sua conta e risco, e respeite os termos dos sites de onde você baixa conteúdo.
