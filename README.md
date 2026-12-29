# Dump

Uma pequena ilha companheira que vive no topo da tela e acompanha seus agentes de IA e
integrações — com um mascote de dois olhos que reage ao que está acontecendo.

> **Projeto colaborativo.** O Dump está sendo construído em colaboração com os inscritos e
> seguidores do canal. **A base atual está pronta e funcional** — é daqui que partimos.
> Os próximos passos serão definidos junto com a comunidade, a partir dos comentários e
> sugestões de quem está acompanhando o vídeo. Este README é um documento vivo e será
> atualizado a cada rodada.

---

## Estado atual — base pronta

### Ilha e experiência
- **Ilha no topo do monitor** (Tauri 2 — Rust + HTML/CSS/TS), com estados
  `oculta → compacta → expandida → saudação`, auto-recolhimento por inatividade,
  abrir ao pairar e alertas que fixam a ilha na tela.
- **Visual monocromático redesenhado** ("menos é mais"): tipografia Plus Jakarta Sans
  empacotada no app (funciona offline), superfícies escuras com hairlines suaves,
  botões em pílula com seta, micro-labels em caixa alta, sombra curtinha e **sem
  contorno de 1 px** separando a ilha do fundo. Modo claro automático
  (`prefers-color-scheme`) e suporte a movimento reduzido.
- **Arrasto horizontal com animação de fluido pastoso**: a ilha fica presa na borda
  superior e pode ser arrastada de um lado ao outro do monitor.
  - Ao **pressionar**, ela dá uma leve achatada em volta do ponto onde o cursor segurou
    (o ponto fica fixo, não escorrega).
  - Ao **arrastar**, estica, afina e cisalha para trás como gelatina, com inércia;
    nas bordas há efeito elástico (rubber-band).
  - Ao **soltar**, chicoteia e balança até assentar; ímã suave puxa para o centro.
  - **Duplo clique** no handle recentraliza. Funciona também no modo compacto (pill
    inteiro é arrastável; clique simples continua expandindo).
  - A posição é **persistida** entre reinícios (`%APPDATA%\dev.dump.app\island-offset.txt`).
- **Click-through**: thread nativa acompanha o cursor e só captura cliques quando o
  ponteiro está sobre a ilha; quando oculta, vira uma faixa invisível de 6 px no topo.

### Chat e ações
- **Card de prompt redesenhado**: um único composer (campo + captura de tela + Guia +
  botão circular de enviar), chips de anexo removíveis, rodapé discreto com
  `● OpenCode local`, sessão, "Nova conversa" e seletor de modelo fantasma.
  Alertas, estado vazio curto e scrollbar fina sem trilho nem setas.
- **OpenCode** (instalado no PC, sem chave de API) e **OpenCode Go (API)** como
  provedores principais de chat; escolha automática de modelo por dificuldade do pedido
  ou modelo fixado manualmente.
- **Modo Guia**: aponta na tela onde clicar (sem clicar em nada).
- **Captura de tela** anexável ao próximo pedido.
- **Ações pelo chat** (sempre com card de confirmação antes de qualquer envio):
  - **WhatsApp direto**: frases como "manda um oi pro @fulano", "manda um eu te amo pra
    @maria" ou "envia um oi pro +55 21 99999-0000" viram uma confirmação no card.
    Antes de confirmar, o Dump **procura o contato no WhatsApp e mostra quem é** (foto,
    nome, apelido e telefone). Se achar mais de um parecido, pergunta "Qual desses é o
    contato?" com a lista de candidatos (com foto ou inicial). Se não achar, avisa. Ao
    confirmar, envia em segundo plano pelo próprio WhatsApp Desktop (via CDP, sem abrir
    janela nem tirar o foco) e confirma no chat com o comprovante.
  - **Gmail** (abre o e-mail pré-preenchido) e **Google Calendar** (abre o evento
    pré-preenchido) — nada é enviado/salvo sem confirmação.
- **Upload de arquivos** por arrastar e soltar, com progresso e envio para o prompt.
- **Mochi no desktop**: dá para arrastar o mascote para fora da ilha.
- **Hooks** para Claude Code / OpenCode (aprovações, planos e perguntas na ilha, com
  fila e timeout), bandeja do sistema e atalho global.

### Integrações e personalização
- Pills nativas para **OpenCode, Claude, Codex, Gemini** e **GitHub** (heatmap de
  contribuições), além do status do WhatsApp.
- **Configurações**: volume, auto-close, ausência, abrir ao pairar, monitor,
  atualizações (repo GitHub) e chaves de API no keychain do sistema.

---

## Próximos passos (aberto — definido com a comunidade)

A direção das próximas rodadas será decidida a partir dos comentários do vídeo e das
sugestões dos inscritos/seguidores. Pontos já mapeados tecnicamente:

- [x] **Instalador** (NSIS): `npm run tauri build -- --bundles nsis`. Falta assinatura
      de código para evitar o aviso do SmartScreen.
- [ ] **Início automático com o Windows** e atalho no instalador.
- [x] **Versão e "Novidades"**: versão 0.2.1 com fonte única no `package.json`
      (`__APP_VERSION__` injetado pelo Vite) e lista de destaques atualizada.
- [x] **Testes automatizados** do parser de comandos e da geometria/layout
      (`npm test`, Vitest) + CI no GitHub Actions (build, testes de frontend e de Rust).
- [x] **Portabilidade da porta 9229 do WhatsApp**: `scripts/setup-whatsapp-cdp.ps1`
      (idempotente, se eleva sozinho, com `-Remove`).
- [ ] **Polimento do modo claro**: os olhos do mascote quase somem em fundo claro.
- [ ] **Auto-update**: o fluxo existe no card de atualização; falta o repositório
      padrão (`updateRepo`) e a assinatura das releases.
- [ ] **Mais ideias da comunidade** — comente no vídeo o que você quer ver no Dump.

---

## Como rodar e desenvolver

Requisitos: Node 20+, toolchain Rust, Visual Studio Build Tools (Windows) ou Xcode
(macOS). No Windows, use `npm.cmd` (o PowerShell bloqueia `npm.ps1` por padrão).

```sh
# Só o frontend (previews no navegador)
npm.cmd run dev
# http://localhost:1420/#overview  #compact  #prompt  #promptChat  #confirm
# #approval  #question  #plan  #recap  #github  #quick  #settings  #update
# #whatsNew  #empty  (padrão = vazio expandido)

# Testes do frontend (parser de comandos, geometria/layout)
npm.cmd test

# App completo em desenvolvimento
npm.cmd run tauri dev

# Build de release (frontend embutido no exe)
npm.cmd run tauri build -- --no-bundle
# gera src-tauri/target/release/dump.exe
# instalador NSIS: npm.cmd run tauri build -- --bundles nsis
```

> **Importante:** para gerar o executável de produção use sempre
> `npm.cmd run tauri build -- --no-bundle`. Um `cargo build --release` direto dentro de
> `src-tauri` compila o binário apontando para o servidor de desenvolvimento
> (`http://localhost:1420`) em vez de embutir o `dist/`.

### Instalação por linha de comando
```powershell
# instalador NSIS em modo silencioso
Start-Process -FilePath "src-tauri\target\release\bundle\nsis\Dump_0.2.1_x64-setup.exe" -ArgumentList "/S" -Wait

# ou portátil, sem instalar: o exe é autocontido
Copy-Item "src-tauri\target\release\dump.exe" "$env:LOCALAPPDATA\Dump\dump.exe" -Force
```
Sem assinatura de código, o SmartScreen pode pedir confirmação na primeira execução
("Mais informações" → "Executar assim mesmo"). O WhatsApp direto em outro PC pede uma vez
o `scripts/setup-whatsapp-cdp.ps1`.

### Detalhes específicos do Windows / WhatsApp
- Para o envio direto funcionar, o WhatsApp Desktop (WebView2) precisa expor o
  DevTools na porta `9229`. Em outro PC, rode uma vez
  `powershell -ExecutionPolicy Bypass -File scripts/setup-whatsapp-cdp.ps1`
  (idempotente; pede UAC e grava a política do WebView2 em HKCU). O script também
  remove a configuração com `-Remove`. Manualmente, a chave é:
  - `Software\Policies\Microsoft\Edge\WebView2\AdditionalBrowserArguments`
    (em HKLM ou HKCU);
  - valores `WhatsApp.Root.exe` e `5319275A.WhatsAppDesktop_cv1g1gvanyjgm!App` =
    `--remote-debugging-port=9229 --remote-allow-origins=*`.
- Para depurar o próprio Dump via CDP, inicie-o com a variável de ambiente de processo
  `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS="--remote-debugging-port=9330 --remote-allow-origins=*"`.
- O WhatsApp Desktop precisa estar aberto e conectado para o envio direto.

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
  src/hooks.rs        servidor de hooks (Claude Code / OpenCode)
  src/bin/dump-hook.rs  relay de hooks
plugins/opencode/     adaptador OpenCode
index.html, mochi.html, overlay.html   páginas das janelas
```

## Inspiração e créditos

Inspirado no [Coucou](https://github.com/louis-cfm/coucou) (notch companion) e na
pesquisa de design/IA em projetos como `fly-island`, `Halaska-Studio/ui` e guias de
UI/UX para produtos de IA. Feito em colaboração com a comunidade.

## Licença

Código: MIT. Assets e marcas pertencem aos seus respectivos donos.
