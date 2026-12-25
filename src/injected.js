(function () {
  'use strict';

  const CFG = __CFG_JSON__;

  const runtimeCfg = Object.assign({
    mostrar_caixa: true,
    mostrar_nick: true,
    mostrar_distancia: true,
    mostrar_vida: true,
    mostrar_linhas: false,
    mostrar_esqueleto: false,
    mostrar_apenas_visiveis: true,
    free_for_all: false,
    recoil_escala: 1,
    spread_escala: 1,
    distancia_max: 0,
    aimbot_modo: 'off',
    aimbot_ativo: false,
    aimbot_osso: 'off',
    mostrar_fov: false,
    aimbot_fov: 180,
    aimbot_suavidade: 0.35,
    aimbot_sens: 0.5,
    aimbot_tecla: 'MOUSE1',
    shadowcat: false,
    fly: false,
    wallshot: false,
    no_flash: false,
    velocidade_escala: 1.0,
    salto_escala: 1.0,
    cadencia_escala: 1.0,
    recarga_escala: 1.0,
    alcance_faca: 1.0,
    municao_infinita: false,
    rpg_killer: false,
    teleport_bomb: false,
    pause_to_kill: false,
    weapon_hack: 'off',
    weapon_hack_id: 0,
    c4_anywhere: false,
    defuse_anywhere: false,
    autoshot: 'off',
    dano_escala: 1.0,
    multi_faca: 1,
    faca_rapida: 1.0,
    troca_rapida: 1.0,
    bomba_rapida: 1.0,
    no_smoke: false,
    auto_respawn: false,
    sem_dano_queda: false,
    auto_kill: false,
  }, CFG.runtime || {});

  // Referencias nativas capturadas antes de qualquer wrapper da pagina.
  const fetchNativo = (typeof fetch === 'function') ? fetch.bind(window) : null;

  // Escalas de recoil/spread: multiplica os parametros originais das armas em uso
  // (recuo e spread) pelo fator configurado (0 = zera, 0.5 = metade, 1 = original).
  // Os valores originais ficam num WeakMap e sao restaurados quando a escala = 1.
  const RECOIL_ESCALAR = ['vertAngle', 'vertMax', 'horzAngle', 'horzMax'];
  const SPREAD_ESCALAR = ['deviation', 'deviationMax'];
  const SPREAD_CROSS_ESCALAR = [
    'stand', 'sit', 'walk', 'move', 'jump', 'fire', 'zoom', 'noZoom',
    'moveSit', 'walkSit', 'damage', 'min', 'max',
  ];
  const recoilOriginais = new WeakMap();
  const spreadOriginais = new WeakMap();
  // Tempos originais de cadencia/recarga por definicao de arma (aba EXTRA).
  const temposDefOriginais = new WeakMap();
  const escalasAnteriores = new WeakMap();
  let noRecoilSlots = 0;
  let armasRef = null;
  let jogoRef = null;

  function obterSistemaArmas() {
    try {
      if (armasRef && typeof armasRef.kick === 'function' && armasRef.slots) return armasRef;
      const ctl = globalThis.__PBWEB_R131_CTL;
      if (!ctl) return null;
      const rs = ctl.roomScreen;
      const room = (rs && rs.room) || ctl.room || null;
      if (!room) return null;
      const diretos = [
        room.weapons && (room.weapons.ws || room.weapons),
        room.weaponSystem && (room.weaponSystem.ws || room.weaponSystem),
      ];
      for (let i = 0; i < diretos.length; i++) {
        const w = diretos[i];
        if (w && typeof w.kick === 'function' && w.slots) return w;
      }
      const chaves = Object.keys(room);
      for (let i = 0; i < chaves.length; i++) {
        const v = room[chaves[i]];
        if (!v || typeof v !== 'object') continue;
        if (typeof v.kick === 'function' && v.slots) return v;
        if (v.ws && typeof v.ws.kick === 'function' && v.ws.slots) return v.ws;
      }
    } catch (_) {}
    return null;
  }

  function escalaCfg(v) {
    const n = Number(v);
    return Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : 1;
  }

  function aplicarEscalasArmas(ws) {
    const kr = escalaCfg(runtimeCfg.recoil_escala);
    const ks = escalaCfg(runtimeCfg.spread_escala);
    let aplicados = 0;
    try {
      const slots = ws.slots || [];
      for (let i = 0; i < slots.length; i++) {
        const s = slots[i];
        if (!s) continue;
        const defs = [s.def];
        if (s.alt && s.alt.def) defs.push(s.alt.def);
        for (let j = 0; j < defs.length; j++) {
          const params = defs[j] && defs[j].params;
          if (!params) continue;
          const rec = params.recoil;
          if (rec) {
            let orig = recoilOriginais.get(rec);
            if (!orig) {
              orig = {};
              for (let k = 0; k < RECOIL_ESCALAR.length; k++) {
                orig[RECOIL_ESCALAR[k]] = rec[RECOIL_ESCALAR[k]];
              }
              recoilOriginais.set(rec, orig);
            }
            for (let k = 0; k < RECOIL_ESCALAR.length; k++) {
              const f = RECOIL_ESCALAR[k];
              const v = Number(orig[f]);
              rec[f] = Number.isFinite(v) ? v * kr : 0;
            }
            aplicados++;
          }
          const spr = params.spread;
          if (spr) {
            let origS = spreadOriginais.get(spr);
            if (!origS) {
              origS = { base: {}, cross: {} };
              for (let k = 0; k < SPREAD_ESCALAR.length; k++) {
                origS.base[SPREAD_ESCALAR[k]] = spr[SPREAD_ESCALAR[k]];
              }
              const cross = spr.cross;
              if (cross) {
                for (let k = 0; k < SPREAD_CROSS_ESCALAR.length; k++) {
                  origS.cross[SPREAD_CROSS_ESCALAR[k]] = cross[SPREAD_CROSS_ESCALAR[k]];
                }
              }
              spreadOriginais.set(spr, origS);
            }
            for (let k = 0; k < SPREAD_ESCALAR.length; k++) {
              const f = SPREAD_ESCALAR[k];
              const v = Number(origS.base[f]);
              if (Number.isFinite(v)) spr[f] = v * ks;
            }
            const cross = spr.cross;
            if (cross) {
              for (let k = 0; k < SPREAD_CROSS_ESCALAR.length; k++) {
                const f = SPREAD_CROSS_ESCALAR[k];
                const v = Number(origS.cross[f]);
                if (Number.isFinite(v)) cross[f] = v * ks;
              }
            }
            aplicados++;
          }

          // Cadencia/Recarga (EXTRA), Dano/Multi Knife/Faca rapida/Troca
          // rapida (MAIS): todos partem do valor original guardado em origT
          // (reaplicar e idempotente; 1.00x/1x restaura o original exato).
          const def = defs[j];
          let origT = temposDefOriginais.get(def);
          if (!origT) {
            const pm = params.melee || null;
            origT = {
              fireDelay: def.fireDelay,
              reloadTime: params.reloadTime,
              burstDelay: params.burstDelay,
              loadBulletTime: params.loadBulletTime,
              changeTime: params.changeTime,
              damage: params.damage,
              melee: pm ? {
                damageA: pm.damageA, damageB: pm.damageB,
                damageA2: pm.damageA2, damageB2: pm.damageB2,
                timeA: pm.timeA, timeB: pm.timeB,
                timeA2: pm.timeA2, timeB2: pm.timeB2,
                delayB: pm.delayB,
              } : null,
            };
            temposDefOriginais.set(def, origT);
          }
          const cad = cadenciaEscala();
          const rcg = recargaEscala();
          const dmg = danoEscala();
          const fr = facaRapida();
          const trk = trocaRapida();
          const ehFaca = def.family === 'KNIFE';
          const fd = Number(origT.fireDelay);
          if (Number.isFinite(fd)) def.fireDelay = fd / (ehFaca ? cad * fr : cad);
          const rt = Number(origT.reloadTime);
          if (Number.isFinite(rt)) params.reloadTime = rt / rcg;
          const bd = Number(origT.burstDelay);
          if (Number.isFinite(bd)) params.burstDelay = bd / cad;
          const lbt = Number(origT.loadBulletTime);
          if (Number.isFinite(lbt)) params.loadBulletTime = lbt / cad;
          const cht = Number(origT.changeTime);
          if (Number.isFinite(cht)) params.changeTime = cht / trk;
          const dmgOrig = Number(origT.damage);
          if (Number.isFinite(dmgOrig)) params.damage = dmgOrig * dmg;
          if (origT.melee && params.melee) {
            const m = params.melee, om = origT.melee;
            const camposDano = ['damageA', 'damageB', 'damageA2', 'damageB2'];
            for (let k = 0; k < camposDano.length; k++) {
              const c = camposDano[k];
              if (om[c] === undefined) continue;
              const v = Number(om[c]);
              if (Number.isFinite(v)) m[c] = v * dmg;
            }
            const camposTempo = ['timeA', 'timeB', 'timeA2', 'timeB2', 'delayB'];
            for (let k = 0; k < camposTempo.length; k++) {
              const c = camposTempo[k];
              if (om[c] === undefined) continue;
              const v = Number(om[c]);
              if (Number.isFinite(v)) m[c] = v / fr;
            }
          }
        }
      }

      const anterior = escalasAnteriores.get(ws);
      if (!anterior || anterior.kr !== kr) {
        if (kr <= 0.0001) {
          ws.recV = 0; ws.recV0 = 0; ws.recVT = 0; ws.recVt = 0;
          ws.recH = 0; ws.recHt = 0; ws.recHdur = 0; ws.hState = 0; ws.hR = 0;
          ws.yawOff = 0;
        } else if (anterior && anterior.kr > 0.0001) {
          const ratio = kr / anterior.kr;
          if (Number.isFinite(ws.recV)) ws.recV *= ratio;
          if (Number.isFinite(ws.recV0)) ws.recV0 *= ratio;
          if (Number.isFinite(ws.recH)) ws.recH *= ratio;
          if (Number.isFinite(ws.yawOff)) ws.yawOff *= ratio;
        } else {
          ws.recV = 0; ws.recV0 = 0; ws.recH = 0; ws.yawOff = 0;
        }
        escalasAnteriores.set(ws, { kr: kr, ks: ks });
      } else if (anterior.ks !== ks) {
        anterior.ks = ks;
      }
      if (kr <= 0.0001) {
        ws.recV = 0; ws.recV0 = 0; ws.recVT = 0; ws.recVt = 0;
        ws.recH = 0; ws.recHt = 0; ws.recHdur = 0; ws.hState = 0; ws.hR = 0;
        ws.yawOff = 0;
      }
    } catch (_) {}
    return aplicados;
  }

  // A instancia Ea (game) fica em closure no boot da partida; o unico ponto
  // observavel de fora e o handle {game, stop} resolvido por startGame e
  // encadeado com .then() em index.js. Envolvemos Promise.prototype.then so
  // durante "starting" para guardar game.weapons.ws e restauramos em seguida.
  const promiseThenOriginal = Promise.prototype.then;
  let promiseHookAtivo = false;

  function capturarJogo(v) {
    try {
      const g = v && v.game;
      if (g) jogoRef = g;
      if (g) sincronizarMovimento();
      const ws = g && g.weapons && g.weapons.ws;
      if (ws && typeof ws.kick === 'function' && ws.slots) {
        armasRef = ws;
        aplicarEscalasArmas(ws);
        sincronizarHookSilent(ws);
        sincronizarHookWallshot(ws);
        sincronizarHookExtras(ws);
        desarmarHookPromise();
      }
    } catch (_) {}
  }

  function desarmarHookPromise() {
    if (!promiseHookAtivo) return;
    try { Promise.prototype.then = promiseThenOriginal; } catch (_) {}
    promiseHookAtivo = false;
  }

  let promiseThenProxy = null;

  function armarHookPromise() {
    if (promiseHookAtivo) return;
    try {
      promiseHookAtivo = true;
      if (!promiseThenProxy) {
        // Proxy sobre arrow: toString mostra [native code], sem prototype proprio
        // e com name/length iguais ao then nativo.
        const alvo = () => {};
        Object.defineProperty(alvo, 'name', { value: 'then', configurable: true });
        Object.defineProperty(alvo, 'length', { value: 2, configurable: true });
        promiseThenProxy = new Proxy(alvo, {
          apply: function (_alvo, thisArg, args) {
            const lista = Array.prototype.slice.call(args);
            const onFulfilled = lista[0];
            const onRejected = lista[1];
            if (typeof onFulfilled === 'function') {
              const orig = onFulfilled;
              lista[0] = function (v) {
                try { capturarJogo(v); } catch (_) {}
                return orig.apply(this, arguments);
              };
            }
            if (typeof onRejected === 'function') {
              const origR = onRejected;
              lista[1] = function (e) {
                try { if (e && e.game) capturarJogo(e); } catch (_) {}
                return origR.apply(this, arguments);
              };
            }
            return Reflect.apply(promiseThenOriginal, thisArg, lista);
          },
        });
      }
      Promise.prototype.then = promiseThenProxy;
    } catch (_) {
      promiseHookAtivo = false;
    }
  }

  function atualizarNoRecoil() {
    try {
      const ctl = globalThis.__PBWEB_R131_CTL;
      const rs = ctl && ctl.roomScreen;
      const fase = rs && rs.phase;
      if (fase === 'starting') {
        if (!armasRef) armarHookPromise();
      } else if (fase !== 'battle') {
        // Fora da partida: descarta a referencia antiga e desarma os hooks.
        if (jogoRef) removerHookMovimento(jogoRef.player);
        removerTodosHooksPausa();
        if (bombaRef) removerHookBomba(bombaRef);
        bombaRef = null;
        rpgPendentes = [];
        teleporteBombasAtivas.length = 0;
        liberarAutoShot();
        atualizarWeaponHack(null);
        if (armasRef) {
          removerHookSilent(armasRef);
          removerHookWallshot(armasRef);
          removerHookExtras(armasRef);
          aplicarEscalasArmas(armasRef);
        }
        armasRef = null;
        jogoRef = null;
        desarmarHookPromise();
        noRecoilSlots = 0;
        return;
      }
      if (fase === 'battle') desarmarHookPromise();
      sincronizarMovimento();
      sincronizarHookPausa();
      sincronizarHookBomba();
      atualizarRpgKiller();
      atualizarTeleporteBombas();
      const ws = obterSistemaArmas();
      if (ws) {
        armasRef = ws;
        sincronizarHookSilent(ws);
        sincronizarHookWallshot(ws);
        sincronizarHookExtras(ws);
        atualizarWeaponHack(ws);
      } else {
        atualizarWeaponHack(null);
      }
      noRecoilSlots = ws ? aplicarEscalasArmas(ws) : 0;
      if (ws && municaoInfinita()) reporMunicaoGranadas(ws);
      executarAutoShot();
      executarAutoRespawn();
      executarAutoKill();
    } catch (_) {}
  }

  // Teclas/botoes pressionados (para o aimbot usar o input do proprio jogo).
  const teclasAbaixo = new Set();
  let mouse4Abaixo = false;
  let mouse1Abaixo = false;
  let mouse2Abaixo = false; // botao direito (usado como tecla do Auto Shot)
  // Eventos sinteticos de tiro do Auto Shot: nao devem alterar o estado real
  // dos botoes acompanhado aqui (mouse1Abaixo/mouse4Abaixo).
  let autoShotEvento = false;
  // Aimbot "Aleatório": um osso sorteado por inimigo (slot); o mapa e limpo a
  // cada tiro (mousedown do botao esquerdo), nova mira ou perda de foco/lock,
  // para o osso ficar estavel durante a rajada e variar entre tiros/alvos.
  const BONES_AIMBOT = ['cabeca', 'pescoco', 'peito', 'barriga'];
  const ossoAleatorioPorSlot = new Map();
  try {
    window.addEventListener('keydown', function (ev) {
      try { if (ev.code) teclasAbaixo.add(ev.code); } catch (_) {}
    }, true);
    window.addEventListener('keyup', function (ev) {
      try { if (ev.code) teclasAbaixo.delete(ev.code); } catch (_) {}
    }, true);
    window.addEventListener('blur', function () {
      teclasAbaixo.clear();
      mouse4Abaixo = false;
      mouse1Abaixo = false;
      mouse2Abaixo = false;
      ossoAleatorioPorSlot.clear();
      try { liberarAutoShot(); } catch (_) {}
    }, true);
    document.addEventListener('mousedown', function (ev) {
      if (autoShotEvento) return;
      if (ev.button === 0) {
        mouse1Abaixo = true;
        ossoAleatorioPorSlot.clear(); // novo tiro: sorteia novamente os ossos
      } else if (ev.button === 2) {
        mouse2Abaixo = true;
      } else if (ev.button === 3) mouse4Abaixo = true;
    }, true);
    document.addEventListener('mouseup', function (ev) {
      if (autoShotEvento) return;
      if (ev.button === 0) mouse1Abaixo = false;
      else if (ev.button === 2) mouse2Abaixo = false;
      else if (ev.button === 3) mouse4Abaixo = false;
    }, true);
    document.addEventListener('pointerlockchange', function () {
      if (!document.pointerLockElement) {
        mouse4Abaixo = false;
        mouse1Abaixo = false;
        mouse2Abaixo = false;
        ossoAleatorioPorSlot.clear();
        try { liberarAutoShot(); } catch (_) {}
      }
    }, true);
  } catch (_) {}

  // Captura os objetos WebGLProgram vistos pelo Three.js SEM tocar em useProgram/draw*/uniform*.
  // O anti-cheat verifica hooks em useProgram/draw*/uniform*, mas nao em getUniformLocation.
  // O wrapper e um Proxy sobre arrow function: toString devolve "[native code]",
  // nao tem prototype proprio e mantem name/length/descriptor iguais ao nativo.
  const PROGRAMAS_POR_CTX = new WeakMap();
  (function capturarProgramasGl() {
    function patch(proto) {
      if (!proto) return;
      let orig;
      let desc;
      try {
        orig = proto.getUniformLocation;
        desc = Object.getOwnPropertyDescriptor(proto, 'getUniformLocation');
      } catch (_) { return; }
      if (typeof orig !== 'function') return;
      const alvo = () => {};
      Object.defineProperty(alvo, 'name', { value: 'getUniformLocation', configurable: true });
      Object.defineProperty(alvo, 'length', { value: 2, configurable: true });
      const proxy = new Proxy(alvo, {
        apply: function (_alvo, thisArg, args) {
          try {
            const program = args[0];
            if (program) {
              let set = PROGRAMAS_POR_CTX.get(thisArg);
              if (!set) { set = new Set(); PROGRAMAS_POR_CTX.set(thisArg, set); }
              set.add(program);
            }
          } catch (_) {}
          return Reflect.apply(orig, thisArg, args);
        },
      });
      try {
        Object.defineProperty(proto, 'getUniformLocation', {
          value: proxy,
          writable: desc && typeof desc.writable === 'boolean' ? desc.writable : true,
          configurable: true,
          enumerable: desc && typeof desc.enumerable === 'boolean' ? desc.enumerable : true,
        });
      } catch (_) {}
    }
    try { if (typeof WebGL2RenderingContext !== 'undefined') patch(WebGL2RenderingContext.prototype); } catch (_) {}
    try { if (typeof WebGLRenderingContext !== 'undefined') patch(WebGLRenderingContext.prototype); } catch (_) {}
  })();

  // ---------------------------------------------------------------------------
  // 1) Esconder os tells do WebView2 (antes de qualquer script da pagina rodar)
  // ---------------------------------------------------------------------------
  let realWV = null;
  try {
    const c = window.chrome;
    if (c && c.webview) realWV = c.webview;
  } catch (_) {}

  let postar = null;
  if (realWV && typeof realWV.postMessage === 'function') {
    try {
      const env = realWV.postMessage.bind(realWV);
      postar = function (s) { try { env(s); } catch (_) {} };
    } catch (_) {}
  }

  // Recebe a configuracao do painel nativo (host -> pagina) pelo objeto real capturado.
  let cfgRecebidos = 0;
  if (realWV && typeof realWV.addEventListener === 'function') {
    try {
      realWV.addEventListener('message', function (ev) {
        try {
          const m = ev && ev.data;
          if (m && m.t === 'cfg') {
            Object.assign(runtimeCfg, m);
            cfgRecebidos++;
          }
        } catch (_) {}
      });
    } catch (_) {}
  }

  // chrome.webview nao existe em Chrome/Edge normal.
  try {
    const c = window.chrome;
    if (c) {
      try { delete c.webview; } catch (_) {}
      if ('webview' in c) {
        try {
          Object.defineProperty(c, 'webview', {
            value: undefined, configurable: true, enumerable: false, writable: true,
          });
        } catch (_) {}
        try { delete c.webview; } catch (_) {}
      }
      if ('webview' in c && c.webview !== undefined) {
        // Ultimo recurso: fachada limpa para window.chrome sem a propriedade webview.
        try {
          const facade = {};
          for (const k of Object.getOwnPropertyNames(c)) {
            if (k === 'webview') continue;
            const d = Object.getOwnPropertyDescriptor(c, k);
            if (d) Object.defineProperty(facade, k, d);
          }
          try { Object.setPrototypeOf(facade, Object.getPrototypeOf(c)); } catch (_) {}
          try {
            Object.defineProperty(window, 'chrome', {
              value: facade, configurable: true, enumerable: true, writable: true,
            });
          } catch (_) {
            try { window.chrome = facade; } catch (_) {}
          }
        } catch (_) {}
      }
    }
  } catch (_) {}

  // window.ipc e um tell de wry; nao usamos o IPC do wry, mas removemos por garantia.
  try {
    if ('ipc' in window) {
      try { delete window.ipc; } catch (_) {}
      if ('ipc' in window) {
        try {
          Object.defineProperty(window, 'ipc', {
            value: undefined, configurable: true, enumerable: false, writable: true,
          });
        } catch (_) {}
      }
    }
  } catch (_) {}

  // ---------------------------------------------------------------------------
  // 2) Ajustes de ambiente do WebView2 para parecer um Edge comum
  //
  // O WebView2 e Edge por baixo: UA, UA-CH (navigator.userAgentData), brands
  // (Microsoft Edge / Not/A)Brand / Chromium), fullVersionList, appVersion,
  // vendor e navigator.plugins (incluindo Microsoft Edge PDF Viewer) ja sao os
  // nativos do Edge — NAO sobrescrever nada disso. Aqui fica so o que o
  // WebView2 (janela embutida, sem abas/barra de endereco) nao tem nativamente.
  // ---------------------------------------------------------------------------

  // Geometria: outerWidth/outerHeight nativos sao iguais a innerWidth/innerHeight
  // no WebView2. Aplica os offsets medidos no Edge 159 no Windows (janela
  // 1280x720 -> inner 1272x636: +8 de largura, +84 de altura).
  (function ajustarGeometriaJanela() {
    try {
      const dw = Object.getOwnPropertyDescriptor(window, 'outerWidth');
      const dh = Object.getOwnPropertyDescriptor(window, 'outerHeight');
      if (!dw || !dh || typeof dw.get !== 'function' || typeof dh.get !== 'function') return;
      const lerW = dw.get;
      const lerH = dh.get;
      const EXTRA_W = 8;
      const EXTRA_H = 84;
      Object.defineProperty(window, 'outerWidth', {
        get: function () { return lerW.call(window) + EXTRA_W; },
        configurable: true,
        enumerable: true,
      });
      Object.defineProperty(window, 'outerHeight', {
        get: function () { return lerH.call(window) + EXTRA_H; },
        configurable: true,
        enumerable: true,
      });
    } catch (_) {}
  })();

  // Perfil novo: semear pbweb.mac antes de o jogo ler o localStorage.
  if (typeof CFG.mac === 'string' && /^[0-9a-fA-F]{12}$/.test(CFG.mac)) {
    try { localStorage.setItem('pbweb.mac', CFG.mac.toLowerCase()); } catch (_) {}
  }

  // Diagnostico opcional visto no stdout do app.
  try {
    if (postar) {
      let temWebview = false;
      try { temWebview = !!(window.chrome && 'webview' in window.chrome); } catch (_) {}
      let temIpc = false;
      try { temIpc = 'ipc' in window; } catch (_) {}
      let brands = [];
      try {
        brands = (navigator.userAgentData && navigator.userAgentData.brands || []).map(function (b) {
          return String(b.brand) + '/' + String(b.version);
        });
      } catch (_) {}
      postar(JSON.stringify({
        t: 'diag',
        chromeWebview: temWebview,
        ipc: temIpc,
        ua: String(navigator.userAgent || ''),
        brands: brands,
        mac: (function () { try { return localStorage.getItem('pbweb.mac') || ''; } catch (_) { return ''; } })(),
      }));
    }
  } catch (_) {}
  try { if (postar) postar(JSON.stringify({ t: 'hello' })); } catch (_) {}

  // ---------------------------------------------------------------------------
  // 3) Leitura do estado do jogo + projecao (mesma logica do esp-basico.user.js)
  // ---------------------------------------------------------------------------
  const CHAVES_POS = [
    'positionStore', 'positions', 'posStore', 'posicoes', 'feetStore',
    'players', 'jogadores', 'entities', 'entidades', 'units', 'actors',
    'bots', 'botStates', 'playerObjects',
  ];
  const CHAVES_CONTEINER = ['map', 'store', 'data', 'bySlot', 'slots', 'items'];

  function obterSala() {
    const ctl = globalThis.__PBWEB_R131_CTL;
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
      slots.forEach(function (s, i) {
        if (!s || typeof s !== 'object') return;
        const slot = Number.isFinite(s.slot) ? s.slot : i;
        mapa.set(slot, {
          slot: slot,
          nick: s.nick != null ? s.nick : (s.name != null ? s.name : ''),
          team: s.team,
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
        slot: slot,
        nick: s.nick != null ? s.nick : (s.name != null ? s.name : ''),
        team: s.team,
      });
    }
    return mapa;
  }

  function timeDoSlot(slots, slot) {
    if (slot == null) return null;
    const info = slots.get(slot);
    if (info && Number.isFinite(info.team)) return info.team;
    return slot % 2;
  }

  function acharCamera(game) {
    const vistos = new WeakSet();
    const nomes = ['camera', 'cam', 'viewCamera', 'cameraObj', 'activeCamera'];
    const cont = ['game', 'world', 'view', 'renderer', 'render', 'three', 'engine', 'scene', 'ctx', 'context'];

    function buscar(obj, prof) {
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
    }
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
          } catch (_) {}
        }
        const p2 = extrairPonto(o.position);
        if (p2) { xyz = p2; break; }
      }
    }
    if (!xyz) return null;

    const hp = Number.isFinite(v.hp) ? v.hp : null;
    const maxHp = Number.isFinite(v.maxHp) ? v.maxHp : null;
    const alive = v.alive !== false && v.dead !== true && !(hp !== null && hp <= 0);
    return { slot: slot, x: xyz[0], y: xyz[1], z: xyz[2], hp: hp, maxHp: maxHp, alive: alive };
  }

  function coletarPosicoes(game) {
    const out = new Map();
    const vistos = new WeakSet();
    function registrar(n) { if (n && Number.isFinite(n.slot)) out.set(n.slot, n); }

    function lerColecao(col, prof) {
      if (!col || typeof col !== 'object' || prof < 0 || vistos.has(col)) return;
      vistos.add(col);

      if (col instanceof Map) {
        for (const par of col) {
          const k = par[0], v = par[1];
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
    }

    const candidatos = new Set();
    for (const k of CHAVES_POS) {
      let v;
      try { v = game[k]; } catch (_) { continue; }
      if (v && typeof v === 'object') candidatos.add(v);
    }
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

    function visitar(col, prof) {
      if (!col || typeof col !== 'object' || prof < 0 || vistos.has(col)) return;
      vistos.add(col);

      if (col instanceof Map) {
        for (const par of col) {
          const k = par[0], v = par[1];
          const slot = Number.isFinite(k) ? k : Number(k);
          if (Number.isFinite(slot) && v && typeof v === 'object') {
            out.set(slot, { hp: v.hp, maxHp: v.maxHp, alive: v.alive });
          }
        }
        return;
      }
      if (Array.isArray(col)) {
        col.forEach(function (v, i) {
          if (!v || typeof v !== 'object') return;
          const slot = Number.isFinite(v.slot) ? v.slot : i;
          out.set(slot, { hp: v.hp, maxHp: v.maxHp, alive: v.alive });
        });
        return;
      }
      if (Number.isFinite(col.slot) && ('hp' in col || 'alive' in col || 'life' in col)) {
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
    }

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

  // Matrizes 4x4 em convencao column-major (Three.js / WebGL).
  function inverter4x4(a) {
    const a00 = a[0], a01 = a[1], a02 = a[2], a03 = a[3];
    const a10 = a[4], a11 = a[5], a12 = a[6], a13 = a[7];
    const a20 = a[8], a21 = a[9], a22 = a[10], a23 = a[11];
    const a30 = a[12], a31 = a[13], a32 = a[14], a33 = a[15];
    const b00 = a00 * a11 - a01 * a10;
    const b01 = a00 * a12 - a02 * a10;
    const b02 = a00 * a13 - a03 * a10;
    const b03 = a01 * a12 - a02 * a11;
    const b04 = a01 * a13 - a03 * a11;
    const b05 = a02 * a13 - a03 * a12;
    const b06 = a20 * a31 - a21 * a30;
    const b07 = a20 * a32 - a22 * a30;
    const b08 = a20 * a33 - a23 * a30;
    const b09 = a21 * a32 - a22 * a31;
    const b10 = a21 * a33 - a23 * a31;
    const b11 = a22 * a33 - a23 * a32;
    let det = b00 * b11 - b01 * b10 + b02 * b09 + b03 * b08 - b04 * b07 + b05 * b06;
    if (!det) return null;
    det = 1.0 / det;
    const o = new Float32Array(16);
    o[0] = (a11 * b11 - a12 * b10 + a13 * b09) * det;
    o[1] = (a02 * b10 - a01 * b11 - a03 * b09) * det;
    o[2] = (a31 * b05 - a32 * b04 + a33 * b03) * det;
    o[3] = (a22 * b04 - a21 * b05 - a23 * b03) * det;
    o[4] = (a12 * b08 - a10 * b11 - a13 * b07) * det;
    o[5] = (a00 * b11 - a02 * b08 + a03 * b07) * det;
    o[6] = (a32 * b02 - a30 * b05 - a33 * b01) * det;
    o[7] = (a20 * b05 - a22 * b02 + a23 * b01) * det;
    o[8] = (a10 * b10 - a11 * b08 + a13 * b06) * det;
    o[9] = (a01 * b08 - a00 * b10 - a03 * b06) * det;
    o[10] = (a30 * b04 - a31 * b02 + a33 * b00) * det;
    o[11] = (a21 * b02 - a20 * b04 - a23 * b00) * det;
    o[12] = (a11 * b07 - a10 * b09 - a12 * b06) * det;
    o[13] = (a00 * b09 - a01 * b07 + a02 * b06) * det;
    o[14] = (a31 * b01 - a30 * b03 - a32 * b00) * det;
    o[15] = (a20 * b03 - a21 * b01 + a22 * b00) * det;
    return o;
  }

  function multiplicar4x4(a, b) {
    const o = new Float32Array(16);
    for (let c = 0; c < 4; c++) {
      for (let r = 0; r < 4; r++) {
        let s = 0;
        for (let k = 0; k < 4; k++) s += a[k * 4 + r] * b[c * 4 + k];
        o[c * 4 + r] = s;
      }
    }
    return o;
  }

  // Camera sem tocar em WebGL: le os uniforms do programa atual (getParameter/getUniform).
  let glCtx = null;
  let glCanvas = null;
  let glTentativaEm = -1e9;
  let glInfo = '';

  function canvasVisivel(c) {
    if (!c || !c.isConnected) return false;
    const r = c.getBoundingClientRect();
    if (!(r.width > 50 && r.height > 50)) return false;
    let cs = null;
    try { cs = getComputedStyle(c); } catch (_) {}
    if (cs && (cs.display === 'none' || cs.visibility === 'hidden')) return false;
    return true;
  }

  function obterGl() {
    if (glCtx && glCanvas && canvasVisivel(glCanvas) && !glCtx.isContextLost()) return glCtx;
    const agora = performance.now();
    if (agora - glTentativaEm < 500) return glCtx && !glCtx.isContextLost() ? glCtx : null;
    glTentativaEm = agora;

    let lista = [];
    try { lista = Array.from(document.querySelectorAll('#app > canvas')); } catch (_) {}
    if (!lista.length) {
      try { lista = Array.from(document.querySelectorAll('canvas')); } catch (_) {}
    }

    const cands = [];
    for (const c of lista) {
      if (c.hasAttribute && c.hasAttribute('data-weapon-scope')) continue;
      if (!canvasVisivel(c)) continue;
      let ctx = null;
      try { ctx = c.getContext('webgl2'); } catch (_) {}
      if (!ctx) { try { ctx = c.getContext('webgl'); } catch (_) {} }
      if (!ctx) continue;
      let prog = null;
      try { prog = ctx.getParameter(ctx.CURRENT_PROGRAM); } catch (_) {}
      const r = c.getBoundingClientRect();
      cands.push({ c: c, ctx: ctx, prog: !!prog, area: r.width * r.height, ordem: cands.length });
    }

    // O canvas do jogo e filho direto de #app; prefere o maior visivel com programa ativo,
    // e em empate o ultimo no DOM (o renderer do jogo e anexado por ultimo).
    cands.sort(function (a, b) {
      if (a.prog !== b.prog) return a.prog ? -1 : 1;
      if (Math.abs(b.area - a.area) > 1) return b.area - a.area;
      return b.ordem - a.ordem;
    });
    const esc = cands[0];
    if (!esc) return null;
    glCtx = esc.ctx;
    glCanvas = esc.c;
    glInfo = 'id=' + (esc.c.id || '') + ' cls=' + String(esc.c.className || '') +
      ' w=' + esc.c.width + ' h=' + esc.c.height +
      ' cands=' + cands.length;
    return glCtx;
  }

  const CACHE_PROG = new WeakMap();
  let diagGl = { total: 0, comView: 0, comMVModel: 0, vistas: 0, progs: 0 };

  function infoPrograma(ctx, prog) {
    let info = CACHE_PROG.get(prog);
    if (info) return info;
    info = {};
    try {
      info.projLoc = ctx.getUniformLocation(prog, 'projectionMatrix');
      info.viewLoc = ctx.getUniformLocation(prog, 'viewMatrix');
      info.mvLoc = ctx.getUniformLocation(prog, 'modelViewMatrix');
      info.mLoc = ctx.getUniformLocation(prog, 'modelMatrix');
      info.camLoc = ctx.getUniformLocation(prog, 'cameraPosition');
    } catch (_) {
      info = { projLoc: null, viewLoc: null, mvLoc: null, mLoc: null, camLoc: null };
    }
    CACHE_PROG.set(prog, info);
    return info;
  }

  function lerUniforme16(ctx, prog, loc) {
    if (!loc) return null;
    try {
      const val = ctx.getUniform(prog, loc);
      if (val && val.length === 16) return val;
    } catch (_) {}
    return null;
  }

  function vistasQuaseIguais(a, b) {
    for (let i = 0; i < 16; i++) {
      if (Math.abs(a[i] - b[i]) > 0.02) return false;
    }
    return true;
  }

  function coletarVistasGl(ctx) {
    const vistas = [];
    const progs = [];
    const set = PROGRAMAS_POR_CTX.get(ctx);
    try {
      const cur = ctx.getParameter(ctx.CURRENT_PROGRAM);
      if (cur) progs.push(cur);
    } catch (_) {}
    if (set) {
      for (const p of set) {
        if (p && progs.indexOf(p) === -1) progs.push(p);
      }
    }

    const larg = ctx.drawingBufferWidth || 1;
    const alt = ctx.drawingBufferHeight || 1;
    const aspectCanvas = larg / alt;
    let total = 0, comView = 0, comMVModel = 0;

    for (const prog of progs) {
      total++;
      const info = infoPrograma(ctx, prog);
      if (!info.projLoc) continue;
      if (!info.viewLoc && !(info.mvLoc && info.mLoc)) continue;
      if (info.viewLoc) comView++;
      if (info.mvLoc && info.mLoc) comMVModel++;
      const proj = lerUniforme16(ctx, prog, info.projLoc);
      if (!proj) continue;
      // Camera perspectiva (Three.js: projectionMatrix[11] = -1) com o aspecto do canvas atual.
      if (!(proj[11] < -0.5)) continue;
      const asp = proj[0] !== 0 ? proj[5] / proj[0] : 0;
      if (!(Math.abs(asp - aspectCanvas) < 0.2)) continue;

      let view = null;
      let modo = '';
      if (info.viewLoc) {
        const v = lerUniforme16(ctx, prog, info.viewLoc);
        if (v) { view = v; modo = 'view'; }
      }
      if (!view && info.mvLoc && info.mLoc) {
        const mv = lerUniforme16(ctx, prog, info.mvLoc);
        const m = lerUniforme16(ctx, prog, info.mLoc);
        if (mv && m) {
          const inv = inverter4x4(m);
          if (inv) { view = multiplicar4x4(mv, inv); modo = 'mv*inv(m)'; }
        }
      }
      if (!view) continue;
      // view matrix afim valida (ultima linha 0,0,0,1)
      if (Math.abs(view[3]) > 1e-3 || Math.abs(view[7]) > 1e-3 ||
          Math.abs(view[11]) > 1e-3 || Math.abs(view[15] - 1) > 1e-3) continue;
      if (!Number.isFinite(view[12]) || !Number.isFinite(view[13]) || !Number.isFinite(view[14])) continue;

      vistas.push({ proj: new Float32Array(proj), view: new Float32Array(view), modo: modo });
    }

    diagGl = { total: total, comView: comView, comMVModel: comMVModel, vistas: vistas.length };
    if (!vistas.length) return null;

    // A camera "atual" e a vista compartilhada pelo maior numero de programas
    // (materiais desenhados neste frame); programas antigos/ocultos divergem e ficam de fora.
    let melhor = null;
    let melhorScore = -1;
    for (const v of vistas) {
      let iguais = 0;
      for (const u of vistas) {
        if (vistasQuaseIguais(u.view, v.view) &&
            Math.abs(u.proj[5] - v.proj[5]) < 1e-3 &&
            Math.abs(u.proj[10] - v.proj[10]) < 1e-3) {
          iguais++;
        }
      }
      const score = iguais * 10 + (v.modo === 'view' ? 2 : 0);
      if (score > melhorScore) { melhorScore = score; melhor = v; }
    }
    return melhor;
  }

  function listarUniformesGl(ctx) {
    const out = [];
    try {
      const prog = ctx.getParameter(ctx.CURRENT_PROGRAM);
      if (!prog) return out;
      const n = ctx.getProgramParameter(prog, ctx.ACTIVE_UNIFORMS);
      for (let i = 0; i < n && i < 100; i++) {
        const inf = ctx.getActiveUniform(prog, i);
        if (inf && inf.name) out.push(inf.name);
      }
    } catch (e) {
      out.push('erro:' + e);
    }
    return out;
  }

  let matrizesGl = null;
  let matrizesGlEm = 0;

  function atualizarMatrizesGl() {
    const ctx = obterGl();
    if (!ctx) return;
    const m = coletarVistasGl(ctx);
    if (m) {
      const inv = inverter4x4(m.view);
      const camPos = inv ? [inv[12], inv[13], inv[14]] : [0, 0, 0];
      matrizesGl = { proj: m.proj, view: m.view, camPos: camPos, modo: m.modo };
      matrizesGlEm = performance.now();
    } else if (matrizesGl && performance.now() - matrizesGlEm > 1500) {
      matrizesGl = null;
    }
  }

  function pegarUniforme16(ctx, prog, nome) {
    let loc = null;
    try { loc = ctx.getUniformLocation(prog, nome); } catch (_) { return null; }
    if (!loc) return null;
    let val = null;
    try { val = ctx.getUniform(prog, loc); } catch (_) { return null; }
    if (val && val.length === 16) return val;
    return null;
  }

  function projetar(view, proj, x, y, z, rect) {
    const vx = view[0] * x + view[4] * y + view[8] * z + view[12];
    const vy = view[1] * x + view[5] * y + view[9] * z + view[13];
    const vz = view[2] * x + view[6] * y + view[10] * z + view[14];
    if (!(vz < 0)) return null;

    const cx = proj[0] * vx + proj[4] * vy + proj[8] * vz + proj[12];
    const cy = proj[1] * vx + proj[5] * vy + proj[9] * vz + proj[13];
    const cw = proj[3] * vx + proj[7] * vy + proj[11] * vz + proj[15];
    if (!(cw > 1e-6)) return null;

    const nx = cx / cw;
    const ny = cy / cw;
    if (nx < -1.2 || nx > 1.2 || ny < -1.2 || ny > 1.2) return null;

    return {
      x: rect.left + (nx * 0.5 + 0.5) * rect.width,
      y: rect.top + (1 - (ny * 0.5 + 0.5)) * rect.height,
    };
  }

  // Posicoes reais desta build: ctl.roomScreen.net.buffers (slot -> [{at, s}]).
  function interpolarBuffer(arr, alvo) {
    let a = arr.length - 1;
    while (a > 0 && arr[a - 1].at > alvo) a--;
    const n = arr[a];
    if (!n || !n.s || !Array.isArray(n.s.pos)) return null;
    const o = a > 0 ? arr[a - 1] : n;
    if (o === n || alvo >= n.at) {
      const i = Math.min(150, Math.max(0, alvo - n.at)) / 1000;
      const v = Array.isArray(n.s.vel) ? n.s.vel : [0, 0, 0];
      return Object.assign({}, n.s, {
        pos: [n.s.pos[0] + v[0] * i, n.s.pos[1] + v[1] * i, n.s.pos[2] + v[2] * i],
      });
    }
    if (o.s.pbR181Epoch !== n.s.pbR181Epoch || o.s.alive !== n.s.alive) {
      return Object.assign({}, n.s, { vel: [0, 0, 0] });
    }
    const t = Math.min(1, Math.max(0, (alvo - o.at) / Math.max(1, n.at - o.at)));
    const mix = function (x, y) { return x + (y - x) * t; };
    return Object.assign({}, n.s, {
      pos: [
        mix(o.s.pos[0], n.s.pos[0]),
        mix(o.s.pos[1], n.s.pos[1]),
        mix(o.s.pos[2], n.s.pos[2]),
      ],
    });
  }

  function obterNet(room) {
    try {
      const rs = globalThis.__PBWEB_R131_CTL && globalThis.__PBWEB_R131_CTL.roomScreen;
      return (rs && rs.net) || (room && room.net) || null;
    } catch (_) {
      return null;
    }
  }

  let posLocal = null;
  let netInscrito = null;

  function garantirInscricaoNet(net) {
    if (!net || net === netInscrito) {
      if (net) netInscrito = net;
      return;
    }
    netInscrito = net;
    try {
      if (net.positionCbs && typeof net.positionCbs.add === 'function') {
        net.positionCbs.add(function (p) {
          if (p && Array.isArray(p.feet)) posLocal = p.feet;
        });
      }
    } catch (_) {}
  }

  function coletarPosicoesNet(room) {
    const out = new Map();
    const net = obterNet(room);
    if (!net || !(net.buffers instanceof Map)) return out;
    garantirInscricaoNet(net);
    const delay = Number.isFinite(net.interpDelayMs) ? net.interpDelayMs : 80;
    const alvo = Date.now() - delay;
    const confirmados = net.confirmed && net.confirmed.values instanceof Map
      ? net.confirmed.values
      : null;

    for (const par of net.buffers) {
      const slot = par[0];
      const arr = par[1];
      if (!Number.isFinite(slot) || !Array.isArray(arr) || !arr.length) continue;
      const s = interpolarBuffer(arr, alvo);
      if (!s || !Array.isArray(s.pos) || s.pos.length < 3) continue;

      const vit = confirmados ? confirmados.get(slot) : null;
      const hp = vit && Number.isFinite(vit.hp)
        ? vit.hp
        : (Number.isFinite(s.hp) ? s.hp : null);
      const maxHp = vit && Number.isFinite(vit.maxHp)
        ? vit.maxHp
        : (Number.isFinite(s.maxHp) ? s.maxHp : null);
      const alive = s.alive !== false &&
        !(vit && Number.isFinite(vit.hp) && vit.hp <= 0) &&
        !(Number.isFinite(hp) && hp <= 0);

      out.set(slot, {
        slot: slot,
        x: s.pos[0],
        y: s.pos[1],
        z: s.pos[2],
        nick: s.name ? String(s.name) : '',
        team: Number.isFinite(s.team) ? s.team : null,
        hp: hp,
        maxHp: maxHp,
        alive: alive,
        crouch: s.crouch === true,
      });
    }
    return out;
  }

  function obterCanvasJogo() {
    if (glCanvas && canvasVisivel(glCanvas)) return glCanvas;
    let melhor = null;
    let area = 0;
    const lista = document.querySelectorAll('#app > canvas, canvas');
    for (const c of lista) {
      if (c.hasAttribute && c.hasAttribute('data-weapon-scope')) continue;
      if (!canvasVisivel(c)) continue;
      const r = c.getBoundingClientRect();
      const a = r.width * r.height;
      if (a > area) { area = a; melhor = c; }
    }
    return melhor;
  }

  // ---------------------------------------------------------------------------
  // Visibilidade: collision.glb do mapa + raycast em BVH
  // ---------------------------------------------------------------------------
  let colMapaId = null;
  let colGeracao = 0;
  let colBvh = null;
  let colTris = 0;
  let colPasta = '';
  let colErro = '';
  let colIndiceMapas = null;

  function mapaIdDaSala(room) {
    try {
      const r = room && room.room;
      if (r && Number.isFinite(r.mapId)) return r.mapId;
      if (room && Number.isFinite(room.mapId)) return room.mapId;
      if (r && r.map && Number.isFinite(r.map.mapId)) return r.map.mapId;
    } catch (_) {}
    return null;
  }

  async function obterIndiceMapas() {
    if (colIndiceMapas) return colIndiceMapas;
    if (!fetchNativo) throw new Error('fetch indisponivel');
    const resp = await fetchNativo('/assets/maps/index.json', { cache: 'force-cache' });
    if (!resp.ok) throw new Error('index HTTP ' + resp.status);
    const arr = await resp.json();
    const map = new Map();
    for (const e of arr) if (e && e.id && Number.isFinite(e.mapId)) map.set(e.mapId, e.id);
    colIndiceMapas = map;
    return map;
  }

  function atualizarMapaColisao(room) {
    const id = mapaIdDaSala(room);
    if (id == null || id === colMapaId) return;
    colMapaId = id;
    const ger = ++colGeracao;
    colBvh = null;
    colTris = 0;
    colPasta = '';
    colErro = '';
    (async function () {
      try {
        const index = await obterIndiceMapas();
        const pasta = index.get(id) || ({ 4: 'nstation', 36: 'metro', 9: 'crackdown' })[id];
        if (!pasta) throw new Error('mapa sem colisao: ' + id);
        if (ger !== colGeracao) return;
        const resp = await fetchNativo('/assets/maps/' + pasta + '/collision.glb', { cache: 'force-cache' });
        if (!resp.ok) throw new Error('collision HTTP ' + resp.status);
        const buf = await resp.arrayBuffer();
        if (ger !== colGeracao) return;
        const tris = extrairTriangulosGlb(buf);
        const bvh = construirBvh(tris);
        if (ger !== colGeracao) return;
        colBvh = bvh;
        colTris = Math.floor(tris.length / 9);
        colPasta = pasta;
      } catch (e) {
        if (ger === colGeracao) colErro = String((e && e.message) || e);
      }
    })();
  }

  function extrairTriangulosGlb(buf) {
    const dv = new DataView(buf);
    if (dv.byteLength < 20 || dv.getUint32(0, true) !== 0x46546C67) throw new Error('glb invalido');
    let off = 12;
    let json = null;
    let binOff = -1;
    let binLen = 0;
    while (off + 8 <= dv.byteLength) {
      const len = dv.getUint32(off, true);
      const type = dv.getUint32(off + 4, true);
      const start = off + 8;
      if (start + len > dv.byteLength) break;
      if (type === 0x4E4F534A) json = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, start, len)));
      else if (type === 0x004E4942) { binOff = start; binLen = len; }
      off = start + len;
    }
    if (!json || binOff < 0) throw new Error('glb sem json/bin');
    const dvb = new DataView(buf, binOff, binLen);

    function lerPos(accIdx) {
      const acc = json.accessors[accIdx];
      const bv = json.bufferViews[acc.bufferView];
      const base = (bv.byteOffset || 0) + (acc.byteOffset || 0);
      const n = acc.count;
      const stride = bv.byteStride || 12;
      const out = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) {
        const p = base + i * stride;
        out[i * 3] = dvb.getFloat32(p, true);
        out[i * 3 + 1] = dvb.getFloat32(p + 4, true);
        out[i * 3 + 2] = dvb.getFloat32(p + 8, true);
      }
      return out;
    }

    function lerIdx(accIdx) {
      if (accIdx == null) return null;
      const acc = json.accessors[accIdx];
      const bv = json.bufferViews[acc.bufferView];
      const base = (bv.byteOffset || 0) + (acc.byteOffset || 0);
      const n = acc.count;
      const out = new Uint32Array(n);
      if (acc.componentType === 5125) {
        for (let i = 0; i < n; i++) out[i] = dvb.getUint32(base + i * 4, true);
      } else if (acc.componentType === 5123) {
        for (let i = 0; i < n; i++) out[i] = dvb.getUint16(base + i * 2, true);
      } else if (acc.componentType === 5121) {
        for (let i = 0; i < n; i++) out[i] = dvb.getUint8(base + i);
      } else {
        throw new Error('indice tipo ' + acc.componentType);
      }
      return out;
    }

    const nodes = json.nodes || [];
    const meshes = json.meshes || [];
    const usarNo = function (node) {
      if (!node || node.mesh == null || !meshes[node.mesh]) return false;
      // Igual ao carregador do jogo: TH_* e GLASS* sao a camada "glass" (nao solidos).
      if (/^(TH_|GLASS)/i.test(String(node.name || ''))) return false;
      return true;
    };

    let totalTris = 0;
    for (const node of nodes) {
      if (!usarNo(node)) continue;
      for (const prim of meshes[node.mesh].primitives || []) {
        if (prim.mode !== undefined && prim.mode !== 4) continue;
        if (!prim.indices || !prim.attributes || prim.attributes.POSITION == null) continue;
        const accI = json.accessors[prim.indices];
        if (accI) totalTris += Math.floor(accI.count / 3);
      }
    }
    const tris = new Float32Array(totalTris * 9);
    let o = 0;
    for (const node of nodes) {
      if (!usarNo(node)) continue;
      const mat = Array.isArray(node.matrix) && node.matrix.length === 16 ? node.matrix : null;
      for (const prim of meshes[node.mesh].primitives || []) {
        if (prim.mode !== undefined && prim.mode !== 4) continue;
        if (!prim.indices || !prim.attributes || prim.attributes.POSITION == null) continue;
        const pos = lerPos(prim.attributes.POSITION);
        const idx = lerIdx(prim.indices);
        if (!idx) continue;
        for (let k = 0; k + 2 < idx.length; k += 3) {
          for (let j = 0; j < 3; j++) {
            const p = idx[k + j] * 3;
            let x = pos[p], y = pos[p + 1], z = pos[p + 2];
            if (mat) {
              const tx = mat[0] * x + mat[4] * y + mat[8] * z + mat[12];
              const ty = mat[1] * x + mat[5] * y + mat[9] * z + mat[13];
              const tz = mat[2] * x + mat[6] * y + mat[10] * z + mat[14];
              x = tx; y = ty; z = tz;
            }
            tris[o++] = x; tris[o++] = y; tris[o++] = z;
          }
        }
      }
    }
    return tris.subarray(0, o);
  }

  function rayAabb(ox, oy, oz, dx, dy, dz, mnx, mny, mnz, mxx, mxy, mxz, tmax) {
    let tmin = 0;
    let tmx = tmax;
    if (Math.abs(dx) < 1e-9) {
      if (ox < mnx || ox > mxx) return false;
    } else {
      const inv = 1 / dx;
      let t1 = (mnx - ox) * inv, t2 = (mxx - ox) * inv;
      if (t1 > t2) { const t = t1; t1 = t2; t2 = t; }
      if (t1 > tmin) tmin = t1;
      if (t2 < tmx) tmx = t2;
      if (tmin > tmx) return false;
    }
    if (Math.abs(dy) < 1e-9) {
      if (oy < mny || oy > mxy) return false;
    } else {
      const inv = 1 / dy;
      let t1 = (mny - oy) * inv, t2 = (mxy - oy) * inv;
      if (t1 > t2) { const t = t1; t1 = t2; t2 = t; }
      if (t1 > tmin) tmin = t1;
      if (t2 < tmx) tmx = t2;
      if (tmin > tmx) return false;
    }
    if (Math.abs(dz) < 1e-9) {
      if (oz < mnz || oz > mxz) return false;
    } else {
      const inv = 1 / dz;
      let t1 = (mnz - oz) * inv, t2 = (mxz - oz) * inv;
      if (t1 > t2) { const t = t1; t1 = t2; t2 = t; }
      if (t1 > tmin) tmin = t1;
      if (t2 < tmx) tmx = t2;
      if (tmin > tmx) return false;
    }
    return true;
  }

  function rayTri(ox, oy, oz, dx, dy, dz, tri, o, tmax) {
    const ax = tri[o], ay = tri[o + 1], az = tri[o + 2];
    const e1x = tri[o + 3] - ax, e1y = tri[o + 4] - ay, e1z = tri[o + 5] - az;
    const e2x = tri[o + 6] - ax, e2y = tri[o + 7] - ay, e2z = tri[o + 8] - az;
    const px = dy * e2z - dz * e2y;
    const py = dz * e2x - dx * e2z;
    const pz = dx * e2y - dy * e2x;
    const det = e1x * px + e1y * py + e1z * pz;
    if (Math.abs(det) < 1e-8) return false;
    const inv = 1 / det;
    const tx = ox - ax, ty = oy - ay, tz = oz - az;
    const u = (tx * px + ty * py + tz * pz) * inv;
    if (u < 0 || u > 1) return false;
    const qx = ty * e1z - tz * e1y;
    const qy = tz * e1x - tx * e1z;
    const qz = tx * e1y - ty * e1x;
    const v = (dx * qx + dy * qy + dz * qz) * inv;
    if (v < 0 || u + v > 1) return false;
    const t = (e2x * qx + e2y * qy + e2z * qz) * inv;
    return t > 0.02 && t < tmax;
  }

  function construirBvh(tri) {
    const n = Math.floor(tri.length / 9);
    if (!n) return null;
    const ordem = new Int32Array(n);
    const cx = new Float32Array(n), cy = new Float32Array(n), cz = new Float32Array(n);
    const tminx = new Float32Array(n), tminy = new Float32Array(n), tminz = new Float32Array(n);
    const tmaxx = new Float32Array(n), tmaxy = new Float32Array(n), tmaxz = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      ordem[i] = i;
      const o = i * 9;
      const x0 = tri[o], y0 = tri[o + 1], z0 = tri[o + 2];
      const x1 = tri[o + 3], y1 = tri[o + 4], z1 = tri[o + 5];
      const x2 = tri[o + 6], y2 = tri[o + 7], z2 = tri[o + 8];
      tminx[i] = Math.min(x0, x1, x2); tmaxx[i] = Math.max(x0, x1, x2);
      tminy[i] = Math.min(y0, y1, y2); tmaxy[i] = Math.max(y0, y1, y2);
      tminz[i] = Math.min(z0, z1, z2); tmaxz[i] = Math.max(z0, z1, z2);
      cx[i] = (tminx[i] + tmaxx[i]) * 0.5;
      cy[i] = (tminy[i] + tmaxy[i]) * 0.5;
      cz[i] = (tminz[i] + tmaxz[i]) * 0.5;
    }
    const maxNos = Math.max(1, n * 2 + 1);
    const nminx = new Float32Array(maxNos), nminy = new Float32Array(maxNos), nminz = new Float32Array(maxNos);
    const nmaxx = new Float32Array(maxNos), nmaxy = new Float32Array(maxNos), nmaxz = new Float32Array(maxNos);
    const esq = new Int32Array(maxNos), dir = new Int32Array(maxNos);
    const ini = new Int32Array(maxNos), qtd = new Int32Array(maxNos);
    esq.fill(-1); dir.fill(-1);
    let nos = 0;
    const FOLHA = 12;

    function construir(s, e) {
      const idx = nos++;
      let mnx = Infinity, mny = Infinity, mnz = Infinity;
      let mxx = -Infinity, mxy = -Infinity, mxz = -Infinity;
      for (let k = s; k < e; k++) {
        const i = ordem[k];
        if (tminx[i] < mnx) mnx = tminx[i]; if (tmaxx[i] > mxx) mxx = tmaxx[i];
        if (tminy[i] < mny) mny = tminy[i]; if (tmaxy[i] > mxy) mxy = tmaxy[i];
        if (tminz[i] < mnz) mnz = tminz[i]; if (tmaxz[i] > mxz) mxz = tmaxz[i];
      }
      nminx[idx] = mnx; nminy[idx] = mny; nminz[idx] = mnz;
      nmaxx[idx] = mxx; nmaxy[idx] = mxy; nmaxz[idx] = mxz;
      ini[idx] = s; qtd[idx] = e - s;
      if (e - s <= FOLHA) return idx;
      let cminx = Infinity, cmaxx = -Infinity;
      let cminy = Infinity, cmaxy = -Infinity;
      let cminz = Infinity, cmaxz = -Infinity;
      for (let k = s; k < e; k++) {
        const i = ordem[k];
        if (cx[i] < cminx) cminx = cx[i]; if (cx[i] > cmaxx) cmaxx = cx[i];
        if (cy[i] < cminy) cminy = cy[i]; if (cy[i] > cmaxy) cmaxy = cy[i];
        if (cz[i] < cminz) cminz = cz[i]; if (cz[i] > cmaxz) cmaxz = cz[i];
      }
      const ex = cmaxx - cminx, ey = cmaxy - cminy, ez = cmaxz - cminz;
      const eixo = ex >= ey && ex >= ez ? cx : (ey >= ez ? cy : cz);
      const arr = Array.from(ordem.subarray(s, e));
      arr.sort(function (a, b) { return eixo[a] - eixo[b]; });
      for (let k = 0; k < arr.length; k++) ordem[s + k] = arr[k];
      const mid = (s + e) >> 1;
      esq[idx] = construir(s, mid);
      dir[idx] = construir(mid, e);
      return idx;
    }
    construir(0, n);

    function bloqueado(ox, oy, oz, dx, dy, dz, limite) {
      const pilha = new Int32Array(64);
      let sp = 0;
      pilha[sp++] = 0;
      while (sp > 0) {
        const idx = pilha[--sp];
        if (!rayAabb(ox, oy, oz, dx, dy, dz, nminx[idx], nminy[idx], nminz[idx], nmaxx[idx], nmaxy[idx], nmaxz[idx], limite)) continue;
        if (esq[idx] < 0) {
          const s = ini[idx], e = s + qtd[idx];
          for (let k = s; k < e; k++) {
            if (rayTri(ox, oy, oz, dx, dy, dz, tri, ordem[k] * 9, limite)) return true;
          }
        } else if (sp < 62) {
          pilha[sp++] = esq[idx];
          pilha[sp++] = dir[idx];
        }
      }
      return false;
    }
    return { bloqueado: bloqueado, tris: n };
  }

  function pontoVisivel(origem, alvo, margem) {
    if (!colBvh) return true;
    const rx = alvo[0] - origem[0], ry = alvo[1] - origem[1], rz = alvo[2] - origem[2];
    const dist = Math.hypot(rx, ry, rz);
    if (!(dist > 0.5)) return true;
    const inv = 1 / dist;
    const limite = dist - (margem == null ? 0.12 : margem);
    if (limite <= 0.05) return true;
    return !colBvh.bloqueado(origem[0], origem[1], origem[2], rx * inv, ry * inv, rz * inv, limite);
  }

  // ---------------------------------------------------------------------------
  // Aimbot usando o input do proprio jogo (MouseEvent sintetico em document)
  // ---------------------------------------------------------------------------
  let cacheSens = { t: -1e9, val: 0.5, baseFov: 70, inv: false };

  function pRadAtual(proj, cfgSens) {
    const baseFovRad = (Number.isFinite(cfgSens.baseFov) ? cfgSens.baseFov : 70) * Math.PI / 180;
    const fovy = proj[5] > 0 ? 2 * Math.atan(1 / proj[5]) : baseFovRad;
    const d = Math.min(1, Math.max(0.1, Math.tan(fovy / 2) / Math.tan(baseFovRad / 2)));
    return Math.max(0.0002, cfgSens.val * 0.005 * d);
  }

  function lerConfigSensibilidade() {
    const agora = performance.now();
    if (agora - cacheSens.t < 500) return cacheSens;
    let sens = Number.isFinite(runtimeCfg.aimbot_sens) ? runtimeCfg.aimbot_sens : 0.5;
    let baseFov = 70;
    let inv = false;
    try {
      const raw = localStorage.getItem('pb.settings');
      if (raw) {
        const st = JSON.parse(raw);
        if (st && Number.isFinite(st.fov)) baseFov = Math.min(80, Math.max(35, st.fov));
        if (st && typeof st.invertMouse === 'boolean') inv = st.invertMouse;
        if (st && Number.isFinite(st.sensitivity)) {
          if (st.sensVer === 2) {
            sens = st.sensitivity;
          } else {
            const e = st.sensitivity;
            sens = e === 50 ? 0.5 : Math.min(1.2, Math.max(0.1, Math.round(0.0022 * Math.pow(2, (e - 50) / 25) / 0.005 * 100) / 100));
          }
        }
      }
    } catch (_) {}
    if (!(sens > 0.01)) sens = 0.5;
    cacheSens = { t: agora, val: sens, baseFov: baseFov, inv: inv };
    return cacheSens;
  }

  function teclaAimbotPressionada() {
    const t = String(runtimeCfg.aimbot_tecla || 'MOUSE1').trim().toUpperCase();
    if (t === 'AUTO') return true; // AUTO: mira sem nenhuma tecla pressionada
    if (t === 'MOUSE1' || t === 'MOUSELEFT' || t === 'LMB') return mouse1Abaixo;
    if (t === 'MOUSE4' || t === 'XBUTTON1') return mouse4Abaixo;
    let code = '';
    if (t === 'SHIFT') code = 'ShiftLeft';
    else if (t === 'CTRL' || t === 'CONTROL') code = 'ControlLeft';
    else if (t === 'ALT') code = 'AltLeft';
    else if (t === 'SPACE') code = 'Space';
    else if (t === 'CAPSLOCK') code = 'CapsLock';
    else if (t.length === 1) code = 'Key' + t;
    else code = t;
    if (teclasAbaixo.has(code)) return true;
    if (code === 'ShiftLeft' && teclasAbaixo.has('ShiftRight')) return true;
    if (code === 'ControlLeft' && teclasAbaixo.has('ControlRight')) return true;
    if (code === 'AltLeft' && teclasAbaixo.has('AltRight')) return true;
    return false;
  }

  function dispararMouseRelativo(dx, dy) {
    if (!Number.isFinite(dx) || !Number.isFinite(dy)) return;
    if (Math.abs(dx) < 0.001 && Math.abs(dy) < 0.001) return;
    let ev = null;
    try {
      ev = new MouseEvent('mousemove', {
        bubbles: true, cancelable: false, view: window,
        movementX: dx, movementY: dy,
      });
    } catch (_) {
      try { ev = new MouseEvent('mousemove', { bubbles: true, cancelable: false, view: window }); } catch (_) { ev = null; }
    }
    if (!ev) return;
    if (ev.movementX !== dx || ev.movementY !== dy) {
      try { Object.defineProperty(ev, 'movementX', { value: dx, configurable: true }); } catch (_) {}
      try { Object.defineProperty(ev, 'movementY', { value: dy, configurable: true }); } catch (_) {}
    }
    const alvoEv = document.body || document;
    try { alvoEv.dispatchEvent(ev); } catch (_) {}
  }

  function sortearBoneAimbot() {
    try {
      const buf = new Uint32Array(1);
      crypto.getRandomValues(buf); // nao toca em Math.random
      return BONES_AIMBOT[buf[0] % BONES_AIMBOT.length];
    } catch (_) {
      return BONES_AIMBOT[Math.floor(Math.random() * BONES_AIMBOT.length)];
    }
  }

  function alturaOssoAimbot(pos, slot) {
    let osso = String(runtimeCfg.aimbot_osso || 'peito').toLowerCase();
    const crouch = pos && pos.crouch === true;
    if (osso === 'aleatorio' || osso === 'aleatório' || osso === 'random') {
      const chave = slot == null ? -1 : slot;
      osso = ossoAleatorioPorSlot.get(chave);
      if (!osso) {
        osso = sortearBoneAimbot();
        ossoAleatorioPorSlot.set(chave, osso);
      }
    }
    if (osso === 'cabeca') return crouch ? 1.08 : 1.63;
    if (osso === 'pescoco') return crouch ? 0.98 : 1.45;
    if (osso === 'barriga') return crouch ? 0.65 : 0.95;
    return crouch ? 0.78 : 1.18; // peito
  }

  function modoAimbotAtual() {
    const raw = String(runtimeCfg.aimbot_modo || '').trim().toLowerCase();
    if (raw === 'silent' || raw === 'silencioso' || raw === 'silent_aim') return 'silent';
    if (raw === 'normal' || raw === 'mirar' || raw === 'mira') return 'normal';
    if (raw === 'off' || raw === 'desligado' || raw === 'inativo' || raw === 'none') return 'off';
    // Fallback para configuracoes antigas sem aimbot_modo.
    return runtimeCfg.aimbot_ativo === true ? 'normal' : 'off';
  }

  function aimbotLigado() {
    if (runtimeCfg.aimbot_ativo !== true) return false;
    const modo = modoAimbotAtual();
    if (modo !== 'normal' && modo !== 'silent') return false;
    const osso = String(runtimeCfg.aimbot_osso || '').trim().toLowerCase();
    return osso !== '' && osso !== 'off' && osso !== 'desligado' && osso !== 'inativo' && osso !== 'none';
  }

  function selecionarAlvoAimbot(origem, view, proj, rect, meuTime, posicoes) {
    const soVisiveis = runtimeCfg.mostrar_apenas_visiveis !== false;
    if (soVisiveis && !colBvh) return null; // exige colisao carregada para respeitar paredes

    const centroX = rect.left + rect.width * 0.5;
    const centroY = rect.top + rect.height * 0.5;
    const maxDist = Number.isFinite(runtimeCfg.distancia_max) ? runtimeCfg.distancia_max : 0;
    const aimFov = Number.isFinite(runtimeCfg.aimbot_fov) ? runtimeCfg.aimbot_fov : 180;
    const cands = [];
    for (const par of posicoes) {
      const slot = par[0];
      const pos = par[1];
      if (estaMorto(pos, null)) continue;
      if (runtimeCfg.free_for_all !== true && meuTime != null && Number.isFinite(pos.team) && pos.team === meuTime) continue;
      const dist3d = Math.hypot(pos.x - origem[0], pos.y - origem[1], pos.z - origem[2]);
      if (maxDist > 0 && dist3d > maxDist) continue;
      const altura = alturaOssoAimbot(pos, slot);
      const ax = pos.x, ay = pos.y + altura, az = pos.z;
      const vx = view[0] * ax + view[4] * ay + view[8] * az + view[12];
      const vy = view[1] * ax + view[5] * ay + view[9] * az + view[13];
      const vz = view[2] * ax + view[6] * ay + view[10] * az + view[14];
      if (!(vz < 0)) continue;
      const ponto = projetar(view, proj, ax, ay, az, rect);
      if (!ponto) continue;
      const distPx = Math.hypot(ponto.x - centroX, ponto.y - centroY);
      if (distPx > aimFov) continue;
      cands.push({ slot: slot, vx: vx, vy: vy, vz: vz, distPx: distPx, ponto: [ax, ay, az] });
    }
    if (!cands.length) return null;
    cands.sort(function (a, b) { return a.distPx - b.distPx; });
    for (const c of cands) {
      if (soVisiveis && !pontoVisivel(origem, c.ponto, 0.12)) continue;
      return c;
    }
    return null;
  }

  function rectCanvasAimbot() {
    const cj = (glCanvas && canvasVisivel(glCanvas)) ? glCanvas : obterCanvasJogo();
    if (cj) {
      try {
        const r = cj.getBoundingClientRect();
        if (r.width > 0 && r.height > 0) return { left: r.left, top: r.top, width: r.width, height: r.height };
      } catch (_) {}
    }
    return { left: 0, top: 0, width: window.innerWidth, height: window.innerHeight };
  }

  function timeLocalAimbot(g, room) {
    const peloSlot = timeDoSlot(obterSlots(room), obterMeuSlot(room));
    if (peloSlot != null) return peloSlot;
    try {
      if (g && g.me && Number.isFinite(g.me.team)) return g.me.team;
    } catch (_) {}
    return null;
  }

  // Escolhe o alvo no instante do disparo (Silent) usando a camera atual do
  // jogo e as posicoes interpoladas recem-coletadas da rede.
  function direcaoAlvoSilent(origemVec, arma) {
    if (!origemVec || !Number.isFinite(origemVec.x) || !Number.isFinite(origemVec.y) || !Number.isFinite(origemVec.z)) return null;
    const g = jogoRef;
    const cam = g && g.camera;
    const room = obterSala();
    if (!cam || !room) return null;
    try { if (typeof cam.updateMatrixWorld === 'function') cam.updateMatrixWorld(); } catch (_) {}
    const view = cam.matrixWorldInverse && cam.matrixWorldInverse.elements;
    const proj = cam.projectionMatrix && cam.projectionMatrix.elements;
    if (!view || !proj) return null;
    const rect = rectCanvasAimbot();
    if (!(rect.width > 0 && rect.height > 0)) return null;
    const posicoes = coletarPosicoesNet(room);
    if (!posicoes || !posicoes.size) return null;
    const origem = [origemVec.x, origemVec.y, origemVec.z];
    const alvo = selecionarAlvoAimbot(origem, view, proj, rect, timeLocalAimbot(g, room), posicoes);
    if (!alvo || !alvo.ponto) return null;
    const dir = origemVec.clone();
    dir.set(alvo.ponto[0], alvo.ponto[1], alvo.ponto[2]);
    dir.sub(origemVec);
    if (!(dir.lengthSq() > 1e-8)) return null;
    dir.normalize();
    return dir;
  }

  // Ponto final do tracer na direcao original da mira (sem hitL, sem
  // damageProp e sem efeitos): mantem o rastro de bala "silencioso".
  function pontoVisualTiroSilent(ws, arma, origemVec, direcaoVec) {
    if (!ws || !origemVec || !direcaoVec) return null;
    let distParede = 300;
    let pontoParede = null;
    try {
      if (typeof ws.castWorld === 'function') {
        const parede = ws.castWorld(origemVec, direcaoVec, 300);
        if (parede && Number.isFinite(parede.dist) && parede.dist >= 0) {
          distParede = parede.dist;
          pontoParede = parede.point || null;
        }
      }
    } catch (_) {}
    let distChar = Infinity;
    try {
      const alcance = (arma && Number.isFinite(arma.range) && arma.range > 0) ? arma.range : 300;
      const limite = Math.min(distParede, alcance);
      if (limite > 0.05 && typeof ws.castChars === 'function') {
        const chars = ws.castChars(origemVec, direcaoVec, limite, false);
        if (chars && chars.length && Number.isFinite(chars[0].dist)) distChar = chars[0].dist;
      }
    } catch (_) {}
    try {
      if (distChar <= distParede) return origemVec.clone().addScaledVector(direcaoVec, distChar);
      if (pontoParede && typeof pontoParede.clone === 'function') return pontoParede.clone();
      return origemVec.clone().addScaledVector(direcaoVec, distParede);
    } catch (_) {
      return null;
    }
  }

  const silentHooks = new WeakMap();

  function origemCameraSilent(cam) {
    try {
      if (!cam || !cam.position || typeof cam.position.clone !== 'function') return null;
      const alvo = cam.position.clone();
      if (typeof cam.getWorldPosition === 'function') return cam.getWorldPosition(alvo);
      return alvo;
    } catch (_) {
      return null;
    }
  }

  function garantirHookSilent(ws) {
    if (!ws || silentHooks.has(ws)) return;
    const temTrace = typeof ws.traceBullet === 'function';
    const temKunai = typeof ws.throwKunai === 'function';
    if (!temTrace && !temKunai) return;

    const registro = { trace: null, kunai: null };
    silentHooks.set(ws, registro);
    try {
      if (temTrace) {
        const original = ws.traceBullet;
        const tinhaProprio = Object.prototype.hasOwnProperty.call(ws, 'traceBullet');
        const wrapper = function (arma, origem, direcao) {
          let dirAlvo = null;
          let pontoVisual = null;
          try {
            if (modoAimbotAtual() === 'silent' && aimbotLigado() &&
                teclaAimbotPressionada() && document.pointerLockElement) {
              dirAlvo = direcaoAlvoSilent(origem, arma);
              if (dirAlvo) pontoVisual = pontoVisualTiroSilent(this, arma, origem, direcao);
            }
          } catch (_) {
            dirAlvo = null;
            pontoVisual = null;
          }
          if (dirAlvo && pontoVisual) {
            // Trace real na direcao do alvo: hitL -> applyHit -> dano/servidor.
            // Vale para todos os pellets da escopeta (cada chamada redireciona).
            original.call(this, arma, origem, dirAlvo);
            // O tracer do db.shoot usa o retorno; devolvemos o ponto da mira.
            return pontoVisual;
          }
          return original.call(this, arma, origem, direcao);
        };
        ws.traceBullet = wrapper;
        registro.trace = { original: original, wrapper: wrapper, tinhaProprio: tinhaProprio };
      }

      if (temKunai) {
        const originalKunai = ws.throwKunai;
        const tinhaKunaiProprio = Object.prototype.hasOwnProperty.call(ws, 'throwKunai');
        const kunaiWrapper = function (arma, secundario) {
          let origemVec = null;
          let dirAlvo = null;
          try {
            if (modoAimbotAtual() === 'silent' && aimbotLigado() &&
                teclaAimbotPressionada() && document.pointerLockElement) {
              const cam = this.ctx && this.ctx.camera;
              origemVec = origemCameraSilent(cam);
              if (origemVec) dirAlvo = direcaoAlvoSilent(origemVec, arma);
            }
          } catch (_) {
            origemVec = null;
            dirAlvo = null;
          }
          if (!origemVec || !dirAlvo) return originalKunai.call(this, arma, secundario);

          const ctx = this.ctx;
          const camReal = ctx && ctx.camera;
          const hitLReal = this.hitL;
          const antes = Array.isArray(this.kunai) ? this.kunai.length : 0;
          let visualOk = false;
          try {
            // 1) Passe visual na mira: o cast original roda sem hitL (sem dano/hit).
            this.hitL = [];
            originalKunai.call(this, arma, secundario);
            visualOk = true;
          } catch (_) {
            visualOk = false;
          } finally {
            this.hitL = hitLReal;
          }
          if (!visualOk) return originalKunai.call(this, arma, secundario);

          try {
            // 2) Hit real na direcao do alvo: mesma logica original (Ho,
            // bulletDamage, hitL, efeitos) com uma camera temporaria que aponta
            // para o osso; o objeto visual extra e removido no finally.
            if (ctx) {
              ctx.camera = {
                getWorldPosition: function (out) {
                  if (out && typeof out.copy === 'function') return out.copy(origemVec);
                  return origemVec.clone();
                },
                getWorldDirection: function (out) {
                  if (out && typeof out.copy === 'function') return out.copy(dirAlvo);
                  return dirAlvo.clone();
                },
              };
            }
            this.hitL = hitLReal;
            originalKunai.call(this, arma, secundario);
          } catch (_) {
            // Nao deixa uma falha do passe real derrubar o arremesso visual.
          } finally {
            if (ctx) ctx.camera = camReal;
            this.hitL = hitLReal;
            try {
              if (Array.isArray(this.kunai)) {
                for (let i = antes + 1; i < this.kunai.length; i++) {
                  const g = this.kunai[i] && this.kunai[i].g;
                  if (g && typeof g.removeFromParent === 'function') g.removeFromParent();
                }
                if (this.kunai.length > antes + 1) this.kunai.length = antes + 1;
              }
            } catch (_) {}
          }
        };
        ws.throwKunai = kunaiWrapper;
        registro.kunai = { original: originalKunai, wrapper: kunaiWrapper, tinhaProprio: tinhaKunaiProprio };
      }
    } catch (_) {
      removerHookSilent(ws);
    }
  }

  function removerHookSilent(ws) {
    if (!ws) return;
    const h = silentHooks.get(ws);
    if (!h) return;
    try {
      if (h.trace && ws.traceBullet === h.trace.wrapper) {
        if (h.trace.tinhaProprio) ws.traceBullet = h.trace.original;
        else delete ws.traceBullet;
      }
    } catch (_) {}
    try {
      if (h.kunai && ws.throwKunai === h.kunai.wrapper) {
        if (h.kunai.tinhaProprio) ws.throwKunai = h.kunai.original;
        else delete ws.throwKunai;
      }
    } catch (_) {}
    silentHooks.delete(ws);
  }

  function sincronizarHookSilent(ws) {
    if (!ws) return;
    if (modoAimbotAtual() === 'silent') garantirHookSilent(ws);
    else removerHookSilent(ws);
  }

  // ---------------------------------------------------------------------------
  // Movimento e Wallshot
  // ---------------------------------------------------------------------------
  // ShadowCat: anda para dentro/dentro das paredes. O controlador de
  // personagem do jogo roda so no eixo Y (preserva chao/gravidade); X/Z seguem
  // livres, entao paredes nao bloqueiam.
  // Fly: alem do mesmo bypass horizontal, o update do jogador troca o Y por
  // subida/descida (Space sobe, Ctrl desce) sem gravidade, mantendo o WASD e a
  // velocidade de corrida do jogo no plano horizontal.
  // Wallshot: castWorld devolve null durante o tiro, entao traceBullet ignora
  // paredes e castChars passa a atingir inimigos do outro lado.
  const VOO_VEL = 8.0;
  const movimentoHooks = new WeakMap();
  const wallshotHooks = new WeakMap();

  function shadowcatAtivo() { return runtimeCfg.shadowcat === true; }
  function vooAtivo() { return runtimeCfg.fly === true; }
  function wallshotAtivo() { return runtimeCfg.wallshot === true; }

  // Cheats classicos da aba EXTRA (escalas 1.00 = original).
  function escalaIntervalo(v, min, max) {
    const n = Number(v);
    if (!Number.isFinite(n)) return 1;
    return Math.min(max, Math.max(min, n));
  }
  function semFlashAtivo() { return runtimeCfg.no_flash === true; }
  function velocidadeEscala() { return escalaIntervalo(runtimeCfg.velocidade_escala, 1, 3); }
  function saltoEscala() { return escalaIntervalo(runtimeCfg.salto_escala, 1, 3); }
  function cadenciaEscala() { return escalaIntervalo(runtimeCfg.cadencia_escala, 1, 3); }
  function recargaEscala() { return escalaIntervalo(runtimeCfg.recarga_escala, 1, 3); }
  function facaAlcance() { return escalaIntervalo(runtimeCfg.alcance_faca, 1, 4); }
  function municaoInfinita() { return runtimeCfg.municao_infinita === true; }
  function rpgKillerAtivo() { return runtimeCfg.rpg_killer === true; }
  function teleporteBombaAtivo() { return runtimeCfg.teleport_bomb === true; }
  function pauseToKillAtivo() { return runtimeCfg.pause_to_kill === true; }
  function c4AnywhereAtivo() { return runtimeCfg.c4_anywhere === true; }
  function defuseAnywhereAtivo() { return runtimeCfg.defuse_anywhere === true; }
  function autoshotAtivo() {
    const t = String(runtimeCfg.autoshot || 'off').trim().toLowerCase();
    return t !== '' && t !== 'off' && t !== 'desligado' && t !== 'inativo' && t !== 'none';
  }
  function danoEscala() { return escalaIntervalo(runtimeCfg.dano_escala, 1, 10); }
  function multiFaca() {
    const n = Math.trunc(Number(runtimeCfg.multi_faca));
    return Number.isFinite(n) ? Math.min(5, Math.max(1, n)) : 1;
  }
  // Kunai / faca balistica (DualKnife Throw ou faca com needToLoadBullet):
  // meleeHit delega para throwKunai e nao deve ser repetida pelo Multi Knife.
  function ehKunaiMelee(def) {
    try {
      if (!def || def.family !== 'KNIFE') return false;
      if (def.className === 'DualKnife' && def.pb && def.pb.extType === 'Throw') return true;
      return !!(def.pb && def.pb.needToLoadBullet && Number(def.pb.loadBullet) > 0);
    } catch (_) {
      return false;
    }
  }
  function facaRapida() { return escalaIntervalo(runtimeCfg.faca_rapida, 1, 5); }
  function trocaRapida() { return escalaIntervalo(runtimeCfg.troca_rapida, 1, 5); }
  function bombaRapida() { return escalaIntervalo(runtimeCfg.bomba_rapida, 1, 5); }
  function noSmokeAtivo() { return runtimeCfg.no_smoke === true; }
  function autoRespawnAtivo() { return runtimeCfg.auto_respawn === true; }
  function semDanoQuedaAtivo() { return runtimeCfg.sem_dano_queda === true; }
  function autoKillAtivo() { return runtimeCfg.auto_kill === true; }
  function weaponHackId() {
    const n = Number(runtimeCfg.weapon_hack_id);
    return Number.isFinite(n) && n > 0 ? Math.trunc(n) : 0;
  }
  const saltosEscalados = new WeakSet();

  function garantirHookMovimento(player) {
    if (!player || movimentoHooks.has(player)) return;
    const ctrl = player.controller;
    if (!ctrl || typeof ctrl.computeColliderMovement !== 'function' ||
        typeof ctrl.computedMovement !== 'function' || typeof player.update !== 'function') return;

    const reg = {
      ctrl: ctrl, compute: null, mov: null, update: null, moveSpeed: null, corrigir: null,
      desejado: null, bypass: false,
    };
    const ctrlTemCompute = Object.prototype.hasOwnProperty.call(ctrl, 'computeColliderMovement');
    const ctrlTemMov = Object.prototype.hasOwnProperty.call(ctrl, 'computedMovement');
    const playerTemUpdate = Object.prototype.hasOwnProperty.call(player, 'update');
    const playerTemCorrigir = typeof player.correctDedicatedFeet === 'function' &&
      Object.prototype.hasOwnProperty.call(player, 'correctDedicatedFeet');
    const playerTemMoveSpeed = typeof player.moveSpeed === 'function' &&
      Object.prototype.hasOwnProperty.call(player, 'moveSpeed');

    const computeOrig = ctrl.computeColliderMovement;
    const movOrig = ctrl.computedMovement;
    const updateOrig = player.update;
    const corrigirOrig = typeof player.correctDedicatedFeet === 'function' ? player.correctDedicatedFeet : null;
    const moveSpeedOrig = typeof player.moveSpeed === 'function' ? player.moveSpeed : null;

    const computeWrapper = function (collider, desejado, flags, grupos, filtro) {
      let livre = false;
      try { livre = shadowcatAtivo() || vooAtivo(); } catch (_) {}
      if (livre && desejado && Number.isFinite(desejado.x) && Number.isFinite(desejado.y) &&
          Number.isFinite(desejado.z)) {
        reg.bypass = true;
        reg.desejado = { x: desejado.x, y: desejado.y, z: desejado.z };
        // Sonda original so no eixo Y: mantem grounded/queda/agachar.
        return computeOrig.call(this, collider, { x: 0, y: desejado.y, z: 0 }, flags, grupos, filtro);
      }
      reg.bypass = false;
      reg.desejado = null;
      return computeOrig.call(this, collider, desejado, flags, grupos, filtro);
    };
    const movWrapper = function () {
      const r = movOrig.call(this);
      if (reg.bypass && reg.desejado) {
        return { x: reg.desejado.x, y: r.y, z: reg.desejado.z };
      }
      return r;
    };
    const moveSpeedWrapper = moveSpeedOrig ? function (a, b) {
      const v = moveSpeedOrig.call(this, a, b);
      try {
        // Velocidade: multiplica a velocidade de corrida/andar calculada pelo
        // jogo (vale tambem para o Fly, que usa moveSpeed(0, 1)).
        const f = velocidadeEscala();
        if (f > 1 && Number.isFinite(v)) return v * f;
      } catch (_) {}
      return v;
    } : null;
    const updateWrapper = function (dt, opts) {
      let voando = false;
      let fatorSalto = 1;
      try {
        voando = vooAtivo();
        fatorSalto = saltoEscala();
      } catch (_) {}
      if (voando) {
        const body = this.body;
        let yAntes = 0;
        try { yAntes = body.translation().y; } catch (_) {}
        try {
          // Como se estivesse no chao: no ar o acelerador do jogo fica parado,
          // entao o WASD nao sairia do lugar. O Y e substituido depois.
          this.grounded = true;
          const v = Number(typeof this.moveSpeed === 'function' ? this.moveSpeed(0, 1) : 0);
          this.maxSpeed = (Number.isFinite(v) && v > 0) ? v : 5.5;
          this.jump = null;
        } catch (_) {}
        updateOrig.call(this, dt, opts);
        try {
          const subir = teclasAbaixo.has('Space');
          const descer = teclasAbaixo.has('ControlLeft') || teclasAbaixo.has('ControlRight');
          let dy = 0;
          if (subir && !descer) dy = VOO_VEL * dt;
          else if (descer && !subir) dy = -VOO_VEL * dt;
          const prox = body.nextTranslation();
          // Mantem X/Z do update (WASD) e troca o Y: sobe, desce ou paira.
          body.setNextKinematicTranslation({ x: prox.x, y: yAntes + dy, z: prox.z });
          this.velocity.y = 0;
          this.grounded = false;
          this.jump = null;
          this.fallT = 0;
          this.fallPrev = 0;
          this.takeoffY = yAntes + dy;
        } catch (_) {}
        return 0; // sem dano de queda durante o voo
      }
      const retorno = updateOrig.call(this, dt, opts);
      try {
        // Super Salto: o jogo cria this.jump = au(...) com height/halfTime;
        // ru(jump, t) = height * sin(...), entao multiplicar height uma unica
        // vez por pulo aumenta a altura sem acumular quadro a quadro.
        if (fatorSalto > 1 && this.jump && !saltosEscalados.has(this.jump)) {
          saltosEscalados.add(this.jump);
          if (Number.isFinite(this.jump.height)) this.jump.height *= fatorSalto;
        }
      } catch (_) {}
      // Com Super Salto ativo (ou "Sem dano de queda") zera o dano de queda
      // (P2P/treino) devolvendo 0 no lugar do dano calculado pelo jogo.
      let semQueda = false;
      try { semQueda = semDanoQuedaAtivo(); } catch (_) {}
      return (fatorSalto > 1 || semQueda) ? 0 : retorno;
    };
    const corrigirWrapper = corrigirOrig ? function (feet) {
      try {
        // No ShadowCat/Fly ignora a correcao de posicao confirmada pelo
        // servidor dedicado, senao o jogador e puxado de volta.
        if (shadowcatAtivo() || vooAtivo()) return;
      } catch (_) {}
      return corrigirOrig.call(this, feet);
    } : null;

    try {
      ctrl.computeColliderMovement = computeWrapper;
      reg.compute = { original: computeOrig, wrapper: computeWrapper, tinhaProprio: ctrlTemCompute };
      ctrl.computedMovement = movWrapper;
      reg.mov = { original: movOrig, wrapper: movWrapper, tinhaProprio: ctrlTemMov };
      player.update = updateWrapper;
      reg.update = { original: updateOrig, wrapper: updateWrapper, tinhaProprio: playerTemUpdate };
      if (moveSpeedWrapper) {
        player.moveSpeed = moveSpeedWrapper;
        reg.moveSpeed = { original: moveSpeedOrig, wrapper: moveSpeedWrapper, tinhaProprio: playerTemMoveSpeed };
      }
      if (corrigirWrapper) {
        player.correctDedicatedFeet = corrigirWrapper;
        reg.corrigir = { original: corrigirOrig, wrapper: corrigirWrapper, tinhaProprio: playerTemCorrigir };
      }
    } catch (_) {
      try {
        if (reg.corrigir && player.correctDedicatedFeet === corrigirWrapper) {
          if (playerTemCorrigir) player.correctDedicatedFeet = corrigirOrig;
          else delete player.correctDedicatedFeet;
        }
      } catch (_) {}
      try {
        if (reg.moveSpeed && player.moveSpeed === moveSpeedWrapper) {
          if (playerTemMoveSpeed) player.moveSpeed = moveSpeedOrig;
          else delete player.moveSpeed;
        }
      } catch (_) {}
      try {
        if (reg.update && player.update === updateWrapper) {
          if (playerTemUpdate) player.update = updateOrig;
          else delete player.update;
        }
      } catch (_) {}
      try {
        if (reg.mov && ctrl.computedMovement === movWrapper) {
          if (ctrlTemMov) ctrl.computedMovement = movOrig;
          else delete ctrl.computedMovement;
        }
      } catch (_) {}
      try {
        if (reg.compute && ctrl.computeColliderMovement === computeWrapper) {
          if (ctrlTemCompute) ctrl.computeColliderMovement = computeOrig;
          else delete ctrl.computeColliderMovement;
        }
      } catch (_) {}
      return;
    }
    movimentoHooks.set(player, reg);
  }

  function removerHookMovimento(player) {
    if (!player) return;
    const h = movimentoHooks.get(player);
    if (!h) return;
    try {
      if (h.corrigir && player.correctDedicatedFeet === h.corrigir.wrapper) {
        if (h.corrigir.tinhaProprio) player.correctDedicatedFeet = h.corrigir.original;
        else delete player.correctDedicatedFeet;
      }
    } catch (_) {}
    try {
      if (h.moveSpeed && player.moveSpeed === h.moveSpeed.wrapper) {
        if (h.moveSpeed.tinhaProprio) player.moveSpeed = h.moveSpeed.original;
        else delete player.moveSpeed;
      }
    } catch (_) {}
    try {
      if (h.update && player.update === h.update.wrapper) {
        if (h.update.tinhaProprio) player.update = h.update.original;
        else delete player.update;
      }
    } catch (_) {}
    try {
      if (h.mov && h.ctrl.computedMovement === h.mov.wrapper) {
        if (h.mov.tinhaProprio) h.ctrl.computedMovement = h.mov.original;
        else delete h.ctrl.computedMovement;
      }
    } catch (_) {}
    try {
      if (h.compute && h.ctrl.computeColliderMovement === h.compute.wrapper) {
        if (h.compute.tinhaProprio) h.ctrl.computeColliderMovement = h.compute.original;
        else delete h.ctrl.computeColliderMovement;
      }
    } catch (_) {}
    movimentoHooks.delete(player);
  }

  function sincronizarMovimento() {
    try {
      const player = jogoRef && jogoRef.player;
      if (!player) return;
      if (shadowcatAtivo() || vooAtivo() || velocidadeEscala() > 1 || saltoEscala() > 1 ||
          semDanoQuedaAtivo()) {
        garantirHookMovimento(player);
      } else {
        removerHookMovimento(player);
      }
    } catch (_) {}
  }

  // Limite do castChars com Wallshot ligado. No jogo, traceBullet limita o
  // castChars ao alcance da arma (pistola/SMG 45-60 m, escopeta 65 m, AR
  // 100-160 m, sniper 160-210 m), mesmo sem parede no caminho. Com Wallshot o
  // limite sobe para o mesmo teto do castWorld do jogo (Wo = 300 m), entao o
  // alvo atras da parede so precisa estar dentro dos 300 m (o falloff por
  // distancia continua o mesmo).
  const ALCANCE_WALLSHOT = 300;
  const wallshotStats = {
    chamadas: 0, elevadas: 0, acertos: 0, ultimoLimite: null, ultimoHit: null,
  };

  function garantirHookWallshot(ws) {
    if (!ws || wallshotHooks.has(ws)) return;
    const temCastWorld = typeof ws.castWorld === 'function';
    const temCastChars = typeof ws.castChars === 'function';
    if (!temCastWorld && !temCastChars) return;
    const reg = { castWorld: null, castChars: null };
    wallshotHooks.set(ws, reg);
    try {
      if (temCastWorld) {
        const original = ws.castWorld;
        const tinhaProprio = Object.prototype.hasOwnProperty.call(ws, 'castWorld');
        const wrapper = function (origem, direcao, alcance, ignorar) {
          try { if (wallshotAtivo()) return null; } catch (_) {}
          return original.call(this, origem, direcao, alcance, ignorar);
        };
        ws.castWorld = wrapper;
        reg.castWorld = { original: original, wrapper: wrapper, tinhaProprio: tinhaProprio };
      }
      if (temCastChars) {
        const originalChars = ws.castChars;
        const tinhaCharsProprio = Object.prototype.hasOwnProperty.call(ws, 'castChars');
        const charsWrapper = function (origem, direcao, limite, multiplo) {
          let lim = limite;
          try {
            if (wallshotAtivo()) {
              wallshotStats.chamadas++;
              wallshotStats.ultimoLimite = Number.isFinite(limite) ? limite : null;
              if (Number.isFinite(lim) && lim < ALCANCE_WALLSHOT) {
                lim = ALCANCE_WALLSHOT;
                wallshotStats.elevadas++;
              }
            }
          } catch (_) {}
          const r = originalChars.call(this, origem, direcao, lim, multiplo);
          try {
            if (wallshotAtivo() && r && r.length) {
              wallshotStats.acertos++;
              wallshotStats.ultimoHit = { dist: r[0].dist, limite: lim };
            }
          } catch (_) {}
          return r;
        };
        ws.castChars = charsWrapper;
        reg.castChars = { original: originalChars, wrapper: charsWrapper, tinhaProprio: tinhaCharsProprio };
      }
    } catch (_) {
      removerHookWallshot(ws);
    }
  }

  function removerHookWallshot(ws) {
    if (!ws) return;
    const h = wallshotHooks.get(ws);
    if (!h) return;
    try {
      if (h.castWorld && ws.castWorld === h.castWorld.wrapper) {
        if (h.castWorld.tinhaProprio) ws.castWorld = h.castWorld.original;
        else delete ws.castWorld;
      }
    } catch (_) {}
    try {
      if (h.castChars && ws.castChars === h.castChars.wrapper) {
        if (h.castChars.tinhaProprio) ws.castChars = h.castChars.original;
        else delete ws.castChars;
      }
    } catch (_) {}
    wallshotHooks.delete(ws);
  }

  function sincronizarHookWallshot(ws) {
    if (!ws) return;
    if (wallshotAtivo()) garantirHookWallshot(ws);
    else removerHookWallshot(ws);
  }

  // ---------------------------------------------------------------------------
  // Cheats classicos da aba EXTRA (No Flash, Municao infinita, Long Knife)
  // ---------------------------------------------------------------------------
  // Todos sao propriedades proprias temporarias em `ws` (instancia `db` do
  // jogo), removidas quando o toggle correspondente esta desligado ou ao sair
  // da partida:
  // - confirmFlash/flashLocal: No Flash (nao chama Se.start -> sem blinded).
  // - shoot: Municao infinita (restaura slot.ammo logo apos o disparo real).
  // - meleeHit + castNormal: Long Knife (a sonda do meleeHit, limitada a
  //   min(range, 3) m, e multiplicada por alcance_faca; castWorld/castChars e
  //   o cast do kunai (limites > 3 m) nao sao alterados).
  // ---------------------------------------------------------------------------
  // RPG Killer
  // ---------------------------------------------------------------------------
  // Classico "RPG Killer": com o toggle ligado, ao arremessar um explosivo
  // (RPG7/RPG7Shell, K-400, K-413 etc. - family GRENADE, exceto C5/mina/flash/
  // smoke/heal), o projetil local e teleportado para o inimigo mais alinhado
  // com a mira e explode ali na hora, mesmo que o tiro tenha ido para o chao
  // ou para o proprio jogador. Usa o mesmo pipeline real (ws.explode ->
  // blastHits -> hitL -> applyHit).
  let rpgPendentes = [];

  function ehExplosivoRpg(def) {
    try {
      if (!def || def.family !== 'GRENADE') return false;
      const p = def.params || {};
      const src = String((def.pb && def.pb.src) || '');
      const nome = String(def.name || '');
      if (/Medical|Chocolate_Kit|Flash|Smoke|C5|Claymore|Mine|WP_/i.test(src)) return false;
      if (/mine|claymore|flash|smoke|medical|chocolate|c5/i.test(nome)) return false;
      const ct = def.classType;
      if (ct === 8 || ct === 12 || ct === 27 || ct === 28) return false;
      return Number(p.explosionRadius) > 0 && Number(p.damage) > 0;
    } catch (_) {
      return false;
    }
  }

  // Escolhe o inimigo vivo mais alinhado a frente da mira (maior dot com a
  // direcao da camera; desempate por distancia). Devolve tambem uma referencia
  // (slot da rede ou o proprio ator) para o Teleport Bomb continuar seguindo o
  // alvo enquanto a granada nao explode.
  function melhorAlvoNaMira(origemVec) {
    try {
      const g = jogoRef;
      if (!g || !origemVec || typeof origemVec.clone !== 'function') return null;
      const cam = g.camera;
      if (!cam || typeof cam.getWorldDirection !== 'function') return null;
      const fwd = cam.getWorldDirection(origemVec.clone());
      if (!fwd || !Number.isFinite(fwd.x)) return null;
      const ox = origemVec.x, oy = origemVec.y, oz = origemVec.z;
      const cands = [];
      const vistos = new Set();
      const room = obterSala();
      const meuTime = timeLocalAimbot(g, room);
      if (room) {
        const posicoes = coletarPosicoesNet(room);
        if (posicoes && posicoes.size) {
          for (const par of posicoes) {
            const slot = par[0], pos = par[1];
            if (!pos || estaMorto(pos, null)) continue;
            if (runtimeCfg.free_for_all !== true && meuTime != null &&
                Number.isFinite(pos.team) && pos.team === meuTime) continue;
            const chave = 's' + slot;
            if (vistos.has(chave)) continue;
            vistos.add(chave);
            cands.push({
              x: pos.x, y: pos.y, z: pos.z, crouch: pos.crouch === true,
              ref: { tipo: 'net', slot: slot },
            });
          }
        }
      }
      // Atores do jogo (bots/remotes) cobrem offline/treino e evitam depender
      // so de net.buffers.
      try {
        const atores = [];
        if (g.remotes && typeof g.remotes.values === 'function') {
          for (const a of g.remotes.values()) atores.push(a);
        }
        if (Array.isArray(g.bots)) {
          for (let i = 0; i < g.bots.length; i++) atores.push(g.bots[i]);
        }
        const tmp = {
          x: 0, y: 0, z: 0,
          set: function (x, y, z) { this.x = x; this.y = y; this.z = z; return this; },
          copy: function (v) { this.x = v.x; this.y = v.y; this.z = v.z; return this; },
        };
        for (let i = 0; i < atores.length; i++) {
          const ator = atores[i];
          if (!ator || ator.alive === false || typeof ator.feet !== 'function') continue;
          if (runtimeCfg.free_for_all !== true && meuTime != null && ator.team === meuTime) continue;
          if (typeof ator.id === 'string' && /^slot\d+$/.test(ator.id) &&
              vistos.has('s' + ator.id.slice(4))) continue;
          const chave = 'a' + (ator.id != null ? ator.id : i);
          if (vistos.has(chave)) continue;
          vistos.add(chave);
          const ft = ator.feet(tmp);
          if (!ft || !Number.isFinite(ft.x) || !Number.isFinite(ft.y) || !Number.isFinite(ft.z)) continue;
          let cro = false;
          try {
            cro = typeof ator.isCrouching === 'function' ? ator.isCrouching() === true : ator.crouch === true;
          } catch (_) {}
          cands.push({
            x: ft.x, y: ft.y, z: ft.z, crouch: cro,
            ref: { tipo: 'ator', ator: ator },
          });
        }
      } catch (_) {}
      let melhor = null;
      let melhorDot = -Infinity;
      let melhorDist = Infinity;
      for (let i = 0; i < cands.length; i++) {
        const c = cands[i];
        const ax = c.x, ay = c.y + (c.crouch ? 0.85 : 1.15), az = c.z;
        const dx = ax - ox, dy = ay - oy, dz = az - oz;
        const dist = Math.hypot(dx, dy, dz);
        if (!(dist > 0.05) || dist > 300) continue;
        const dot = (dx * fwd.x + dy * fwd.y + dz * fwd.z) / dist;
        if (dot <= 0.1) continue; // so inimigos na frente da mira
        if (dot > melhorDot + 1e-6 || (Math.abs(dot - melhorDot) <= 1e-6 && dist < melhorDist)) {
          melhorDot = dot;
          melhorDist = dist;
          melhor = { x: c.x, y: c.y + (c.crouch ? 0.75 : 1.05), z: c.z, ref: c.ref };
        }
      }
      return melhor;
    } catch (_) {
      return null;
    }
  }

  function alvoRpgKiller(origemVec) {
    const a = melhorAlvoNaMira(origemVec);
    return a ? { x: a.x, y: a.y, z: a.z } : null;
  }

  function posicaoAlvoNaMira(ref, tmp) {
    try {
      if (!ref) return null;
      if (ref.tipo === 'net') {
        const room = obterSala();
        if (!room) return null;
        const posicoes = coletarPosicoesNet(room);
        if (!posicoes || typeof posicoes.get !== 'function') return null;
        const pos = posicoes.get(ref.slot);
        if (!pos || estaMorto(pos, null)) return null;
        return { x: pos.x, y: pos.y + (pos.crouch ? 0.75 : 1.05), z: pos.z };
      }
      if (ref.tipo === 'ator') {
        const ator = ref.ator;
        if (!ator || ator.alive === false || typeof ator.feet !== 'function') return null;
        const out = tmp || {
          x: 0, y: 0, z: 0,
          set: function (x, y, z) { this.x = x; this.y = y; this.z = z; return this; },
        };
        const f = ator.feet(out);
        if (!f || !Number.isFinite(f.x) || !Number.isFinite(f.y) || !Number.isFinite(f.z)) return null;
        let cro = false;
        try {
          cro = typeof ator.isCrouching === 'function' ? ator.isCrouching() === true : ator.crouch === true;
        } catch (_) {}
        return { x: f.x, y: f.y + (cro ? 0.75 : 1.05), z: f.z };
      }
    } catch (_) {}
    return null;
  }

  // ---------------------------------------------------------------------------
  // Teleport Bomb (granadas): K-400, K-413, RPG7, flash/smoke etc.
  // ---------------------------------------------------------------------------
  // Com o toggle ligado, toda granada arremessada pelo jogador local e levada
  // para o inimigo mais alinhado com a mira e passa a seguir esse inimigo
  // (posicao atualizada a cada frame) ate o fuse zerar e explodir nele. O fuse
  // original do jogo continua contando porque a granada fica "resting" sobre o
  // alvo; o alvo e guardado por slot (net.buffers) ou pela referencia do ator
  // (bots/remotes), entao continua sendo seguido mesmo se ele se mover.
  const teleporteBombasAtivas = [];

  function ehGranadaTeleporte(def) {
    try {
      if (!def || def.family !== 'GRENADE') return false;
      const src = String((def.pb && def.pb.src) || '');
      const nome = String(def.name || '');
      if (/Medical|Chocolate_Kit|C5|Claymore|Mine|WP_/i.test(src)) return false;
      if (/mine|claymore|medical|chocolate|^c5/i.test(nome)) return false;
      const ct = def.classType;
      if (ct === 12 || ct === 27 || ct === 28) return false; // mina/wpsmoke/heal
      return true;
    } catch (_) {
      return false;
    }
  }

  let tmpAlvoBomba = {
    x: 0, y: 0, z: 0,
    set: function (x, y, z) { this.x = x; this.y = y; this.z = z; return this; },
  };

  function atualizarTeleporteBombas() {
    if (!teleporteBombasAtivas.length) return;
    for (let i = teleporteBombasAtivas.length - 1; i >= 0; i--) {
      const item = teleporteBombasAtivas[i];
      const ws = item.ws, g = item.g;
      if (!ws || !g) {
        teleporteBombasAtivas.splice(i, 1);
        continue;
      }
      let viva = true;
      try {
        const gr = ws.grenades;
        if (gr && Array.isArray(gr.list) && gr.list.indexOf(g) < 0) viva = false;
      } catch (_) {}
      if (!viva) {
        // A granada ja explodiu (removida por S0.update ao zerar o fuse) ou foi
        // descartada: para de seguir.
        teleporteBombasAtivas.splice(i, 1);
        continue;
      }
      const pos = posicaoAlvoNaMira(item.alvo, tmpAlvoBomba) || item.ultimaPos;
      if (!pos) continue;
      item.ultimaPos = { x: pos.x, y: pos.y, z: pos.z };
      try {
        const px = pos.x, py = pos.y + 0.15, pz = pos.z;
        if (g.mesh && g.mesh.position && typeof g.mesh.position.set === 'function') {
          g.mesh.position.set(px, py, pz);
        }
        if (g.p0 && typeof g.p0.set === 'function') g.p0.set(px, py, pz);
        if (g.dir && typeof g.dir.set === 'function') g.dir.set(0, -1, 0);
        g.speed = 0;
        g.resting = true;
        g.stuck = false;
        g.t = 0;
        // POC: permite o fuse local explodir mesmo em dedicado (como o RPG
        // Killer); o hit de explosao segue por applyHit/sendHit.
        g.awaitServer = false;
      } catch (_) {}
    }
  }

  // Munição infinita para granadas (K-400, K-413, RPG7 hackeado etc.): o
  // startThrow do jogo decrementa slot.ammo dentro de um callback adiado
  // (later), por isso o refill e feito por frame, devolvendo o slot ao valor
  // base (o maior entre ammo inicial, loadedBullet e 1). C5/Claymore nao sao
  // recarregados.
  const ammoGranadasBase = new WeakMap();

  function reporMunicaoGranadas(ws) {
    try {
      const slots = ws.slots || [];
      for (let i = 0; i < slots.length; i++) {
        const s = slots[i];
        if (!s || !s.def || s.def.family !== 'GRENADE') continue;
        const def = s.def;
        const src = String((def.pb && def.pb.src) || '');
        const nome = String(def.name || '');
        if (/C5|Claymore|Mine/i.test(src) || /^c5/i.test(nome) || /claymore|mine/i.test(nome)) continue;
        let base = ammoGranadasBase.get(s);
        if (!(base > 0)) {
          base = Math.max(Number(s.ammo) || 0, Number(def.loadedBullet) || 1, 1);
          ammoGranadasBase.set(s, base);
        }
        const atual = Number(s.ammo);
        if (!Number.isFinite(atual) || atual < base) s.ammo = base;
      }
    } catch (_) {}
  }

  function atualizarRpgKiller() {
    if (!rpgPendentes.length) return;
    const lista = rpgPendentes;
    rpgPendentes = [];
    for (let i = 0; i < lista.length; i++) {
      const item = lista[i];
      const ws = item.ws, g = item.g, ponto = item.ponto;
      if (!ws || !g || !ponto) continue;
      try {
        const gr = ws.grenades;
        if (gr && Array.isArray(gr.list) && typeof gr.remove === 'function') {
          const idx = gr.list.indexOf(g);
          if (idx >= 0) gr.remove(idx);
        }
        if (typeof ws.explode === 'function') ws.explode(g, ponto);
      } catch (_) {}
    }
  }

  const extrasHooks = new WeakMap();

  function garantirHookExtras(ws) {
    if (!ws || extrasHooks.has(ws)) return;
    const reg = {
      flash: null, flashLocal: null, shoot: null, castNormal: null, melee: null,
      emMelee: false,
    };
    extrasHooks.set(ws, reg);
    try {
      if (typeof ws.confirmFlash === 'function') {
        const original = ws.confirmFlash;
        const tinha = Object.prototype.hasOwnProperty.call(ws, 'confirmFlash');
        const wrapper = function (segundos) {
          try { if (semFlashAtivo()) return; } catch (_) {}
          return original.call(this, segundos);
        };
        ws.confirmFlash = wrapper;
        reg.flash = { original: original, wrapper: wrapper, tinhaProprio: tinha };
      }
      if (typeof ws.flashLocal === 'function') {
        const original = ws.flashLocal;
        const tinha = Object.prototype.hasOwnProperty.call(ws, 'flashLocal');
        const wrapper = function (fonte) {
          try { if (semFlashAtivo()) return 0; } catch (_) {}
          return original.call(this, fonte);
        };
        ws.flashLocal = wrapper;
        reg.flashLocal = { original: original, wrapper: wrapper, tinhaProprio: tinha };
      }
      if (typeof ws.shoot === 'function') {
        const original = ws.shoot;
        const tinha = Object.prototype.hasOwnProperty.call(ws, 'shoot');
        const wrapper = function (slot, a, b) {
          let infinito = false;
          try { infinito = municaoInfinita(); } catch (_) {}
          if (!infinito) return original.call(this, slot, a, b);
          const ammoAntes = slot ? slot.ammo : undefined;
          const res = original.call(this, slot, a, b);
          try {
            // Devolve a municao consumida pelo disparo; o pente nunca esvazia
            // e o auto-reload do jogo nao e disparado.
            if (slot && Number.isFinite(ammoAntes)) slot.ammo = ammoAntes;
          } catch (_) {}
          return res;
        };
        ws.shoot = wrapper;
        reg.shoot = { original: original, wrapper: wrapper, tinhaProprio: tinha };
      }
      if (typeof ws.castNormal === 'function') {
        const original = ws.castNormal;
        const tinha = Object.prototype.hasOwnProperty.call(ws, 'castNormal');
        const wrapper = function (origem, direcao, maxToi, filtro) {
          let lim = maxToi;
          try {
            if (reg.emMelee && Number.isFinite(lim) && lim <= 3.01) {
              const f = facaAlcance();
              if (f > 1) lim = lim * f;
            }
          } catch (_) {}
          return original.call(this, origem, direcao, lim, filtro);
        };
        ws.castNormal = wrapper;
        reg.castNormal = { original: original, wrapper: wrapper, tinhaProprio: tinha };
      }
      if (typeof ws.meleeHit === 'function') {
        const original = ws.meleeHit;
        const tinha = Object.prototype.hasOwnProperty.call(ws, 'meleeHit');
        const wrapper = function (def, alternativo, secundario) {
          let f = 1, multi = 1;
          try {
            f = facaAlcance();
            multi = multiFaca();
          } catch (_) {}
          let repeticoes = 1;
          if (multi > 1 && !ehKunaiMelee(def)) repeticoes = multi;
          if (!(f > 1) && repeticoes <= 1) return original.call(this, def, alternativo, secundario);
          const antes = reg.emMelee;
          if (f > 1) reg.emMelee = true;
          try {
            let r;
            // Multi Knife: repete o meleeHit original (castNormal + Ho +
            // bulletDamage + hitL) N vezes no mesmo golpe; cada chamada emite
            // um hit real (applyHit). Vale so para corte corpo a corpo.
            for (let i = 0; i < repeticoes; i++) {
              r = original.call(this, def, alternativo, secundario);
            }
            return r;
          } finally {
            reg.emMelee = antes;
          }
        };
        ws.meleeHit = wrapper;
        reg.melee = { original: original, wrapper: wrapper, tinhaProprio: tinha };
      }
      if (typeof ws.spawnGrenade === 'function') {
        const original = ws.spawnGrenade;
        const tinha = Object.prototype.hasOwnProperty.call(ws, 'spawnGrenade');
        const wrapper = function (id, origem, vel, fuse, local) {
          const r = original.call(this, id, origem, vel, fuse, local);
          try {
            // So projetil do proprio jogador (local === true). Precedencia:
            // Teleport Bomb (granadas: acompanha o inimigo da mira ate
            // explodir) e, se ele nao estiver ligado/nao for o caso, RPG
            // Killer (explode na hora no inimigo). O explode/teleporte roda
            // nos frames seguintes (atualizarTeleporteBombas /
            // atualizarRpgKiller), depois do onThrowNet("throw") original.
            if (r && local === true) {
              if (teleporteBombaAtivo() && ehGranadaTeleporte(r.weapon)) {
                const alvo = melhorAlvoNaMira(origem);
                if (alvo) {
                  teleporteBombasAtivas.push({
                    ws: this,
                    g: r,
                    alvo: alvo.ref,
                    ultimaPos: { x: alvo.x, y: alvo.y, z: alvo.z },
                  });
                  r.awaitServer = false;
                }
              } else if (rpgKillerAtivo() && ehExplosivoRpg(r.weapon)) {
                const alvo = alvoRpgKiller(origem);
                if (alvo) rpgPendentes.push({ ws: this, g: r, ponto: alvo });
              }
            }
          } catch (_) {}
          return r;
        };
        ws.spawnGrenade = wrapper;
        reg.spawnGrenade = { original: original, wrapper: wrapper, tinhaProprio: tinha };
      }
      // Sem Smoke: esconde o efeito visual de fumaca (smokeCloud e chamado
      // por db.explode em granadas smoke/wpsmoke e por props destruidos). O
      // wrapper fica no objeto effects do jogo (ws.effects), nao em prototipo.
      try {
        const fx = ws.effects;
        if (fx && typeof fx.smokeCloud === 'function') {
          const origSmoke = fx.smokeCloud;
          const tinhaSmoke = Object.prototype.hasOwnProperty.call(fx, 'smokeCloud');
          const smokeWrapper = function (nome, pos) {
            try { if (noSmokeAtivo()) return undefined; } catch (_) {}
            return origSmoke.call(this, nome, pos);
          };
          fx.smokeCloud = smokeWrapper;
          reg.smoke = { alvo: fx, original: origSmoke, wrapper: smokeWrapper, tinhaProprio: tinhaSmoke };
        }
      } catch (_) {}
    } catch (_) {
      removerHookExtras(ws);
    }
  }

  function removerHookExtras(ws) {
    if (!ws) return;
    const h = extrasHooks.get(ws);
    if (!h) return;
    const campos = [
      ['flash', 'confirmFlash'],
      ['flashLocal', 'flashLocal'],
      ['shoot', 'shoot'],
      ['castNormal', 'castNormal'],
      ['melee', 'meleeHit'],
      ['spawnGrenade', 'spawnGrenade'],
    ];
    for (let i = 0; i < campos.length; i++) {
      const chave = campos[i][0];
      const nome = campos[i][1];
      try {
        const r = h[chave];
        if (r && ws[nome] === r.wrapper) {
          if (r.tinhaProprio) ws[nome] = r.original;
          else delete ws[nome];
        }
      } catch (_) {}
    }
    try {
      const r = h.smoke;
      if (r && r.alvo && r.alvo.smokeCloud === r.wrapper) {
        if (r.tinhaProprio) r.alvo.smokeCloud = r.original;
        else delete r.alvo.smokeCloud;
      }
    } catch (_) {}
    extrasHooks.delete(ws);
  }

  function extrasAtivos() {
    return semFlashAtivo() || municaoInfinita() || facaAlcance() > 1 || rpgKillerAtivo() ||
      teleporteBombaAtivo() || noSmokeAtivo() || multiFaca() > 1;
  }

  function sincronizarHookExtras(ws) {
    if (!ws) return;
    if (extrasAtivos()) garantirHookExtras(ws);
    else removerHookExtras(ws);
  }

  // ---------------------------------------------------------------------------
  // Teleport Bomb
  // ---------------------------------------------------------------------------
  // Kw.update(dt, estado) recebe {team, alive, pos:[x,y,z], plantHeld,
  // defuseHeld, hasC4}; canPlant exige siteAt(pos)>=0 e canDefuse exige
  // Rl(pos, site.pos). O wrapper em bomb.update (propriedade propria no objeto
  // bomb) teleporta o jogador com player.teleportFeet para o centro do site
  // mais proximo (plant) ou para o site da bomba plantada (defuse) e ajusta
  // estado.pos; o restante (progresso, onPlantDone, bombVis, rede) e o jogo
  // quem faz.
  const bombaHooks = new WeakMap();
  let bombaRef = null;

  function garantirHookBomba(bomb) {
    if (!bomb || bombaHooks.has(bomb) || typeof bomb.update !== 'function') return;
    const reg = { update: null, canPlant: null, canDefuse: null, plantDone: null };
    bombaHooks.set(bomb, reg);
    try {
      const original = bomb.update;
      const tinha = Object.prototype.hasOwnProperty.call(bomb, 'update');
      const wrapper = function (dt, estado) {
        try {
          if (teleporteBombaAtivo() && estado && estado.alive &&
              estado.pos && estado.pos.length >= 3) {
            const g = jogoRef;
            const player = g && g.player;
            if (player && typeof player.teleportFeet === 'function') {
              const yaw = Number.isFinite(player.yaw) ? player.yaw : 0;
              if (estado.plantHeld && this.state === 'idle' && !this.canPlant(estado)) {
                const sites = Array.isArray(this.sites) ? this.sites : [];
                let melhor = null;
                let melhorD = Infinity;
                for (let i = 0; i < sites.length; i++) {
                  const sp = sites[i] && sites[i].pos;
                  if (!sp || sp.length < 3) continue;
                  const d = Math.hypot(estado.pos[0] - sp[0], estado.pos[2] - sp[2]);
                  if (d < melhorD) { melhorD = d; melhor = sp; }
                }
                if (melhor) {
                  player.teleportFeet({ x: melhor[0], y: melhor[1], z: melhor[2] }, yaw);
                  estado.pos[0] = melhor[0];
                  estado.pos[1] = melhor[1];
                  estado.pos[2] = melhor[2];
                }
              } else if (estado.defuseHeld && this.state === 'planted' && !this.canDefuse(estado)) {
                const planted = this.planted;
                let alvo = null;
                if (planted && Array.isArray(this.sites)) {
                  for (let i = 0; i < this.sites.length; i++) {
                    const s = this.sites[i];
                    if (s && s.area === planted.site && s.pos && s.pos.length >= 3) {
                      alvo = s.pos;
                      break;
                    }
                  }
                }
                if (!alvo && planted && planted.pos && planted.pos.length >= 3) alvo = planted.pos;
                if (alvo) {
                  player.teleportFeet({ x: alvo[0], y: alvo[1], z: alvo[2] }, yaw);
                  estado.pos[0] = alvo[0];
                  estado.pos[1] = alvo[1];
                  estado.pos[2] = alvo[2];
                }
              }
            }
          }
        } catch (_) {}
        try {
          // Bomba rapida (aba MAIS): acelera plant/defuse somando ao `held`
          // interno (dt * (fator - 1)) antes do update original, que entao
          // faz held += dt e progress = held / plantSeconds|defuseSeconds.
          // Nao mexe no dt, entao o fuse da bomba ja plantada continua com o
          // tempo real (nao explode mais cedo). So age quando a acao ja esta
          // ativa (this.action === acao) para nao ser zerado pelo cancel() do
          // primeiro frame.
          const fr = bombaRapida();
          if (fr > 1 && estado) {
            let acao = null;
            if (this.state === 'idle' && estado.plantHeld &&
                typeof this.canPlant === 'function' && this.canPlant(estado)) {
              acao = 'plant';
            } else if (this.state === 'planted' && estado.defuseHeld &&
                typeof this.canDefuse === 'function' && this.canDefuse(estado)) {
              acao = 'defuse';
            }
            if (acao && this.action === acao && !this.sent && Number.isFinite(this.held)) {
              this.held += dt * (fr - 1);
            }
          }
        } catch (_) {}
        return original.call(this, dt, estado);
      };
      bomb.update = wrapper;
      reg.update = { original: original, wrapper: wrapper, tinhaProprio: tinha };

      if (typeof bomb.canPlant === 'function') {
        const cpOrig = bomb.canPlant;
        const cpTinha = Object.prototype.hasOwnProperty.call(bomb, 'canPlant');
        const cpWrapper = function (e) {
          try {
            // C4 Anywhere: ignora a exigencia de estar dentro de um bombsite
            // (siteAt(pos) >= 0); o resto (idle, alive, hasC4, time atacante)
            // continua igual ao original.
            if (c4AnywhereAtivo() && this.state === 'idle' && e && e.alive &&
                e.hasC4 && e.team === this.attackers) return true;
          } catch (_) {}
          return cpOrig.call(this, e);
        };
        bomb.canPlant = cpWrapper;
        reg.canPlant = { original: cpOrig, wrapper: cpWrapper, tinhaProprio: cpTinha };
      }
      if (typeof bomb.canDefuse === 'function') {
        const cdOrig = bomb.canDefuse;
        const cdTinha = Object.prototype.hasOwnProperty.call(bomb, 'canDefuse');
        const cdWrapper = function (e) {
          try {
            // Defuse Anywhere: ignora Rl(pos, site/planted.pos); continua
            // exigindo bomba plantada, jogador vivo e do time defensor.
            if (defuseAnywhereAtivo() && this.state === 'planted' && this.planted &&
                e && e.alive && e.team !== this.attackers) return true;
          } catch (_) {}
          return cdOrig.call(this, e);
        };
        bomb.canDefuse = cdWrapper;
        reg.canDefuse = { original: cdOrig, wrapper: cdWrapper, tinhaProprio: cdTinha };
      }
      try {
        const ev = bomb.ev;
        if (ev && typeof ev.onPlantDone === 'function') {
          const pdOrig = ev.onPlantDone;
          const pdTinha = Object.prototype.hasOwnProperty.call(ev, 'onPlantDone');
          const pdWrapper = function (site, pos) {
            let area = site;
            try {
              // Plantou fora do site (C4 Anywhere): Kw.update passa
              // siteAt(pos) = -1. Troca pelo bombsite mais proximo (area 0/1)
              // mantendo a posicao real do C4, para o pacote de install
              // (bombInstall(area, pos)) levar uma area valida.
              if (c4AnywhereAtivo() && !(Number.isInteger(area) && area >= 0) &&
                  pos && Array.isArray(bomb.sites)) {
                let melhor = null;
                let melhorD = Infinity;
                for (let i = 0; i < bomb.sites.length; i++) {
                  const s = bomb.sites[i];
                  if (!s || !s.pos || s.pos.length < 3) continue;
                  const d = Math.hypot(pos[0] - s.pos[0], pos[2] - s.pos[2]);
                  if (d < melhorD) { melhorD = d; melhor = s.area; }
                }
                if (melhor != null) area = melhor;
              }
            } catch (_) {}
            return pdOrig.call(this, area, pos);
          };
          ev.onPlantDone = pdWrapper;
          reg.plantDone = { alvo: ev, original: pdOrig, wrapper: pdWrapper, tinhaProprio: pdTinha };
        }
      } catch (_) {}
    } catch (_) {
      removerHookBomba(bomb);
    }
  }

  function removerHookBomba(bomb) {
    if (!bomb) return;
    const h = bombaHooks.get(bomb);
    if (!h) return;
    try {
      if (h.update && bomb.update === h.update.wrapper) {
        if (h.update.tinhaProprio) bomb.update = h.update.original;
        else delete bomb.update;
      }
    } catch (_) {}
    try {
      if (h.canPlant && bomb.canPlant === h.canPlant.wrapper) {
        if (h.canPlant.tinhaProprio) bomb.canPlant = h.canPlant.original;
        else delete bomb.canPlant;
      }
    } catch (_) {}
    try {
      if (h.canDefuse && bomb.canDefuse === h.canDefuse.wrapper) {
        if (h.canDefuse.tinhaProprio) bomb.canDefuse = h.canDefuse.original;
        else delete bomb.canDefuse;
      }
    } catch (_) {}
    try {
      if (h.plantDone && h.plantDone.alvo.onPlantDone === h.plantDone.wrapper) {
        if (h.plantDone.tinhaProprio) h.plantDone.alvo.onPlantDone = h.plantDone.original;
        else delete h.plantDone.alvo.onPlantDone;
      }
    } catch (_) {}
    bombaHooks.delete(bomb);
  }

  function sincronizarHookBomba() {
    try {
      const bomb = jogoRef && jogoRef.bomb;
      if ((teleporteBombaAtivo() || c4AnywhereAtivo() || defuseAnywhereAtivo() ||
          bombaRapida() > 1) && bomb) {
        if (bombaRef && bombaRef !== bomb) removerHookBomba(bombaRef);
        bombaRef = bomb;
        garantirHookBomba(bomb);
      } else if (bombaRef) {
        removerHookBomba(bombaRef);
        bombaRef = null;
      }
    } catch (_) {}
  }

  // ---------------------------------------------------------------------------
  // Pause to Kill
  // ---------------------------------------------------------------------------
  // Congela os outros jogadores e bots: wrappers proprios em update() de cada
  // ator (fi.update / ve.update) retornam sem chamar o original enquanto o
  // toggle esta ligado. O jogador local, a camera e as armas continuam
  // normais; hitColliders.sync continua rodando e mantem as hitboxes paradas
  // junto com os atores, entao o tiro acerta quem esta congelado.
  const pausaHooks = new WeakMap();
  const atoresPausados = new Set();

  function garantirHookPausa(ator) {
    if (!ator || pausaHooks.has(ator) || typeof ator.update !== 'function') return;
    try {
      const original = ator.update;
      const tinha = Object.prototype.hasOwnProperty.call(ator, 'update');
      const wrapper = function (dt) {
        try { if (pauseToKillAtivo()) return; } catch (_) {}
        return original.call(this, dt);
      };
      ator.update = wrapper;
      pausaHooks.set(ator, { original: original, wrapper: wrapper, tinhaProprio: tinha });
      atoresPausados.add(ator);
    } catch (_) {}
  }

  function removerHookPausa(ator) {
    if (!ator) return;
    const h = pausaHooks.get(ator);
    if (!h) return;
    try {
      if (ator.update === h.wrapper) {
        if (h.tinhaProprio) ator.update = h.original;
        else delete ator.update;
      }
    } catch (_) {}
    pausaHooks.delete(ator);
    atoresPausados.delete(ator);
  }

  function removerTodosHooksPausa() {
    for (const ator of Array.from(atoresPausados)) removerHookPausa(ator);
  }

  function sincronizarHookPausa() {
    try {
      if (!pauseToKillAtivo()) {
        if (atoresPausados.size) removerTodosHooksPausa();
        return;
      }
      const g = jogoRef;
      if (!g) return;
      const atuais = new Set();
      if (g.remotes && typeof g.remotes.values === 'function') {
        for (const ator of g.remotes.values()) {
          atuais.add(ator);
          garantirHookPausa(ator);
        }
      }
      if (Array.isArray(g.bots)) {
        for (let i = 0; i < g.bots.length; i++) {
          const ator = g.bots[i];
          if (!ator) continue;
          atuais.add(ator);
          garantirHookPausa(ator);
        }
      }
      for (const ator of Array.from(atoresPausados)) {
        if (!atuais.has(ator)) removerHookPausa(ator);
      }
    } catch (_) {}
  }

  // ---------------------------------------------------------------------------
  // Weapon Hack
  // ---------------------------------------------------------------------------
  // Chama o proprio ws.equip(id) do jogo (equipa a arma pelo id do weapons.json
  // no slot dela, atualizando requestedLoadout/owned/slot/viewmodel) quando
  // runtimeCfg.weapon_hack_id muda. Ao voltar para Off, reequipa a arma
  // original do slot primario. Nao instala hook nenhum.
  let weaponHackEstado = { ws: null, aplicado: 0, tentou: 0, original: 0 };

  function atualizarWeaponHack(ws) {
    try {
      if (!ws) {
        weaponHackEstado = { ws: null, aplicado: 0, tentou: 0, original: 0 };
        return;
      }
      if (weaponHackEstado.ws !== ws) {
        let original = 0;
        try {
          if (ws.owned && ws.owned[0] != null) original = Number(ws.owned[0]) || 0;
          else if (ws.slots && ws.slots[0] && ws.slots[0].def) original = Number(ws.slots[0].def.id) || 0;
        } catch (_) {}
        weaponHackEstado = { ws: ws, aplicado: 0, tentou: 0, original: original };
      }
      const id = weaponHackId();
      if (id > 0) {
        if (weaponHackEstado.aplicado !== id && weaponHackEstado.tentou !== id) {
          weaponHackEstado.tentou = id;
          if (typeof ws.equip === 'function' && ws.equip(id)) {
            weaponHackEstado.aplicado = id;
            try {
              // RPG7/GRENADE no jogo vem com 1 rocket e reserve 0; para o POC
              // (Weapon Hack + RPG Killer) deixa municao de sobra no slot
              // hackeado.
              const slots = ws.slots || [];
              for (let i = 0; i < slots.length; i++) {
                const s = slots[i];
                if (!s || !s.def || s.def.id !== id) continue;
                if (s.def.family === 'GRENADE') {
                  s.ammo = Math.max(Number(s.ammo) || 0, 99);
                } else if (Number.isFinite(Number(s.reserve))) {
                  s.reserve = Math.max(Number(s.reserve) || 0, Number(s.def.totalBullet) || 0);
                }
              }
            } catch (_) {}
          }
        }
      } else if (weaponHackEstado.aplicado !== 0 || weaponHackEstado.tentou !== 0) {
        const orig = weaponHackEstado.original;
        if (orig && typeof ws.equip === 'function') ws.equip(orig);
        weaponHackEstado.aplicado = 0;
        weaponHackEstado.tentou = 0;
      }
    } catch (_) {}
  }

  // ---------------------------------------------------------------------------
  // Auto Shot (triggerbot): dispara sozinho quando a mira esta em um inimigo
  // ---------------------------------------------------------------------------
  // Config `autoshot`: off | auto | MOUSE2 | MOUSE4 | ALT | SHIFT | CTRL |
  // SPACE | X | C | V | F | CAPSLOCK. Envia mousedown/mouseup sinteticos no
  // document (o input do jogo le document.addEventListener("mousedown") com
  // button 0; so funciona com pointer lock, igual ao ataque normal). Para
  // armas automaticas mantem o botao pressionado; para semi/bolt/pump/burst
  // pulsa (press/release) para o triggerLatched do jogo resetar entre tiros.
  let autoShotSegurando = false;
  let autoShotPulsoEm = 0;
  const AUTOSHOT_RAIO_PX = 18;

  function autoshotTeclaPressionada() {
    const t = String(runtimeCfg.autoshot || 'off').trim().toUpperCase();
    if (t === 'AUTO') return true;
    if (t === 'MOUSE2') return mouse2Abaixo;
    if (t === 'MOUSE4' || t === 'XBUTTON1') return mouse4Abaixo;
    let code = '';
    if (t === 'SHIFT') code = 'ShiftLeft';
    else if (t === 'CTRL' || t === 'CONTROL') code = 'ControlLeft';
    else if (t === 'ALT') code = 'AltLeft';
    else if (t === 'SPACE') code = 'Space';
    else if (t === 'CAPSLOCK') code = 'CapsLock';
    else if (t.length === 1) code = 'Key' + t;
    else return false;
    if (teclasAbaixo.has(code)) return true;
    if (code === 'ShiftLeft' && teclasAbaixo.has('ShiftRight')) return true;
    if (code === 'ControlLeft' && teclasAbaixo.has('ControlRight')) return true;
    if (code === 'AltLeft' && teclasAbaixo.has('AltRight')) return true;
    return false;
  }

  function dispararBotaoAutoShot(pressionado) {
    try {
      const ev = new MouseEvent(pressionado ? 'mousedown' : 'mouseup', {
        bubbles: true, cancelable: true, view: window,
        button: 0, buttons: pressionado ? 1 : 0,
      });
      const alvoEv = document.body || document;
      alvoEv.dispatchEvent(ev);
    } catch (_) {}
  }

  function liberarAutoShot() {
    if (!autoShotSegurando) return;
    autoShotSegurando = false;
    autoShotPulsoEm = 0;
    autoShotEvento = true;
    try { dispararBotaoAutoShot(false); } finally { autoShotEvento = false; }
  }

  function alvoAutoShot(view, proj, rect, meuTime, posicoes, origem) {
    try {
      const soVisiveis = runtimeCfg.mostrar_apenas_visiveis !== false;
      if (soVisiveis && !colBvh) return false;
      const cx = rect.left + rect.width * 0.5;
      const cy = rect.top + rect.height * 0.5;
      for (const par of posicoes) {
        const slot = par[0], pos = par[1];
        if (!pos || estaMorto(pos, null)) continue;
        if (runtimeCfg.free_for_all !== true && meuTime != null &&
            Number.isFinite(pos.team) && pos.team === meuTime) continue;
        const alturas = pos.crouch === true ? [0.78, 1.08] : [1.18, 1.63];
        for (let k = 0; k < alturas.length; k++) {
          const ax = pos.x, ay = pos.y + alturas[k], az = pos.z;
          const vz = view[2] * ax + view[6] * ay + view[10] * az + view[14];
          if (!(vz < 0)) continue;
          const pt = projetar(view, proj, ax, ay, az, rect);
          if (!pt) continue;
          if (Math.hypot(pt.x - cx, pt.y - cy) > AUTOSHOT_RAIO_PX) continue;
          if (soVisiveis && !pontoVisivel(origem, [ax, ay, az], 0.1)) continue;
          return true;
        }
      }
    } catch (_) {}
    return false;
  }

  function executarAutoShot() {
    try {
      if (!autoshotAtivo()) { liberarAutoShot(); return; }
      const g = jogoRef;
      if (!g || !g.me || g.me.alive !== true || !g.match || g.match.live !== true ||
          !document.pointerLockElement) {
        liberarAutoShot();
        return;
      }
      if (!autoshotTeclaPressionada()) { liberarAutoShot(); return; }
      const room = obterSala();
      if (!room || !matrizesGl) { liberarAutoShot(); return; }
      const posicoes = coletarPosicoesNet(room);
      if (!posicoes || !posicoes.size) { liberarAutoShot(); return; }
      const rect = rectCanvasAimbot();
      const temAlvo = alvoAutoShot(matrizesGl.view, matrizesGl.proj, rect,
        timeLocalAimbot(g, room), posicoes, matrizesGl.camPos);
      if (!temAlvo) { liberarAutoShot(); return; }
      let def = null;
      try {
        const ws = armasRef;
        const s = ws && ws.slots && ws.slots[ws.cur];
        def = s && s.def;
        if (!def && ws && typeof ws.current === 'function') def = ws.current();
      } catch (_) {}
      const fm = def && def.fireMode;
      const agora = performance.now();
      if (fm === 'auto') {
        // Arma automatica: mantem o botao pressionado.
        if (!autoShotSegurando) {
          autoShotSegurando = true;
          autoShotPulsoEm = agora;
          autoShotEvento = true;
          try { dispararBotaoAutoShot(true); } finally { autoShotEvento = false; }
        }
        return;
      }
      // Semi/bolt/pump/burst: pulsa press/release para resetar o
      // triggerLatched do jogo e disparar de novo respeitando o fireDelay.
      const fd = Math.max(0.05, Math.min(1.5, Number(def && def.fireDelay) || 0.12));
      const fdMs = Math.max(70, Math.min(900, fd * 1000));
      if (autoShotSegurando) {
        if (agora - autoShotPulsoEm >= Math.max(35, fdMs * 0.55)) {
          autoShotSegurando = false;
          autoShotPulsoEm = agora;
          autoShotEvento = true;
          try { dispararBotaoAutoShot(false); } finally { autoShotEvento = false; }
        }
      } else if (autoShotPulsoEm === 0 || agora - autoShotPulsoEm >= Math.max(30, fdMs * 0.45)) {
        autoShotSegurando = true;
        autoShotPulsoEm = agora;
        autoShotEvento = true;
        try { dispararBotaoAutoShot(true); } finally { autoShotEvento = false; }
      }
    } catch (_) {
      liberarAutoShot();
    }
  }

  // ---------------------------------------------------------------------------
  // Auto Respawn e Auto Kill (somente bots)
  // ---------------------------------------------------------------------------
  let ultimoAutoRespawn = 0;
  let ultimoAutoKill = 0;
  const AUTO_KILL_INTERVALO_MS = 120;

  function executarAutoRespawn() {
    try {
      if (!autoRespawnAtivo()) return;
      const g = jogoRef;
      if (!g || !g.match || g.match.live !== true || !g.me || g.me.alive === true) return;
      const ra = g.respawnAt;
      if (!ra || typeof ra.get !== 'function') return;
      const quando = ra.get(g.me.id);
      if (!Number.isFinite(quando)) return; // modo bomba/supressao ou sem respawn agendado
      if (Number.isFinite(g.time) && g.time < quando) return;
      const agora = performance.now();
      if (agora - ultimoAutoRespawn < 350) return;
      ultimoAutoRespawn = agora;
      try {
        // Se o menu de respawn estiver aberto ele bloqueia o spawnActor no
        // loop do jogo (m === me.id && respawnMenu.isOpen -> continue).
        // Fecha confirmando a selecao atual e chama o spawnActor do jogo.
        if (g.respawnMenu && g.respawnMenu.isOpen && typeof g.respawnMenu.close === 'function') {
          g.respawnMenu.close(true);
        }
      } catch (_) {}
      try {
        if (typeof g.spawnActor === 'function') g.spawnActor(g.me);
      } catch (_) {}
    } catch (_) {}
  }

  function executarAutoKill() {
    try {
      if (!autoKillAtivo()) return;
      const g = jogoRef;
      if (!g || !g.match || g.match.live !== true || !g.me || g.me.alive !== true) return;
      if (typeof g.applyHit !== 'function') return;
      const bots = Array.isArray(g.bots) ? g.bots : null;
      if (!bots || !bots.length) return;
      const agora = performance.now();
      if (agora - ultimoAutoKill < AUTO_KILL_INTERVALO_MS) return;
      const cam = g.camera;
      if (!cam || !cam.position || typeof cam.position.clone !== 'function') return;
      let alvo = null;
      for (let i = 0; i < bots.length; i++) {
        const b = bots[i];
        if (!b || b.kind !== 'bot' || b.alive !== true) continue;
        if (Number.isFinite(b.invulnUntil) && Number.isFinite(g.time) && b.invulnUntil > g.time) continue;
        try {
          if (typeof g.pbR117Ally === 'function' && g.pbR117Ally(g.me, b)) continue;
        } catch (_) {}
        alvo = b;
        break;
      }
      if (!alvo) return;
      let def = null;
      try {
        const ws = armasRef;
        const s = ws && ws.slots && ws.slots[ws.cur];
        def = s && s.def;
        if (!def && ws && typeof ws.current === 'function') def = ws.current();
        if (!def && ws && ws.db && typeof ws.db.def === 'function') def = ws.db.def(103015);
      } catch (_) {}
      if (!def) return;
      let f = null;
      try { f = typeof alvo.feet === 'function' ? alvo.feet(cam.position.clone()) : null; } catch (_) { f = null; }
      if (!f || !Number.isFinite(f.x) || !Number.isFinite(f.y) || !Number.isFinite(f.z)) return;
      let cro = false;
      try { cro = typeof alvo.isCrouching === 'function' ? alvo.isCrouching() === true : alvo.crouch === true; } catch (_) {}
      const ponto = cam.position.clone();
      ponto.set(f.x, f.y + (cro ? 0.95 : 1.25), f.z);
      const origem = cam.position.clone();
      ultimoAutoKill = agora;
      // Pipeline real: applyHit (a mesma funcao chamada por wireWeapons.onHit).
      // base 1000 com preScaled=true (h) => Fo mata o bot (hp ~100) em um hit.
      g.applyHit(g.me, alvo, def.name || 'K-2', 1000, 100, 'torso', 1, ponto, true, origem, false);
    } catch (_) {}
  }

  function executarAimbot(origem, view, proj, rect, meuTime, posicoes) {
    // Sempre "segurar": a tecla configurada precisa estar pressionada;
    // tecla AUTO e sempre considerada pressionada (mira sem tecla).
    const modo = modoAimbotAtual();
    const pressionada = teclaAimbotPressionada();
    if (!aimbotLigado() || !pressionada || !document.pointerLockElement) {
      // Nova mira/engajamento depois de soltar a tecla: sorteia ossos novos.
      if (ossoAleatorioPorSlot.size) ossoAleatorioPorSlot.clear();
      return;
    }
    // Silent: nao puxa a mira; o hook de traceBullet escolhe o alvo no disparo.
    if (modo === 'silent') return;

    const alvo = selecionarAlvoAimbot(origem, view, proj, rect, meuTime, posicoes);
    if (!alvo || !alvo.ponto) return;

    const cfgSens = lerConfigSensibilidade();
    const yawErr = Math.atan2(alvo.vx, -alvo.vz);
    const pitchErr = Math.atan2(alvo.vy, Math.hypot(alvo.vx, alvo.vz));
    const pRad = pRadAtual(proj, cfgSens);
    const suav = Math.min(1, Math.max(0, Number.isFinite(runtimeCfg.aimbot_suavidade) ? runtimeCfg.aimbot_suavidade : 0.35));
    // 0 = instantaneo (puxa tudo no frame); quanto maior, mais suave/lento.
    const fator = suav <= 0.001 ? 1 : Math.max(0.02, 1 - suav * 0.98);
    const mdx = (yawErr / pRad) * fator;
    const mdy = (-pitchErr / pRad) * fator;
    dispararMouseRelativo(mdx, mdy);
  }

  // ---------------------------------------------------------------------------
  // Skeleton ESP: usa os ossos reais do modelo Three.js do ator (Ea)
  // ---------------------------------------------------------------------------
  const OSSOS_SKELETON = [
    'Pelvis', 'Spine1', 'Spine2', 'Spine3', 'Neck', 'Head',
    'L Clavicle', 'L UpperArm', 'L Forearm', 'L Hand',
    'R Clavicle', 'R UpperArm', 'R Forearm', 'R Hand',
    'L Thigh', 'L Calf', 'L Foot', 'R Thigh', 'R Calf', 'R Foot',
  ];
  const CONEXOES_SKELETON = [
    ['Pelvis', 'Spine1'], ['Spine1', 'Spine2'], ['Spine2', 'Spine3'],
    ['Spine3', 'Neck'], ['Neck', 'Head'],
    ['Spine3', 'L Clavicle'], ['L Clavicle', 'L UpperArm'],
    ['L UpperArm', 'L Forearm'], ['L Forearm', 'L Hand'],
    ['Spine3', 'R Clavicle'], ['R Clavicle', 'R UpperArm'],
    ['R UpperArm', 'R Forearm'], ['R Forearm', 'R Hand'],
    ['Pelvis', 'L Thigh'], ['L Thigh', 'L Calf'], ['L Calf', 'L Foot'],
    ['Pelvis', 'R Thigh'], ['R Thigh', 'R Calf'], ['R Calf', 'R Foot'],
  ];
  const cacheOssosPorRoot = new WeakMap();

  function raizVisualAtor(ator) {
    try {
      return (ator && (ator.visualRoot || (ator.visual && ator.visual.root))) || null;
    } catch (_) {}
    return null;
  }

  function posicaoAtor(ator) {
    try {
      if (ator && ator.pos && Number.isFinite(ator.pos.x) && Number.isFinite(ator.pos.y) && Number.isFinite(ator.pos.z)) {
        return [ator.pos.x, ator.pos.y, ator.pos.z];
      }
      const m = raizVisualAtor(ator)?.matrixWorld?.elements;
      if (m && Number.isFinite(m[12]) && Number.isFinite(m[13]) && Number.isFinite(m[14])) {
        return [m[12], m[13], m[14]];
      }
    } catch (_) {}
    return null;
  }

  function obterAtorPorSlot(slot, pos) {
    const g = jogoRef;
    if (!g) return null;
    const id = 'slot' + slot;
    try {
      if (g.me && String(g.me.id) === id) return g.player || g.me;
      const rem = g.remotes;
      if (rem && typeof rem.get === 'function') {
        const a = rem.get(id);
        if (a) return a;
      }
      if (Array.isArray(g.bots)) {
        for (let i = 0; i < g.bots.length; i++) {
          const b = g.bots[i];
          if (b && String(b.id) === id) return b;
        }
      }
      // Fallback por posicao (atores de rede podem ter id diferente do slot).
      const cands = [];
      if (rem && typeof rem.forEach === 'function') rem.forEach(function (a) { if (a) cands.push(a); });
      if (Array.isArray(g.bots)) for (let i = 0; i < g.bots.length; i++) if (g.bots[i]) cands.push(g.bots[i]);
      if (g.player) cands.push(g.player);
      const px = pos.x, py = pos.y, pz = pos.z;
      let melhor = null, melhorD = 1.2;
      for (let i = 0; i < cands.length; i++) {
        const a = cands[i];
        if (!raizVisualAtor(a)) continue;
        const p = posicaoAtor(a);
        if (!p) continue;
        const d = Math.hypot(p[0] - px, p[1] - py, p[2] - pz);
        if (d < melhorD) { melhorD = d; melhor = a; }
      }
      return melhor;
    } catch (_) {}
    return null;
  }

  function obterMapaOssos(root) {
    const agora = performance.now();
    const item = cacheOssosPorRoot.get(root);
    if (item && (!item.vazio || agora - item.t < 500)) return item.mapa;
    const mapa = {};
    let achou = 0;
    for (let i = 0; i < OSSOS_SKELETON.length; i++) {
      const nome = OSSOS_SKELETON[i];
      let b = null;
      try { b = root.getObjectByName(nome) || root.getObjectByName(nome.replace(/ /g, '_')); } catch (_) {}
      if (b && b.matrixWorld) { mapa[nome] = b; achou++; }
    }
    if (!achou) {
      cacheOssosPorRoot.set(root, { mapa: null, vazio: true, t: agora });
      return null;
    }
    cacheOssosPorRoot.set(root, { mapa: mapa, vazio: false, t: agora });
    return mapa;
  }

  function segmentosEsqueleto(ator, view, proj, rect) {
    try {
      const root = raizVisualAtor(ator);
      if (!root) return null;
      const mapa = obterMapaOssos(root);
      if (!mapa) return null;
      const pontos = {};
      for (let i = 0; i < OSSOS_SKELETON.length; i++) {
        const nome = OSSOS_SKELETON[i];
        const b = mapa[nome];
        const m = b && b.matrixWorld && b.matrixWorld.elements;
        if (!m) continue;
        const wx = m[12], wy = m[13], wz = m[14];
        if (!(Number.isFinite(wx) && Number.isFinite(wy) && Number.isFinite(wz))) continue;
        const p = projetar(view, proj, wx, wy, wz, rect);
        if (p) pontos[nome] = p;
      }
      const segs = [];
      for (let i = 0; i < CONEXOES_SKELETON.length; i++) {
        const par = CONEXOES_SKELETON[i];
        const a = pontos[par[0]], b = pontos[par[1]];
        if (!a || !b) continue;
        const x1 = Math.round(a.x), y1 = Math.round(a.y);
        const x2 = Math.round(b.x), y2 = Math.round(b.y);
        if (Math.abs(x1 - x2) < 1 && Math.abs(y1 - y2) < 1) continue;
        segs.push([x1, y1, x2, y2]);
      }
      return segs.length ? segs : null;
    } catch (_) {}
    return null;
  }

  let ultimoQuadro = null;
  let contadorVazio = 0;

  function montarQuadro() {
    const room = obterSala();
    if (!room || typeof room !== 'object') return { itens: [] };
    atualizarMapaColisao(room);

    const posicoes = coletarPosicoesNet(room);
    if (!posicoes.size || !matrizesGl) return { itens: [] };

    const slots = obterSlots(room);
    const meuSlot = obterMeuSlot(room);
    const meuTime = timeDoSlot(slots, meuSlot);

    const cj = obterCanvasJogo();
    let rect;
    if (cj) {
      const r = cj.getBoundingClientRect();
      rect = { left: r.left, top: r.top, width: r.width, height: r.height };
    } else {
      rect = { left: 0, top: 0, width: window.innerWidth, height: window.innerHeight };
    }
    if (!(rect.width > 0 && rect.height > 0)) return { itens: [] };

    const view = matrizesGl.view;
    const proj = matrizesGl.proj;
    const cam = matrizesGl.camPos;

    const itens = [];
    // ESP nao tem toggle proprio: qualquer elemento visual ligado ja o ativa.
    const querEsp = runtimeCfg.mostrar_caixa === true || runtimeCfg.mostrar_nick === true ||
      runtimeCfg.mostrar_distancia === true || runtimeCfg.mostrar_vida === true ||
      runtimeCfg.mostrar_linhas === true || runtimeCfg.mostrar_esqueleto === true;
    const maxDist = Number.isFinite(runtimeCfg.distancia_max) ? runtimeCfg.distancia_max : 0;

    if (querEsp) {
      for (const par of posicoes) {
        const slot = par[0], pos = par[1];
        if (estaMorto(pos, null)) continue;
        const time = Number.isFinite(pos.team) ? pos.team : timeDoSlot(slots, slot);
        // Inimigos sempre aparecem; aliados só com Free for All (tratados como inimigos).
        const aliado = runtimeCfg.free_for_all !== true && meuTime != null && time === meuTime;
        if (aliado) continue;
        const dist3d = Math.hypot(pos.x - cam[0], pos.y - cam[1], pos.z - cam[2]);
        if (maxDist > 0 && dist3d > maxDist) continue;

        // ESP sempre mostra independente de oclusao; visibilidade agora e so do aimbot.
        const topo = projetar(view, proj, pos.x, pos.y + CFG.alturaAlvo, pos.z, rect);
        const pe = projetar(view, proj, pos.x, pos.y, pos.z, rect);
        if (!topo || !pe) continue;
        const alt = pe.y - topo.y;
        if (!(alt > 2)) continue;
        const larg = Math.max(5, alt * 0.45);
        const cx = (topo.x + pe.x) / 2;
        const info = slots.get(slot);
        const nick = (info && info.nick) ? String(info.nick) : (pos.nick || ('#' + slot));
        const hp = pos.hp;
        const maxHp = pos.maxHp;
        const item = {
          x: cx - larg / 2,
          y: topo.y,
          w: larg,
          h: alt,
          nick: nick,
          dist: Math.round(dist3d) + 'm',
          hp: Number.isFinite(hp) ? hp : null,
          maxHp: Number.isFinite(maxHp) ? maxHp : null,
          aliado: false,
        };
        if (runtimeCfg.mostrar_esqueleto === true) {
          const ator = obterAtorPorSlot(slot, pos);
          if (ator) {
            const segs = segmentosEsqueleto(ator, view, proj, rect);
            if (segs && segs.length) item.ossos = segs;
          }
        }
        itens.push(item);
      }
    }

    executarAimbot(cam, view, proj, rect, meuTime, posicoes);
    return { itens: itens };
  }

  function enviarQuadro(force) {
    if (!postar) return;
    const q = montarQuadro();
    const itens = q.itens || [];
    if (itens.length === 0) {
      contadorVazio++;
      if (!force && contadorVazio < 6) return;
      contadorVazio = 0;
    } else {
      contadorVazio = 0;
    }
    const msg = JSON.stringify({
      t: 'frame',
      w: window.innerWidth,
      h: window.innerHeight,
      dpr: window.devicePixelRatio || 1,
      itens: itens,
    });
    if (msg === ultimoQuadro) return;
    ultimoQuadro = msg;
    postar(msg);
  }

  // ---------------------------------------------------------------------------
  let ticks = 0;
  let ultimoErro = '';

  function enviarDebug() {
    if (!postar) return;
    const info = { t: 'debug', href: location.href, ctl: false };
    try {
      const ctl = globalThis.__PBWEB_R131_CTL;
      info.ctl = !!ctl;
      const rs = ctl && ctl.roomScreen;
      const room = (rs && rs.room) || (ctl && ctl.room) || null;
      if (rs) {
        info.phase = rs.phase;
        const net = rs.net;
        info.net = !!net;
        if (net) {
          info.netBuffers = net.buffers instanceof Map ? net.buffers.size : null;
          info.netConfirmed = net.confirmed && net.confirmed.values instanceof Map
            ? net.confirmed.values.size : null;
        }
      }
      if (room) {
        info.mySlot = room.mySlot;
        const posNet = coletarPosicoesNet(room);
        info.posNet = posNet.size;
        if (matrizesGl) {
          const cj = (glCanvas && canvasVisivel(glCanvas)) ? glCanvas : obterCanvasJogo();
          let rect = { left: 0, top: 0, width: window.innerWidth, height: window.innerHeight };
          if (cj) {
            const r = cj.getBoundingClientRect();
            rect = { left: r.left, top: r.top, width: r.width, height: r.height };
          }
          let vis = 0;
          for (const par of posNet) {
            const p = par[1];
            if (!p.alive) continue;
            if (projetar(matrizesGl.view, matrizesGl.proj, p.x, p.y, p.z, rect)) vis++;
          }
          info.projetados = vis;
        }
      }
      info.gl = !!glCtx;
      info.glInfo = glInfo;
      info.matrizes = !!matrizesGl;
      info.diagGl = diagGl;
      info.mapaIdSala = room ? mapaIdDaSala(room) : null;
      info.colMapaId = colMapaId;
      info.colPasta = colPasta;
      info.colTris = colTris;
      info.colErro = colErro;
      info.colPronta = !!colBvh;
      info.cfgRecebidos = cfgRecebidos;
      info.runtime = {
        mostrar_esqueleto: runtimeCfg.mostrar_esqueleto,
        mostrar_apenas_visiveis: runtimeCfg.mostrar_apenas_visiveis,
        free_for_all: runtimeCfg.free_for_all,
        recoil_escala: runtimeCfg.recoil_escala,
        spread_escala: runtimeCfg.spread_escala,
        noRecoilSlots: noRecoilSlots,
        mostrar_fov: runtimeCfg.mostrar_fov,
        aimbot_modo: runtimeCfg.aimbot_modo,
        aimbot_ativo: runtimeCfg.aimbot_ativo,
        aimbot_osso: runtimeCfg.aimbot_osso,
        aimbot_tecla: runtimeCfg.aimbot_tecla,
        aimbot_suavidade: runtimeCfg.aimbot_suavidade,
        aimbot_fov: runtimeCfg.aimbot_fov,
        shadowcat: runtimeCfg.shadowcat,
        fly: runtimeCfg.fly,
        wallshot: runtimeCfg.wallshot,
        no_flash: runtimeCfg.no_flash,
        velocidade_escala: runtimeCfg.velocidade_escala,
        salto_escala: runtimeCfg.salto_escala,
        cadencia_escala: runtimeCfg.cadencia_escala,
        recarga_escala: runtimeCfg.recarga_escala,
        alcance_faca: runtimeCfg.alcance_faca,
        municao_infinita: runtimeCfg.municao_infinita,
        rpg_killer: runtimeCfg.rpg_killer,
        teleport_bomb: runtimeCfg.teleport_bomb,
        pause_to_kill: runtimeCfg.pause_to_kill,
        weapon_hack: runtimeCfg.weapon_hack,
        weapon_hack_id: runtimeCfg.weapon_hack_id,
        c4_anywhere: runtimeCfg.c4_anywhere,
        defuse_anywhere: runtimeCfg.defuse_anywhere,
        autoshot: runtimeCfg.autoshot,
        dano_escala: runtimeCfg.dano_escala,
        multi_faca: runtimeCfg.multi_faca,
        faca_rapida: runtimeCfg.faca_rapida,
        troca_rapida: runtimeCfg.troca_rapida,
        bomba_rapida: runtimeCfg.bomba_rapida,
        no_smoke: runtimeCfg.no_smoke,
        auto_respawn: runtimeCfg.auto_respawn,
        sem_dano_queda: runtimeCfg.sem_dano_queda,
        auto_kill: runtimeCfg.auto_kill,
      };
      const hSilent = armasRef ? silentHooks.get(armasRef) : null;
      info.silent = {
        hook: !!hSilent,
        trace: !!(hSilent && hSilent.trace),
        kunai: !!(hSilent && hSilent.kunai),
        modo: modoAimbotAtual(),
        ligado: aimbotLigado(),
      };
      const jogador = jogoRef && jogoRef.player;
      const hMov = jogador ? movimentoHooks.get(jogador) : null;
      const hWall = armasRef ? wallshotHooks.get(armasRef) : null;
      info.mov = {
        jogador: !!jogador,
        hook: !!hMov,
        shadowcat: shadowcatAtivo(),
        fly: vooAtivo(),
        hookWallshot: !!hWall,
        wallshot: wallshotAtivo(),
      };
      info.wallshot = {
        chamadas: wallshotStats.chamadas,
        elevadas: wallshotStats.elevadas,
        acertos: wallshotStats.acertos,
        ultimoLimite: wallshotStats.ultimoLimite,
        ultimoHit: wallshotStats.ultimoHit,
      };
      info.extras = {
        hook: !!(armasRef && extrasHooks.has(armasRef)),
        no_flash: semFlashAtivo(),
        velocidade: velocidadeEscala(),
        salto: saltoEscala(),
        cadencia: cadenciaEscala(),
        recarga: recargaEscala(),
        faca: facaAlcance(),
        municao: municaoInfinita(),
        rpg_killer: rpgKillerAtivo(),
        teleport_bomb: teleporteBombaAtivo(),
        teleporte_granadas: teleporteBombasAtivas.length,
        c4_anywhere: c4AnywhereAtivo(),
        defuse_anywhere: defuseAnywhereAtivo(),
        bomba_hook: !!bombaRef,
        pause_to_kill: pauseToKillAtivo(),
        pausa_atores: atoresPausados.size,
        weapon_hack: runtimeCfg.weapon_hack || 'off',
        weapon_hack_id: weaponHackId(),
        weapon_hack_aplicado: weaponHackEstado.aplicado,
        autoshot: runtimeCfg.autoshot || 'off',
        auto_shot_segurando: autoShotSegurando,
        dano: danoEscala(),
        multi_faca: multiFaca(),
        faca_rapida: facaRapida(),
        troca_rapida: trocaRapida(),
        bomba_rapida: bombaRapida(),
        no_smoke: noSmokeAtivo(),
        smoke_hook: !!(armasRef && extrasHooks.has(armasRef) &&
          extrasHooks.get(armasRef) && extrasHooks.get(armasRef).smoke),
        auto_respawn: autoRespawnAtivo(),
        sem_dano_queda: semDanoQuedaAtivo(),
        auto_kill: autoKillAtivo(),
      };
      try {
        const netD = ctl && rs && rs.net;
        if (netD) {
          info.rede = {
            mode: netD.mode || '',
            dedicado: netD.dedicatedAuthority === true,
            p2p: !!netD.p2p,
          };
        }
      } catch (_) {}
      info.noRecoil = {
        armas: !!armasRef,
        slots: noRecoilSlots,
        hookPromise: promiseHookAtivo,
        recV: armasRef ? armasRef.recV : null,
        yawOff: armasRef ? armasRef.yawOff : null,
      };
      info.aimKeyNow = teclaAimbotPressionada();
      if (matrizesGl) {
        info.camPos = matrizesGl.camPos;
        info.modoMatriz = matrizesGl.modo;
        info.matrizesIdadeMs = Math.round(performance.now() - matrizesGlEm);
      }
    } catch (e) {
      info.excecao = String((e && e.stack) || e);
    }
    info.ultimoErro = ultimoErro;
    try { postar(JSON.stringify(info)); } catch (_) {}
  }

  function loop() {
    try {
      atualizarMatrizesGl();
      atualizarNoRecoil();
      enviarQuadro(false);
    } catch (e) {
      ultimoErro = String((e && e.stack) || e);
    }
    ticks++;
    if (ticks % 1800 === 0) enviarDebug();
    requestAnimationFrame(loop);
  }

  requestAnimationFrame(loop);
})();