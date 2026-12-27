# Trama: especificação para gerar o projeto

Você é o Claude Code e vai construir este projeto do zero, em um repositório vazio, seguindo este arquivo.

**Como usar:** coloque este arquivo e o `trama-visual.html` na raiz de uma pasta vazia, abra o Claude Code nela e envie:

> Leia TRAMA.md inteiro. Execute só a Fase 0, mostre o resultado dos critérios de aceite e pare.

Depois, peça uma fase por vez.

## 1. O que é

Trama é um app desktop em que o usuário escreve um prompt, vê como o Claude o dividiu em etapas, aprova e acompanha o código que cada etapa gerou.

1. O app abre com uma caixa de texto no centro da janela. O usuário escreve o prompt e envia.
2. O app muda para a aba **Graph**. O Claude lê o projeto e propõe um plano: o prompt vira um grafo de etapas.
3. O usuário aprova, ajusta ou rejeita o plano.
4. O Claude executa as etapas aprovadas. O grafo mostra ao vivo a etapa ativa e os arquivos que ela alterou.
5. Código alterado sem etapa correspondente aparece separado, em destaque.

O repositório é um monorepo com o **app** (Tauri 2) e o **plugin** do Claude Code. O mesmo grafo funciona para prompts enviados pelo app e pelo terminal.

### Regras do projeto

- Projeto novo. Não copie código, esquema de banco nem nomes internos de versões anteriores do Trama ou do `claude-trace`. Os comportamentos desejados estão descritos aqui.
- Código, comentários, interface, commits e documentação do repositório em **inglês**. Este arquivo é a única exceção.
- O Ardia é referência visual, não fonte. O código dele é GPL-3.0: não copie código, ícones, logotipo, ilustrações nem textos. Use os tokens da seção 7.
- Só o usuário aprova. Nenhuma ferramenta exposta ao Claude pode aprovar, rejeitar ou marcar como revisado.
- Não invente flags, campos ou APIs. Em caso de dúvida, consulte `claude --help` e a documentação em https://code.claude.com/docs.

### Fora da v1

Editor de código, terminal embutido, outros agentes além do Claude Code, contas ou sincronização em nuvem, ditado por voz, versão mobile, aprovação automática de planos de planos sem escolha explícita do usuário.

## 2. Arquitetura

```
┌────────────── App Tauri ──────────────┐
│ React: abas Prompt e Graph            │
│   │ invoke / Channel                  │
│ Rust: janela, diálogos, supervisão    │
└───┼───────────────────────────────────┘
    │ JSON por linha (stdin/stdout)
┌───▼──────── engine (Node) ────────────┐        ┌──────── plugin ─────────┐
│ inicia o Claude, lê o banco,          │ spawn  │ servidor MCP: plano     │
│ grava as decisões do usuário          ├───────►│ hooks: bloqueio e       │
└───┬───────────────────────────────────┘ claude │ registro de alterações  │
    │                                            └───────────┬─────────────┘
    └────────────► .trama/local/trama.db (SQLite, WAL) ◄─────┘
```

- **`core`**: biblioteca TypeScript com esquema, banco e regras. É o único lugar com SQL. Engine, MCP e hooks a importam.
- **`engine`**: processo Node de longa duração, um por projeto aberto. Roda **no mesmo ambiente do projeto** e inicia o `claude` ali.
- **Rust**: não lê o banco e não contém regra de negócio. Inicia e encerra o engine, repassa mensagens e abre diálogos nativos.
- **Sincronização**: hooks e MCP são processos separados e gravam direto no SQLite. O engine consulta `PRAGMA data_version` a cada 300 ms e envia um evento quando muda.

### Windows e WSL

O usuário trabalha no Windows com WSL2 e Ubuntu; este caso é obrigatório.

- Projeto em `\\wsl.localhost\<distro>\...` ou `\\wsl$\...`: o app Windows inicia o engine com `wsl.exe -d <distro> --cd <path>`, usando um login shell para encontrar o Node e o `claude` da distro. O SQLite nunca é aberto pelo caminho de rede.
- Projeto nativo (Windows, macOS, Linux): usa o Node embutido no instalador como sidecar, com o nome `trama-node`.
- Passe argumentos como vetor. Nunca monte uma linha de shell com texto do usuário.

## 3. Estrutura do monorepo

```
trama/
├── .claude-plugin/marketplace.json
├── .github/workflows/{ci,release}.yml
├── apps/desktop/
│   ├── src/
│   │   ├── app/                 # shell da janela, abas, atalhos
│   │   ├── features/prompt/     # caixa central, menções a arquivos
│   │   ├── features/graph/      # canvas, nós, arestas, layout
│   │   ├── features/plan/       # revisão e aprovação
│   │   ├── features/detail/     # etapa, diffs, permissões
│   │   ├── lib/tauri.ts         # único lugar que chama invoke
│   │   └── styles/{tokens,index}.css
│   └── src-tauri/               # lib.rs, engine.rs, wsl.rs, capabilities/
├── packages/
│   ├── core/                    # esquema zod, banco, regras, protocolo
│   ├── engine/                  # executa o claude, fala com o app
│   └── plugin-src/              # fontes do MCP e dos hooks
├── plugin/                      # plugin publicado, com dist/ versionado
│   ├── .claude-plugin/{plugin.json,icon.png}
│   ├── .mcp.json
│   ├── hooks/hooks.json
│   ├── skills/on/SKILL.md
│   ├── dist/{mcp,hook}.mjs
│   └── README.md
├── scripts/{bump-version,prepare-sidecar}.mjs
├── docs/{architecture,protocol}.md, docs/design/
├── CLAUDE.md  README.md  LICENSE (MIT)
└── package.json  pnpm-workspace.yaml  tsconfig.base.json  biome.json
```

O `plugin/dist` é versionado porque o marketplace instala direto do repositório, sem etapa de build. A CI falha se ele não corresponder às fontes.

### Versões

| Pacote | Versão | Observação |
|---|---|---|
| Node | ≥ 22.13 | `node:sqlite` sem flag |
| pnpm | 12 | workspaces |
| Tauri | 2 | `@tauri-apps/api` 2.13 |
| React | 19 | |
| Vite / Vitest | 8 / 5 | |
| TypeScript | 7 | `strict` e `noUncheckedIndexedAccess` |
| Tailwind CSS | 4 | configuração em CSS, `@tailwindcss/vite` |
| `@xyflow/react` | **13** | a API mudou em relação à 12 |
| `@dagrejs/dagre` | 3 | layout do grafo |
| zod | 4 | |
| `@modelcontextprotocol/sdk` | 1.32 | |
| esbuild, Biome | atuais | bundles; lint e formatação |
| `lucide-react`, `@fontsource-variable/inter` | atuais | ícones e fonte |

Antes de escrever o grafo, leia https://reactflow.dev/learn/troubleshooting/migrate-to-v13. Na 13, `onNodesChange` recebe um changeset, `applyNodeChanges` não é mais exportado, `colorMode` deu lugar à detecção automática com `forceColorMode`, o CSS fica em uma camada `xyflow` e `fitViewOptions.padding` sem unidade é em pixels.

## 4. Modelo de dados

IDs são ULIDs, para não colidirem entre branches. A interface mostra rótulos curtos: `P12` para o prompt e `S1`, `S2` para as etapas dentro dele.

| Tabela | Campos principais |
|---|---|
| `prompts` | id, number, text, session_id, source (`app`, `terminal`), status, answer, created_at, finished_at |
| `plans` | id, prompt_id, revision, summary, status, feedback, created_at, decided_at |
| `steps` | id, prompt_id, plan_id, ordinal, title, description, kind, reason, quote_start, quote_end, scope, status, started_at, finished_at |
| `step_deps` | step_id, depends_on_id |
| `criteria` | id, step_id, text, met, evidence |
| `changes` | id, prompt_id, step_id (nulo = fora do plano), session_id, tool_use_id, file, operation, patch, added, removed, out_of_scope, reviewed_at, created_at |
| `change_contents` | change_id, before, after (comprimidos), skipped_reason |
| `sessions` | id, run_id, active_step_id, hooks_seen_at, last_seen_at, ended_at |
| `permission_requests` | id, session_id, tool_name, input, status, message, created_at, decided_at |
| `events` | id, prompt_id, step_id, kind, detail, created_at |
| `engine_heartbeat` | pid, updated_at |

**Estados**

- Prompt: `reading → awaiting_approval → running → done`, além de `answered` (resposta sem alterar código), `rejected`, `interrupted` e `failed`.
- Plano: `pending → approved | changes_requested | rejected`.
- Etapa: `proposed → approved → running → done`, além de `skipped` (desmarcada na aprovação) e `failed`.

**Tipo da etapa (`kind`)**

- `asked`: está escrita no prompt. Exige um trecho literal dele.
- `inferred`: o Claude concluiu que é necessária. Exige `reason`.
- `constraint`: um limite que vale para outras etapas, como "não altere a API pública".

O servidor localiza a posição do trecho no prompt. Se não encontrar, a etapa é aceita sem destaque; nunca destaque o lugar errado.

**Conteúdo de arquivos:** não armazene o texto de arquivos binários, maiores que 2 MB ou sensíveis (`.env*`, chaves, credenciais). Registre apenas que mudaram, sem patch.

### Arquivos no projeto do usuário

```
.trama/
├── .gitignore      # contém: local/
├── config.json     # { "history": true, "ignore": [] }
├── history/        # versionado: um JSON por prompt concluído
└── local/          # ignorado: trama.db
```

O histórico fica no repositório do projeto. Cada `history/<ulid>.json` guarda o texto do prompt, etapas, dependências, critérios, estados e a lista de arquivos com linhas adicionadas e removidas. Não guarda código, patches, respostas nem saídas de comandos. Ao abrir um projeto, o engine importa os arquivos que ainda não estão no banco. A tela inicial do projeto avisa que o texto dos prompts será versionado e permite desligar.

## 5. Plugin do Claude Code

O plugin só atua em projetos que têm a pasta `.trama/`. Nos demais, os hooks saem com código 0, sem saída. A pasta é criada quando o usuário abre o projeto no app e confirma, ou quando executa `/trama:on`.

### Manifestos

`.claude-plugin/marketplace.json`:

```json
{
  "name": "trama",
  "owner": { "name": "marciocadev" },
  "metadata": { "description": "See your prompt as a graph of steps, and the code each step wrote." },
  "plugins": [
    { "name": "trama", "source": "./plugin", "description": "Links Claude Code to the Trama desktop app." }
  ]
}
```

`plugin/.claude-plugin/plugin.json`:

```json
{
  "name": "trama",
  "displayName": "Trama",
  "version": "0.1.0",
  "description": "Splits each prompt into steps you approve in the Trama app and records the code each step wrote.",
  "author": { "name": "marciocadev" },
  "homepage": "https://github.com/marciocadev/trama",
  "repository": "https://github.com/marciocadev/trama",
  "license": "MIT",
  "keywords": ["prompt", "graph", "traceability", "approval"]
}
```

`plugin/.mcp.json`:

```json
{
  "mcpServers": {
    "trama": { "command": "node", "args": ["${CLAUDE_PLUGIN_ROOT}/dist/mcp.mjs"] }
  }
}
```

`plugin/hooks/hooks.json`:

```json
{
  "hooks": {
    "SessionStart": [
      { "hooks": [{ "type": "command", "command": "node", "args": ["${CLAUDE_PLUGIN_ROOT}/dist/hook.mjs", "session-start"], "timeout": 15 }] }
    ],
    "UserPromptSubmit": [
      { "hooks": [{ "type": "command", "command": "node", "args": ["${CLAUDE_PLUGIN_ROOT}/dist/hook.mjs", "user-prompt-submit"], "timeout": 10 }] }
    ],
    "PreToolUse": [
      {
        "matcher": "Edit|Write|NotebookEdit|Bash|mcp__plugin_trama_trama__.*",
        "hooks": [{ "type": "command", "command": "node", "args": ["${CLAUDE_PLUGIN_ROOT}/dist/hook.mjs", "pre-tool-use"], "timeout": 15 }]
      }
    ],
    "PostToolUse": [
      {
        "matcher": "Edit|Write|NotebookEdit|Bash",
        "hooks": [{ "type": "command", "command": "node", "args": ["${CLAUDE_PLUGIN_ROOT}/dist/hook.mjs", "post-tool-use"], "timeout": 15 }]
      }
    ],
    "PermissionRequest": [
      { "hooks": [{ "type": "command", "command": "node", "args": ["${CLAUDE_PLUGIN_ROOT}/dist/hook.mjs", "permission-request"], "timeout": 1800 }] }
    ],
    "Stop": [
      { "hooks": [{ "type": "command", "command": "node", "args": ["${CLAUDE_PLUGIN_ROOT}/dist/hook.mjs", "stop"], "timeout": 30 }] }
    ],
    "SessionEnd": [
      { "hooks": [{ "type": "command", "command": "node", "args": ["${CLAUDE_PLUGIN_ROOT}/dist/hook.mjs", "session-end"], "timeout": 5 }] }
    ]
  }
}
```

`plugin/skills/on/SKILL.md` usa `disable-model-invocation: true` e instrui o Claude a chamar `plan_get` e perguntar o que o usuário quer construir. Quem cria `.trama/` é o hook `UserPromptSubmit`, ao receber um prompt que começa com `/trama:on`; ele também registra a sessão e injeta as regras, porque o `SessionStart` já passou. O Claude não tem como ativar o Trama sozinho.

### Ferramentas MCP

| Ferramenta | O que faz |
|---|---|
| `plan_get` | Devolve o plano atual e as etapas anteriores relacionadas |
| `plan_propose` | Propõe etapas para o prompt atual e **espera** a decisão do usuário |
| `plan_wait` | Volta a esperar um plano pendente |
| `step_start` | Declara a etapa em que o Claude vai trabalhar |
| `step_finish` | Encerra a etapa, com a evidência de cada critério |

Entrada de `plan_propose`:

```ts
{
  session_id: string;
  summary: string;                    // one sentence
  steps: Array<{
    ref: string;                      // local key, e.g. "auth-route"
    title: string;                    // max. 80 characters
    description: string;
    kind: "asked" | "inferred" | "constraint";
    prompt_quote?: string;            // verbatim; required for "asked"
    reason?: string;                  // required for "inferred"
    depends_on?: string[];            // refs, or ids of earlier steps
    scope?: string[];                 // globs, relative to the project
    criteria?: string[];              // verifiable, max. 8
  }>;
}
```

Valide: refs únicas, dependências existentes, grafo sem ciclos e de 1 a 20 etapas. O erro deve dizer ao Claude como corrigir.

O resultado é `approved` (com as etapas aceitas e os critérios mantidos), `changes_requested` (com o texto do usuário), `rejected` ou `pending`. Se o Claude descobrir trabalho novo durante a execução, chama `plan_propose` de novo; as novas etapas entram no mesmo prompt e esperam aprovação.

**Espera longa:** consulte o banco a cada segundo e envie notificações de progresso a cada 15 s. Depois de 25 min, devolva `pending` com a instrução de chamar `plan_wait`. No terminal interativo, o Claude Code move chamadas MCP com mais de dois minutos para segundo plano e entrega o resultado depois; os hooks continuam bloqueando edições nesse intervalo.

### Comportamento dos hooks

| Evento | Comportamento |
|---|---|
| `SessionStart` | Registra a sessão, preenche `hooks_seen_at` e injeta o `session_id` e as regras abaixo |
| `UserPromptSubmit` | Grava o prompt. Se veio do app (`TRAMA_RUN_ID`), associa ao registro existente em vez de duplicar. Informa decisões ainda não entregues |
| `PreToolUse`, ferramentas do Trama | Permite e corrige o `session_id` |
| `PreToolUse`, edição | Sem etapa ativa aprovada: nega e explica o que fazer. No escopo: guarda o estado anterior e permite. Fora do escopo: guarda o estado anterior e não decide, para o Claude Code pedir permissão |
| `PreToolUse`, `Bash` | Nega comandos que acessem `.trama/`. Nos demais, guarda o estado do git e não decide |
| `PostToolUse` | Calcula o diff e grava na etapa ativa. Depois de `Bash`, compara o estado do git e registra os arquivos alterados |
| `PermissionRequest` | Só com `TRAMA_RUN_ID`: grava o pedido, espera a resposta no app e devolve `allow` ou `deny`. Se o heartbeat do engine tiver mais de 10 s, sai sem decidir |
| `Stop` | Registra alterações ainda não explicadas. Se houver etapa aprovada não concluída, pede uma única vez para continuar (respeite `stop_hook_active`) |
| `SessionEnd` | Marca o fim da sessão |

Resposta de `PermissionRequest`:

```json
{ "hookSpecificOutput": { "hookEventName": "PermissionRequest", "decision": { "behavior": "deny", "message": "The user declined this in Trama." } } }
```

Uma falha interna em `PreToolUse` de edição **nega** a edição com uma mensagem clara. Nos outros eventos, a falha vira um registro em `events` e não interrompe o Claude.

### Regras injetadas no Claude

```text
This project uses Trama. The user sees your plan as a graph and approves it in the Trama app.

1. Questions and analysis need no plan: just answer.
2. Before changing any file, read what you need, then call plan_propose once with the full plan.
3. Split the prompt by intent, not by file. Each step is one outcome the user can recognise and check.
4. Use kind "asked" with a verbatim prompt_quote for what the prompt says. Use "inferred" with a reason
   for what you concluded is needed. Use "constraint" for limits. Never present an inference as a request.
5. Add depends_on only when a step truly needs another one's result.
6. plan_propose waits for the user. Never ask them to approve in the chat.
7. Call step_start before working on a step and step_finish after checking its criteria. One step at a time.
8. Change files with Edit or Write, not through the shell. Generators and package managers are fine.
9. If you find work outside the plan, call plan_propose again. Do not do it silently.
```

## 6. Engine

### Execução do Claude

Um processo por turno, iniciado no diretório do projeto, com o prompt pela entrada padrão:

```bash
claude -p \
  --output-format stream-json --verbose --include-partial-messages \
  --plugin-dir <bundled plugin> \
  --session-id <uuid> \
  --permission-mode manual \
  --disallowedTools AskUserQuestion
```

- Para continuar uma conversa, troque `--session-id` por `--resume <id>`.
- Acrescente `--model <alias>` só se o usuário escolher um modelo.
- Defina `TRAMA_RUN_ID` no ambiente do processo.
- Use o `claude` já instalado e autenticado. O app não pede, lê nem guarda credenciais. Verifique com `claude auth status`.
- Não use `--bare` nem `bypassPermissions`: o modo bare não executa hooks.
- **Trava de segurança:** a documentação avisa que `--bare` será o padrão de `-p` em uma versão futura. Ao receber `system/init`, confirme que o plugin `trama` está em `plugins`, que o servidor MCP não falhou e que o banco tem `hooks_seen_at` para a sessão. Se faltar algo, encerre o processo e explique o erro.
- Cancelar envia SIGINT e, depois de 5 s, encerra a árvore de processos. O prompt vira `interrupted`.
- Uma execução ativa por projeto na v1. Novos prompts aguardam em fila visível.
- Interprete o stream com tolerância: ignore tipos desconhecidos, trate linhas parciais e encontre `result` pelo campo `type`. Verifique `is_error`.

### Protocolo com o app

Uma mensagem JSON por linha, validada com zod nos dois sentidos. Logs vão só para stderr.

```ts
type Request =
  | { id: number; op: "project.open" }
  | { id: number; op: "project.enable"; history: boolean }
  | { id: number; op: "prompt.submit"; text: string; model?: string; resume?: string }
  | { id: number; op: "prompt.cancel"; promptId: string }
  | { id: number; op: "prompt.list"; cursor?: string }
  | { id: number; op: "graph.get"; promptId: string | null }   // null = whole project
  | { id: number; op: "plan.decide"; planId: string; decision: Decision }
  | { id: number; op: "permission.decide"; requestId: string; allow: boolean; message?: string }
  | { id: number; op: "change.content"; changeId: string }
  | { id: number; op: "change.review"; changeIds: string[]; reviewed: boolean }
  | { id: number; op: "change.assign"; changeId: string; stepId: string }
  | { id: number; op: "files.search"; query: string };

type Decision =
  | { kind: "approve"; stepIds: string[]; droppedCriteria: string[] }
  | { kind: "request_changes"; feedback: string }
  | { kind: "reject" };

type Response = { id: number; ok: true; data: unknown } | { id: number; ok: false; error: { code: string; message: string } };
type Event =
  | { event: "graph.changed"; promptId: string }
  | { event: "run.text"; promptId: string; delta: string }
  | { event: "run.activity"; promptId: string; label: string }
  | { event: "run.state"; promptId: string; status: string };
```

Aprovar só parte das etapas exige que todas as dependências delas também estejam aprovadas ou concluídas. O `core` valida isso, não a interface.

## 7. Identidade visual

O alvo é a nova aba do Ardia no Windows, com abas no topo e tema escuro. O arquivo `trama-visual.html`, entregue com esta especificação, mostra as duas abas do Trama nesse estilo. Copie-o para `docs/design/` e use-o como referência de composição, cor e proporção. Ele é estático: não reaproveite o código dele no app.

As medidas abaixo são pixels CSS, obtidas de uma captura com escala de 125%.

### Janela

```
┌──────────────────────────────────────────────────────────────┐
│ ··· − ▢ ×  (p q r) ╭ Prompt ─────╮  Graph 3   +  ⌄           │ 42 px
├─┬────────────────────────────────┴─────────────────────────┬─┤
│ │ ▤  ‹  ›  ↻                                               │ │ barra
│ │ P12 Login JWT   P11 Tests   P10 Refactor             »   │ │ recentes
│ │                                                          │ │
│ │                         (marca)                          │ │
│ │        ╭──────────────────────────────────────╮          │ │
│ │        │ ✎ What do you want to build?         │          │ │
│ │        │ (↗ Add a file) (my-api)  (Default) ( Go ↵ ) │   │ │
│ │        ╰──────────────────────────────────────╯          │ │
│ │                                                          │ │
└─┴──────────────────────────────────────────────────────────┴─┘
```

| Elemento no Ardia | No Trama |
|---|---|
| Controles da janela, à esquerda | Menu do app, minimizar, maximizar e fechar, na mesma posição |
| Cápsula de sites fixados | Projetos recentes, até quatro, com inicial ou ícone |
| Abas | **Prompt** e **Graph**, fixas. Graph mostra a contagem de etapas aguardando aprovação |
| `+` e seta ao lado | Novo prompt e lista do histórico |
| Barra de navegação | Painel do histórico, prompt anterior, próximo prompt e atualizar |
| Barra de favoritos | Prompts recentes, em uma linha, com `»` para o restante |
| Caixa central | Caixa do prompt |

- **Moldura:** marrom-arroxeada, com 42 px no topo e 9 px nas laterais e embaixo. A faixa superior é a barra de título: use `data-tauri-drag-region` nas áreas vazias.
- **Abas:** 200 px de largura e 39 px de altura. A ativa tem a cor do conteúdo e se une a ele, com cantos superiores de 12 px. A inativa não tem fundo e ganha `--tab-hover` ao passar o mouse.
- **Cápsula de projetos:** 35 px de altura, raio 12, `--pinned`.
- **Conteúdo:** uma única superfície contínua, sem cartões soltos, sombra ou divisória entre as barras e a página.
- **Barra de navegação:** 52 px. **Barra de recentes:** 48 px, texto de 12 px.
- **Janela:** sem decoração nativa no Windows e Linux. No macOS, `titleBarStyle: "Overlay"`, com os botões do sistema no mesmo lugar. Conceda só as permissões de janela usadas.
- Tamanho inicial 1280 × 820, mínimo 880 × 600. Em janelas estreitas, as abas encolhem e os prompts recentes passam para `»`.

### Tokens (`styles/tokens.css`)

```css
:root {
  color-scheme: dark;

  --frame-a: #342527;   --frame-b: #3b3435;
  --page-a: #231b1d;    --page-b: #262323;
  --raised: #2d2d2d;    --raised-2: #383638;
  --pinned: #483a3c;    --tab-hover: #3e3032;
  --line: #45474a;      --line-soft: rgb(255 255 255 / 0.08);
  --fill-hover: rgb(255 255 255 / 0.07);

  --ink: #ffffff;       --ink-2: #cfcdcd;     --ink-3: #ababab;
  --action: #e8d5df;    --on-action: #2a1a22;
  --focus: #e0a9c8;

  --asked: #e0a9c8;     --inferred: #e3b95f;  --constraint: #a9bccb;
  --running: #8ab6f5;   --done: #7fcb95;      --alert: #f5919a;

  --shadow-float: 0 8px 24px rgb(0 0 0 / 0.45);

  --r-control: 8px;  --r-tab: 12px;  --r-panel: 16px;  --r-hero: 30px;  --r-pill: 999px;
  --t-fast: 100ms;   --t-base: 150ms;  --t-slow: 250ms;
  --ease: cubic-bezier(0.22, 1, 0.36, 1);
  --font: "Segoe UI Variable", "Segoe UI", system-ui, "Inter Variable", sans-serif;
  --mono: "Cascadia Code", ui-monospace, "SF Mono", monospace;
}
```

- A v1 tem só o tema escuro. Exponha os tokens ao Tailwind com `@theme inline`; componentes não usam cores literais.
- `--frame-a` a `--frame-b` e `--page-a` a `--page-b` são degradês verticais quase imperceptíveis. Não há outros degradês na interface, exceto na marca.
- Botões são pílulas de 32 px de altura com fundo transparente e contorno `--line`. Só a ação principal da tela é preenchida com `--action`.
- Sombras apenas em menus e painéis flutuantes.
- Cor viva só para estado, tipo de etapa e marca. O restante é neutro e quente.
- Tamanhos: 11 rótulos, 12 secundário, 13 padrão, 15 títulos, 17 caixa central.
- Movimento só para comunicar mudança de estado. Com `prefers-reduced-motion`, use apenas opacidade.
- **Marca:** crie uma própria para o Trama, com fios que se cruzam, legível a 16 px. Na tela inicial, tem cerca de 96 × 76 px e sua base fica escondida atrás da borda superior da caixa. Não use nem adapte o símbolo do Ardia.

## 8. Telas

### Aba Prompt

- A caixa recebe o foco ao abrir o app. Fica centralizada na horizontal, com o topo a cerca de 40% da altura do conteúdo e a marca apoiada atrás da borda superior.
- Fundo `--raised`, contorno `--line` de 1 px, raio 30 e nenhuma sombra. O foco não desenha um anel em volta: o cursor já indica.
- Largura de 652 px, reduzida em janelas estreitas. Altura mínima de 114 px; cresce com o texto até 40% da janela e então rola.
- Texto de exemplo: `What do you want to build?`
- Um ícone à esquerda do texto, como a lupa do Ardia, em `--ink-3`.
- Rodapé da caixa em pílulas. À esquerda, **Add a file** e o projeto. À direita, o modelo e **Go ↵**, com cerca de 100 px. Sem texto, **Go** fica só com contorno; com texto, usa `--action`.
- `Enter` envia, `Shift+Enter` quebra linha, `@` busca arquivos do projeto e `↑` com a caixa vazia recupera o último prompt. Não envie durante composição de IME.
- O rascunho é preservado por projeto.
- Ao enviar, o app abre a aba Graph no novo prompt.
- Sem projeto aberto, a caixa aceita texto e o envio pede a pasta. Na primeira abertura de uma pasta, confirme que o usuário confia nela: `claude -p` executa hooks e servidores MCP do projeto sem perguntar.
- Se faltar o Claude Code, o login ou um Node compatível no WSL, mostre abaixo da caixa o problema e o comando exato que o resolve.

### Aba Graph

Mesma moldura, abas e fundo da aba Prompt. Três áreas na superfície do conteúdo:

```
┌ prompt com trechos marcados ─────────────────────────────┐
│ "Crie um [login com JWT] e [proteja as rotas de admin]"  │
├──────────────────────────────────────────┬───────────────┤
│  P12 ──► S1 ──► S3                       │ Detalhe       │
│     └──► S2 ──┘                          │ etapa, diffs, │
│                                          │ critérios     │
├──────────────────────────────────────────┴───────────────┤
│ Review 3 steps      [Reject] [Request changes] [Approve] │
└──────────────────────────────────────────────────────────┘
```

**Faixa do prompt.** Mostra o texto original com os trechos de cada etapa marcados. Passar o mouse ou focar um trecho destaca a etapa, e vice-versa. Trechos sobrepostos precisam continuar legíveis. As etapas `inferred` aparecem ao lado, em "Inferred by Claude", com o motivo. Prompts longos ficam recolhidos a três linhas.

**Canvas.**

- Layout da esquerda para a direita com dagre: o prompt à esquerda e as etapas segundo as dependências.
- Nó de etapa com 248 px, fundo `--raised`, contorno `--line` e raio 16: rótulo, título em até duas linhas, tipo, estado, critérios cumpridos, arquivos e linhas `+` e `−`.
- Estado sempre com ícone e texto, nunca só cor. A etapa ativa tem contorno `--running` e um pulso suave.
- Aresta sólida para dependência. Aresta tracejada do prompt para etapas `inferred`.
- Nó **Outside the plan**, em `--alert`, só quando existir alteração sem etapa.
- Atualizações não movem nós já posicionados pelo usuário nem alteram o zoom. As posições são salvas por prompt, com opção de restaurar.
- Alternância entre o prompt atual e **All prompts**, que mostra as ligações entre prompts.
- Navegável por teclado: setas entre nós, `Enter` abre o detalhe.

**Enquanto o Claude lê o projeto.** Só o nó do prompt aparece, com a atividade atual, como `Reading src/auth.ts`. As etapas entram juntas quando o plano chega.

**Aprovação.** Barra inferior com **Approve**, **Request changes** e **Reject**. O usuário pode desmarcar etapas e critérios; ao desmarcar uma etapa, as que dependem dela também saem, com aviso. `Ctrl/Cmd+Enter` aprova. Se o app estiver em segundo plano, envie uma notificação do sistema.

**Detalhe.** Painel de 340 px com descrição, trecho ou motivo, escopo, critérios com evidência e arquivos alterados. Cada arquivo abre o diff unificado, com **Mark as reviewed**. Alterações fora do escopo são sinalizadas. Um arquivo fora do plano pode ser atribuído a uma etapa.

**Permissões.** Quando o Claude pedir para executar um comando ou editar fora do escopo, mostre um cartão com o comando ou diff completo e **Allow once** e **Deny**. Nunca corte o comando sem indicar que há mais texto.

**Conclusão.** A resposta final do Claude aparece no detalhe do nó do prompt, em Markdown sanitizado. A barra inferior vira uma caixa compacta para continuar a mesma conversa. Um prompt que só fez uma pergunta mostra o nó do prompt e a resposta.

### Atalhos

| Atalho (`Ctrl` ou `Cmd`) | Ação |
|---|---|
| `1` / `2` | Aba Prompt / Graph |
| `N` | Novo prompt |
| `O` | Abrir projeto |
| `Enter` | Aprovar o plano |
| `.` | Cancelar a execução |
| `B` | Mostrar ou ocultar o painel do histórico |

### Estados obrigatórios

Projeto vazio, carregando, lendo, aguardando aprovação, executando, concluído, respondido sem código, rejeitado, interrompido, falhou, limite de uso atingido e engine desconectado (com botão para reconectar).

## 9. Segurança

- CSP restrita, sem conteúdo remoto. A página não tem acesso a shell nem ao sistema de arquivos.
- O Rust aceita só as operações do protocolo. Processos são iniciados pelo Rust ou pelo engine, nunca pela página.
- Texto do prompt, respostas, nomes de arquivos e diffs são dados não confiáveis: nunca use HTML bruto.
- `project.open` não cria arquivos. Só `project.enable` cria `.trama/`.
- Limite a documentar: os hooks impedem edições normais sem aprovação, mas não são um sandbox. Um comando de shell que o usuário autorizar pode alterar arquivos; o Trama registra o que o git detectar.

## 10. Fases

Cada fase termina com `pnpm check` verde (typecheck, lint, testes, `cargo clippy -- -D warnings`), a CI atualizada e um commit. Não comece a seguinte sem o usuário pedir.

### Fase 0: provar a integração

Monorepo, `core` mínimo, plugin mínimo e um script que simula o app. Sem interface.

- [ ] `claude plugin validate --strict ./plugin` e `claude plugin validate --strict .` passam.
- [ ] Em um projeto git temporário, `claude -p --plugin-dir` carrega os hooks e o servidor MCP, e as ferramentas aparecem como `mcp__plugin_trama_trama__*`. Registre se o MCP já está conectado no primeiro turno; se não estiver, resolva antes de seguir.
- [ ] `plan_propose` espera mais de 3 min, recebe a aprovação gravada por outro processo e o Claude continua no mesmo turno.
- [ ] Uma edição sem etapa ativa é negada; com etapa ativa, é permitida e registrada.
- [ ] `PermissionRequest` permite e nega um comando `Bash` a partir de outro processo.
- [ ] `/trama:on` no terminal ativa o projeto na mesma sessão. Confirme que o hook recebe o texto do comando.
- [ ] Com o plugin também instalado pelo marketplace, os hooks não executam em dobro.
- [ ] Os resultados estão em `docs/architecture.md`. Se algo contradisser este arquivo, pare e apresente opções.

### Fase 1: core, plugin e engine

- [ ] Banco com migrações, regras, ferramentas, hooks e protocolo completos.
- [ ] Testes cobrem ciclos, dependências, aprovação parcial, trecho não encontrado, duas sessões simultâneas, escopo, arquivos sensíveis e falha do banco.
- [ ] O engine executa um prompt do envio à conclusão com um `claude` falso, usado também na CI.

### Fase 2: janela e aba Prompt

- [ ] App abre com a caixa central em foco e envia um prompt real.
- [ ] Tokens, abas, painel do histórico, atalhos e estados de erro funcionam.
- [ ] `pnpm --filter desktop dev` roda no navegador com dados de demonstração.
- [ ] Capturas em 1280 × 820 e 880 × 600, comparadas lado a lado com `docs/design/trama-visual.html`.

### Fase 3: aba Graph

- [ ] Trechos do prompt e etapas se destacam mutuamente.
- [ ] Aprovar, pedir ajustes e rejeitar funcionam de ponta a ponta.
- [ ] O grafo atualiza em até 1 s, sem saltos, com 60 etapas.
- [ ] Diffs, revisão, permissões, alterações fora do plano e continuação da conversa funcionam.

### Fase 4: Windows, WSL e histórico

- [ ] O app Windows abre um projeto em `\\wsl.localhost\Ubuntu\...` e conclui um prompt.
- [ ] O histórico é gravado, importado em outro clone e não contém código.
- [ ] Instaladores incluem o Node e funcionam em uma máquina sem Node, exceto para projetos no WSL e para o plugin usado pelo terminal, que exigem Node no ambiente.

### Fase 5: publicação

- [ ] `ci.yml`: verificação em Linux, Windows e macOS; validação do plugin; `plugin/dist` igual às fontes.
- [ ] `release.yml`: ao receber uma tag `v*`, gera `.msi`/`.exe`, `.dmg` (Apple Silicon e Intel), `.deb`, `.rpm` e `.AppImage`, e publica a release.
- [ ] `bump-version.mjs` mantém a mesma versão em todos os manifestos. O Claude Code só entrega atualizações do plugin quando `version` muda.
- [ ] README em inglês com capturas, instalação do app e `/plugin install trama --marketplace marciocadev/trama`.
- [ ] `claude plugin validate ./plugin --profile directory --strict` passa. Isso exige um README do plugin com mais de 40 palavras e um ícone PNG quadrado de 512 a 2048 px.

O marketplace do próprio repositório é atualizado a cada release. O diretório da Anthropic exige um primeiro envio manual em https://claude.ai/directory/manage, com plano pago; a CI não faz esse envio.

## 11. `CLAUDE.md` do repositório

Gere na Fase 0, em inglês, com no máximo 60 linhas: visão geral em um parágrafo, mapa dos pacotes, comandos, e estas regras:

- SQL only in `packages/core`; `invoke` only in `apps/desktop/src/lib/tauri.ts`.
- Rust holds no business rules.
- Never expose approve, reject or review to the model.
- Rebuild `plugin/dist` after changing `core` or `plugin-src`.
- No literal colours in components; use the tokens.
- Read the React Flow 13 migration guide before touching the graph.
- Ardia is a visual reference only: never copy its code or assets.
