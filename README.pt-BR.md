<div align="center">

# PLUMA DO REINO DO NORTE

### NORTHREALM FEATHER · 北境灵羽

**Deixe suas ideias alçarem voo.**

**有限算力，无限思想。**
*Limited computing power. Unlimited imagination.*

`Código aberto` · `Leve` · `Eficiente em recursos` · `Modelos locais primeiro`

</div>
<p>
  <img alt="License" src="https://img.shields.io/badge/License-Apache--2.0-blue.svg">
  <img alt="Node.js" src="https://img.shields.io/badge/Node.js-%3E%3D22-purple.svg">
  <img alt="Dependencies" src="https://img.shields.io/badge/Dependencies-Zero-brightgreen.svg">
  <img alt="Deployment" src="https://img.shields.io/badge/Deployment-Portable-blueviolet.svg">
  <img alt="GUI" src="https://img.shields.io/badge/GUI-Built--in-orange.svg">
  <img alt="Models" src="https://img.shields.io/badge/Models-OpenAI--compatible-green.svg">
  <a href="https://github.com/y2kwadang666666/Northrealm-Feather/releases/latest"><img alt="Baixar" src="https://img.shields.io/badge/Baixar-v0.95.0%20%C2%B7%20Windows%20x64-2ea44f?style=for-the-badge&logo=windows&logoColor=white"></a>
</p>


[English](README.md) · [简体中文](README.zh-CN.md) · [繁體中文](README.zh-TW.md) · [日本語](README.ja.md) · [한국어](README.ko.md) · [Español](README.es.md) · [Français](README.fr.md) · [Deutsch](README.de.md) · [Português](README.pt-BR.md) · [Русский](README.ru.md)

---

<div align="center">

## Uma base local de Agent leve, construída para a GPU que você já tem.

</div>


**Northrealm Feather é uma base local de Agent pura para desenvolvedores** — um runtime
limpo, rápido e estável que cuida de compreensão, planejamento, memória, agendamento e
execução. Não é uma coleção de funções embutidas, mas uma base enxuta que programadores
ampliam com suas próprias ferramentas por meio de uma interface de extensão unificada.
Dois públicos:

- **Usuários domésticos / entusiastas:** instalar, apontar para um modelo local, usar.
  Nenhuma configuração além de um serviço de modelo.
- **Programadores:** uma base de Agent estável, rápida e mínima para desenvolvimento local.
  Escreva suas próprias ferramentas, conecte-as, estenda — sem tocar no núcleo.

**Otimizado de ponta a ponta para modelos de baixa precisão (Q4/Q5/Q8), GPUs de consumo
(6–8 GB VRAM) e caches KV pequenos (4K–8K de contexto de trabalho).** Sem datacenter,
sem janela de 128K, sem dependência de fornecedor. Feather é ajustada para que um modelo
de 9B quantizado em um PC doméstico complete trabalho de engenharia real em segundos —
não em minutos.


## Capturas de tela

| Chat novo | Conversa |
|---|---|
| ![Chat novo](docs/screenshots/en/01-new-chat.png) | ![Conversa](docs/screenshots/en/02-conversation.png) |

| Configurações | Seletor de modelo |
|---|---|
| ![Configurações](docs/screenshots/en/03-settings.png) | ![Seletor de modelo](docs/screenshots/en/04-model-menu.png) |
| Champion mode | Dual-Agent (Developer + Reviewer) |
|---|---|
| ![Champion mode](docs/screenshots/en/05-champion.png) | ![Dual-Agent](docs/screenshots/en/06-dual-agent.png) |

---

## Por que o Feather

- **Inicia em ~250 ms.** Sem instalar dependências nem compilar: uma pasta, clique duplo e pronto.
- **Roda em uma GPU doméstica.** Projetado para placas de 6–8 GB, modelos quantizados e contexto de trabalho reduzido.
- **Zero dependências.** Um runtime Node.js incluído e JavaScript puro, sem framework ou banco de dados.
- **Lembra entre sessões.** Histórico datado e notas do projeto ficam em disco, independentes do tamanho do contexto.
- **Funciona com qualquer modelo.** Qualquer endpoint compatível com OpenAI, local ou na nuvem, sem dependência de fornecedor.

- **Protege seu serviço de modelo.** Feather trata o backend de modelo como uma capacidade externa que nunca deve derrubar. Detecta o perfil de cada backend (Ollama / llama.cpp / vLLM / nuvem / desconhecido) e adapta a intensidade das requisições; recusa-se a iniciar, parar, reiniciar, matar ou reconfigurar um serviço de modelo — essa decisão pertence ao usuário.
- **Protege seu ambiente.** A carga é regulada por backend: Ollama começa conservador, llama.cpp moderado, vLLM com alta vazão, backends desconhecidos conservador. A degradação é rápida, a promoção lenta e observada; a experiência operacional por backend é persistida em um pequeno arquivo local, para que uma reinicialização retome com cautela.
- **Nunca se desvia dos objetivos do seu projeto.** As restrições do projeto vivem no prompt do sistema (uma camada permanente, nunca evadida) e no disco (requisitos superados são marcados como inválidos, não apagados). Mesmo após 10.000 mensagens, os objetivos do projeto são mantidos — as restrições são protegidas por arquitetura, não pela memória do modelo.

**Feito para a GPU de consumo que você já tem.** O Feather é um **Agent Harness** universal
pensado para um PC doméstico comum, não para um datacenter: **6–8 GB de VRAM**, um **modelo
quantizado** (Q4/Q5/Q8), um **KV cache quantizado** e um **KV cache pequeno** (4K–8K de
contexto realmente usado em vez de 128K nominais). Tudo é ajustado dentro desses limites para um
único objetivo: **velocidade**. Continua totalmente independente de modelo — qualquer endpoint
compatível com OpenAI, local ou em nuvem — mas modelos locais em hardware modesto são o alvo
principal de projeto, não um acréscimo posterior.

**Pureza por construção.** Zero dependências de aplicação, sem `npm install`, sem framework web,
sem Electron, sem daemon de banco de dados, sem contêiner, sem instalador, sem escrever no
registro, sem alterar o PATH. O produto inteiro é uma pasta que inicia instantaneamente: um
runtime Node.js próprio com versão fixa mais JavaScript puro. Nada mais — sem plugins, sem
telemetria, sem serviços em segundo plano.


## Funcionalidades

- **Núcleo de agente independente.** Um ciclo completo de chamadas ao modelo, com streaming, execução de ferramentas e gestão de estado de tarefas — nenhum framework externo de agentes é necessário.
- **Independente do modelo.** Funciona com qualquer endpoint de modelo compatível com o OpenAI (local ou nuvem); modelos locais são um caso de uso de primeira classe, não um acréscimo posterior.
- **Hierarquia de tarefas.** Decompõe trabalho complexo em subtarefas que executam em contextos isolados, mantendo uma única janela livre de detalhes irrelevantes. Subtarefas herdam as permissões, o sinal de cancelamento e o orçamento da tarefa pai e devolvem os resultados a ela.
- **Controle de atenção.** Constrói cada solicitação ao modelo por meio de um único construtor de contexto que aplica um orçamento de tokens, protege os objetivos e as restrições do usuário, deduplica a saída repetida de ferramentas e — somente quando o recorte determinístico é insuficiente — recorre a um resumo semântico.
- **Execução confiável.** Um modelo de tarefas em sete estados, recuperação segura de efeitos colaterais (uma chamada de ferramenta não resolvida nunca é reexecutada às cegas), cancelamento que elimina a árvore de processos filhos e uma política de comandos que rejeita comandos perigosos antes de sua execução.
- **Persistência de sessão.** Sessões são armazenadas como logs de eventos somente de acréscimo (append-only); uma tarefa pode ser retomada após uma interrupção, preservando o trabalho já concluído.
- **Despliegue portátil.** Uma única pasta com um runtime Node.js embutido. Sem instalador, sem gerenciador de pacotes, sem privilégios de administrador.

## Início rápido

O Feather é distribuído como um programa portátil. Baixe o arquivo de release, descompacte-o e execute `Start-GUI.cmd` (Windows) ou `node app/cli/main.mjs` (se você já tem Node.js 22+):

```
node app/cli/main.mjs doctor                       # reporta o runtime, a configuração e os modelos disponíveis
node app/cli/main.mjs run "Leia a pasta src/ e resuma o que este projeto faz"
node app/cli/main.mjs run "Escreva fizzbuzz.mjs, execute-o e confirme as primeiras 15 saídas"
node app/cli/main.mjs chat                         # sessão interativa
node app/cli/main.mjs resume <id-da-tarefa>        # retoma uma tarefa interrompida
node app/cli/main.mjs log <id-da-sessão>           # inspeciona o log de eventos de uma sessão
```

### Configuração

Edite `config/feather.json`. Você pode definir vários endpoints de modelo e selecionar um em tempo de execução:

```jsonc
{
  "activeModel": "local",              // entrada atualmente ativa em "models"
  "models": [
    {
      "name": "local",
      "baseURL": "http://127.0.0.1:11434/v1",   // qualquer endpoint compatível com o OpenAI
      "modelId": "qwen3-8b",       // nome do modelo, conforme reportado pelo seu serviço
      "contextWindow": 32768,      // janela de contexto lógica que o harness visa
      "maxOutputTokens": 4096,
      "timeoutMs": 120000
    }
  ],
  "maxSteps": 12,                    // orçamento de passos por tarefa
  "language": "auto"                 // "zh" | "en" | "auto"
}
```

Por padrão, `baseURL` aponta para um servidor Ollama local (`http://127.0.0.1:11434/v1`). O comando `Doctor` lista os modelos expostos pelo seu endpoint configurado, para que você possa copiar o nome exato do modelo. O serviço de modelos é uma capacidade externa fornecida pelo usuário: o Feather inicia e permanece utilizável (sessões, configuração e logs) mesmo quando ele está offline.

## Arquitetura

O Feather é um processo único ESM em Node.js 22+, sem nenhuma dependência de terceiros.

```
cli/main.mjs                 ponto de entrada: run / resume / chat / sessions / log / doctor
  core/loop.mjs              loop do agente: monta contexto → chama modelo → executa ferramentas → continua
    core/context.mjs         construtor de contexto (orçamento, conjunto de trabalho, dedupe, compactação)
    core/budget.mjs          estimativa de tokens e planejamento de orçamento
    core/state.mjs           máquina de estados da tarefa
    models/gateway.mjs       chamadas ao modelo em streaming, classificação de erros, reprocesso limitado
    tools/registry.mjs       execução de ferramentas, tempo limite, cancelamento, orçamento de saída
    tools/fs.mjs             ferramentas de arquivos (listar / ler / escrever / editar / buscar)
    tools/terminal.mjs       execução de comandos (cancelável, derrubada da árvore de processos)
    storage/session.mjs      persistência de sessão (log de eventos + artefatos)
  core/task.mjs              hierarquia de tarefas (subtarefas em contexto isolado)
  runtime/paths.mjs          guarda de caminhos do workspace (fail-closed)
  runtime/policy.mjs         política de permissão de comandos (lista de negação, guarda pré-execução)
```

Os contratos completos dos módulos — estados, formatos de dados, semântica de erros e as regras de camadas de contexto — estão documentados em [docs/CORE_CONTRACTS.md](docs/CORE_CONTRACTS.md).

## Memória

O Feather mantém a memória em disco e carrega apenas o que a tarefa atual precisa, de modo que a capacidade de memória é independente da janela de contexto do modelo. A experiência de longo prazo é arquivada por data a partir do log de eventos da sessão (somente acréscimo), e a continuidade do projeto fica em uma estrutura de três níveis (visão geral, índice de módulos, notas por módulo). A cada execução, a memória relevante do projeto é carregada no prompt do sistema e o resultado é gravado ao final. O modelo pode usar a ferramenta `search_memory` para consultar sessões passadas e notas do projeto sob demanda.

Diferenças em relação às abordagens comuns:

- **Sem banco vetorial, embeddings ou serviços extras.** A memória é o log de eventos existente mais arquivos Markdown simples; a busca é determinística e roda na CPU, sem dependências de terceiros.
- **Não é um buffer de resumo de tamanho fixo.** O histórico não é comprimido em um único parágrafo rolante; permanece em arquivos datados e é recuperado quando necessário, de forma que trabalho antigo não consome orçamento de contexto.
- **O estado do projeto sobrevive às sessões.** Convenções, estrutura de módulos e requisitos registrados são recarregados em uma nova sessão, sem precisar reconstruí-los da conversa a cada vez.
- **Memória é dado, não instrução.** A memória carregada é apresentada como material de referência, não como diretriz; instruções explícitas do usuário sempre têm prioridade.

## Desempenho e uso de recursos

Medido em um desktop comum com GPU de consumo; a latência se refere aos endpoints da interface local, e os tempos a uma mesma tarefa de 8K sob duas configurações. Os números vêm de execuções deste repositório e são reproduzíveis.

### Latência da interface local (p50 / p95, ms)

```mermaid
xychart-beta
    title "Local GUI endpoint latency (ms)"
    x-axis ["page", "app.js", "style.css", "config", "list sessions", "create session"]
    y-axis "milliseconds" 0 --> 6
    bar [1.0, 1.4, 1.1, 0.6, 0.8, 3.0]
    line [2.0, 2.2, 1.9, 0.8, 0.9, 5.2]
```

### Estabilidade de prefixo: mesma tarefa de 8K, duas disposições

```mermaid
xychart-beta
    title "Prefix reuse rate by list position"
    x-axis ["original position", "end of request"]
    y-axis "percent" 0 --> 100
    bar [44.1, 54.7]
```

Mover a lista de remoção para o fim da requisição elevou a reutilização de prefixo de 44,1% para 54,7% e reduziu o tempo da tarefa de 27,2 s para 20,6 s (−24%). Em 16K, a reutilização dentro da tarefa chegou a 81,9%.

### Vazão de tarefas

```mermaid
xychart-beta
    title "Tasks completed per run (9B, local)"
    x-axis ["8-task eval", "10-task stability", "30-task long session", "20-task resource audit"]
    y-axis "tasks" 0 --> 35
    bar [8, 10, 30, 20]
```

| Execução | Tarefas | Tempo total | Média / tarefa | p50 | p95 | Falhas |
|---|---|---|---|---|---|---|
| Linha base de capacidade (6 categorias) | 12 | 88,5 s | 7,4 s | 6,6 s | 12,6 s | 0 |
| Estabilidade, 10 tarefas | 10 | 67,6 s | 6,8 s | — | — | 0 |
| Sessão longa, 30 tarefas | 30 | 106,1 s | 3,5 s | — | — | 0 |
| Auditoria de recursos, 20 tarefas | 20 | — | — | — | — | 0 |
| Avaliação de 8 tarefas (T01–T08) | 8 | 50,0 s | 6,2 s | 6,2 s | 14,3 s | 0 |

30 tarefas consecutivas em uma sessão são concluídas em **106 s** (3,5 s de média), com **0 estouro de contexto, 0 paradas sem progresso, 0 falhas** e uma diferença de RSS de 24,7 MiB ao longo de toda a execução.

### Capacidade de modelo pequeno (qwen3.5:4b, 4B)

| Cenário | Resultado |
|---|---|
| Recuperação de projeto entre sessões | PASS |
| Trabalho entre módulos | PASS |
| Mudança de requisito no meio da tarefa | PASS |
| Cadeia longa complexa em uma única tarefa (8 passos) | PASS |
| Falha de ferramenta → auto-reparação | PASS |
| Objetivo alcançado: sem edições spurious | PASS |

Um modelo quantizado de 4B completa trabalho de engenharia em várias etapas — leitura, edição, execução, verificação — com 0 serviços externos.

### Recuperação de memória (qwen3.5:4b)

| Cenário | Resultado |
|---|---|
| Recuperação de projeto entre sessões (R01) | PASS |
| Contexto entre módulos (R02) | PASS |
| Mudança de requisito (R03) | PASS |

### Pegada de recursos

| Métrica | Valor |
|---|---|
| Crescimento de RSS em 20 tarefas | 3,2 MiB no total (~160 KB / tarefa) |
| Crescimento de heap em 20 tarefas | 680 KB no total (~34 KB / tarefa) |
| Recuperação em ocioso após GC | 12 KB RSS, 22 KB heap |
| RSS em sessão de 30 tarefas | 53,7 → 79,6 MiB (delta de 24,7 MiB) |

### Aceitação multi-backend (v0.5.0)

O harness foi exercitado contra quatro backends locais, cada um através do próprio `chatStream` do Feather (não HTTP cru): descoberta de modelo, detecção de perfil, uma pergunta real, uma chamada de ferramenta, streaming e uma verificação de saúde. Os quatro passaram com 0 anomalias.

| Classe de backend | Classe de modelo | Perfil detectado | Q&R | Chamada de ferramenta | Saúde |
|---|---|---|---|---|---|
| Ollama (processo único) | 9B, Q4 | ollama / conservador | 1624 ms | 1121 ms | 207 ms |
| vLLM (servidor por lotes) | 27B denso | vllm / alta vazão | 317 ms | 527 ms | 22 ms |
| llama.cpp (MTP) | 27B denso, PQ2_0, 240K ctx, especulativo | llama-cpp / moderado | 648 ms | 607 ms | 75 ms |
| Strata (MoE) | QWEN4 35B MoE, 256K ctx, 8070 especialistas | llama-cpp / moderado | 1768 ms | 4559 ms | 11 ms |

Q&R é uma pergunta factual curta ("responda só com o número"); a chamada de ferramenta é uma requisição `get_weather`; saúde é uma ida-e-volta da lista de modelos. O backend MoE é o mais lento na primeira requisição a frio (os especialistas são carregados na VRAM), mas atinge 111–127 tok/s após o cache; o vLLM é o mais estável (108 / 115 / 115 ms em três requisições consecutivas, ~7 ms de variação).

### Latência end-to-end do agente (backend MoE, v0.5.0)

Cinco tarefas representativas, executadas duas vezes cada (R1 = a frio, R2 = cache quente) através do AgentLoop completo (construção de contexto → chamada ao modelo → execução de ferramentas → verificação):

| Tarefa | R1 total | R2 total | R2 TTFT | R2 tok/s | Resultado |
|---|---|---|---|---|---|
| Pergunta simples | 163 ms | 46 ms | 30 ms | 43,5 | PASS |
| Raciocínio | 851 ms | 57 ms | 34 ms | 35,1 | PASS |
| Geração de código | 1178 ms | 161 ms | 27 ms | 111,8 | PASS |
| Chamada de ferramenta | 1711 ms | 241 ms | 25 ms | 112,0 | PASS |
| Saída longa (107 tok) | 2729 ms | 846 ms | 24 ms | 126,5 | PASS |

10 / 10 com sucesso; total médio 798 ms, TTFT médio 338 ms, 40,5 tok/s agregados. O TTFT com cache quente permanece abaixo de 35 ms, portanto o overhead do harness (streaming, controle de carga, convergência de ferramentas) é desprezível frente ao tempo do modelo.

### A memória não se desvia (v0.5.0)

Os objetivos do projeto são mantidos em dois lugares que a camada de remoção nunca toca: o prompt do sistema (permanente) e o armazenamento do projeto em disco (requisitos superados são marcados como inválidos, não apagados). Um teste de estresse do construtor de contexto confirma a garantia:

| Mensagens de tarefas antigas no histórico | Tempo de construção | Requisição final | Removidos | Objetivo do projeto mantido |
|---|---|---|---|---|
| 500 | 40 ms | 484 tok | 63K tok | sim |
| 1.000 | 59 ms | 485 tok | 127K tok | sim |
| 5.000 | 182 ms | 505 tok | 675K tok | sim |
| 10.000 | 354 ms | 507 tok | 1,36M tok | sim |

Após 10.000 mensagens de histórico, a requisição de saída ainda é ~507 tokens e as restrições do projeto estão intactas — o modelo nunca é pedido para "lembrar" o objetivo, pois o objetivo vive na camada protegida, não no histórico de mensagens. Uma mudança de requisito invalida a entrada antiga em disco (ela não volta na leitura seguinte), e uma contra-sugestão do modelo nunca é promovida a um requisito de usuário registrado. 31 testes determinísticos cobrem esses caminhos; 388 / 388 passam.

O Feather foi projetado para aumentar a utilização efetiva da inteligência que um modelo já possui, em vez de exigir um modelo maior:

- **Menos tokens desperdiçados.** A deduplicação agrupa saídas de ferramentas idênticas byte a byte; o conjunto de trabalho ativo mantém o trabalho recente e elimina apenas detalhes mais antigos e recuperáveis; um resumo semântico só é acionado quando o recorte determinístico não consegue satisfazer o orçamento.
- **Estabilidade do prefixo.** O prompt de sistema estável byte a byte permite que o backend do modelo reutilize o prefixo do KV cache entre solicitações. Cada solicitação registra um hash do prefixo como um indicador de estabilidade do prefixo lógico (não uma métrica de acertos físicos no cache).
- **Trabalho limitado.** Um orçamento de passos por tarefa e um detector de falta de progresso interrompem loops improdutivos em vez de deixá-los correr até o limite.

Os números exatos para cada ambiente dependem do modelo e do hardware em uso; o projeto registra linhas de base medidas em seus materiais de auditoria interna.

## API de extensão (v0.8.0)

v0.8.0 define a **interface de extensão de ferramenta genérica**. Programadores podem registrar ferramentas personalizadas como arquivos ES Module autônomos — sem modificação do núcleo, sem recompilar, sem framework de plugins.

### Contrato do módulo

Cada extensão é um arquivo `.mjs` colocado no diretório de extensões (por padrão `~/.feather/data/extensions/`, sobrescrevível via `FEATHER_EXTENSIONS_DIR`):

```javascript
export default {
  name: 'my_tool',           // identificador único (snake_case)
  description: 'What it does.',  // o modelo lê isto para decidir quando chamá-lo
  parameters: {              // subconjunto do JSON Schema
    type: 'object',
    properties: {
      input: { type: 'string', description: 'Input' },
    },
    required: ['input'],
  },
  sideEffect: false,        // true = pode modificar o estado externo
  timeoutMs: 30000,         // tempo de execução (padrão 30 s)

  async handler(args, ctx) {
    // args: parâmetros validados do modelo
    // ctx:  { workspace: { resolve(path), root }, signal, dataDir }
    return { content: 'result text sent back to the model' };
  },
};
```

### O que o Feather fornece

| Preocupação | Tratado por |
|---|---|
| Descoberta | Varredura dos arquivos `.mjs` na inicialização (ordenada, determinística) |
| Registro | `registry.register()` — mesmo caminho das ferramentas embutidas |
| Validação de parâmetros | Subconjunto do JSON Schema (type / required / enum) |
| Execução | Executor unificado: timeout / cancelamento / orçamento de saída |
| Entrega do resultado | Resultado estruturado → mensagem de ferramenta → o modelo vê na próxima etapa |
| Isolamento de erros | Um módulo quebrado não bloqueia os outros nem a inicialização |
| Conflito de nome | Ferramentas embutidas nunca são sobrescritas (Fail-Closed) |

### O que o Feather **não** fornece

- Marketplace de plugins, gerenciador de dependências ou resolver de versões
- Permissões multiusuário ou controle de acesso empresarial
- Recarga a quente ou observador em segundo plano
- Sandbox em nível de SO (extensões rodam com os próprios privilégios do processo — são código de confiança que você escreveu ou instalou deliberadamente) |

### Fluxo de trabalho do desenvolvedor

```bash
# 1. Coloque sua ferramenta no diretório de extensões
cp my-tool.mjs ~/.feather/data/extensions/

# 2. Reinicie o Feather — a ferramenta é registrada automaticamente
#    stderr: [ext] my-tool.mjs: tool "my_tool" registered

# 3. O modelo agora a vê e pode chamá-la
$ feather run "Use my_tool to process report.csv"
```

Referência completa: [docs/EXTENSION_DEVELOPMENT.md](docs/EXTENSION_DEVELOPMENT.md).
Exemplo funcional: [examples/extensions/file-info.mjs](examples/extensions/file-info.mjs).


### v0.9.0 — 4-Group Adaptive Benchmark (qwen38-27b-vllm, 12/15)

Four groups × three file tiers (S=2 files, M=6 files, L=15 files), each run through
the full AgentLoop with `--no-adaptive` (deterministic path, no subtask delegation):

| Group | Config | S (2 files) | M (6 files) | L (15 files) |
|---|---|---|---|---|
| A | layering off, attention off | 14054 tok, 2 req, PASS | 15727 tok, 2 req, PASS | 19619 tok, 2 req, PASS |
| B | layering on, attention off | 14630 tok, 2 req, PASS | 16303 tok, 2 req, PASS | 20110 tok, 2 req, PASS |
| C | layering off, attention on | 14054 tok, 2 req, PASS | 15727 tok, 2 req, PASS | 19619 tok, 2 req, PASS |
| D | all on | 14630 tok, 2 req, PASS ×3 | 16303 tok, 2 req, PASS ×3 | 20110 tok, 2 req, PASS ×3 |

D vs A token overhead: **2–4%** (was 7–14% on 12/06 baseline). D group ran 3× per tier
for stability; all 18 runs passed with 0 failures, 0 subtasks, 0 compactions.
TTFT: 97–258 ms (warm), first request 468–1620 ms (cold).

### v0.9.0 — B-E Benchmark (qwen3.5:9b Ollama, 12/15)

Baseline (layering off) vs adaptive (layering auto), S (2 files) and L (8 files), 3 runs each:

| Run | Config | Tier | Avg Token | Avg Requests | Median Wall | Median Cached | Success |
|---|---|---|---|---|---|---|---|
| AS | baseline | S (2) | 28792 | 3 | 6041 ms | 25980 | 3/3 |
| AL | baseline | L (8) | 242435 | 9 | 21288 ms | 226116 | 3/3 |
| ES | adaptive | S (2) | 29935 | 3 | 5904 ms | 27126 | 3/3 |
| EL | adaptive | L (8) | 251019 | 9 | 21399 ms | 234711 | 3/3 |

Adaptive mode adds **~4% tokens** (ES vs AS: 29935 vs 28792; EL vs AL: 251019 vs 242435)
for the layering overhead. Wall time is within 2% between baseline and adaptive.
TTFT after cold start: 112–215 ms (S), 118–276 ms (L). Cached tokens: 85–93% of prompt.
All 12 runs passed, 0 failures, 0 compactions, 0 subtasks.


## Roadmap
- **v0.95.0** — Lançamento de fluxos de trabalho de engenharia. Adicionou inteligência de código: busca de símbolos, consulta de definição e referências, análise de dependências entre arquivos e análise estática de impacto do grafo de chamadas. Adicionou edição precisa: correspondência exata de texto, edições de múltiplas ocorrências e edição em lote de vários arquivos com recuperação por checkpoint. Adicionou snapshots de arquivos a nível de tarefa, com revisão de mudanças e reversão por arquivo / por tarefa (na GUI e no CLI). Adicionou descoberta do AGENTS.md do projeto na raiz do workspace e em subdiretórios, limitada aos arquivos a que cada convenção se aplica. Melhorou a renderização no navegador e a captura de tela, além de um feedback básico de ferramentas multimodais. Corrigiu títulos excessivamente grandes na barra lateral do histórico de conversas (os títulos da barra lateral voltam a 12,5 px, enquanto o título do cabeçalho do chat permanece em 15,5 px). Ao reabrir ou atualizar uma conversa, os grupos de chamadas de ferramentas recolhíveis e o relatório de colaboração segmentado são restaurados, com as contagens de sucesso/fracasso derivadas dos resultados estruturados das ferramentas. 1223 testes automatizados passando.
- **v0.9.0** — Major release: dual-Agent collaboration (Developer + Reviewer), AI Champion competition with arbitration, free model role assignment, full GUI internationalization (10 languages), model configuration center, file preview (SVG/HTML/PNG/TXT/JSON with source toggle), adaptive load control, dynamic execution budget, project memory, 1004 automated tests.

- **v0.8.2** — Fundação de criação de documentos nativos lançada: Word (criar / imagens / tabelas / seções), Excel (criar / várias folhas / fórmulas / formatação condicional / **gráficos nativos realmente editáveis** — barras/linhas/rosca), PowerPoint (criar / layouts / imagens / design visual básico), Markdown, HTML, síntese de documentos multi-fonte, modificação de Word existente, leitura de documentos e tratamento de anexos, entrada unificada de ferramenta GUI/CLI/subtarefa. 667/669 testes automatizados, verificado com Microsoft Excel 16 real (5/5 cenários, sem caixa de reparo).
- **v0.8.0** — Geração de documentos: preservação de títulos H1 em Markdown→Word/Excel/PPT, referências de gráficos nativos Excel com nomes de folha corretos, mesclagem multi-fonte com H1 por fonte, modificação de documentos Word (modify_word_doc), 77/77 testes, verificado com MS Office COM.
- **v0.7.0** — Proteção de dados: confiabilidade da lixeira (tolerância EXDEV + verificação de restauração + proteção de metadados + 18 testes de injeção de falhas), verificação de conectividade do proxy Git.
- **v0.6.2** — Lixeira do projeto, proxy Git, interceptação de comandos de exclusão com proteção Git.
- **v0.6.1** — Desenvolvimento Git nativo, ferramenta `http_get`, suporte a proxy (HTTP/HTTPS/SOCKS5).
- **v0.6.0** — API de extensão: interface de ferramenta genérica, documentação para desenvolvedores, exemplos de referência.
- Edição de documentos Office como primeiro caso de extensão comunitária (não no núcleo).
- Ajuste da compactação semântica sob pressão de contexto sustentada.
- GUI mais rica: anexos, arrastar e soltar imagens, e opções de raciocínio por modelo.
- Benchmark comparativo frente a outros harness de agentes sob condições idênticas de modelo e hardware.
- Multi-GPU e backends apenas CPU.


## Contribuir

Issues e pull requests são bem-vindos. A base de código é deliberadamente pequena; preferem-se contribuições que mantenham o núcleo leve e livre de dependências. Consulte [docs/CORE_CONTRACTS.md](docs/CORE_CONTRACTS.md) para as fronteiras dos módulos e o processo de mudanças.

## Licença

**Apache License 2.0. Veja [LICENSE](LICENSE).**

O runtime Node.js embutido é um software de terceiro sob a licença MIT; veja `licenses/THIRD-PARTY-NOTICES.md` no pacote de distribuição.

---

<div align="center">

**Deixe suas ideias alçarem voo.**

*Let your ideas take flight.*

</div>
