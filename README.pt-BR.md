<div align="center">

# PENA DO REINO DO NORTE

### NORTHREALM FEATHER · 北境灵羽

**Deixe suas ideias voarem.**

`Código aberto` · `Nativo em IA` · `Amigável a LLMs locais` · `Engenharia independente`

***Poder de computação limitado. Imaginação ilimitada.***

[English](README.md) · [简体中文](README.zh-CN.md) · [繁體中文](README.zh-TW.md) · [日本語](README.ja.md) · [한국어](README.ko.md) · [Español](README.es.md) · [Français](README.fr.md) · [Deutsch](README.de.md) · [Português](README.pt-BR.md) · [Русский](README.ru.md)

</div>

---

## Por que este projeto existe

Uma pena é leve, e ainda assim pode voar muito longe com o vento.

O mesmo vale para ideias: ninguém deveria perder a chance de explorar, aprender, criar e tornar real o que imagina, só porque não tem um cluster de GPUs, uma placa de vídeo topo de linha ou um orçamento generoso de nuvem.

O Feather não precisa ser a IA mais poderosa do mundo. Precisa ser aquilo que leva *o seu* pensamento mais longe do que você chegaria sozinho.

O Feather não destaca o quão poderoso é um modelo, nem o quão caro o hardware precisa ser. O que ele afirma é isto: **não importa quanta computação você tenha, você nunca deveria perder a chance de explorar, criar e realizar as suas próprias ideias.**

> **Uma pena é leve. O pensamento não tem peso. A criação não deveria ter fronteiras.**

---

## Marca

**Missão**

> Que as ideias sejam tão livres quanto uma pena. Que a criação deixe de ser limitada pelo poder de computação.
>
> Northrealm Feather carrega suas ideias e as faz voar mais longe.

**Slogan**

> **Pense leve. Vá longe.**
>
> *Let your ideas take flight.*

**Nomenclatura**

| Item | Nome |
|---|---|
| Nome completo (chinês) | 北境灵羽 |
| Nome completo (inglês) | NORTHREALM FEATHER |
| Nome curto (chinês) | 灵羽 |
| Produto | Feather Agent |
| Motor central | Feather Core |
| Nome de engenharia | Northrealm Feather |

**A família Northrealm**

| Produto | O que representa |
|---|---|
| 北境灵典 · CODEX | Que o conhecimento se torne poder |
| 北境灵枢 · NEXUS | Que a inteligência amplie o possível |
| 北境灵导 · LINGDAO | Que a gestão volte à ordem |
| **北境灵羽 · FEATHER** | **Que as ideias voem longe** |

---

## O que é o Feather

Um **Agent Harness** leve, de propósito geral, desenvolvido de forma totalmente independente.

- Roda em **processo único**: sem servidor de banco de dados, sem daemon persistente, sem contêiner.
- **Independente de modelo**: funciona com modelos de nuvem de alto desempenho e com modelos locais pequenos em GPUs de consumo.
- **Projetado para restrições reais**: VRAM limitada, pesos quantizados, KV cache pequeno, janelas de contexto de 8K–32K.
- **Três motores centrais**: lógica de execução, hierarquia de tarefas e controle de atenção.

O valor do Feather não é um modelo mais inteligente, mas **extrair mais trabalho real da inteligência que o modelo já possui**: menos tokens, menos prefill repetido e mais tarefas concluídas.

## O que o Feather não é

- Não é um cliente de chat embrulhando uma API de modelo.
- Não é um invólucro fino sobre outro framework de agentes.
- Não é um marketplace de plugins, uma plataforma corporativa nem um simulador de sociedade multiagente.
- Não é fork, tradução ou reempacotamento de qualquer produto de agentes existente.

Arquitetura, fronteiras de módulos, estruturas de dados e código são implementação própria do Feather.

---

## Objetivos

### Objetivo 1 — Um núcleo de agente generalista realmente bom

Concluir um Agent Harness capaz de **rodar de forma independente, trabalhar por longos períodos e continuar executando tarefas complexas**.

O Feather não é um cliente de chat para um modelo, nem uma aplicação periférica que precise de outro framework de agentes para funcionar.

Ele precisa ter seu próprio **motor de execução, mecanismo de chamada de modelos, mecanismo de organização de tarefas, mecanismo de controle de atenção, mecanismo de gestão de estado e mecanismo de recuperação de falhas**.

### Objetivo 2 — Execução eficiente com poucos recursos

| O que o usuário enfrenta | O que o Feather deve resolver |
|---|---|
| VRAM insuficiente | Reduzir contexto e concorrência desnecessários |
| Prefill lento | Evitar entrada repetida e recálculo |
| Decode lento | Cortar saída inútil e raciocínio desnecessário |
| KV cache pequeno | Elevar a utilização efetiva do contexto |
| Baixa precisão de KV cache | Reduzir interferência em contextos longos |
| Baixa precisão de quantização | Melhorar aderência a instruções e confiabilidade de ferramentas |
| Modelos pequenos limitados | Reduzir a carga cognitiva de cada tarefa |
| Tarefas longas que se interrompem | Persistência de estado e recuperação confiáveis |
| Esquecimento após compactação | Maior fidelidade ao compactar o contexto |
| O modelo repete as mesmas ações | Detectar loops ineficazes e trabalho duplicado |

---

## Estado atual

> **Fase 0 — Definição de arquitetura e preparação de engenharia.**
> **Ainda não existe um agente executável. Esta página não afirma nenhuma funcionalidade sem evidência de execução real.**

| Fase | Conteúdo | Estado |
|---|---|---|
| 00 | Arquitetura, stack técnico, fronteiras de módulos, linha de base | **em andamento** |
| 01 | Núcleo do agente: chamadas ao modelo, loop de execução, streaming, ferramentas básicas | planejado |
| 02 | Confiabilidade: persistência, classes de erro, retentativas, cancelamento, recuperação | planejado |
| 03 | Hierarquia de tarefas: decomposição, isolamento de contexto, retorno de resultados | planejado |
| 04 | Controle de atenção: orçamento de tokens, admissão, poda, compactação, restauração | planejado |
| 05 | Otimização para baixos recursos: janelas de 32K, modelos pequenos, quantização, reuso de cache | planejado |
| 06 | Superfície mínima de produto: CLI/UI, configuração de modelos, sessões, estado de execução | planejado |
| 07 | Testes de estresse de longa duração: execução contínua, injeção de falhas, detecção de vazamentos | planejado |
| 08 | Comparação com harnesses comparáveis em condições idênticas | planejado |
| 09 | Lançamento oficial em código aberto | planejado |

---

## Princípios de engenharia

1. **Correção da tarefa** acima de tudo.
2. **Estabilidade de execução** antes de velocidade.
3. **Vazão real de tarefas** antes de números de tokens.
4. **Eficiência de tokens e KV cache** antes de elegância arquitetural.
5. **Overhead do próprio framework** deliberadamente pequeno.
6. **Polimento da superfície** por último.

Regras não negociáveis:

- O modelo dizer "concluído" não é evidência de que a tarefa foi concluída.
- Resultado de ferramenta desconhecido nunca é reexecutado às cegas: primeiro se verifica o efeito colateral.
- "Definido", "implementado", "conectado", "executado", "verificado" e "entregue" são seis estados distintos; não os confundimos.

---

## Licença

**A definir.** A preferência atual é a [Apache License 2.0](https://www.apache.org/licenses/LICENSE-2.0). Nenhum arquivo de licença é incluído antes da decisão formal.

---

<div align="center">

**Feito para todos. Otimizado para o hardware que você já tem.**

*Um presente para a comunidade de IA de código aberto.*

**Poder de computação limitado. Imaginação ilimitada.**

</div>

---

## Green release (portable, zero-install)

**Unzip. Double-click `Start.cmd`. That is the entire installation.**

No `npm install`, no Python, no Java, no database server, no daemon, no container, no admin rights,
no PATH changes, no registry writes. Feather bundles its own pinned Node.js runtime and derives every
path from **where the program lives** — so it runs from a Chinese path, a path with spaces, another
drive, or any working directory, and keeps its config and history when the folder is moved.
There are **zero third-party application dependencies**, and the program still starts when the
model service is offline.
