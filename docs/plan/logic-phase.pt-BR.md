# Koda — plano da fase de lógica (spec completa + implementação em loop)

## 1. Contexto

O repositório `ryan-mf-eloy/koda` já tem a **UI 100% pronta** (Electron 45 + React 19 + TS 6 + Vite 8 +
Tailwind 4 + Zustand, pnpm, i18n en/pt-BR, ~1.500 arquivos) rodando sobre **dados mock**:

- `src/main/index.ts` só cria a janela; `src/preload` expõe apenas `platform`.
- `src/renderer/src/services/types.ts` (`KodaServices`) é a **única porta de dados**, hoje só leitura,
  servida por `services/mock.ts` a partir de `mocks/`. As mutações vivem em 32 stores Zustand
  das features (`features/*/store`), e a "vida" dos agentes vem de `app/activity/ActivitySimulator`.
- `domain/*.ts` (~1.460 linhas) já define o vocabulário: `Agent`, `Skill`, `Routine`, `MemoryEntry`,
  `KnowledgeItem`, `Artifact`, `Conversation`/`Message`/`MessageBlock` (22 tipos de bloco: decision,
  form, work, worker, plan, diff, artifact…), `Task`/`TaskWorkflow`, `Automation`, `InboxItem`,
  `Provider`/`Model`/`UsageWindow`, `Integration`/`IntegrationAccount`/`McpServer`, `Repo`/`Worktree`/
  `PullRequest`/`Pipeline`/`Issue`/`GitProfile`, `ContextUsage`, `UsageReport`, `StatusSnapshot`, `Host`.
- `docs/spec/01..15` descreve **telas**; não existe spec de lógica. ADR 0001 já fixou Electron,
  "renderer também é web app", e `services/` como costura.

**Objetivo:** escrever a spec completa de lógica e implementá-la da base às pontas, em marcos
consolidados (spec → implementação paralela → testes → revisão → adversarial → correção → commit),
sem reescrever telas: troca-se a implementação de `services` e religam-se as stores.

**Decisões do usuário (confirmadas):** local-first sem backend/login · acesso remoto direto (LAN/
Tailscale/túnel) + relay self-hosted opcional com E2E · assinaturas via CLIs oficiais · testes com
fakes determinísticos + chaves reais pedidas por formulário seguro só para smoke tests opcionais.

## 2. O que a pesquisa mostrou (referências → o que o Koda adota)

| Fonte                                                                    | Padrões que adotamos                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **OpenBot** (Electron, SQLite como _event log_ + projeções, local-first) | Log de eventos por sessão com projeções de leitura; filas FIFO à prova de crash (`resumePendingRuns`) com motivos de espera (`task-limit`, `usage-limit`, `agent-busy`); auto-compactação a 80% da janela **reportada** pelo modelo; modelo de fallback com nota no chat; canal com líder + ferramentas `assign/transfer/reply/result/cancel` e limites; skills = pastas `SKILL.md` versionadas; rotinas com _check script_ (pula a chamada ao modelo) e `[[no-update]]`; webhooks com HMAC + dedup; MCP guardado no banco e injetado por sessão; segredos com `safeStorage`, só o _status_ cruza o IPC; `request_api_key`; pareamento remoto por QR. |
| **Orca** (Electron 45, MIT)                                              | 1 sessão = 1 agente CLI em 1 worktree; estados working/needs-you/done/failed/idle; Enter enfileira, ⌘↵ redireciona o turno; fork a partir de uma resposta; `/compact` `/clear`; hibernação/retomada; **barra inferior**: chips de uso por provedor (janelas 5h/diária/semanal, tempo até reset, aviso >80%, compacto vs detalhado, % usado/restante, `+N`), gerenciador de recursos (CPU/memória/sessões), keep-awake; multi-conta por CLI; PR/checks/logs/"Fix broken checks"/comentários inline devolvidos ao agente; automações com _precheck_; segredos injetados no env do processo filho; confiança por pasta.                                  |
| **Grok Bot** (fechado, cloud)                                            | Cartões de aprovação Allow once / Always allow (vira regra) / Deny com expiração; regras em linguagem natural "permitir/perguntar"; cofre _write-only_ + Secure Form (valor nunca entra no transcript); "Take over → I'm done"; memória por agente + fatos do usuário compartilhados; gatilhos (agenda, Slack, GitHub, Linear, e-mail, webhook, "observar página"); limites de execuções/hora; notificação escalonada desktop → celular.                                                                                                                                                                                                              |

Fatos técnicos verificados (dez/2026) que moldam a stack: AI SDK 7 (ESM, `reasoning` unificado, uso com
tokens de cache/raciocínio, **sem cálculo de custo**); `models.dev/api.json` (~10k modelos com preço,
limites, modalidades e `reasoning_options`); MCP spec 2026-07-28 com SDK v2 (`@modelcontextprotocol/
client`), OAuth 2.1 + CIMD (DCR legado); ACP (`@agentclientprotocol/sdk`) falado por Codex, Grok Build,
Copilot, Cursor, OpenCode etc.; `safeStorage` síncrono removido no Electron 46 (usar assíncrono);
`oRPC` com adaptador MessagePort; nut.js oficial saiu do npm público.

**Termos de uso (restrição de projeto):** Claude por assinatura só dirigindo o binário oficial `claude`
do usuário (o Koda nunca lê/guarda tokens nem faz OAuth da Anthropic); ChatGPT via `codex app-server`
(login do próprio CLI); Copilot via SDK oficial (device flow); Grok Build via ACP; **Gemini só por chave
de API** (os termos do CLI proíbem acesso de terceiros). Isso vira ADR e é revalidado no marco M7.

## 3. Arquitetura-alvo

### 3.1 Processos

```
Renderer (UI, sandbox)  ──MessagePort/oRPC──┐
PWA remota (mesma UI)   ──WebSocket+E2E─────┤→  Koda Core (utilityProcess, Node ESM, sem Electron)
                                            │     db · engine · scheduler · mcp · git · pty · remote
Main (supervisor fino): janelas, tray, menu,│   ├─ worker "embedder" (onnx/parsers pesados)
 safeStorage, updater, deep links, permissões│   └─ filhos: servidores MCP stdio, CLIs (ACP), git, shells
```

- **Main** não tem regra de negócio: cria janelas, entrega a porta do Core ao renderer, faz a ponte de
  `safeStorage`/diálogos/notificações/`powerSaveBlocker`, mantém tray e o app vivo com a janela fechada.
- **Koda Core** é um pacote Node puro (`src/core`), testável com Vitest sem Electron, e executável
  _headless_ (`koda-core`) — o mesmo binário serve `dev:web` com dados reais, o acesso remoto e os
  "hosts" (outra máquina rodando o Core).
- **Execução em background:** runs vivem no Core; recarregar/fechar o renderer não os afeta. Ao
  reconectar, o renderer pede `sessions.events({ after: seq })` e reconstrói o estado.

### 3.2 Estrutura de código (acréscimos; a UI fica onde está)

```
src/contracts/        tipos de domínio + schemas Zod + contrato RPC (queries/commands/streams/eventos)
                      (domain/ migra para cá; src/renderer/src/domain vira re-export para não tocar a UI)
src/core/
  kernel/             config, logger, clock, ids, event-bus, errors, result, paths
  db/                 driver SQLite, schema Drizzle, migrações, FTS5, vetores, repositórios
  secrets/            cofre (porta) + adaptadores (safeStorage via main, arquivo cifrado em headless)
  providers/          catálogo de modelos, adaptadores AI SDK, capacidades, preços, teste de conexão
  runtimes/           native (loop próprio) · acp · claude-cli · codex · copilot  → mesma interface
  engine/             sessões, runs, fila, loop, compactação, montagem de contexto, aprovações
  tools/              registro + ferramentas nativas (fs, shell, web, ui, memória, tarefas, delegação…)
  guardrails/         política de permissão, regras, sandbox, orçamentos, redator de segredos
  memory/ knowledge/ skills/ artifacts/ uploads/
  mcp/ integrations/  cliente MCP, OAuth, registro, conectores, contas
  work/               tarefas, workflow, automações, rotinas, scheduler, webhooks
  code/               git, worktrees, forges (GitHub/GitLab), terminais, portas
  usage/              ledger de tokens/custo, relatórios, orçamentos, janelas de uso
  computer/           browser-use (Playwright/CDP) e desktop-use
  remote/             servidor WS, pareamento, E2E, relay client
  search/ inbox/ notifications/ settings/ status/
  api/                roteador oRPC que expõe o contrato
src/main/             supervisor Electron (bootstrap, core-host, bridges, tray, updater, segurança)
src/preload/          entrega a MessagePort + API mínima tipada
src/renderer/src/services/   ipc.ts (real) · mock.ts (mantido) · cache/invalidacão · streams
packages/relay/       relay cego self-hosted (opcional, M10)
```

Regras de fronteira (ESLint boundaries estendido): `contracts` não importa nada; `core/*` só importa
`contracts` e `core/kernel`+portas declaradas; módulos do core conversam por **portas** (interfaces em
`<módulo>/ports.ts`) e pelo event-bus, nunca por import cruzado de implementação; `core` jamais importa
`electron`; renderer jamais importa `core`.

### 3.3 Stack escolhida (versões fixadas no M0)

| Área                     | Escolha                                                                                                                                    | Observação                                                                                  |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------- |
| Linguagem/runtime        | TypeScript estrito, ESM em todo o Core, Node ≥22 (Electron 45 → Node 24)                                                                   | Reavaliar TS 7 no M0                                                                        |
| RPC tipado               | **oRPC** sobre MessagePort (desktop) e WebSocket (remoto), schemas Zod 4                                                                   | Encapsulado em `contracts` para ser trocável                                                |
| Banco                    | SQLite WAL, um único escritor (Core) · **Drizzle** + migrações SQL versionadas · FTS5 · `sqlite-vec`                                       | Driver atrás de `SqliteDriver`: `better-sqlite3` × `node:sqlite` decidido por _spike_ no M0 |
| LLM (BYOK)               | **Vercel AI SDK 7** + pacotes de provedor (Anthropic, OpenAI, Google, xAI, Mistral, Groq, DeepSeek, OpenRouter, Ollama, OpenAI-compatible) | Custo calculado por nós                                                                     |
| Catálogo de modelos      | Snapshot do **models.dev** embutido + refresh em background + overrides locais                                                             | Fonte de capacidades/preços/esforços                                                        |
| Agentes CLI / assinatura | **ACP** (`@agentclientprotocol/sdk`) + adaptadores específicos: `claude` (stream-json do binário oficial), `codex app-server`, Copilot SDK | Nunca tocar tokens dos CLIs                                                                 |
| MCP                      | `@modelcontextprotocol/client` v2 (stdio + Streamable HTTP), OAuth 2.1 PKCE com CIMD → DCR fallback, loopback redirect                     | MCP Apps/elicitation → blocos de chat                                                       |
| Segredos                 | `safeStorage` **assíncrono** no main; texto cifrado no SQLite; nunca no renderer                                                           | Headless: chave mestra por passphrase/env                                                   |
| Agendamento/fila         | `croner` + fila durável própria em SQLite (status, lease, heartbeat)                                                                       |                                                                                             |
| Git/forges               | git do sistema (`execFile`), `octokit` + device flow, `@gitbeaker/rest`; reuso de `gh`/`glab` quando logados                               |                                                                                             |
| Terminal                 | `node-pty` (pré-build), xterm.js já presente na UI                                                                                         |                                                                                             |
| Sandbox de comandos      | `@anthropic-ai/sandbox-runtime` no macOS/Linux; Windows = aprovação + escopo de diretório (srt alfa opcional)                              | Declarado na UI como "não é fronteira de segurança" onde não houver                         |
| Ingestão de documentos   | tudo → Markdown: `unpdf`, `mammoth`, `officeparser`, `defuddle`+`turndown`                                                                 | Chunking por estrutura (400–800 tokens, 10–15% overlap)                                     |
| Embeddings               | provedor configurado **ou** modelo local (`@huggingface/transformers`, baixado sob demanda) em worker                                      | Busca híbrida FTS5 + vetor com RRF                                                          |
| Computer use             | Browser: Playwright/CDP com perfil dedicado · Desktop: `desktopCapturer` + driver de input atrás de interface                              | Ferramenta nativa do provedor quando o modelo suporta                                       |
| Remoto                   | Servidor HTTP/WS no Core servindo a PWA; QR com URL + token único + chave X25519; cifra de aplicação (`@noble/ciphers`)                    | Relay cego opcional                                                                         |
| Empacotamento            | electron-builder + electron-updater (GitHub Releases), `@electron/fuses`, notarização/assinatura                                           | Telemetria/crash **opt-in**, sem conteúdo                                                   |

## 4. Spec completa — entregue em `docs/spec/logic/` (inglês, padrão do repo)

Cada arquivo segue o mesmo molde: **propósito · modelo de dados (tabelas) · contrato (queries, commands,
streams, eventos) · máquinas de estado · regras e limites · erros · segurança · performance · critérios
de aceite testáveis · mapeamento para telas/stores existentes**. Decisões estruturais viram ADRs
(`docs/adr/0002…`). Conteúdo decidido de cada documento:

**L00 Overview & glossary** — princípios (local-first, event-sourced, provider-agnostic, "needs you"
como estado central), topologia, convenções de ID (ULID), tempo (UTC + fuso do usuário), versionamento
do contrato.

**L01 Core, processos e IPC** — ciclo de vida (boot, migração, recuperação, shutdown gracioso), contrato
oRPC, _streams_ com cursor (`after: seq`) e _backpressure_, tópicos de invalidação
(`agents`, `conversation:<id>`, `tasks`…), erros tipados (`KodaError{code, retryable, userMessage}`),
versão de contrato entre renderer/remoto e Core.

**L02 Armazenamento** — diretórios (`userData/koda.db`, `blobs/` endereçado por conteúdo,
`~/Koda/agents/<slug>/` saída, `skills/`, `worktrees/`, `logs/`), schema completo, migrações
forward-only com backup automático antes de migrar, FTS5 e tabelas vetoriais, política de retenção,
exportar/importar workspace (zip sem segredos), "apagar tudo", integridade (`PRAGMA quick_check`).

**L03 Segredos e segurança** — cofre; referência `secret://id` em vez de valor; mascaramento; "revelar"
exige comando explícito e só no desktop local; Secure Form (valor vai direto ao cofre/ferramenta, nunca
ao transcript); redator de segredos em logs/eventos; endurecimento Electron (sandbox, contextIsolation,
CSP estrita, bloqueio de navegação, `setPermissionRequestHandler`, fuses); artefatos HTML em iframe
sandbox sem acesso ao app; busca de prévia de links pelo Core com guarda SSRF; validação Zod de toda
entrada IPC; confiança por pasta de projeto; trilha de auditoria.

**L04 Provedores e modelos** — tipos de conexão: `api-key`, `cli`/assinatura, `local` (descoberta
Ollama/LM Studio), `custom` (OpenAI-compatible). Teste de conexão real, sincronização de modelos,
múltiplas credenciais por provedor. **Capacidades por modelo** (`ModelProfile`): modalidades de
entrada/saída, tools, saída estruturada, janela e máx. de saída, cache de prompt, computer use,
**lista de níveis de esforço daquele modelo** (ex.: `none|low|medium|high|xhigh|max`, orçamento de
thinking, ou nenhum) + mapeamento para o parâmetro nativo. A UI (`EffortSlider`, `ModelSelect`,
composer) passa a renderizar a partir do perfil; valor salvo que o modelo novo não suporta é
arredondado para o nível mais próximo com aviso. Preços com _snapshot_ no momento da chamada.
Fallback de modelo (limite de uso, rate limit, cobrança, auth, timeout) com nota no chat; retry com
backoff + jitter; respeito a `retry-after`; janelas de uso de assinatura (`UsageWindow`).

**L05 Runtimes de agente** — interface única `AgentRuntime { start, send, steer, interrupt, resume,
compact, dispose }` emitindo `SessionEvent` normalizado. (a) **native**: nosso loop sobre AI SDK;
(b) **acp**: qualquer agente ACP; (c) **claude-cli**, **codex**, **copilot**. Detecção de CLIs
instalados, sonda de autenticação por sessão real (instalado ≠ logado), mapeamento de modos de
permissão, modelos/esforços expostos pelo próprio CLI, multi-conta por diretório de config isolado.

**L06 Sessões, runs e fila** — entidades `conversation` → `session` → `run` → `step`; log
`session_events` append-only (seq monotônico) + projeção `messages`. Estados do run: `queued → running
→ (waiting_approval | waiting_input) → running → completed | failed | cancelled | interrupted`;
`paused` (pelo usuário) e `held` com motivo (`task-limit`, `usage-limit`, `agent-busy`, `budget`,
`offline`). Operações: enviar (enfileira), **steer** (redireciona o turno), parar, pausar/retomar,
concluir/arquivar/reabrir, **fork** a partir de uma mensagem, rebobinar (checkpoint git em sessões de
código), tentar de novo, trocar modelo/provedor no meio (resumo de handoff). Recuperação de crash: runs
`running` viram `interrupted` no boot, chamadas de ferramenta órfãs recebem resultado sintético, política
de retomada automática configurável. Concorrência: limite global, por provedor e por agente
(`taskLimit`). Streaming coalescido (lotes por frame) para a UI.

**L07 Montagem de contexto e compactação** — ordem estável (favorece cache de prompt): sistema Koda →
instruções do agente → índice de skills (só descrições) → memória fixada → definições de ferramentas
(MCP _adiado_: carrega sob demanda via busca de ferramentas) → histórico → trechos de conhecimento.
Contabilidade real de tokens por categoria alimentando `ContextUsage` (contagem do provedor quando
existe, estimativa calibrada caso contrário). **Compactação faz sentido e fica**: a janela é finita em
qualquer provedor. Estratégia em camadas: (1) nativa do provedor quando houver (compaction/context
editing da Anthropic, `context_management` da OpenAI); (2) poda de resultados de ferramenta antigos;
(3) resumir-e-continuar próprio (resumo estruturado + cauda recente + reinjeção de itens fixados),
disparo `auto` (reserva `bufferTokens`), fração fixa ou `off`, e manual (`/compact`, "Compact now").
Runtimes CLI compactam sozinhos — só repassamos o comando e exibimos o uso que eles reportam. O
transcript completo permanece no banco (compactação nunca apaga histórico visível).

**L08 Ferramentas** — registro com esquema, classe de risco (`read | write | execute | network |
send | spend | delete | publish`) e origem. Nativas: arquivos (read/list/search/write/edit/delete com
escopo), shell (PTY, timeout, background), web fetch/search, `ask_user` (→ bloco `form`),
`request_decision` (→ `decision`), `update_plan` (→ `plan`), `render` de blocos ricos (cards, lista,
stats, tabela, gráfico, links, imagens, áudio), `remember`/`memory_search`, `knowledge_search`,
`load_skill`/`create_skill`/`revise_skill`, `create_artifact`, tarefas (`task_create/update/comment`),
delegação (`delegate`, `channel_*`), `request_secret`, rotinas, git/forge, browser/computer. Resultados
truncados com ponteiro para blob; saída de ferramenta marcada como não confiável.

**L09 Guardrails** — modos `plan | ask | auto-edit | full-access` × classe de risco → decisão
(`allow | ask | deny`); concessões por integração (`off/read/write` + "ask before acting"); flags do
agente (`canSendMessages`, `canSpendMoney`, `canDeleteFiles`, `canPublish`, `audience`); regras do
usuário "permitir sempre / perguntar" (por ferramenta + padrão de argumento; "perguntar" vence);
aprovação = evento `approval.requested` → bloco `decision` + item "needs you" na inbox, respostas
Allow once / Always allow / Deny, expiração para trabalho em background; escopo de diretórios
(`outputDir`, `restrictToOutputDir`, `extraDirs`, worktree); sandbox de processo; lista de egress;
limites de laço (passos, duração, repetição da mesma chamada), **orçamentos** (por run, agente/dia,
workspace/mês) com pausa `held:budget`; proteção contra injeção de prompt (conteúdo externo delimitado,
ações sensíveis após conteúdo não confiável sempre pedem confirmação); kill-switch global.

**L10 Agentes** — CRUD, rascunho/validação, duplicar, arquivar, templates, exportar/importar (pasta
com `agent.json` + skills), time inicial do onboarding, mascote/humor derivado de estado real
(substitui `ActivitySimulator`), atividade recente, estatísticas de 7 dias, armazenamento (uso por
categoria, limite, limpar cache).

**L11 Memória** — escopos `agent` e `workspace` (fatos do usuário compartilhados); tipos existentes
(`fact | preference | project | feedback`); escrita pelo agente via ferramenta (com bloco `memory` no
chat) e pelo usuário na tela; fixadas entram sempre no contexto, o resto por busca híbrida; dedupe e
consolidação periódica; proveniência (sessão/mensagem de origem); desligar memória por agente;
esquecer. **Banco relacional + FTS5 + vetores no mesmo SQLite** (sem serviço externo).

**L12 Skills** — padrão aberto Agent Skills (`SKILL.md` com frontmatter + arquivos), escopos built-in /
global / agente, divulgação progressiva, versionamento, importar/exportar zip, sincronização para os
diretórios que cada CLI lê (`.agents/skills`, `.claude/skills`), ferramentas requeridas por skill.

**L13 Base de conhecimento** — fontes: arquivo, link, pasta, repositório, fonte conectada (Drive,
Notion, Confluence, GitHub… via conector). Pipeline assíncrono com progresso (`indexing → indexed |
failed`), hash de conteúdo para reindexação incremental, sincronização diária, citação de fontes
(bloco `sources`), limites de tamanho, exclusão em cascata.

**L14 Uploads e artefatos** — blob store endereçado por conteúdo, detecção de MIME real, limites
(tamanho/quantidade), redução de imagens, adaptação por modelo (PDF/imagem nativos quando suportado,
senão extração de texto). Artefatos: arquivos na pasta de saída do agente rastreados no banco com
versões, origem (conversa/tarefa), conversores de prévia para os 9 `ArtifactType`, abrir no SO.

**L15 MCP** — gerenciador de servidores (stdio com comando explícito sem shell, env mínimo, versão
fixada, consentimento por servidor; HTTP com OAuth), saúde/reinício/backoff, namespacing de
ferramentas, carregamento adiado, recursos e prompts, elicitation → `form`, MCP Apps em iframe
sandbox, registro oficial para descoberta, escopo por agente/workspace/projeto, importação de configs
existentes (Claude/Codex/Cursor).

**L16 Integrações e contas** — catálogo declarativo (JSON versionado) onde cada integração é
**conector nativo** (GitHub/GitLab) ou **servidor MCP remoto + skills + texto** (Slack, Linear,
Notion, Gmail, Figma, Sentry…); fluxo de conexão: OAuth no navegador do sistema com loopback, device
flow, ou chave; **multi-conta** (cada conta = credencial + instância de cliente isoladas, uma padrão,
agentes permitidos por conta), expiração/renovação de token, escopos concedidos, atividade por conta,
desconectar com revogação.

**L17 Tarefas** — CRUD, chaves `KODA-n`, workflow configurável (estados, labels, regras/gatilhos),
atribuir a agente inicia run vinculado, execução paralela, subtarefas, histórico de eventos,
desenvolvimento (branch/worktree/PR/estágio), comentários, prioridade/prazo, visões e filtros.

**L18 Automações, rotinas e eventos** — gatilhos `schedule` (cron/presets + fuso, política para
execuções perdidas, sobreposição `skip|queue`), `event` (barramento interno e eventos de integrações
por polling com ETag/webhook), `webhook` (URL por automação, HMAC-SHA256, dedup de entrega,
filtros JSON Pointer, exige túnel/relay para chegar de fora). _Precheck_ opcional sem modelo; sessão
efêmera por execução com handoff; histórico (`AutomationRun`), destino (conversa/inbox/nenhum), limites
por hora, auto-pausa após falhas repetidas, "Run now"/teste. **Eventos**: barramento tipado + tabela
`events` (auditoria) que alimenta inbox, notificações do SO, atividade e gatilhos.

**L19 Canais e multi-agente** — líder roteia; `@menção` contorna o roteamento; ferramentas de canal;
workers como sub-runs com bloco `worker`; limites (atribuições automáticas por pedido, ativas por
canal, profundidade); Stop/Continue/Reassign/Cancel.

**L20 Código** — projetos (pasta confiável), worktrees (criar a partir de ref/issue, arquivos
compartilhados, scripts de setup/arquivo, limpeza), estado de source control, diffs, stage/commit/push
com `GitProfile` (autor, assinatura SSH/GPG, conta), PRs (criar, revisar, comentários inline →
enviados ao agente, responder threads, merge/auto-merge), checks/pipelines com logs e "consertar
checks", issues, terminais PTY persistentes, detecção de portas, hosts.

**L21 Uso, custo e relatórios** — ledger `usage_events` por chamada (entrada, saída, cache
leitura/escrita, raciocínio, modelo, provedor, agente, sessão, tarefa, projeto, preço aplicado, custo,
origem `api|subscription|local`). Relatórios são **consultas SQL sobre o ledger** (nunca contadores em
memória): totais, tendência vs. período anterior, séries, por provedor/modelo/agente/projeto, heatmap,
sessões, taxa de cache, orçamento e projeção. Assinaturas mostram janelas de uso e custo "equivalente
de API" rotulado como estimativa. Reconciliação: testes garantem que a soma do relatório = soma do
ledger.

**L22 Barra de status** — `StatusSnapshot` como _stream_ com dados reais: agentes rodando, "needs you",
tokens/custo de hoje, branch e CI do contexto ativo, terminais, portas, memória/CPU da árvore de
processos do app (`app.getAppMetrics` + filhos), hosts, sincronização, versão, chips de janelas de uso.
Atualização por evento + amostragem leve (1–5 s) só enquanto visível.

**L23 Computer use e browser** — browser-use primeiro (perfil compartilhado/por agente, cartão "take
over → I'm done", preenchimento por cofre); desktop-use com checagem de permissões do macOS
(Gravação de Tela, Acessibilidade), indicador sempre visível, atalho global de parada, aprovação por
classe de ação, escala de coordenadas, gravação da sessão como eventos.

**L24 Acesso remoto (entrada)** — controlar este Koda pelo celular/navegador: servidor no Core
desligado por padrão, só sob TLS e com autenticação em toda conexão (detalhes em §8); pareamento por QR; dispositivos com chave própria e revogação; mesma API e mesmo
modelo de permissão; aprovações e segredos têm política remota (revelar segredo nunca remoto); relay
cego opcional.

**L24b Máquinas remotas via SSH (saída)** — o usuário cadastra **hosts** (`Host.kind = 'ssh'`, já
previsto no domínio e na barra de status) e roda sessões, tarefas, automações e terminais neles.

- **Cadastro:** nome, endereço, porta, usuário, autenticação (ssh-agent, arquivo de chave com
  passphrase no cofre, ou senha no cofre), jump host/ProxyJump, leitura opcional de `~/.ssh/config`,
  diretório de trabalho padrão, limite de tarefas simultâneas, variáveis de ambiente. Teste de conexão
  real. **Verificação de host key** com confirmação de fingerprint no primeiro uso e bloqueio se mudar.
- **Dois modos de execução**, escolhidos por host: (1) **Core remoto** — o Koda instala/atualiza por
  SSH um `koda-core` headless de versão fixada e fala a mesma API por um canal SSH encaminhado; o run
  vive na máquina remota e **continua mesmo se o desktop desconectar ou fechar**, sincronizando o log de
  eventos na reconexão; (2) **sem agente** — o loop roda local e só as ferramentas (shell/PTY,
  arquivos via SFTP, git) executam pelo canal SSH; serve para máquinas onde não se pode instalar nada.
- **Alvo de execução** (`ExecutionTarget = local | host`) é um conceito de primeira classe: sessões,
  tarefas, automações, worktrees e terminais têm `hostId`; as ferramentas de arquivo/shell/git falam
  com uma porta `Workspace` e não sabem onde rodam. Projetos podem existir só no host (clonar lá).
- **Recursos:** encaminhamento de portas (abrir no desktop o servidor de dev do host), terminais
  remotos, CLIs de agente usando o login **do próprio host**, detecção de capacidades (SO, git, CLIs
  instalados), métricas (CPU/memória/disco) para a barra de status.
- **Resiliência:** keepalive, reconexão com backoff, estados `online | connecting | offline`, runs em
  modo sem agente entram em `held:offline` e retomam; em Core remoto seguem rodando.
- **Segurança:** chaves de provedor nunca são gravadas no host por padrão (enviadas por run, em
  memória; "guardar no host" é opção explícita); guardrails e aprovações valem igual e as aprovações
  chegam ao desktop/celular; sandbox e escopo de diretório aplicados no host; sem agent forwarding por
  padrão; trilha de auditoria por host.
- **Biblioteca:** `ssh2` (cliente SSH/SFTP em JS puro, sem depender do `ssh` do sistema no Windows).

**L25 Busca, inbox e notificações** — índice FTS de agentes/conversas/mensagens/tarefas/artefatos/
automações/comandos; inbox derivada de eventos; notificações do SO com supressão quando o usuário está
ativo e badge; preferências existentes.

**L26 Configurações, perfil e primeiro uso** — perfil local, preferências persistidas, onboarding
(tema → conectar provedor com teste real → time inicial → pronto), atalhos, idioma, privacidade/
telemetria opt-in, backup, atualização, login item, "sobre".

**L27 Performance** — orçamentos mensuráveis (interativo < 1,5 s; 60 fps no streaming; transcript de
10k mensagens fluido; Core ocioso ≈ 0% CPU), virtualização, paginação por cursor, coalescência de
deltas, statements preparados e índices, parsing pesado em worker, carregamento tardio de rotas.

**L28 Testes e qualidade** — pirâmide e _fixtures_ (ver §6). **L29 Releases** — empacotamento,
assinatura, atualização, matriz de CI.

**Ajustes de UI previstos** (pequenos, guiados pela lógica): esforço por modelo; estados reais de
sessão (pausado/retido/interrompido) e controles parar/retomar; tipo de conexão `cli`; diálogo de
aprovação "Always allow"; Secure Form; tela/aba de Acesso remoto e dispositivos; indicador de computer
use; erros e estados vazios reais; remoção do simulador de atividade.

## 5. Implementação em loop (marcos, da base às pontas)

Cada marco só fecha com `pnpm check` + e2e verdes, revisão e adversarial sem achados bloqueantes, e
commit/push no branch `claude/wizardly-archimedes-6qmdw3` (sem PR, salvo pedido).

| Marco                     | Entrega                                                                                                                                                                                                                                                                                                                                                                                             | Pontos-chave                                                                                                                                                                                                                                                                         |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **M0 Fundação**           | Spec L00–L29 + ADRs (incl. ADR de termos de uso por fornecedor, com citações e data); setup para agentes de IA; `src/contracts` com **principal** em todo RPC e paginação por cursor; esqueleto do Core em utilityProcess; oRPC ponta a ponta; SQLite + migrações; renderer em `app://` com CSP estrita e fuses; CI no branch de trabalho com matriz Linux/macOS/Windows e _smoke build_ empacotado | _Spikes_ com evidência registrada (link, versão fixada, teste passando, fallback): SQLite (better-sqlite3 × node:sqlite: FTS5, `sqlite-vec`, ABI, ASAR), oRPC/streams sobre utilityProcess (fallback: RPC tipado próprio), AI SDK 7 em ESM, node-pty, driver de input do desktop-use |
| **M1 Espinha**            | Kernel, cofre (chave de dados única), instância única, supervisão do Core; **Core mock em memória** que implementa o mesmo contrato + seleção de transporte `mock \| ipc \| ws`; agentes, conversas, sidebar, preferências, perfil, busca; padrão de mutação otimista/rollback; sequência global de mudanças por tópico                                                                             | Portão de saída: teste de contrato mock × real; tabela de migração das 32 stores preenchida                                                                                                                                                                                          |
| **M2 Provedores**         | Catálogo models.dev com regras de preço versionadas; conexão/teste real; perfis de capacidade e esforço por modelo; ledger de uso (com `purpose` e `estimated`); onboarding real                                                                                                                                                                                                                    | UI de esforço adaptada; BYOK funciona sozinho                                                                                                                                                                                                                                        |
| **M3 Motor**              | Runtime nativo; sessões/runs/fila; streaming com snapshots; ferramentas de arquivo/shell/web/UI sobre a porta `Workspace`; guardrails e aprovações; parar/steer/pausar/retomar/fork; recuperação de crash; humor real; **stream de status** e números de hoje reais                                                                                                                                 | Chat com provedor simulado e simulador restrito ao mock. A conversa com provedor real é o item M17, obrigatório no M11 (§14).                                                                                                                                                        |
| **M4 Contexto**           | Memória; skills; conhecimento (ingestão + busca híbrida); uploads; artefatos; compactação; `ContextUsage` real                                                                                                                                                                                                                                                                                      |                                                                                                                                                                                                                                                                                      |
| **M5 MCP e integrações**  | Gerenciador MCP; OAuth; registro; catálogo com caminho de autenticação por integração; multi-conta; concessões por agente                                                                                                                                                                                                                                                                           |                                                                                                                                                                                                                                                                                      |
| **M6 Código e CLIs**      | Git/worktrees/terminais/portas; GitHub/GitLab (PRs, checks, issues, comentários, ações de pipeline); sessões de código; runtimes ACP/Claude/Codex/Copilot atrás de _feature flag_ com aviso ao usuário e matriz de garantias                                                                                                                                                                        | SHAs de 64 caracteres suportados                                                                                                                                                                                                                                                     |
| **M7 Trabalho**           | Tarefas + workflow + paralelismo (agora com git/PR disponíveis); canais/delegação; automações/rotinas/scheduler/webhooks; eventos, inbox, notificações                                                                                                                                                                                                                                              |                                                                                                                                                                                                                                                                                      |
| **M8 Relatórios e barra** | Relatórios sobre o ledger; orçamentos; barra de status completa; janelas de uso com estado "desconhecido"                                                                                                                                                                                                                                                                                           | Teste de reconciliação por `purpose`                                                                                                                                                                                                                                                 |
| **M9 Computer use**       | Browser-use; desktop-use (rotulado experimental até validado em máquina real) com permissões e kill-switch                                                                                                                                                                                                                                                                                          |                                                                                                                                                                                                                                                                                      |
| **M10 Remoto**            | Entrada: servidor WS + PWA sob TLS, pareamento QR, dispositivos, relay. Saída: hosts SSH (cadastro, host key, modo sem agente e Core remoto, port forwarding, terminais, tarefas/automações com `hostId`)                                                                                                                                                                                           | `hostId` e `Workspace` já existem desde M1/M3; testado com servidor SSH em contêiner                                                                                                                                                                                                 |
| **M11 Release**           | Revisão de segurança final; perfil de performance; assinatura/notarização/atualização; e2e Electron completo; documentação e checklist manual                                                                                                                                                                                                                                                       |                                                                                                                                                                                                                                                                                      |

Regra transversal: **o build desktop nunca mostra número mock** — o que ainda não tem lógica aparece
como estado vazio/"em breve"; só o transporte `mock` usa fixtures.

### Orquestração multi-agente (por marco)

1. **Coordenação (eu):** reviso o L-doc do marco contra o que os marcos anteriores ensinaram, **congelo
   os contratos** (`src/contracts`) e divido o trabalho. Sou o único dono dos arquivos compartilhados
   (`package.json`, lockfile, índice de contratos, roteador, configs de lint/TS, numeração de migrações —
   IDs por timestamp) e das instalações de dependência. Mudança em contrato congelado = pedido escrito
   ao coordenador, nunca edição direta.
2. **Implementação:** 4–8 agentes **Opus 5.5, esforço medium**, **cada um em seu próprio git worktree e
   branch**, um por módulo, com: spec do módulo, portas que consome/expõe, critérios de aceite e
   obrigação de testes. Entram por **fila de merge serial**, com `pnpm check` verde a cada merge e um
   commit por módulo (histórico bissecável).
3. **Verificação:** `pnpm check`, e2e, execução real do fluxo do marco e matriz de CI verde.
4. **Revisão profunda:** agentes de revisão (correção, segurança, aderência à spec) sobre o diff.
5. **Adversarial:** agente **Fable 5.2, esforço low**, caçando lacunas, casos de borda, falhas de
   segurança e divergências spec × código. Achados → correção → nova rodada; **no máximo 3 rodadas por
   marco** — se ainda houver bloqueante, paro e trago a decisão para você.
6. **Consolidação:** spec/ADR atualizados, push, próximo marco.

O mesmo ciclo adversarial roda sobre a spec completa no fim do M0 (antes de qualquer código de
produto) e já rodou sobre este plano (§8).

### Setup do projeto para agentes de IA (M0)

- `AGENTS.md` na raiz (canônico: comandos, mapa de pastas, regras, definição de pronto) + `CLAUDE.md`
  que o importa; `AGENTS.md` aninhados em `src/core/`, `src/contracts/`, `src/renderer/` com as regras
  locais. `CONTRIBUTING.md` e `docs/architecture.md` atualizados para a fase de lógica.
- `.claude/`: `settings.json` (permissões de comandos do projeto), hook de início de sessão
  (`pnpm install`), skills do projeto (`add-core-module`, `add-tool`, `add-provider`, `db-migration`,
  `add-rpc-endpoint`, `wire-feature-store`), agentes (`implementer`, `reviewer`, `spec-auditor`).
- Qualidade: ESLint boundaries para `contracts`/`core`/`main`; `tsconfig.core.json` estrito
  (`noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`); proibição de `any`, de `electron` no
  Core e de segredos em logs (regra de lint); modelos de módulo (`index.ts` público, `ports.ts`,
  `*.test.ts` ao lado); ADRs numerados; convenção de commits.

## 6. Verificação

- **Unidade (Vitest, Node):** todo módulo do Core com relógio/IDs falsos e SQLite temporário.
- **Provedor falso determinístico:** `LanguageModel` roteirizado (texto, tool calls, erros, rate
  limit, uso) para testar loop, aprovações, compactação, fallback, custo — sem rede.
- **Fixtures:** servidor MCP de teste (stdio + HTTP com OAuth falso), repositórios git temporários,
  forge falsa (HTTP gravado), agente ACP falso, relógio controlado para o scheduler.
- **Contrato:** todo endpoint oRPC validado por schema nos dois lados; teste de compatibilidade
  mock × real para `KodaServices`.
- **Integração do Core:** cenários ponta a ponta headless (criar agente → conversar → ferramenta →
  aprovação → matar o processo no meio → reabrir → retomar; rotina agendada; tarefa paralela).
- **E2E (Playwright):** suíte web existente (mocks) continua; nova suíte Electron com Core real +
  provedor falso, incluindo "recarregar a janela durante um run".
- **Invariantes:** relatório = ledger; nenhum segredo em eventos/logs (teste de varredura); migrações
  sobem a partir de qualquer versão anterior.
- **Smoke real opcional:** com chave fornecida por formulário seguro, um teste barato por provedor.
- **CI:** matriz Linux/macOS/Windows para `check`, build e testes do Core; a11y e screenshots mantidos.

**Limites deste ambiente (declarados):** o contêiner é Linux — Seatbelt/Keychain/permissões de
computer use no macOS, DPAPI/sandbox no Windows, assinatura/notarização e OAuth de apps reais não podem
ser validados aqui. Ficam cobertos por testes com adaptadores falsos + matriz de CI + checklist manual
em `docs/testing/manual-checklist.md`, e são reportados como "não verificado em máquina real".

## 7. Arquivos críticos

- Reaproveitar: `src/renderer/src/domain/*` (migra para `src/contracts`), `services/types.ts`
  (`KodaServices` cresce com commands/streams), `services/use-resource.ts` (ganha cache/invalidação),
  `shared/agents/live-store.ts` (passa a ser alimentado por eventos reais), `shared/git-profiles`,
  `features/providers/lib/{catalog,models,connection}.ts`, `features/integrations/lib/{accounts,mcp}.ts`,
  `features/chat/lib/{context-usage,pending,attachments}.ts`, `mocks/*` (viram seed/fixtures).
- Modificar: `src/main/index.ts`, `src/preload/{index.ts,api.d.ts}`, `electron.vite.config.ts`,
  `eslint.config.js`, `tsconfig*.json`, `package.json`, `.github/workflows/ci.yml`, stores em
  `features/*/store`, `app/activity/*` (removido ao fim do M3), `docs/architecture.md`,
  `CONTRIBUTING.md`, `README.md`.
- Criar: `src/contracts/**`, `src/core/**`, `docs/spec/logic/L00..L29`, `docs/adr/0002+`, `AGENTS.md`,
  `CLAUDE.md`, `.claude/**`, `packages/relay/**`, `docs/testing/**`.

## 8. Revisão adversarial deste plano — achados incorporados

Um agente Fable 5.2 (esforço low) leu o plano contra o repositório e devolveu 35 achados
(7 bloqueantes). Todos viram requisitos obrigatórios da spec; os bloqueantes já estão refletidos nos
marcos e na orquestração acima. Decisões resultantes:

**Segurança e acesso**

- _Servidor local e remoto (L24, L01):_ todo RPC carrega um **principal** (`local-desktop |
device:<id> | host:<id> | webhook`) desde o M0. Servidor HTTP/WS: bind em loopback por padrão, token
  em toda conexão, lista de `Origin`/`Host` (anti DNS-rebinding), sem CORS, limite de tentativas no
  pareamento, escopos por dispositivo. **A PWA só é servida sob TLS** (certificados do Tailscale, túnel,
  ou autoassinado com fingerprint no QR); bind não-loopback em HTTP puro é recusado. A cifra ponta a
  ponta é declarada pelo que protege: o relay. Webhooks usam um _listener_ separado, com limite de
  corpo, janela anti-replay e segredo por automação no cofre.
- _Runtimes CLI × guardrails (L05, L09):_ matriz por runtime do que é mediado (permissão via ACP /
  _hook_ de permissão do CLI) e do que **não pode ser garantido**; orçamento vira encerramento forçado;
  a UI rotula garantias não aplicáveis e não oferece `full-access` onde nada é mediado.
- _Segredos (L03):_ uma chave de dados aleatória, embrulhada por `safeStorage` (desktop) ou KDF de
  passphrase (headless), aberta uma vez no boot; AEAD por segredo. Falha fechada se o backend do SO for
  texto puro. Fluxo de recuperação "segredos ilegíveis"; backup/restauração/troca de chave
  documentados; banco e blobs são texto puro em repouso (declarado). `McpServer.env` passa a guardar
  referências `secret://` (UI _write-only_). Processos filhos recebem env **limpo por lista de
  permissão**; ferramentas de arquivo têm lista de bloqueio (`userData`, `~/.ssh`, cofres, configs de
  CLIs) e checagem de realpath/symlink.
- _Injeção de prompt persistente (L09, L11, L12, L13):_ rastreio de contaminação por run — depois de
  conteúdo não confiável, escrever em memória, skills ou instruções pede aprovação e grava
  proveniência; memória de workspace escrita por agente sempre pergunta; importações (zip de
  skill/agente, configs MCP) passam por checagem de _path traversal_ e tela de revisão, com scripts e
  servidores **desativados até serem confiados**.
- _Exfiltração por conteúdo renderizado (L03):_ imagens remotas só via proxy do Core com lista de
  permissão ou clique para carregar; artefatos HTML e MCP Apps em origem opaca num protocolo próprio,
  CSP `default-src 'none'`, sem navegação/pop-ups.
- _MCP stdio (L15):_ versão fixada, hash das definições de ferramenta com novo consentimento se
  mudarem, env mínimo, sandbox opcional, indicadores de recurso e validação de audiência no OAuth.
- _Runs sem supervisão (L18, L09):_ gatilhos de webhook/evento/agenda/remoto rodam em modo limitado
  (nunca `full-access`; classes sensíveis sempre perguntam); aprovação expirada = **negar e reter o run
  com item na inbox**, nunca permitir; "Always allow" casa por argv analisado, não por substring;
  primeira resposta vence entre desktop e remoto.
- _OAuth de integrações sem backend (L16):_ tabela por integração com o caminho exato — DCR/CIMD no
  MCP remoto do fornecedor, cliente público PKCE, device flow, "traga seu app OAuth" (client id/secret
  do usuário) ou token pessoal — e o domínio do documento CIMD, a definir pelo dono. O que não
  tiver caminho viável sai do catálogo inicial em vez de ficar falso.

**Dados e estado**

- _Um único escritor (L01, L02):_ `requestSingleInstanceLock` + arquivo de trava exclusivo no diretório
  de dados; um segundo Core recusa iniciar ou conecta como cliente; dev/headless usam diretório próprio.
  Recusa abrir banco mais novo que o binário.
- _Supervisão e ciclo de vida (L01):_ reinício do Core com backoff e modo seguro em _crash loop_,
  nova porta entregue ao renderer com reassinatura; portão "há runs ativos" para sair/atualizar (a
  opção já existe em Configurações); política de `powerSaveBlocker`; várias janelas assinantes.
- _Máquina de estados do run (L06):_ tabela completa estado × evento → estado (e quem pode disparar);
  `interrupted` é retomável, não terminal; fila FIFO por conversa e concorrência N por agente
  (`taskLimit`); semântica de steer durante ferramenta/aprovação pendente, parar × pausar, runs de canal.
- _Recuperação sem repetir efeitos (L06):_ `tool.started` com chave de idempotência antes de executar;
  no boot, chamadas de classe `send/spend/delete/publish/execute` ficam "resultado desconhecido" e
  **pedem confirmação**, nunca repetem sozinhas; grupos de processo / Job Objects + tabela de pids para
  encerrar órfãos.
- _Log de eventos e streaming (L06):_ deltas de token só no stream; persistem-se _snapshots_ de bloco
  (a cada N ms ou no fechamento); `events({after})` devolve snapshot + deltas ao vivo; retenção,
  versionamento de payload e reconstrução de projeções definidos.
- _Reconexão de dados (L01):_ sequência global monotônica por tópico com "ressincronizar a partir de N
  ou refazer a consulta"; padrão único de mutação otimista/rollback/erro.
- _Contratos (M0):_ entidades de armazenamento separadas dos DTOs de tela (hoje `Agent` embute
  memória/conhecimento/skills/artefatos/rotinas e `messages()` devolve tudo); paginação por cursor;
  re-exports só de tipo para o Zod não entrar no bundle web; projeto Vitest `node` para Core/contracts.
- _Stores (M1):_ inventário real = **32 arquivos Zustand**; a spec traz a tabela de cada um
  (só-UI / preferência do dispositivo / dado do Core), marco-alvo e migração dos 5 que usam
  `localStorage`.
- _Agendador (L18):_ contrato ganha `tz`, política de perdidas `skip | run-once | catch-up(n)` e
  sobreposição; chave única `(automationId, scheduledAt)`; comportamento em horário de verão e salto de
  relógio; rotinas do agente e automações compartilham o motor mas têm regras próprias descritas.
- _SQLite sem travar streams (L02, L27):_ escritor na thread do Core com transações curtas; conexões
  somente-leitura em _workers_ para relatórios, busca e RAG; ingestão em lotes; orçamento de travamento
  medido em teste; versão/dimensão do modelo de embedding com reindexação.
- _Custo exato (L21):_ regras de preço versionadas com faixas (contexto longo, TTL de cache, taxas por
  ferramenta, imagem/áudio), preferência pelo custo informado pelo provedor, uso estimado marcado em
  streams abortados, e **toda** chamada registrada com `purpose` (chat, título, compactação, embedding,
  consolidação de memória, precheck, sub-agente).
- _Uso de assinatura (L04, L21, L22):_ por runtime, de onde vem cada número (evento do CLI, cabeçalhos
  de limite, preço do plano informado pelo usuário); sem fonte = **"desconhecido"** na barra e nos
  relatórios — nunca número inventado.
- _Ciclo de vida de arquivos (L14, L06):_ rebobinar usa refs-sombra (não toca branch/stash do
  usuário); artefatos editados/movidos fora do Koda são reconciliados; blobs com contagem de
  referência e coleta; cota de disco aplicada; exportação avisa que transcripts podem conter segredos
  colados.

**Escopo que a UI já promete e passa a ter dono**

- Voz (gravação, bloco `audio`, capacidade `audio`): transcrição/síntese pelo provedor quando houver,
  senão o botão fica oculto. Reações, responder-a, fixar, busca na conversa, lido/não lido → L06/L25.
  "Sair" e e-mail do usuário → perfil local (L26). `audience` e `canSpendMoney` → definidos em L09
  (quem pode falar com o agente no acesso remoto; ferramentas marcadas `spend`). "Explicar falha" de
  pipeline e `reviewerAgentId` → L20.
- Fontes externas nos tipos (Linear/Jira em tarefas e issues, Bitbucket, Dropbox/OneDrive/SharePoint/
  Confluence): a spec define, por fonte, conector nativo, via MCP, ou **oculto na UI** até existir.
- `StatusSnapshot.sync` é redefinido (sincronização com forges/fontes de conhecimento/hosts), já que
  não há nuvem.
- Texto gerado pelo Core (inbox, avisos, erros, notificações, seeds): o Core emite **código +
  parâmetros**, renderer e main traduzem; eventos persistem códigos, não frases.

**Processo**

- CI: gatilho no branch de trabalho (e `workflow_dispatch`) no M0; matriz verde é portão de marco.
- Itens não verificáveis no contêiner Linux, cada um com caminho de verificação: e2e Electron (xvfb +
  rebuild ABI), `safeStorage` real, ConPTY, sandbox do Windows, Seatbelt, permissões de computer use,
  download do navegador do Playwright no pacote, assinatura/notarização.
- A spec é escrita por inteiro no M0, como pedido, e **revisada no início de cada marco**.

## 9. Diretriz do dono (2026-12-11): corrigir sem cortar

- Tudo o que a revisão adversarial levantar é corrigido com a melhor solução de projeto, sem limitar
  o app nem remover funcionalidade. Restrição só vale quando é limite legal/de termos do fornecedor
  ou quando o usuário pode levantá-la conscientemente (opt-in com o risco declarado).
- O limite de três rodadas adversariais por marco deixa de existir: o ciclo revisão → correção
  continua até uma rodada não devolver achado bloqueante nem importante.
- As decisões ficam registradas em `docs/spec/logic/RECONCILIATION.md` (R58 em diante) e em ADRs
  quando forem estruturais.

## 10. Diretriz do dono (2026-12-11): fechar a spec até a revisão 06 e iniciar a implementação

- A revisão adversarial da spec termina, no máximo, na **revisão 06**. Até lá todos os pontos
  levantados são resolvidos e nenhuma rodada pode terminar com achado bloqueante em aberto.
- Sequência: correção da revisão 04 → passada de consistência → revisão 05 → correção → revisão 06 →
  correção. O que a revisão 06 ainda apontar é corrigido e **conferido ponto a ponto** por um
  verificador (o achado foi fechado? a correção criou contradição?), sem abrir uma nova rodada ampla.
- Para convergir sem cortar funcionalidade (§9 continua valendo): a partir da revisão 05 nenhuma
  capacidade nova é desenhada na spec; correções fecham o desenho existente. Onde uma área não
  estabilizar (hosts remotos é a candidata), simplifica-se o **mecanismo** — menos estados, um único
  dono, um único protocolo — mantendo a funcionalidade.
- Fechada a spec: o plano é consolidado (este documento + `RECONCILIATION.md` + índice de L00 §7),
  os contratos do M1 são congelados e a implementação começa com o time de agentes (Opus 5.5,
  esforço medium, um worktree por módulo, fila de merge serial, revisão e adversarial por marco),
  na ordem M1 → M11 do §5.
- Achados que só dependem de fato externo a verificar no marco dono (`m5-verify`, spike do M6,
  medidas do M4) não bloqueiam o início: ficam listados no marco, com o critério de verificação.

## 11. Encerramento da revisão da spec e início da implementação (2026-12-11)

**Resultado das seis revisões adversariais da spec**

| Revisão | Achados | Bloqueantes | Observação                                                  |
| ------- | ------- | ----------- | ----------------------------------------------------------- |
| 02      | 133     | 10          |                                                             |
| 03      | 52      | 8           |                                                             |
| 04      | 60      | 12          | funcionalidades restauradas (R58) reabriram superfície      |
| 05      | 39      | 3           | cobertura parcial                                           |
| 06      | 232     | 5           | doze fatias lidas por inteiro; primeira com cobertura total |

A revisão 06 foi a última (diretriz do dono, §10). Todos os 232 achados foram corrigidos na rodada 8
(sete editores, três passadas de consistência), conferidos ponto a ponto por doze verificadores
(`docs/plan/verification-06-*.md`: 211 fechados, 21 parciais, nenhum aberto), os parciais corrigidos
e reconferidos (`verification-06-recheck.md`: restaram dois, fechados pelo coordenador com a menor
mudança indicada pelo verificador). Decisões: R91–R98 em `docs/spec/logic/RECONCILIATION.md`.

**O que fica para verificar em cada marco** (marcadores definidos em L28; registro em
`docs/testing/verify-log.md`): fatos de fornecedor do M5 (`m5-verify`: OAuth/DCR/CIMD por
integração), do M6 (`m6-verify`: completude da lista de chaves do git, matriz de garantias dos CLIs),
do M8 (`m8-verify`: fontes de janelas de uso, preferências de WebRTC do navegador), do M10
(`m10-verify`: opções do OpenSSH do sistema, PTY sob o supervisor, `sandbox-exec`) e as medidas de
desempenho do M4.

**Decisões externas.** O dono define o domínio do documento de metadados OAuth.
O M5 avança com o domínio configurável e os demais caminhos de autenticação.
A publicação do documento depende da escolha do domínio. As contas de assinatura
de código e a chave minisign ficam com o dono para o M11.

**Implementação.** A partir daqui a spec só muda pela revisão de cada marco, com código e documento
no mesmo commit. O M1 segue `docs/plan/m1-work-breakdown.md`: congelamento de contratos pelo
coordenador (contratos compartilhados → contratos por módulo → roteador com stubs, migrações e
composição), depois oito pacotes de trabalho em worktrees próprios, fila de merge serial com
`pnpm check` verde a cada merge, revisão e adversarial sobre o diff, e o portão de saída (teste de
contrato mock × real, tabela das stores do M1, e2e, CI nas três plataformas). Verificado no fecho do
M0 em 2026-12-11: `pnpm check` (975 testes), `pnpm e2e` (140), `pnpm e2e:electron` (1), `pnpm build`.

## 12. M1 fechado (2026-12-11)

**O que o M1 entregou.** A espinha do Core (processo headless supervisionado pelo Electron, handover
de porta, reload, reinício, modo seguro, dreno no quit, progresso de boot por passo de migração);
segredos (cofre, Secure Form, redação, ambiente com lista de permissão, confiança de pasta,
auditoria); storage (jobs, blobs, backups, export/import, wipe, troca atômica no próximo boot e o
"Restaurar backup" no diálogo de falha de início); agentes (L10, com a mesma tabela de validação
§5.1 rodando no Core e no mock); configurações, perfil e primeiro uso; conversas, busca e o shell da
caixa de entrada; a camada de dados do renderer e o mock Core; a migração das stores das linhas 2, 4,
7, 8, 10, 20, 21, 24 e 32 da tabela L30 §5.9 (ratchet do `useResource` em 71, base inicial 95). A
passada de fechamento acrescentou `storage.busy`, `QUIT_REQUEST_CHANNEL`, strings para toda chave
que o Core emite (com teste que varre o código), `HOME` temporário no teste de contrato real, ids
reais nos comandos de agente e no "Chat" do editor, retomada do rascunho em `/agents/new` e um único
aviso de conflito.

**Revisão adversarial do código.** 55 achados: 1 bloqueador, 15 maiores, 39 menores
(`docs/plan/adversarial-m1-code-*.md`). 52 corrigidos e 3 parciais: spine #3 (progresso por passo,
mas sem repetição a cada 10 s dentro de um passo nem backup em worker), storage #7 (resta a janela
entre o wipe parar o storage e o guard) e storage #9 (os passos 2–4 de revogação não são refeitos
após um wipe interrompido).

**O que fica aberto e onde entra.** Leitor de leveldb para a importação legada
(`legacy.readUiSettings` devolve `null`; o pacote é uma dependência nova e o fechamento não podia
adicionar dependências), antes da primeira versão lógica publicada, M2 ou depois; workers de leitura (L02 AC 2) e, com eles, o backup
fora da thread do Core e a repetição de progresso de 10 s, M2+; a mudança de pasta do L26 AC 28, sem marco definido;
export/import de agentes (L10 ACs 18, 20, 32), M4; o caminho Windows de "Parar koda-core", com as pernas de Windows; a bandeja,
com o L25; `os.setLoginItem` no Linux, com o L29; e2e web contra um Core real; o script
`spec:coverage` e a auditoria AC→teste; as pernas de CI em macOS e Windows. O portão de saída
(`docs/plan/m1-work-breakdown.md` §5.1) tem cinco itens marcados e três abertos por esses motivos.

**Verificado** em 2026-12-11: `pnpm check` (266 arquivos, 1925 testes), `pnpm format:check`, `pnpm build`,
`pnpm test:contract` (20 passaram, 15 só no real), `pnpm test:contract:real` (34 passaram, 1
pulado), `pnpm e2e` (145 passaram), `pnpm e2e:electron` (3 passaram).

## 13. M2 fechado (2026-12-11)

**O que o M2 entregou.** Provedores de ponta a ponta no Core: catálogo models.dev com snapshot
versionado no repositório, regras de preço versionadas e substituições do usuário; perfis de
capacidade e de esforço por modelo (a escada de 7 níveis, arredondada por modelo); conexões,
credenciais (chave só no cofre, presa à origem da conexão), teste de conexão, sincronização de
modelos, descoberta e _pull_ locais (agora com `providers.cancelPull`); política de modelos
(`model_defaults`, papéis, fallback com consentimento de cruzamento, alcance e status do modelo do
agente); `provider-net` como única saída para fornecedores (lista de permissão, DNS fixado,
redirecionamento só na mesma origem, limites de tempo e de corpo, proxy corporativo, limitador
AIMD); ledger de uso com `purpose` e estimativa; onboarding real; UI de esforço adaptada; o mock
Core espelhando o Core real. A passada de fechamento fixou a regra do primeiro contato (o primeiro
_sync_ com a conexão conectada, uma vez por conexão: liga até 6 modelos de catálogo, nenhum no
OpenRouter, todos no local, e preenche `chat`/`coding` vazios; ligar um modelo ou um teste que passa
só preenchem o que está vazio, sem contar como primeiro contato), acrescentou `deprecated` na visão
de modelo com selo na lista, mostra `provider.key_origin_changed` sob o campo de URL base, tolera
perfis gravados inválidos, prende à origem as chaves antigas sem origem na partida, faz o
electron-builder recusar um build de teste (`beforePack`) e trouxe os testes de smoke reais
opcionais por marca (`pnpm test:smoke`, pulados sem chave).

**Revisão adversarial do código.** 34 achados: 2 bloqueadores, 8 maiores, 24 menores
(`docs/plan/adversarial-m2-code-*.md`). Todos corrigidos.

**O que fica aberto e onde entra.** A rodada com chave real dos fornecedores: as verificações ao
vivo dos itens 4–7 do `m2-verify`, o smoke real (L28 §5.8) e a varredura de canário depois dele —
item M17 da checklist manual do L28, bloqueante para o release (M11), roda quando houver chave;
parse e merge do catálogo num worker (hoje na thread do Core, ~30 KB gz), sem marco fixo, junto da
entrada de worker no build e dos workers de leitura do L02 (L02 AC 2), no máximo na revisão de
performance do M11; credenciais `cli` (assinatura), `providers.subscriptionOptions` e janelas de uso
vindas de CLI, no M6; o controle de esforço nas automações (`AdvancedFields`), no M7, quando a
automação ganha modelo e esforço no Core; tudo o que roda dentro de um run (cadeia de fallback,
retries, avisos de esforço ajustado), no M3; e2e web (navegador) contra um Core real e as pernas de
CI em macOS e Windows, sem marco fixo. O portão de saída (`docs/plan/m2-work-breakdown.md` §5.2) tem
sete itens marcados e quatro abertos por esses motivos (smoke real com chave, canário depois do
smoke, esforço nas automações, pernas de macOS/Windows e e2e web com Core real).

**Verificado** em 2026-12-11: `pnpm check` (340 arquivos, 2523 testes), `pnpm format:check`,
`pnpm build`, `pnpm test:contract` (52 passaram, 54 só no real), `pnpm test:contract:real` (103
passaram, 3 pulados), `pnpm e2e` (145 passaram), `pnpm e2e:electron` (5 passaram, duas vezes).

## 14. M3 fechado (2026-12-16)

O [portão do M3](m3-work-breakdown.md#52-exit-gate) registra os testes em `42aa80b6` e o
responsável por cada variante posterior. O [CI](https://github.com/ryan-mf-eloy/koda/actions/runs/49726129706) passou nos quatro jobs desse commit.

**Execução e recuperação.** O Core controla a fila, as sessões e os limites por agente,
por conexão e globais. O chat usa o runtime nativo com `streamText`, o prompt de sistema
versionado, a estimativa calibrada de tokens e os limites de contexto. É possível orientar
uma execução, pausá-la, retomá-la ou interrompê-la, criar uma bifurcação, voltar a um
checkpoint com `preimage` e exportar a sessão. A recuperação no boot distingue chamadas que
terminaram das que ficaram com resultado desconhecido (L06 e R126).

**Aprovação e isolamento.** As ferramentas de arquivo, terminal, web e interface passam pela
classificação de risco do L08 e pelas regras de aprovação, auditoria, orçamento e interrupção
de emergência do L09. A decisão considera os argumentos originais. Um comando opaco pede
confirmação. Uma gravação de instruções passa pela quarentena dos leitores do Koda até a
revisão. A permissão de exclusão é independente. O sandbox usa Bubblewrap no Linux, Seatbelt
no macOS e um proxy de saída próprio. O Core volta a resolver os caminhos protegidos a cada
leitura e mantém `checked-fs` indisponível no Windows (R127). A integridade das linhas cobertas
usa MAC, âncora e selagem (L03 §5.14).

**Chat e status.** O chat lê do Core, traduz as decisões na mensagem do agente (R128),
acompanha a saída dos comandos e abre o histórico em modo de leitura. Imagens remotas
dependem de uma concessão ao recurso ou ao domínio antes de passar por `GuardedFetch` no
processo principal (R129). O Core fornece atividade, humor, status, uso do dia e itens que
precisam de atenção. O simulador fica no transporte mock.

**Regressões sob carga.** No teste do L03 AC 37, o relógio simulado podia esgotar 2.000
iterações enquanto o scrypt ainda trabalhava. O auxiliar `settleOnClock` avança quando há
um temporizador próximo de vencer. A investigação também revelou que uma gravação após
o commit podia antecipar os callbacks de ociosidade da transação anterior e pular a
terceira etapa da âncora. O módulo SQLite tem uma correção e um teste para essa ordem.
No Windows, a restauração agora testa o prazo de bloqueio de 2 segundos a partir do envio
da gravação, inclusive com uma leitura atrasada (R240).

**Rastreabilidade.** As decisões R130–R242 e os quatro relatórios em
[`m3-fix-reports/`](m3-fix-reports/) registram as correções. O L06 AC 64 e o AC 70 têm
testes no Core composto.

**Revisão final.** Na primeira rodada houve 15 bloqueantes, 43 importantes e 44 menores.
A segunda trouxe 4 bloqueantes, 13 importantes e 16 menores. Dos 58 bloqueantes e importantes
anteriores, 38 estavam resolvidos e 20 tinham correção parcial. A última rodada verificou
bloqueantes e encontrou uma forma de usar um arquivo de instruções pendente como
`.gitignore`. Os 4 testes que reproduziram a falha passaram após a correção em `f45151b7`.
A [revisão final](adversarial-m3-round3.md) identifica as evidências e as variantes
que dependem dos próximos marcos. Não restaram bloqueantes nem achados importantes
abertos no escopo do M3.

**Encerramento do aplicativo.** O Core podia ter finalizado uma execução enquanto o
desktop ainda via a contagem anterior por até 250 ms. Isso abria uma confirmação
indevida ou podia ocultar uma execução recém-iniciada. A saída e o fechamento da
última janela agora consultam os dados atuais pelo canal privado. O desligamento do
sistema preserva o prazo de 5 segundos. Se o Core não responde à consulta, vale a
última atualização válida (R241). Um teste também pedia a saída assim que o usuário
autorizava uma ação. Ele agora comprova a entrega da resposta em menos de 5 segundos
e a conclusão do trabalho em segundo plano antes de sair (R242).

**Verificação.** Três execuções seguidas de `CI=1 pnpm check` passaram com 4.793 testes
e 13 ignorados em cada uma. A formatação, o build de produção e a inspeção dos arquivos
compilados passaram. O navegador passou em 149 testes e o Electron em 30 no Linux com
Xvfb. Os cenários S1, S2, S2a, S3 e S14 rodaram no Core real com provedores simulados.
No S14 uma chamada com preço levou o run à espera por orçamento. Um aumento insuficiente
manteve a espera e um segundo aumento permitiu concluir o mesmo run.

**Desempenho.** Em [6 medições locais](../testing/verify-log.md#l06-ac-32-cpu-diagnostic)
com 4 fluxos simultâneos, a mediana de uso de uma CPU pelo Core, do envio até o fim,
foi de 13,213% no macOS e 14,619% na VM Linux. A terceira execução no Linux
chegou a 15,751%, acima do limite de 15%. O B14 completo ainda não foi medido.
A carga depende da ingestão do M4 e dos relatórios do M8.

**Contrato e stores.** A suíte mock passou em 159 testes e ignorou 156. A suíte conjunta
passou em 314 e ignorou 1 no macOS e na VM Linux com sandbox. No job de contrato do CI
passaram 310 e 5 foram ignorados. Os 4 casos adicionais de recuperação e processos
em segundo plano passaram na VM. O contrato de testes 0.4.0 tem 216 procedimentos. O Core
real e o mock atendem 214 cada. Houve sucesso validado nos dois para 201. Em 13,
ao menos um dos dois só verificou a recusa tipada. A produção exclui os 3 procedimentos
de teste e atende 211 de 213. O M4 recebe `storage.importAgents` e `storage.recount`.
O L30 contabiliza 22 de 32 stores. Há 14 locais e 8 das 18 ligadas ao Core já migradas.
A cobertura nominal do projeto é de 423/1.360 critérios, com mais 2 itens manuais.
Dos 203 critérios numerados dos pacotes do M3, 202 têm teste nomeado. A contagem por
título deixa as variantes de plataforma e de outros marcos para verificação própria.

**Pendências com responsável.** O M4 recebe a busca nativa dos provedores. O M7 precisa
verificar os limites de delegação no produtor real. A variante SSH do L08 AC 13 fica no
M10. O M11 recebe o Keychain e o L03 AC 39, os Job Objects do Windows, a resolução nativa
por descritor de arquivo, a validação de CPU do L06 AC 32 nas máquinas de referência,
a medição de latência do B14 com ingestão e relatórios, e o trabalho de leitura, backup e catálogo fora da thread do Core. A conversa
manual M17 exige uma chave pelo formulário seguro. A associação de links, o Finder e os
instaladores assinados ainda exigem validação em máquina real.

## 15. M4 fechado (2026-12-16)

Os oito itens do [portão do M4](m4-work-breakdown.md#52-exit-gate) têm evidência
em [`ce10d4ab`](https://github.com/ryan-mf-eloy/koda/actions/runs/49869367225).
Com o M4, 5 dos 12 marcos da fase de lógica passaram pelos respectivos portões.

**Contexto e memória.** O Core monta o contexto a partir das instruções, memórias,
habilidades, fontes e histórico autorizados para o agente. O chat mostra o uso e
as partes removidas, permite inspecionar os resumos e pedir compactação. Os testes
S7 e S14 conferem a cobrança de cada resumo, a troca para uma janela menor e a
retomada da mesma execução depois de um aumento suficiente no orçamento.
O usuário pode revisar propostas de memória e de habilidades, recuperar versões,
fixar memórias e decidir quais fontes e scripts são confiáveis.

**Conhecimento, arquivos e migração.** A ingestão aceita arquivos, pastas, links e
repositórios. A busca combina texto e vetores, mantém a origem das citações e
funciona por texto quando os vetores estão indisponíveis. O uso de OCR local e
a leitura paga têm decisões separadas. O Core atende uploads, leitura de anexos,
versões de artefatos e prévias isoladas. O desktop lê as preferências antigas uma
vez. A importação de agentes permite revisar a seleção e o histórico antes de
gravar. A autorização de uma janela não vale para outra.

**Contrato e interface.** O contrato 0.5.0 acrescentou 28 consultas e 62 comandos.
O Core real e o mock atenderam 306/306 procedimentos de teste. A produção tem
303, dos quais 265 retornaram dados validados nos dois lados. Dos 306, 268
tiveram sucesso nos dois e 38 tiveram apenas recusa tipada em pelo menos um.
`storage.recount` passou nos dois. O Core sem interface rejeitou o uso de
`storage.importAgents` sem uma concessão válida. O cliente desktop autorizado
conseguiu importar. O [índice de evidências](m4-acceptance-evidence.md) separa
esses resultados. O L30 soma 23/32 stores, com 14 de interface ou dispositivo
e 9 ligadas ao Core. O contador textual encontrou 50 ocorrências de
`useResource(`, das quais 49 são chamadas e uma é exemplo em comentário.

**Critérios e revisões.** Os 186 critérios do M4 têm títulos correspondentes em
testes que passaram. A execução dirigida passou em 1.229 testes de 152 arquivos.
O total é 610/1.360, mais 2 manuais. A verificação estrita ainda aponta 748
critérios sem título e 99 referências de verificação. A [primeira rodada](adversarial-m4-round1.md)
encontrou 2 bloqueantes, 27 importantes e 7 menores. A [segunda](adversarial-m4-round2.md)
encontrou 2 bloqueantes, 16 importantes e 4 menores. A [terceira](adversarial-m4-round3.md)
avaliou só bloqueantes. Corrigimos a cobrança repetida pelo leitor que não mudou
(R546). Os 59 achados têm correção. Foram registradas 297 decisões entre R243
e R552, com 13 números sem uso, 26 ADRs e 10 migrações.

**Execução.** Três `CI=1 pnpm check` seguidos passaram com 5.994 testes e 17
ignorados cada. Passaram também a formatação, o build, a inspeção do pacote de
produção, 149 casos de navegador e 49 do Electron no Linux. A execução conjunta
de contrato passou em 351 casos no macOS e na VM Linux. O caso do pacote PWA
fica no M10. O CI passou nos quatro jobs, com 6.004 testes no Ubuntu, 5.994 no
macOS, 5.925 no Windows e 347 na execução conjunta do job de contrato.
O sandbox real rodou no Ubuntu e no macOS. Os quatro casos de sandbox
ignorados no job de contrato passaram na VM. Os testes de imagem cobrem a
reinicialização do Core no Ubuntu e as legendas de SVG (R549–R551). A leitura
de repositório agora verifica uma vez por lote cada objeto repetido e mantém
os limites por caminho (R552).

**Medições e limites.** Na [repetição no Mac](../testing/verify-log.md#m4-candidate-repeat-2026-12-16),
o PDF de 100 páginas levou 7,79 s e a busca em 100 mil trechos teve p95 de
41,76 ms após o aquecimento. A memória residente do processo completo cresceu
906,12 MB até o fim da indexação de 2.500 textos. Essa medida inclui o executor
dos testes. O M11 precisa isolar o consumo do worker, revisar o custo da
estimativa de leitura paga e repetir as escritas que passaram de 8 ms no Linux.
O B14 depende dos relatórios do M8. As medições de pacotes cobrem endereços
IPv4 controlados no Linux. O M5 recebe as contas dos conectores e os MCP Apps.
O domínio do documento OAuth é externo. Permanecem na [lista manual](../testing/manual-checklist.md)
as verificações de dispositivo, de provedor real e de distribuição assinada.

## 16. M5 fechado (2026-12-17)

Os [oito itens do M5](m5-work-breakdown.md#52-exit-gate) têm evidência em
[`87103ff7`](https://github.com/ryan-mf-eloy/koda/actions/runs/50098037619).
Com MCP e integrações, 6 dos 12 marcos passaram pelos respectivos portões.

**Servidores e contas.** O usuário pode importar, testar e revisar servidores
MCP, conectar várias contas e escolher o acesso de cada agente. O Core
confere a permissão ao executar e depois de uma aprovação. Uma mudança na
definição da ferramenta exige nova revisão. No chat, o usuário pode editar
um prompt e remover um recurso do rascunho antes de enviar. Um aplicativo
MCP aberto perde o acesso quando o servidor é desligado. Entre as 262
[decisões](../spec/logic/RECONCILIATION.md#m5-planning) de R553 a R2302,
com intervalos, estão o consentimento por configuração, a separação entre
contas e o vínculo do rascunho à conversa. O M5 acrescentou 49 ADRs e
10 migrações.

**Contrato e interface.** O [contrato 0.6.0](m5-contract-evidence.md)
acrescentou 35 procedimentos de MCP e 20 de integrações. O Core real e o
mock responderam aos 361 caminhos, três deles exclusivos dos testes.
Com os recursos de teste desligados, o [Core e o mock](m5-reports/exit.md#production-handshake)
anunciaram os mesmos 358 procedimentos.
Na matriz, 302 retornaram dados ou eventos validados nos dois
lados, 33 só no mock e 23 tiveram recusas tipadas nos dois. O [L30](m5-reports/renderer-coverage.md)
soma 24/32 stores, com 10 ligadas ao Core e 14 de interface ou dispositivo.
Nenhuma das 55 chamadas restantes de serviços legados lê MCP ou integrações.

**Critérios.** O [índice](m5-acceptance-evidence.md) associa testes a
91 dos 96 critérios do marco. Das 633 declarações identificadas, 632
tiveram casos aprovados no Mac. A de arquivos em lote passou no Windows.
O M6 recebe L15 AC 15 e L16 AC 28. O M7 recebe L16 AC 32 e 40, e o M10,
L15 AC 32. O total da fase é 704/1.360, mais dois manuais e nenhum
adiamento aceito. A verificação estrita ainda aponta 654 sem título,
distribuídos entre M6 (107), M7 (208), M8 (33), M9 (46), M10 (207) e
M11 (53). Faltam também 28 registros de verificação nos próximos marcos.

**Revisões.** A [primeira rodada](adversarial-m5-round1.md) deixou
evidência de 37 efeitos corrigidos. A classificação retrospectiva estima
11 bloqueantes, 24 importantes e 2 menores. As contagens originais são
desconhecidas. A [segunda rodada](adversarial-m5-round2.md) encontrou
7 importantes e 2 menores. A [terceira](adversarial-m5-round3.md)
verificou as nove correções e procurou apenas bloqueantes. Dos 13 casos
independentes, 12 falhavam antes. Os 13 passaram depois. Nenhum bloqueante
permaneceu aberto. O [histórico](m5-reports/integration-history.md)
preserva as verificações locais de 17 das 67 integrações. Faltam os logs
locais individuais das 50 anteriores.

**Execução.** Os [três `pnpm check` consecutivos](m5-reports/exit.md)
passaram com 6.999 testes e 31 ignorados em cada execução. Passaram a
formatação, o build, os controles dos pacotes, 370 casos de contrato,
156 de navegador e os mesmos 56 casos de Electron no macOS e em uma VM
Debian. O pacote PWA fica no M10. A [primeira tentativa no Linux](m5-reports/exit.md#linux-desktop-prerequisites)
teve seis falhas em um contêiner sem isolamento funcional e sem o módulo
de imagens exigido pelo Electron. A CI passou nos quatro jobs, com
7.009 testes no Ubuntu, 6.999 no macOS, 6.912
no Windows e 366 na execução conjunta de contrato. O
sandbox real rodou no Ubuntu e no macOS. O Windows pulou essa etapa.

**Medições e dependências externas.** A [sessão com 500 ferramentas](m5-reports/list-performance.md#integrated-measurement-at-c7819362)
levou 9,296 ms na primeira consulta e 6,094 ms no p95. Em 3 de 12 processos,
a criação do catálogo passou da meta de 5 ms. O M11 precisa repetir as
medições e testar o pacote instalado. Dos [71 registros](../testing/verify-log.md#m5)
do M5, 54 têm confirmação e 17 indicam o que não foi possível verificar.
A [consulta pública](../research/integrations/verification.md#public-recheck-on-december-17-2026)
conferiu 39 registros e os seis caminhos obrigatórios. O domínio do
documento OAuth, os cadastros de clientes, a publicação, a execução
agendada e os testes com contas autorizadas continuam externos. Os
[próximos marcos](m5-work-breakdown.md#53-later-producers-and-retests)
recebem os conectores nativos restantes, os canais e os acessos remotos.

## 17. M6 fechado (2026-12-29)

Os [oito itens do M6](m6-work-breakdown.md#52-exit-gate) têm evidência em
[`d522c49c`](https://github.com/ryan-mf-eloy/koda/actions/runs/52446100942). Com código e CLIs, 7 dos 12
marcos passaram pelos respectivos portões. No meio do marco o trabalho mudou de um Mac para um
contêiner Linux. O [handoff](handoff.md#change-of-computer) lista o que se perdeu.

**Código e terminais.** O usuário adiciona projetos, trabalha em worktrees, revisa e confirma
mudanças, volta a um ponto salvo e usa terminais que sobrevivem a uma recarga da janela. Pull
requests, issues, comentários e pipelines do GitHub e do GitLab abrem e respondem dentro do app.

**CLIs.** Claude, Codex, Copilot, Grok e agentes ACP rodam atrás de uma opção de Labs, com aviso
sobre as garantias de cada um. O Core decide cada permissão, guarda a conta escolhida e transfere a
conversa entre runtimes.

**Contrato e interface.** O [contrato 0.7.0](m6-contract-evidence.md) tem 446 procedimentos de
produção, 88 deles deste marco, e três de teste. O Core real e o mock responderam aos 449 caminhos.
Em 356 os dois lados devolveram dados, em 67 só o mock e em 23 os dois recusaram com um erro
tipado. O marco trouxe 14 migrações, 47 ADRs e 471 [decisões](../spec/logic/RECONCILIATION.md). O
[L30](m6-reports/renderer.md) soma 27/32 stores.

**Critérios.** O [índice](m6-acceptance-evidence.md) associa testes a 104 dos 107 critérios do marco.
Os três restantes, L20 AC 34, 35 e 41, dependem do transporte remoto do M10. O total da fase é
813/1.360, mais dois manuais. Faltam 545, distribuídos entre M7 (207), M8 (32), M9 (45), M10 (210) e
M11 (51).

**Revisões.** A [primeira rodada](adversarial-m6-round1.md) achou 45 defeitos: 2 bloqueantes, 35
importantes e 8 menores. A [segunda](adversarial-m6-round2.md) achou 34, sendo 20 importantes e 14
menores, e outros dez apareceram durante as correções. Todos têm teste de regressão. A terceira
rodada só verificaria bloqueantes, e a segunda não deixou nenhum.

**Execução.** A verificação completa passou com 9.055 testes e 40 ignorados. Passaram também 413 casos
de contrato com o Core real, 162 de navegador e 59 de Electron. A CI passou nos quatro jobs, com
9.057 testes no Ubuntu, 9.047 no macOS, 8.871 no Windows e 409 na execução de contrato. O
[registro de saída](m6-reports/exit.md) traz os comandos e os limites.

**O que segue em aberto.** O estado de 1.000 arquivos no macOS levou 587 ms no p95, contra a meta de
150 ms. O Linux cumpriu a meta. O M11 repete a medição no hardware de release. Nenhuma conta real de
GitHub, GitLab ou CLI foi usada, e o app ainda não foi assinado nem empacotado.

## 18. M7 e M8 fechados (2026-12-30)

Os portões do [M7](m7-work-breakdown.md#52-exit-gate) e do [M8](m8-work-breakdown.md) têm evidência em
[`c5687caa`](https://github.com/ryan-mf-eloy/koda/actions/runs/52667900227). Com tarefas, automações e
relatórios, 9 dos 12 marcos passaram pelos respectivos portões.

**Tarefas e canais.** O usuário organiza o trabalho em um quadro com estados e regras próprias, liga
tarefas a issues do GitHub, GitLab, Linear e Jira e entrega uma tarefa a um agente. Em um canal, um
agente líder divide o trabalho entre outros e recebe os resultados.

**Automações.** Horários, webhooks e eventos de serviços iniciam agentes. O app não perde nem repete
uma ocorrência quando o computador dorme ou reinicia. Conversas do Telegram, Discord, Slack e
WhatsApp chegam ao agente com limites por pessoa.

**Inbox, busca e notificações.** O inbox separa o que espera uma resposta do que só informa. A busca
abre a mensagem, a tarefa ou o arquivo encontrado.

**Relatórios e barra de status.** Os custos vêm do mesmo registro que o Core usa para os orçamentos,
com alertas e exportação. A barra mostra processos, memória, sincronização e verificações.

**Contrato e interface.** O [contrato 0.9.0](m7-contract-evidence.md) tem 553 procedimentos de
produção, 95 do M7 e 12 do M8, e três de teste. O Core real e o mock responderam aos 556 caminhos. Em
426 de produção os dois lados devolveram dados, em 69 só o mock e em 58 os dois recusaram com um
erro tipado. Os dois marcos trouxeram 15 migrações, 5 ADRs e 385
[decisões](../spec/logic/RECONCILIATION.md). O L30 soma 32/32 stores.

**Critérios.** O [índice](m7-acceptance-evidence.md) associa testes aos 239 critérios dos dois marcos.
O total da fase é 1.052/1.360, mais dois manuais. Faltam 306, distribuídos entre M9 (45), M10 (210)
e M11 (51).

**Revisões.** No [M7](adversarial-m7.md) a primeira rodada achou 40 defeitos: 1 bloqueante, 16
importantes e 23 menores. A segunda achou 7, e outros 11 apareceram durante as correções. No
[M8](adversarial-m8.md) foram 14 e 4. Todos têm teste de regressão, e nenhum bloqueante sobrou para a
terceira rodada.

**Execução.** A CI passou nos quatro jobs, com 10.869 testes no Ubuntu, 10.857 no macOS, 10.673 no
Windows e 532 na execução de contrato. Passaram também 243 casos de navegador e 59 de Electron. O
[registro de saída](m7-reports/exit.md) traz os comandos, os defeitos que o portão achou e os limites.

**O que segue em aberto.** A busca pelas palavras de 10.000 títulos levou de 60 a 65 ms no p95,
contra a meta de 50 ms. O M11 a move para uma thread de leitura. Nenhuma conta real de um fornecedor
foi usada, e hosts foram simulados por um segundo banco. O M10 repete esses casos com um host real.

## 19. M9 e M10 fechados (2027-01-01)

Os portões do [M9](m9-work-breakdown.md#5-merge-verification-and-exit) e do
[M10](m10-work-breakdown.md#5-merge-verification-and-exit) têm evidência em
[`e2cabab8`](https://github.com/ryan-mf-eloy/koda/actions/runs/53086378130). Com o uso do computador e o acesso remoto, os
dois passaram pelos respectivos portões, junto com o M11.

**Uso do computador.** Um agente usa um navegador próprio, com perfis separados e senhas que ele nunca
lê, e controla a tela depois de um sim da pessoa. Um atalho e um indicador na tela param tudo, também
com o Core bloqueado. O recurso continua marcado como experimental.

**Celular.** O app abre no celular pela rede local, pelo Tailscale, por um túnel ou por um relay
próprio, sempre com uma camada de criptografia que o relay não lê. A pessoa aprova, conversa e acompanha
os agentes, e cada dispositivo tem permissões e bloqueio próprios.

**Hosts por SSH.** Um agente trabalha em outra máquina, sem nada instalado nela ou com um Core do Koda
que segue sozinho quando o computador da pessoa desliga. Conversas, memória, aprovações, orçamento e
automações continuam as mesmas dos dois lados. Linux, macOS e Windows servem de host.

**Contrato e interface.** O [contrato 0.11.0](m10-contract-evidence.md) tem 624 procedimentos de produção, 17 do M9
e 54 do M10, e três de teste. Em 469 os dois lados devolveram dados, em 3 só o Core, em 72 só o mock e em 80 os dois
recusaram com um erro tipado. O M9 trouxe uma migração e o M10 nove, com 9 ADRs e 670
[decisões](../spec/logic/RECONCILIATION.md).

**Critérios.** Os índices do [M9](m9-acceptance-evidence.md) e do [M10](m10-acceptance-evidence.md)
associam testes a 40 e 215 critérios. O total da fase, já com o M11, está na próxima seção.

**Revisões.** No [M9](adversarial-m9.md) as rodadas acharam 14, 19 e 5 defeitos. No [M10](adversarial-m10.md) a
primeira teve sete leitores e três bloqueantes, os jobs de outros sistemas acharam 21 defeitos, a segunda rodada 11 e a terceira 2
bloqueantes. Tudo foi corrigido com teste de regressão.

**Execução.** A [tabela do registro de saída](m10-reports/exit.md) traz os comandos, os jobs hospedados e as revisões que
falharam antes desta, com o motivo de cada uma.

**O que segue em aberto.** Nenhum celular real, relay público, Mac como host ou conta de fornecedor foi
usado. O [registro de saída](m10-reports/exit.md) lista o que só uma máquina real mostra, e o
[checklist manual](../testing/manual-checklist.md) tem os passos.

## 20. M11 fechado (2027-01-01)

O portão do [M11](m11-work-breakdown.md#5-final-verification) usa a mesma revisão,
[`e2cabab8`](https://github.com/ryan-mf-eloy/koda/actions/runs/53086378130). Com ele, os 12 marcos da fase estão fechados. O
[relatório de entrega](m11-reports/delivery.md) diz o que foi verificado, o que não foi e por quê.

**Pacotes e atualização.** O app é empacotado para macOS, Windows e Linux, em dois processadores cada, e o CI instala e
abre cada pacote. A atualização confere uma assinatura própria, copia os dados antes e sabe voltar. O fluxo de release
foi ensaiado com peças de teste, até o passo antes do envio.

**Diagnóstico.** Relatórios de falha são opcionais, passam por uma lista do que pode sair e podem ser lidos antes. Remover o
Koda apaga os dados, as chaves e o que ele instalou no sistema.

**Desempenho.** `pnpm perf` mede cada meta do L27 em uma execução. A busca saiu da thread que escreve e caiu de cerca de 60 ms
para 1 ms. As metas que ainda passam do valor nas máquinas do CI estão nas [medições](m11-reports/measurements.md).

**Telas.** Quinze rodadas deixaram a interface mais leve: ajustes em quatro grupos, pedidos do chat sem borda e com sombra,
logos sem fundo, um caminho de volta em cada página, explicações atrás de um ícone e desenhos no lugar de frases. O controle de
esforço tem o visual e o movimento do Nocthly. O primeiro acesso tem quatro passos, com uma ação em cada, e testa na hora a chave
colada.

**Contrato e critérios.** O contrato 0.12.0 tem 639 procedimentos de produção e três de teste, 287 eventos e 622 códigos de
erro. 1.359 dos 1.361 critérios têm teste com o próprio nome, dois estão no checklist manual e nenhum falta. O L30 soma 32/32
stores.

**Revisões.** Leitores que não tinham escrito o código acharam 55 defeitos em duas rodadas, seis deles bloqueantes. Tudo está
corrigido no [registro](adversarial-m11.md), e nenhum bloqueante ficou aberto.

**O que depende do dono.** Assinaturas da Apple e do Windows, a chave de release, o domínio do documento OAuth, chaves de
provedores e o [checklist](../testing/manual-checklist.md) em máquinas reais. Até lá esses itens contam como não
verificados.
