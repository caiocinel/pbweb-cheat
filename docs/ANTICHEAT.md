# Como funciona o anti-cheat do nosso projeto pbweb

Detalhamento do anti-cheat do cliente web, arquivo `/bundle/vendor-Cq3x9LmA.js`. Expande as seções 15 e 16 de [PBWEB-FUNCIONAMENTO.md](PBWEB-FUNCIONAMENTO.md).

**Data:** 23/12/2026. Documento de referência do nosso anti-cheat: descreve como cada parte da proteção opera e quais técnicas um atacante usaria para tentar burlá-la. Os nomes de funções, flags e sinais citados ao longo do texto são os símbolos do build ofuscado que publicamos, para referência cruzada com o código.

## 1. Visão geral

O arquivo tem nome de biblioteca ("vendor"), mas é o anti-cheat. Carrega com `defer` no `<head>` e roda antes do jogo.

Princípio central: **a detecção é client-side, a decisão é server-side.** O script observa o navegador, acumula "sinais" e os envia cifrados para `POST /api/lobby/presence`. Quem decide punir é o servidor, que responde com um **veredito** e um **token rotativo**. Por isso silenciar o script localmente não basta: o servidor espera um fluxo contínuo e válido de telemetria (seções 8 e 9).

## 2. Inicialização e ofuscação

### Tabela de strings

Todos os textos sensíveis ficam num blob codificado e são expandidos na carga por um gerador **xorshift de 16 bits** (estado inicial `4207651697`; passos `^= <<13`, `^= >>>17`, `^= <<5`). Cada trinca de caracteres (alfabeto próprio de 64 símbolos) vira um valor de 16 bits; o primeiro valor é o tamanho da string, seguido pelos caracteres. Resultado: um vetor de ~580 strings. Uma segunda tabela monta 18 expressões regulares a partir de pares `[índice do padrão, índice das flags]`.

### Marcador `__rt` (antifraude de carga)

- Calcula um valor `"<build>.<hash>"`, onde build = `39506` e o hash é um **FNV-1a de 32 bits** (`*= 16777619`, com shift extra) sobre a string do build.
- Lê `window.__rt`:
  - Se já for igual ao valor calculado → o script já rodou; retorna (evita execução dupla).
  - Se existir com valor diferente → levanta a flag que depois emite o sinal **`vigia_pre`** ("marcador ja existia"): algo tentou se passar pelo anti-cheat antes dele carregar.
- Em seguida trava `window.__rt` com `defineProperty({configurable:false})`.
- Guarda uma referência limpa de `window.fetch` para usar depois (resistência a *hook* de `fetch`).

## 3. Honeypot `__pbChars`

Instala uma propriedade-isca `window.__pbChars`:

- Se já existir um descritor → emite **`hp_pre`** (alguém a definiu antes).
- Senão, define getter/setter-armadilha: ler `__pbChars` emite **`hp_chars`/"acesso"** e devolve uma função que, ao ser chamada, emite **`hp_chars`/"chamada"** e retorna `[]`; escrever emite **`hp_set`/"escrita"**; erro emite **`hp_err`**.

É um alvo plausível para um cheat que procure a lista de personagens/jogadores. Qualquer toque nela é denunciado: um atacante que leia `__pbChars` para extrair dados dos jogadores se expõe de imediato (sinais `hp_chars`/`hp_set`).

## 4. Detecção de adulteração de funções (*hooks*)

O núcleo da proteção. Para decidir se uma função nativa foi trocada:

- **Teste `[native code]`:** obtém um `Function.prototype.toString` **limpo** de um `<iframe>` oculto recém-criado (assim um `toString` adulterado na janela principal não engana o teste), aplica na função e confere a regex `\{\s*\[native code\]\s*\}\s*$` e a ausência de `prototype` próprio. Se não parecer nativa → considerada adulterada.
- **Teste de `Proxy`:** chama a função sobre um objeto sem protótipo e inspeciona a pilha do erro; um quadro extra (regex `:\d+:\d+\)?$`) revela um wrapper/`Proxy`. Marca como `(proxy)`.

Com isso, varre os protótipos e emite um sinal por categoria adulterada:

| Sinal | Alvos verificados |
|---|---|
| `net_hook` | `fetch` |
| `gl_hook` | `WebGL(2)RenderingContext`: `drawElements/Arrays(Instanced)`, `drawRangeElements`, `shaderSource`, `compileShader`, `linkProgram`, `useProgram`, `uniform*`, `depthFunc/Mask`, `enable/disable`, `bufferData/SubData`, `colorMask`, `blendFunc` |
| `gl_draw_hook` | correlação: funções `draw*` do WebGL adulteradas junto de outros hooks de GL |
| `gl_depth_hook` | `depthFunc/Mask`, `shaderSource`, `useProgram`, `disable` num contexto de teste |
| `ws_hook` | `WebSocket.prototype.send/close` e `MessageEvent.prototype.data` |
| `app_cheat` | correlação: `ws_hook` presente no contexto do app ("marca+") |
| `col_hook` | `Set`/`Map` (`add/delete/has/forEach/values`, `set/get`) |
| `arr_hook` | `Array` (`push/forEach/map/filter/splice`) |
| `fn_hook` | `Function.prototype` (`call/apply/bind/toString`) |
| `obj_hook` | `Object` (`defineProperty/defineProperties/getOwnPropertyDescriptor/freeze`) |
| `time_hook` | `performance.now`, `Date.now`, `requestAnimationFrame`, `setTimeout`, `setInterval` |
| `input_hook` | `MouseEvent` (`movementX/Y`, `clientX/Y`) |
| `ev_hook` | `EventTarget` (`addEventListener/dispatchEvent`) |
| `dom_hook` | `Element.attachShadow` |

A correlação é intencional: ler o jogo (`ws_hook`/`net_hook`) **e** desenhar sobre ele (`gl_draw_hook`/`gl_hook`) ao mesmo tempo é o padrão típico de ESP, e sobe a confiança da detecção.

## 5. Armadilhas em `Object.prototype`

Além dos hooks, há sinais `objproto_trap`, `objproto_extra` e `game_trap`: propriedades-armadilha e verificação de poluição de `Object.prototype` (técnica comum de cheats que injetam getters globais). Qualquer propriedade inesperada acrescentada ali é denunciada.

## 6. Ambiente de automação e scripts externos

Checado na carga e a cada 60 s:

| Sinal | Condição |
|---|---|
| `webdriver` | `navigator.webdriver === true` |
| `electron` | `navigator.userAgent` casa com `Electron/` |
| `node_api` | existe `window.process.versions` ou `window.require` |
| `script_externo` | algum `<script src>` fora das origens permitidas |

Origens de script permitidas (regex): `https://pbweb.app/` e os domínios de marketing/infra `tiktok.com`, `tiktokcdn.com`, `googletagmanager.com`, `google-analytics.com`, `facebook.net`, `cloudflareinsights.com`, `challenges.cloudflare.com`. Qualquer outro `src` é reportado (truncado em 90 caracteres).

> **Vetor de ataque (overlay/ESP):** um atacante que injete um overlay via userscript carregado como `<script src>` externo é pego aqui por `script_externo`. Se ele usar código inline ou `blob`, pode não aparecer em `document.scripts` e escapar *desta* checagem — mas o **desenho** do overlay sobre o jogo continua sendo detectado pela seção 7 (`esp_canvas`/`cheat_dom`), e ler o estado do jogo pela memória ainda deixa rastro se tocar nos alvos monitorados (seções 3 a 5).

## 7. DOM: overlays e menus

- **Overlays/ESP:** varre até 4000 nós de `canvas, body > *, html > *, [id], [class]`, ignora o canvas do jogo, monta `id + classe` e compara com uma lista de **palavras-chave de cheat guardadas como hash** (não em texto). Casando: se for `CANVAS` → **`esp_canvas`**; senão → **`cheat_dom`**. Há ainda `overlay_canvas`/`camada_canvas` para camadas sobre o jogo. No build de 25/12/2026 a lista tem 13 termos (5, 6, 8, 9 e 10 caracteres); os identificáveis por força bruta/dicionário são `cheat`, `chams`, `esp2d`, `espcanvas`, `esp_canvas`, `aimbot`, `wallhack`, `wall_hack`, `silentaim`, `silent_aim` e `triggerbot` (1 termo de 8 e 2 de 10 não foram invertidos; o build anterior tinha 12, sem o 10º termo extra).
- **Menus de trapaça:** procura `input[type=checkbox]`, `[role=switch]`, `[aria-checked]`, `[aria-pressed]`, ou pequenos elementos arredondados tipo *toggle* (16–80 px de largura, 8–40 px de altura, `border-radius ≥ 4`). Emite `menu_cheat`/`menu_suspeito`. Percorre também **Shadow DOM** (via `TreeWalker` e `attachShadow`).
- **`MutationObserver`** em `body`/`documentElement`: qualquer nó adicionado agenda uma nova varredura em 300 ms (detecção em tempo real).

## 8. Telemetria — `POST /api/lobby/presence`

A cada envio o anti-cheat monta um **objeto de evento** (o "heartbeat", função `wILuFajK42`) e o entrega ao **envelope** (`VqbYJ3kWZ`), que acrescenta os campos de sessão, serializa, preenche, cifra e faz o `POST`.

### Cadência (quando o heartbeat dispara)

| Gatilho | Quando | Código |
|---|---|---|
| Primeiro envio | 15 s após a página carregar | `setTimeout(wILuFajK42, 15000)` |
| Recorrente | período **fixo** entre **60 s e 68 s**, sorteado **uma única vez** por sessão | `setInterval(wILuFajK42, 60000 + Math.floor(Math.random()*8000))` |
| Avulso pós-login | ~1,2 s depois de processar a resposta de `/api/login` com sucesso | `setTimeout(wILuFajK42, 1200)` |

Observações:
- O jitter (0–7999 ms) é calculado no momento em que o `setInterval` é criado, portanto **não** varia a cada batida — cada sessão tem um intervalo constante dentro da faixa [60 s, 68 s).
- O heartbeat **sai sem enviar** se a sessão já foi marcada como banida (flag `U3XaDMfY`).
- Um contador local (`BxLtOmRWnA`) incrementa a cada envio e vai dentro do próprio evento (campo `dt.hb`).

### O evento de heartbeat (o que `wILuFajK42` monta)

Antes de passar pelo envelope, o objeto de evento tem:

| Campo | Conteúdo |
|---|---|
| `ev` | `"ac"` (tipo do evento) |
| `nk` | identificador do jogador: `p:<playerId>` (se numérico/validado) ou o nickname (até 32 ch) |
| `fp` | fingerprint reduzido (ver seção 12) |
| `core` | sub-fingerprint |
| `sg` | `"hb"` (o sinal deste envio é "heartbeat") |
| `dt.hb` | string `"<contador>\|<visibilidade>\|<chaves de sinais>\|<__pbwVc>"`: contador de batidas, `v`/`h` conforme `document.visibilityState`, até 12 chaves dos sinais acumulados, e o valor do desafio `__pbwVc` (até 12 ch) — ver seção 15.5 do doc principal |
| `im` | `1` se o ambiente parece mobile, senão `0` |

### Montagem do envelope (campos de sessão)

Sobre esse objeto de evento o envelope (`VqbYJ3kWZ`) acrescenta:

| Campo | Conteúdo |
|---|---|
| `v` | versão do formato (2) |
| `av` | `4` |
| `b` | build (`39506`) |
| `sid` | id da sessão da página (8 bytes aleatórios em hex) |
| `bid` | `pbweb.mac` (identificador do navegador) |
| `tk` | último token recebido do servidor |
| `sq` | contador incremental **próprio do envelope** (`++`), anti-replay — distinto do contador de batidas em `dt.hb` |

O JSON é gerado por um **serializador próprio** (não usa `JSON.stringify`, que poderia estar adulterado). Depois recebe **preenchimento**: o tamanho de preenchimento é `384 − ((tamanho + 7) mod 384)` e esses bytes entram num campo `"z"` (caracteres aleatórios) inserido antes do `}` final, fazendo o total virar múltiplo de 384 e escondendo o tamanho real.

> O mesmo envelope `VqbYJ3kWZ` é usado por todos os eventos de telemetria (não só o heartbeat); o que muda entre eles é o objeto de evento (`ev`/`sg`/`dt`).

### Formato na rede

```text
base64url( [build u16] [nonce 8 bytes] [JSON cifrado] [checksum 4 bytes] )
```

- **Cifra:** RC4 com a chave `[30,32,255,217,210,187,239,5,18,127,238,161,51,211,198,1]` (16 bytes fixos) **concatenada ao nonce** de 8 bytes; descarta os **256 primeiros bytes** do keystream antes de cifrar (RC4-drop256).
- **Checksum:** FNV-1a de 32 bits sobre (chave+nonce ++ texto), 4 bytes big-endian.
- **nonce:** 8 bytes de `crypto.getRandomValues` (reserva: `Math.random`).

### Envio

`POST` com `Content-Type: text/plain`, `keepalive:true`, `credentials:"omit"` (sem cookies). O envio é feito pelo **`fetch` de um `<iframe>` oculto** — se o `fetch` da página estiver adulterado, a telemetria escapa do hook (com reserva no `fetch` original guardado na carga).

### `X-Client-Tag` no login

O anti-cheat também embrulha o `fetch` para, em `POST /api/login`, injetar o cabeçalho `X-Client-Tag` (identificador de sessão da página + horário, cifrados) — amarrando o login à instância do anti-cheat.

## 9. Resposta do servidor e reação

A resposta vem no **mesmo formato cifrado**. Decifrada, é uma string separada por `|`:

- campo `[0]` = **veredito** (`"1"` = trapaça);
- campo `[1]` = **novo token**, guardado para o próximo envio (`tk`).

Reações (build até 24/12/2026, `vendor-Cq3x9LmA.js` 82.878 bytes, sha256 `0c26f988…`):

- **Veredito `1`:** mostra o banner *"PB WEB: programa de trapaça detectado. A sessão foi encerrada."* e, após 1,8 s, recarrega via `location.replace("/?r="+…)`.
- **Três heartbeats falhos** (sem resposta válida) com internet ativa: mostra *"seu navegador está bloqueando a proteção do jogo… senão você será desconectado das partidas."* e o jogador é tirado das partidas.

Reações (build de 25/12/2026, `vendor-Cq3x9LmA.js` 77.467 bytes, sha256 `2ae2aa5b…`):

- **Veredito `1`:** o cliente **não mostra mais o banner local nem faz `location.replace`**; o veredito só é repassado ao callback e quem encerra é o servidor (o app/guarda de recarga continua tratando qualquer reload).
- **Três heartbeats falhos** com internet ativa: mostra a faixa *"PB WEB: sua conexão com o servidor está instável. Desative bloqueadores e extensões para pbweb.app e recarregue a página (Ctrl+F5)."* (sem a menção a desconexão).

### Acoplamento ao servidor

O que impede "desligar no cliente":

1. **Token rotativo (`tk`):** cada resposta traz um token novo que precisa voltar no próximo envio; parar ou repetir fica evidente para o servidor.
2. **Contador (`sq`):** incremental, contra replay.
3. **Valor do pacote `62019`:** a conexão `/tcp` entrega um valor que é repassado ao anti-cheat e ao heartbeat (ver seção 15.5 do doc principal) — um desafio emitido pelo servidor.
4. **Heartbeat contínuo:** a ausência dele já dispara desconexão.

Para um atacante fingir "tudo limpo" ele teria de forjar continuamente esse pacote cifrado com o nonce, o token, o `sq` e o valor do `62019` corretos — ou seja, reimplementar toda a telemetria e manter o acoplamento com o servidor a cada batida. É justamente esse acoplamento (e não a cifra, cuja chave está no próprio script) que torna a emulação cara: qualquer falha na sequência de tokens ou no desafio `62019` é visível do lado do servidor.

## 10. Agenda de verificações

| Rotina | Quando |
|---|---|
| Varredura de hooks, overlays, menus (`JpXphVshmq`) | aos 1,5 s, depois a cada 8 s |
| `webdriver` / Electron / Node / scripts externos | na carga e a cada 60 s |
| Heartbeat (telemetria) | aos 15 s; depois a cada 60–68 s (período fixo sorteado uma vez por sessão); + um envio avulso ~1,2 s após o login — detalhes na seção 8 |
| Mudanças no DOM | tempo real (`MutationObserver`, com *debounce* de 300 ms) |

Cada sinal é reenviado no máximo a cada ~5 minutos.

## 11. Fingerprint (`fp` e `core`)

Combina características do navegador para reconhecer a mesma máquina sem cookies; o resultado é cacheado em `sessionStorage` sob `pb.ui.c` (versão 3). Dois resumos são gerados: `fp` (completo) e `core` (subconjunto mais estável). O digest usa `crypto.subtle` SHA-256, com reserva num hash não-criptográfico de 128 bits.

| Grupo | Dados |
|---|---|
| Canvas | textos/emojis desenhados (`PBWEB fp …`), `toDataURL` |
| WebGL | `UNMASKED_VENDOR/RENDERER_WEBGL`, extensões, limites `MAX_*` |
| Áudio | `OfflineAudioContext` + `DynamicsCompressor`/`Oscillator`, buffer renderizado |
| Fontes | 45 fontes medidas por largura de texto |
| Hardware | `hardwareConcurrency`, `deviceMemory`, `maxTouchPoints`, `colorDepth`, `devicePixelRatio` |
| Sistema | `platform`, `userAgentData` (arquitetura, bitness, versão), idiomas, fuso (`Intl`) |
| Preferências | `matchMedia`: tema escuro, contraste/`forced-colors`, `prefers-reduced-motion`, `color-gamut`, `dynamic-range`, `pointer`/`hover` |

## 12. Catálogo de sinais

| Sinal | Significado |
|---|---|
| `ok` / `inicio` | marca de início (não é trapaça) |
| `vigia_pre` | `__rt` já existia antes do anti-cheat |
| `hp_pre` / `hp_chars` / `hp_set` / `hp_err` | honeypot `__pbChars` (pré-existente / leitura+chamada / escrita / erro) |
| `net_hook` | `fetch` adulterado |
| `gl_hook` / `gl_draw_hook` / `gl_depth_hook` | funções WebGL adulteradas |
| `ws_hook` / `app_cheat` | `WebSocket`/`MessageEvent` adulterado (e correlação com o app) |
| `col_hook` / `arr_hook` / `fn_hook` / `obj_hook` | `Set`/`Map`, `Array`, `Function`, `Object` adulterados |
| `time_hook` | relógio/agendadores adulterados |
| `input_hook` / `ev_hook` / `dom_hook` | `MouseEvent`, `EventTarget`, `Element.attachShadow` adulterados |
| `objproto_trap` / `objproto_extra` / `game_trap` | poluição/armadilhas em `Object.prototype` |
| `menu_cheat` / `menu_suspeito` | menus típicos de trapaça (inclui Shadow DOM) |
| `overlay_canvas` / `esp_canvas` / `camada_canvas` / `cheat_dom` | camadas/elementos suspeitos sobre o jogo |
| `webdriver` / `electron` / `node_api` | ambiente automatizado |
| `script_externo` | script de origem não permitida |

## 13. Resumo client-side × server-side

- **Client-side (observável e, em tese, editável):** toda a lógica de detecção, o fingerprint e a cifra da telemetria.
- **Server-side (não editável no cliente):** a decisão de punir (veredito), a emissão do token rotativo e do desafio `62019`, e o controle de que o heartbeat chega contínuo e válido.

Em termos práticos: dá para ler e até desativar as checagens no navegador, mas o servidor percebe pela ausência/invalidez da telemetria e derruba ou bane. A proteção real contra manipulação do conteúdo não vem da cifra (que tem chave no próprio script) e sim do **TLS + acoplamento ao servidor**.

## 14. Atualização de 25/12/2026 (`vendor-Cq3x9LmA.js`, 77.467 bytes, sha256 `2ae2aa5b734ececa295b27854e93644e94b9941209a836708b8a3fb83a8da83b`)

- O arquivo mantém o mesmo caminho `/bundle/vendor-Cq3x9LmA.js`, mas o conteúdo mudou (antes: 82.878 bytes, sha256 `0c26f988a17212a67cca0823bfd00d82130775515612408c03045c105f741da5`). Durante a publicação o servidor serviu por instantes `567b1044…` (82.949 bytes); depois estabilizou em `2ae2aa5b…`.
- Foi **re-ofuscado** (novo array de strings, novos identificadores e novas constantes). Comparando o código decodificado, a lógica é a mesma: **os 38 sinais continuam iguais** (`net_hook`, `gl_hook`, `gl_draw_hook`, `gl_depth_hook`, `ws_hook`, `ws_ctor`, `fn_hook`, `arr_hook`, `col_hook`, `obj_hook`, `ev_hook`, `input_hook`, `dom_hook`, `json_hook`, `ctx_hook`, `prototype`, `objproto_trap`, `objproto_extra`, `game_trap`, `menu_cheat`, `menu_suspeito`, `overlay_canvas`, `esp_canvas`, `camada_canvas`, `camada_extra`, `cheat_dom`, `webdriver`, `electron`, `node_api`, `script_externo`, `hp_pre`, `hp_chars`, `hp_set`, `hp_err`, `time_hook`, `vigia_pre`, `app_cheat`, `ok`).
- Mudaram as sementes/chaves (`b`, `k`, `av`=4) e a tabela de hashes das palavras-chave (por causa da semente nova), mantendo os mesmos tamanhos de lista; só a lista de `id`/`class` do DOM ganhou 1 termo de 10 caracteres (12 → 13).
- **Removido** o banner local de veredito `1` e o `location.replace("/?r=…")`; **trocada** a mensagem de 3 falhas de heartbeat (seção 9).
- `index-*.js` (novo 839.778 bytes; antes 823.906) e `main-*.js` (novo 760.290 bytes; antes 718.278) também mudaram (detalhes em `ESP-ANALISE-E-IMPLEMENTACAO.md` §8.19). Nenhuma função usada pelos hooks do cliente mudou de corpo.
- O collector/telemetria continua sendo `POST /api/lobby/presence` com `X-Client-Tag` no login; a cifra e o envelope não mudaram de formato.
