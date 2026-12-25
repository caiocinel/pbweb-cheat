// ==UserScript==
// @name         pbweb - ESP basico (teste de anti-cheat)
// @namespace    pbweb.teste
// @version      0.1.0
// @description  ESP basico para sala de teste controlada do pbweb: le __PBWEB_R131_CTL e desenha caixas/nick/distancia em canvas sobreposto.
// @match        https://pbweb.app/*
// @run-at       document-idle
// @grant        unsafeWindow
// @noframes
// ==/UserScript==

/*
 * ESP basico - cliente web do pbweb (build de referencia r131)
 * =============================================================
 * Baseado em docs/ANTICHEAT.md e docs/OVERLAY-TIME-AVALIACAO.md.
 *
 * O que este script FAZ:
 *   - Le o estado da partida por globalThis.__PBWEB_R131_CTL -> roomScreen.room
 *     (objetos ja expostos pelo jogo). Nenhum hook em fetch/WebSocket/WebGL
 *     nem em prototipos nativos; nenhuma poluicao de Object.prototype.
 *   - Nunca le __pbChars (isca do anti-cheat -> hp_*), nem enumera window.
 *   - Desenha caixas, nick e distancia num <canvas> fixo por cima do jogo.
 *
 * Sinais esperados do anti-cheat (docs/ANTICHEAT.md), para o teste:
 *   - ESPERADOS: esp_canvas / overlay_canvas (canvas adicionado ao DOM) e,
 *     possivelmente, cheat_dom/camada_canvas. O MutationObserver dispara a
 *     varredura em ~300 ms.
 *   - EVITADOS: net_hook, ws_hook, gl_*_hook, fn_hook, obj_hook, arr_hook,
 *     col_hook, time_hook, objproto_*, game_trap, hp_*.
 *   - Se carregado como <script src> externo (ex.: blob:), soma script_externo.
 *     No mundo isolado do gerenciador de userscripts isso normalmente nao ocorre.
 *   - A decisao e do servidor: espere o veredito 1 e o reload em ~1,8 s.
 *
 * Escopo: ambiente controlado (contas proprias/consentidas). Nao ha evasao.
 */

(function () {
  'use strict';

  // ---------------------------------------------------------------------------
  // Configuracao
  // ---------------------------------------------------------------------------
  const CFG = {
    alturaAlvo: 1.8,         // altura (m) do topo da caixa em relacao aos pes
    somenteAliados: false,   // true = so mesmo time (escopo do docs/OVERLAY-TIME-AVALIACAO.md)
    mostrarNick: true,
    mostrarDistancia: true,
    corAliado: '#3ee07a',
    corInimigo: '#ff5b6b',
    corTexto: '#ffffff',
    corContorno: 'rgba(0,0,0,0.85)',
    logDescoberta: true,     // loga a estrutura de room/game uma vez (fase 1)
  };

  // No Tampermonkey o sandbox tem seu proprio window; unsafeWindow e o da pagina.
  const PAGINA = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;

  const CHAVES_POS = [
    'positionStore', 'positions', 'posStore', 'posicoes', 'feetStore',
    'players', 'jogadores', 'entities', 'entidades', 'units', 'actors',
    'bots', 'botStates', 'playerObjects',
  ];

  const CHAVES_CONTEINER = ['map', 'store', 'data', 'bySlot', 'slots', 'items'];

  // ---------------------------------------------------------------------------
  // Leitura do estado (somente leitura de objetos expostos pelo jogo)
  // ---------------------------------------------------------------------------
  function obterSala() {
    // Acesso direto ao handle exposto. NUNCA ler __pbChars.
    const ctl = PAGINA.__PBWEB_R131_CTL;
    if (!ctl) return null;
    const rs = ctl.roomScreen;
    return (rs && rs.room) || ctl.room || null;
  }

  function obterMeuSlot(room) {
    const ms = room && room.mySlot;
    if (Number.isFinite(ms)) return ms;
    if (ms && typeof ms === 'object' && Number.isFinite(ms.slot)) return ms.slot;
    return null;
  }

  function obterSlots(room) {
    const mapa = new Map();
    const slots = room && room.slots;
    if (!slots || typeof slots !== 'object') return mapa;

    if (Array.isArray(slots)) {
      slots.forEach((s, i) => {
        if (!s || typeof s !== 'object') return;
        const slot = Number.isFinite(s.slot) ? s.slot : i;
        mapa.set(slot, {
          slot,
          nick: s.nick != null ? s.nick : (s.name != null ? s.name : ''),
          team: s.team,
          state: s.state,
        });
      });
      return mapa;
    }

    for (const k of Object.getOwnPropertyNames(slots)) {
      let s;
      try { s = slots[k]; } catch (_) { continue; }
      if (!s || typeof s !== 'object') continue;
      const nk = Number(k);
      const slot = Number.isFinite(s.slot) ? s.slot : (Number.isFinite(nk) ? nk : null);
      if (slot == null) continue;
      mapa.set(slot, {
        slot,
        nick: s.nick != null ? s.nick : (s.name != null ? s.name : ''),
        team: s.team,
        state: s.state,
      });
    }
    return mapa;
  }

  function timeDoSlot(slots, slot) {
    if (slot == null) return null;
    const info = slots.get(slot);
    if (info && Number.isFinite(info.team)) return info.team;
    // Convencao confirmada no validador de bots: team === slot % 2.
    return slot % 2;
  }

  function acharCamera(game) {
    const vistos = new WeakSet();
    const nomes = ['camera', 'cam', 'viewCamera', 'cameraObj', 'activeCamera'];
    const cont = ['game', 'world', 'view', 'renderer', 'render', 'three', 'engine', 'scene', 'ctx', 'context'];

    const buscar = (obj, prof) => {
      if (!obj || typeof obj !== 'object' || vistos.has(obj) || prof < 0) return null;
      vistos.add(obj);
      if (obj.isCamera === true || (obj.projectionMatrix && obj.matrixWorldInverse)) return obj;

      for (const k of nomes) {
        let v;
        try { v = obj[k]; } catch (_) { continue; }
        if (v && typeof v === 'object') {
          const r = buscar(v, prof - 1);
          if (r) return r;
        }
      }
      for (const k of cont) {
        let v;
        try { v = obj[k]; } catch (_) { continue; }
        if (v && typeof v === 'object') {
          const r = buscar(v, prof - 1);
          if (r) return r;
        }
      }
      return null;
    };

    return buscar(game, 3);
  }

  function extrairPonto(v) {
    if (!v || typeof v !== 'object') return null;
    if (Array.isArray(v)) {
      if (v.length >= 3 && Number.isFinite(v[0]) && Number.isFinite(v[1]) && Number.isFinite(v[2])) {
        return [v[0], v[1], v[2]];
      }
      return null;
    }
    if (Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.z)) {
      return [v.x, v.y, v.z];
    }
    return null;
  }

  function lerNo(v, slotChave) {
    if (!v || typeof v !== 'object' || Array.isArray(v)) return null;

    let slot = null;
    if (Number.isFinite(v.slot)) slot = v.slot;
    else if (Number.isFinite(v.playerSlot)) slot = v.playerSlot;
    else if (v.userData && Number.isFinite(v.userData.slot)) slot = v.userData.slot;
    else if (Number.isFinite(slotChave)) slot = slotChave;

    if (slot == null || slot < 0 || slot > 63) return null;

    // Formatos conhecidos: PositionStore.feet, bots.pos, objetos 3D.position.
    let xyz = null;
    for (const chave of ['feet', 'pos', 'position', 'p', 'coords', 'xyz']) {
      const p = extrairPonto(v[chave]);
      if (p) { xyz = p; break; }
    }

    if (!xyz) {
      for (const chave of ['mesh', 'object3D', 'objeto', 'root', 'group']) {
        const o = v[chave];
        if (!o || typeof o !== 'object') continue;
        if (typeof o.getWorldPosition === 'function' && o.position && typeof o.position.clone === 'function') {
          try {
            const alvo = o.position.clone();
            o.getWorldPosition(alvo);
            const p = extrairPonto(alvo);
            if (p) { xyz = p; break; }
          } catch (_) { /* ignora */ }
        }
        const p2 = extrairPonto(o.position);
        if (p2) { xyz = p2; break; }
      }
    }

    if (!xyz) return null;

    const hp = Number.isFinite(v.hp) ? v.hp : null;
    const maxHp = Number.isFinite(v.maxHp) ? v.maxHp : null;
    const alive = v.alive !== false && v.dead !== true && !(hp !== null && hp <= 0);

    return { slot, x: xyz[0], y: xyz[1], z: xyz[2], hp, maxHp, alive };
  }

  function coletarPosicoes(game) {
    const out = new Map();
    const vistos = new WeakSet();

    const registrar = (n) => {
      if (n && Number.isFinite(n.slot)) out.set(n.slot, n);
    };

    const lerColecao = (col, prof) => {
      if (!col || typeof col !== 'object' || prof < 0 || vistos.has(col)) return;
      vistos.add(col);

      if (col instanceof Map) {
        for (const [k, v] of col) {
          const n = lerNo(v, Number.isFinite(k) ? k : Number(k));
          if (n) registrar(n);
          else if (v && typeof v === 'object') lerColecao(v, prof - 1);
        }
        return;
      }

      if (Array.isArray(col)) {
        for (let i = 0; i < col.length; i++) {
          const v = col[i];
          if (!v || typeof v !== 'object') continue;
          const n = lerNo(v, Number.isFinite(v.slot) ? v.slot : i);
          if (n) registrar(n);
          else if (prof > 0) lerColecao(v, prof - 1);
        }
        return;
      }

      // Pode ser um no unico (ex.: store com campos diretos).
      const direto = lerNo(col, null);
      if (direto) { registrar(direto); return; }

      for (const k of Object.getOwnPropertyNames(col)) {
        if (k === 'length' || k === 'size') continue;
        let v;
        try { v = col[k]; } catch (_) { continue; }
        if (!v || typeof v !== 'object') continue;

        const nk = Number(k);
        const n = lerNo(v, Number.isFinite(nk) ? nk : null);
        if (n) { registrar(n); continue; }

        if (prof > 0 && (CHAVES_CONTEINER.includes(k) || v instanceof Map || Array.isArray(v))) {
          lerColecao(v, prof - 1);
        }
      }
    };

    const candidatos = new Set();
    for (const k of CHAVES_POS) {
      let v;
      try { v = game[k]; } catch (_) { continue; }
      if (v && typeof v === 'object') candidatos.add(v);
    }

    // Um nivel abaixo (ex.: game.world.positions / game.state.positionStore).
    for (const k of Object.getOwnPropertyNames(game)) {
      let o;
      try { o = game[k]; } catch (_) { continue; }
      if (!o || typeof o !== 'object' || o instanceof Map || Array.isArray(o)) continue;
      for (const kk of CHAVES_POS) {
        let v;
        try { v = o[kk]; } catch (_) { continue; }
        if (v && typeof v === 'object') candidatos.add(v);
      }
    }

    for (const c of candidatos) lerColecao(c, 2);
    return out;
  }

  function coletarVitais(game) {
    const out = new Map();
    const vistos = new WeakSet();

    const visitar = (col, prof) => {
      if (!col || typeof col !== 'object' || prof < 0 || vistos.has(col)) return;
      vistos.add(col);

      if (col instanceof Map) {
        for (const [k, v] of col) {
          const slot = Number.isFinite(k) ? k : Number(k);
          if (Number.isFinite(slot) && v && typeof v === 'object') {
            out.set(slot, { hp: v.hp, maxHp: v.maxHp, alive: v.alive });
          }
        }
        return;
      }

      if (Array.isArray(col)) {
        col.forEach((v, i) => {
          if (!v || typeof v !== 'object') return;
          const slot = Number.isFinite(v.slot) ? v.slot : i;
          out.set(slot, { hp: v.hp, maxHp: v.maxHp, alive: v.alive });
        });
        return;
      }

      const direto = Number.isFinite(col.slot) && ('hp' in col || 'alive' in col || 'life' in col);
      if (direto) {
        out.set(col.slot, { hp: col.hp, maxHp: col.maxHp, alive: col.alive });
        return;
      }

      for (const k of Object.getOwnPropertyNames(col)) {
        let v;
        try { v = col[k]; } catch (_) { continue; }
        if (!v || typeof v !== 'object') continue;
        const nk = Number(k);
        if (Number.isFinite(nk) && ('hp' in v || 'alive' in v || 'life' in v)) {
          out.set(nk, { hp: v.hp, maxHp: v.maxHp, alive: v.alive });
        } else if (prof > 0 && ['map', 'store', 'data', 'bySlot'].includes(k)) {
          visitar(v, prof - 1);
        }
      }
    };

    for (const c of ['vitalsStore', 'vitals', 'vida', 'health']) {
      let v;
      try { v = game[c]; } catch (_) { continue; }
      if (v && typeof v === 'object') visitar(v, 3);
    }
    return out;
  }

  function estaMorto(pos, vit) {
    if (pos && pos.alive === false) return true;
    if (vit) {
      if (vit.alive === false) return true;
      if (Number.isFinite(vit.hp) && vit.hp <= 0) return true;
    }
    return false;
  }

  // ---------------------------------------------------------------------------
  // Projecao mundo -> tela (mesma matematica de Vector3.project(camera))
  // ---------------------------------------------------------------------------
  function projetar(cam, x, y, z, rect) {
    const mw = cam.matrixWorldInverse;
    const pm = cam.projectionMatrix;
    if (!mw || !pm || !mw.elements || !pm.elements) return null;

    const e = mw.elements;
    const vx = e[0] * x + e[4] * y + e[8] * z + e[12];
    const vy = e[1] * x + e[5] * y + e[9] * z + e[13];
    const vz = e[2] * x + e[6] * y + e[10] * z + e[14];

    // Three.js: a camera olha para -Z; vz >= 0 esta atras dela.
    if (!(vz < 0)) return null;

    const p = pm.elements;
    const cx = p[0] * vx + p[4] * vy + p[8] * vz + p[12];
    const cy = p[1] * vx + p[5] * vy + p[9] * vz + p[13];
    const cw = p[3] * vx + p[7] * vy + p[11] * vz + p[15];
    if (!(cw > 1e-6)) return null;

    const nx = cx / cw;
    const ny = cy / cw;
    if (nx < -1.2 || nx > 1.2 || ny < -1.2 || ny > 1.2) return null;

    return {
      x: rect.left + (nx * 0.5 + 0.5) * rect.width,
      y: rect.top + (1 - (ny * 0.5 + 0.5)) * rect.height,
    };
  }

  // ---------------------------------------------------------------------------
  // Overlay em canvas
  // ---------------------------------------------------------------------------
  let overlay = null;
  let ctx = null;
  let largura = 0;
  let altura = 0;
  let dpr = 0;

  let canvasJogo = null;
  let ultimaBuscaCanvas = -1e9;

  function garantirOverlay() {
    if (overlay) return overlay;

    overlay = document.createElement('canvas');
    // Sem tentativa de esconder o id/classe: a deteccao pelo canvas e esperada.
    overlay.id = 'pb-teste-overlay';
    overlay.style.cssText =
      'position:fixed;left:0;top:0;width:100vw;height:100vh;' +
      'pointer-events:none;z-index:2147483647;';
    (document.body || document.documentElement).appendChild(overlay);
    ctx = overlay.getContext('2d');
    return overlay;
  }

  function ajustarOverlay() {
    const w = window.innerWidth;
    const h = window.innerHeight;
    const d = window.devicePixelRatio || 1;
    if (w === largura && h === altura && d === dpr) return;

    largura = w;
    altura = h;
    dpr = d;
    overlay.width = Math.round(w * d);
    overlay.height = Math.round(h * d);
    overlay.style.width = w + 'px';
    overlay.style.height = h + 'px';
    ctx.setTransform(d, 0, 0, d, 0, 0);
  }

  function obterCanvasJogo() {
    if (canvasJogo && canvasJogo.isConnected && canvasJogo !== overlay) return canvasJogo;

    const agora = performance.now();
    if (agora - ultimaBuscaCanvas < 1000) return canvasJogo;
    ultimaBuscaCanvas = agora;

    let melhor = null;
    let area = 0;
    const lista = document.querySelectorAll('canvas');
    for (const c of lista) {
      if (c === overlay) continue;
      const r = c.getBoundingClientRect();
      const a = r.width * r.height;
      if (a > area) { area = a; melhor = c; }
    }
    canvasJogo = melhor;
    return melhor;
  }

  let logou = false;
  function logDescoberta(room, game, cam, posicoes) {
    if (logou || !CFG.logDescoberta) return;
    logou = true;
    const chaves = (o) => {
      try { return Object.keys(o); } catch (_) { return []; }
    };
    console.info('[ESP] room:', chaves(room));
    console.info('[ESP] room.game:', chaves(game));
    console.info('[ESP] camera encontrada:', !!cam,
      '| slots:', obterSlots(room).size,
      '| mySlot:', obterMeuSlot(room),
      '| posicoes encontradas:', posicoes.size);
  }

  function quadro() {
    requestAnimationFrame(quadro);

    const room = obterSala();
    const game = room && room.game;

    if (!room || !game || typeof game !== 'object') {
      if (overlay && ctx) ctx.clearRect(0, 0, largura, altura);
      return;
    }

    garantirOverlay();
    ajustarOverlay();
    ctx.clearRect(0, 0, largura, altura);

    const cam = acharCamera(game);
    const posicoes = coletarPosicoes(game);
    const vitais = coletarVitais(game);

    if (CFG.logDescoberta && !logou) logDescoberta(room, game, cam, posicoes);
    if (!cam) return;

    const slots = obterSlots(room);
    const meuSlot = obterMeuSlot(room);
    const meuTime = timeDoSlot(slots, meuSlot);

    const cj = obterCanvasJogo();
    let rect;
    if (cj) {
      const r = cj.getBoundingClientRect();
      rect = { left: r.left, top: r.top, width: r.width, height: r.height };
    } else {
      rect = { left: 0, top: 0, width: largura, height: altura };
    }
    if (!(rect.width > 0 && rect.height > 0)) return;

    const mwMundo = cam.matrixWorld && cam.matrixWorld.elements;
    const camX = mwMundo ? mwMundo[12] : 0;
    const camY = mwMundo ? mwMundo[13] : 0;
    const camZ = mwMundo ? mwMundo[14] : 0;

    for (const [slot, pos] of posicoes) {
      const info = slots.get(slot);
      const time = timeDoSlot(slots, slot);
      const aliado = meuTime != null && time === meuTime;
      if (CFG.somenteAliados && !aliado) continue;

      const vit = vitais.get(slot);
      if (estaMorto(pos, vit)) continue;

      const topo = projetar(cam, pos.x, pos.y + CFG.alturaAlvo, pos.z, rect);
      const pe = projetar(cam, pos.x, pos.y, pos.z, rect);
      if (!topo || !pe) continue;

      const alt = pe.y - topo.y;
      if (!(alt > 2)) continue;
      const larg = Math.max(5, alt * 0.45);
      const cx = (topo.x + pe.x) / 2;
      const esq = cx - larg / 2;

      const cor = aliado ? CFG.corAliado : CFG.corInimigo;

      // Caixa com contorno escuro para leitura sobre qualquer fundo.
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = CFG.corContorno;
      ctx.strokeRect(esq - 1, topo.y - 1, larg + 2, alt + 2);
      ctx.strokeStyle = cor;
      ctx.strokeRect(esq, topo.y, larg, alt);

      // Barra de vida, se o build expuser hp/maxHp.
      const hp = Number.isFinite(vit && vit.hp) ? vit.hp : pos.hp;
      const maxHp = Number.isFinite(vit && vit.maxHp) ? vit.maxHp : pos.maxHp;
      if (Number.isFinite(hp) && Number.isFinite(maxHp) && maxHp > 0) {
        const frac = Math.max(0, Math.min(1, hp / maxHp));
        const bx = esq - 5;
        ctx.fillStyle = 'rgba(0,0,0,0.65)';
        ctx.fillRect(bx, topo.y, 3, alt);
        ctx.fillStyle = frac > 0.5 ? '#3ee07a' : (frac > 0.25 ? '#f2c94c' : '#ff5b6b');
        ctx.fillRect(bx, topo.y + alt * (1 - frac), 3, alt * frac);
      }

      // Nick e distancia acima da caixa.
      const linhas = [];
      const nick = info && info.nick ? String(info.nick) : ('#' + slot);
      if (CFG.mostrarNick) linhas.push(nick);
      if (CFG.mostrarDistancia) {
        const dist = Math.hypot(pos.x - camX, pos.y - camY, pos.z - camZ);
        linhas.push(Math.round(dist) + 'm');
      }

      if (linhas.length) {
        ctx.font = '600 12px ui-monospace, Consolas, monospace';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'bottom';
        let ty = topo.y - 4;
        for (let i = linhas.length - 1; i >= 0; i--) {
          ctx.lineWidth = 3;
          ctx.strokeStyle = CFG.corContorno;
          ctx.strokeText(linhas[i], cx, ty);
          ctx.fillStyle = CFG.corTexto;
          ctx.fillText(linhas[i], cx, ty);
          ty -= 13;
        }
      }
    }
  }

  requestAnimationFrame(quadro);
})();
