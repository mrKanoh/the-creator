# contexto

Mod de Claude Code (CRE-CTX-AVISO-1): le dice al modelo cuánto contexto lleva su chat, en cualquier proyecto y con o sin rol. El modelo no ve la barra de estado; este mod le entrega el porcentaje cuando cruza un umbral y **sin forzar ningún turno extra**.

## Qué hace

Dos hooks (`UserPromptSubmit` y `PostToolUse`) calculan el porcentaje y, al cruzar un umbral, agregan **una línea** a `additionalContext`:

| Umbral | Línea que recibe el modelo |
|---|---|
| 70 % | «Contexto al N %»: avisa al responsable en tu respuesta, termina solo la etapa en curso y no empieces otra. |
| 85 % (80 % con ventana de 200K) | «Contexto al N %»: deja de avanzar y entrega ya el bloque de traspaso para un chat nuevo, según `C:\repos\creador\templates\handoff.md`; si eres orquestador, según `C:\repos\creador\skills\orquestador\traspaso.md`: espera a que tu trabajador cierre la etapa en curso y no lances otra. |
| 95 % | La del 85 % otra vez, con «Ya se avisó del traspaso». |

- Cada umbral se avisa **una vez por sesión**. Si el porcentaje salta varios umbrales de una vez (p. ej. de 60 a 90), llega solo el más alto.
- Tras una compactación (el porcentaje cae 20 puntos por debajo del umbral de aviso) los avisos se rearman.
- **Solo el chat principal:** una llamada hecha dentro de un subagente (`agent_id` en la entrada del hook) se ignora: no lee, no avisa ni marca nada, porque el aviso es para el chat principal.
- Con ventana de 200K la compactación llega cerca del 83 %, así que el traspaso se adelanta a `min(umbral de traspaso, 80)`.
- Estado: `<TEMP>\creador-contexto\<session_id>.json`, con tres banderas. Se pierde al limpiar la carpeta temporal (el aviso se repetiría una vez). Se escribe con `ifVersion` (la versión del `stat` previo): dos `PostToolUse` paralelos no duplican el aviso, y el que pierde la carrera no avisa. Límite: la CLI 2.1.304 (la que fija la CI) descarta la condición del `ifVersion`, y si el motor no da versión para el archivo el hook escribe sin condición; en ambos casos esa carrera vuelve a ser posible (la prueba lo tiene en cuenta). Con la CLI 2.1.336 la condición rige (probado con `claude plugin test`).
- Sin datos o ante cualquier error (transcripción ausente, JSON roto, `session_id` raro, disco que falla) el hook no agrega nada y no bloquea. Nunca usa hooks `Stop` (forzarían un turno; ver `mods/tablero/README.md`).
- Umbrales por variable de entorno: `CREADOR_CTX_AVISO` (70) y `CREADOR_CTX_TRASPASO` (85), enteros de 1 a 100; otro valor vale el predeterminado. El 95 % es fijo.

## De dónde sale el porcentaje (y sus límites)

1. **Tokens:** el último mensaje del asistente de la transcripción (`transcript_path`, JSONL) trae `usage`; contexto = `input_tokens + cache_creation_input_tokens + cache_read_input_tokens`, lo mismo que `total_input_tokens` de la barra de estado. Se lee solo la cola del archivo (256 KB; si no basta, 3 MB). Se ignoran mensajes de subagentes y registros en cero. Un `system/compact_boundary` más nuevo que el último `usage` cuenta con su `postTokens`.
2. **Ventana** (a la que se refiere el %; desde Claude Code 2.1.336 la barra usa la ventana de autocompactación, no el 1M completo), por orden: `CLAUDE_CODE_AUTO_COMPACT_WINDOW` → `modelSettings.<modelo>.autoCompactWindow` (settings de usuario —`CLAUDE_CONFIG_DIR`, si no `USERPROFILE\.claude`, si no `HOME/.claude`; un `HOME` estilo MSYS, `/c/…`, no es ruta nativa—, y luego del proyecto y locales; es lo que guarda `/autocompact`) → 200K con `CLAUDE_CODE_DISABLE_1M_CONTEXT=1` → 400K si el modelo es nativo de 1M (Fable, Sonnet 5+, Haiku 5+, Opus 4.7+) → 200K. Si lo medido supera la ventana, se usa 1M.
3. **Límites:** (a) el `usage` de la transcripción no está documentado: si cambia de formato, el hook calla (no falla); (b) casos que amplían la ventana sin dejar rastro (reanudar una sesión pasada de 400K, más de 180K de prompt fijo, tareas programadas) hacen que el % se sobrestime y el aviso llegue antes, que es el lado seguro; (c) con ventana de 400K la compactación ocurre a ~367K (~92 %), así que el aviso del 95 % casi nunca llega; (d) tras compactar, y hasta la siguiente respuesta, el % usa `postTokens`; (e) la lista de modelos nativos de 1M está escrita en `hooks/aviso.ts` y hay que actualizarla con los modelos nuevos; un modelo desconocido se trata como de 200K; (f) con `[1m]` en un modelo que no es nativo de 1M, la transcripción guarda el id sin el sufijo y el hook calcula sobre 200K: avisaría de más. En ese caso hay que fijar `CLAUDE_CODE_AUTO_COMPACT_WINDOW`.
4. **Alternativa descartada por ahora:** `$.session.usage().context` del motor da `tokens`, `window` y `percent` sin leer la transcripción, pero no se sabe si su `percent` va contra la ventana completa o la de autocompactación según la versión, y la CI fija la CLI 2.1.304. Podría servir de contraste en una tarea futura.

## Instalar

Solo después de fusionar (el marketplace lee `mods/` de la carpeta principal), con el marketplace local `creador` ya agregado (ver `mods/guardia/README.md`):

```powershell
claude plugin install contexto@creador
```

Desinstalar: `claude plugin uninstall contexto@creador`. No toca `~/.claude/statusline-command.sh` ni otros archivos tuyos.

## Cómo probarlo

- Pruebas: `claude plugin test mods/contexto` (cruce de cada umbral, sin repetición, repetición al 95 %, compactación, ventana de 1M, variables de entorno, falta de datos y JSON roto) y `claude plugin validate mods/contexto`.
- En vivo, sin instalar: una sesión con el mod cargado y umbrales bajos, por ejemplo `CREADOR_CTX_AVISO=1 claude --plugin-dir C:\repos\creador\mods\contexto`; tras la primera respuesta con herramientas, el modelo recibe «Contexto al N %».

## Archivos

- `.claude-plugin/plugin.json`, `hooks/hooks.json`.
- `hooks/aviso.ts`: lógica pura (lectura de la cola, ventana, umbrales, mensajes). `hooks/register.ts`: los dos hooks y el estado.
- `tests/contexto.test.ts`.
- `../.claude-plugin/marketplace.json`: marketplace local `creador`.
