# pbweb-esp-wv2

Cheat em Rust para o [pbweb](https://pbweb.app/), com overlay nativo e painel de opções. Contorna as proteções do jogo no navegador, mas **não é indetectável**: o servidor ainda pode identificar e banir.

## Funções

- **ESP:** caixa, nick, distância, vida, linhas e esqueleto
- **Aimbot:** normal ou silent, com escolha de osso, FOV, suavidade, tecla e filtro de visíveis
- **Armas:** recoil, spread, cadência, recarga, dano, munição infinita, troca rápida, Auto Shot, Wallshot, RPG Killer e Weapon Hack
- **Faca:** alcance, velocidade e Multi Knife
- **Movimento:** velocidade, super salto, Fly, ShadowCat e sem dano de queda
- **Bomba:** C4 Anywhere, Defuse Anywhere, Teleport Bomb e bomba rápida
- **Outros:** sem flash, sem smoke, Free for All, Auto Respawn, Pause to Kill e Auto Kill (só bots)

Nem todas foram validadas em partida real, e o servidor pode rejeitar algumas.

## Como usar

Requer Windows 10/11 e [Rust](https://rustup.rs/).

```powershell
cargo build --release
.\target\release\pbweb-esp-wv2.exe
```

`INSERT` mostra ou esconde o painel.

Para mudar os padrões, copie `pbweb-esp.example.json` como `pbweb-esp.json` para a pasta do `.exe`.

## Aviso

Use por sua conta e risco. O autor não se responsabiliza por banimentos, perda de conta ou qualquer outro dano causado pelo uso. Projeto sem vínculo com o pbweb.

## Documentação

- [Como o pbweb funciona](docs/PBWEB-FUNCIONAMENTO.md)
- [Anti-cheat](docs/ANTICHEAT.md)
- [Análise e implementação do ESP](docs/ESP-ANALISE-E-IMPLEMENTACAO.md)
- [Avaliação do overlay de time](docs/OVERLAY-TIME-AVALIACAO.md)
