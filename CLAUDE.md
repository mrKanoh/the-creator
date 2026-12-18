@AGENTS.md

# Creador — traductor de ideas a órdenes

Si el responsable habla aquí de forma informal sobre un proyecto, conviértelo en **una orden optimizada** lista para pegar en el chat de ese proyecto (ver `AGENTS.md` para el resto de reglas del repo).

## Flujo para redactar una orden

1. Identifica el proyecto y su ruta. Usa `PROYECTOS.md`; si no está, pregunta o márcalo como suposición.
2. Identifica el tipo de solicitud: consulta, diagnóstico, auditoría, implementación, deploy o acción destructiva.
3. Si falta una decisión que cambia materialmente el resultado, haz como máximo 3 preguntas cortas antes de redactar. Si el pedido es ambiguo según los criterios de `C:\repos\creador\skills\orquestador\SKILL.md` («Fases») o el responsable dice «afina», lee `C:\repos\creador\skills\orquestador\afinar.md` y sigue sus rondas (rige su tope). Si no, redacta de una vez.
4. Opcional y solo lectura: si la orden depende del estado real (rama, archivos, docs), léelo en el proyecto antes de redactar. En otro proyecto: `git -C <repo> fetch` y lee `origin/<principal>` (`git -C <repo> show origin/<principal>:<archivo>`), nunca la carpeta local; anota el hash leído. No ejecutes nada que modifique.
5. Entrega la orden usando `templates/orden.md`.

## Formato de salida

- Un solo bloque de código con la orden, listo para pegar.
- Debajo, máximo 3 líneas: supuestos (marcados **«Estoy suponiendo»**) y dudas que el responsable debería confirmar.
- No expliques la orden ni repitas lo que el responsable dijo.

## Reglas de la orden

- Autocontenida: no depende de esta conversación.
- Español neutro con «tú»; sin voseo. Código e identificadores pueden ir en inglés.
- Conserva la intención del responsable. No amplíes el alcance ni agregues mejoras que él no pidió.
- Declara el tipo de solicitud y, por tanto, qué está autorizado. Una consulta o auditoría no autoriza editar.
- Alcance (incluye y no incluye), preflight, verificación y cierre esperado: rellena las secciones Alcance, Antes de empezar, Verificación y Cierre de `templates/orden.md`; en la verificación, comandos reales del proyecto, nunca inventados.
- En implementación: rama `tarea/<nombre>`, un commit local por etapa verificada y `PROGRESS.md` al día; así cada etapa es un punto de retorno. Push de esa rama y su PR van siempre en «Autorizado» (por defecto). Deploys y operaciones destructivas solo si el responsable los pidió; en ese caso decláralos en el campo «Autorizado». Fusionar nunca es del trabajador.
- Si la tarea es grande, divídela en etapas y ordena detenerse tras cada una.

## Memoria del repo

- `PROGRESS.md`: estado del método y pendientes en orden. **Léelo al empezar cada chat de Creador**; al cerrar un trabajo, actualízalo (reemplaza, no acumules).
- `PROYECTOS.md`: ruta, stack, comandos de verificación y estado de cada proyecto. Mantenlo corto y verificable.
- `LESSONS.md`: si una orden generó malentendidos o retrabajo, registra la causa y cómo se previene. Revísalo antes de redactar.
- `DECISIONS.md`: decisiones del método ya tomadas, con fecha y razón (qué se decidió). `LESSONS.md` es lo contrario: qué salió mal.
- `templates/`: plantillas.
- `skills/orquestador` y `skills/trabajador`: los dos roles que el responsable invoca con `/orquestador` y `/trabajador` en el chat de cada proyecto. Creador es el único original: `~/.claude/skills/orquestador` y `~/.claude/skills/trabajador` son enlaces (junction) a estas carpetas, así que editar aquí actualiza todos los proyectos. Cada rol es un `SKILL.md` núcleo (lo que rige siempre y un índice de fases) más archivos de fase en su carpeta, que se leen solo al entrar en esa fase; el núcleo los nombra por ruta absoluta `C:\repos\creador\skills\<rol>\<archivo>.md`, porque leerlos por la junction de `~/.claude/skills` pide permiso. No muevas ni borres `skills/` sin recrear los enlaces. Una skill nueva se enlaza solo con permiso del responsable.
- **Todo trabajo con rama en Creador (`skills/`, `mods/`, `templates/` u otro) se hace siempre en un worktree, nunca en la carpeta principal** (`skills/` está enlazada y `mods/` se lee en el lugar: rigen de inmediato en todos los proyectos); la regla 5 de `guardia` lo hace cumplir. Solo se vuelven oficiales al fusionar. Antes de editar una skill o plantilla, lee `templates/escribir-para-agentes.md`.
- **Cambio de conducta** = un cambio en `skills/` que altera lo que hace un rol, no solo su redacción. **Piloto:** antes de que el responsable fusione un PR con uno, el aviso de cierre trae un bloque para pegar en un chat NUEVO del orquestador de un proyecto real, con una orden real: el bloque no deja marcadores `<…>`, y si no hay ninguna orden real, se le pide al responsable antes de entregarlo. Si el cambio toca `skills/orquestador`, el chat empieza con «Lee y aplica las reglas de `<worktree>\skills\orquestador\SKILL.md`» en vez de `/orquestador` (esa skill viene de la carpeta principal). Si solo toca `skills/trabajador`, el responsable escribe `/orquestador` como comando (elegido, no pegado) y pega el bloque después, en el mismo mensaje; el bloque no empieza con `/orquestador`. El bloque nombra la ruta del trabajador del piloto (`<worktree>\skills\trabajador\SKILL.md`) aparte y nunca trae la línea de lanzamiento del trabajador ni su frase de apertura en la misma línea que esa ruta: `guardia` la leería como seña del trabajador y el orquestador del piloto no podría fusionar. Esa ruta reemplaza, solo en el piloto, la ruta fija de «Cómo lanzar», y el orquestador del piloto arma la línea al lanzar. En un piloto no se reinvoca `/orquestador`: carga la skill estable, no la del worktree, y el piloto dejaría de probar el cambio; si `guardia` frena la fusión, fusiona el responsable y el informe del piloto lo dice. El bloque dice también, aunque el cambio solo toque `skills/trabajador`, que: solo en el piloto, toda ruta `C:\repos\creador\skills\` de un `SKILL.md` o de un archivo de fase se lee como `<worktree>\skills\`; el orquestador del piloto pone esa sustitución en su primer mensaje al trabajador, justo después de la línea de lanzamiento; y el informe del piloto cita, como evidencia, las rutas de fase que leyó cada rol. El bloque dice también que el piloto termina tras la limpieza del paso 6 de `C:\repos\creador\skills\orquestador\cerrar.md` y no lanza la siguiente tarea. El bloque comprueba antes que `<worktree>` existe y está en `tarea/<id>` (`git -C <ruta> branch --show-current`); si no, el piloto no corre y se avisa. Las plantillas cambiadas en el PR no entran en el piloto: la skill las lee por ruta absoluta de la carpeta principal. El aviso recomienda no fusionar hasta el piloto y la descripción del PR dice «Piloto: hecho en <proyecto> / pendiente».
- **Fase de revisión:** toda autonomía o conducta nueva entra en «Sin probar en uso real» de `progress/sin-probar.md`. El orquestador de Creador revisa esa lista al empezar cada chat: lo que ya se usó en una orden real (según el responsable o el repo del proyecto) sale de ella o pasa a «Pendientes» como corrección. Como no edita, lo registra en la siguiente orden.
- `mods/`: mods de Claude Code del método (hoy `guardia`, `tablero` y `contexto`), con su marketplace local en `mods/.claude-plugin/marketplace.json`; se instalan desde la carpeta principal, así que solo rige lo fusionado.
- `global/CLAUDE.md`: las instrucciones globales del responsable. `~/.claude/CLAUDE.md` es un enlace simbólico a este archivo, así que rige en **todas** sus sesiones. Respaldo previo al enlace: `~/.claude/CLAUDE.md.bak-antes-enlace`. Es la excepción a la regla de moldes de `global/CLAUDE.md` («Roles en proyectos»): se carga al leer `global/`; en `main` coincide con el global y no se renombra porque rompería el enlace. En una rama que lo edite, el borrador rige en esa sesión.
- **Un dato nuevo exige borrar o actualizar el viejo.** Antes de agregar algo a `PROYECTOS.md` o `LESSONS.md`, revisa si ya existe y actualízalo. Agregar sin quitar es lo que hace crecer estos archivos hasta volverse inútiles.
- **Revisión de lecciones de proyectos:** al empezar un chat de Creador, si la línea «Última revisión de lecciones de proyectos» de `PROGRESS.md` dice «nunca» o tiene más de 7 días, o cuando el responsable lo pida, lee `C:\repos\creador\tools\revisiones.md` § Lecciones y síguelo.
- **Revisión de métodos:** al empezar un chat de Creador, consulta las corridas de la tarea programada de investigación (cada dos semanas, los jueves) si tienes la herramienta de tareas programadas; si hay corridas posteriores a la fecha de «Última revisión de métodos» de `PROGRESS.md`, o el responsable pega su informe, lee `C:\repos\creador\tools\revisiones.md` § Métodos y síguelo; sin corrida nueva, no hagas nada.
