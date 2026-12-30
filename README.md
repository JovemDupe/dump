<div align="center">

<img src="docs/assets/icon.png" width="88" height="88" alt="Ícone do Dump: mascote de dois olhos" />

# dump

**Seus agentes de IA num cantinho no topo da tela.**

O Dump é uma ilha companheira para Windows que mostra o que OpenCode, Claude, Codex e Gemini
estão fazendo. Dá para conversar por texto ou voz, executar ações com confirmação e acompanhar
um mascote de dois olhos que reage ao que acontece.

[![Versão](https://img.shields.io/badge/vers%C3%A3o-0.2.7-34d399?style=flat-square)](https://github.com/JovemDupe/dump/releases/tag/v0.2.7)
[![Plataforma](https://img.shields.io/badge/Windows%2010%2F11-x64-60a5fa?style=flat-square)](#baixe-e-instale)
[![Licença](https://img.shields.io/badge/licen%C3%A7a-MIT-f4f4f1?style=flat-square)](LICENSE)
[![Tauri 2](https://img.shields.io/badge/Tauri-2-22d3ee?style=flat-square)](https://tauri.app)

[**Site de boas-vindas**](https://jovemdupe.github.io/dump/) ·
[**Baixar instalador**](https://github.com/JovemDupe/dump/releases/download/v0.2.7/Dump_0.2.7_x64-setup.exe) ·
[Releases](https://github.com/JovemDupe/dump/releases) ·
[Issues](https://github.com/JovemDupe/dump/issues)

<img src="docs/assets/shots/overview.png" width="860" alt="Ilha do Dump expandida no topo da tela: mascote de dois olhos, cartão do Claude com “Sem atividades ainda” e botões de ambiente OpenCode, Claude, Codex e Gemini." />

</div>

> O Dump é construído em colaboração com os inscritos e seguidores do canal. A base já está
> pronta e funcional, e os próximos passos saem dos comentários e sugestões de quem acompanha.
> Este README é atualizado a cada rodada.

---

## Baixe e instale

1. Baixe o instalador **[Dump_0.2.7_x64-setup.exe](https://github.com/JovemDupe/dump/releases/download/v0.2.7/Dump_0.2.7_x64-setup.exe)**
   (NSIS, ~4,3 MB, Windows 10/11 x64).
2. Execute o instalador. Se o SmartScreen avisar que o aplicativo não é reconhecido, clique em
   Mais informações → Executar assim mesmo. O instalador ainda não tem assinatura de código.
3. Abra o Dump e clique na engrenagem da ilha (ou no menu da bandeja) para conectar sua IA:
   - **Direto:** usa o OpenCode instalado no seu PC (versões 1.x e 2.x), com o seu login e os seus modelos,
     sem chave de API. **O Dump não instala o OpenCode:** o botão **Conectar direto** detecta o OpenCode
     CLI nas instalações comuns (script oficial, npm, Bun, app desktop, Scoop, Chocolatey e WinGet) e
     confere também o PATH atual do Windows. Se ainda não tiver, instale primeiro pelo
     [opencode.ai](https://opencode.ai), faça login uma vez (os modelos grátis funcionam sem login) e só
     então clique em Conectar direto. Sem o CLI, o status mostra "OpenCode não encontrado neste PC (instale
     em opencode.ai e reabra o Dump)" e nada é conectado.
   - **API key:** informe a chave do OpenCode Go, que funciona sem instalar o OpenCode CLI. A chave fica
     guardada no cofre do sistema operacional (keyring).
4. Aperte `Ctrl`+`Shift`+`Space` para mostrar ou esconder a ilha em qualquer aplicativo, ou diga
   “Dump” para conversar falando.

O passo a passo com capturas reais de cada tela está no
**[site de boas-vindas](https://jovemdupe.github.io/dump/#como-usar)**.

---

## O que o Dump faz

### Ilha e experiência

- A ilha fica no topo do monitor (Tauri 2, Rust + HTML/CSS/TS) e tem quatro estados: oculta,
  compacta, expandida e saudação. Ela se recolhe sozinha por inatividade, abre ao pairar e fica
  fixa na tela quando há alerta.
- Os olhos do mascote expressam o que está acontecendo: no dia a dia são dois retângulos abertos
  e ficam felizes só de vez em quando (quando uma conversa termina ou chega uma novidade), além
  de pensativos enquanto ele trabalha, confusos numa pergunta, bravos num erro, com sono depois
  de um tempo parado e surpresos quando você arrasta um arquivo (`src/island/mood.ts`).
- A aba do clima mostra o ícone do tempo e a temperatura agora, sem abrir nada. Um clique abre a
  previsão da cidade escolhida: condições de agora com sensação, vento e umidade, as próximas
  horas, sete dias com chuva, nascer e pôr do sol (`src-tauri/src/weather.rs`,
  `src/island/views/weather.ts`). Os dados vêm do Open-Meteo, que não pede chave, e ficam em cache
  por 15 minutos.
- O visual é monocromático: Plus Jakarta Sans empacotada no app (funciona offline), superfícies
  escuras com hairlines suaves, botões em pílula com seta, rótulos pequenos em caixa alta, sombra
  curta e nenhum contorno de 1 px separando a ilha do fundo. Há modo claro automático
  (`prefers-color-scheme`) e suporte a movimento reduzido.
- Arrasto horizontal com animação de fluido pastoso: a ilha fica presa na borda superior e pode
  ser levada de um lado ao outro do monitor. Ao pressionar, dá uma leve achatada em volta do
  ponto onde o cursor segurou, e o ponto fica fixo, sem escorregar. Ao arrastar, estica, afina e
  cisalha para trás como gelatina, com inércia, e nas bordas entra um efeito elástico
  (rubber-band). Ao soltar, chicoteia e balança até assentar, e um ímã suave puxa para o centro.
- Duplo clique recentraliza. No modo compacto, a pílula inteira é arrastável e o clique simples
  continua expandindo. A posição fica salva entre reinícios em
  `%APPDATA%\dev.dump.app\island-offset.txt`.
- O click-through é feito por uma thread nativa que acompanha o cursor e só captura cliques
  quando o ponteiro está sobre a ilha. Quando oculta, a ilha vira uma faixa invisível de 6 px no
  topo.

### Chat e ações

- O chat usa o OpenCode instalado no PC (sem chave de API; requer o OpenCode CLI instalado) ou o
  OpenCode Go (API). O modelo pode ser escolhido automaticamente pela dificuldade do pedido ou
  fixado manualmente. No modo Direto, o Automático usa o OpenCode Go quando ele está disponível no
  seu OpenCode; sem OpenCode Go, ele cai automaticamente no modelo grátis DeepSeek V4.1 Flash
  (texto e imagens, com limite diário) e avisa na tela.
- Dá para conversar por texto ou voz: a palavra de ativação é “Dump”, e as respostas saem em voz
  local (Kokoro) ou nas vozes do Windows.
- O Modo Guia aponta na tela onde clicar, sem clicar em nada. Também dá para anexar uma captura
  de tela ao próximo pedido.
- Ações pelo chat sempre passam por um card de confirmação antes do envio:
  - WhatsApp direto: frases como “manda um oi pro @fulano”, “manda um eu te amo pra @maria” ou
    “envia um oi pro +55 21 99999-0000” viram uma confirmação no card. Antes de confirmar, o Dump
    procura o contato no WhatsApp e mostra quem é (foto, nome, apelido e telefone). Se achar mais
    de um parecido, pergunta “Qual desses é o contato?” com a lista de candidatos. Se não achar,
    avisa. Ao confirmar, envia em segundo plano pelo próprio WhatsApp Desktop (via CDP, sem abrir
    janela nem tirar o foco) e confirma no chat com o comprovante.
  - Gmail e Google Calendar: abrem o e-mail ou o evento já preenchido. Nada é enviado ou salvo
    sem confirmação.
- Arrastar arquivos para a ilha anexa ao próximo pedido, com progresso de envio.
- O mascote, chamado Mochi, pode ser arrastado para fora da ilha e ficar solto no desktop.
- Os hooks para Claude Code e OpenCode levam aprovações, planos e perguntas para a ilha, com fila
  e timeout. Também há a bandeja do sistema e os atalhos globais.

### Integrações e personalização

- A ilha tem pills nativas para OpenCode, Claude, Codex, Gemini e GitHub (heatmap de
  contribuições), além do status do WhatsApp.
- As Configurações reúnem a conexão com o OpenCode (Direto ou API key), voz e palavra de
  ativação, ritmo da ilha (volume, auto-close, ausência, abrir ao pairar), monitor, modo claro
  automático, atualizações pelo repositório do GitHub e chaves de API no cofre do sistema.

---

## Atalhos

Os atalhos globais funcionam com o Dump em segundo plano, em qualquer aplicativo.

| Atalho | Ação |
| --- | --- |
| `Ctrl` + `Shift` + `Space` | Mostrar ou esconder a ilha |
| `Ctrl` + `Alt` + `Space` | Tocar ou pausar a música |
| `Ctrl` + `Alt` + `←` / `→` | Faixa anterior / próxima |
| `Ctrl` + `Alt` + `↑` / `↓` | Aumentar / diminuir o volume |
| `Ctrl` + `Alt` + `M` | Silenciar ou reativar o som |

Os atalhos de mídia usam `Ctrl`+`Alt` para não conflitar com o AltGr em teclados internacionais.

**Na ilha (mouse):**

- Arrastar a ilha para o lado: ela estica como gelatina, volta com inércia e lembra a posição para
  a próxima vez.
- Duplo clique na ilha ou na pílula: recentraliza na hora.
- Clique na pílula compacta: expande a ilha. O clique simples continua funcionando mesmo com o
  arrasto habilitado.
- Setas laterais: trocam de ambiente na ilha expandida (OpenCode, Claude, Codex, Gemini,
  GitHub…).
- Arrastar o Mochi para fora: o mascote sai da ilha e fica solto no desktop.
- Arrastar arquivos para a ilha: eles viram anexos do próximo pedido, com progresso de envio.

---

## Próximos passos

A direção das próximas rodadas vem dos comentários do vídeo e das sugestões de quem usa o Dump.
O que já está de pé:

- Instalador (NSIS): `npm.cmd run tauri build -- --bundles nsis`. A assinatura de código ainda
  falta, então o Windows mostra o aviso do SmartScreen na primeira execução.
- Início automático no Windows, no Linux e no macOS: a opção "Abrir com o sistema" fica em
  Configurações. No Windows grava em `HKCU\Software\Microsoft\Windows\CurrentVersion\Run`, no
  Linux em `~/.config/autostart/dump.desktop` e no macOS em `~/Library/LaunchAgents`.
- Versão e "Novidades": versão 0.2.7 com fonte única no `package.json` (`__APP_VERSION__` injetado
  pelo Vite) e lista de destaques atualizada.
- Testes automatizados do parser de comandos, da geometria/layout (`npm.cmd test`, Vitest) e do
  Rust (`cargo test`), com build e testes no GitHub Actions em Windows, Linux e macOS.
- Porta 9229 do WhatsApp: `scripts/setup-whatsapp-cdp.ps1` é idempotente, se eleva sozinho, aceita
  `-Remove` e `-Port`; o app lê `DUMP_WHATSAPP_CDP_PORT` para usar a mesma porta.
- Modo claro: os olhos do mascote escurecem junto com o tema (`src/core/theme.ts`).
- Humores dos olhos: formas que mudam com o estado do agente e da conversa (`src/island/mood.ts`).
- Auto-update: o card de atualização usa `JovemDupe/dump` como repositório padrão; falta a
  assinatura das releases.
- Mais ideias da comunidade: comente no vídeo o que você quer ver no Dump.

---


## Como rodar e desenvolver

Requisitos: Node 20+, toolchain Rust e as dependências de sistema de cada plataforma:
Visual Studio Build Tools no Windows, `libwebkit2gtk-4.1-dev`, `libgtk-3-dev`,
`libayatana-appindicator3-dev`, `librsvg2-dev` e `patchelf` no Linux, Xcode no macOS.
No Windows, use `npm.cmd` (o PowerShell bloqueia `npm.ps1` por padrão).

```sh
# Só o frontend (previews no navegador)
npm.cmd run dev
# http://localhost:1420/#overview  #compact  #prompt  #promptChat  #confirm
# #approval  #question  #plan  #recap  #github  #quick  #settings  #update
# #whatsNew  #empty  (padrão = vazio expandido)

# Testes do frontend (parser de comandos, geometria/layout, 33 testes)
npm.cmd test
# Testes do Rust (hooks, drag, autostart, WhatsApp, OpenCode Go)
cargo test --manifest-path src-tauri/Cargo.toml --lib

# App completo em desenvolvimento
npm.cmd run tauri dev

# Build de release (frontend embutido no exe)
npm.cmd run tauri build -- --no-bundle
# gera src-tauri/target/release/dump.exe
# instalador NSIS: npm.cmd run tauri build -- --bundles nsis
```

> **Importante:** para gerar o executável de produção, use sempre
> `npm.cmd run tauri build -- --no-bundle`. Um `cargo build --release` direto dentro de
> `src-tauri` compila o binário apontando para o servidor de desenvolvimento
> (`http://localhost:1420`) em vez de embutir o `dist/`.

### Instalação por linha de comando

```powershell
# instalador NSIS em modo silencioso
Start-Process -FilePath "src-tauri\target\release\bundle\nsis\Dump_0.2.7_x64-setup.exe" -ArgumentList "/S" -Wait

# ou portátil, sem instalar: o exe é autocontido
Copy-Item "src-tauri\target\release\dump.exe" "$env:LOCALAPPDATA\Dump\dump.exe" -Force
```

Sem assinatura de código, o SmartScreen pode pedir confirmação na primeira execução
(“Mais informações” → “Executar assim mesmo”). O WhatsApp direto em outro PC pede uma vez o
`scripts/setup-whatsapp-cdp.ps1`.

### Detalhes específicos do Windows / WhatsApp

- Para o envio direto funcionar, o WhatsApp Desktop (WebView2) precisa expor o DevTools na porta
  `9229`. Em outro PC, rode uma vez
  `powershell -ExecutionPolicy Bypass -File scripts/setup-whatsapp-cdp.ps1`
  (idempotente; pede UAC e grava a política do WebView2 em HKCU). O script também remove a
  configuração com `-Remove`. Manualmente, a chave é:
  - `Software\Policies\Microsoft\Edge\WebView2\AdditionalBrowserArguments` (em HKLM ou HKCU);
  - valores `WhatsApp.Root.exe` e `5319275A.WhatsAppDesktop_cv1g1gvanyjgm!App` =
    `--remote-debugging-port=9229 --remote-allow-origins=*`.
- Para depurar o próprio Dump via CDP, inicie-o com a variável de ambiente de processo
  `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS="--remote-debugging-port=9330 --remote-allow-origins=*"`.
- O WhatsApp Desktop precisa estar aberto e conectado para o envio direto.
- Hooks: no Claude Code, a instalação fica em `src-tauri/src/hooks_install.rs` (prévia, backup
  com data e mescla no `settings.json`); no OpenCode, copie `plugins/opencode/dump.ts` para
  `~/.config/opencode/plugins/`. O relay `dump-hook.exe` precisa ficar ao lado do `dump.exe` (ou
  no `PATH`) e conversa com o app pelo pipe `\\.\pipe\dump-hook`.

---

## Estrutura do projeto

```
src/                  Frontend TypeScript (ilha, views, integrações, cliente de IA)
  core/               state, layout, bridge, actions (parser + testes), github, recap, opencodeGo…
  island/             shell da ilha (island.ts), FSM, mascote (canvas), desktop (Mochi), drag
  island/views/       views extraídas de island.ts (github, music, recap, settings, whatsNew)
  integrations/       poller do GitHub (heatmap de contribuições e estatísticas)
  config/             pills padrão (OpenCode, Claude, Codex, Gemini, GitHub)
  assets/fonts/       Plus Jakarta Sans (variável, subset latin, empacotada)
  style.css           design system monocromático (tokens, dark + light)
src-tauri/            Backend Rust
  src/lib.rs          janelas, comandos Tauri, tray, atalho global, posição da ilha
  src/drag.rs         thread de arrasto (inércia, molas, rubber-band, persistência do offset)
  src/whatsapp.rs     cliente CDP do WhatsApp (busca de contato com foto + envio direto)
  src/cursor.rs       hit-test / click-through (Windows)
  src/hooks_api.rs    respostas de aprovação/pergunta e comandos do instalador de hooks
  src/hooks_install.rs  instalação dos hooks no settings.json do Claude Code
  src/secrets.rs      chaves de API no cofre do sistema operacional (keyring)
  src/chat.rs, src/speech.rs, src/kokoro.rs   chat, fala e voz local
  src/bin/dump-hook.rs  relay de hooks (stdin → pipe \\.\pipe\dump-hook)
plugins/opencode/     adaptador OpenCode (dump.ts → ~/.config/opencode/plugins/)
scripts/              setup-whatsapp-cdp.ps1 (porta 9229 do WhatsApp Desktop)
docs/                 Site de boas-vindas (GitHub Pages: https://jovemdupe.github.io/dump/)
index.html, mochi.html, overlay.html   páginas das janelas
```

---

## Inspiração e créditos

Inspirado no [Coucou](https://github.com/louis-cfm/coucou) (notch companion) e na pesquisa de
design/IA em projetos como `fly-island`, `Halaska-Studio/ui` e guias de UI/UX para produtos de IA.
Feito em colaboração com a comunidade.

## Apoie o projeto

Se o Dump te ajudar no dia a dia e você quiser dar uma força, qualquer valor por PIX é bem-vindo. O projeto não tem plano pago nem anúncio.

<p align="center">
  <img src="docs/assets/pix-qr.png" width="240" alt="QR code PIX para apoiar o Dump">
</p>

Chave (e-mail): `daniel.dutra.peres@gmail.com`

No app do banco, escolha Pix e aponte a câmera para o QR, ou use o código Pix copia e cola na [página do projeto](https://jovemdupe.github.io/dump/#apoie). O valor fica em aberto.

## Licença

Código sob licença [MIT](LICENSE). Assets e marcas pertencem aos seus respectivos donos.
