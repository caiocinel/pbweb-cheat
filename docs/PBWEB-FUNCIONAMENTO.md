# Como o pbweb.app funciona

Análise dos arquivos públicos servidos por `https://pbweb.app/` em **23/12/2026** (build `pbweb_release_1712_r17`).

**Método:** leitura estática do HTML e do JavaScript, mais uma consulta à lista pública de rotas. Não houve login, partida nem execução do jogo. O comportamento do servidor é deduzido do que o cliente envia e espera receber.

**Marcação:** o que não está confirmado no código aparece como *(dedução)* ou *(não verificado)*.

## Sumário

1. [Visão geral](#1-visão-geral)
2. [Carregamento da página](#2-carregamento-da-página)
3. [Cache de assets](#3-cache-de-assets)
4. [Cadastro e login HTTP](#4-cadastro-e-login-http)
5. [Escolha de rota](#5-escolha-de-rota)
6. [Conexão binária `/tcp`](#6-conexão-binária-tcp)
7. [Formato dos pacotes e cifra](#7-formato-dos-pacotes-e-cifra)
8. [Auth, servidores, canais e lobby](#8-auth-servidores-canais-e-lobby)
9. [Sala e início da partida](#9-sala-e-início-da-partida)
10. [Partida dedicada `/match`](#10-partida-dedicada-match)
11. [Partida P2P `/signal` + WebRTC](#11-partida-p2p-signal--webrtc)
12. [Protocolo dentro da partida](#12-protocolo-dentro-da-partida)
13. [Processamento no navegador](#13-processamento-no-navegador)
14. [Dados salvos no navegador](#14-dados-salvos-no-navegador)
15. [Proteções e anti-cheat](#15-proteções-e-anti-cheat)
16. [Fingerprint](#16-fingerprint)
17. [Pagamentos e marketing](#17-pagamentos-e-marketing)
18. [Opcodes](#18-opcodes)
19. [Rotas HTTP e WebSocket](#19-rotas-http-e-websocket)
20. [Arquivos analisados](#20-arquivos-analisados)
21. [O que falta verificar](#21-o-que-falta-verificar)

---

## 1. Visão geral

O jogo é um cliente web do Point Blank (versão de cliente informada: `122.0`). Ele leva o protocolo binário do PB dentro de WebSockets, com HTTPS para conta e serviços auxiliares.

```text
Navegador
  |-- HTTPS  /api/login, /api/register ...  conta e token
  |-- HTTPS  /api/network/routes-r183       lista de rotas
  |-- WSS    /tcp?target=...                auth, lobby e sala (protocolo PB)
  |-- WSS    /match                         partida em servidor dedicado
  |-- WSS    /signal?room=...               sinalização da partida P2P
  |-- WebRTC jogador <-> líder da sala      dados da partida P2P
  `-- HTTPS  /api/lobby/presence            telemetria do anti-cheat
```

A sequência completa é: página -> login HTTP (token) -> rota -> WSS auth -> servidor/canal -> WSS do jogo -> lobby -> sala -> ticket -> partida dedicada ou P2P.

O site fica atrás da Cloudflare. O endereço do servidor de origem não aparece no que foi analisado.

## 2. Carregamento da página

1. O navegador recebe o HTML com `Cache-Control: no-store`.
2. Um script no início do `<head>` bloqueia atalhos de DevTools e o menu de contexto (seção 15.1).
3. `smart-lifecycle.js` registra o Service Worker `/smart-sw.js`.
4. Um script embutido aplica a resolução escolhida: `auto`, 1920x1080, 1600x900, 1280x720, 1440x1080, 1280x960, 1024x768, 800x600 ou 1280x1024, no modo `stretch` ou `bars`.
5. `vendor-Cq3x9LmA.js` carrega com `defer`. Apesar do nome, é o anti-cheat.
6. `index-d6OKDaPV.js` carrega como módulo e inicia o jogo.
7. Módulos adicionais (física, mapas, animações, sessão P2P) são importados sob demanda.

O `<body>` tem apenas `#app`, `#hud`, `#crosshair` e `#blocker`. O resto da interface é criado por JavaScript.

## 3. Cache de assets

O `smart-sw.js` intercepta somente `GET` de mesma origem em `/assets/`, sem query string e sem os cabeçalhos `Range` ou `Authorization`.

1. Busca `/pbweb/cache-live-revision.json`, que informa a revisão atual (SHA-256). A consulta vale por 30 s.
2. Busca `/pbweb/smart-release-v4/manifest.json`, com `payload` e `signature` em base64.
3. Confere se o SHA-256 do payload é igual à revisão.
4. Verifica a assinatura **ECDSA P-256** com a chave pública fixa no script.
5. O manifesto mapeia cada caminho para `[sha256, tamanho]`.
6. Ao pedir um asset, procura no cache e confere tamanho e hash. Se não bater, apaga e baixa de novo.
7. Um download só é gravado no cache se o hash bater. Se não bater, ainda é entregue à página, mas não é salvo.

| Limite | Valor |
|---|---|
| Uso total de armazenamento | 6 GB ou 60% da cota, o que for menor |
| Espaço livre preservado | 1 GB ou 15% da cota, o que for menor |
| Tamanho por arquivo | 32 MB |
| Downloads simultâneos | 6 |

Caches usados: `pb-smart-full-r3` (assets) e `pb-smart-meta-v4` (manifesto). Não há pré-carregamento em massa.

## 4. Cadastro e login HTTP

### Cadastro

1. `GET /api/captcha-config` devolve a `siteKey` do **Cloudflare Turnstile**.
2. O jogador resolve o CAPTCHA (ação `register`).
3. `POST /api/register` envia `username`, `password`, `confirmPassword`, `email`, `captchaToken` e `browserId`. Há um campo opcional de atribuição de marketing.
4. A conta pode exigir confirmação por e-mail (`/api/email/verify`, `/resend`, `/correct`).

### Login

1. O cliente mede as rotas (seção 5).
2. `POST /api/login` envia JSON com `username`, `password` e `browserId`.
3. O anti-cheat intercepta essa chamada e acrescenta o cabeçalho `X-Client-Tag`: identificador da sessão da página e horário, cifrados.
4. Um `403 EMAIL_NOT_VERIFIED` leva à tela de confirmação. Um `429` indica excesso de tentativas.
5. A resposta traz `token` em base64 e, se for o caso, `nicknameRequired`.
6. Sem nickname, o cliente usa `/api/nickname/check` e `/api/nickname/claim` com `Authorization: Bearer <token>`.
7. O token é decodificado para bytes e usado no login binário (seção 8).

O `browserId` são 12 dígitos hexadecimais, o mesmo valor de `pbweb.mac` (seção 14).

**Tela alternativa:** existe no bundle um painel de login mais técnico, com campos de servidor e token. Nele, o token pode ser calculado localmente como os 16 primeiros bytes de `SHA-256("pbweb:<usuário>:<senha>")`. O login normal usa o token devolvido por `/api/login`. *(Não verificado: se o servidor ainda aceita o token calculado.)*

## 5. Escolha de rota

1. `GET /api/network/routes-r183`, com limite de 700 ms.
2. São aceitos apenas `wss://pbweb.app` e `wss://relay-<nome>.pbweb.app`, no máximo quatro rotas.
3. Com mais de uma rota, abre `<rota>/match?route_probe_r183=1` em cada uma.
4. Envia até três textos `r183:<16 hex>` e mede o tempo até o servidor devolver o mesmo texto. Limite: 1,8 s.
5. Pontuação: `mediana + 0,75 × (maior − menor) + 250 × amostras perdidas`. Menor é melhor. São necessárias ao menos duas amostras.
6. A rota principal é mantida se a vantagem da outra for menor que 10 ms ou 15%, valendo o maior dos dois limites.
7. O resultado vale por 60 s.

Resposta observada em 23/12/2026:

```json
{"version":1,"routes":[{"id":"primary","origin":"wss://pbweb.app"}]}
```

Com uma única rota, nenhuma medição é feita.

## 6. Conexão binária `/tcp`

Endereço: `wss://pbweb.app/tcp?target=<destino>`. A URL é montada como `` `${serverUrl}/tcp?target=${destino}` ``. O destino `auth` é o serviço de autenticação e também responde à lista de servidores. Os servidores de jogo usam os destinos `game1`, `game2` e `game3`, escolhidos pela porta do servidor na lista (`porta − 39190`, limitado a 1–3; com reserva pelo índice). As portas vistas na leitura (39191/39192/39193) batem com `game1`/`game2`/`game3`.

1. O cliente abre o WebSocket com `binaryType = "arraybuffer"`.
2. O servidor fala primeiro e envia `BASE_CONNECT_ACK` (2306). O limite de espera é 8 s.
3. O cliente extrai a seed e as chaves.
4. A partir daí, envia pacotes cifrados e um `BASE_KEEP_ALIVE_REQ` (2309) a cada 30 s.
5. Se a conexão fechar antes do ACK, tenta de novo após 5,5 s, até seis vezes. A mensagem do código cita um limite de uma conexão a cada 5 s por IP.

### Campos do `BASE_CONNECT_ACK`, após o opcode

| Ordem | Tipo | Conteúdo |
|---|---|---|
| 1 | u16 | Ignorado |
| 2 | u8 + bytes | Bloco de tamanho variável, ignorado |
| 3 | u16 | Tamanho total do bloco de chaves |
| 4 | u16 | Tamanho do módulo RSA |
| 5 | bytes | Módulo RSA |
| 6 | bytes | Expoente RSA |
| 7 | u8, u16 | Ignorados |
| 8 | u16 | Seed da sessão |
| 9 | u32 | ID da sessão |

Chaves: `serverKey` são os bytes 0–15 do módulo e `clientKey` são os bytes 16–31. Os dados RSA servem aqui como fonte das chaves; não há operação RSA nesse trecho. Como a chave trafega no próprio ACK, a confidencialidade real da conexão vem do TLS.

### Mensagens de texto no mesmo WebSocket

Além dos pacotes binários, o servidor envia JSON com o campo `t`:

| `t` | Função |
|---|---|
| `enterTicket` | Ticket de entrada no servidor de jogo, associado ao ID do jogador |
| `dedicatedTicket` | Autoriza a partida dedicada |
| `signalTicket` | Autoriza a sinalização P2P |
| `serverCapacity` | Servidor cheio e seu limite |
| `pbwebArsenalNoticeR17` | Aviso global de item raro |
| `pbwebReturnRewardR13` | Recompensa de retorno |
| `pbwebGmChannelLockR162` | Bloqueio de canal por GM, em minutos |

`dedicatedTicket` e `signalTicket` são exclusivos: receber um apaga o outro. Um fechamento com o motivo "servidor atualizando" abre a tela de manutenção.

## 7. Formato dos pacotes e cifra

Os inteiros usam *little-endian*.

### Cliente -> servidor

```text
Conteúdo antes da cifra:  [opcode u16][seed u16][corpo]
Frame enviado:            [tamanho | 0x8000  u16][dados CMess][0x00]
```

O tamanho máximo dos dados CMess é 32.767 bytes. O bit `0x8000` marca o frame como cifrado.

**Seed:** avança a cada envio, o que permite ao servidor detectar repetição ou pacote fora de ordem:

```text
seed = ((seed * 214013 + 2531011) >> 16) & 0x7FFF
```

### Servidor -> cliente

O cliente lê um u16 de tamanho, entrega esse número de bytes ao tratador e avança `5 + tamanho` bytes. Os dois primeiros bytes entregues são o opcode. **O cliente descarta frames marcados como cifrados**, portanto as respostas chegam sem CMess, protegidas pelo TLS. Um frame pode chegar dividido entre mensagens; o cliente junta os pedaços.

### CMess

Cifra de fluxo com realimentação e chave de 16 bytes, dividida em `k0` (8) e `k1` (8).

```text
Saída: [r0][r1][r2][pad][dados + preenchimento cifrados]
```

- `r0` e `r1` são aleatórios de 0 a 63; `r2`, de 0 a 255.
- `pad = ((2 - tamanho) & 7) + 2`, o que alinha dados e preenchimento a um múltiplo de 8 mais 2.
- Os bytes de preenchimento valem `pad` antes da cifra.
- Posições iniciais no modo 1: `p0 = (r2 >> 4) + r0`, `p1 = (r2 & 15) + r1`, passo 8.

Para cada byte:

```text
a    = 8 bits de k0 a partir da posição v + p0
b    = 8 bits de k1 a partir da posição v + p1
x    = x ^ a ^ b
c    = x ^ byte_original
v    = v + x + passo
k0[0,2,4,6] ^= c
k1[1,3,5,7] ^= c
```

Há variantes com passo 14 (modo 2) e 12 (padrão). A conexão `/tcp` usa o modo 1.

## 8. Auth, servidores, canais e lobby

### Login binário: `BASE_LOGIN_REQ` (1281)

| Ordem | Campo |
|---|---|
| 1 | 4 bytes `00 57 45 42` (`\0WEB`) |
| 2 | 6 bytes de `pbweb.mac` |
| 3 | 21 zeros |
| 4 | Largura e altura da tela, u16 cada |
| 5 | 10 zeros |
| 6 | Tamanho u8 e texto da lista de arquivos do cliente |
| 7 | 16 zeros |
| 8 | Idioma u8, padrão 9 |
| 9 | Versão do cliente: 122 e 0 |
| 10 | 1 zero |
| 11 | Tamanho u16 e bytes do token |

O `BASE_LOGIN_ACK` (1283) devolve código de erro, ID do jogador, usuário e uma chave de verificação. O código 0 é sucesso. Exemplos de erro: sessão anterior ainda encerrando (`2147483905`), sessão inválida ou expirada (`2147483927`) e IP bloqueado (`2147483937`).

### Etapas seguintes

1. O cliente carrega perfil, inventário, carteira e personagens.
2. `BASE_GAME_SERVER_STATE_REQ` (2399) lista servidores, com status, porta, tipo e lotação.
3. `BASE_GET_CHANNELLIST_REQ` (2332) lista os canais do servidor escolhido.
4. O cliente abre uma nova conexão `/tcp` com o destino do servidor de jogo e refaz o handshake.
5. Se tiver um `enterTicket`, envia o JSON `{"t":"enter","ticket":"..."}`.
6. `BASE_USER_ENTER_REQ` (2330) envia usuário e ID do jogador (u64).
7. O servidor envia loadout e personagens. Sem eles, o cliente aborta a entrada.
8. `BASE_SELECT_CHANNEL_REQ` (2334) escolhe o canal.
9. `LOBBY_ENTER_REQ` (2583) entra no lobby.
10. `LOBBY_GET_ROOMLIST_REQ` (2587) busca salas e jogadores. Leva a constante `0x50425753` ("PBWS"), provavelmente para identificar o cliente web *(dedução)*.
11. `LOBBY_GET_ROOMINFOADD_REQ` (2567) busca detalhes de uma sala: líder, tempo, limite e regras.

## 9. Sala e início da partida

1. Criar (`ROOM_CREATE_REQ`, 3592) ou entrar (`ROOM_JOIN_REQ`, 3585).
2. O servidor envia os dados dos slots, nicknames e opções da sala.
3. O jogador pode trocar de slot (3604) ou de time (3609). O líder altera as opções (3640).
4. Pronto ou iniciar: `BATTLE_READYBATTLE_REQ` (5123).
5. Contagem: `BATTLE_START_COUNTDOWN_ACK` (5126) e `BATTLE_START_GAME_ACK` (5127).
6. Carregamento: `ROOM_LOADING_START_REQ` (3657).
7. Preparação: `BATTLE_PRESTARTBATTLE_REQ` (5129). O ACK (5130) identifica a partida por `uniqueRoomId` e `roomSeed`.
8. Início: `BATTLE_STARTBATTLE_REQ` (5131).
9. O ticket recebido define o transporte: `dedicatedTicket` -> `/match`; caso contrário, o caminho P2P.

Durante a partida, `/tcp` continua aberto para mortes, respawns, rodadas, bomba e resultado.

O `dedicatedTicket` tem duas partes em base64url separadas por ponto. A primeira contém `r107.<uniqueRoomId hex>-<roomSeed hex>.<slot>...`; a segunda é provavelmente a assinatura *(dedução)*. O cliente confere se partida e slot batem.

## 10. Partida dedicada `/match`

### Conexão

1. Escolhe a rota e tenta carregar `r159r5-public-transport.js`, com limite de 2,5 s.
2. O módulo cria um Web Worker (`r159r5-public-worker.js`) que controla o WebSocket. Se falhar, a rede roda na thread principal.
3. Abre `wss://<rota>/match`.
4. Envia `{"t":"auth","ticket":"<dedicatedTicket>"}`.
5. O servidor responde `{"t":"ready","mode":"dedicated-r107"}`, podendo incluir o relógio da partida. O limite é 8 s.
6. O cliente envia `REGISTER` (65), repetido a cada 700 ms até receber `CONNECT` (66), com limite de 8 s.
7. Começa o ciclo de 60 atualizações por segundo.

### Mensagens binárias do servidor

| Primeiro byte | Conteúdo |
|---|---|
| 0 | Um datagrama não confiável |
| 1 | Um datagrama confiável |
| 2 | Lote de até 32 datagramas, cada um com tamanho u16 |

Cada datagrama do lote tem de 2 a 8.096 bytes, e o lote inteiro tem até 32.769. Um formato inválido faz o cliente fechar a conexão.

### Mensagens JSON do servidor

| `t` | Conteúdo |
|---|---|
| `vitals` | Vida, vida máxima, capacete, atacante, arma, headshot e spawn |
| `position` | Posição dos pés de um jogador, com número de sequência |
| `throwStart` | Início do arremesso: posição e velocidade |
| `throwable` | Efeito: granada, flash, fumaça, C5, mina, cura ou descarte |
| `flash` | Duração da cegueira |
| `bots` | Estado de até 16 bots |

`vitals`, `position` e `bots` usam sequência para descartar dados antigos. A vida, portanto, é informada pelo servidor.

### Controle de fluxo e reconexão

- Envio: acima de 256 KB pendentes, pacotes comuns são descartados; se for um pacote confiável, a conexão é fechada.
- Recepção no worker: até 512 mensagens ou 4 MB aguardando processamento.
- Ping a cada 3 s, com o eco usado para calcular RTT e jitter.
- Quedas com os códigos 1006, 1011, 1012 e 1013 disparam reconexão com esperas de 250, 750, 1.500, 3.000 e 5.000 ms, dentro de 18 s.

## 11. Partida P2P `/signal` + WebRTC

O líder da sala simula a partida no próprio navegador e os demais se conectam a ele.

### Sinalização

1. Todos abrem `wss://pbweb.app/signal?room=<sala>&role=<papel>&slot=<slot>`.
2. Enviam `{"t":"auth","ticket":"<signalTicket>"}`.
3. O servidor responde `ready`, com a lista de servidores ICE e se o líder está online.
4. O convidado espera o líder por até 30 s, cria a oferta e a envia (`offer`).
5. O líder valida o slot e responde (`answer`). Os dois trocam candidatos (`ice`).
6. `bye` encerra ou recusa a ligação.
7. `handoff` transfere a partida para outro líder, usando um retrato do estado.

### Canais WebRTC

| Canal | Entrega | Uso |
|---|---|---|
| `state` | Sem ordem e sem retransmissão | Estado frequente, como movimento |
| `rel` | Ordenada e confiável | Eventos que não podem se perder |

A conexão tem 20 s para abrir. O líder aceita até 17 convidados e datagramas de até 8.096 bytes.

### Servidores ICE e relay

- A lista de servidores ICE vem do servidor, no campo `ice` da mensagem `ready` da sinalização.
- O cliente garante ao menos um STUN: se a lista não trouxer nenhum, acrescenta o STUN público do Google (`stun:stun.l.google.com:19302`). Há ainda um ponto para STUN extra por configuração de build (`VITE_STUN_URLS`), vazio nesta versão.
- O relay (TURN) é fornecido pelo servidor (variáveis `TURN_URLS` / `CF_TURN_*`, indicando TURN da Cloudflare). O modo pode ser `all` (qualquer rota) ou `relay` (somente TURN); em `relay` sem TURN, o cliente avisa que a ligação vai falhar.
- O diagnóstico de rede marca se o candidato ativo é do tipo `relay`, distinguindo ligação direta de ligação via TURN.

### Simulação

- Roda no worker `worker-tMyMYJIS.js`, chamado `pb-match-host`.
- O worker recebe os dados do mapa e a configuração, e trata respawn, remoção, rodada e fim.
- Ele ignora pacotes cujo slot não corresponde ao da conexão e pode expulsar um jogador com o código 4003 (`anti-cheat`).
- As mortes saem do worker e são informadas ao servidor pela conexão `/tcp`.
- Como a autoridade está na máquina do líder, esse modo confia mais no cliente do que o dedicado.

## 12. Protocolo dentro da partida

| Opcode | Nome |
|---|---|
| 3 | PVP |
| 4 | PVE |
| 65 | REGISTER |
| 66 | CONNECT |
| 67 | UNREGISTER |
| 97 | PING |

### Cabeçalho (17 bytes)

| Campo | Tipo |
|---|---|
| Opcode | u8 |
| Slot | u8 |
| Tempo | float32 |
| Rodada | u8 |
| Tamanho total | u16 |
| Respawn | u8 |
| Número da rodada | u8 |
| ID da conta (1 byte) | u8 |
| Reservado | u8 |
| Valor auxiliar | u32 |

### REGISTER (38 bytes)

Cabeçalho + constantes u32 `875048588`, `725364756` e `460260` + `uniqueRoomId` (u32) + `roomSeed` (u32) + um byte, por padrão 255.

### PVP enviado

```text
[cabeçalho 17][8 zeros][bloco rotacionado]
bloco = ações cifradas + uniqueRoomId u32 + 255 + roomSeed u32
```

1. As ações são cifradas com uma variante de CMess de passo 14.
2. As duas chaves de 4 bytes são o tempo (float32) e um número aleatório, este enviado no campo auxiliar do cabeçalho.
3. O bloco sofre uma rotação de bits para a esquerda de `(tamanho total % 6) + 1` bits.

As duas chaves seguem no próprio pacote. Essa etapa apenas embaralha os dados; o sigilo vem do TLS ou, no P2P, da criptografia do WebRTC. Posições são compactadas em float16.

O PING tem 26 bytes: cabeçalho, `uniqueRoomId`, 255 e `roomSeed`.

## 13. Processamento no navegador

| Parte | Tecnologia |
|---|---|
| Interface, protocolo e regras do cliente | JavaScript |
| Gráficos | Three.js sobre WebGL, em `<canvas>` |
| Física | Rapier, em WebAssembly embutido no arquivo JavaScript |
| Rede da partida dedicada | Web Worker, com retorno à thread principal em caso de falha |
| Simulação P2P | Web Worker no navegador do líder |
| Cache de assets | Service Worker |

## 14. Dados salvos no navegador

### localStorage

| Chave | Conteúdo |
|---|---|
| `pbweb.mac` | 6 bytes aleatórios em hexadecimal, usados como identificador do navegador |
| `pb-web-remember-username` | Usuário, se "lembrar" estiver marcado |
| `pbweb-crosshair-size-v4` | Tamanho da mira |
| `pbweb-browser-video-r3r1-v1` | Resolução e modo de vídeo |
| `pbweb.gw`, `pbweb.user` | Servidor e usuário da tela alternativa de login |
| `pbweb_tiktok_marketing_consent_v1` | Consentimento do pixel do TikTok |
| `pbweb_m08r3_order_events_v1` | Eventos de compra dos últimos 7 dias, até 100 |

Há outras chaves com nomes gerados no código, não mapeadas.

`pbweb.mac` **não é o endereço MAC real**, que o navegador não expõe. É gerado uma vez e muda se os dados do site forem apagados.

### sessionStorage

| Chave | Conteúdo |
|---|---|
| `pb.ui.c` | Fingerprint do anti-cheat (`fp`, `core`) e horário |
| `pb.session` | Sessão com token e nickname. Lida por `ig()` e apagada por `rg()` (`removeItem`). Nenhum ponto de gravação aparece nos bundles analisados (as escritas em `sessionStorage`/`localStorage` são de outras chaves), logo a gravação deve ocorrer num trecho de login não capturado |
| `pbweb-helmet-diag-v4` | Diagnóstico, ativado por parâmetro na URL |

### Outros

- **Cache Storage:** assets e manifesto (seção 3).
- **IndexedDB:** banco `pb-lobby`, tabela `shop`, chave `last`, com o último catálogo da loja.
- **Memória:** chaves, seeds, tickets e estado da partida. Somem ao fechar a página.

Conta, inventário e moedas chegam pela conexão, logo a fonte aparente é o servidor.

## 15. Proteções e anti-cheat

> O detalhamento completo do anti-cheat (mecanismos, cifra da telemetria, catálogo de sinais) está em [ANTICHEAT.md](ANTICHEAT.md). Esta seção é o resumo.

### 15.1 Bloqueios na página

Um script impede F12, Ctrl+Shift+I/J/C, Ctrl+U, os equivalentes no Mac e o menu de contexto fora de campos de texto. Atua apenas sobre teclado e mouse na página.

### 15.2 Estrutura do anti-cheat

Arquivo: `/bundle/vendor-Cq3x9LmA.js`.

- Os nomes são aleatórios e os textos ficam numa tabela codificada, decodificada na inicialização com um gerador xorshift. São 583 textos.
- Uma marca global (`__rt`) evita execução dupla.
- As palavras ligadas a trapaças ficam como hashes, não em texto.

### 15.3 O que verifica

| Sinal | O que observa |
|---|---|
| `webdriver` | `navigator.webdriver` ativo |
| `electron`, `node_api` | Execução em Electron ou com APIs do Node |
| `script_externo` | Scripts fora dos domínios permitidos |
| `net_hook`, `ws_hook` | `fetch`, WebSocket ou mensagens alterados |
| `gl_hook`, `gl_draw_hook`, `gl_depth_hook` | Funções WebGL alteradas |
| `col_hook`, `json_hook`, `fn_hook`, `obj_hook`, `time_hook` etc. | Funções nativas alteradas |
| `objproto_trap`, `objproto_extra`, `game_trap` | Propriedades acrescentadas a `Object.prototype` |
| `menu_cheat`, `menu_suspeito` | Menus com nomes ou funções típicas de trapaça, inclusive em Shadow DOM |
| `overlay_canvas`, `esp_canvas`, `cheat_dom` | Camadas ou elementos suspeitos sobre o jogo |
| `hp_*` | Acesso a `__pbChars`, uma propriedade-isca |
| `vigia_pre` | A marca do anti-cheat já existia antes dele |

Não foi encontrada verificação específica para MCP do Chrome. O efeito de ferramentas desse tipo não foi testado.

### 15.4 Frequência

| Rotina | Intervalo |
|---|---|
| Verificação de menus, overlays e funções | Aos 1,5 s e depois a cada 8 s |
| `webdriver`, Electron e scripts | No início e a cada 60 s |
| Heartbeat | Aos 15 s e depois a cada 60–68 s |
| Mudanças no DOM | Em tempo real, por `MutationObserver` |

O mesmo sinal é repetido no máximo a cada 5 minutos.

### 15.5 Envio

`POST /api/lobby/presence`, como `text/plain`, sem cookies.

Conteúdo: tipo de evento (`ac`), nickname ou usuário, `fp`, `core`, sinais e detalhes, versão do script, ID da página, `pbweb.mac`, token recebido na resposta anterior e contador. O heartbeat inclui visibilidade da aba, sinais acumulados e um valor recebido pelo pacote 62019 da conexão `/tcp`.

Formato antes do base64:

```text
[build u16][nonce 8 bytes][JSON cifrado][verificação 4 bytes]
```

A cifra é equivalente a RC4 descartando os 256 primeiros bytes, com chave fixa no script somada ao nonce. O JSON recebe preenchimento para ocultar o tamanho real.

### 15.6 Reação

- A resposta contém um veredito e um novo token.
- Veredito `1`: o cliente mostra "programa de trapaça detectado. A sessão foi encerrada." e recarrega após 1,8 s.
- Três falhas seguidas de heartbeat com internet ativa: aparece um aviso de que a proteção está bloqueada e de que o jogador será desconectado das partidas.
- A decisão de punir vem do servidor; seus critérios não são visíveis no cliente.

## 16. Fingerprint

O anti-cheat combina características do navegador para reconhecer a mesma máquina sem cookies.

| Grupo | Dados |
|---|---|
| Canvas | Resultado de textos, emojis e formas desenhados em imagem oculta |
| WebGL | Fabricante e modelo da GPU, extensões e limites |
| Áudio | Resultado numérico de um som gerado sem reprodução |
| Fontes | Fontes instaladas, por medição de largura do texto |
| Hardware | Núcleos da CPU, memória aproximada, tela, cores e toque |
| Sistema | Plataforma, versão, arquitetura, idioma e fuso horário |
| Preferências | Tema escuro, contraste, movimento reduzido, gama de cores e HDR |

O resultado são dois códigos: `fp`, aparentemente o completo, e `core`, aparentemente com os dados mais estáveis *(dedução)*. Eles permitem ao servidor relacionar contas e navegadores; se ele faz isso, não foi verificado.

## 17. Pagamentos e marketing

- Moeda paga: Web Coins. Rotas `/api/webcoin/checkout` e `/api/webcoin/order?id=...`.
- O pagamento usa PIX, com código ou QR Code. O cliente consulta o pedido até o status `paid`.
- Existe também uma modalidade de apoio.
- O pixel do TikTok só carrega com consentimento salvo. Ele registra visualização, cadastro, início de checkout e compra.
- A escolha de privacidade fica em `/?pbweb_privacy=1`.

## 18. Opcodes

REQ é enviado pelo cliente; ACK é enviado pelo servidor. A lista cobre conexão, lobby, sala e partida; loja, inventário, clã e pedidos aparecem no fim da seção, extraídos dos *enums* de opcode do bundle. Nem todos são necessariamente exercitados pelo cliente web.

### Conexão e lobby

| Código | Nome | Código | Nome |
|---|---|---|---|
| 1281 | BASE_LOGIN_REQ | 1283 | BASE_LOGIN_ACK |
| 2306 | BASE_CONNECT_ACK | 2309 | BASE_KEEP_ALIVE_REQ |
| 2328 | BASE_USER_LEAVE_REQ | 2329 | BASE_USER_LEAVE_ACK |
| 2330 | BASE_USER_ENTER_REQ | 2331 | BASE_USER_ENTER_ACK |
| 2332 | BASE_GET_CHANNELLIST_REQ | 2333 | BASE_GET_CHANNELLIST_ACK |
| 2334 | BASE_SELECT_CHANNEL_REQ | 2335 | BASE_SELECT_CHANNEL_ACK |
| 2399 | BASE_GAME_SERVER_STATE_REQ | 2400 | BASE_GAME_SERVER_STATE_ACK |
| 2561 | LOBBY_LEAVE_REQ | | |
| 2567 | LOBBY_GET_ROOMINFOADD_REQ | 2568 | LOBBY_GET_ROOMINFOADD_ACK |
| 2583 | LOBBY_ENTER_REQ | 2584 | LOBBY_ENTER_ACK |
| 2587 | LOBBY_GET_ROOMLIST_REQ | 2588 | LOBBY_GET_ROOMLIST_ACK |
| 3074 | SERVER_MESSAGE_DISCONNECTIONSUCCESS_ACK | 3075 | SERVER_MESSAGE_KICK_PLAYER_ACK |
| 3076 | SERVER_MESSAGE_KICK_BATTLE_PLAYER_ACK | 62019 | Valor repassado ao anti-cheat (sem nome no código) |

### Sala

| Código | Nome | Código | Nome |
|---|---|---|---|
| 3585 | ROOM_JOIN_REQ | 3586 | ROOM_JOIN_ACK |
| 3588 | ROOM_GET_SLOTONEINFO_ACK | 3595 | ROOM_GET_SLOTINFO_ACK |
| 3592 | ROOM_CREATE_REQ | 3593 | ROOM_CREATE_ACK |
| 3596 | ROOM_GET_PLAYERINFO_REQ | 3597 | ROOM_GET_PLAYERINFO_ACK |
| 3599 | ROOM_GET_NICKNAME_ACK | 3601 | ROOM_CHANGE_ROOMINFO_ACK |
| 3604 | ROOM_CHANGE_SLOT_REQ | 3609 | ROOM_PERSONAL_TEAM_CHANGE_REQ |
| 3615 | ROOM_REQUEST_MAIN_CHANGE_WHO_REQ | 3616 | ROOM_REQUEST_MAIN_CHANGE_WHO_ACK |
| 3622 | ROOM_TEAM_BALANCE_ACK | 3629 | ROOM_GET_COLOR_NICK_ACK |
| 3637 | ROOM_CHANGE_ROOM_OPTIONINFO_ACK | 3639 | ROOM_GET_NICK_OUTLINE_COLOR_ACK |
| 3640 | ROOM_CHANGE_ROOMINFO_REQ | 3671 | ROOM_GET_COLOR_MUZZLE_FLASH_ACK |
| 3657 | ROOM_LOADING_START_REQ | 3659 | ROOM_LOADING_START_ACK |

### Batalha

| Código | Nome | Código | Nome |
|---|---|---|---|
| 5123 | BATTLE_READYBATTLE_REQ | 5124 | BATTLE_READYBATTLE_ACK |
| 5126 | BATTLE_START_COUNTDOWN_ACK | 5127 | BATTLE_START_GAME_ACK |
| 5129 | BATTLE_PRESTARTBATTLE_REQ | 5130 | BATTLE_PRESTARTBATTLE_ACK |
| 5131 | BATTLE_STARTBATTLE_REQ | 5132 | BATTLE_STARTBATTLE_ACK |
| 5133 | BATTLE_GIVEUPBATTLE_REQ | 5134 | BATTLE_GIVEUPBATTLE_ACK |
| 5135 | BATTLE_DEATH_REQ | 5136 | BATTLE_DEATH_ACK |
| 5137 | BATTLE_RESPAWN_REQ | 5138 | BATTLE_RESPAWN_ACK |
| 5140 | BATTLE_ENDBATTLE_ACK | 5151 | BATTLE_ROUND_PRE_START_ACK |
| 5153 | BATTLE_ROUND_START_ACK | 5155 | BATTLE_ROUND_END_ACK |
| 5156 | BATTLE_MISSION_BOMB_INSTALL_REQ | 5157 | BATTLE_MISSION_BOMB_INSTALL_ACK |
| 5158 | BATTLE_MISSION_BOMB_UNINSTALL_REQ | 5159 | BATTLE_MISSION_BOMB_UNINSTALL_ACK |
| 5166 | BATTLE_MISSION_GENERATOR_INFO_REQ | 5167 | BATTLE_MISSION_GENERATOR_INFO_ACK |
| 5168 | BATTLE_TIMERSYNC_REQ | | |

### Loja e pontos

| Código | Nome | Código | Nome |
|---|---|---|---|
| 1025 | SHOP_ENTER_REQ | 1027 | SHOP_LEAVE_REQ |
| 1029 | SHOP_GET_SAILLIST_REQ | 1030 | SHOP_GET_SAILLIST_ACK |
| 1037 | PACKED_GOODSLIST_ACK | 1039 | ITEMLIST_ACK |
| 1045 | SHOP_GOODS_BUY_REQ | 1047 | SHOP_GOODS_BUY_ACK |
| 1048 | SHOP_GOODS_GIFT_REQ | 1049 | SHOP_GOODS_GIFT_ACK |
| 1056 | SHOP_AUTH_GIFT_REQ | 1057 | SHOP_AUTH_GIFT_ACK |
| 1059 | SHOP_DELETE_ITEM_ACK | 1060 | GET_POINT_CASH_REQ |
| 1061 | GET_POINT_CASH_ACK | | |

### Inventário, item e equipamento

| Código | Nome | Código | Nome |
|---|---|---|---|
| 2318 | GET_INVEN_INFO_REQ | 2319 | GET_INVEN_INFO_ACK |
| 2378 | EQUIP_REQ | 2379 | EQUIP_ACK |
| 2395 | INV_ITEM_DATA_ACK | 3082 | CHANGE_INVENTORY_ACK |
| 3329 | INVENTORY_ENTER_REQ | 3331 | INVENTORY_LEAVE_REQ |
| 3334 | INVENTORY_GET_INFO_ACK | 6149 | CHAR_CHANGE_EQUIP_REQ |
| 6150 | CHAR_CHANGE_EQUIP_ACK | | |

`CHANGE_INVENTORY_ACK` (3082) é um dos *pushes* esperados logo após o `USER_ENTER` (o cliente aguarda 2453/3082).

### Clã e pedidos

| Código | Nome | Código | Nome |
|---|---|---|---|
| 854 | CLAN_CHAT_REQ | 855 | CLAN_CHAT_ACK |
| 864 | REPLACE_CLAN_NAME_ACK | | |
| 818 | REQUEST_LIST_REQ | 819 | REQUEST_LIST_ACK |
| 820 | REQUEST_INFO_REQ | 821 | REQUEST_INFO_ACK |

A rede de clã no cliente web é mínima (chat e nome); a gestão de membros — expulsar, promover, rebaixar, trocar líder — é só interface, por chaves da tabela de textos (`STBL_IDX_CLAN_*`), sem opcodes próprios. `REQUEST_LIST`/`REQUEST_INFO` (818–821) têm semântica não confirmada (provavelmente lista/detalhe de missões ou solicitações). Constantes de erro como `NO_POINT`, `NOT_IN_CLAN` e `ALREADY_IN_CLAN` não são opcodes (usam um valor-sentinela grande).

## 19. Rotas HTTP e WebSocket

| Rota | Uso |
|---|---|
| `/api/login`, `/api/register` | Conta |
| `/api/captcha-config` | Turnstile |
| `/api/nickname/check`, `/api/nickname/claim` | Nickname |
| `/api/email/verify`, `/resend`, `/correct` | Confirmação de e-mail |
| `/api/password-reset/request`, `/confirm` | Recuperação de senha |
| `/api/network/routes-r183` | Rotas de rede |
| `/api/maintenance/status` | Manutenção |
| `/api/lobby/presence` | Anti-cheat |
| `/api/support/report` | Suporte |
| `/api/webcoin/checkout`, `/order`, `/extra-slot` | Compras |
| `/api/gm-panel/client.js`, `/ban-notices-r162r2` | Painel de GM e avisos de banimento |
| `/api/fps-canary/r2` | Provável telemetria de FPS *(dedução)* |
| `/api/pbweb-r107/bundle/r107-hybrid-runtime-r32.js` | Runtime da partida |
| `wss /tcp` | Auth, lobby e sala |
| `wss /match` | Partida dedicada e medição de rota |
| `wss /signal` | Sinalização P2P |

## 20. Arquivos analisados

| Arquivo | Função |
|---|---|
| `index.html` | Página, vídeo, atalhos e marketing |
| `smart-lifecycle.js`, `smart-sw.js` | Cache |
| `bundle/index-d6OKDaPV.js` | Cliente principal |
| `bundle/vendor-Cq3x9LmA.js` | Anti-cheat |
| `bundle/app-DYrlsmzY.js` | Módulo do jogo, analisado só por busca |
| `bundle/session-CEPgVFbe.js` | P2P |
| `bundle/r159r5-public-transport.js`, `-worker.js` | Rede da partida dedicada |
| `bundle/worker-tMyMYJIS.js` | Simulação P2P, analisada parcialmente |
| `bundle/vendor-rapier-D3Mqfikn.js` | Física, verificada só quanto ao WebAssembly |
| `api/pbweb-r107/bundle/r107-hybrid-runtime-r32.js` | Runtime da partida dedicada: transporte `/match` e validadores/stores de `position`, `vitals` e `bots`. **Não minificado** |

Os nomes contêm hashes de build e mudam a cada versão.

## 21. O que falta verificar

### Confirmado em teste ao vivo (23/12/2026)

Uma conexão de leitura, sem conta, reproduzindo o handshake descrito nas seções 6 a 8, validou parte do protocolo contra o servidor real:

- O servidor abre a conexão enviando `BASE_CONNECT_ACK` (2306); a seed e o ID da sessão são extraídos nas posições descritas na seção 6 (exemplo de resposta: `sessionId=5`, `seed=9386`).
- Enviar `BASE_KEEP_ALIVE_REQ` (2309) como primeiro pacote é aceito (satisfaz a checagem de primeiro pacote do servidor).
- `BASE_GAME_SERVER_STATE_REQ` (2399) é **respondido sem login**, devolvendo `BASE_GAME_SERVER_STATE_ACK` (2400).
- O formato do frame cliente->servidor (cabeçalho com `0x8000`, byte final `0x00`), a cifra CMess modo 1 e o avanço da seed funcionam: o servidor aceitou os pacotes e respondeu.
- O corpo do 2400 segue a ordem da seção 8: por servidor, `estado` (u32), dois blocos de endereço, `porta` (u16), `tipo` (u8), `lotação máxima` (u16) e `jogadores`.

Leitura obtida (apenas lotação, uma conexão, equivalente a uma atualização do lobby): quatro entradas, com o índice 0 como nó de auth/lobby (não listado na interface, que filtra `índice > 0`) e três servidores de jogo (tipos 3 e 5). Os endereços vêm como `127.0.0.1` porque são os binds internos atrás da Cloudflare; o IP de origem continua oculto.

### Confirmado por análise estática dos bundles (23/12/2026)

- **Destinos do `/tcp`:** `auth` para autenticação e lista de servidores; `game1`/`game2`/`game3` para os servidores de jogo, derivados da porta na lista (`porta − 39190`). Confere com as portas vistas na leitura (39191/39192/39193). Detalhe na seção 6.
- **Lista de servidores sem login:** `getServers()` envia o `BASE_GAME_SERVER_STATE_REQ` pela conexão de autenticação (`target=auth`), que é justamente a usada na leitura ao vivo.
- **ICE e relay:** a lista de ICE vem do campo `ice` do `ready`; o STUN padrão de reserva é o do Google; o TURN é fornecido pelo servidor (Cloudflare, `CF_TURN_*`); política `all` ou `relay` (seção 11).
- **`pb.session`:** lida por `ig()` e apagada por `rg()`; a gravação não está em nenhum bundle analisado (seção 14).
- **Opcodes de loja, inventário, clã e pedidos:** extraídos dos *enums* do bundle e listados na seção 18.

### Ainda não verificado

- Tráfego real de **login, lobby e partida** (o teste cobriu só o handshake, o keep-alive e a lista de servidores, sem conta).
- Formato interno das ações de movimento e tiro.
- Critério do servidor para escolher entre partida dedicada e P2P (o cliente só reage ao ticket que chega).
- Critérios de punição do anti-cheat (decididos no servidor).
- O trecho exato onde `pb.session` é gravada (fora dos bundles analisados).
