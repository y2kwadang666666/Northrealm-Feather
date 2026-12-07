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
  <a href="https://github.com/y2kwadang666666/Northrealm-Feather/releases/latest"><img alt="Download" src="https://img.shields.io/badge/Download-v0.1.0--dev%20%C2%B7%20Windows%20x64-2ea44f?style=for-the-badge&logo=windows&logoColor=white"></a>
</p>


[English](README.md) · [简体中文](README.zh-CN.md) · [繁體中文](README.zh-TW.md) · [日本語](README.ja.md) · [한국어](README.ko.md) · [Español](README.es.md) · [Français](README.fr.md) · [Deutsch](README.de.md) · [Português](README.pt-BR.md) · [Русский](README.ru.md)

---

<div align="center">

### Si buscas un agente portátil pequeño, limpio, puro y rápido — prueba Feather.

</div>

## Capturas

| Chat nuevo | Conversación |
|---|---|
| ![Chat nuevo](docs/screenshots/en/01-new-chat.png) | ![Conversación](docs/screenshots/en/02-conversation.png) |

| Ajustes | Selector de modelo |
|---|---|
| ![Ajustes](docs/screenshots/en/03-settings.png) | ![Selector de modelo](docs/screenshots/en/04-model-menu.png) |

---

**Diseñado para la GPU de consumo que ya tienes.** Feather es un **Agent Harness** universal
pensado para un PC doméstico normal, no para un centro de datos: **8–12 GB de VRAM**, un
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

## Rendimiento y recursos

Feather está diseñado para elevar la utilización efectiva de la inteligencia que un modelo ya posee, en lugar de exigir un modelo mayor:

- **Menos tokens desperdiciados.** La deduplicación colapsa la salida de herramientas idéntica byte a byte; el conjunto de trabajo conserva el trabajo reciente y solo desaloja detalles más antiguos y recuperables; se invoca un resumen semántico solo cuando el recorte determinista no puede satisfacer el presupuesto.
- **Estabilidad de prefijo.** El prompt del sistema es estable byte a byte, de modo que el backend del modelo puede reutilizar su prefijo de KV cache entre solicitudes. Cada solicitud registra un hash de prefijo como indicador de estabilidad de prefijo lógico (no es una métrica de aciertos de caché física).
- **Trabajo acotado.** Un presupuesto de pasos por tarea y un detector de ausencia de progreso detienen los bucles improductivos en lugar de dejarlos correr hasta el límite.

Las cifras exactas por entorno dependen del modelo y del hardware en uso; el proyecto registra líneas base medidas en su auditoría interna.

## Hoja de ruta

- Ajuste de la compactación semántica bajo presión sostenida de contexto.
- Interfaz de escritorio (hoy solo existe la superficie CLI).
- Pruebas de resistencia en ejecución de larga duración y detección de fugas.
- Benchmarks comparativos en condiciones idénticas.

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
