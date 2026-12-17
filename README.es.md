<div align="center">

# PLUMA DEL REINO DEL NORTE

### NORTHREALM FEATHER · 北境灵羽

**Que tus ideas alcen vuelo.**

**有限算力，无限思想。**
*Limited computing power. Unlimited imagination.*

`Código abierto` · `Ligero` · `Eficiente en recursos` · `Modelos locales primero`

</div>
<p>
  <img alt="License" src="https://img.shields.io/badge/License-Apache--2.0-blue.svg">
  <img alt="Node.js" src="https://img.shields.io/badge/Node.js-%3E%3D22-purple.svg">
  <img alt="Dependencies" src="https://img.shields.io/badge/Dependencies-Zero-brightgreen.svg">
  <img alt="Deployment" src="https://img.shields.io/badge/Deployment-Portable-blueviolet.svg">
  <img alt="GUI" src="https://img.shields.io/badge/GUI-Built--in-orange.svg">
  <img alt="Models" src="https://img.shields.io/badge/Models-OpenAI--compatible-green.svg">
  <a href="https://github.com/y2kwadang666666/Northrealm-Feather/releases/latest"><img alt="Descargar" src="https://img.shields.io/badge/Descargar-v0.95.0%20%C2%B7%20Windows%20x64-2ea44f?style=for-the-badge&logo=windows&logoColor=white"></a>
</p>


[English](README.md) · [简体中文](README.zh-CN.md) · [繁體中文](README.zh-TW.md) · [日本語](README.ja.md) · [한국어](README.ko.md) · [Español](README.es.md) · [Français](README.fr.md) · [Deutsch](README.de.md) · [Português](README.pt-BR.md) · [Русский](README.ru.md)

---

<div align="center">

## Una base local de Agent ligera, construida para la GPU que ya tienes.

</div>


**Northrealm Feather es una base local de Agent pura para desarrolladores** — un runtime
limpio, rápido y estable que se encarga de comprensión, planificación, memoria, programación
y ejecución. No es una colección de funciones incorporadas, sino una base esbelta que los
programadores amplían con sus propias herramientas mediante una interfaz de extensión unificada.
Dos audiencias:

- **Usuarios domésticos / entusiastas:** instalar, apuntar a un modelo local, usar. Sin
  configuración más que un servicio de modelo.
- **Programadores:** una base de Agent estable, rápida y mínima para desarrollo local.
  Escribe tus propias herramientas, conéctalas, amplía — sin tocar el núcleo.

**Optimizada de extremo a extremo para modelos de baja precisión (Q4/Q5/Q8), GPUs de consumo
(6–8 GB VRAM) y cachés KV pequeños (4K–8K contexto de trabajo).** Sin centro de datos, sin
ventana de 128K, sin dependencia de proveedor. Feather está afinada para que un modelo de 9B
cuantizado en un PC doméstico complete trabajo de ingeniería real en segundos — no en minutos.


## Capturas

| Chat nuevo | Conversación |
|---|---|
| ![Chat nuevo](docs/screenshots/en/01-new-chat.png) | ![Conversación](docs/screenshots/en/02-conversation.png) |

| Ajustes | Selector de modelo |
|---|---|
| ![Ajustes](docs/screenshots/en/03-settings.png) | ![Selector de modelo](docs/screenshots/en/04-model-menu.png) |
| Champion mode | Dual-Agent (Developer + Reviewer) |
|---|---|
| ![Champion mode](docs/screenshots/en/05-champion.png) | ![Dual-Agent](docs/screenshots/en/06-dual-agent.png) |

---

## Por qué Feather

- **Arranca en ~250 ms.** Sin instalar dependencias ni compilar: una carpeta, doble clic y listo.
- **Funciona en una GPU doméstica.** Diseñado para tarjetas de 6–8 GB, modelos cuantizados y un contexto de trabajo reducido.
- **Cero dependencias.** Un runtime de Node.js incluido y JavaScript puro, sin framework ni base de datos.
- **Recuerda entre sesiones.** El historial fechado y las notas del proyecto viven en disco, independientes del tamaño del contexto.
- **Funciona con cualquier modelo.** Cualquier endpoint compatible con OpenAI, local o en la nube, sin dependencia de proveedor.

- **Protege tu servicio de modelo.** Feather trata el backend de modelo como una capacidad externa que nunca debe derribar. Detecta el perfil de cada backend (Ollama / llama.cpp / vLLM / nube / desconocido) y adapta la intensidad de las solicitudes; se niega a iniciar, detener, reiniciar, matar o reconfigurar un servicio de modelo — esa decisión pertenece al usuario.
- **Protege tu entorno.** La carga se regula por backend: Ollama empieza conservador, llama.cpp moderado, vLLM con alto rendimiento, backends desconocidos conservador. La degradación es rápida, la promoción lenta y observada; la experiencia operativa por backend se persiste en un pequeño archivo local, para que un reinicio retome con cautela.
- **Nunca se desvía de los objetivos de tu proyecto.** Las restricciones del proyecto viven en el prompt del sistema (una capa permanente, nunca desterrada) y en disco (los requisitos superados se marcan como inválidos, no se borran). Incluso después de 10.000 mensajes, los objetivos del proyecto se conservan — las restricciones están protegidas por arquitectura, no por la memoria del modelo.

**Diseñado para la GPU de consumo que ya tienes.** Feather es un **Agent Harness** universal
pensado para un PC doméstico normal, no para un centro de datos: **6–8 GB de VRAM**, un
**modelo cuantizado** (Q4/Q5/Q8), una **KV cache cuantizada** y una **KV cache pequeña**
(4K–8K de contexto realmente usado en lugar de 128K nominales). Todo está ajustado dentro de
esos límites hacia un único objetivo: **velocidad**. Sigue siendo totalmente independiente del
modelo — cualquier endpoint compatible con OpenAI, local o en la nube — pero los modelos
locales en hardware modesto son el objetivo principal de diseño, no un añadido posterior.

**Pureza por construcción.** Cero dependencias de aplicación, sin `npm install`, sin framework
web, sin Electron, sin demonio de base de datos, sin contenedor, sin instalador, sin escribir
el registro, sin modificar el PATH. Todo el producto es una carpeta que arranca al instante: un
runtime de Node.js propio con versión fijada más JavaScript puro. Nada más — sin plugins, sin
telemetría, sin servicios en segundo plano.


## Características principales

- **Núcleo de agente independiente.** Un bucle completo de llamadas al modelo con streaming, ejecución de herramientas y gestión de estado de tareas — sin necesidad de ningún framework de agentes externo.
- **Independiente del modelo.** Funciona con cualquier endpoint de modelo compatible con OpenAI (local o nube); los modelos locales son un caso de uso de primera clase, no un añadido posterior.
- **Jerarquía de tareas.** Descompone el trabajo complejo en subtareas que se ejecutan en contextos aislados, manteniendo una única ventana libre de detalles irrelevantes. Las subtareas heredan los permisos, la señal de cancelación y el presupuesto de la tarea padre, y devuelven sus resultados al padre.
- **Control de atención.** Construye cada solicitud al modelo a través de un único constructor de contexto que aplica un presupuesto de tokens, protege los objetivos y restricciones del usuario, deduplica la salida de herramientas repetida y — solo cuando el recorte determinista no es suficiente — recurre a un resumen semántico.
- **Ejecución fiable.** Un modelo de tareas con siete estados, recuperación segura de efectos secundarios (una llamada de herramienta sin resolver nunca se reintenta a ciegas), cancelación que mata el árbol de procesos hijo y una política de comandos que rechaza los comandos peligrosos antes de ejecutarlos.
- **Persistencia de sesión.** Las sesiones se almacenan como registros de eventos append-only; una tarea puede reanudarse tras una interrupción, conservando el trabajo ya completado.
- **Despliegue portable.** Una sola carpeta con un runtime de Node.js incluido. Sin instalador, sin gestor de paquetes y sin permisos de administrador.

## Inicio rápido

Feather se distribuye como un programa portable. Descarga el archivo del release, descomprímelo y ejecuta `Start-GUI.cmd` (Windows) o `node app/cli/main.mjs` (si ya tienes Node.js 22+):

```
node app/cli/main.mjs doctor                       # informa sobre el runtime, la configuración y los modelos disponibles
node app/cli/main.mjs run "Lee la carpeta src/ y resume qué hace este proyecto"
node app/cli/main.mjs run "Escribe fizzbuzz.mjs, ejecútalo y confirma las primeras 15 salidas"
node app/cli/main.mjs chat                         # sesión interactiva
node app/cli/main.mjs resume <id-tarea>            # reanuda una tarea interrumpida
node app/cli/main.mjs log <id-sesión>              # inspecciona el registro de eventos de una sesión
```

### Configuración

Edita `config/feather.json`. Puedes definir varios endpoints de modelo y seleccionar uno en tiempo de ejecución:

```jsonc
{
  "activeModel": "local",      // entrada actualmente activa en "models"
  "models": [
    {
      "name": "local",
      "baseURL": "http://127.0.0.1:11434/v1",   // cualquier endpoint compatible con OpenAI
      "modelId": "qwen3-8b",       // nombre del modelo, tal como lo reporta tu servicio
      "contextWindow": 32768,      // ventana de contexto lógica que apunta el harness
      "maxOutputTokens": 4096,
      "timeoutMs": 120000
    }
  ],
  "maxSteps": 12,              // presupuesto de pasos por tarea
  "language": "auto"           // "zh" | "en" | "auto"
}
```

`Doctor` lista los modelos expuestos por el endpoint configurado para que copies el nombre exacto. El servicio de modelos es una capacidad externa proporcionada por el usuario: Feather arranca y permanece utilizable (sesiones, configuración, registros) incluso cuando está offline.

## Arquitectura

Feather es un único proceso ESM de Node.js 22+ con cero dependencias de terceros.

```
cli/main.mjs                 punto de entrada: run / resume / chat / sessions / log / doctor
  core/loop.mjs              bucle del agente: construir contexto → llamar al modelo → ejecutar herramientas → continuar
    core/context.mjs         constructor de contexto (presupuesto, conjunto de trabajo, dedup, compactación de reserva)
    core/budget.mjs          estimación de tokens y planificación del presupuesto
    core/state.mjs           máquina de estados de la tarea
    models/gateway.mjs       llamadas al modelo con streaming, clasificación de errores, reintentos acotados
    tools/registry.mjs       ejecución de herramientas, timeout, cancelación, presupuesto de salida
    tools/fs.mjs             herramientas de archivos (listar / leer / escribir / editar / buscar)
    tools/terminal.mjs       ejecución de comandos (cancelable, desmontaje del árbol de procesos)
    storage/session.mjs      persistencia de sesión (registro de eventos + artefactos)
  core/task.mjs              delegación de tareas (subtareas en contextos aislados)
  runtime/paths.mjs          guardián de rutas del espacio de trabajo (fail-closed)
  runtime/policy.mjs         política de permisos de comandos (deny-list, guarda pre-ejecución)
```

Los contratos completos de los módulos — estados, formas de datos, semántica de errores y reglas de capa de contexto — están documentados en [docs/CORE_CONTRACTS.md](docs/CORE_CONTRACTS.md).

## Memoria

Feather guarda la memoria en disco y carga solo lo que necesita la tarea actual, por lo que la capacidad de memoria no depende de la ventana de contexto del modelo. La experiencia a largo plazo se archiva por fecha a partir del registro de eventos de la sesión (solo lectura/adición), y la continuidad del proyecto se mantiene en una estructura de tres niveles (resumen del proyecto, índice de módulos, notas por módulo). En cada ejecución se carga en el sistema la memoria relevante del proyecto y al terminar se escribe el resultado. El modelo puede usar la herramienta `search_memory` para buscar sesiones pasadas y notas del proyecto cuando lo necesite.

Diferencias con los enfoques habituales:

- **Sin base de datos vectorial, incrustaciones ni servicios adicionales.** La memoria es el registro de eventos existente más archivos Markdown simples; la búsqueda es determinista y corre en la CPU, sin dependencias de terceros.
- **No es un búfer de resumen de tamaño fijo.** El historial no se comprime en un único párrafo rodante; permanece en archivos fechados y se recupera cuando hace falta, de modo que el trabajo antiguo no consume presupuesto de contexto.
- **El estado del proyecto sobrevive entre sesiones.** Las convenciones, la estructura de módulos y los requisitos registrados se recargan en una sesión nueva, sin tener que reconstruirlos desde la conversación cada vez.
- **La memoria es dato, no instrucción.** La memoria cargada se presenta como material de referencia, no como directrices; las instrucciones explícitas del usuario siempre prevalecen.

## Rendimiento y recursos

Medido en un escritorio normal con GPU de consumo; la latencia corresponde a los endpoints de la interfaz local y los tiempos a una misma tarea de 8K bajo dos configuraciones. Las cifras provienen de ejecuciones de este repositorio y son reproducibles.

### Latencia de la interfaz local (p50 / p95, ms)

```mermaid
xychart-beta
    title "Local GUI endpoint latency (ms)"
    x-axis ["page", "app.js", "style.css", "config", "list sessions", "create session"]
    y-axis "milliseconds" 0 --> 6
    bar [1.0, 1.4, 1.1, 0.6, 0.8, 3.0]
    line [2.0, 2.2, 1.9, 0.8, 0.9, 5.2]
```

### Estabilidad de prefijo: misma tarea de 8K, dos disposiciones

```mermaid
xychart-beta
    title "Prefix reuse rate by list position"
    x-axis ["original position", "end of request"]
    y-axis "percent" 0 --> 100
    bar [44.1, 54.7]
```

Al mover la lista de desalojo al final de la solicitud, la reutilización de prefijo subió del 44,1 % al 54,7 % y el tiempo de la tarea bajó de 27,2 s a 20,6 s (−24 %). Con 16K, la reutilización dentro de la tarea alcanzó el 81,9 %.

### Rendimiento de tareas

```mermaid
xychart-beta
    title "Tasks completed per run (9B, local)"
    x-axis ["8-task eval", "10-task stability", "30-task long session", "20-task resource audit"]
    y-axis "tasks" 0 --> 35
    bar [8, 10, 30, 20]
```

| Ejecución | Tareas | Tiempo total | Prom. / tarea | p50 | p95 | Fallos |
|---|---|---|---|---|---|---|
| Línea base de capacidad (6 categorías) | 12 | 88,5 s | 7,4 s | 6,6 s | 12,6 s | 0 |
| Estabilidad, 10 tareas | 10 | 67,6 s | 6,8 s | — | — | 0 |
| Sesión larga, 30 tareas | 30 | 106,1 s | 3,5 s | — | — | 0 |
| Auditoría de recursos, 20 tareas | 20 | — | — | — | — | 0 |
| Eval de 8 tareas (T01–T08) | 8 | 50,0 s | 6,2 s | 6,2 s | 14,3 s | 0 |

30 tareas consecutivas en una sesión se completan en **106 s** (3,5 s de promedio), con **0 desbordamientos de contexto, 0 paros sin progreso, 0 fallos** y una diferencia de RSS de 24,7 MiB a lo largo de toda la ejecución.

### Capacidad de modelo pequeño (qwen3.5:4b, 4B)

| Escenario | Resultado |
|---|---|
| Recuperación de proyecto entre sesiones | PASS |
| Trabajo entre módulos | PASS |
| Cambio de requisito a mitad de tarea | PASS |
| Cadena larga compleja en una sola tarea (8 pasos) | PASS |
| Fallo de herramienta → auto-reparación | PASS |
| Objetivo cumplido: sin ediciones espurias | PASS |

Un modelo cuantizado de 4B completa trabajo de ingeniería en varios pasos — lectura, edición, ejecución, verificación — con 0 servicios externos.

### Recuperación de memoria (qwen3.5:4b)

| Escenario | Resultado |
|---|---|
| Recuperación de proyecto entre sesiones (R01) | PASS |
| Contexto entre módulos (R02) | PASS |
| Cambio de requisito (R03) | PASS |

### Huella de recursos

| Métrica | Valor |
|---|---|
| Crecimiento de RSS en 20 tareas | 3,2 MiB en total (~160 KB / tarea) |
| Crecimiento de heap en 20 tareas | 680 KB en total (~34 KB / tarea) |
| Recuperación en reposo tras GC | 12 KB RSS, 22 KB heap |
| RSS en sesión de 30 tareas | 53,7 → 79,6 MiB (delta de 24,7 MiB) |

### Aceptación multi-backend (v0.5.0)

El harness se ejercitó contra cuatro backends locales, cada uno a través del propio `chatStream` de Feather (no HTTP crudo): descubrimiento de modelo, detección de perfil, una pregunta real, una llamada a herramienta, streaming y una verificación de salud. Los cuatro pasaron con 0 anomalías.

| Clase de backend | Clase de modelo | Perfil detectado | Q&A | Llamada a herramienta | Salud |
|---|---|---|---|---|---|
| Ollama (proceso único) | 9B, Q4 | ollama / conservador | 1624 ms | 1121 ms | 207 ms |
| vLLM (servidor por lotes) | 27B denso | vllm / alto rendimiento | 317 ms | 527 ms | 22 ms |
| llama.cpp (MTP) | 27B denso, PQ2_0, 240K ctx, especulativo | llama-cpp / moderado | 648 ms | 607 ms | 75 ms |
| Strata (MoE) | QWEN4 35B MoE, 256K ctx, 8070 expertos | llama-cpp / moderado | 1768 ms | 4559 ms | 11 ms |

Q&A es una pregunta factual corta («responde solo con el número»); la llamada a herramienta es una solicitud `get_weather`; salud es un viaje de ida y vuelta de la lista de modelos. El backend MoE es el más lento en la primera solicitud en frío (los expertos se cargan en la VRAM) pero alcanza 111–127 tok/s una vez en caché; vLLM es el más estable (108 / 115 / 115 ms en tres solicitudes consecutivas, ~7 ms de dispersión).

### Latencia end-to-end del agente (backend MoE, v0.5.0)

Cinco tareas representativas, ejecutadas dos veces cada una (R1 = en frío, R2 = caché caliente) a través del AgentLoop completo (construcción de contexto → llamada al modelo → ejecución de herramientas → verificación):

| Tarea | R1 total | R2 total | R2 TTFT | R2 tok/s | Resultado |
|---|---|---|---|---|---|
| Pregunta simple | 163 ms | 46 ms | 30 ms | 43,5 | PASS |
| Razonamiento | 851 ms | 57 ms | 34 ms | 35,1 | PASS |
| Generación de código | 1178 ms | 161 ms | 27 ms | 111,8 | PASS |
| Llamada a herramienta | 1711 ms | 241 ms | 25 ms | 112,0 | PASS |
| Salida larga (107 tok) | 2729 ms | 846 ms | 24 ms | 126,5 | PASS |

10 / 10 con éxito; total promedio 798 ms, TTFT promedio 338 ms, 40,5 tok/s agregado. El TTFT con caché caliente se mantiene por debajo de 35 ms, por lo que el sobrecoste del harness (streaming, control de carga, convergencia de herramientas) es despreciable frente al tiempo del modelo.

### La memoria no se desvía (v0.5.0)

Los objetivos del proyecto se conservan en dos lugares que la capa de desalojo nunca toca: el prompt del sistema (permanente) y el almacén de proyecto en disco (los requisitos superados se marcan como inválidos, no se borran). Una prueba de estrés del constructor de contexto confirma la garantía:

| Mensajes de tareas antiguas en el historial | Tiempo de construcción | Solicitud final | Desalojados | Objetivo del proyecto conservado |
|---|---|---|---|---|
| 500 | 40 ms | 484 tok | 63K tok | sí |
| 1.000 | 59 ms | 485 tok | 127K tok | sí |
| 5.000 | 182 ms | 505 tok | 675K tok | sí |
| 10.000 | 354 ms | 507 tok | 1,36M tok | sí |

Después de 10.000 mensajes de historial, la solicitud saliente sigue siendo ~507 tokens y las restricciones del proyecto están intactas — nunca se pide al modelo que «recuerde» el objetivo, porque el objetivo vive en la capa protegida, no en el historial de mensajes. Un cambio de requisito invalida la entrada antigua en disco (no regresa en la siguiente lectura), y una contra-sugerencia del modelo nunca se promueve a un requisito de usuario registrado. 31 pruebas deterministas cubren estos caminos; 388 / 388 pasan.

Feather está diseñado para elevar la utilización efectiva de la inteligencia que un modelo ya posee, en lugar de exigir un modelo mayor:

- **Menos tokens desperdiciados.** La deduplicación colapsa la salida de herramientas idéntica byte a byte; el conjunto de trabajo conserva el trabajo reciente y solo desaloja detalles más antiguos y recuperables; se invoca un resumen semántico solo cuando el recorte determinista no puede satisfacer el presupuesto.
- **Estabilidad de prefijo.** El prompt del sistema es estable byte a byte, de modo que el backend del modelo puede reutilizar su prefijo de KV cache entre solicitudes. Cada solicitud registra un hash de prefijo como indicador de estabilidad de prefijo lógico (no es una métrica de aciertos de caché física).
- **Trabajo acotado.** Un presupuesto de pasos por tarea y un detector de ausencia de progreso detienen los bucles improductivos en lugar de dejarlos correr hasta el límite.

Las cifras exactas por entorno dependen del modelo y del hardware en uso; el proyecto registra líneas base medidas en su auditoría interna.


### v0.9.0 - 4-Group Adaptive Benchmark (qwen38-27b-vllm, 12/15)

Four groups x three file tiers (S=2 files, M=6 files, L=15 files), each run through
the full AgentLoop with `--no-adaptive` (deterministic path, no subtask delegation):

| Group | Config | S (2 files) | M (6 files) | L (15 files) |
|---|---|---|---|---|
| A | layering off, attention off | 14054 tok, 2 req, PASS | 15727 tok, 2 req, PASS | 19619 tok, 2 req, PASS |
| B | layering on, attention off | 14630 tok, 2 req, PASS | 16303 tok, 2 req, PASS | 20110 tok, 2 req, PASS |
| C | layering off, attention on | 14054 tok, 2 req, PASS | 15727 tok, 2 req, PASS | 19619 tok, 2 req, PASS |
| D | all on | 14630 tok, 2 req, PASS x3 | 16303 tok, 2 req, PASS x3 | 20110 tok, 2 req, PASS x3 |

D vs A token overhead: **2-4%** (was 7-14% on 12/06 baseline). D group ran 3x per tier
for stability; all 18 runs passed with 0 failures, 0 subtasks, 0 compactions.
TTFT: 97-258 ms (warm), first request 468-1620 ms (cold).

### v0.9.0 - B-E Benchmark (qwen3.5:9b Ollama, 12/15)

Baseline (layering off) vs adaptive (layering auto), S (2 files) and L (8 files), 3 runs each:

| Run | Config | Tier | Avg Token | Avg Requests | Median Wall | Median Cached | Success |
|---|---|---|---|---|---|---|---|
| AS | baseline | S (2) | 28792 | 3 | 6041 ms | 25980 | 3/3 |
| AL | baseline | L (8) | 242435 | 9 | 21288 ms | 226116 | 3/3 |
| ES | adaptive | S (2) | 29935 | 3 | 5904 ms | 27126 | 3/3 |
| EL | adaptive | L (8) | 251019 | 9 | 21399 ms | 234711 | 3/3 |

Adaptive mode adds **~4% tokens** (ES vs AS: 29935 vs 28792; EL vs AL: 251019 vs 242435)
for the layering overhead. Wall time is within 2% between baseline and adaptive.
TTFT after cold start: 112-215 ms (S), 118-276 ms (L). Cached tokens: 85-93% of prompt.
All 12 runs passed, 0 failures, 0 compactions, 0 subtasks.

## API de extensión (v0.8.0)

v0.8.0 define la **interfaz de extensión de herramienta genérica**. Los programadores pueden registrar herramientas personalizadas como archivos ES Module independientes — sin modificación del núcleo, sin recompilar, sin framework de plugins.

### Contrato del módulo

Cada extensión es un archivo `.mjs` colocado en el directorio de extensiones (por defecto `~/.feather/data/extensions/`, se puede sobrescribir con `FEATHER_EXTENSIONS_DIR`):

```javascript
export default {
  name: 'my_tool',           // identificador único (snake_case)
  description: 'What it does.',  // el modelo lo lee para decidir cuándo llamarlo
  parameters: {              // subconjunto de JSON Schema
    type: 'object',
    properties: {
      input: { type: 'string', description: 'Input' },
    },
    required: ['input'],
  },
  sideEffect: false,        // true = puede modificar el estado externo
  timeoutMs: 30000,         // tiempo de ejecución (por defecto 30 s)

  async handler(args, ctx) {
    // args: parámetros validados del modelo
    // ctx:  { workspace: { resolve(path), root }, signal, dataDir }
    return { content: 'result text sent back to the model' };
  },
};
```

### Qué proporciona Feather

| Preocupación | Atendida por |
|---|---|
| Descubrimiento | Escaneo de archivos `.mjs` al iniciar (ordenado, determinista) |
| Registro | `registry.register()` — mismo camino que las herramientas integradas |
| Validación de parámetros | Subconjunto de JSON Schema (type / required / enum) |
| Ejecución | Ejecutor unificado: timeout / cancelación / presupuesto de salida |
| Entrega de resultado | Resultado estructurado → mensaje de herramienta → el modelo lo ve en el siguiente paso |
| Aislamiento de errores | Un módulo defectuoso no bloquea a los demás ni el arranque |
| Conflicto de nombre | Las herramientas integradas nunca se sobrescriben (Fail-Closed) |

### Qué **no** proporciona Feather

- Marketplace de plugins, gestor de dependencias ni resolver de versiones
- Permisos multiusuario ni control de acceso empresarial
- Recarga en caliente ni observador en segundo plano
- Sandbox a nivel de SO (las extensiones se ejecutan con los propios privilegios del proceso — es código de confianza que tú escribiste o instalaste deliberadamente)

### Flujo de trabajo del desarrollador

```bash
# 1. Coloca tu herramienta en el directorio de extensiones
cp my-tool.mjs ~/.feather/data/extensions/

# 2. Reinicia Feather — la herramienta se registra automáticamente
#    stderr: [ext] my-tool.mjs: tool "my_tool" registered

# 3. El modelo ya la ve y puede llamarla
$ feather run "Use my_tool to process report.csv"
```

Referencia completa: [docs/EXTENSION_DEVELOPMENT.md](docs/EXTENSION_DEVELOPMENT.md).
Ejemplo funcional: [examples/extensions/file-info.mjs](examples/extensions/file-info.mjs).

## Hoja de ruta
- **v0.95.0** — Lanzamiento de flujos de trabajo de ingeniería. Añadió inteligencia de código: búsqueda de símbolos, consulta de definición y referencias, análisis de dependencias entre archivos y análisis estático de impacto del grafo de llamadas. Añadió edición precisa: coincidencia exacta de texto, ediciones de múltiples ocurrencias y edición por lotes de varios archivos con recuperación por puntos de control. Añadió instantáneas de archivos a nivel de tarea, con revisión de cambios y reversión de un archivo / de toda la tarea (en GUI y CLI). Añadió descubrimiento del AGENTS.md del proyecto en la raíz del espacio de trabajo y en subdirectorios, acotado a los archivos a los que aplica cada convención. Mejoró la renderización del navegador y la captura de capturas de pantalla, y añadió feedback básico de herramientas multimodales. Corrigió el tamaño excesivo de los títulos en la barra lateral del historial de conversaciones (los títulos de la barra lateral vuelven a 12.5 px mientras el título del encabezado de chat se mantiene en 15.5 px). Al reabrir o actualizar una conversación se restauran los grupos de llamadas a herramientas plegables y el informe de colaboración segmentado, con los conteos de éxito/fallo derivados de los resultados estructurados de las herramientas. 1223 pruebas automatizadas en verde.
- **v0.9.0** — Major release: dual-Agent collaboration (Developer + Reviewer), AI Champion competition with arbitration, free model role assignment, full GUI internationalization (10 languages), model configuration center, file preview (SVG/HTML/PNG/TXT/JSON with source toggle), adaptive load control, dynamic execution budget, project memory, 1004 automated tests.

- **v0.8.2** — Fundación de creación de documentos nativos liberada: Word (crear / imágenes / tablas / secciones), Excel (crear / varias hojas / fórmulas / formato condicional / **gráficos nativos realmente editables** — barras/líneas/torta), PowerPoint (crear / maquetas / imágenes / diseño visual básico), Markdown, HTML, síntesis de documentos multi-fuente, modificación de Word existente, lectura de documentos y manejo de adjuntos, entrada unificada de herramienta GUI/CLI/subtarea. 667/669 pruebas automáticas, verificado con Microsoft Excel 16 real (5/5 escenarios, sin cuadro de reparación).
- **v0.8.0** — Generación de documentos: preservación de encabezados H1 en Markdown→Word/Excel/PPT, referencias de gráficos nativos de Excel con nombres de hoja correctos, fusión multi-fuente con H1 por fuente, modificación de documentos Word (modify_word_doc), 77/77 pruebas, verificado con MS Office COM.
- **v0.7.0** — Protección de datos: fiabilidad de la papelera (tolerancia EXDEV + verificación de restauración + protección de metadatos + 18 pruebas de inyección de fallos), verificación de conectividad del proxy Git.
- **v0.6.2** — Papelera del proyecto, proxy Git, interceptación de comandos de eliminación con protección Git.
- **v0.6.1** — Desarrollo Git nativo, herramienta `http_get`, soporte de proxy (HTTP/HTTPS/SOCKS5).
- **v0.6.0** — API de extensión: interfaz de herramienta genérica, documentación para desarrolladores, ejemplos de referencia.
- Edición de documentos de Office como primer caso de extensión comunitaria (no en el núcleo).
- Ajuste de compactación semántica bajo presión de contexto sostenida.
- GUI más rica: adjuntos, arrastrar y soltar imágenes, y opciones de razonamiento por modelo.
- Benchmark comparativo frente a otros harness de agentes bajo condiciones idénticas de modelo y hardware.
- Multi-GPU y backends solo CPU.


## Contribuir

Se aceptan Issues y pull requests. El código es deliberadamente pequeño; se prefiere contribuir manteniendo el núcleo ligero y sin dependencias. Consulta [docs/CORE_CONTRACTS.md](docs/CORE_CONTRACTS.md) para ver los límites de módulo y el proceso de cambios.

## Licencia

**Apache License 2.0. Consulte [LICENSE](LICENSE).**

El runtime de Node.js integrado es software de tercero bajo licencia MIT; consulta `licenses/THIRD-PARTY-NOTICES.md` en el paquete de liberación.

---

<div align="center">

**Que tus ideas alcen vuelo.**

*Let your ideas take flight.*

</div>
