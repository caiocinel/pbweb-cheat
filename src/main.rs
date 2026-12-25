#![recursion_limit = "512"]

use std::{
    cell::RefCell,
    ffi::c_void,
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, AtomicIsize, AtomicU8, Ordering},
        Mutex,
    },
    time::Duration,
};

use serde::Deserialize;
use sha2::{Digest, Sha256};
use tao::{
    dpi::LogicalSize,
    event::{Event, WindowEvent},
    event_loop::{ControlFlow, EventLoop},
    platform::windows::WindowExtWindows,
    window::WindowBuilder,
};
use webview2_com::{
    take_pwstr, BasicAuthenticationRequestedEventHandler, CallDevToolsProtocolMethodCompletedHandler,
    ContentLoadingEventHandler, NavigationCompletedEventHandler, NavigationStartingEventHandler,
    ProcessFailedEventHandler, WebMessageReceivedEventHandler,
    Microsoft::Web::WebView2::Win32::*,
};
use windows::{
    core::{w, Interface, BOOL, HSTRING, PCWSTR, PWSTR},
    Win32::{
        Foundation::{COLORREF, HINSTANCE, HWND, LPARAM, LRESULT, POINT, RECT, SIZE, WPARAM},
        Graphics::Gdi::{
            BeginPaint, ClientToScreen, CreateCompatibleDC, CreateDIBSection, CreateFontW,
            CreatePen, CreateSolidBrush, DeleteObject, Ellipse, EndPaint, FillRect, FrameRect, GetDC,
            GetStockObject, InvalidateRect, LineTo, MoveToEx, ReleaseDC, Rectangle, RoundRect, SelectObject,
            SetBkMode, SetTextAlign, SetTextColor, TextOutW, AC_SRC_ALPHA,
            AC_SRC_OVER, ANTIALIASED_QUALITY, BI_RGB, BITMAPINFO, BITMAPINFOHEADER, BLENDFUNCTION,
            CLIP_DEFAULT_PRECIS, DEFAULT_CHARSET, DEFAULT_PITCH, DIB_RGB_COLORS, FF_DONTCARE,
            FW_SEMIBOLD, HBITMAP, HDC, HFONT, HGDIOBJ, HOLLOW_BRUSH, OUT_DEFAULT_PRECIS,
            PAINTSTRUCT, PS_SOLID, TA_BOTTOM, TA_CENTER, TA_LEFT, TA_TOP, TEXT_ALIGN_OPTIONS,
            TRANSPARENT,
        },
        Networking::WinHttp::{
            WinHttpCloseHandle, WinHttpConnect, WinHttpOpen, WinHttpOpenRequest,
            WinHttpQueryDataAvailable, WinHttpQueryHeaders, WinHttpReadData,
            WinHttpReceiveResponse, WinHttpSendRequest, WinHttpSetCredentials, WinHttpSetTimeouts,
            WINHTTP_ACCESS_TYPE_AUTOMATIC_PROXY, WINHTTP_ACCESS_TYPE_NAMED_PROXY,
            WINHTTP_AUTH_SCHEME_BASIC, WINHTTP_AUTH_TARGET_PROXY, WINHTTP_FLAG_SECURE,
            WINHTTP_OPEN_REQUEST_FLAGS, WINHTTP_QUERY_FLAG_NUMBER, WINHTTP_QUERY_STATUS_CODE,
        },
        System::LibraryLoader::GetModuleHandleW,
        UI::{
            HiDpi::{SetProcessDpiAwarenessContext, DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2},
            Input::KeyboardAndMouse::GetAsyncKeyState,
            WindowsAndMessaging::{
                CreateWindowExW, DefWindowProcW, DestroyWindow, GetClientRect,
                IsIconic, IsWindowVisible, KillTimer, MessageBoxW, RegisterClassExW, SetTimer,
                SetWindowPos, ShowWindow, UpdateLayeredWindow, HTTRANSPARENT, MB_ICONWARNING, MB_OK,
                MB_SETFOREGROUND, MB_TOPMOST, SWP_NOACTIVATE, SWP_NOOWNERZORDER, SWP_NOZORDER,
                SW_HIDE, SW_SHOWNOACTIVATE, ULW_ALPHA, WM_DESTROY, WM_ERASEBKGND, WM_LBUTTONDOWN,
                WM_NCHITTEST, WM_PAINT, WM_TIMER, WNDCLASSEXW, WNDCLASS_STYLES, WS_EX_LAYERED,
                WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW, WS_EX_TOPMOST, WS_EX_TRANSPARENT, WS_POPUP,
            },
        },
    },
};
use url::Url;
use wry::{WebContext, WebViewBuilder, WebViewBuilderExtWindows, WebViewExtWindows};

const ANTICHEAT_ARQUIVO_PADRAO: &str = "/bundle/vendor-Cq3x9LmA.js";
const ANTICHEAT_SHA256_PADRAO: &str =
    "2ae2aa5b734ececa295b27854e93644e94b9941209a836708b8a3fb83a8da83b";
const INTERVALO_RECHECAGEM_AC: Duration = Duration::from_secs(30);

const CLASSE_OVERLAY: PCWSTR = w!("PbWebEspOverlay");
const CLASSE_PAINEL: PCWSTR = w!("PbWebEspPainel");

static MAIN_HWND: AtomicIsize = AtomicIsize::new(0);
static FRAME: Mutex<Option<Frame>> = Mutex::new(None);
// 0 = aguardando a navegacao inicial; 1 = navegacao inicial em andamento;
// 2 = navegacao inicial concluida (qualquer recarga posterior e bloqueada).
static NAV_FASE: AtomicU8 = AtomicU8::new(0);
// Proxy com autenticacao: depois do 407 o WebView2 dispara uma nova navegacao
// para a mesma URL; ela e liberada uma vez (sem abrir a porta para recargas).
static AUTH_PROXY_RETRY: AtomicBool = AtomicBool::new(false);
// true quando o app esta fechando (ou ja iniciou um restart): nao reabrir.
static ENCERRANDO: AtomicBool = AtomicBool::new(false);

thread_local! {
    static OVERLAY: RefCell<Option<OverlayState>> = RefCell::new(None);
    static UI: RefCell<UiState> = RefCell::new(UiState::default());
    static WEBVIEW_GL: RefCell<Option<ICoreWebView2>> = RefCell::new(None);
}

// ---------------------------------------------------------------------------
// Configuracao (pbweb-esp.json ao lado do exe ou no diretorio atual)
// ---------------------------------------------------------------------------
#[derive(Clone, Deserialize)]
#[serde(default)]
struct Config {
    url: String,
    anticheat_arquivo: Option<String>,
    anticheat_sha256: Option<String>,
    mostrar_caixa: bool,
    mostrar_nick: bool,
    mostrar_distancia: bool,
    mostrar_vida: bool,
    mostrar_linhas: bool,
    mostrar_esqueleto: bool,
    mostrar_apenas_visiveis: bool,
    free_for_all: bool,
    recoil_escala: f32,
    spread_escala: f32,
    no_recoil: bool,
    no_spread: bool,
    distancia_max: f32,
    user_data_dir: Option<String>,
    // Proxy opcional: proxy = "off" (default) | "http" (CONNECT, cobre HTTPS/WSS)
    // | "socks5". Aplicada ao WebView2 inteiro e, quando "http", tambem a guarda
    // WinHTTP (--anticheat-hash, boot e rechecagem). As credenciais ficam em
    // proxy_usuario/proxy_senha e sao enviadas via Basic (Proxy-Authorization).
    proxy: String,
    proxy_host: String,
    proxy_porta: u16,
    proxy_usuario: String,
    proxy_senha: String,
    pbweb_mac: String,
    platform_version: String,
    largura: f64,
    altura: f64,
    titulo: String,
    // Aimbot: aimbot_modo = "off" (default) | "normal" | "silent"; aimbot_osso
    // (Aim Bone) aceita "off" (default), um osso ou "aleatorio". Os campos
    // aimbot_ativo/aimbot_cabeca sao legado (configs antigas sem aimbot_modo).
    aimbot_modo: Option<String>,
    aimbot_ativo: Option<bool>,
    aimbot_cabeca: bool,
    aimbot_osso: Option<String>,
    mostrar_fov: bool,
    aimbot_fov: f32,
    aimbot_suavidade: f32,
    aimbot_sens: f32,
    aimbot_tecla: String,
    // Movimento e tiro: ShadowCat (andar para dentro das paredes), Fly (voar
    // pelo mapa) e Wallshot (tiros ignoram paredes).
    shadowcat: bool,
    fly: bool,
    wallshot: bool,
    // Cheats classicos de Point Blank (aba EXTRA): Sem Flash, Velocidade,
    // Super Salto, Cadencia, Recarga, Alcance da faca e Municao infinita.
    no_flash: bool,
    velocidade_escala: f32,
    salto_escala: f32,
    cadencia_escala: f32,
    recarga_escala: f32,
    alcance_faca: f32,
    municao_infinita: bool,
    // Segunda leva de classicos (aba EXTRA): RPG Killer, Teleport Bomb,
    // Pause to Kill e Weapon Hack.
    rpg_killer: bool,
    teleport_bomb: bool,
    pause_to_kill: bool,
    weapon_hack: String,
    // C4 Anywhere (plantar fora do bombsite) e Defuse Anywhere (desarmar de
    // qualquer lugar, mesmo longe da bomba).
    c4_anywhere: bool,
    defuse_anywhere: bool,
    // Aba MAIS: Auto Shot, Dano, Multi Knife, Faca rapida, Troca rapida,
    // Bomba rapida, Sem Smoke, Auto Respawn, Sem dano de queda e Auto Kill.
    autoshot: String,
    dano_escala: f32,
    multi_faca: u32,
    faca_rapida: f32,
    troca_rapida: f32,
    bomba_rapida: f32,
    no_smoke: bool,
    auto_respawn: bool,
    sem_dano_queda: bool,
    auto_kill: bool,
    painel_visivel: bool,
}

impl Default for Config {
    fn default() -> Self {
        Self {
            url: "https://pbweb.app/".into(),
            anticheat_arquivo: None,
            anticheat_sha256: None,
            mostrar_caixa: true,
            mostrar_nick: true,
            mostrar_distancia: true,
            mostrar_vida: true,
            mostrar_linhas: false,
            mostrar_esqueleto: false,
            mostrar_apenas_visiveis: true,
            free_for_all: false,
            recoil_escala: 1.0,
            spread_escala: 1.0,
            no_recoil: false,
            no_spread: false,
            distancia_max: 0.0,
            user_data_dir: None,
            proxy: "off".into(),
            proxy_host: String::new(),
            proxy_porta: 0,
            proxy_usuario: String::new(),
            proxy_senha: String::new(),
            pbweb_mac: String::new(),
            platform_version: "19.0.0".into(),
            largura: 1280.0,
            altura: 720.0,
            titulo: "pbweb".into(),
            aimbot_modo: None,
            aimbot_ativo: None,
            aimbot_cabeca: false,
            aimbot_osso: None,
            mostrar_fov: false,
            aimbot_fov: 180.0,
            aimbot_suavidade: 0.35,
            aimbot_sens: 0.5,
            aimbot_tecla: "MOUSE1".into(),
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
            weapon_hack: "off".into(),
            c4_anywhere: false,
            defuse_anywhere: false,
            autoshot: "off".into(),
            dano_escala: 1.0,
            multi_faca: 1,
            faca_rapida: 1.0,
            troca_rapida: 1.0,
            bomba_rapida: 1.0,
            no_smoke: false,
            auto_respawn: false,
            sem_dano_queda: false,
            auto_kill: false,
            painel_visivel: true,
        }
    }
}

fn carregar_config() -> Config {
    let mut caminhos = Vec::new();
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            caminhos.push(dir.join("pbweb-esp.json"));
        }
    }
    caminhos.push(PathBuf::from("pbweb-esp.json"));

    for p in caminhos {
        if !p.is_file() {
            continue;
        }
        let s = match std::fs::read_to_string(&p) {
            Ok(s) => s,
            Err(e) => {
                eprintln!("[esp] falha lendo {}: {e}", p.display());
                continue;
            }
        };
        match serde_json::from_str::<Config>(&s) {
            Ok(c) => {
                println!("[esp] config carregada de {}", p.display());
                return c;
            }
            Err(e) => eprintln!("[esp] config invalida em {}: {e}", p.display()),
        }
    }
    Config::default()
}

fn resolver_perfil(cfg: &Config) -> PathBuf {
    if let Some(p) = &cfg.user_data_dir {
        if !p.trim().is_empty() {
            return PathBuf::from(p);
        }
    }
    let base = std::env::var_os("LOCALAPPDATA")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("."));
    base.join("pbweb-esp-wv2").join("perfil")
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum TipoProxy {
    Http,
    Socks5,
}

#[derive(Clone)]
struct ProxyConfigurado {
    tipo: TipoProxy,
    host: String,
    porta: u16,
    usuario: String,
    senha: String,
}

fn resolver_proxy(cfg: &Config) -> Result<Option<ProxyConfigurado>, String> {
    let tipo = cfg.proxy.trim().to_ascii_lowercase();
    if tipo.is_empty() || tipo == "off" || tipo == "nenhum" || tipo == "direto" {
        return Ok(None);
    }
    let tipo = match tipo.as_str() {
        "http" | "https" => TipoProxy::Http,
        "socks5" | "socks" => TipoProxy::Socks5,
        outro => return Err(format!("proxy invalido na config: {outro:?} (use off, http ou socks5)")),
    };
    let host = cfg.proxy_host.trim().to_string();
    if host.is_empty() {
        return Err("proxy_host vazio com proxy ligado".to_string());
    }
    if cfg.proxy_porta == 0 {
        return Err("proxy_porta invalida (0) com proxy ligado".to_string());
    }
    Ok(Some(ProxyConfigurado {
        tipo,
        host,
        porta: cfg.proxy_porta,
        usuario: cfg.proxy_usuario.clone(),
        senha: cfg.proxy_senha.clone(),
    }))
}

// ---------------------------------------------------------------------------
// Guarda do anti-cheat (fail-closed)
//
// Antes de abrir qualquer coisa (janela, WebView2, overlay, painel, injecao),
// baixa o HTML da pagina e o script vendor-* do anti-cheat por HTTPS, calcula o
// SHA-256 e compara com o hash fixado. Se o script mudar, nao for encontrado
// ou a rede falhar, a abertura e suspensa: nada e criado.
// ---------------------------------------------------------------------------
struct HandleHttp(*mut c_void);

impl Drop for HandleHttp {
    fn drop(&mut self) {
        if !self.0.is_null() {
            unsafe {
                let _ = WinHttpCloseHandle(self.0);
            }
        }
    }
}

#[derive(Clone)]
struct AnticheatRemoto {
    url: Url,
    arquivo: String,
    sha256: String,
    bytes: usize,
}

enum HttpErro {
    Rede(String),
    Status(String),
}

enum AcErro {
    Mudou(String),
    Indisponivel(String),
}

impl AcErro {
    fn texto(&self) -> &str {
        match self {
            AcErro::Mudou(s) | AcErro::Indisponivel(s) => s,
        }
    }
}

enum AcChecagem {
    Ok(AnticheatRemoto),
    Mudou(String),
    Indisponivel(String),
}

impl From<HttpErro> for AcErro {
    fn from(e: HttpErro) -> Self {
        match e {
            HttpErro::Rede(s) => AcErro::Indisponivel(s),
            HttpErro::Status(s) => AcErro::Mudou(s),
        }
    }
}

// Proxies residenciais podem responder HTTP 400/407/429/5xx nos
// primeiros pedidos de uma sessao nova (provisionamento) ou de forma
// transitoria. A guarda continua fail-closed: repete algumas vezes com espera
// curta e, se nao recuperar, suspende a abertura como antes.
fn http_get(url: &Url, ua: &str, proxy: Option<&ProxyConfigurado>) -> Result<Vec<u8>, HttpErro> {
    let max_tentativas: u32 = 8;
    let mut ultima: Option<HttpErro> = None;
    for tentativa in 1..=max_tentativas {
        match http_get_once(url, ua, proxy) {
            Ok(corpo) => return Ok(corpo),
            Err(e) => {
                let (transitorio, texto) = match &e {
                    HttpErro::Rede(s) => (true, s.clone()),
                    HttpErro::Status(s) => {
                        let cod = s
                            .strip_prefix("HTTP ")
                            .and_then(|r| r.split_whitespace().next())
                            .and_then(|c| c.parse::<u16>().ok());
                        let transitorio = matches!(
                            cod,
                            Some(400 | 407 | 408 | 425 | 429 | 500 | 502 | 503 | 504)
                        );
                        (transitorio, s.clone())
                    }
                };
                if !transitorio || tentativa == max_tentativas {
                    return Err(e);
                }
                // Falha de rede pura: so uma segunda chance para nao prender o boot.
                if matches!(&e, HttpErro::Rede(_)) && tentativa >= 2 {
                    return Err(e);
                }
                let espera = Duration::from_millis(300 + 150 * (tentativa as u64 - 1));
                eprintln!(
                    "[esp] guarda anti-cheat: {texto} (tentativa {tentativa}/{max_tentativas}; repetindo em {} ms)",
                    espera.as_millis()
                );
                std::thread::sleep(espera);
                ultima = Some(e);
            }
        }
    }
    Err(ultima.unwrap_or_else(|| HttpErro::Rede("falha desconhecida".into())))
}

fn http_get_once(url: &Url, ua: &str, proxy: Option<&ProxyConfigurado>) -> Result<Vec<u8>, HttpErro> {
    let scheme = url.scheme();
    if scheme != "https" && scheme != "http" {
        return Err(HttpErro::Status(format!(
            "esquema nao suportado em {url}: {scheme}"
        )));
    }
    let host = url
        .host_str()
        .ok_or_else(|| HttpErro::Status(format!("URL sem host: {url}")))?;
    let port = url
        .port_or_known_default()
        .unwrap_or(if scheme == "https" { 443 } else { 80 });
    let mut caminho = url.path().to_string();
    if caminho.is_empty() {
        caminho.push('/');
    }
    if let Some(q) = url.query() {
        caminho.push('?');
        caminho.push_str(q);
    }
    let host_w: Vec<u16> = host.encode_utf16().chain(std::iter::once(0)).collect();
    let ua_w: Vec<u16> = ua.encode_utf16().chain(std::iter::once(0)).collect();
    let verbo_w: Vec<u16> = "GET".encode_utf16().chain(std::iter::once(0)).collect();
    let caminho_w: Vec<u16> = caminho.encode_utf16().chain(std::iter::once(0)).collect();
    let headers_w: Vec<u16> =
        "Accept: */*\r\nAccept-Language: pt-BR,pt;q=0.9,en;q=0.8\r\nCache-Control: no-cache\r\nPragma: no-cache\r\n"
            .encode_utf16()
            .collect();
    // Proxy da guarda: WinHTTP so fala HTTP CONNECT (SOCKS5 fica de fora).
    let proxy_w: Option<Vec<u16>> = match proxy {
        None => None,
        Some(p) => match p.tipo {
            TipoProxy::Http => Some(
                format!("{}:{}", p.host, p.porta)
                    .encode_utf16()
                    .chain(std::iter::once(0))
                    .collect(),
            ),
            TipoProxy::Socks5 => {
                return Err(HttpErro::Rede(
                    "proxy SOCKS5 nao e suportado pela guarda WinHTTP; use proxy \"http\"".into(),
                ));
            }
        },
    };
    let usuario_w: Option<Vec<u16>> = proxy
        .filter(|p| !p.usuario.is_empty())
        .map(|u| u.usuario.encode_utf16().chain(std::iter::once(0)).collect());
    let senha_w: Option<Vec<u16>> = proxy
        .filter(|p| !p.usuario.is_empty())
        .map(|s| s.senha.encode_utf16().chain(std::iter::once(0)).collect());
    unsafe {
        let (acesso, proxy_ptr) = match &proxy_w {
            Some(p) => (WINHTTP_ACCESS_TYPE_NAMED_PROXY, PCWSTR(p.as_ptr())),
            None => (WINHTTP_ACCESS_TYPE_AUTOMATIC_PROXY, PCWSTR::null()),
        };
        let sessao_raw = WinHttpOpen(
            PCWSTR(ua_w.as_ptr()),
            acesso,
            proxy_ptr,
            PCWSTR::null(),
            0,
        );
        if sessao_raw.is_null() {
            return Err(HttpErro::Rede(format!(
                "WinHttpOpen falhou: {}",
                std::io::Error::last_os_error()
            )));
        }
        let sessao = HandleHttp(sessao_raw);
        WinHttpSetTimeouts(sessao.0, 5000, 5000, 10000, 15000)
            .map_err(|e| HttpErro::Rede(format!("WinHttpSetTimeouts: {e}")))?;
        let conexao_raw = WinHttpConnect(sessao.0, PCWSTR(host_w.as_ptr()), port as u16, 0);
        if conexao_raw.is_null() {
            return Err(HttpErro::Rede(format!(
                "WinHttpConnect {host}:{}: {}",
                port,
                std::io::Error::last_os_error()
            )));
        }
        let conexao = HandleHttp(conexao_raw);
        let flags = if scheme == "https" {
            WINHTTP_FLAG_SECURE
        } else {
            WINHTTP_OPEN_REQUEST_FLAGS(0)
        };
        let req_raw = WinHttpOpenRequest(
            conexao.0,
            PCWSTR(verbo_w.as_ptr()),
            PCWSTR(caminho_w.as_ptr()),
            PCWSTR::null(),
            PCWSTR::null(),
            std::ptr::null(),
            flags,
        );
        if req_raw.is_null() {
            return Err(HttpErro::Rede(format!(
                "WinHttpOpenRequest {url}: {}",
                std::io::Error::last_os_error()
            )));
        }
        let req = HandleHttp(req_raw);
        if let (Some(u), Some(s)) = (&usuario_w, &senha_w) {
            WinHttpSetCredentials(
                req.0,
                WINHTTP_AUTH_TARGET_PROXY,
                WINHTTP_AUTH_SCHEME_BASIC.0,
                PCWSTR(u.as_ptr()),
                PCWSTR(s.as_ptr()),
                std::ptr::null_mut(),
            )
            .map_err(|e| HttpErro::Rede(format!("WinHttpSetCredentials (proxy): {e}")))?;
        }
        WinHttpSendRequest(req.0, Some(headers_w.as_slice()), None, 0, 0, 0)
            .map_err(|e| HttpErro::Rede(format!("WinHttpSendRequest {url}: {e}")))?;
        WinHttpReceiveResponse(req.0, std::ptr::null_mut())
            .map_err(|e| HttpErro::Rede(format!("WinHttpReceiveResponse {url}: {e}")))?;
        let mut status: u32 = 0;
        let mut status_len = std::mem::size_of::<u32>() as u32;
        WinHttpQueryHeaders(
            req.0,
            WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER,
            PCWSTR::null(),
            Some(&mut status as *mut u32 as *mut c_void),
            &mut status_len,
            std::ptr::null_mut(),
        )
        .map_err(|e| HttpErro::Rede(format!("WinHttpQueryHeaders {url}: {e}")))?;
        if status != 200 {
            return Err(HttpErro::Status(format!("HTTP {status} em {url}")));
        }
        let mut corpo = Vec::new();
        let mut buf = [0u8; 16384];
        loop {
            let mut disponivel: u32 = 0;
            WinHttpQueryDataAvailable(req.0, &mut disponivel)
                .map_err(|e| HttpErro::Rede(format!("WinHttpQueryDataAvailable {url}: {e}")))?;
            if disponivel == 0 {
                break;
            }
            let pedir = disponivel.min(buf.len() as u32);
            let mut lidos: u32 = 0;
            WinHttpReadData(
                req.0,
                buf.as_mut_ptr() as *mut c_void,
                pedir,
                &mut lidos,
            )
            .map_err(|e| HttpErro::Rede(format!("WinHttpReadData {url}: {e}")))?;
            if lidos == 0 {
                break;
            }
            corpo.extend_from_slice(&buf[..lidos as usize]);
            if corpo.len() > 16 * 1024 * 1024 {
                return Err(HttpErro::Status(format!(
                    "resposta grande demais em {url}"
                )));
            }
        }
        Ok(corpo)
    }
}

fn sha256_hex(bytes: &[u8]) -> String {
    use std::fmt::Write as _;
    let digest = Sha256::digest(bytes);
    let mut out = String::with_capacity(64);
    for b in digest {
        let _ = write!(&mut out, "{b:02x}");
    }
    out
}

fn hash_valido(s: &str) -> bool {
    s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit())
}

fn extrair_atributo(tag: &str, nome: &str) -> Option<String> {
    let bytes = tag.as_bytes();
    let lower = tag.to_ascii_lowercase();
    let needle = nome.to_ascii_lowercase();
    let mut idx = 0usize;
    while let Some(rel) = lower[idx..].find(&needle) {
        let pos = idx + rel;
        let antes_ok = pos == 0 || {
            let c = bytes[pos - 1];
            !(c.is_ascii_alphanumeric() || c == b'-' || c == b'_')
        };
        let mut j = pos + needle.len();
        while j < bytes.len() && bytes[j].is_ascii_whitespace() {
            j += 1;
        }
        if antes_ok && j < bytes.len() && bytes[j] == b'=' {
            j += 1;
            while j < bytes.len() && bytes[j].is_ascii_whitespace() {
                j += 1;
            }
            if j >= bytes.len() {
                return None;
            }
            let q = bytes[j];
            if q == b'"' || q == b'\'' {
                let start = j + 1;
                let end = tag[start..].find(q as char).map(|k| start + k)?;
                return Some(tag[start..end].to_string());
            }
            let start = j;
            let end = tag[start..]
                .find(|c: char| c.is_ascii_whitespace() || c == '>' || c == '/')
                .map(|k| start + k)
                .unwrap_or(tag.len());
            return Some(tag[start..end].to_string());
        }
        idx = pos + needle.len();
    }
    None
}

fn scripts_externos(html: &str) -> Vec<String> {
    let lower = html.to_ascii_lowercase();
    let mut out = Vec::new();
    let mut i = 0usize;
    while let Some(rel) = lower[i..].find("<script") {
        let start = i + rel;
        let Some(gt_rel) = lower[start..].find('>') else {
            break;
        };
        let tag_end = start + gt_rel + 1;
        let tag = &html[start..tag_end];
        if let Some(src) = extrair_atributo(tag, "src") {
            let src = src.trim();
            if !src.is_empty() {
                out.push(src.to_string());
            }
            i = tag_end;
        } else if let Some(close_rel) = lower[tag_end..].find("</script>") {
            i = tag_end + close_rel + "</script>".len();
        } else {
            i = tag_end;
        }
    }
    out
}

fn alvo_anticheat(cfg: &Config) -> (String, String) {
    let arquivo = cfg
        .anticheat_arquivo
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(ANTICHEAT_ARQUIVO_PADRAO);
    let mut arquivo = arquivo.to_string();
    if !arquivo.starts_with('/') {
        arquivo.insert(0, '/');
    }
    let sha = cfg
        .anticheat_sha256
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(ANTICHEAT_SHA256_PADRAO)
        .to_ascii_lowercase();
    (arquivo, sha)
}

fn buscar_anticheat(cfg: &Config, ua: &str) -> Result<AnticheatRemoto, AcErro> {
    let base = Url::parse(cfg.url.trim())
        .map_err(|e| AcErro::Mudou(format!("URL invalida na config: {e}")))?;
    let (arquivo_esperado, _) = alvo_anticheat(cfg);
    let proxy = resolver_proxy(cfg).map_err(AcErro::Indisponivel)?;
    let html_bytes = http_get(&base, ua, proxy.as_ref())?;
    let html = String::from_utf8_lossy(&html_bytes);

    let mut urls: Vec<Url> = Vec::new();
    for src in scripts_externos(&html) {
        if let Ok(u) = base.join(&src) {
            if base.scheme() == "https" && u.scheme() != "https" {
                continue;
            }
            if !urls.iter().any(|x| x.as_str() == u.as_str()) {
                urls.push(u);
            }
        }
    }

    // 1) o caminho fixado ainda esta referenciado no HTML?
    let mut escolhido: Option<Url> = urls
        .iter()
        .find(|u| u.path() == arquivo_esperado.as_str())
        .cloned();

    // 2) senao, procura um unico script /bundle/vendor-*.js (exclui fisica vendor-rapier-*)
    if escolhido.is_none() {
        let candidatos: Vec<&Url> = urls
            .iter()
            .filter(|u| {
                let p = u.path().to_ascii_lowercase();
                p.contains("/bundle/vendor-") && !p.contains("vendor-rapier-")
            })
            .collect();
        match candidatos.len() {
            1 => escolhido = Some(candidatos[0].clone()),
            0 => {
                return Err(AcErro::Mudou(format!(
                    "script do anti-cheat nao encontrado no HTML (esperado {arquivo_esperado})"
                )));
            }
            n => {
                return Err(AcErro::Mudou(format!(
                    "mais de um candidato a script do anti-cheat no HTML ({n}); esperado {arquivo_esperado}"
                )));
            }
        }
    }
    let url = escolhido.unwrap();
    let js = http_get(&url, ua, proxy.as_ref())?;
    let sha256 = sha256_hex(&js);
    Ok(AnticheatRemoto {
        arquivo: url.path().to_string(),
        url,
        sha256,
        bytes: js.len(),
    })
}

fn checar_anticheat(cfg: &Config, ua: &str) -> AcChecagem {
    let (arquivo_esperado, esperado) = alvo_anticheat(cfg);
    if !hash_valido(&esperado) {
        return AcChecagem::Mudou(format!(
            "anticheat_sha256 invalido na config (use 64 caracteres hex): {esperado}"
        ));
    }
    match buscar_anticheat(cfg, ua) {
        Ok(remoto) => {
            if remoto.sha256 != esperado {
                AcChecagem::Mudou(format!(
                    "script do anti-cheat mudou: {} -> sha256 {} ({} bytes); esperado {} / sha256 {}",
                    remoto.arquivo, remoto.sha256, remoto.bytes, arquivo_esperado, esperado
                ))
            } else {
                AcChecagem::Ok(remoto)
            }
        }
        Err(AcErro::Mudou(e)) => AcChecagem::Mudou(e),
        Err(AcErro::Indisponivel(e)) => AcChecagem::Indisponivel(e),
    }
}

fn verificar_anticheat(cfg: &Config, ua: &str) -> Result<AnticheatRemoto, String> {
    match checar_anticheat(cfg, ua) {
        AcChecagem::Ok(r) => Ok(r),
        AcChecagem::Mudou(e) | AcChecagem::Indisponivel(e) => Err(e),
    }
}

// Reabre o app num processo novo (que passa de novo pela guarda completa no
// boot) e encerra o atual. Usado quando a pagina recarrega, o WebView2 falha ou
// o anti-cheat muda no servidor durante a sessao.
fn reiniciar_processo(motivo: &str) -> ! {
    if ENCERRANDO.swap(true, Ordering::SeqCst) {
        std::process::exit(0);
    }
    eprintln!("[esp] reabrindo processo: {motivo}");
    let args: Vec<std::ffi::OsString> = std::env::args_os().skip(1).collect();
    match std::env::current_exe() {
        Ok(exe) => match std::process::Command::new(&exe).args(&args).spawn() {
            Ok(child) => eprintln!("[esp] novo processo iniciado (pid {})", child.id()),
            Err(e) => eprintln!("[esp] falha ao reabrir processo: {e}"),
        },
        Err(e) => eprintln!("[esp] nao consegui resolver o executavel: {e}"),
    }
    std::process::exit(0);
}

fn iniciar_rechecagem_anticheat(cfg: Config, ua: String) {
    std::thread::spawn(move || loop {
        std::thread::sleep(INTERVALO_RECHECAGEM_AC);
        if ENCERRANDO.load(Ordering::SeqCst) {
            return;
        }
        match checar_anticheat(&cfg, &ua) {
            AcChecagem::Ok(_) => {}
            AcChecagem::Mudou(e) => {
                eprintln!("[esp] rechecagem do anti-cheat: {e}");
                reiniciar_processo("script do anti-cheat mudou no servidor");
            }
            AcChecagem::Indisponivel(e) => {
                eprintln!(
                    "[esp] rechecagem do anti-cheat indisponivel (tentativa ignorada): {e}"
                );
            }
        }
    });
}

fn aviso_anticheat(texto: &str) {
    let titulo: Vec<u16> = "pbweb ESP - anti-cheat"
        .encode_utf16()
        .chain(std::iter::once(0))
        .collect();
    let msg: Vec<u16> = texto.encode_utf16().chain(std::iter::once(0)).collect();
    unsafe {
        let _ = MessageBoxW(
            None,
            PCWSTR(msg.as_ptr()),
            PCWSTR(titulo.as_ptr()),
            MB_OK | MB_ICONWARNING | MB_SETFOREGROUND | MB_TOPMOST,
        );
    }
}

#[derive(Clone)]
struct RuntimeConfig {
    mostrar_caixa: bool,
    mostrar_nick: bool,
    mostrar_distancia: bool,
    mostrar_vida: bool,
    mostrar_linhas: bool,
    mostrar_esqueleto: bool,
    mostrar_apenas_visiveis: bool,
    free_for_all: bool,
    recoil_escala: f32,
    spread_escala: f32,
    distancia_max: f32,
    aimbot_modo: String,
    aimbot_ativo: bool,
    aimbot_osso: String,
    mostrar_fov: bool,
    aimbot_fov: f32,
    aimbot_suavidade: f32,
    aimbot_sens: f32,
    aimbot_tecla: String,
    shadowcat: bool,
    fly: bool,
    wallshot: bool,
    no_flash: bool,
    velocidade_escala: f32,
    salto_escala: f32,
    cadencia_escala: f32,
    recarga_escala: f32,
    alcance_faca: f32,
    municao_infinita: bool,
    rpg_killer: bool,
    teleport_bomb: bool,
    pause_to_kill: bool,
    weapon_hack: String,
    c4_anywhere: bool,
    defuse_anywhere: bool,
    autoshot: String,
    dano_escala: f32,
    multi_faca: u32,
    faca_rapida: f32,
    troca_rapida: f32,
    bomba_rapida: f32,
    no_smoke: bool,
    auto_respawn: bool,
    sem_dano_queda: bool,
    auto_kill: bool,
    painel_visivel: bool,
}

// Le o novo seletor "Aimbot" (off/normal/silent). Valores do antigo
// aimbot_modo de ativacao ("segurar"/"alternar") sao ignorados para nao
// quebrar configs antigas; valor desconhecido desliga com seguranca.
fn modo_configurado(c: &Config) -> Option<String> {
    let raw = c.aimbot_modo.as_deref()?.trim().to_ascii_lowercase();
    match raw.as_str() {
        "" | "segurar" | "alternar" | "hold" | "toggle" => None,
        "off" | "desligado" | "inativo" | "none" => Some("off".into()),
        "normal" | "mirar" | "mira" => Some("normal".into()),
        "silent" | "silencioso" | "silent_aim" => Some("silent".into()),
        _ => Some("off".into()),
    }
}

fn osso_configurado(c: &Config, s: &str) -> String {
    let osso = normalizar_osso(s);
    if c.aimbot_cabeca && osso != "off" {
        "cabeca".to_string()
    } else {
        osso
    }
}

// Resolve os dois seletores da aba AIMBOT:
// - "Aimbot" (modo): off | normal | silent
// - "Aim Bone": off | cabeca | pescoco | peito | barriga | aleatorio
//
// Configs antigas (sem aimbot_modo) seguem o comportamento anterior: um osso
// selecionado liga o modo normal; aimbot_ativo/aimbot_cabeca sao legado.
// O RuntimeConfig so fica ativo quando modo != off e osso != off.
fn resolver_aimbot(c: &Config) -> (String, String, bool) {
    let osso_legado = if c.aimbot_cabeca {
        "cabeca".to_string()
    } else {
        "peito".to_string()
    };
    let osso_cfg = c
        .aimbot_osso
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let modo_cfg = modo_configurado(c);

    let (modo, osso) = if let Some(modo) = modo_cfg {
        let osso = match osso_cfg {
            Some(s) => osso_configurado(c, s),
            None => osso_legado.clone(),
        };
        if modo == "off" {
            (modo, osso)
        } else {
            // Modo ativo sem osso valido (ex.: aimbot_osso:"off" com silent):
            // usa o osso padrao para nao deixar o modo armado sem alvo.
            let osso = if osso == "off" { "peito".to_string() } else { osso };
            (modo, osso)
        }
    } else {
        match osso_cfg {
            None => {
                if c.aimbot_ativo.unwrap_or(false) {
                    ("normal".to_string(), osso_legado)
                } else {
                    ("off".to_string(), "off".to_string())
                }
            }
            Some(s) => {
                let osso = osso_configurado(c, s);
                if osso == "off" {
                    ("off".to_string(), "off".to_string())
                } else if c.aimbot_ativo == Some(false) {
                    ("off".to_string(), osso)
                } else {
                    ("normal".to_string(), osso)
                }
            }
        }
    };
    let ativo = modo != "off" && osso != "off";
    (modo, osso, ativo)
}

impl RuntimeConfig {
    fn from_config(c: &Config) -> Self {
        let (aimbot_modo, aimbot_osso, aimbot_ativo) = resolver_aimbot(c);
        Self {
            mostrar_caixa: c.mostrar_caixa,
            mostrar_nick: c.mostrar_nick,
            mostrar_distancia: c.mostrar_distancia,
            mostrar_vida: c.mostrar_vida,
            mostrar_linhas: c.mostrar_linhas,
            mostrar_esqueleto: c.mostrar_esqueleto,
            mostrar_apenas_visiveis: c.mostrar_apenas_visiveis,
            free_for_all: c.free_for_all,
            recoil_escala: if c.no_recoil {
                0.0
            } else {
                normalizar_escala(c.recoil_escala)
            },
            spread_escala: if c.no_spread {
                0.0
            } else {
                normalizar_escala(c.spread_escala)
            },
            distancia_max: c.distancia_max,
            aimbot_modo,
            aimbot_ativo,
            aimbot_osso,
            mostrar_fov: c.mostrar_fov,
            aimbot_fov: c.aimbot_fov,
            aimbot_suavidade: c.aimbot_suavidade,
            aimbot_sens: c.aimbot_sens,
            aimbot_tecla: normalizar_tecla(&c.aimbot_tecla),
            shadowcat: c.shadowcat,
            fly: c.fly,
            wallshot: c.wallshot,
            no_flash: c.no_flash,
            velocidade_escala: normalizar_intervalo(c.velocidade_escala, 1.0, 3.0),
            salto_escala: normalizar_intervalo(c.salto_escala, 1.0, 3.0),
            cadencia_escala: normalizar_intervalo(c.cadencia_escala, 1.0, 3.0),
            recarga_escala: normalizar_intervalo(c.recarga_escala, 1.0, 3.0),
            alcance_faca: normalizar_intervalo(c.alcance_faca, 1.0, 4.0),
            municao_infinita: c.municao_infinita,
            rpg_killer: c.rpg_killer,
            teleport_bomb: c.teleport_bomb,
            pause_to_kill: c.pause_to_kill,
            weapon_hack: normalizar_weapon_hack(&c.weapon_hack),
            c4_anywhere: c.c4_anywhere,
            defuse_anywhere: c.defuse_anywhere,
            autoshot: normalizar_autoshot(&c.autoshot),
            dano_escala: normalizar_intervalo(c.dano_escala, 1.0, 10.0),
            multi_faca: c.multi_faca.clamp(1, 5),
            faca_rapida: normalizar_intervalo(c.faca_rapida, 1.0, 5.0),
            troca_rapida: normalizar_intervalo(c.troca_rapida, 1.0, 5.0),
            bomba_rapida: normalizar_intervalo(c.bomba_rapida, 1.0, 5.0),
            no_smoke: c.no_smoke,
            auto_respawn: c.auto_respawn,
            sem_dano_queda: c.sem_dano_queda,
            auto_kill: c.auto_kill,
            painel_visivel: c.painel_visivel,
        }
    }
}

// "Aimbot": modo de atuacao (Off, Normal puxa a mira, Silent redireciona o tiro).
const AIMBOT_MODOS: [&str; 3] = ["off", "normal", "silent"];
// "Aim Bone": Off + ossos do alvo + Aleatorio.
const AIMBOT_OPCOES: [&str; 6] = ["off", "cabeca", "pescoco", "peito", "barriga", "aleatorio"];
// Sempre "segurar": a tecla/AUTO fica em TECLAS_AIM. AUTO = mira sem tecla.
const TECLAS_AIM: [&str; 12] = [
    "X", "C", "V", "F", "SHIFT", "CTRL", "ALT", "SPACE", "CAPSLOCK", "MOUSE4", "MOUSE1", "AUTO",
];

fn normalizar_osso(s: &str) -> String {
    match s.trim().to_ascii_lowercase().as_str() {
        "off" | "desligado" | "inativo" | "none" => "off",
        "aleatorio" | "aleatório" | "random" | "rand" => "aleatorio",
        "cabeca" | "cabeça" => "cabeca",
        "pescoco" | "pescoço" => "pescoco",
        "barriga" | "estomago" => "barriga",
        _ => "peito",
    }
    .into()
}

fn normalizar_escala(v: f32) -> f32 {
    if v.is_finite() {
        v.clamp(0.0, 1.0)
    } else {
        1.0
    }
}

// Escalas multiplicativas da aba EXTRA (1.00 = original, ate `max`), com passo
// de 0.25 no painel.
fn normalizar_intervalo(v: f32, min: f32, max: f32) -> f32 {
    if v.is_finite() {
        let c = v.clamp(min, max);
        (c * 100.0).round() / 100.0
    } else {
        1.0
    }
}

fn passo_escala(v: f32, dir: i32, min: f32, max: f32) -> f32 {
    let atual = normalizar_intervalo(v, min, max);
    let passos = (atual * 4.0).round() as i32 + dir;
    (passos as f32 / 4.0).clamp(min, max)
}

fn normalizar_tecla(s: &str) -> String {
    let t = s.trim().to_ascii_uppercase();
    if TECLAS_AIM.contains(&t.as_str()) {
        t
    } else {
        "MOUSE1".into()
    }
}

fn rotulo_osso(s: &str) -> &'static str {
    match s {
        "off" => "Off",
        "aleatorio" => "Aleatório",
        "cabeca" => "Cabeca",
        "pescoco" => "Pescoco",
        "barriga" => "Barriga",
        _ => "Peito",
    }
}

fn rotulo_modo(s: &str) -> &'static str {
    match s {
        "normal" => "Normal",
        "silent" => "Silent",
        _ => "Off",
    }
}

fn rotulo_aimbot(cfg: &RuntimeConfig) -> &'static str {
    rotulo_modo(&cfg.aimbot_modo)
}

fn atualizar_ativo_aimbot(cfg: &mut RuntimeConfig) {
    cfg.aimbot_ativo = cfg.aimbot_modo != "off" && cfg.aimbot_osso != "off";
}

// "Aimbot": alterna Off -> Normal -> Silent. Ligar um modo sem bone escolhido
// usa "Peito" como padrao; desligar preserva o bone exibido em "Aim Bone".
fn ciclo_modo_aimbot(cfg: &mut RuntimeConfig, delta: i32) {
    cfg.aimbot_modo = ciclo_lista(&AIMBOT_MODOS, &cfg.aimbot_modo, delta);
    if cfg.aimbot_modo != "off" && cfg.aimbot_osso == "off" {
        cfg.aimbot_osso = "peito".into();
    }
    atualizar_ativo_aimbot(cfg);
}

// "Aim Bone": escolher um osso com o modo Off liga o Normal (comportamento
// antigo); escolher Off tambem desliga o Aimbot.
fn ciclo_osso_aimbot(cfg: &mut RuntimeConfig, delta: i32) {
    let atual = cfg.aimbot_osso.clone();
    let novo = ciclo_lista(&AIMBOT_OPCOES, &atual, delta);
    cfg.aimbot_osso = novo;
    if cfg.aimbot_osso == "off" {
        cfg.aimbot_modo = "off".into();
    } else if cfg.aimbot_modo == "off" {
        cfg.aimbot_modo = "normal".into();
    }
    atualizar_ativo_aimbot(cfg);
}

fn rotulo_tecla(s: &str) -> &str {
    if s == "AUTO" { "Auto" } else { s }
}

// "Weapon Hack": Off + armas classicas de Point Blank (id real do weapons.json).
const WEAPON_HACK_OPCOES: [&str; 8] = [
    "off", "k2", "ak47", "m4spr", "cheytac", "jackhammer", "rpg7", "hk69",
];

fn normalizar_weapon_hack(s: &str) -> String {
    match s.trim().to_ascii_lowercase().as_str() {
        "k2" | "k-2" | "103004" => "k2",
        "ak47" | "ak-47" | "ak" | "103015" => "ak47",
        "m4spr" | "m4-spr" | "m4" | "105020" => "m4spr",
        "cheytac" | "cheytec" | "m200" | "105030" => "cheytac",
        "jackhammer" | "jack" | "106019" => "jackhammer",
        "rpg7" | "rpg" | "116002" => "rpg7",
        "hk69" | "202026" => "hk69",
        _ => "off",
    }
    .into()
}

fn weapon_hack_id(s: &str) -> u32 {
    match s {
        "k2" => 103004,
        "ak47" => 103015,
        "m4spr" => 105020,
        "cheytac" => 105030,
        "jackhammer" => 106019,
        "rpg7" => 116002,
        "hk69" => 202026,
        _ => 0,
    }
}

// "Auto Shot": Off | Auto (sempre) | teclas/botoes segurados para ativar.
const AUTOSHOT_OPCOES: [&str; 13] = [
    "off", "auto", "MOUSE2", "MOUSE4", "ALT", "SHIFT", "CTRL", "SPACE", "X", "C", "V", "F",
    "CAPSLOCK",
];

fn normalizar_autoshot(s: &str) -> String {
    match s.trim().to_ascii_uppercase().as_str() {
        "" | "OFF" | "DESLIGADO" | "INATIVO" | "NONE" => "off",
        "AUTO" => "auto",
        "MOUSE2" | "MOUSERIGHT" | "RMB" | "RIGHT" | "BOTAO2" => "MOUSE2",
        "MOUSE4" | "XBUTTON1" => "MOUSE4",
        "ALT" | "ALTLEFT" => "ALT",
        "SHIFT" | "SHIFTLEFT" => "SHIFT",
        "CTRL" | "CONTROL" | "CONTROLLEFT" => "CTRL",
        "SPACE" => "SPACE",
        "X" => "X",
        "C" => "C",
        "V" => "V",
        "F" => "F",
        "CAPSLOCK" => "CAPSLOCK",
        _ => "off",
    }
    .into()
}

fn rotulo_autoshot(s: &str) -> &'static str {
    match s {
        "auto" => "Auto",
        "MOUSE2" => "Mouse2",
        "MOUSE4" => "Mouse4",
        "ALT" => "Alt",
        "SHIFT" => "Shift",
        "CTRL" => "Ctrl",
        "SPACE" => "Space",
        "X" => "X",
        "C" => "C",
        "V" => "V",
        "F" => "F",
        "CAPSLOCK" => "CapsLock",
        _ => "Off",
    }
}

fn rotulo_weapon_hack(s: &str) -> &'static str {
    match s {
        "k2" => "K-2",
        "ak47" => "AK-47",
        "m4spr" => "M4-SPR",
        "cheytac" => "Cheytac",
        "jackhammer" => "JackHammer",
        "rpg7" => "RPG7",
        "hk69" => "HK69",
        _ => "Off",
    }
}

fn ciclo_lista(lista: &[&str], atual: &str, delta: i32) -> String {
    let n = lista.len() as i32;
    let mut idx = lista.iter().position(|x| *x == atual).unwrap_or(0) as i32;
    idx = (idx + delta).rem_euclid(n);
    lista[idx as usize].to_string()
}

fn runtime_json(cfg: &RuntimeConfig) -> serde_json::Value {
    serde_json::json!({
        "t": "cfg",
        "mostrar_caixa": cfg.mostrar_caixa,
        "mostrar_nick": cfg.mostrar_nick,
        "mostrar_distancia": cfg.mostrar_distancia,
        "mostrar_vida": cfg.mostrar_vida,
        "mostrar_linhas": cfg.mostrar_linhas,
        "mostrar_esqueleto": cfg.mostrar_esqueleto,
        "mostrar_apenas_visiveis": cfg.mostrar_apenas_visiveis,
        "free_for_all": cfg.free_for_all,
        "recoil_escala": cfg.recoil_escala,
        "spread_escala": cfg.spread_escala,
        "distancia_max": cfg.distancia_max,
        "aimbot_modo": cfg.aimbot_modo,
        "aimbot_ativo": cfg.aimbot_ativo,
        "aimbot_osso": cfg.aimbot_osso,
        "mostrar_fov": cfg.mostrar_fov,
        "aimbot_fov": cfg.aimbot_fov,
        "aimbot_suavidade": cfg.aimbot_suavidade,
        "aimbot_sens": cfg.aimbot_sens,
        "aimbot_tecla": cfg.aimbot_tecla,
        "shadowcat": cfg.shadowcat,
        "fly": cfg.fly,
        "wallshot": cfg.wallshot,
        "no_flash": cfg.no_flash,
        "velocidade_escala": cfg.velocidade_escala,
        "salto_escala": cfg.salto_escala,
        "cadencia_escala": cfg.cadencia_escala,
        "recarga_escala": cfg.recarga_escala,
        "alcance_faca": cfg.alcance_faca,
        "municao_infinita": cfg.municao_infinita,
        "rpg_killer": cfg.rpg_killer,
        "teleport_bomb": cfg.teleport_bomb,
        "pause_to_kill": cfg.pause_to_kill,
        "weapon_hack": cfg.weapon_hack,
        "weapon_hack_id": weapon_hack_id(&cfg.weapon_hack),
        "c4_anywhere": cfg.c4_anywhere,
        "defuse_anywhere": cfg.defuse_anywhere,
        "autoshot": cfg.autoshot,
        "dano_escala": cfg.dano_escala,
        "multi_faca": cfg.multi_faca,
        "faca_rapida": cfg.faca_rapida,
        "troca_rapida": cfg.troca_rapida,
        "bomba_rapida": cfg.bomba_rapida,
        "no_smoke": cfg.no_smoke,
        "auto_respawn": cfg.auto_respawn,
        "sem_dano_queda": cfg.sem_dano_queda,
        "auto_kill": cfg.auto_kill,
    })
}

struct UiState {
    cfg: RuntimeConfig,
    painel_hwnd: HWND,
    insert_antes: bool,
    aba: usize,
}

impl Default for UiState {
    fn default() -> Self {
        Self {
            cfg: RuntimeConfig::from_config(&Config::default()),
            painel_hwnd: HWND(std::ptr::null_mut()),
            insert_antes: false,
            aba: 0,
        }
    }
}

fn enviar_cfg_js() {
    let payload = UI.with(|cell| {
        let ui = cell.borrow();
        runtime_json(&ui.cfg).to_string()
    });
    WEBVIEW_GL.with(|cell| {
        if let Some(wv) = cell.borrow().as_ref() {
            let h = HSTRING::from(payload);
            unsafe {
                let _ = wv.PostWebMessageAsJson(&h);
            }
        }
    });
}

// ---------------------------------------------------------------------------
// Versao do runtime WebView2 -> UA/UA-CH de Chrome coerente
// ---------------------------------------------------------------------------
fn versao_webview2() -> String {
    unsafe {
        let mut pw = PWSTR::null();
        if GetAvailableCoreWebView2BrowserVersionString(PCWSTR::null(), &mut pw).is_ok()
            && !pw.is_null()
        {
            let s = take_pwstr(pw);
            if !s.is_empty() {
                return s;
            }
        }
    }
    String::new()
}

fn parse_versao(orig: &str) -> (String, String) {
    let base = orig
        .trim()
        .split(|c: char| c == ' ' || c == '(')
        .next()
        .unwrap_or("");
    let partes: Vec<&str> = base.split('.').filter(|p| !p.is_empty()).collect();
    if partes.is_empty() {
        return ("143".into(), "143.0.0.0".into());
    }
    let major = partes[0].to_string();
    let mut full: Vec<String> = partes.iter().take(4).map(|s| s.to_string()).collect();
    while full.len() < 4 {
        full.push("0".into());
    }
    (major, full.join("."))
}

// Versoes estaveis do Chromium por major (chromiumdash, 24/12/2026). O Edge
// usa a mesma major do Chromium, mas build propria (ex.: Edge 159.0.4402.78
// roda Chromium 159.0.8154.113). O UA-CH do Edge real lista as duas builds.
const CHROMIUM_VERSOES: &[(&str, &str)] = &[
    ("136", "136.0.7103.116"),
    ("137", "137.0.7151.122"),
    ("138", "138.0.7204.185"),
    ("139", "139.0.7258.157"),
    ("140", "140.0.7339.210"),
    ("141", "141.0.7390.125"),
    ("142", "142.0.7444.177"),
    ("143", "143.0.7499.194"),
    ("144", "144.0.7559.135"),
    ("145", "145.0.7632.162"),
    ("146", "146.0.7680.180"),
    ("147", "147.0.7727.139"),
    ("148", "148.0.7778.218"),
    ("149", "149.0.7827.201"),
    ("150", "150.0.7871.189"),
    ("151", "151.0.7922.176"),
    ("152", "152.0.7977.85"),
    ("153", "153.0.8010.55"),
    ("154", "154.0.8037.100"),
    ("155", "155.0.8059.86"),
    ("156", "156.0.8078.82"),
    ("157", "157.0.8103.81"),
    ("158", "158.0.8127.110"),
    ("159", "159.0.8154.113"),
    ("160", "160.0.8195.45"),
];

fn versao_chromium_para(major: &str) -> String {
    if let Some((_, v)) = CHROMIUM_VERSOES.iter().find(|(m, _)| *m == major) {
        return (*v).to_string();
    }
    if let Ok(m) = major.parse::<i64>() {
        if (100..=200).contains(&m) {
            let branch = 8154 + (m - 159) * 50;
            return format!("{m}.0.{branch}.100");
        }
    }
    CHROMIUM_VERSOES[23].1.to_string()
}



// ---------------------------------------------------------------------------
// Mensagens vindas do script injetado
// ---------------------------------------------------------------------------
#[derive(Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct ItemMsg {
    x: f32,
    y: f32,
    w: f32,
    h: f32,
    nick: String,
    dist: String,
    hp: Option<f32>,
    max_hp: Option<f32>,
    aliado: bool,
    ossos: Vec<[f32; 4]>,
}

#[derive(Clone, Default, Deserialize)]
#[serde(default)]
struct FrameMsg {
    t: String,
    dpr: f32,
    itens: Vec<ItemMsg>,
}

#[derive(Clone)]
struct Frame {
    dpr: f32,
    itens: Vec<ItemMsg>,
}

fn tratar_mensagem(s: &str) {
    let Ok(v) = serde_json::from_str::<serde_json::Value>(s) else {
        return;
    };
    match v.get("t").and_then(|t| t.as_str()) {
        Some("diag") => println!("[esp] diagnostico: {s}"),
        Some("hello") => enviar_cfg_js(),
        Some("debug") => println!("[esp] debug: {s}"),
        Some("erro") => println!("[esp] erro no script: {s}"),
        Some("frame") => {
            if let Ok(f) = serde_json::from_value::<FrameMsg>(v) {
                if let Ok(mut g) = FRAME.lock() {
                    *g = Some(Frame {
                        dpr: f.dpr,
                        itens: f.itens,
                    });
                }
            }
        }
        _ => {}
    }
}

// ---------------------------------------------------------------------------
// Overlay nativo (ESP)
// ---------------------------------------------------------------------------
struct OverlayState {
    mem_dc: HDC,
    dib: HBITMAP,
    old_dib: HGDIOBJ,
    pixels: *mut u32,
    w: i32,
    h: i32,
    visible: bool,
    fonte: HFONT,
    fonte_px: i32,
}

fn rgb(r: u8, g: u8, b: u8) -> COLORREF {
    COLORREF(r as u32 | ((g as u32) << 8) | ((b as u32) << 16))
}

fn garantir_dib(st: &mut OverlayState, w: i32, h: i32) {
    if w <= 0 || h <= 0 {
        return;
    }
    if st.w == w && st.h == h && !st.pixels.is_null() && !st.dib.0.is_null() {
        return;
    }
    unsafe {
        if !st.dib.0.is_null() {
            SelectObject(st.mem_dc, st.old_dib);
            let _ = DeleteObject(HGDIOBJ(st.dib.0));
            st.dib = HBITMAP::default();
            st.old_dib = HGDIOBJ::default();
            st.pixels = std::ptr::null_mut();
        }
        let mut bmi: BITMAPINFO = std::mem::zeroed();
        bmi.bmiHeader.biSize = std::mem::size_of::<BITMAPINFOHEADER>() as u32;
        bmi.bmiHeader.biWidth = w;
        bmi.bmiHeader.biHeight = -h;
        bmi.bmiHeader.biPlanes = 1;
        bmi.bmiHeader.biBitCount = 32;
        bmi.bmiHeader.biCompression = BI_RGB.0;
        let mut bits: *mut c_void = std::ptr::null_mut();
        match CreateDIBSection(Some(st.mem_dc), &bmi, DIB_RGB_COLORS, &mut bits, None, 0) {
            Ok(dib) => {
                st.old_dib = SelectObject(st.mem_dc, HGDIOBJ(dib.0));
                st.dib = dib;
                st.pixels = bits as *mut u32;
                st.w = w;
                st.h = h;
            }
            Err(_) => {
                st.w = 0;
                st.h = 0;
            }
        }
    }
}

fn garantir_fonte(st: &mut OverlayState, px: i32) {
    if st.fonte_px == px && !st.fonte.0.is_null() {
        return;
    }
    unsafe {
        if !st.fonte.0.is_null() {
            let _ = DeleteObject(HGDIOBJ(st.fonte.0));
        }
        st.fonte = CreateFontW(
            -px,
            0,
            0,
            0,
            FW_SEMIBOLD.0 as i32,
            0,
            0,
            0,
            DEFAULT_CHARSET,
            OUT_DEFAULT_PRECIS,
            CLIP_DEFAULT_PRECIS,
            ANTIALIASED_QUALITY,
            (DEFAULT_PITCH.0 as u32) | (FF_DONTCARE.0 as u32),
            w!("Segoe UI"),
        );
        st.fonte_px = px;
    }
}

fn desenhar_fov(st: &OverlayState, cfg: &RuntimeConfig, dpr: f32) {
    let cx = st.w / 2;
    let cy = st.h / 2;
    let raio = (cfg.aimbot_fov * dpr).round().max(4.0) as i32;
    unsafe {
        let cor = if cfg.aimbot_ativo {
            rgb(90, 220, 255)
        } else {
            rgb(150, 160, 175)
        };
        let pen_w = ((1.5 * dpr).round() as i32).max(1);
        let pen = CreatePen(PS_SOLID, pen_w, cor);
        let old_pen = SelectObject(st.mem_dc, HGDIOBJ(pen.0));
        let old_brush = SelectObject(st.mem_dc, GetStockObject(HOLLOW_BRUSH));
        let _ = Ellipse(st.mem_dc, cx - raio, cy - raio, cx + raio, cy + raio);
        SelectObject(st.mem_dc, old_pen);
        SelectObject(st.mem_dc, old_brush);
        let _ = DeleteObject(HGDIOBJ(pen.0));
    }
}

fn desenhar_texto(hdc: HDC, x: i32, y: i32, texto: &str, align: TEXT_ALIGN_OPTIONS, cor: COLORREF) {
    let wide: Vec<u16> = texto.encode_utf16().collect();
    unsafe {
        let _ = SetTextAlign(hdc, align);
        let _ = SetTextColor(hdc, cor);
        let _ = TextOutW(hdc, x, y, &wide);
    }
}

fn desenhar_frame(st: &mut OverlayState, frame: &Frame) {
    let cfg = UI.with(|c| c.borrow().cfg.clone());
    let hdc = st.mem_dc;
    let dpr = if frame.dpr > 0.0 { frame.dpr } else { 1.0 };
    let font_px = ((12.0 * dpr).round() as i32).clamp(10, 64);
    garantir_fonte(st, font_px);
    if st.fonte.0.is_null() {
        return;
    }

    unsafe {
        let _ = SetBkMode(hdc, TRANSPARENT);
        let _ = SetTextColor(hdc, rgb(255, 255, 255));
        let _ = SetTextAlign(hdc, TEXT_ALIGN_OPTIONS(TA_CENTER.0 | TA_BOTTOM.0));
        let old_font = SelectObject(hdc, HGDIOBJ(st.fonte.0));
        let hollow = GetStockObject(HOLLOW_BRUSH);

        let line_h = ((font_px as f32) * 1.15).round().max(1.0) as i32;
        let margin = ((4.0 * dpr).round() as i32).max(2);
        let pen_w = ((1.5 * dpr).round() as i32).max(2);
        let largura_overlay = st.w;

        for item in &frame.itens {
            let left = (item.x * dpr).round() as i32;
            let top = (item.y * dpr).round() as i32;
            let right = ((item.x + item.w) * dpr).round() as i32;
            let bottom = ((item.y + item.h) * dpr).round() as i32;
            if right - left < 2 || bottom - top < 2 {
                continue;
            }
            let (r, g, b) = if item.aliado {
                (62, 224, 122)
            } else {
                (255, 91, 107)
            };
            let cx = (left + right) / 2;

            if cfg.mostrar_linhas {
                let pen_linha = CreatePen(PS_SOLID, ((1.0 * dpr).round() as i32).max(1), rgb(r, g, b));
                let old_pen = SelectObject(hdc, HGDIOBJ(pen_linha.0));
                let _ = MoveToEx(hdc, largura_overlay / 2, st.h - 2, None);
                let _ = LineTo(hdc, cx, bottom);
                SelectObject(hdc, old_pen);
                let _ = DeleteObject(HGDIOBJ(pen_linha.0));
            }

            if cfg.mostrar_esqueleto && !item.ossos.is_empty() {
                let pen_sk_borda = CreatePen(PS_SOLID, pen_w + 2, rgb(10, 10, 10));
                let pen_sk_cor = CreatePen(PS_SOLID, pen_w, rgb(r, g, b));
                let old_pen_sk = SelectObject(hdc, HGDIOBJ(pen_sk_borda.0));
                for seg in &item.ossos {
                    let _ = MoveToEx(
                        hdc,
                        (seg[0] * dpr).round() as i32,
                        (seg[1] * dpr).round() as i32,
                        None,
                    );
                    let _ = LineTo(
                        hdc,
                        (seg[2] * dpr).round() as i32,
                        (seg[3] * dpr).round() as i32,
                    );
                }
                SelectObject(hdc, HGDIOBJ(pen_sk_cor.0));
                for seg in &item.ossos {
                    let _ = MoveToEx(
                        hdc,
                        (seg[0] * dpr).round() as i32,
                        (seg[1] * dpr).round() as i32,
                        None,
                    );
                    let _ = LineTo(
                        hdc,
                        (seg[2] * dpr).round() as i32,
                        (seg[3] * dpr).round() as i32,
                    );
                }
                SelectObject(hdc, old_pen_sk);
                let _ = DeleteObject(HGDIOBJ(pen_sk_borda.0));
                let _ = DeleteObject(HGDIOBJ(pen_sk_cor.0));
            }

            if cfg.mostrar_caixa {
                let pen_borda = CreatePen(PS_SOLID, pen_w + 2, rgb(10, 10, 10));
                let old_pen = SelectObject(hdc, HGDIOBJ(pen_borda.0));
                let old_brush = SelectObject(hdc, hollow);
                let _ = Rectangle(hdc, left, top, right, bottom);
                let pen_cor = CreatePen(PS_SOLID, pen_w, rgb(r, g, b));
                SelectObject(hdc, HGDIOBJ(pen_cor.0));
                let _ = Rectangle(hdc, left, top, right, bottom);
                SelectObject(hdc, old_pen);
                SelectObject(hdc, old_brush);
                let _ = DeleteObject(HGDIOBJ(pen_borda.0));
                let _ = DeleteObject(HGDIOBJ(pen_cor.0));
            }

            if cfg.mostrar_vida {
                if let (Some(hp), Some(max_hp)) = (item.hp, item.max_hp) {
                    if max_hp > 0.0 {
                        let frac = (hp / max_hp).clamp(0.0, 1.0);
                        let bar_w = ((3.0 * dpr).round() as i32).max(3);
                        let gap = ((4.0 * dpr).round() as i32).max(2);
                        let bx = left - bar_w - gap;
                        let bg = RECT {
                            left: bx,
                            top,
                            right: bx + bar_w,
                            bottom,
                        };
                        let brush_bg = CreateSolidBrush(rgb(24, 24, 24));
                        FillRect(hdc, &bg, brush_bg);
                        let _ = DeleteObject(HGDIOBJ(brush_bg.0));
                        let fill_h = (((bottom - top) as f32) * frac).round() as i32;
                        if fill_h > 0 {
                            let fr = RECT {
                                left: bx,
                                top: bottom - fill_h,
                                right: bx + bar_w,
                                bottom,
                            };
                            let (cr, cg, cb) = if frac > 0.5 {
                                (62, 224, 122)
                            } else if frac > 0.25 {
                                (242, 201, 76)
                            } else {
                                (255, 91, 107)
                            };
                            let brush = CreateSolidBrush(rgb(cr, cg, cb));
                            FillRect(hdc, &fr, brush);
                            let _ = DeleteObject(HGDIOBJ(brush.0));
                        }
                    }
                }
            }

            let mut ty = top - margin;
            if cfg.mostrar_distancia && !item.dist.is_empty() {
                desenhar_texto(
                    hdc,
                    cx,
                    ty,
                    &item.dist,
                    TEXT_ALIGN_OPTIONS(TA_CENTER.0 | TA_BOTTOM.0),
                    rgb(255, 255, 255),
                );
                ty -= line_h;
            }
            if cfg.mostrar_nick && !item.nick.is_empty() {
                desenhar_texto(
                    hdc,
                    cx,
                    ty,
                    &item.nick,
                    TEXT_ALIGN_OPTIONS(TA_CENTER.0 | TA_BOTTOM.0),
                    rgb(255, 255, 255),
                );
            }
        }
        SelectObject(hdc, old_font);
    }
}

fn desenhar(hwnd: HWND) {
    let main_raw = MAIN_HWND.load(Ordering::SeqCst);
    if main_raw == 0 {
        return;
    }
    let main = HWND(main_raw as *mut c_void);
    let frame = FRAME.lock().ok().and_then(|g| g.clone());

    OVERLAY.with(|cell| {
        let mut borrow = cell.borrow_mut();
        let Some(st) = borrow.as_mut() else {
            return;
        };
        unsafe {
            if IsIconic(main).as_bool() || !IsWindowVisible(main).as_bool() {
                if st.visible {
                    let _ = ShowWindow(hwnd, SW_HIDE);
                    st.visible = false;
                }
                return;
            }
            let mut rc = RECT::default();
            if GetClientRect(main, &mut rc).is_err() {
                return;
            }
            let w = rc.right - rc.left;
            let h = rc.bottom - rc.top;
            if w <= 0 || h <= 0 {
                return;
            }
            let mut pt = POINT { x: 0, y: 0 };
            let _ = ClientToScreen(main, &mut pt);
            garantir_dib(st, w, h);
            if st.pixels.is_null() || st.w != w || st.h != h {
                return;
            }
            if !st.visible {
                let _ = ShowWindow(hwnd, SW_SHOWNOACTIVATE);
                st.visible = true;
            }
            let _ = SetWindowPos(
                hwnd,
                None,
                pt.x,
                pt.y,
                w,
                h,
                SWP_NOACTIVATE | SWP_NOZORDER | SWP_NOOWNERZORDER,
            );
            let total = (w as usize) * (h as usize);
            std::ptr::write_bytes(st.pixels as *mut u8, 0, total * 4);
            if let Some(f) = &frame {
                desenhar_frame(st, f);
            }
            let cfg_ui = UI.with(|c| c.borrow().cfg.clone());
            if cfg_ui.mostrar_fov {
                let dpr = frame
                    .as_ref()
                    .map(|f| f.dpr)
                    .filter(|d| *d > 0.0)
                    .unwrap_or(1.0);
                desenhar_fov(st, &cfg_ui, dpr);
            }
            for i in 0..total {
                let p = *st.pixels.add(i);
                if p & 0x00FF_FFFF != 0 {
                    *st.pixels.add(i) = p | 0xFF00_0000;
                }
            }
            let screen_dc = GetDC(None);
            if !screen_dc.0.is_null() {
                let pt_dst = POINT { x: pt.x, y: pt.y };
                let size = SIZE { cx: w, cy: h };
                let pt_src = POINT { x: 0, y: 0 };
                let blend = BLENDFUNCTION {
                    BlendOp: AC_SRC_OVER as u8,
                    BlendFlags: 0,
                    SourceConstantAlpha: 255,
                    AlphaFormat: AC_SRC_ALPHA as u8,
                };
                let _ = UpdateLayeredWindow(
                    hwnd,
                    Some(screen_dc),
                    Some(&pt_dst),
                    Some(&size),
                    Some(st.mem_dc),
                    Some(&pt_src),
                    COLORREF(0),
                    Some(&blend),
                    ULW_ALPHA,
                );
                ReleaseDC(None, screen_dc);
            }
        }
    });
}

// ---------------------------------------------------------------------------
// Painel nativo de configuracao (overlay de toggles)
// ---------------------------------------------------------------------------
#[derive(Clone, Copy)]
enum Acao {
    Caixa,
    Nick,
    Dist,
    Vida,
    Linhas,
    Esqueleto,
    SoVisiveis,
    FreeForAll,
    RecoilMenos,
    RecoilMais,
    SpreadMenos,
    SpreadMais,
    MostrarFov,
    TeclaAnterior,
    TeclaProximo,
    ModoAnterior,
    ModoProximo,
    OssoAnterior,
    OssoProximo,
    FovMenos,
    FovMais,
    SuavMenos,
    SuavMais,
    ShadowCat,
    Fly,
    Wallshot,
    SemFlash,
    VelocidadeMenos,
    VelocidadeMais,
    SaltoMenos,
    SaltoMais,
    CadenciaMenos,
    CadenciaMais,
    RecargaMenos,
    RecargaMais,
    FacaMenos,
    FacaMais,
    MunicaoInfinita,
    RpgKiller,
    TeleportBomb,
    PauseToKill,
    WeaponHackAnterior,
    WeaponHackProximo,
    C4Anywhere,
    DefuseAnywhere,
    AutoShotAnterior,
    AutoShotProximo,
    DanoMenos,
    DanoMais,
    MultiFacaMenos,
    MultiFacaMais,
    FacaRapidaMenos,
    FacaRapidaMais,
    TrocaMenos,
    TrocaMais,
    BombaRapidaMenos,
    BombaRapidaMais,
    SemSmoke,
    AutoRespawn,
    SemDanoQueda,
    AutoKill,
}

#[derive(Clone)]
enum Linha {
    Toggle(Acao, String, bool),
    Grade(Vec<(Acao, String, bool)>),
    ValorIcone {
        rotulo: &'static str,
        valor: String,
        menos: Acao,
        mais: Acao,
        ativo: bool,
        acao_icone: Acao,
    },
    Valor(&'static str, String, Acao, Acao),
    Dica(String),
}

const PAD: i32 = 14;
const PAINEL_W: i32 = 320;
const TAB_H: i32 = 36;
const PASSO_BTN: i32 = 22;
const PASSO_VAL: i32 = 60;
const ABAS: [&str; 5] = ["ESP", "AIMBOT", "GERAL", "EXTRA", "MAIS"];

impl Linha {
    fn altura(&self) -> i32 {
        match self {
            Linha::Toggle(_, _, _) => 28,
            Linha::Grade(_) => 28,
            Linha::ValorIcone { .. } => 30,
            Linha::Valor(_, _, _, _) => 28,
            Linha::Dica(_) => 18,
        }
    }
}

fn linhas_painel(cfg: &RuntimeConfig, aba: usize) -> Vec<Linha> {
    let mut linhas = match aba {
        1 => vec![
            Linha::Valor(
                "Aimbot",
                rotulo_aimbot(cfg).to_string(),
                Acao::ModoAnterior,
                Acao::ModoProximo,
            ),
            Linha::Valor(
                "Aim Bone",
                rotulo_osso(&cfg.aimbot_osso).to_string(),
                Acao::OssoAnterior,
                Acao::OssoProximo,
            ),
            Linha::Toggle(
                Acao::SoVisiveis,
                "Só visíveis (paredes)".into(),
                cfg.mostrar_apenas_visiveis,
            ),
            Linha::ValorIcone {
                rotulo: "FOV",
                valor: format!("{:.0} px", cfg.aimbot_fov),
                menos: Acao::FovMenos,
                mais: Acao::FovMais,
                ativo: cfg.mostrar_fov,
                acao_icone: Acao::MostrarFov,
            },
            Linha::Valor(
                "Tecla",
                rotulo_tecla(&cfg.aimbot_tecla).to_string(),
                Acao::TeclaAnterior,
                Acao::TeclaProximo,
            ),
            Linha::Valor(
                "Suavidade",
                format!("{:.2}", cfg.aimbot_suavidade),
                Acao::SuavMenos,
                Acao::SuavMais,
            ),
            Linha::Dica(match (cfg.aimbot_modo.as_str(), cfg.aimbot_tecla.as_str()) {
                ("silent", "AUTO") => "Silent: redireciona o tiro sem tecla (mira parada)".into(),
                ("silent", "MOUSE1") => "Silent: segure Mouse1 para redirecionar o tiro".into(),
                ("silent", "MOUSE4") => "Silent: segure Mouse4 para redirecionar o tiro".into(),
                ("silent", outro) => format!("Silent: segure {outro} para redirecionar o tiro"),
                (_, "AUTO") => "Auto: mira sozinho, sem tecla pressionada".into(),
                (_, "MOUSE1") => "Segure Mouse1 (botão esquerdo) para mirar".into(),
                (_, "MOUSE4") => "Segure Mouse4 (botão lateral) para mirar".into(),
                (_, outro) => format!("Segure {outro} para mirar"),
            }),
        ],
        2 => vec![
            Linha::Toggle(
                Acao::FreeForAll,
                "Free for All (ESP + aimbot)".into(),
                cfg.free_for_all,
            ),
            Linha::Valor(
                "Recoil",
                format!("{:.2}", cfg.recoil_escala),
                Acao::RecoilMenos,
                Acao::RecoilMais,
            ),
            Linha::Valor(
                "Spread",
                format!("{:.2}", cfg.spread_escala),
                Acao::SpreadMenos,
                Acao::SpreadMais,
            ),
            Linha::Dica("0.00 zera | 0.50 metade | 1.00 original".into()),
            Linha::Toggle(
                Acao::ShadowCat,
                "ShadowCat (entrar em paredes)".into(),
                cfg.shadowcat,
            ),
            Linha::Toggle(
                Acao::Fly,
                "Fly (voar pelo mapa)".into(),
                cfg.fly,
            ),
            Linha::Toggle(
                Acao::Wallshot,
                "Wallshot (tiro atravessa parede)".into(),
                cfg.wallshot,
            ),
            Linha::Dica("Fly: Space sobe | Ctrl desce".into()),
        ],
        3 => vec![
            Linha::Toggle(
                Acao::SemFlash,
                "Sem Flash (ignorar flashbang)".into(),
                cfg.no_flash,
            ),
            Linha::Valor(
                "Velocidade",
                format!("{:.2}x", cfg.velocidade_escala),
                Acao::VelocidadeMenos,
                Acao::VelocidadeMais,
            ),
            Linha::Valor(
                "Super Salto",
                format!("{:.2}x", cfg.salto_escala),
                Acao::SaltoMenos,
                Acao::SaltoMais,
            ),
            Linha::Valor(
                "Cadência",
                format!("{:.2}x", cfg.cadencia_escala),
                Acao::CadenciaMenos,
                Acao::CadenciaMais,
            ),
            Linha::Valor(
                "Recarga",
                format!("{:.2}x", cfg.recarga_escala),
                Acao::RecargaMenos,
                Acao::RecargaMais,
            ),
            Linha::Valor(
                "Faca (alcance)",
                format!("{:.2}x", cfg.alcance_faca),
                Acao::FacaMenos,
                Acao::FacaMais,
            ),
            Linha::Toggle(
                Acao::MunicaoInfinita,
                "Munição infinita (sem recarga)".into(),
                cfg.municao_infinita,
            ),
            Linha::Toggle(
                Acao::RpgKiller,
                "RPG Killer (explode no alvo)".into(),
                cfg.rpg_killer,
            ),
            Linha::Toggle(
                Acao::TeleportBomb,
                "Teleport Bomb (site / bomba)".into(),
                cfg.teleport_bomb,
            ),
            Linha::Toggle(
                Acao::C4Anywhere,
                "C4 Anywhere (plantar em qualquer lugar)".into(),
                cfg.c4_anywhere,
            ),
            Linha::Toggle(
                Acao::DefuseAnywhere,
                "Defuse Anywhere (desarmar em todo lugar)".into(),
                cfg.defuse_anywhere,
            ),
            Linha::Toggle(
                Acao::PauseToKill,
                "Pause to Kill (congela inimigos)".into(),
                cfg.pause_to_kill,
            ),
            Linha::Valor(
                "Weapon Hack",
                rotulo_weapon_hack(&cfg.weapon_hack).to_string(),
                Acao::WeaponHackAnterior,
                Acao::WeaponHackProximo,
            ),
            Linha::Dica("1.00x = original; Cadência/Recarga dividem o tempo".into()),
            Linha::Dica("Velocidade/Salto/Cadência/Recarga até 3.00x; Faca 4.00x".into()),
            Linha::Dica("RPG Killer: RPG/granada explode no inimigo da mira".into()),
            Linha::Dica("C4/Defuse Anywhere: sem precisar estar no bombsite".into()),
        ],
        4 => vec![
            Linha::Valor(
                "Auto Shot",
                rotulo_autoshot(&cfg.autoshot).to_string(),
                Acao::AutoShotAnterior,
                Acao::AutoShotProximo,
            ),
            Linha::Valor(
                "Dano",
                format!("{:.2}x", cfg.dano_escala),
                Acao::DanoMenos,
                Acao::DanoMais,
            ),
            Linha::Valor(
                "Multi Knife",
                format!("{}x", cfg.multi_faca),
                Acao::MultiFacaMenos,
                Acao::MultiFacaMais,
            ),
            Linha::Valor(
                "Faca rápida",
                format!("{:.2}x", cfg.faca_rapida),
                Acao::FacaRapidaMenos,
                Acao::FacaRapidaMais,
            ),
            Linha::Valor(
                "Troca rápida",
                format!("{:.2}x", cfg.troca_rapida),
                Acao::TrocaMenos,
                Acao::TrocaMais,
            ),
            Linha::Valor(
                "Bomba rápida",
                format!("{:.2}x", cfg.bomba_rapida),
                Acao::BombaRapidaMenos,
                Acao::BombaRapidaMais,
            ),
            Linha::Toggle(
                Acao::SemSmoke,
                "Sem Smoke (granada de fumaça)".into(),
                cfg.no_smoke,
            ),
            Linha::Toggle(
                Acao::AutoRespawn,
                "Auto Respawn (automático)".into(),
                cfg.auto_respawn,
            ),
            Linha::Toggle(
                Acao::SemDanoQueda,
                "Sem dano de queda".into(),
                cfg.sem_dano_queda,
            ),
            Linha::Toggle(
                Acao::AutoKill,
                "Auto Kill (somente bots)".into(),
                cfg.auto_kill,
            ),
            Linha::Dica("Auto Shot: segure a tecla (ou Auto) com a mira no inimigo".into()),
            Linha::Dica("Dano 1.00x = original (até 10.00x); rápidas até 5.00x".into()),
        ],
        _ => vec![
            Linha::Grade(vec![
                (Acao::Caixa, "Caixa".into(), cfg.mostrar_caixa),
                (Acao::Nick, "Nick".into(), cfg.mostrar_nick),
            ]),
            Linha::Grade(vec![
                (Acao::Dist, "Distância".into(), cfg.mostrar_distancia),
                (Acao::Vida, "Barra de vida".into(), cfg.mostrar_vida),
            ]),
            Linha::Grade(vec![
                (Acao::Linhas, "Snaplines".into(), cfg.mostrar_linhas),
                (Acao::Esqueleto, "Skeleton".into(), cfg.mostrar_esqueleto),
            ]),
            Linha::Dica("Aliados: ative Free for All (aba Geral)".into()),
        ],
    };
    linhas.push(Linha::Dica("INSERT mostra/oculta o painel".into()));
    linhas
}

fn layout_painel(cfg: &RuntimeConfig, aba: usize) -> (Vec<(i32, i32, Linha)>, i32) {
    let linhas = linhas_painel(cfg, aba);
    let mut y = TAB_H + 8;
    let mut out = Vec::new();
    for l in linhas {
        let h = l.altura();
        out.push((y, h, l));
        y += h;
    }
    (out, y + 8)
}

fn rect_icone_fov(y: i32, h: i32) -> RECT {
    let x = PAD + 38;
    let lado = 26;
    RECT {
        left: x,
        top: y + (h - lado) / 2,
        right: x + lado,
        bottom: y + (h - lado) / 2 + lado,
    }
}

fn texto_y(y: i32, h: i32) -> i32 {
    y + (h - 17) / 2
}

fn coluna_grade() -> i32 {
    (PAINEL_W - 2 * PAD) / 2
}

fn aplicar_acao(acao: Acao) {
    UI.with(|cell| {
        let mut ui = cell.borrow_mut();
        let c = &mut ui.cfg;
        match acao {
            Acao::Caixa => c.mostrar_caixa = !c.mostrar_caixa,
            Acao::Nick => c.mostrar_nick = !c.mostrar_nick,
            Acao::Dist => c.mostrar_distancia = !c.mostrar_distancia,
            Acao::Vida => c.mostrar_vida = !c.mostrar_vida,
            Acao::Linhas => c.mostrar_linhas = !c.mostrar_linhas,
            Acao::Esqueleto => c.mostrar_esqueleto = !c.mostrar_esqueleto,
            Acao::SoVisiveis => c.mostrar_apenas_visiveis = !c.mostrar_apenas_visiveis,
            Acao::FreeForAll => c.free_for_all = !c.free_for_all,
            Acao::RecoilMenos => {
                c.recoil_escala = (((c.recoil_escala * 100.0).round() as i32 - 5).clamp(0, 100) as f32) / 100.0;
            }
            Acao::RecoilMais => {
                c.recoil_escala = (((c.recoil_escala * 100.0).round() as i32 + 5).clamp(0, 100) as f32) / 100.0;
            }
            Acao::SpreadMenos => {
                c.spread_escala = (((c.spread_escala * 100.0).round() as i32 - 5).clamp(0, 100) as f32) / 100.0;
            }
            Acao::SpreadMais => {
                c.spread_escala = (((c.spread_escala * 100.0).round() as i32 + 5).clamp(0, 100) as f32) / 100.0;
            }
            Acao::MostrarFov => c.mostrar_fov = !c.mostrar_fov,
            Acao::TeclaAnterior => c.aimbot_tecla = ciclo_lista(&TECLAS_AIM, &c.aimbot_tecla, -1),
            Acao::TeclaProximo => c.aimbot_tecla = ciclo_lista(&TECLAS_AIM, &c.aimbot_tecla, 1),
            Acao::ModoAnterior => ciclo_modo_aimbot(c, -1),
            Acao::ModoProximo => ciclo_modo_aimbot(c, 1),
            Acao::OssoAnterior => ciclo_osso_aimbot(c, -1),
            Acao::OssoProximo => ciclo_osso_aimbot(c, 1),
            Acao::FovMenos => c.aimbot_fov = (c.aimbot_fov - 20.0).max(40.0),
            Acao::FovMais => c.aimbot_fov = (c.aimbot_fov + 20.0).min(800.0),
            Acao::SuavMenos => c.aimbot_suavidade = (c.aimbot_suavidade - 0.05).max(0.0),
            Acao::SuavMais => c.aimbot_suavidade = (c.aimbot_suavidade + 0.05).min(1.0),
            Acao::ShadowCat => c.shadowcat = !c.shadowcat,
            Acao::Fly => c.fly = !c.fly,
            Acao::Wallshot => c.wallshot = !c.wallshot,
            Acao::SemFlash => c.no_flash = !c.no_flash,
            Acao::VelocidadeMenos => c.velocidade_escala = passo_escala(c.velocidade_escala, -1, 1.0, 3.0),
            Acao::VelocidadeMais => c.velocidade_escala = passo_escala(c.velocidade_escala, 1, 1.0, 3.0),
            Acao::SaltoMenos => c.salto_escala = passo_escala(c.salto_escala, -1, 1.0, 3.0),
            Acao::SaltoMais => c.salto_escala = passo_escala(c.salto_escala, 1, 1.0, 3.0),
            Acao::CadenciaMenos => c.cadencia_escala = passo_escala(c.cadencia_escala, -1, 1.0, 3.0),
            Acao::CadenciaMais => c.cadencia_escala = passo_escala(c.cadencia_escala, 1, 1.0, 3.0),
            Acao::RecargaMenos => c.recarga_escala = passo_escala(c.recarga_escala, -1, 1.0, 3.0),
            Acao::RecargaMais => c.recarga_escala = passo_escala(c.recarga_escala, 1, 1.0, 3.0),
            Acao::FacaMenos => c.alcance_faca = passo_escala(c.alcance_faca, -1, 1.0, 4.0),
            Acao::FacaMais => c.alcance_faca = passo_escala(c.alcance_faca, 1, 1.0, 4.0),
            Acao::MunicaoInfinita => c.municao_infinita = !c.municao_infinita,
            Acao::RpgKiller => c.rpg_killer = !c.rpg_killer,
            Acao::TeleportBomb => c.teleport_bomb = !c.teleport_bomb,
            Acao::PauseToKill => c.pause_to_kill = !c.pause_to_kill,
            Acao::C4Anywhere => c.c4_anywhere = !c.c4_anywhere,
            Acao::DefuseAnywhere => c.defuse_anywhere = !c.defuse_anywhere,
            Acao::WeaponHackAnterior => c.weapon_hack = ciclo_lista(&WEAPON_HACK_OPCOES, &c.weapon_hack, -1),
            Acao::WeaponHackProximo => c.weapon_hack = ciclo_lista(&WEAPON_HACK_OPCOES, &c.weapon_hack, 1),
            Acao::AutoShotAnterior => c.autoshot = ciclo_lista(&AUTOSHOT_OPCOES, &c.autoshot, -1),
            Acao::AutoShotProximo => c.autoshot = ciclo_lista(&AUTOSHOT_OPCOES, &c.autoshot, 1),
            Acao::DanoMenos => c.dano_escala = passo_escala(c.dano_escala, -1, 1.0, 10.0),
            Acao::DanoMais => c.dano_escala = passo_escala(c.dano_escala, 1, 1.0, 10.0),
            Acao::MultiFacaMenos => c.multi_faca = c.multi_faca.saturating_sub(1).clamp(1, 5),
            Acao::MultiFacaMais => c.multi_faca = (c.multi_faca + 1).clamp(1, 5),
            Acao::FacaRapidaMenos => c.faca_rapida = passo_escala(c.faca_rapida, -1, 1.0, 5.0),
            Acao::FacaRapidaMais => c.faca_rapida = passo_escala(c.faca_rapida, 1, 1.0, 5.0),
            Acao::TrocaMenos => c.troca_rapida = passo_escala(c.troca_rapida, -1, 1.0, 5.0),
            Acao::TrocaMais => c.troca_rapida = passo_escala(c.troca_rapida, 1, 1.0, 5.0),
            Acao::BombaRapidaMenos => c.bomba_rapida = passo_escala(c.bomba_rapida, -1, 1.0, 5.0),
            Acao::BombaRapidaMais => c.bomba_rapida = passo_escala(c.bomba_rapida, 1, 1.0, 5.0),
            Acao::SemSmoke => c.no_smoke = !c.no_smoke,
            Acao::AutoRespawn => c.auto_respawn = !c.auto_respawn,
            Acao::SemDanoQueda => c.sem_dano_queda = !c.sem_dano_queda,
            Acao::AutoKill => c.auto_kill = !c.auto_kill,
        }
    });
    enviar_cfg_js();
}

fn rect_valor(_x: i32, y: i32, h: i32) -> (RECT, RECT, RECT) {
    let btn = PASSO_BTN;
    let val = PASSO_VAL;
    let top = y + (h - btn) / 2;
    let plus = RECT {
        left: PAINEL_W - PAD - btn,
        top,
        right: PAINEL_W - PAD,
        bottom: top + btn,
    };
    let minus = RECT {
        left: plus.left - val - btn,
        top,
        right: plus.left - val,
        bottom: top + btn,
    };
    let meio = RECT {
        left: minus.right,
        top,
        right: plus.left,
        bottom: top + btn,
    };
    (minus, meio, plus)
}

fn invalidar_painel() {
    UI.with(|cell| {
        let hwnd = cell.borrow().painel_hwnd;
        if !hwnd.0.is_null() {
            unsafe {
                let _ = InvalidateRect(Some(hwnd), None, true);
            }
        }
    });
}

fn painel_clique(cx: i32, cy: i32) {
    if cy < TAB_H {
        let tw = (PAINEL_W / ABAS.len() as i32).max(1);
        let idx = (cx / tw).clamp(0, ABAS.len() as i32 - 1) as usize;
        UI.with(|cell| {
            cell.borrow_mut().aba = idx;
        });
        invalidar_painel();
        return;
    }
    let (layout, _) = UI.with(|cell| {
        let ui = cell.borrow();
        layout_painel(&ui.cfg, ui.aba)
    });
    for (y, h, linha) in layout {
        if cy < y || cy >= y + h {
            continue;
        }
        match linha {
            Linha::Toggle(acao, _, _) => {
                aplicar_acao(acao);
                break;
            }
            Linha::Grade(itens) => {
                let cw = coluna_grade();
                let col = if itens.len() < 2 || cx < PAD + cw { 0 } else { 1 };
                if let Some((acao, _, _)) = itens.get(col) {
                    aplicar_acao(*acao);
                }
                break;
            }
            Linha::ValorIcone { menos, mais, acao_icone, .. } => {
                let r_ic = rect_icone_fov(y, h);
                if cx >= r_ic.left && cx < r_ic.right {
                    aplicar_acao(acao_icone);
                } else {
                    let (r_minus, _r_meio, r_plus) = rect_valor(0, y, h);
                    if cx >= r_minus.left && cx < r_minus.right {
                        aplicar_acao(menos);
                    } else if cx >= r_plus.left && cx < r_plus.right {
                        aplicar_acao(mais);
                    }
                }
                break;
            }
            Linha::Valor(_, _, menos, mais) => {
                let (r_minus, _r_meio, r_plus) = rect_valor(0, y, h);
                if cx >= r_minus.left && cx < r_minus.right {
                    aplicar_acao(menos);
                } else if cx >= r_plus.left && cx < r_plus.right {
                    aplicar_acao(mais);
                }
                break;
            }
            _ => {}
        }
    }
    invalidar_painel();
}

fn desenhar_check(
    hdc: HDC,
    x: i32,
    y: i32,
    h: i32,
    texto: &str,
    on: bool,
) {
    unsafe {
        let tr = RECT {
            left: x,
            top: y + (h - 14) / 2,
            right: x + 28,
            bottom: y + (h - 14) / 2 + 14,
        };
        let br_track = CreateSolidBrush(if on {
            rgb(45, 164, 96)
        } else {
            rgb(36, 43, 56)
        });
        let cor_borda = if on {
            rgb(98, 231, 151)
        } else {
            rgb(78, 92, 113)
        };
        let pen_track = CreatePen(PS_SOLID, 1, cor_borda);
        let old_pen = SelectObject(hdc, HGDIOBJ(pen_track.0));
        let old_brush = SelectObject(hdc, HGDIOBJ(br_track.0));
        let _ = RoundRect(hdc, tr.left, tr.top, tr.right, tr.bottom, 14, 14);
        SelectObject(hdc, old_brush);
        SelectObject(hdc, old_pen);
        let _ = DeleteObject(HGDIOBJ(br_track.0));
        let _ = DeleteObject(HGDIOBJ(pen_track.0));

        let cx = if on { tr.right - 7 } else { tr.left + 7 };
        let cy = (tr.top + tr.bottom) / 2;
        let cor_knob = if on {
            rgb(244, 250, 255)
        } else {
            rgb(160, 171, 188)
        };
        let br_knob = CreateSolidBrush(cor_knob);
        let pen_knob = CreatePen(PS_SOLID, 1, cor_knob);
        let old_pen2 = SelectObject(hdc, HGDIOBJ(pen_knob.0));
        let old_brush2 = SelectObject(hdc, HGDIOBJ(br_knob.0));
        let _ = Ellipse(hdc, cx - 5, cy - 5, cx + 5, cy + 5);
        SelectObject(hdc, old_brush2);
        SelectObject(hdc, old_pen2);
        let _ = DeleteObject(HGDIOBJ(br_knob.0));
        let _ = DeleteObject(HGDIOBJ(pen_knob.0));

        let _ = SetTextColor(hdc, if on {
            rgb(238, 244, 251)
        } else {
            rgb(196, 204, 217)
        });
        let w: Vec<u16> = texto.encode_utf16().collect();
        let _ = TextOutW(hdc, x + 36, texto_y(y, h), &w);
    }
}

fn desenhar_passo(hdc: HDC, y: i32, h: i32, valor: &str) {
    unsafe {
        let (r_minus, r_meio, r_plus) = rect_valor(0, y, h);
        let total = RECT {
            left: r_minus.left,
            top: r_minus.top,
            right: r_plus.right,
            bottom: r_plus.bottom,
        };
        let br = CreateSolidBrush(rgb(27, 32, 43));
        let pen = CreatePen(PS_SOLID, 1, rgb(76, 90, 112));
        let old_pen = SelectObject(hdc, HGDIOBJ(pen.0));
        let old_br = SelectObject(hdc, HGDIOBJ(br.0));
        let _ = RoundRect(hdc, total.left, total.top, total.right, total.bottom, 12, 12);
        SelectObject(hdc, old_br);
        SelectObject(hdc, old_pen);
        let _ = DeleteObject(HGDIOBJ(br.0));
        let _ = DeleteObject(HGDIOBJ(pen.0));

        let sep = CreatePen(PS_SOLID, 1, rgb(48, 58, 74));
        let old_sep = SelectObject(hdc, HGDIOBJ(sep.0));
        for x in [r_minus.right, r_plus.left] {
            let _ = MoveToEx(hdc, x, total.top + 3, None);
            let _ = LineTo(hdc, x, total.bottom - 3);
        }
        SelectObject(hdc, old_sep);
        let _ = DeleteObject(HGDIOBJ(sep.0));

        let cy = (total.top + total.bottom) / 2;
        let cxm = (r_minus.left + r_minus.right) / 2;
        let cxp = (r_plus.left + r_plus.right) / 2;
        let pen_g = CreatePen(PS_SOLID, 1, rgb(222, 230, 240));
        let old_g = SelectObject(hdc, HGDIOBJ(pen_g.0));
        let _ = MoveToEx(hdc, cxm - 4, cy, None);
        let _ = LineTo(hdc, cxm + 4, cy);
        let _ = MoveToEx(hdc, cxp - 4, cy, None);
        let _ = LineTo(hdc, cxp + 4, cy);
        let _ = MoveToEx(hdc, cxp, cy - 4, None);
        let _ = LineTo(hdc, cxp, cy + 4);
        SelectObject(hdc, old_g);
        let _ = DeleteObject(HGDIOBJ(pen_g.0));

        let _ = SetTextColor(hdc, rgb(255, 210, 90));
        let wv: Vec<u16> = valor.encode_utf16().collect();
        let _ = SetTextAlign(hdc, TEXT_ALIGN_OPTIONS(TA_CENTER.0 | TA_TOP.0));
        let _ = TextOutW(
            hdc,
            (r_meio.left + r_meio.right) / 2,
            texto_y(total.top, total.bottom - total.top),
            &wv,
        );
        let _ = SetTextAlign(hdc, TEXT_ALIGN_OPTIONS(TA_LEFT.0 | TA_TOP.0));
    }
}

fn desenhar_icone_olho(hdc: HDC, r: &RECT, on: bool) {
    unsafe {
        let bg = CreateSolidBrush(if on {
            rgb(24, 54, 72)
        } else {
            rgb(27, 32, 43)
        });
        let borda = CreatePen(PS_SOLID, 1, if on {
            rgb(70, 160, 205)
        } else {
            rgb(62, 74, 94)
        });
        let old_pen = SelectObject(hdc, HGDIOBJ(borda.0));
        let old_br = SelectObject(hdc, HGDIOBJ(bg.0));
        let _ = RoundRect(hdc, r.left, r.top, r.right, r.bottom, 10, 10);
        SelectObject(hdc, old_br);
        SelectObject(hdc, old_pen);
        let _ = DeleteObject(HGDIOBJ(bg.0));
        let _ = DeleteObject(HGDIOBJ(borda.0));

        let cx = (r.left + r.right) / 2;
        let cy = (r.top + r.bottom) / 2;
        let cor = if on {
            rgb(110, 220, 255)
        } else {
            rgb(132, 144, 162)
        };
        let pen = CreatePen(PS_SOLID, 2, cor);
        let old_pen2 = SelectObject(hdc, HGDIOBJ(pen.0));
        let hollow = GetStockObject(HOLLOW_BRUSH);
        let old_brush2 = SelectObject(hdc, hollow);
        let _ = Ellipse(hdc, cx - 9, cy - 5, cx + 9, cy + 5);
        SelectObject(hdc, old_brush2);
        SelectObject(hdc, old_pen2);
        let _ = DeleteObject(HGDIOBJ(pen.0));

        let br = CreateSolidBrush(cor);
        let pen_br = CreatePen(PS_SOLID, 1, cor);
        let old_b = SelectObject(hdc, HGDIOBJ(br.0));
        let old_p = SelectObject(hdc, HGDIOBJ(pen_br.0));
        let _ = Ellipse(hdc, cx - 3, cy - 3, cx + 3, cy + 3);
        if !on {
            let _ = MoveToEx(hdc, cx - 8, cy + 7, None);
            let _ = LineTo(hdc, cx + 8, cy - 7);
        }
        SelectObject(hdc, old_b);
        SelectObject(hdc, old_p);
        let _ = DeleteObject(HGDIOBJ(br.0));
        let _ = DeleteObject(HGDIOBJ(pen_br.0));
    }
}

fn desenhar_painel(hdc: HDC) {
    let (layout, total_h, aba) = UI.with(|cell| {
        let ui = cell.borrow();
        let (l, h) = layout_painel(&ui.cfg, ui.aba);
        (l, h, ui.aba)
    });
    unsafe {
        let rc = RECT {
            left: 0,
            top: 0,
            right: PAINEL_W,
            bottom: total_h,
        };
        let bg = CreateSolidBrush(rgb(14, 17, 24));
        FillRect(hdc, &rc, bg);
        let _ = DeleteObject(HGDIOBJ(bg.0));
        let borda = CreateSolidBrush(rgb(62, 76, 98));
        let _ = FrameRect(hdc, &rc, borda);
        let _ = DeleteObject(HGDIOBJ(borda.0));

        let _ = SetBkMode(hdc, TRANSPARENT);
        let fonte = CreateFontW(
            -13,
            0,
            0,
            0,
            500,
            0,
            0,
            0,
            DEFAULT_CHARSET,
            OUT_DEFAULT_PRECIS,
            CLIP_DEFAULT_PRECIS,
            ANTIALIASED_QUALITY,
            (DEFAULT_PITCH.0 as u32) | (FF_DONTCARE.0 as u32),
            w!("Segoe UI"),
        );
        let fonte_titulo = CreateFontW(
            -12,
            0,
            0,
            0,
            700,
            0,
            0,
            0,
            DEFAULT_CHARSET,
            OUT_DEFAULT_PRECIS,
            CLIP_DEFAULT_PRECIS,
            ANTIALIASED_QUALITY,
            (DEFAULT_PITCH.0 as u32) | (FF_DONTCARE.0 as u32),
            w!("Segoe UI"),
        );
        let fonte_pequena = CreateFontW(
            -11,
            0,
            0,
            0,
            400,
            0,
            0,
            0,
            DEFAULT_CHARSET,
            OUT_DEFAULT_PRECIS,
            CLIP_DEFAULT_PRECIS,
            ANTIALIASED_QUALITY,
            (DEFAULT_PITCH.0 as u32) | (FF_DONTCARE.0 as u32),
            w!("Segoe UI"),
        );
        let old_font = SelectObject(hdc, HGDIOBJ(fonte.0));

        // Barra de abas
        let barra = RECT {
            left: 1,
            top: 1,
            right: PAINEL_W - 1,
            bottom: TAB_H,
        };
        let bg_barra = CreateSolidBrush(rgb(19, 23, 32));
        FillRect(hdc, &barra, bg_barra);
        let _ = DeleteObject(HGDIOBJ(bg_barra.0));
        let sep = RECT {
            left: 1,
            top: TAB_H - 1,
            right: PAINEL_W - 1,
            bottom: TAB_H,
        };
        let br_sep = CreateSolidBrush(rgb(48, 58, 74));
        FillRect(hdc, &sep, br_sep);
        let _ = DeleteObject(HGDIOBJ(br_sep.0));
        let tw = (PAINEL_W / ABAS.len() as i32).max(1);
        SelectObject(hdc, HGDIOBJ(fonte_titulo.0));
        for (i, rotulo) in ABAS.iter().enumerate() {
            let x0 = i as i32 * tw;
            let x1 = if i + 1 == ABAS.len() { PAINEL_W } else { x0 + tw };
            if i == aba {
                let ativa = RECT {
                    left: x0 + 1,
                    top: 1,
                    right: x1 - 1,
                    bottom: TAB_H - 2,
                };
                let br_ativa = CreateSolidBrush(rgb(27, 34, 46));
                FillRect(hdc, &ativa, br_ativa);
                let _ = DeleteObject(HGDIOBJ(br_ativa.0));
                let linha = RECT {
                    left: x0 + 5,
                    top: TAB_H - 3,
                    right: x1 - 5,
                    bottom: TAB_H - 1,
                };
                let br_linha = CreateSolidBrush(rgb(80, 220, 140));
                FillRect(hdc, &linha, br_linha);
                let _ = DeleteObject(HGDIOBJ(br_linha.0));
                let _ = SetTextColor(hdc, rgb(120, 228, 166));
            } else {
                let _ = SetTextColor(hdc, rgb(148, 158, 175));
            }
            let w: Vec<u16> = rotulo.encode_utf16().collect();
            let _ = SetTextAlign(hdc, TEXT_ALIGN_OPTIONS(TA_CENTER.0 | TA_TOP.0));
            let _ = TextOutW(hdc, (x0 + x1) / 2, 10, &w);
            let _ = SetTextAlign(hdc, TEXT_ALIGN_OPTIONS(TA_LEFT.0 | TA_TOP.0));
        }

        SelectObject(hdc, HGDIOBJ(fonte.0));
        let cw = coluna_grade();
        for (y, h, linha) in layout {
            match linha {
                Linha::Toggle(_, texto, on) => {
                    desenhar_check(hdc, PAD, y, h, &texto, on);
                }
                Linha::Grade(itens) => {
                    for (i, (_, texto, on)) in itens.iter().enumerate() {
                        let x = PAD + (i as i32) * cw;
                        desenhar_check(hdc, x, y, h, texto, *on);
                    }
                }
                Linha::ValorIcone { rotulo, valor, ativo, .. } => {
                    let _ = SetTextColor(hdc, rgb(218, 226, 237));
                    let wr: Vec<u16> = rotulo.encode_utf16().collect();
                    let _ = TextOutW(hdc, PAD, texto_y(y, h), &wr);
                    let r_ic = rect_icone_fov(y, h);
                    desenhar_icone_olho(hdc, &r_ic, ativo);
                    desenhar_passo(hdc, y, h, &valor);
                }
                Linha::Valor(rotulo, valor, _, _) => {
                    let _ = SetTextColor(hdc, rgb(218, 226, 237));
                    let wr: Vec<u16> = rotulo.encode_utf16().collect();
                    let _ = TextOutW(hdc, PAD, texto_y(y, h), &wr);
                    desenhar_passo(hdc, y, h, &valor);
                }
                Linha::Dica(t) => {
                    SelectObject(hdc, HGDIOBJ(fonte_pequena.0));
                    let _ = SetTextColor(hdc, rgb(128, 140, 158));
                    let w: Vec<u16> = t.encode_utf16().collect();
                    let _ = TextOutW(hdc, PAD, y + 2, &w);
                    SelectObject(hdc, HGDIOBJ(fonte.0));
                }
            }
        }
        SelectObject(hdc, old_font);
        let _ = DeleteObject(HGDIOBJ(fonte.0));
        let _ = DeleteObject(HGDIOBJ(fonte_titulo.0));
        let _ = DeleteObject(HGDIOBJ(fonte_pequena.0));
    }
}

unsafe extern "system" fn painel_proc(
    hwnd: HWND,
    msg: u32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    match msg {
        WM_PAINT => {
            unsafe {
                let mut ps = PAINTSTRUCT::default();
                let hdc = BeginPaint(hwnd, &mut ps);
                if !hdc.0.is_null() {
                    desenhar_painel(hdc);
                    let _ = EndPaint(hwnd, &ps);
                }
            }
            LRESULT(0)
        }
        WM_ERASEBKGND => LRESULT(1),
        WM_LBUTTONDOWN => {
            let x = (lparam.0 & 0xFFFF) as u16 as i16 as i32;
            let y = ((lparam.0 >> 16) & 0xFFFF) as u16 as i16 as i32;
            painel_clique(x, y);
            LRESULT(0)
        }
        WM_DESTROY => LRESULT(0),
        _ => unsafe { DefWindowProcW(hwnd, msg, wparam, lparam) },
    }
}

unsafe fn criar_painel(main: HWND) -> windows::core::Result<HWND> {
    let hinst = HINSTANCE(unsafe { GetModuleHandleW(PCWSTR::null())? }.0);
    let wc = WNDCLASSEXW {
        cbSize: std::mem::size_of::<WNDCLASSEXW>() as u32,
        style: WNDCLASS_STYLES(0),
        lpfnWndProc: Some(painel_proc),
        cbClsExtra: 0,
        cbWndExtra: 0,
        hInstance: hinst,
        hIcon: Default::default(),
        hCursor: Default::default(),
        hbrBackground: Default::default(),
        lpszMenuName: PCWSTR::null(),
        lpszClassName: CLASSE_PAINEL,
        hIconSm: Default::default(),
    };
    let atom = unsafe { RegisterClassExW(&wc) };
    if atom == 0 {
        return Err(windows::core::Error::from_thread());
    }
    let (_, total_h) = UI.with(|cell| {
        let ui = cell.borrow();
        layout_painel(&ui.cfg, ui.aba)
    });
    let ex = WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE | WS_EX_TOPMOST;
    let hwnd = unsafe {
        CreateWindowExW(
            ex,
            CLASSE_PAINEL,
            w!(""),
            WS_POPUP,
            0,
            0,
            PAINEL_W,
            total_h,
            Some(main),
            None,
            Some(hinst),
            None,
        )?
    };
    UI.with(|cell| {
        cell.borrow_mut().painel_hwnd = hwnd;
    });
    Ok(hwnd)
}

fn atualizar_painel(main: HWND) {
    let main_raw = MAIN_HWND.load(Ordering::SeqCst);
    if main_raw == 0 {
        return;
    }
    let _ = main;
    UI.with(|cell| {
        let mut ui = cell.borrow_mut();
        let painel = ui.painel_hwnd;
        if painel.0.is_null() {
            return;
        }
        unsafe {
            let insert = (GetAsyncKeyState(0x2D) as u16 & 0x8000) != 0;
            if insert && !ui.insert_antes {
                ui.cfg.painel_visivel = !ui.cfg.painel_visivel;
            }
            ui.insert_antes = insert;

            let main_h = HWND(main_raw as *mut c_void);
            let ocultar = !ui.cfg.painel_visivel
                || IsIconic(main_h).as_bool()
                || !IsWindowVisible(main_h).as_bool();
            if ocultar {
                if IsWindowVisible(painel).as_bool() {
                    let _ = ShowWindow(painel, SW_HIDE);
                }
                return;
            }
            let mut rc = RECT::default();
            if GetClientRect(main_h, &mut rc).is_err() {
                return;
            }
            let mut pt = POINT { x: 0, y: 0 };
            let _ = ClientToScreen(main_h, &mut pt);
            let w = PAINEL_W;
            let (_, h) = layout_painel(&ui.cfg, ui.aba);
            let x = pt.x + (rc.right - rc.left) - w - 12;
            let y = pt.y + 12;
            let _ = SetWindowPos(
                painel,
                None,
                x,
                y,
                w,
                h,
                SWP_NOACTIVATE | SWP_NOZORDER | SWP_NOOWNERZORDER,
            );
            if !IsWindowVisible(painel).as_bool() {
                let _ = ShowWindow(painel, SW_SHOWNOACTIVATE);
                let _ = InvalidateRect(Some(painel), None, true);
            }
        }
    });
}

// ---------------------------------------------------------------------------
unsafe extern "system" fn overlay_proc(
    hwnd: HWND,
    msg: u32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    match msg {
        WM_TIMER => {
            let main_raw = MAIN_HWND.load(Ordering::SeqCst);
            desenhar(hwnd);
            if main_raw != 0 {
                atualizar_painel(HWND(main_raw as *mut c_void));
            }
            LRESULT(0)
        }
        WM_NCHITTEST => LRESULT(HTTRANSPARENT as isize),
        WM_DESTROY => {
            unsafe {
                let _ = KillTimer(Some(hwnd), 1);
            }
            LRESULT(0)
        }
        _ => unsafe { DefWindowProcW(hwnd, msg, wparam, lparam) },
    }
}

unsafe fn criar_overlay(main: HWND) -> windows::core::Result<HWND> {
    let hinst = HINSTANCE(unsafe { GetModuleHandleW(PCWSTR::null())? }.0);
    let wc = WNDCLASSEXW {
        cbSize: std::mem::size_of::<WNDCLASSEXW>() as u32,
        style: WNDCLASS_STYLES(0),
        lpfnWndProc: Some(overlay_proc),
        cbClsExtra: 0,
        cbWndExtra: 0,
        hInstance: hinst,
        hIcon: Default::default(),
        hCursor: Default::default(),
        hbrBackground: Default::default(),
        lpszMenuName: PCWSTR::null(),
        lpszClassName: CLASSE_OVERLAY,
        hIconSm: Default::default(),
    };
    let atom = unsafe { RegisterClassExW(&wc) };
    if atom == 0 {
        return Err(windows::core::Error::from_thread());
    }
    let ex = WS_EX_LAYERED | WS_EX_TRANSPARENT | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE;
    let hwnd = unsafe {
        CreateWindowExW(
            ex,
            CLASSE_OVERLAY,
            w!(""),
            WS_POPUP,
            0,
            0,
            10,
            10,
            Some(main),
            None,
            Some(hinst),
            None,
        )?
    };
    let mem_dc = unsafe { CreateCompatibleDC(None) };
    OVERLAY.with(|cell| {
        *cell.borrow_mut() = Some(OverlayState {
            mem_dc,
            dib: HBITMAP::default(),
            old_dib: HGDIOBJ::default(),
            pixels: std::ptr::null_mut(),
            w: 0,
            h: 0,
            visible: false,
            fonte: HFONT::default(),
            fonte_px: 0,
        });
    });
    unsafe {
        SetTimer(Some(hwnd), 1, 16, None);
    }
    Ok(hwnd)
}

// ---------------------------------------------------------------------------
// main
// ---------------------------------------------------------------------------
fn main() -> Result<(), Box<dyn std::error::Error>> {
    unsafe {
        let _ = SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
    }

    let cfg = carregar_config();
    let runtime_cfg = RuntimeConfig::from_config(&cfg);
    UI.with(|cell| {
        cell.borrow_mut().cfg = runtime_cfg.clone();
    });

    let versao_rt = versao_webview2();
    let versao_rt_mostrada = if versao_rt.trim().is_empty() {
        "(desconhecido)".to_string()
    } else {
        versao_rt.clone()
    };
    let (major, edge_full) = parse_versao(&versao_rt);
    let chromium_full = versao_chromium_para(&major);
    // UA do Edge (mesmo formato do UA nativo do WebView2); tambem usado nas
    // requisicoes WinHTTP da guarda do anti-cheat.
    let ua = format!(
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/{}.0.0.0 Safari/537.36 Edg/{}.0.0.0",
        major, major
    );
    println!(
        "[esp] runtime WebView2: {versao_rt_mostrada} -> Edge/{edge_full} (Chromium/{chromium_full})"
    );

    // Proxy opcional (config): aplicada ao WebView2 inteiro e a guarda WinHTTP
    // (exceto SOCKS5, que o WinHTTP nao suporta). Config invalida = fail-closed.
    let proxy = match resolver_proxy(&cfg) {
        Ok(p) => p,
        Err(e) => {
            eprintln!("[esp] proxy: {e}");
            aviso_anticheat(&format!("Configuracao de proxy invalida.\n\n{e}"));
            std::process::exit(3);
        }
    };
    if let Some(p) = &proxy {
        println!(
            "[esp] proxy: {}://{}:{} (WebView2 + guarda WinHTTP; autenticacao basica: {})",
            if p.tipo == TipoProxy::Http { "http" } else { "socks5" },
            p.host,
            p.porta,
            if p.usuario.is_empty() { "sem" } else { "sim" }
        );
    }

    // Modo utilitario: consulta o script do anti-cheat servido agora e imprime
    // o caminho e o SHA-256 (para atualizar a config depois de revisar).
    if std::env::args().any(|a| a == "--anticheat-hash") {
        let (arquivo_esperado, esperado) = alvo_anticheat(&cfg);
        match buscar_anticheat(&cfg, &ua) {
            Ok(r) => {
                println!("url: {}", r.url);
                println!("arquivo: {}", r.arquivo);
                println!("bytes: {}", r.bytes);
                println!("sha256: {}", r.sha256);
                let estado = if r.sha256 == esperado && r.arquivo == arquivo_esperado {
                    "confere com o esperado"
                } else {
                    "MUDOU em relacao ao esperado"
                };
                println!(
                    "esperado: arquivo={arquivo_esperado} sha256={esperado} ({estado})"
                );
                return Ok(());
            }
            Err(e) => {
                eprintln!("[esp] anti-cheat: {}", e.texto());
                std::process::exit(2);
            }
        }
    }

    // Porta de entrada fail-closed: nada e aberto antes de confirmar o hash do
    // script do anti-cheat servido pela pagina.
    match verificar_anticheat(&cfg, &ua) {
        Ok(ac) => println!(
            "[esp] anti-cheat ok: {} sha256={} ({} bytes)",
            ac.arquivo, ac.sha256, ac.bytes
        ),
        Err(e) => {
            eprintln!("[esp] anti-cheat: {e}");
            eprintln!("[esp] abertura suspensa: janela, WebView2, overlay, painel e injecao nao foram iniciados.");
            aviso_anticheat(&format!(
                "O script do anti-cheat mudou ou não pôde ser verificado.\n\n{e}\n\nA abertura foi suspensa: janela, WebView2, overlay, painel e injeção não foram iniciados.\n\nPara revisar o novo script, rode no terminal:\n  pbweb-esp-wv2.exe --anticheat-hash\n\nDepois atualize \"anticheat_arquivo\" e \"anticheat_sha256\" em pbweb-esp.json."
            ));
            std::process::exit(3);
        }
    }

    let cfg_js = serde_json::json!({
        "mac": cfg.pbweb_mac,
        "mostrarNick": cfg.mostrar_nick,
        "mostrarDistancia": cfg.mostrar_distancia,
        "alturaAlvo": 1.8,
        "runtime": runtime_json(&runtime_cfg),
    })
    .to_string();
    let init_js = include_str!("injected.js").replace("__CFG_JSON__", &cfg_js);

    let event_loop = EventLoop::new();
    let window = WindowBuilder::new()
        .with_title(&cfg.titulo)
        .with_inner_size(LogicalSize::new(cfg.largura, cfg.altura))
        .build(&event_loop)?;

    let main_raw = window.hwnd();
    let main_hwnd = HWND(main_raw as *mut c_void);
    MAIN_HWND.store(main_raw, Ordering::SeqCst);

    let perfil = resolver_perfil(&cfg);
    if let Err(e) = std::fs::create_dir_all(&perfil) {
        eprintln!("[esp] nao consegui criar perfil {}: {e}", perfil.display());
    }
    println!("[esp] perfil WebView2: {}", perfil.display());
    let mut web_context = WebContext::new(Some(perfil));

    let mut builder = WebViewBuilder::new_with_web_context(&mut web_context)
        .with_initialization_script(init_js)
        .with_devtools(false)
        .with_browser_accelerator_keys(false);
    if let Some(p) = &proxy {
        let endpoint = wry::ProxyEndpoint {
            host: p.host.clone(),
            port: p.porta.to_string(),
        };
        builder = builder.with_proxy_config(match p.tipo {
            TipoProxy::Http => wry::ProxyConfig::Http(endpoint),
            TipoProxy::Socks5 => wry::ProxyConfig::Socks5(endpoint),
        });
    }
    let webview = builder.build(&window)?;

    let core_wv = webview.webview();
    WEBVIEW_GL.with(|cell| {
        *cell.borrow_mut() = Some(core_wv.clone());
    });

    // Proxy com usuario/senha (Basic): o --proxy-server do Chromium nao leva
    // credenciais; o WebView2 dispara BasicAuthenticationRequested (401/407) e
    // nos respondemos com proxy_usuario/proxy_senha.
    if let Some(p) = proxy.as_ref().filter(|p| !p.usuario.is_empty()) {
        let wv10: ICoreWebView2_10 = core_wv.cast()?;
        let usuario = p.usuario.clone();
        let senha = p.senha.clone();
        let mut token_auth: i64 = 0;
        unsafe {
            wv10.add_BasicAuthenticationRequested(
                &BasicAuthenticationRequestedEventHandler::create(Box::new(move |_, args| {
                    let Some(args) = args else {
                        return Ok(());
                    };
                    AUTH_PROXY_RETRY.store(true, Ordering::SeqCst);
                    let mut pu = PWSTR::null();
                    let uri = if args.Uri(&mut pu).is_ok() && !pu.is_null() {
                        take_pwstr(pu)
                    } else {
                        String::new()
                    };
                    let mut pc = PWSTR::null();
                    let chall = if args.Challenge(&mut pc).is_ok() && !pc.is_null() {
                        take_pwstr(pc)
                    } else {
                        String::new()
                    };
                    println!("[esp] proxy auth pedido: uri={uri} challenge={chall}");
                    match args.Response() {
                        Ok(resp) => {
                            let u: Vec<u16> =
                                usuario.encode_utf16().chain(std::iter::once(0)).collect();
                            let s: Vec<u16> =
                                senha.encode_utf16().chain(std::iter::once(0)).collect();
                            if let Err(e) = resp.SetUserName(PCWSTR(u.as_ptr())) {
                                eprintln!("[esp] proxy auth SetUserName: {e}");
                            }
                            if let Err(e) = resp.SetPassword(PCWSTR(s.as_ptr())) {
                                eprintln!("[esp] proxy auth SetPassword: {e}");
                            }
                        }
                        Err(e) => eprintln!("[esp] proxy auth args.Response: {e}"),
                    }
                    Ok(())
                })),
                &mut token_auth,
            )?;
        }
    }

    // Bloqueia recargas/navegacoes depois do carregamento inicial. Se a pagina
    // ainda assim recarregar (novo documento, falha do processo do WebView2),
    // o app e reaberto num processo novo para refazer a guarda do anti-cheat.
    {
        let mut token_nav: i64 = 0;
        unsafe {
            core_wv.add_NavigationStarting(
                &NavigationStartingEventHandler::create(Box::new(move |_, args| {
                    let Some(args) = args else {
                        return Ok(());
                    };
                    let mut pw = PWSTR::null();
                    let uri = if args.Uri(&mut pw).is_ok() && !pw.is_null() {
                        take_pwstr(pw)
                    } else {
                        String::new()
                    };
                    let mut b = BOOL(0);
                    let redirect = args.IsRedirected(&mut b).is_ok() && b.as_bool();
                    let fase = NAV_FASE.load(Ordering::SeqCst);
                    if fase == 0 {
                        NAV_FASE.store(1, Ordering::SeqCst);
                        println!("[esp] navegacao inicial liberada: {uri}");
                    } else if fase == 1 && redirect {
                        println!("[esp] redirect da navegacao inicial liberado: {uri}");
                    } else if AUTH_PROXY_RETRY.swap(false, Ordering::SeqCst) {
                        if fase == 2 {
                            NAV_FASE.store(1, Ordering::SeqCst);
                        }
                        println!("[esp] navegacao apos autenticacao do proxy liberada: {uri}");
                    } else {
                        let _ = args.SetCancel(true);
                        println!("[esp] recarga/navegacao bloqueada: {uri}");
                    }
                    Ok(())
                })),
                &mut token_nav,
            )?;
        }

        let mut token_compl: i64 = 0;
        unsafe {
            core_wv.add_NavigationCompleted(
                &NavigationCompletedEventHandler::create(Box::new(move |_, args| {
                    let ok = args
                        .as_ref()
                        .and_then(|a| {
                            let mut b = BOOL(0);
                            a.IsSuccess(&mut b).ok().map(|_| b.as_bool())
                        })
                        .unwrap_or(false);
                    let err = args
                        .as_ref()
                        .and_then(|a| {
                            let mut st = COREWEBVIEW2_WEB_ERROR_STATUS(0);
                            a.WebErrorStatus(&mut st).ok().map(|_| st.0)
                        })
                        .unwrap_or(-1);
                    let fase = NAV_FASE.load(Ordering::SeqCst);
                    // 18 = VALID_PROXY_AUTHENTICATION_REQUIRED (407 do proxy): o
                    // WebView2 vai repetir a navegacao com as credenciais; nao
                    // marcar como concluida nem deixar o ContentLoading achar que
                    // a pagina recarregou.
                    const ERRO_PROXY_AUTH: i32 = 18;
                    if fase == 1 && !ok && err == ERRO_PROXY_AUTH {
                        println!("[esp] navegacao inicial: proxy pediu autenticacao (407); aguardando repeticao");
                    } else if fase == 1 {
                        NAV_FASE.store(2, Ordering::SeqCst);
                        println!("[esp] navegacao inicial concluida (ok={ok}, erro={err})");
                    } else if fase == 2 && ok && !ENCERRANDO.load(Ordering::SeqCst) {
                        eprintln!("[esp] pagina navegou novamente; reabrindo processo");
                        reiniciar_processo("navegacao concluida depois da inicial");
                    }
                    Ok(())
                })),
                &mut token_compl,
            )?;
        }

        let mut token_load: i64 = 0;
        unsafe {
            core_wv.add_ContentLoading(
                &ContentLoadingEventHandler::create(Box::new(move |_, _args| {
                    if NAV_FASE.load(Ordering::SeqCst) == 2
                        && !ENCERRANDO.load(Ordering::SeqCst)
                    {
                        eprintln!("[esp] novo documento carregado; reabrindo processo");
                        reiniciar_processo("pagina recarregada");
                    }
                    Ok(())
                })),
                &mut token_load,
            )?;
        }

        let mut token_fail: i64 = 0;
        unsafe {
            core_wv.add_ProcessFailed(
                &ProcessFailedEventHandler::create(Box::new(move |_, _args| {
                    if !ENCERRANDO.load(Ordering::SeqCst) {
                        eprintln!("[esp] processo do WebView2 falhou; reabrindo processo");
                        reiniciar_processo("processo do WebView2 falhou");
                    }
                    Ok(())
                })),
                &mut token_fail,
            )?;
        }
    }

    // UA-CH: o WebView2 nativo lista a marca extra "Microsoft Edge WebView2"
    // nas brands; o Edge real lista so Microsoft Edge / Not/A)Brand / Chromium.
    // O Network.setUserAgentOverride troca apenas a metadata UA-CH (mesmo UA do
    // Edge), mantendo navigator.userAgentData nativo (NavigatorUAData real).
    let cdp = serde_json::json!({
        "userAgent": ua,
        "platform": "Win32",
        "userAgentMetadata": {
            "brands": [
                { "brand": "Microsoft Edge", "version": major },
                { "brand": "Not/A)Brand", "version": "8" },
                { "brand": "Chromium", "version": major }
            ],
            "fullVersionList": [
                { "brand": "Microsoft Edge", "version": edge_full },
                { "brand": "Not/A)Brand", "version": "8.0.0.0" },
                { "brand": "Chromium", "version": chromium_full }
            ],
            "fullVersion": edge_full,
            "platform": "Windows",
            "platformVersion": cfg.platform_version,
            "architecture": "x86",
            "bitness": "64",
            "model": "",
            "mobile": false,
            "wow64": false
        }
    })
    .to_string();
    {
        let core_cl = core_wv.clone();
        let cdp_cl = cdp.clone();
        let r = unsafe {
            CallDevToolsProtocolMethodCompletedHandler::wait_for_async_operation(
                Box::new(move |handler| {
                    core_cl
                        .CallDevToolsProtocolMethod(
                            &HSTRING::from("Network.setUserAgentOverride"),
                            &HSTRING::from(cdp_cl.clone()),
                            &handler,
                        )
                        .map_err(Into::into)
                }),
                Box::new(|res, out| {
                    if res.is_err() {
                        eprintln!("[esp] Network.setUserAgentOverride falhou: {out}");
                    }
                    res
                }),
            )
        };
        if let Err(e) = r {
            eprintln!("[esp] CDP indisponivel: {e}");
        }
    }

    {
        let mut token: i64 = 0;
        unsafe {
            core_wv.add_WebMessageReceived(
                &WebMessageReceivedEventHandler::create(Box::new(move |_, args| {
                    if let Some(args) = args {
                        let mut js = PWSTR::null();
                        if args.TryGetWebMessageAsString(&mut js).is_ok() && !js.is_null() {
                            let s = take_pwstr(js);
                            tratar_mensagem(&s);
                        }
                    }
                    Ok(())
                })),
                &mut token,
            )?;
        }
    }

    unsafe {
        criar_overlay(main_hwnd)?;
        criar_painel(main_hwnd)?;
    }

    println!(
        "[esp] guarda de runtime ativa: recargas bloqueadas; rechecagem do anti-cheat a cada {}s",
        INTERVALO_RECHECAGEM_AC.as_secs()
    );
    iniciar_rechecagem_anticheat(cfg.clone(), ua.clone());

    webview.load_url(&cfg.url)?;

    event_loop.run(move |event, _, control_flow| {
        *control_flow = ControlFlow::Wait;
        if let Event::WindowEvent {
            event: WindowEvent::CloseRequested,
            ..
        } = event
        {
            ENCERRANDO.store(true, Ordering::SeqCst);
            unsafe {
                let _ = DestroyWindow(main_hwnd);
            }
            *control_flow = ControlFlow::Exit;
        }
        let _ = (&window, &webview, &web_context, &core_wv, &cfg);
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cfg(
        modo: Option<&str>,
        osso: Option<&str>,
        ativo: Option<bool>,
        cabeca: bool,
    ) -> Config {
        Config {
            aimbot_modo: modo.map(str::to_string),
            aimbot_osso: osso.map(str::to_string),
            aimbot_ativo: ativo,
            aimbot_cabeca: cabeca,
            ..Config::default()
        }
    }

    #[test]
    fn resolve_modo_e_osso() {
        assert_eq!(resolver_aimbot(&Config::default()), ("off".into(), "off".into(), false));
        assert_eq!(resolver_aimbot(&cfg(Some("silent"), None, None, false)), ("silent".into(), "peito".into(), true));
        assert_eq!(
            resolver_aimbot(&cfg(Some("silent"), Some("aleatorio"), None, false)),
            ("silent".into(), "aleatorio".into(), true)
        );
        assert_eq!(resolver_aimbot(&cfg(Some("normal"), Some("off"), None, false)), ("normal".into(), "peito".into(), true));
        assert_eq!(resolver_aimbot(&cfg(Some("off"), Some("cabeca"), Some(true), false)), ("off".into(), "cabeca".into(), false));
        // Valor desconhecido desliga com seguranca, mesmo com osso configurado.
        assert_eq!(resolver_aimbot(&cfg(Some("silnt"), Some("cabeca"), None, false)), ("off".into(), "cabeca".into(), false));
    }

    #[test]
    fn resolve_configs_legadas() {
        // Config antiga: aimbot_osso sem aimbot_modo liga o normal.
        assert_eq!(resolver_aimbot(&cfg(None, Some("cabeca"), None, false)), ("normal".into(), "cabeca".into(), true));
        assert_eq!(resolver_aimbot(&cfg(None, Some("peito"), Some(false), false)), ("off".into(), "peito".into(), false));
        assert_eq!(resolver_aimbot(&cfg(None, None, Some(true), true)), ("normal".into(), "cabeca".into(), true));
        assert_eq!(resolver_aimbot(&cfg(None, None, Some(true), false)), ("normal".into(), "peito".into(), true));
        // aimbot_modo antigo (ativacao) e ignorado.
        for antigo in ["segurar", "alternar", "hold", "toggle"] {
            assert_eq!(resolver_aimbot(&cfg(Some(antigo), Some("cabeca"), None, false)), ("normal".into(), "cabeca".into(), true));
            assert_eq!(resolver_aimbot(&cfg(Some(antigo), None, None, false)), ("off".into(), "off".into(), false));
        }
    }

    #[test]
    fn ciclos_mantem_estado_consistente() {
        let mut c = RuntimeConfig::from_config(&Config::default());
        ciclo_modo_aimbot(&mut c, 1); // Off -> Normal, define peito
        assert_eq!((c.aimbot_modo.as_str(), c.aimbot_osso.as_str(), c.aimbot_ativo), ("normal", "peito", true));
        ciclo_modo_aimbot(&mut c, 1); // Normal -> Silent
        assert_eq!((c.aimbot_modo.as_str(), c.aimbot_osso.as_str(), c.aimbot_ativo), ("silent", "peito", true));
        ciclo_modo_aimbot(&mut c, 1); // Silent -> Off, preserva osso
        assert_eq!((c.aimbot_modo.as_str(), c.aimbot_osso.as_str(), c.aimbot_ativo), ("off", "peito", false));
        ciclo_osso_aimbot(&mut c, 1); // peito -> barriga, Off -> Normal
        assert_eq!((c.aimbot_modo.as_str(), c.aimbot_osso.as_str(), c.aimbot_ativo), ("normal", "barriga", true));
        ciclo_osso_aimbot(&mut c, 1); // barriga -> aleatorio
        assert_eq!((c.aimbot_modo.as_str(), c.aimbot_osso.as_str(), c.aimbot_ativo), ("normal", "aleatorio", true));
        ciclo_osso_aimbot(&mut c, 1); // aleatorio -> off, desliga o modo
        assert_eq!((c.aimbot_modo.as_str(), c.aimbot_osso.as_str(), c.aimbot_ativo), ("off", "off", false));
        // A partir de Off/Off, o modo -1 vai direto para Silent e define peito.
        let mut d = RuntimeConfig::from_config(&Config::default());
        ciclo_modo_aimbot(&mut d, -1);
        assert_eq!((d.aimbot_modo.as_str(), d.aimbot_osso.as_str(), d.aimbot_ativo), ("silent", "peito", true));
    }

    #[test]
    fn movimento_e_wallshot_na_config() {
        let d = RuntimeConfig::from_config(&Config::default());
        assert!(!d.shadowcat && !d.fly && !d.wallshot);
        let c = Config {
            shadowcat: true,
            fly: true,
            wallshot: true,
            ..Config::default()
        };
        let r = RuntimeConfig::from_config(&c);
        assert!(r.shadowcat && r.fly && r.wallshot);
        let j = runtime_json(&r);
        assert_eq!(j["shadowcat"], serde_json::json!(true));
        assert_eq!(j["fly"], serde_json::json!(true));
        assert_eq!(j["wallshot"], serde_json::json!(true));
        let jd = runtime_json(&d);
        assert_eq!(jd["shadowcat"], serde_json::json!(false));
        assert_eq!(jd["fly"], serde_json::json!(false));
        assert_eq!(jd["wallshot"], serde_json::json!(false));
    }

    #[test]
    fn extras_classicos_na_config() {
        let d = RuntimeConfig::from_config(&Config::default());
        assert!(!d.no_flash && !d.municao_infinita);
        assert_eq!(
            (d.velocidade_escala, d.salto_escala, d.cadencia_escala, d.recarga_escala, d.alcance_faca),
            (1.0, 1.0, 1.0, 1.0, 1.0)
        );
        let jd = runtime_json(&d);
        for chave in [
            "no_flash", "velocidade_escala", "salto_escala", "cadencia_escala",
            "recarga_escala", "alcance_faca", "municao_infinita",
        ] {
            assert!(jd.get(chave).is_some(), "runtime_json sem {chave}");
        }

        // Clamp dos intervalos: velocidade/salto/cadencia/recarga 1..3; faca 1..4.
        let c = Config {
            no_flash: true,
            velocidade_escala: 9.0,
            salto_escala: 0.2,
            cadencia_escala: f32::NAN,
            recarga_escala: 2.555,
            alcance_faca: 8.0,
            municao_infinita: true,
            ..Config::default()
        };
        let r = RuntimeConfig::from_config(&c);
        assert!(r.no_flash && r.municao_infinita);
        assert_eq!(r.velocidade_escala, 3.0);
        assert_eq!(r.salto_escala, 1.0);
        assert_eq!(r.cadencia_escala, 1.0);
        assert_eq!(r.recarga_escala, 2.56);
        assert_eq!(r.alcance_faca, 4.0);

        // Passo de 0.25 no painel, respeitando limites.
        assert_eq!(passo_escala(1.0, 1, 1.0, 3.0), 1.25);
        assert_eq!(passo_escala(1.0, -1, 1.0, 3.0), 1.0);
        assert_eq!(passo_escala(3.0, 1, 1.0, 3.0), 3.0);
        assert_eq!(passo_escala(4.0, 1, 1.0, 4.0), 4.0);
        assert_eq!(passo_escala(1.0, 1, 1.0, 4.0), 1.25);

        // As abas EXTRA (3) e MAIS (4) existem e listam os novos controles.
        assert_eq!(ABAS.len(), 5);
        assert_eq!(ABAS[3], "EXTRA");
        assert_eq!(ABAS[4], "MAIS");
        let linhas = linhas_painel(&r, 3);
        let texto: String = linhas
            .iter()
            .filter_map(|l| match l {
                Linha::Toggle(_, t, _) => Some(t.as_str()),
                Linha::Valor(r, _, _, _) => Some(*r),
                _ => None,
            })
            .collect::<Vec<_>>()
            .join("|");
        for esperado in [
            "Sem Flash", "Velocidade", "Super Salto", "Cadência", "Recarga",
            "Faca (alcance)", "Munição infinita", "RPG Killer", "Teleport Bomb",
            "C4 Anywhere", "Defuse Anywhere", "Pause to Kill", "Weapon Hack",
        ] {
            assert!(texto.contains(esperado), "aba EXTRA sem {esperado}: {texto}");
        }
        // A linha "Weapon Hack" existe e mostra o rotulo da arma selecionada.
        assert!(linhas.iter().any(|l| matches!(l, Linha::Valor("Weapon Hack", v, _, _) if v == "Off")));
    }

    #[test]
    fn segunda_leva_classicos_na_config() {
        let d = RuntimeConfig::from_config(&Config::default());
        assert!(!d.rpg_killer && !d.teleport_bomb && !d.pause_to_kill);
        assert!(!d.c4_anywhere && !d.defuse_anywhere);
        assert_eq!(d.weapon_hack, "off");
        let jd = runtime_json(&d);
        assert_eq!(jd["weapon_hack"], serde_json::json!("off"));
        assert_eq!(jd["weapon_hack_id"], serde_json::json!(0));
        assert_eq!(jd["rpg_killer"], serde_json::json!(false));
        assert_eq!(jd["teleport_bomb"], serde_json::json!(false));
        assert_eq!(jd["pause_to_kill"], serde_json::json!(false));
        assert_eq!(jd["c4_anywhere"], serde_json::json!(false));
        assert_eq!(jd["defuse_anywhere"], serde_json::json!(false));

        // Normalizacao de aliases e ids reais do weapons.json.
        for (entrada, esperado) in [
            ("K-2", "k2"), ("103004", "k2"), ("AK-47", "ak47"), ("rpg", "rpg7"),
            ("RPG7", "rpg7"), ("Cheytac", "cheytac"), ("M200", "cheytac"),
            ("JackHammer", "jackhammer"), ("HK69", "hk69"), ("M4-SPR", "m4spr"),
            ("arma-inexistente", "off"), ("", "off"),
        ] {
            assert_eq!(normalizar_weapon_hack(entrada), esperado, "alias {entrada}");
        }
        assert_eq!(weapon_hack_id("k2"), 103004);
        assert_eq!(weapon_hack_id("ak47"), 103015);
        assert_eq!(weapon_hack_id("m4spr"), 105020);
        assert_eq!(weapon_hack_id("cheytac"), 105030);
        assert_eq!(weapon_hack_id("jackhammer"), 106019);
        assert_eq!(weapon_hack_id("rpg7"), 116002);
        assert_eq!(weapon_hack_id("hk69"), 202026);
        assert_eq!(weapon_hack_id("off"), 0);

        let c = Config {
            rpg_killer: true,
            teleport_bomb: true,
            pause_to_kill: true,
            weapon_hack: "RPG".into(),
            c4_anywhere: true,
            defuse_anywhere: true,
            ..Config::default()
        };
        let r = RuntimeConfig::from_config(&c);
        assert!(r.rpg_killer && r.teleport_bomb && r.pause_to_kill);
        assert!(r.c4_anywhere && r.defuse_anywhere);
        assert_eq!(r.weapon_hack, "rpg7");
        let j = runtime_json(&r);
        assert_eq!(j["weapon_hack"], serde_json::json!("rpg7"));
        assert_eq!(j["weapon_hack_id"], serde_json::json!(116002));
        assert_eq!(j["c4_anywhere"], serde_json::json!(true));
        assert_eq!(j["defuse_anywhere"], serde_json::json!(true));

        // Ciclo do seletor: Off -> K-2 -> AK-47 ... -> HK69 -> Off e volta.
        let mut atual = "off".to_string();
        let mut vistos = vec![atual.clone()];
        for _ in 0..WEAPON_HACK_OPCOES.len() {
            atual = ciclo_lista(&WEAPON_HACK_OPCOES, &atual, 1);
            vistos.push(atual.clone());
        }
        assert_eq!(vistos, vec!["off", "k2", "ak47", "m4spr", "cheytac", "jackhammer", "rpg7", "hk69", "off"]);
        assert_eq!(ciclo_lista(&WEAPON_HACK_OPCOES, "off", -1), "hk69");
        assert_eq!(rotulo_weapon_hack("rpg7"), "RPG7");
        assert_eq!(rotulo_weapon_hack("off"), "Off");
    }

    #[test]
    fn aba_mais_classicos_na_config() {
        let d = RuntimeConfig::from_config(&Config::default());
        assert_eq!(d.autoshot, "off");
        assert_eq!(
            (d.dano_escala, d.multi_faca, d.faca_rapida, d.troca_rapida, d.bomba_rapida),
            (1.0, 1, 1.0, 1.0, 1.0)
        );
        assert!(!d.no_smoke && !d.auto_respawn && !d.sem_dano_queda && !d.auto_kill);
        let jd = runtime_json(&d);
        for chave in [
            "autoshot", "dano_escala", "multi_faca", "faca_rapida", "troca_rapida",
            "bomba_rapida", "no_smoke", "auto_respawn", "sem_dano_queda", "auto_kill",
        ] {
            assert!(jd.get(chave).is_some(), "runtime_json sem {chave}");
        }
        assert_eq!(jd["autoshot"], serde_json::json!("off"));

        // Auto Shot: Off -> Auto -> MOUSE2 -> ... -> CAPSLOCK -> Off.
        let mut atual = "off".to_string();
        let mut vistos = vec![atual.clone()];
        for _ in 0..AUTOSHOT_OPCOES.len() {
            atual = ciclo_lista(&AUTOSHOT_OPCOES, &atual, 1);
            vistos.push(atual.clone());
        }
        assert_eq!(vistos.len(), AUTOSHOT_OPCOES.len() + 1);
        assert_eq!(vistos[0], "off");
        assert_eq!(vistos[1], "auto");
        assert_eq!(vistos[2], "MOUSE2");
        assert_eq!(vistos[3], "MOUSE4");
        assert_eq!(vistos[4], "ALT");
        assert_eq!(*vistos.last().unwrap(), "off");
        assert_eq!(ciclo_lista(&AUTOSHOT_OPCOES, "off", -1), "CAPSLOCK");
        assert_eq!(normalizar_autoshot("Mouse2"), "MOUSE2");
        assert_eq!(normalizar_autoshot("RMB"), "MOUSE2");
        assert_eq!(normalizar_autoshot("alt"), "ALT");
        assert_eq!(normalizar_autoshot("Control"), "CTRL");
        assert_eq!(normalizar_autoshot("AUTO"), "auto");
        assert_eq!(normalizar_autoshot("qualquer"), "off");
        assert_eq!(normalizar_autoshot(""), "off");
        assert_eq!(rotulo_autoshot("auto"), "Auto");
        assert_eq!(rotulo_autoshot("MOUSE2"), "Mouse2");
        assert_eq!(rotulo_autoshot("CAPSLOCK"), "CapsLock");
        assert_eq!(rotulo_autoshot("off"), "Off");

        // Clamp das escalas e do Multi Knife.
        let c = Config {
            autoshot: "RMB".into(),
            dano_escala: 99.0,
            multi_faca: 9,
            faca_rapida: 0.2,
            troca_rapida: 9.0,
            bomba_rapida: 2.555,
            no_smoke: true,
            auto_respawn: true,
            sem_dano_queda: true,
            auto_kill: true,
            ..Config::default()
        };
        let r = RuntimeConfig::from_config(&c);
        assert_eq!(r.autoshot, "MOUSE2");
        assert_eq!(r.dano_escala, 10.0);
        assert_eq!(r.multi_faca, 5);
        assert_eq!(r.faca_rapida, 1.0);
        assert_eq!(r.troca_rapida, 5.0);
        assert_eq!(r.bomba_rapida, 2.56);
        assert!(r.no_smoke && r.auto_respawn && r.sem_dano_queda && r.auto_kill);
        let j = runtime_json(&r);
        assert_eq!(j["autoshot"], serde_json::json!("MOUSE2"));
        assert_eq!(j["dano_escala"], serde_json::json!(10.0));
        assert_eq!(j["multi_faca"], serde_json::json!(5));
        assert_eq!(j["no_smoke"], serde_json::json!(true));
        assert_eq!(j["auto_kill"], serde_json::json!(true));

        // Passos de 0.25 nas escalas da aba MAIS.
        assert_eq!(passo_escala(1.0, 1, 1.0, 10.0), 1.25);
        assert_eq!(passo_escala(10.0, 1, 1.0, 10.0), 10.0);
        assert_eq!(passo_escala(1.0, 1, 1.0, 5.0), 1.25);
        assert_eq!(passo_escala(5.0, 1, 1.0, 5.0), 5.0);

        // A aba MAIS lista os 10 controles.
        let linhas = linhas_painel(&r, 4);
        let texto: String = linhas
            .iter()
            .filter_map(|l| match l {
                Linha::Toggle(_, t, _) => Some(t.as_str()),
                Linha::Valor(v, _, _, _) => Some(*v),
                _ => None,
            })
            .collect::<Vec<_>>()
            .join("|");
        for esperado in [
            "Auto Shot", "Dano", "Multi Knife", "Faca rápida", "Troca rápida",
            "Bomba rápida", "Sem Smoke", "Auto Respawn", "Sem dano de queda", "Auto Kill",
        ] {
            assert!(texto.contains(esperado), "aba MAIS sem {esperado}: {texto}");
        }
    }

    #[test]
    fn proxy_config_e_resolucao() {
        // Default e config antiga (sem campos de proxy): segue direto/automatico.
        assert!(resolver_proxy(&Config::default()).unwrap().is_none());
        let d: Config = serde_json::from_str("{}").unwrap();
        assert!(resolver_proxy(&d).unwrap().is_none());
        for off in ["", "off", "nenhum", "direto", " OFF "] {
            let c = Config { proxy: off.into(), ..Config::default() };
            assert!(resolver_proxy(&c).unwrap().is_none(), "proxy={off:?}");
        }
        // HTTP com credenciais (WebView2 + guarda WinHTTP).
        let c = Config {
            proxy: "http".into(),
            proxy_host: "proxy.exemplo.com".into(),
            proxy_porta: 5555,
            proxy_usuario: "usuario".into(),
            proxy_senha: "senha".into(),
            ..Config::default()
        };
        let p = resolver_proxy(&c).unwrap().unwrap();
        assert!(p.tipo == TipoProxy::Http);
        assert_eq!((p.host.as_str(), p.porta, p.usuario.as_str(), p.senha.as_str()), ("proxy.exemplo.com", 5555, "usuario", "senha"));
        // SOCKS5 e alias.
        for tipo in ["socks5", "SOCKS"] {
            let c = Config { proxy: tipo.into(), proxy_host: "127.0.0.1".into(), proxy_porta: 1080, ..Config::default() };
            let p = resolver_proxy(&c).unwrap().unwrap();
            assert!(p.tipo == TipoProxy::Socks5);
            assert!(p.usuario.is_empty());
        }
        // Config invalida = erro (falha fechada na abertura).
        for c in [
            Config { proxy: "ftp".into(), proxy_host: "h".into(), proxy_porta: 21, ..Config::default() },
            Config { proxy: "http".into(), proxy_host: "  ".into(), proxy_porta: 8080, ..Config::default() },
            Config { proxy: "http".into(), proxy_host: "h".into(), proxy_porta: 0, ..Config::default() },
        ] {
            assert!(resolver_proxy(&c).is_err());
        }
    }
}
