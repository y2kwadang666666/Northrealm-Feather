<div align="center">

# PLUMA DEL REINO DEL NORTE

### NORTHREALM FEATHER · 北境灵羽

**Que tus ideas alcen vuelo.**

`Código abierto` · `Nativo de IA` · `Amigable con LLM locales` · `Ingeniería independiente`

***Potencia de cálculo limitada. Imaginación ilimitada.***

[English](README.md) · [简体中文](README.zh-CN.md) · [繁體中文](README.zh-TW.md) · [日本語](README.ja.md) · [한국어](README.ko.md) · [Español](README.es.md) · [Français](README.fr.md) · [Deutsch](README.de.md) · [Português](README.pt-BR.md) · [Русский](README.ru.md)

</div>

---

## Por qué existe este proyecto

Una pluma es ligera, y aun así puede volar muy lejos con el viento.

Lo mismo ocurre con las ideas: nadie debería perder la oportunidad de explorar, aprender, crear y hacer realidad lo que imagina, solo porque no tiene un clúster de GPU, una tarjeta insignia o un presupuesto generoso en la nube.

Feather no necesita ser la IA más potente del mundo. Necesita ser eso que lleva *tu* pensamiento más lejos de lo que llegarías solo.

Feather no presume de tener el modelo más potente, ni de exigir el hardware más caro. Lo que afirma es esto: **por mucho o poco cómputo que tengas, no deberías perder la oportunidad de explorar, crear y hacer realidad tus propias ideas.**

> **Una pluma es ligera. El pensamiento no pesa. La creación no debería tener fronteras.**

---

## Marca

**Misión**

> Que las ideas sean tan libres como una pluma. Que la creación deje de estar limitada por la potencia de cálculo.
>
> Northrealm Feather lleva tus ideas y las hace volar más lejos.

**Lema**

> **Piensa en ligero. Llega más lejos.**
>
> *Let your ideas take flight.*

**Nomenclatura**

| Elemento | Nombre |
|---|---|
| Nombre completo (chino) | 北境灵羽 |
| Nombre completo (inglés) | NORTHREALM FEATHER |
| Nombre corto (chino) | 灵羽 |
| Producto | Feather Agent |
| Motor central | Feather Core |
| Nombre de ingeniería | Northrealm Feather |

**La familia Northrealm**

| Producto | Qué representa |
|---|---|
| 北境灵典 · CODEX | Que el conocimiento sea poder |
| 北境灵枢 · NEXUS | Que la inteligencia amplíe lo posible |
| 北境灵导 · LINGDAO | Que la gestión vuelva al orden |
| **北境灵羽 · FEATHER** | **Que las ideas vuelen lejos** |

---

## Qué es Feather

Un **Agent Harness** ligero, de propósito general y desarrollado de forma completamente independiente.

- Funciona en **un solo proceso**: sin servidor de base de datos, sin clúster de demonios, sin contenedores.
- **Independiente del modelo**: funciona con modelos en la nube de alto rendimiento y con modelos locales pequeños en GPU de consumo.
- **Diseñado para las restricciones reales**: VRAM limitada, pesos cuantizados, KV cache pequeño, ventanas de contexto de 8K–32K.
- **Tres motores centrales**: lógica de ejecución, jerarquía de tareas y control de atención.

El valor de Feather no es un modelo más inteligente, sino **obtener más trabajo real de la inteligencia que el modelo ya tiene**: menos tokens, menos prefill repetido y más tareas completadas.

## Qué no es Feather

- No es un cliente de chat envuelto alrededor de una API de modelo.
- No es un envoltorio fino sobre otro framework de agentes.
- No es un mercado de plugins, una plataforma empresarial ni un simulador de sociedades multiagente.
- No es un fork, traducción ni reempaquetado de ningún producto de agentes existente.

La arquitectura, los límites de módulos, las estructuras de datos y el código son implementación propia de Feather.

---

## Objetivos

### Objetivo 1 — Un núcleo de agente general realmente bueno

Completar un Agent Harness capaz de **ejecutarse de forma independiente, trabajar durante largos periodos y seguir ejecutando tareas complejas**.

Feather no es un cliente de chat para un modelo, ni una aplicación periférica que necesite otro framework de agentes para funcionar.

Debe tener su propio **motor de ejecución, mecanismo de llamada a modelos, mecanismo de organización de tareas, mecanismo de control de atención, mecanismo de gestión de estado y mecanismo de recuperación ante fallos**.

### Objetivo 2 — Ejecución eficiente con bajos recursos

| Lo que enfrenta el usuario | Lo que Feather debe resolver |
|---|---|
| VRAM insuficiente | Reducir contexto y concurrencia innecesarios |
| Prefill lento | Evitar entradas repetidas y recálculo |
| Decode lento | Recortar salida inútil y razonamiento innecesario |
| KV cache pequeño | Elevar la utilización efectiva del contexto |
| Baja precisión de KV cache | Reducir interferencias en contextos largos |
| Baja precisión de cuantización | Mejorar el seguimiento de instrucciones y la fiabilidad de herramientas |
| Modelos pequeños limitados | Bajar la carga cognitiva de cada tarea |
| Tareas largas que se interrumpen | Persistencia de estado y recuperación fiables |
| Olvido tras la compactación | Mayor fidelidad al compactar el contexto |
| El modelo repite acciones | Detectar bucles ineficaces y trabajo duplicado |

---

## Estado actual

> **Fase 0 — Definición de arquitectura y preparación de ingeniería.**
> **Todavía no hay un agente ejecutable. Esta página no afirma ninguna función sin evidencia de ejecución real.**

| Fase | Enfoque | Estado |
|---|---|---|
| 00 | Arquitectura, stack técnico, límites de módulos, líneas base | **en curso** |
| 01 | Núcleo del agente: llamadas al modelo, bucle de ejecución, streaming, herramientas básicas | planificado |
| 02 | Fiabilidad de ejecución: persistencia, clases de error, reintentos, cancelación, recuperación | planificado |
| 03 | Jerarquía de tareas: descomposición, aislamiento de contexto, retorno de resultados | planificado |
| 04 | Control de atención: presupuesto de tokens, admisión, poda, compactación, restauración | planificado |
| 05 | Optimización para bajos recursos: ventanas de 32K, modelos pequeños, cuantización, reutilización de caché | planificado |
| 06 | Superficie mínima de producto: CLI/UI, configuración de modelos, sesiones, estado de ejecución | planificado |
| 07 | Estrés de larga duración: ejecución continua, inyección de fallos, detección de fugas | planificado |
| 08 | Comparación con harness comparables en condiciones idénticas | planificado |
| 09 | Publicación oficial de código abierto | planificado |

---

## Principios de ingeniería

1. **Corrección de la tarea** por encima de todo.
2. **Estabilidad de ejecución** antes que velocidad.
3. **Rendimiento real de tareas** antes que cifras de tokens.
4. **Eficiencia de tokens y KV cache** antes que elegancia arquitectónica.
5. **Sobrecarga del propio framework** deliberadamente pequeña.
6. **Pulido de la superficie** al final.

Reglas que no se negocian:

- Que el modelo diga "terminado" no es evidencia de que la tarea esté terminada.
- Un resultado de herramienta desconocido nunca se reintenta a ciegas: primero se verifica el efecto secundario.
- "Definido", "implementado", "conectado", "ejecutado", "verificado" y "entregado" son seis estados distintos; no los mezclamos.

---

## Licencia

**Por definir.** La preferencia actual es [Apache License 2.0](https://www.apache.org/licenses/LICENSE-2.0). No se incluye archivo de licencia hasta que la decisión sea formal.

---

<div align="center">

**Hecho para todos. Optimizado para el hardware que ya tienes.**

*Un regalo para la comunidad de IA de código abierto.*

**Potencia de cálculo limitada. Imaginación ilimitada.**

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
