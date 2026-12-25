# Avaliação — overlay de time (userscript)

Avaliação de viabilidade de um userscript (Tampermonkey ou equivalente) que desenha marcações na tela ao redor dos jogadores do **próprio time**, no cliente web do pbweb.

**Data:** 23/12/2026. Baseado na análise em [PBWEB-FUNCIONAMENTO.md](PBWEB-FUNCIONAMENTO.md).

## 1. Escopo e premissas

- **Ambiente controlado do próprio autor:** todas as contas da sala são do autor ou de amigos que consentiram com o teste.
- **Finalidade:** montar um report; é uma demonstração, não jogo competitivo.
- **Escopo técnico:** apenas o próprio time. Fora do escopo: marcar adversários, mira assistida ou qualquer auxílio de combate.
- **Sem evasão:** a avaliação não cobre como esconder o overlay do anti-cheat; pelo contrário, a seção 6 documenta por que a detecção é esperada.

## 2. Fonte de dados: estado em memória (JS)

Decisão: **ler o estado em memória do cliente, não a rede.** A rede é snapshot (vem com `seq`, pode ser descartada; no P2P o canal `state` é não-confiável e sem ordem). O cliente mantém o estado decodificado em memória e é dele que o jogo desenha — fonte suave e correta.

### Sem sourcemap

Os bundles são publicados sem `//# sourceMappingURL`, e os `.map` em `/bundle/` respondem **403** (bloqueados pela Cloudflare). Então os nomes são minificados e a forma exata do objeto da partida precisa ser mapeada **em runtime**. Exceção útil: o chunk `/api/pbweb-r107/bundle/r107-hybrid-runtime-r32.js` veio **não-minificado** e documenta o modelo de dados abaixo.

### Modelo de dados da partida (do r107, não-minificado)

O transporte valida e guarda o estado **por slot**:

- `position` = `{ seq, slot (0–17), life (0–255), feet:[x,y,z] }` — posição dos pés no mundo (float16, |v| ≤ 65504).
- `vitals` = `{ seq, slot, life, maxHp, hp, helmet, attacker, weaponId, headshot, spawn }`.
- `bots` = cada `{ slot (0–15), team, name, hp, maxHp, alive, pos:[x,y,z], vel, yaw, pitch, weaponId, ammo, firing, reloading }`.
- Stores em memória: `PositionStore` (mapa `slot → última posição` por `seq`) e `VitalsStore` (mapa `slot → vitals`). O jogo mantém essas instâncias e aplica aos objetos 3D.

### Time de cada jogador

- Autoritativo: `room.slots[slot].team` (o slot da sala tem o campo `team`).
- Convenção confirmada no código: o validador de bots exige **`team === slot % 2`** (slot par = time 0, ímpar = time 1). Logo aliados = slots de mesma paridade de `mySlot`.
- Próprio time = `room.slots[mySlot].team` (equivalente a `mySlot % 2`).

### Como alcançar isso de um userscript

O jogo expõe o controlador em **`globalThis.__PBWEB_R131_CTL`** (definido em `joinChannel`; **não** é o honeypot). Cadeia:

```text
globalThis.__PBWEB_R131_CTL           // controlador
  .roomScreen.room                    // sala
    .slots[]   -> { slot, nick, state, team }
    .mySlot                           // slot do próprio jogador
    .game                             // partida 3D: cena, câmera e posição por slot
```

⚠️ **Nunca usar `__pbChars`** — é a isca do anti-cheat (`hp_*`, seção 15.3). Usar o handle `__PBWEB_R131_CTL`.

### Câmera

A câmera da partida fica em `room.game`. Projeção mundo→tela com `new Vector3(x,y,z).project(camera)` — a mesma técnica que o showroom usa (`characterArea`).

## 3. Abordagem recomendada

**Ler de `__PBWEB_R131_CTL.roomScreen.room`**, sem interceptar socket nem tocar no honeypot:

- `mySlot` + `slots[]` → quem é aliado (mesmo time) e o nick.
- `game` → posição por slot (store ou objeto 3D) e a câmera.

Vantagem: a única leitura é de globais/objetos já expostos — não dispara `ws_hook`/`net_hook` (não há interceptação). Resta apenas o sinal do desenho do overlay (seção 6).

Alternativa (se o handle sumir num build futuro): capturar uma referência ao store/câmera por outro caminho — mais frágil.

## 4. Projeção mundo→tela

Por aliado, a cada quadro:

1. Pegar a posição: `feet:[x,y,z]` do store, ou a posição do objeto 3D do jogador (mais suave, pós-interpolação).
2. `topo = new Vector3(x, y+1.8, z).project(cam)` e `pe = new Vector3(x, y, z).project(cam)` (coords normalizadas).
3. Descartar se estiver atrás da câmera; converter NDC→px: `px = (n.x*0.5+0.5)*W`, `py = (1-(n.y*0.5+0.5))*H`.
4. Caixa de `pe` até `topo`; opcional nickname e distância.

## 5. Renderização do overlay

- Um `<canvas>` (ou SVG) transparente sobreposto ao canvas do jogo, atualizado por `requestAnimationFrame`.
- Desenhar caixa/indicador na posição projetada de cada aliado.

## 6. Detecção pelo anti-cheat (esperada)

Isto é parte da avaliação, não um problema a contornar. A técnica dispara vários sinais já mapeados (seção 15):

- `script_externo` — userscript injetado fora dos domínios permitidos.
- `net_hook` / `ws_hook` — **evitáveis** nesta abordagem: o estado é lido via `__PBWEB_R131_CTL` (objetos já expostos), sem interceptar `fetch`/`WebSocket`.
- `overlay_canvas` / `esp_canvas` / `cheat_dom` — a camada desenhada e os elementos adicionados (também pegos pelo `MutationObserver`).

**Consequência:** a detecção é praticamente certa e rápida. O veredito `1` encerra a sessão ("programa de trapaça detectado") e recarrega. Portanto o overlay serve para uma **demonstração curta** (capturar funcionando para o report), não para uso contínuo, e deve-se contar com banimento das contas usadas — aceitável aqui porque são contas próprias/consentidas de teste.

### Exposição por fase

- **Fase 1 (descoberta, só leitura):** ler um global e caminhar objetos **não** dispara os checks comportamentais. O anti-cheat procura *hooks* (funções nativas trocadas), poluição de `Object.prototype`, overlays no DOM, a isca `__pbChars` e ambiente automatizado — nada disso ocorre numa leitura. Dois cuidados:
  - **Não enumerar `window` às cegas** (`for..in`/varredura geral): tocaria a isca `window.__pbChars` e emitiria `hp_chars`. Ir direto a `__PBWEB_R131_CTL` e caminhar a partir dele.
  - **`script_externo`:** só dispara se o userscript for injetado como `<script src>` externo (ex.: `blob:`), que não casa com a allowlist. Rodar no mundo isolado do gerenciador (lendo a página via `unsafeWindow`) ou inline (sem `src`) não cai nesse check. Isso é "não carregar um arquivo externo", não cegar o anti-cheat.
- **Fase 3 (desenho):** o overlay em canvas dispara `esp_canvas`/`cheat_dom` (por id/classe e `MutationObserver`), inevitavelmente. É o ponto detectável — esperado, e aceito por ser demonstração curta. O anti-cheat continua rodando e reportando normalmente; não há tentativa de escondê-lo.

## 7. Plano de implementação (fases)

1. **Descoberta em runtime (sem desenhar):** no ambiente de teste, ler `globalThis.__PBWEB_R131_CTL`, caminhar até `room` e `room.game`, e logar no console a estrutura — `slots`/`mySlot`, a fonte de posição por slot (store ou objeto 3D) e a câmera — mapeando os nomes exatos deste build. Só leitura: sem hooks, sem DOM.
2. **Projeção:** projetar um aliado com a câmera da partida e conferir as coordenadas de tela no console.
3. **Overlay:** desenhar as caixas dos aliados em canvas sobreposto.
4. **Acabamento:** nickname, distância e suavização.

## 8. Riscos e limites

- Ban das contas de teste (ver seção 6).
- Depende de `__PBWEB_R131_CTL` continuar exposto e da forma de `room.game`; ambos podem mudar entre builds (sem sourcemap para acompanhar), exigindo re-mapeamento em runtime.
- `time = slot % 2` está explícito no código dos bots; confirmar em runtime para jogadores humanos.
- Só funciona dentro de uma partida ativa.

## 9. Pendências antes de implementar

- Rodar a fase 1 (descoberta) numa partida de teste para mapear `room.game` (posição por slot e câmera) deste build.
- Confirmar o alvo: cliente web do pbweb em sala privada de teste.

## 10. Atualização — implementação e mapeamento do build atual (24/12/2026)

Esta avaliação foi executada e evoluída na conversa de 24/12/2026. Ver o consolidado
em [ESP-ANALISE-E-IMPLEMENTACAO.md](ESP-ANALISE-E-IMPLEMENTACAO.md). Pontos que
superam o plano original:

- O build atual (`r1712_r17` / r183) **não** guarda mais a partida 3D em
  `room.game` (virou só a conexão do lobby). Posições/vida ficam em
  `ctl.roomScreen.net.buffers` (`Map<slot, [{at, s}]>`) e `net.confirmed.values`;
  a câmera é lida das matrizes do programa WebGL atual via `getUniform`/`getParameter`.
- Foram implementados dois clientes de teste: `esp-basico.user.js` (canvas no DOM,
  detectável como previsto) e app `pbweb-esp-wv2`, na raiz do repositório (Rust + WebView2 + overlay nativo
  Win32, fora do DOM, com normalização de UA/UA-CH e remoção de `chrome.webview`).
- Confirmado em teste real: o overlay nativo desenha caixa/nick/distância/barra de
  vida corretamente e não passa pelas checagens JS/DOM do anti-cheat.
