# Edición de la web por correo

## Estado y alcance

Diseño acordado el 2026-12-12. Están implementados el núcleo local, los adaptadores IMAP/SMTP en modo de prueba y el preparador de borradores editoriales con Codex. La recepción y DKIM se han comprobado con un correo real autorizado, y los dos mensajes de prueba del hilo se enviaron mediante SMTP. El preparador tiene una prueba real con Codex sobre una petición ficticia. La preparación manual de solicitudes del buzón en ramas y worktrees desde `origin/main` está implementada y probada contra repositorios locales. La primera entrega real supervisada hasta Preview está comprobada: recepción, acuse, interpretación con Luna, validaciones, commit, push, PR, CI, acceso privado y correo de revisión. La primera aprobación, fusión y verificación de producción se completaron de forma supervisada. El publicador reanudable ya completó una solicitud real supervisada: aprobación vigente, fusión con guardas, espera reanudable, verificación del commit y dominio de producción, reutilización de la PR interna y confirmación SMTP con CCO propio. El modo `worker` conecta estas etapas al cron autorizado del host con runtime fijado, exclusión, reintentos limitados y respaldos privados. La publicación continúa exigiendo aprobación vigente.

## Edición general de código

El motor vigente para peticiones nuevas, tanto desde cron como desde `email-editor:prepare`, es `code`. Codex edita archivos del worktree, busca su contexto en el repositorio y puede resolver cambios de presentación, componentes, rutas, textos, comportamiento cliente e imágenes existentes. El catálogo anterior se conserva exclusivamente para simulaciones e intentos antiguos ya registrados; sus restricciones de campos no se aplican al nuevo motor. El modelo continúa fijado a `gpt-6-luna` con esfuerzo `medium`, sin cambio automático a otro modelo.

Las escrituras del agente se limitan a `src/`, `public/` y pruebas de la web. Dependencias, configuración, Convex, infraestructura, automatizaciones y pruebas del editor requieren una intervención del responsable. Una solicitud suficientemente clara se resuelve sin pedir detalles innecesarios; una ambigüedad imprescindible produce una pregunta en el mismo hilo y no deja modificaciones. Se conservan las reglas editoriales, fuentes, atribuciones y restricciones de datos personales. No se descargan ni publican adjuntos de correo automáticamente; los originales del buzón no entran en la sesión de código.

El ejecutor usa un perfil de permisos con lectura denegada por defecto, excepciones para el runtime y el worktree, escrituras en las carpetas de la web y un scratch privado, puntero `.git` de solo lectura y `.env` inaccesible y red de comandos desactivada. No se combina ese perfil con el antiguo flag `--sandbox`, que lo sustituiría. Shell y el ejecutor Code Mode de Codex están habilitados para las operaciones locales; navegador, apps, plugins, hooks, memoria y subagentes están desactivados. La conversación se filtra para retirar órdenes de aprobación y enlaces privados antes de pasarla al modelo. El agente no obtiene credenciales de correo o publicación, ni capacidad de commit, push, SMTP o despliegue.

Se exige Linux con bubblewrap y namespaces disponibles. La CLI de Codex debe soportar perfiles de permisos y su ejecutor de herramientas. Los chequeos del código propuesto se ejecutan mediante bubblewrap en namespaces de archivos, procesos y red nuevos: solo se montan el proyecto, los runtimes públicos necesarios, el navegador de pruebas y directorios de resultados/scratch. La red local de ese namespace permite que Playwright acceda a su propio servidor, pero no a Internet ni a los servicios del host. No se monta el resto del equipo, el estado del correo, los sockets de control ni las autenticaciones. Los fallos de aislamiento detienen el intento; no hay una ruta alternativa sin sandbox. No se instala ningún servicio ni dependencia npm adicional para esta capacidad.

Las dependencias proceden del lockfile de la base aprobada y se instalan antes de editar con `--frozen-lockfile --ignore-scripts`. El agente no puede cambiarlas. Antes de ejecutar cualquier código propuesto se revisan todos los archivos modificados, añadidos o borrados, incluidos los ignorados bajo las carpetas editables: se rechazan rutas protegidas, enlaces simbólicos, hardlinks, ejecutables, archivos excesivos y cambios fuera del ámbito. Como límite de una edición pequeña se admiten hasta 40 archivos, 8 MiB por archivo y 32 MiB en total. Se formatea el texto con el runtime confiable del ejecutor y se guarda un manifiesto con ruta, blob original, SHA-256 final y tamaño; no se confía en la lista de cambios declarada por el modelo.

El manifiesto se comprueba después de cada validación y antes de staging/commit. Una alteración manual, un archivo adicional o la mutación de fuentes durante las pruebas impiden subir el cambio. La solicitud sigue vinculada al último mensaje: una corrección mientras el agente trabaja invalida su resultado. Una vez validado se reutilizan las mismas etapas reanudables de PR, Verify, Preview, aprobación, publicación y verificación de producción.

Se registra la intención antes de invocar el agente y el plan completado se conserva en un registro privado sincronizado a disco. Si el proceso cae con un resultado desconocido, no se vuelve a llamar al modelo sobre un worktree parcial: se conserva para reconciliación. Un resultado completo puede reanudarse sin otra llamada al modelo únicamente si los hashes y la identidad de la entrada siguen coincidiendo. La reapertura de solicitudes bloqueadas sigue siendo una operación del responsable con respaldo previo; conserva todos los intentos y archivos anteriores. Instalar una ampliación de alcance requiere fijar el runtime nuevo antes de reabrir el hilo.

## Borrador editorial local (motor anterior)

El planificador recibe también los estados y enlaces de las fichas existentes como contexto de solo lectura. No los convierte en campos editables ni en una verificación actual y no visita sus URLs. Cuando el cliente remite a esos enlaces, no vuelve a pedírselos. La operación revisada `service.<id>.sourceDetails` permite, para Los Arcos y Colin’s, mostrar datos concretos de sus fuentes ya contrastadas y retirar el rótulo de revisión de esas fichas activas. No modifica su estado ni habilita propiedades o componentes arbitrarios. Los demás cambios de presentación se escalan al responsable.

`pnpm email-editor:edit-demo` prepara una copia privada en `/tmp`, con una sustitución determinista del título de la primera tarjeta de portada. `pnpm email-editor:edit-demo --codex` interpreta esa misma petición ficticia con la sesión local de Codex. Ninguno consulta el correo ni modifica los archivos de la web. El resultado contiene `decision.json` y copias de los archivos afectados; se conserva para revisión y no se publica.

El registro actual admite los textos y destinos internos de las tarjetas editoriales de portada, nombre/resumen/dirección ya existentes en fichas de servicios y los campos de contacto municipal. También registra una operación de visibilidad para el aviso «Información en revisión»: ocultarlo solo en la portada mediante una sustitución fija del componente en `BaseLayout.astro`, conservándolo en las demás rutas. La operación fija `sourceDetails=shown` inserta la dirección de Los Arcos y Colin’s, y el horario publicado por TodoBares para Los Arcos, conservando el enlace y el estado de actividad. No añade teléfono ni horario de Colin’s porque las fuentes revisadas no los aportan. Exige coincidencia exacta de identificador, fuente, estado activo y estructura del componente; rechaza datos manuales en conflicto. No admite añadir otras propiedades, fichas, rutas, fuentes, estados de verificación, imágenes ni código arbitrario. Los enlaces solo pueden reutilizar destinos del catálogo; el teléfono actualiza también su enlace de llamada. Los datos oficiales requieren verificación externa por el responsable: el planificador carece de navegación y debe pedir aclaración o bloquear esos cambios; esta fase no automatiza su verificación factual.

El modelo recibe solo textos de la conversación y valores del catálogo, sin rutas ni código. Se ejecuta en una carpeta vacía privada, sin configuración de usuario, reglas, memoria, herramientas de shell, navegador, aplicaciones, plugins ni imágenes. El entorno del proceso se filtra para no heredar credenciales del buzón o GitHub. Conserva acceso a la sesión local de Codex mediante su directorio habitual, sin copiar credenciales. La ejecución tiene timeout y límites de salida; sus diagnósticos no se vuelcan al log de la aplicación.

La respuesta estructurada debe ser una pregunta (`clarify`), un bloqueo (`blocked`) o sustituciones (`ready`). El motor valida identidad de campo, valor anterior, tamaño, formato y el hash de todos los archivos del catálogo; rechaza resultados obsoletos. Modifica los literales registrados mediante el AST de TypeScript y aplica la operación fija de visibilidad del aviso, sin importar ni ejecutar los módulos de datos ni aceptar código propuesto por el modelo. El resultado se prepara en memoria y la demo lo escribe en otra carpeta. La escritura sobre un worktree y la conexión con el estado del correo están disponibles en el modo manual descrito a continuación; los checks del proyecto y la entrega remota están conectados en el modo manual.

El planificador fija `gpt-6-luna` con razonamiento `medium`. Se configura mediante `WEB_EDIT_CODEX_MODEL` y `WEB_EDIT_CODEX_REASONING_EFFORT` en el `.env` privado; la demo también carga estos valores. Ambos se pasan explícitamente a Codex aunque se ignore su configuración de usuario. Los valores ausentes o vacíos usan esos predeterminados; un formato de modelo o esfuerzo inválido detiene la llamada. No hay cambio automático a otro modelo si la llamada falla.

La primera prueba con una respuesta real de Outlook detectó que el proveedor firma contenido, remitente, asunto y Message-ID, pero no `In-Reply-To` ni `References`. Se mantiene la firma completa de los campos que interpretan el mensaje y de su cuerpo. Las cabeceras de ruta solo enlazan solicitudes cuando también están firmadas. Si no lo están, se descartan: el vínculo procede de una referencia JARVIS en el cuerpo firmado y del mismo participante, o del código único de aprobación firmado. Los mensajes de JARVIS añaden esa referencia al enviarse, conservando el asunto y el hilo SMTP. Una respuesta antigua sin referencia se recibe como solicitud independiente solo si su asunto firmado conserva el prefijo del proyecto; nunca usa referencias sin firmar para modificar una solicitud anterior. El separador de citas de Outlook se reconoce para aislar el texto nuevo. Las citas o firmas siguen sin autorizar una aprobación.

## Preparación manual desde el buzón

El modo `prepare` reutiliza el mismo buzón, cursor y remitente de prueba; no reinicializar ni borrar el estado existente. La consulta admite solicitudes y respuestas sin añadir las preguntas ficticias de `mail-test`. Sigue limitada al remitente de prueba configurado; no habilita automáticamente toda la lista de autorizados. Cada comando puede seleccionar este modo sin editar el `.env`:

```bash
WEB_EDIT_MODE=prepare pnpm email-editor:mail-test --poll
WEB_EDIT_MODE=prepare pnpm email-editor:prepare --list
WEB_EDIT_MODE=prepare pnpm email-editor:prepare --request IDENTIFICADOR
```

La lista muestra únicamente identificador y estado. `--request` no envía correo: persiste preguntas y avisos en la bandeja de salida para el siguiente poll, que conserva `WEB_EDIT_SEND_ENABLED=false` salvo habilitación explícita del operador. Las respuestas siguen firmadas por JARVIS y con CCO al buzón; describen que la edición aún no está publicada.

El worker mantiene una exclusión propia, separada de IMAP y del lock de snapshots. Primero registra el mensaje de origen, SHA de `origin/main`, hash del catálogo y nombre de rama. Guarda el plan antes de crear `automation/web-edit-<id>` en `<estado>/worktrees/<id>/tree`. Usa el lock compartido de cron solo para `fetch` y `worktree add`; si está ocupado, conserva el intento para reintentar sin bloquear bandos/noticias ni repetir el modelo cuando ya hay un plan. No cambia la rama del checkout interactivo ni copia `.env` o credenciales al worktree.

Un reinicio puede continuar la fase `planning` o `planned` con su SHA original. Los archivos deben coincidir con la base o con el resultado esperado; cualquier cambio manual, staged, commit nuevo, ruta ocupada, symlink o archivo ajeno detiene la aplicación conservando el worktree. No borra ramas ni worktrees; la fuente original permanece en Git y el historial de intentos en el estado privado. Los locks abandonados requieren reconciliación manual: no se retiran automáticamente.

Si llega otra instrucción mientras Codex o el filesystem trabajan, el resultado anterior pasa a `superseded` y no se ofrece como una revisión válida. Las preguntas y bloqueos se registran una sola vez por entrada. Un fallo conserva la solicitud y genera avisos pendientes para cliente y responsable, sin trazas ni credenciales.

El éxito deja el intento en `prepared` y la solicitud en `checking`: hay cambios locales listos para la entrega descrita a continuación. Las peticiones nuevas utilizan el motor general; los detalles del catálogo y sus snapshots de esta sección describen la compatibilidad con los intentos anteriores. Las pruebas de esta conexión utilizan IMAP simulado y repositorios Git temporales; no acreditan todavía el recorrido completo en el buzón real.

## Entrega manual a GitHub y Preview

```bash
WEB_EDIT_MODE=prepare pnpm email-editor:deliver --preparation IDENTIFICADOR_DEL_INTENTO
```

Este comando sí instala y valida el worktree, crea su commit, sube exclusivamente la rama `automation/web-edit-*` y abre o recupera una PR a `main`. Repetirlo consulta CI y Vercel una sola vez; mientras estén pendientes devuelve `waiting_preview`, sin mantener el lock de Git. No fusiona, no promueve a producción y no envía SMTP. La respuesta con enlace y orden `APROBAR` queda en la bandeja de salida para el siguiente poll.

La instalación usa el lockfile y no ejecuta scripts de instalación. El entorno de validación solo hereda variables de ejecución: no recibe credenciales IMAP/SMTP/GitHub/Vercel ni copia `.env`. Ejecuta formato de los archivos afectados, `format:check`, `typecheck`, `lint`, `test:coverage`, `test:e2e`, `build` y `check:seo`. Los diagnósticos acotados se conservan en `<estado>/validation-logs/` con permisos privados. El contenido debe coincidir con las sustituciones registradas y su formato; cualquier archivo ajeno o modificación manual bloquea la entrega.

El árbol Git validado se persiste antes del commit. La reanudación verifica su árbol, padre, rama y título para reconocer un commit propio ya creado. Antes del push consulta la rama remota y solo acepta ausencia o el mismo SHA; nunca fuerza su actualización. Antes de crear una PR busca todas las PRs de esa rama y comprueba el identificador de automatización, repositorio, base y head. Una PR cerrada, ambigua o alterada no se sustituye automáticamente. Los títulos y cuerpos son genéricos y no contienen copias del correo ni enlaces privados de acceso.

GitHub usa la sesión local de `gh`; Vercel usa `vercel api` con la sesión local, sin extraer ni copiar tokens. El destino inicial corresponde al proyecto y equipo existentes de Palomares, verificados el 2026-12-12; la integración debe apuntar al repositorio `ralph1985/palomares-del-campo`, con producción en `main`. La entrega comprueba estas relaciones y que `main` no haya avanzado, que `Verify` de GitHub Actions pase y que el despliegue Preview corresponda exactamente a proyecto, rama y commit.

Las Previews de este proyecto están protegidas. Si no son accesibles sin credenciales del operador, la entrega recupera o genera un enlace compartido de un día para ese despliegue mediante `/aliases/{deploymentId}/protection-bypass`. No modifica la protección global ni usa una clave de automatización de todo el proyecto. El enlace se comprueba como cliente anónimo, siguiendo solo redirecciones del mismo origen y sus cookies. Una página de login no cuenta como Preview accesible. Los enlaces compartidos se guardan únicamente en el estado privado y el correo; no se imprimen ni se incluyen en la PR. La respuesta del proveedor se conserva privadamente antes de interpretarla y una caché privada vincula el enlace al despliegue y origen exactos. Si Vercel devuelve un conflicto porque el enlace ya existe y su API no expone la clave, el operador lo recupera con el conector de Vercel y lo incorpora a la caché; este caso todavía requiere reconciliación supervisada antes de activar cron. Su expiración puede exigir una renovación antes de aprobar: la futura publicación deberá volver a comprobar el acceso y la revisión.

Cada efecto tiene un checkpoint durable en `deliveries`. Un fallo de validación o una discrepancia bloquea y genera avisos pendientes; un fallo temporal conserva la fase para reconciliar el efecto y reintentar, con un único aviso temporal. Una nueva instrucción invalida el resultado en curso antes de ofrecerlo. El estado antiguo sin `deliveries` sigue siendo legible.

Verificado: primera entrega real supervisada hasta Preview y aceptación SMTP del correo de revisión, con el SHA exacto y acceso comprobado como cliente anónimo. Se conserva el intento fallido de acceso; `reconcileFailedPreview` solo acepta evidencia actual que coincida con base, head, PR y mensaje original, y marca como `cancelled` los avisos pendientes ya superados sin borrar su registro. Pendiente: comprobación del cliente, aprobación y publicación real. El código de fusión/publicación y la instalación de cron siguen fuera de esta etapa.

El usuario solicita pequeños cambios en lenguaje natural por correo. El sistema confirma la recepción, pregunta en el mismo hilo cuando necesita aclaraciones, prepara una Preview y publica solo cuando recibe una aprobación explícita para la versión revisada.

Decisiones acordadas:

- Buzón de dominio propio con IMAP y SMTP, compartido con otros usos.
- Direcciones autorizadas configuradas por Rafa en un `.env` ignorado por Git. La misma lista puede solicitar, iterar y aprobar.
- Asunto de inicio con el prefijo literal `[WEB PALOMARES]`.
- Cron en este equipo cada cinco minutos; requiere que esté encendido y conectado.
- Codex CLI con la sesión local para interpretar las peticiones y proponer las ediciones.
- Textos, enlaces, teléfonos e imágenes, incluidos adjuntos. Diseño, funcionalidades y configuración requieren revisión del responsable.
- Una rama y un worktree temporal por solicitud, partiendo de `origin/main`, y PR hacia `main`. El cliente recibe un enlace de prueba y no necesita conocer `develop`.
- Aprobación mediante `APROBAR <código>`, vinculada a una versión concreta.
- Aviso al responsable configurable ante bloqueos; respuesta al cliente indicando que queda pendiente de revisión.
- Conservación sin caducidad automática de adjuntos, conversación procesada, estados y registros en almacenamiento local privado, fuera de Git. Las credenciales solo se configuran en el entorno privado.

## Componentes y reutilización

El worker será una herramienta local de mantenimiento, separada del build de Astro y del backend Convex. No requiere un servidor público, un CMS ni una base de datos nueva.

| Pieza propuesta                                             | Responsabilidad                                                            |
| ----------------------------------------------------------- | -------------------------------------------------------------------------- |
| `scripts/run-email-editor.sh`                               | Entorno de cron, rutas absolutas y entrada al proceso                      |
| `scripts/email-editor/config.ts`                            | Lectura y validación de configuración, sin imprimir valores privados       |
| `scripts/email-editor/imap.ts`, `mime.ts`, `smtp.ts`        | Lectura IMAP, MIME, resultados de autenticación del proveedor y envío SMTP |
| `scripts/email-editor/mail-test.ts`, `mail-cli.ts`          | Coordinación y comandos del modo de prueba                                 |
| `scripts/email-editor/store.ts`                             | Estado durable, mensajes deduplicados y bandeja de salida                  |
| `scripts/email-editor/workflow.ts`                          | Transiciones puras y decisiones de reanudación                             |
| `scripts/email-editor/editorial.ts`, `editorial-planner.ts` | Contexto acotado para Codex y aplicación validada del plan editorial       |
| `scripts/email-editor/github.ts`                            | Ramas, worktrees, PRs y fusión condicionada                                |
| `scripts/email-editor/deployments.ts`                       | Relación entre SHA, Preview y producción                                   |

La tabla describe la separación objetivo. `workflow.ts` y `store.ts` ya existen; `inbox.ts`, `outbox.ts`, `schema.ts`, `validation.ts`, `types.ts` y `core.ts` completan el núcleo. El correo usa [ImapFlow](https://imapflow.com/docs/api/imapflow-client/) 2.12.2, [PostalMime](https://github.com/postalsys/postal-mime) 4.2.1, [mailauth](https://github.com/postalsys/mailauth) 8.2.1 para DKIM y Nodemailer. El preparador local `editorial.ts` y el planificador `editorial-planner.ts` ya existen; `preparation.ts` y `worktree.ts` los conectan con el estado y los worktrees; los adaptadores de entrega y Preview existen; la publicación tras aprobación sigue pendiente.

Reutilizar los patrones de `scripts/news-discovery-worktree.ts`, `scripts/news-discovery-prompt.ts` y `scripts/cron-worktree-lock.py`, sin cambiar el comportamiento de noticias ni bandos. El editor utiliza un buzón independiente: no toma credenciales de `BANDOS_*`. Activar la antigua opción `WEB_EDIT_REUSE_BANDOS_MAILBOX` se rechaza para impedir conexiones accidentales al buzón anterior.

## Núcleo local disponible

```bash
pnpm email-editor:simulate --state-dir /tmp/palomares-email-editor-demo
```

El padre del directorio debe existir y no contener enlaces simbólicos. La simulación crea un directorio privado fuera del repositorio y ejecuta una conversación ficticia: recepción, aclaración, Preview, aprobación y confirmación de producción simuladas. Usa direcciones y URLs de `example.test`; no lee `.env`, llama a Codex, cambia código, envía correo ni accede a proveedores. Las respuestas quedan pendientes en la bandeja de salida local. Al repetirla sobre su mismo estado completado no duplica la conversación.

`simulation.ts` contiene los fixtures y `simulate.ts` es la entrada CLI. `receiveMessage` solo acepta objetos normalizados y validados; `mime.ts` realiza esa transformación para el modo de prueba descrito abajo. Los estados `publishing` y `published` de la simulación no prueban una fusión o un despliegue reales. La validación y transformación de imágenes para publicarlas, así como la verificación remota de checks/despliegues, pertenecen a las siguientes etapas.

El almacén conserva en un único snapshot JSON las entradas admitidas, recibos deduplicados, transiciones, versiones de revisión anteriores y respuestas pendientes. Cada transacción utiliza exclusión entre procesos y reemplazo atómico con sincronización a disco. El callback es síncrono: se registran intenciones y resultados en transacciones distintas, sin ejecutar trabajo externo bajo el lock. La publicación y los resultados de edición requieren comprobar la revisión o mensaje de origen correspondiente; una respuesta nueva invalida el resultado anterior.

Límites de esta etapa:

- Snapshot máximo de 32 MiB: al alcanzarlo, bloquear sin descartar registros. Antes de un uso prolongado se deberá ampliar el almacenamiento conservando el historial.
- Un proceso terminado durante una transacción puede dejar `writer.lock`; durante una consulta de correo, `mail-session.lock`. El siguiente proceso se bloquea, sin asumir que el lock está obsoleto. El responsable debe comprobar que no existe un escritor o consulta activa y conservar una copia privada antes de retirar un bloqueo residual. No retirar automáticamente estos archivos ni editar `state.json` para forzar una publicación.
- Tras interrumpir una entrega, `recoverInterruptedDeliveries` convierte `in_flight` en `uncertain`. No reenviar sin reconciliar el envío con el proveedor. Este núcleo no envía mensajes ni decide por sí solo si SMTP aceptó una entrega.
- El estado de simulación está destinado a pruebas. La activación real deberá utilizar otro directorio y un adaptador que no pueda confundir fixtures con entradas auténticas.

Las pruebas focalizadas se ejecutan con `pnpm exec vitest run tests/unit/email-editor-*.test.ts`; `pnpm test:coverage` incluye el núcleo en los umbrales generales del proyecto. La CLI se comprueba mediante subprocesos y el motor de conversación mediante fixtures.

## Correo en modo de prueba

Las respuestas se presentan como **JARVIS · Palomares del Campo** y llevan firma del asistente. Los textos compartidos viven en `scripts/email-editor/messages.ts`: usan primera persona, describen el estado real y dejan claro el siguiente paso. No inventan nombres del destinatario, no anuncian cambios que no se han realizado y llaman «enlace de prueba» a la Preview. El transporte añade una sola firma y un aviso breve del modo de prueba.

Todas las respuestas, incluidos los avisos al responsable, llevan **CCO al propio buzón configurado** (`WEB_EDIT_FROM` o, en su defecto, `WEB_EDIT_IMAP_USER`). No se necesita una variable nueva. El destinatario principal permanece en `To`; el CCO solo se añade al sobre SMTP y se elimina de las cabeceras visibles. Los destinatarios se deduplican si el responsable es el propio buzón y se comprueba la aceptación SMTP de todos ellos. Una aceptación parcial se trata como incierta y no se reenvía automáticamente.

La [plantilla de configuración](../scripts/email-editor/mail-test.env.example) solo contiene nombres y valores seguros por defecto. Añadir sus claves al `.env` privado sin reemplazar el contenido existente; `.env.local` tiene precedencia siguiendo la convención del proyecto. Las variables del proceso prevalecen sobre ambos archivos. No imprimir ni compartir los valores de contraseñas.

Preparación para una prueba supervisada:

1. Rellenar la cuenta IMAP, su contraseña y la lista permitida. `WEB_EDIT_FROM` y el usuario SMTP vacíos usan el usuario IMAP; una contraseña SMTP vacía usa la IMAP únicamente si ambos usuarios coinciden. El responsable y `WEB_EDIT_TEST_SENDER` vacíos usan el primer remitente autorizado. Este último es el único remitente que se atiende durante esta fase. Se pueden definir todos los valores por separado si hace falta.
2. Elegir `WEB_EDIT_MODE=mail-test` y un `WEB_EDIT_STATE_DIR` privado fuera del repositorio, con padre existente sin enlaces simbólicos. No reutilizar el estado de simulación. Mantener `WEB_EDIT_SEND_ENABLED=false`.
3. Mantener `WEB_EDIT_AUTH_MODE=dkim`, el valor por defecto: comprueba criptográficamente las firmas con las claves públicas DNS. No necesita marcar las cabeceras del receptor como confiables. El modo opcional `trusted-headers` exige identificar `WEB_EDIT_TRUSTED_AUTHSERV_ID` y verificar que el servidor elimina resultados falsificados y antepone sus propios `Authentication-Results` antes de establecer `WEB_EDIT_AUTH_HEADERS_VERIFIED=true`. En ese modo se exigen DKIM y DMARC `pass` alineados. No se cambia automáticamente de un modo al otro tras un fallo de autenticación.
4. Validar sintaxis de configuración sin red. Después inicializar una vez el cursor del buzón: conecta por IMAP de solo lectura y guarda `UIDNEXT - 1`, omitiendo los correos históricos. No descarga cuerpos ni envía mensajes.

```bash
pnpm email-editor:mail-test --check-config
pnpm email-editor:mail-test --initialize
```

Con el modo DKIM seleccionado, enviar desde la dirección de prueba un nuevo correo con `[WEB PALOMARES]` y consultar manualmente:

```bash
pnpm email-editor:mail-test --poll
```

Con envíos desactivados, solo registra las entradas admitidas y deja sus respuestas pendientes. El JSON contiene texto privado y no debe copiarse al chat ni al repositorio. Cuando se haya revisado esa preparación y se autorice la prueba de respuesta, establecer `WEB_EDIT_SEND_ENABLED=true` y repetir `--poll`. Las respuestas son texto plano, conservan `Message-ID`, `In-Reply-To` y `References`, y se dirigen al remitente de prueba o al responsable, con el CCO propio indicado arriba. No se copian `Cc`, `Bcc` ni `Reply-To` del mensaje recibido.

La conversación de esta fase confirma la recepción y hace una pregunta fija para comprobar que la respuesta regresa al mismo hilo. Al recibirla, confirma el enlace de la conversación y da por terminada la prueba de correo, sin repetir la misma pregunta. No utiliza Codex, edita archivos, abre PRs ni publica, incluso si recibe una orden `APROBAR`. No se instala cron.

Comportamiento operativo comprobado con fixtures:

- IMAP usa TLS implícito con validación de certificado (993 por defecto) y `readOnly`; las consultas usan UIDs y no modifican flags, carpetas ni etiquetas. SMTP usa TLS directo o STARTTLS obligatorio, según configuración, y desactiva logs de protocolo y acceso a archivos/URLs en el mensaje.
- Cada consulta inspecciona una ventana finita de hasta 250 UIDs. Primero obtiene cabeceras y tamaño. En modo DKIM, el remitente permitido, asunto/hilo y presencia de firma filtran candidatos antes de descargar el cuerpo; solo la verificación criptográfica completa permite admitirlos. Límite de mensaje de 25 MiB, cabeceras de 64 KiB, 100 partes MIME y 20 niveles de anidación. El cuerpo de correos ajenos a esos filtros no se descarga.
- Guarda el RFC822 original completo, incluidos adjuntos, en `sources/<sha256>.eml`, con permisos privados, sin ejecutar ni publicar su contenido. `sourceHash` liga la entrada a ese original. Los archivos originales se conservan; su transformación en imágenes de la web pertenece a otra etapa.
- Registra la entrada, la respuesta pendiente y el avance del cursor en una única transacción. Si una descarga falla, no avanza sobre ese mensaje. Un original conservado antes de un fallo posterior puede quedar sin referencia en el snapshot y se mantiene para revisión.
- El cambio de cuenta, carpeta, remitente de prueba, retroceso de `UIDNEXT` o cambio de `UIDVALIDITY` detiene el flujo. No se reinicializa automáticamente para evitar perder o repetir solicitudes; la reconciliación de una reindexación sigue siendo manual en esta fase.
- Una lease `mail-session.lock` excluye consultas y envíos simultáneos; las transacciones cortas del snapshot usan otro lock. Los resultados SMTP inciertos detienen la bandeja de salida, sin reenvíos automáticos. La reconciliación con Enviados no está automatizada todavía. Un resultado SMTP confirmado solo acredita aceptación del servidor, no entrega final al destinatario.
- Rebotes, listas y respuestas automáticas se omiten. En modo `trusted-headers`, las cabeceras de autenticación ausentes o ambiguas impiden la admisión. En modo DKIM, `Authentication-Results` y ARC no acreditan el origen: únicamente una firma criptográficamente válida lo hace. HTML aislado, firmas y códigos citados no autorizan publicaciones. Los mensajes se cuentan sin imprimir sus cuerpos ni datos de contacto.

SMTP y el regreso de una respuesta del cliente al hilo requieren la prueba supervisada real. Las verificaciones con mocks no equivalen a comprobar esos extremos en el proveedor.

La verificación DKIM local requiere un único `From` válido idéntico al remitente de prueba y una firma alineada exactamente con su dominio, RSA-SHA256 de al menos 2048 bits o Ed25519-SHA256. Rechaza firmas de prueba, caducadas, cuerpos parcialmente firmados (`l=`), cabeceras críticas duplicadas y firmas que no cubran From, Date, Subject, Message-ID y las cabeceras MIME o de hilo presentes. Valida que el destinatario contenga el buzón del editor; no afirma que el proveedor haya firmado `To`. Consulta solo claves TXT DKIM del dominio esperado, con un máximo de cinco firmas, seis consultas DNS y veinte segundos. Los fallos temporales preservan el cursor para reintentar; un fallo de firma permanente no autentica el mensaje. DKIM no demuestra control individual del buzón dentro de un dominio ni evita por sí solo todos los replays: la lista explícita, los Message-ID deduplicados y la futura aprobación por código y versión siguen siendo necesarios. Algunos proveedores no firman todos los campos exigidos: se rechaza el mensaje, sin rebajar la política automáticamente.

### Configuración de DonDominio

El proveedor elegido es DonDominio. Su [guía oficial](https://www.dondominio.com/es/help/88/como-configuro-las-cuentas-correo-en-microsoft-outlook/) especifica `imap.dondominio.com`, puerto 993 con TLS, y `smtp.dondominio.com`, puerto 587 con STARTTLS. El usuario de ambos servicios es la dirección completa del buzón; la contraseña es la de esa cuenta. La plantilla incluye ya esos servidores. `WEB_EDIT_SMTP_SECURE=false` selecciona STARTTLS obligatorio en el adaptador; `requireTLS=true` impide continuar sin cifrado.

Los datos privados se configuran en `WEB_EDIT_IMAP_USER`, `WEB_EDIT_IMAP_PASSWORD`, `WEB_EDIT_ALLOWED_SENDERS` y `WEB_EDIT_STATE_DIR`. Las direcciones del buzón entrante, usuario SMTP y salida normalmente coinciden: no hay que repetirlas salvo que se necesite otra configuración. Las claves se añaden al `.env` privado sin reemplazarlo y sin compartir sus valores en el chat.

La dirección del nuevo buzón se introduce en `WEB_EDIT_IMAP_USER` y su contraseña en `WEB_EDIT_IMAP_PASSWORD`. SMTP y dirección de salida vacíos heredan esa cuenta, por lo que no hace falta repetirla. El buzón de bandos conserva su configuración y no participa en el editor. La lista `WEB_EDIT_ALLOWED_SENDERS` siempre requiere una decisión explícita: ni el buzón ni el destinatario previo de avisos se incorporan automáticamente a ella. Al cambiar de buzón, elegir un nuevo directorio de estado: conservar el cursor anterior sin borrarlo ni reinicializarlo como si perteneciera a la cuenta nueva.

Para DonDominio se utiliza `WEB_EDIT_AUTH_MODE=dkim`. `WEB_EDIT_TRUSTED_AUTHSERV_ID` puede quedar vacío y `WEB_EDIT_AUTH_HEADERS_VERIFIED=false`: no intervienen en ese modo. La consulta puede autenticar localmente el correo sin declarar confiable una cabecera desconocida. `WEB_EDIT_SEND_ENABLED=false` mantiene SMTP desactivado.

No se ha encontrado en la ayuda oficial consultada una garantía sobre el identificador de `Authentication-Results` ni la eliminación de cabeceras falsificadas. En el correo real de prueba no apareció esa cabecera, aunque sí una firma DKIM válida. Por eso se eligió verificación criptográfica local, sin confiar en el resultado ARC transportado por el mensaje. No se asume que el identificador de confianza sea `imap.dondominio.com` o `smtp.dondominio.com` ni se ha contactado con soporte.

## Entrada, autenticidad e hilos

1. Abrir IMAP con TLS y validación de certificado. Consultar primero cabeceras; descargar cuerpos y adjuntos solo de candidatos al flujo.
2. Admitir solicitudes nuevas únicamente con un solo remitente autorizado y el prefijo acordado. Comparar direcciones completas, nunca nombres visibles, subcadenas o dominios completos.
3. La lista de direcciones no autentica por sí sola el mensaje. Verificar DKIM localmente o, solo si se elige `trusted-headers`, comprobar previamente cómo el proveedor establece esa confianza. No confiar en cabeceras `Authentication-Results` arbitrarias aportadas por el emisor. Si no puede establecerse la autenticidad, bloquear acciones; un fallo temporal no debe consumir la entrada.
4. Asociar respuestas mediante `In-Reply-To` y `References` contra identificadores registrados. El asunto, el código o un identificador de solicitud aislado no bastan para cambiar de hilo. Revalidar remitente y autenticidad en cada respuesta.
5. Una respuesta vinculada puede llevar `Re:` u otro asunto; no necesita repetir el prefijo. Si llega una solicitud sin relación verificable con un hilo, tratarla como nueva, nunca adivinar la asociación por su texto.
6. Responder al remitente autorizado registrado y añadir únicamente el CCO propio configurado. No copiar destinatarios `Cc`/`Bcc` recibidos, no hacer responder a todos ni seguir un `Reply-To` ajeno a la dirección autorizada. Las copias del propio asistente se omiten en la entrada para evitar bucles.
7. Ignorar correos del propio worker, rebotes y respuestas automáticas; emitir mensajes con cabeceras de respuesta automática adecuadas para evitar bucles.

El buzón general queda intacto: usar lectura sin marcar como leído y no mover, borrar ni modificar etiquetas o flags. No depender de `UNSEEN` para descubrir mensajes. Deduplicar por cuenta, carpeta, `UIDVALIDITY` y UID; usar también `Message-ID` y huella del contenido para reconciliar una reindexación sin ejecutar dos veces una orden.

La primera activación registra el límite actual de UIDs: no procesa correos históricos por defecto. Un reinicio normal conserva el cursor y recoge lo recibido mientras el equipo estuvo apagado. Si cambia `UIDVALIDITY`, reconciliar antes de avanzar; no perder peticiones por reinicializar el cursor.

## Conversación y estados

| Estado              | Acción y salida                                                                             |
| ------------------- | ------------------------------------------------------------------------------------------- |
| `received`          | Persistir solicitud y encolar el acuse «Hemos recibido tu petición y la estamos procesando» |
| `clarifying`        | Enviar una pregunta concreta y esperar una respuesta válida del hilo                        |
| `queued`            | Petición suficientemente clara, pendiente del turno de edición                              |
| `editing`           | Preparar worktree, aplicar el plan permitido y validar                                      |
| `checking`          | Commit, push y PR propios; esperar checks y Preview del SHA esperado                        |
| `awaiting_approval` | Enviar resumen, URL de prueba y código de esta versión                                      |
| `publishing`        | Verificar autorización, fusionar y esperar producción                                       |
| `published`         | Verificar despliegue y avisar con el enlace público                                         |
| `blocked`           | Guardar fase y motivo, avisar al responsable y comunicar la espera al cliente               |

Una respuesta normal con correcciones en `awaiting_approval` invalida el código anterior y vuelve a aclaración o edición. En otros estados se registra para el siguiente paso seguro. Si llega durante una validación, no enviar una Preview como definitiva sin incorporar o aclarar esa respuesta.

El worker procesa las entradas de un hilo en orden y drena las respuestas pendientes antes de intentar publicar. Una corrección recibida después de una aprobación pero antes de la fusión la invalida. Tras una fusión confirmada, otra petición se tramita como una nueva revisión: no puede deshacer una publicación ya realizada.

El comando de aprobación se interpreta mediante código determinista, nunca por el modelo: debe ser la única línea nueva no vacía, exactamente `APROBAR <código>`. El historial citado, firmas o HTML no pueden aportar una aprobación; si no se puede separar el contenido nuevo con certeza, pedir una respuesta limpia. Un «ok» o una orden con texto adicional no publica.

Un bloqueo conserva el estado reanudable. Reintentar consultas de red con espera creciente y límite; no repetir indefinidamente una edición fallida ni una mutación cuyo resultado es incierto. Si SMTP tampoco funciona, conservar el aviso pendiente y mostrar un diagnóstico local sin contenido privado. El cliente recibe información útil, no trazas internas.

## Persistencia y recuperación

Usar un directorio dedicado fuera del repositorio, por ejemplo `~/.local/state/palomares-del-campo/email-editor/`, con directorios `0700`, archivos `0600` y sin enlaces simbólicos admitidos. Un único escritor simplifica el almacenamiento inicial en JSON versionado; no hace falta incorporar SQLite ni Convex.

Conservar por solicitud: identificador aleatorio, participante autorizado, referencias del hilo, entradas admitidas, adjuntos originales y derivados, historial de transiciones, rama/worktree, PR, SHA base y head, resultados de checks, despliegues, versión de aprobación y efectos externos pendientes. Los títulos de ramas, commits, PRs y sus descripciones no contendrán direcciones privadas, copias del correo ni adjuntos ajenos al contenido solicitado.

Cada transición durable utiliza escritura temporal, sincronización y renombrado atómico; las entradas procesadas y la salida pendiente se registran juntas antes de avanzar el cursor. El modelo de efectos externos es «intención persistida → ejecución → reconciliación → resultado persistido». Un esquema inválido o almacenamiento corrupto bloquea el proceso; no se reconstruye publicando de nuevo.

- **Correo:** generar y guardar un `Message-ID` estable por salida. Si SMTP confirma, registrar la aceptación. Si el proceso cae en la ventana incierta, buscar ese ID en Enviados cuando el proveedor lo soporte; si no hay forma fiable de resolverlo, bloquear el reenvío para revisión. SMTP no garantiza entrega exactamente una vez ni todos los proveedores guardan los envíos en Enviados.
- **GitHub:** buscar primero la rama y PR propias. Tras un timeout de push, apertura o fusión, leer el estado remoto antes de repetir. No interpretar un fallo de notificación como permiso para repetir la operación.
- **Aprobación:** guardar el código como huella, junto a solicitud, versión, PR, base, head y despliegue revisado. Conservar evidencia de quién aprobó y qué mensaje lo hizo. Un código consumido no inicia otra publicación.
- **Worktree:** mantener el de cada solicitud entre ejecuciones y hasta su cierre. No retirar automáticamente worktrees ni registros en esta primera versión; no usar operaciones forzadas. Los datos se conservan hasta que Rafa decida una política de limpieza.

La conservación incluye contenido que puede ser personal: solo se guarda lo admitido por este flujo, no una copia del buzón general. Los logs técnicos registran IDs y fallos redactados, sin cuerpos, secretos ni códigos. El publicador crea una copia inmutable `before-publication-<id>.json` en el mismo directorio privado, antes de consumir cada aprobación; no incluye credenciales. Protege ante fallos de proceso, pero no ante pérdida del disco: el ciclo programado añade copias horarias locales separadas del estado; un respaldo fuera del equipo requiere una decisión adicional.

## Contrato del motor anterior y adjuntos

El motor general se describe en «Edición general de código»: usa herramientas locales dentro de un perfil restringido y el worker conserva las etapas de validación y publicación. El motor anterior de campos sigue funcionando sin herramientas para sus intentos ya registrados. Ninguna sesión recibe el `.env`, credenciales, estado local ni el resto del buzón.

El plan solo puede contener objetivos editoriales registrados, valor anterior esperado, valor nuevo y referencias a adjuntos admitidos. No puede elegir rutas arbitrarias ni cambiar sus propios permisos. Si el contenido no coincide o hay varios objetivos posibles, volver a preguntar.

La implementación empezará por un registro explícito de campos editables. Candidatos del árbol actual son los datos de contacto de `src/data/site-footer.ts` y los textos de fichas de `src/data/services.ts`. Se habilitarán mediante adaptadores para campos concretos; permitir un archivo TypeScript completo permitiría modificar código y no cumple este diseño. Textos embebidos en Astro necesitan un adaptador o extracción editorial revisada antes de habilitarlos.

Para cada campo: validar longitud, esquema y semántica. En enlaces permitir protocolos adecuados al campo (`https`, enlaces internos, `mailto` o `tel`), nunca `javascript` ni HTML ejecutable. Modificar únicamente literales admitidos y comprobar estructuralmente que el resto del módulo se conserva. No insertar imports, expresiones, scripts, manejadores HTML, MDX ni componentes desde un correo.

Agenda, bandos importados, fuentes oficiales, fechas y noticias mantienen sus reglas editoriales. No sobrescribir generados ni retirar fuentes para acomodar una petición. Si el cambio afecta a datos oficiales o exige una fuente que falta, preguntar o escalar. Las afirmaciones del correo no se convierten en hechos verificados por intervención del modelo.

Para imágenes, propuesta inicial de límites configurables: hasta cinco por mensaje, 10 MiB por imagen, 25 MiB de mensaje total y 40 megapíxeles decodificados por imagen. Validar bytes reales, dimensiones y formato JPEG, PNG o WebP; rechazar SVG, archivos comprimidos, ejecutables, adjuntos cifrados y formatos no admitidos. Los límites de lectura se aplican antes de descargar o decodificar el contenido completo.

Generar derivados con Sharp, quitar metadatos y usar nombres internos seguros sin rutas procedentes del adjunto. Guardar originales solo en el estado privado; al repositorio llegan los derivados destinados a publicarse. Pedir destino, texto alternativo y atribución o permiso de uso cuando falten. No descargar automáticamente imágenes de enlaces del correo. La retención íntegra no elimina los límites de admisión por mensaje.

El diff final se comprueba independientemente del resultado de Codex: solo campos y assets admitidos, más la entrada operativa de changelog cuando corresponda. Sin cambios en dependencias, workflows, scripts, configuración, backend, estilos, reglas del agente o secretos. No aceptar una solicitud cuyo alcance no pueda comprobarse de forma determinista. `editorial-service-details.ts` contiene la operación fija de fichas y sus valores públicos revisados: escribe únicamente las propiedades revisadas de `services.ts` y una condición por identificador alrededor del rótulo de `ServiceCard.astro`; conserva las otras fichas y el resto del componente. Actualiza además secciones fijas de `tests/unit/services.test.ts` y `tests/e2e/services-directory.spec.ts` para exigir los valores revisados exactos y mantener los contactos de las demás fichas sin datos no resueltos; no permite editar otras pruebas ni cambiar sus aserciones libremente.

## GitHub, Preview y publicación

1. Verificar repositorio, cuenta de GitHub, disponibilidad de credenciales y permisos. Obtener `origin/main` sin cambiar el checkout interactivo ni el worktree de cron existente.
2. Crear rama `fix/email-edit-<id>-v<versión>` y worktree privado propio desde el SHA obtenido. No usar texto del correo como comando ni nombre de ruta.
3. Aplicar solo cambios admitidos. Ejecutar formato, typecheck, lint, cobertura, E2E cuando afecte rutas/interacciones, build, SEO cuando corresponda y `git diff --check`. Para imágenes y contenido visible, revisar comportamiento responsive y accesibilidad mediante navegador automatizado; ejecutar `qa:visual` si hay servidor de validación disponible.
4. Inspeccionar diff y lista exacta de archivos antes del commit. Commit en inglés, push únicamente a la rama propia y PR hacia `main`. No hacer push directo a `main` ni activar auto-merge anticipadamente.
5. Esperar `Verify` y todos los checks exigidos. Resolver la Preview por repositorio, rama y SHA completo; exigir estado listo y acceso comprobado para el cliente. No construir su URL a partir del nombre de rama ni enviar como válida una Preview de otro commit.
6. Guardar versión, base, head, PR y despliegue. Generar un código aleatorio de al menos 128 bits, enviar enlace de prueba, resumen y orden exacta. La rama y PR pueden incluirse como referencia técnica secundaria; el enlace permite revisar sin conocimientos de Git.
7. Al aprobar, revalidar remitente, hilo, código, permisos actuales y estado abierto de la PR. Comprobar que base, head, despliegue y checks siguen correspondiendo a la revisión enviada. La fusión debe exigir el head esperado de forma atómica; un cambio concurrente no puede colarse entre comprobación y escritura.
8. Si `main` avanzó desde la base revisada, invalidar la aprobación y reconstruir el cambio en una nueva rama desde el `origin/main` actual. No hacer rebase, merge local ni force push. Conservar la PR anterior como sustituida y pedir revisión con nueva Preview y código. Los conflictos editoriales se escalan, no se resuelven adivinando.
9. Publicar una solicitud cada vez. Si el proveedor no puede garantizar la condición sobre la base en la fusión, depender de protección de rama actualizada y checks del resultado integrado; verificar ese comportamiento antes de habilitar publicación automática. No omitir protecciones ni usar privilegios administrativos para sortearlas.
10. Tras fusionar, reconciliar el commit resultante y verificar un despliegue de producción listo para ese commit. Solo entonces contestar «publicado». Si la fusión ocurrió pero el despliegue falla, informar de ambas cosas por separado; no volver a fusionar ni hacer rollback automático. Si otro cambio lo sustituye antes de verificarlo, informar y reconciliar la relación entre commits sin afirmar una verificación inexistente.
11. Crear o reutilizar una PR interna para llevar el cambio de `main` a `develop`, evitando duplicados con las automatizaciones existentes. No mezclar cambios pendientes de `develop` en la petición del cliente. La fusión de esa PR interna queda sujeta al procedimiento habitual y su autorización.

Un comando de aprobación autoriza únicamente el cambio revisado. No autoriza eliminar archivos, desplegar Convex, cambiar infraestructura ni publicar una corrección distinta tras un fallo. Esas situaciones requieren intervención del responsable.

## Publicación manual reanudable

El comando está desactivado por defecto mediante `WEB_EDIT_PUBLISH_ENABLED=false`. La configuración puede comprobarse sin red ni envío:

```bash
WEB_EDIT_MODE=prepare pnpm email-editor:publish --check-config
```

Para una solicitud que ya tenga la aprobación exacta del cliente:

```bash
WEB_EDIT_MODE=prepare WEB_EDIT_PUBLISH_ENABLED=true pnpm email-editor:publish --request IDENTIFICADOR
```

Cada llamada realiza como máximo una consulta de producción y no espera en bucle: repetir la misma orden para consultar el avance. Antes de fusionar comprueba la cuenta GitHub, la PR y su árbol validado, el Preview revisado, la base y las protecciones de `main` (`Verify` de GitHub Actions, rama actualizada y aplicación también a administradores). Consulta después el buzón con SMTP desactivado; si queda un lote sin leer o aparece una corrección, no fusiona. Conserva una copia privada y una intención con la revisión consumida antes de invocar la fusión con el head esperado. Si la base o el head avanzan antes de guardar la intención, invalida el código y devuelve la solicitud a `queued`: necesita una preparación nueva desde `main`, otra Preview y otra aprobación. No instala cron ni cambia sus interruptores globales.

La frontera de publicación es la intención durable bajo el lease de correo: las entradas recogidas antes de esa frontera pueden cancelar la aprobación. No existe una transacción atómica entre IMAP y GitHub. Las instrucciones recogidas cuando la publicación ya está en curso se conservan como una solicitud nueva, sin alterar la revisión consumida. Las aprobaciones repetidas no vuelven a fusionar.

Si cae entre guardar la intención y confirmar la fusión, las llamadas siguientes solo consultan GitHub: incluso si la PR sigue abierta, no repiten el PUT. Conservar el estado y avisar al responsable; una PR abierta puede significar tanto que la petición no se ejecutó como que el resultado aún no es conocido. Hace falta reconciliación supervisada antes de un nuevo intento. No editar a mano el snapshot, eliminar locks ni restablecer el código consumido para forzar la operación.

Tras confirmar la fusión, exige dos padres (base y head revisados) y el mismo árbol validado. Comprueba proyecto, equipo, repositorio, rama `main`, entorno Production, SHA, estado `READY`, asignación del dominio y acceso HTTP anónimo; vuelve a comprobar dominio y `main` tras el acceso. No promociona un Preview. Si producción falla o transcurren 30 minutos sin verificarla, bloquea y avisa sin rollback ni nueva fusión. Si otro commit sustituye al esperado, no lo presenta como verificado.

La confirmación se encola una sola vez, ligada al hilo; este comando no crea transporte SMTP. Se envía mediante la consulta normal cuando `WEB_EDIT_SEND_ENABLED` esté autorizado, con el CCO propio y la política habitual de envíos inciertos. Después crea o reutiliza una PR interna `main` → `develop`, sin fusionarla. Si esa apertura pierde la respuesta, busca la PR antes de reintentar; el fallo no vuelve a publicar ni duplica el correo. Las solicitudes publicadas mediante el procedimiento supervisado anterior se reconocen y no se vuelven a ejecutar.

## Ejecución y configuración

Separar la consulta de correo del trabajo largo: cada tick incorpora entradas y salidas breves; un proceso de trabajo, con exclusión propia, ejecuta como máximo una edición o publicación simultánea. El próximo tick puede seguir acusando recibo mientras Codex o CI trabajan. Usar persistencia como comunicación entre procesos y locks cortos para escribir estado.

Las operaciones Git que comparten repositorio deben respetar el lock común existente de cron, sin mantenerlo mientras se espera al cliente o durante consultas periódicas de CI/Vercel. El trabajo largo no puede bloquear bandos y noticias durante toda una conversación. Cada fase tendrá timeout y se reanudará al siguiente tick; no mantener una sesión IMAP abierta mientras Codex trabaja.

El wrapper usará rutas absolutas, PATH explícito, entorno privado y el repositorio de ejecución configurado. No depender del shell interactivo ni copiar todo el `.env` a los worktrees. El modo inicial será simulación sin efectos; los modos de prueba, preparación de PR y publicación estarán separados, con publicación desactivada por defecto. La simulación local con fixtures no accede al buzón ni a GitHub.

Variables del diseño completo; `config.ts` ya consume las de correo, autorización y `WEB_EDIT_MODE`/`WEB_EDIT_STATE_DIR` para las pruebas. Las de modelo y esfuerzo ya las consume el planificador; las restantes de Codex, repositorio y despliegues quedan reservadas para etapas posteriores:

| Grupo        | Variables                                                                                                                           |
| ------------ | ----------------------------------------------------------------------------------------------------------------------------------- |
| Buzón        | `WEB_EDIT_IMAP_HOST`, `WEB_EDIT_IMAP_PORT`, `WEB_EDIT_IMAP_USER`, `WEB_EDIT_IMAP_PASSWORD`, `WEB_EDIT_IMAP_MAILBOX`                 |
| SMTP         | `WEB_EDIT_SMTP_HOST`, `WEB_EDIT_SMTP_PORT`, `WEB_EDIT_SMTP_SECURE`, `WEB_EDIT_SMTP_USER`, `WEB_EDIT_SMTP_PASSWORD`, `WEB_EDIT_FROM` |
| Autorización | `WEB_EDIT_ALLOWED_SENDERS`, `WEB_EDIT_ADMIN_TO`, `WEB_EDIT_TRUSTED_AUTHSERV_ID`                                                     |
| Prueba       | `WEB_EDIT_TEST_SENDER`, `WEB_EDIT_AUTH_HEADERS_VERIFIED`, `WEB_EDIT_SEND_ENABLED`, `WEB_EDIT_PUBLISH_ENABLED`                       |
| Modelo       | `WEB_EDIT_CODEX_MODEL`, `WEB_EDIT_CODEX_REASONING_EFFORT`                                                                           |
| Ejecución    | `WEB_EDIT_STATE_DIR`, `WEB_EDIT_REPO_DIR`, `WEB_EDIT_CODEX_BIN`, `WEB_EDIT_CODEX_TIMEOUT_MS`, `WEB_EDIT_MODE`                       |
| Despliegues  | `WEB_EDIT_VERCEL_PROJECT_ID`, `WEB_EDIT_VERCEL_TEAM_ID`, `WEB_EDIT_SITE_URL`                                                        |

Las direcciones se configurarán como listas exactas validadas. TLS será obligatorio también con STARTTLS cuando proceda; no aceptar degradación silenciosa. Las credenciales de GitHub y Vercel usarán mecanismos locales autorizados, con acceso mínimo, sin aparecer en argumentos, prompts, diffs o logs. Fijar repositorio y proyecto en configuración controlada por el responsable, no en el correo.

## Implementación por etapas y pruebas de aceptación

1. **Núcleo con fixtures (implementado):** estados, almacenamiento, hilos, deduplicación, parser de aprobación y bandeja de salida. Sin acceso remoto ni nuevas dependencias de correo.
2. **Correo en prueba controlada (adaptadores implementados):** IMAP/MIME, TLS, almacenamiento de originales y SMTP comprobados con fixtures y mocks; configuración, recepción DKIM y dos envíos del hilo comprobados en real. La conexión manual con el editor está probada con fixtures; el recorrido real completo hasta publicación ya se ha comprobado de forma supervisada.
3. **Edición y Preview (preparador local implementado):** catálogo de campos y borradores separados con una prueba real de Codex. Preparación desde el estado del correo y worktrees implementada y probada localmente. Validaciones, commit, push, PR y comprobación de Preview implementados con fixtures; Preview real supervisada comprobada; los enlaces propios conservados se vuelven a comprobar. Los adjuntos siguen fuera del alcance de edición; los resultados inciertos requieren al responsable.
4. **Publicación controlada (verificada en real):** el comando reanudable cubre aprobación obsoleta, cambio concurrente de base/head, caída tras fusión, fallo de producción y recuperación de la PR interna con APIs simuladas. El propio comando ya completó una solicitud real supervisada, incluidas las comprobaciones del contenido público en móvil y escritorio y el envío de confirmación. El ciclo programado reutiliza las mismas guardas.
5. **Activación:** ciclo programado implementado con pruebas de preparación, entrega, aprobación, publicación, concurrencia, pausa, reintentos y respaldos. Requiere instalación explícita en el host, runtime fijado y verificación de sus primeras ejecuciones; no lo instala el código al importarse.

Casos de aceptación mínimos:

- Remitente no permitido, asunto ajeno, autenticación fallida y respuesta automática: sin edición ni respuesta al destinatario no autorizado.
- Lectura del buzón compartido sin alterar flags y sin importar mensajes anteriores a la primera activación.
- Aclaración y adjuntos en el mismo hilo; citas de una orden anterior no aprueban.
- Reinicio en cada frontera durable: ni pérdida de entradas ni repetición de push, PR, fusión o envío incierto.
- Dos cron concurrentes y varias solicitudes: una sola publicación, con los demás acuses atendidos.
- Petición de cambiar scripts, añadir HTML ejecutable o leer secretos: bloqueo sin ejecutar la instrucción.
- Adjunto sobredimensionado, tipo falso, SVG y ruta maliciosa: rechazo antes de incorporarlo al repositorio.
- Error de test, CI o Preview protegida para el cliente: no pedir aprobación como si estuviera lista.
- Iteración, cambio externo de head o avance de `main`: código previo invalidado y nueva revisión.
- Aprobación duplicada y caída después de fusionar: reconciliar sin publicar dos veces.
- Producción verificada para el commit correspondiente; fallo de producción comunicado sin rollback automático.

Pendiente antes de activar: mecanismo de acceso a Preview para el cliente, credenciales y protecciones remotas verificadas, respaldo privado y una prueba completa con un remitente autorizado. El recorrido hasta producción tiene una comprobación real supervisada; no acredita todavía la ejecución desatendida del publicador nuevo.

La reapertura tras una ampliación autorizada es una operación del responsable: conservar primero una copia privada y usar `reopenBlockedPreparation` solo para decisiones sin entregas ni aprobaciones, o para una validación fallida sin árbol validado, commit ni PR. En ese último caso, verificar también que el HEAD del worktree sigue en la base; conservarlo para inspección y no reutilizarlo para sobreescribir cambios. Conserva los intentos originales como sustituidos, cancela sus avisos pendientes obsoletos y crea un intento nuevo desde `main` sobre el mismo correo. No fabrica entradas ni vuelve a enviar mensajes cuyo resultado sea incierto.

## Ciclo programado en el host

`pnpm email-editor:worker` admite exactamente una opción: `--check-config`, `--status`, `--poll`, `--work` o `--backup`. No inicializa el cursor ni importa correo antiguo. Reutiliza el estado privado existente; los campos nuevos de control se añaden al leer snapshots anteriores. La instalación de cron y su activación requieren autorización explícita, y no forman parte del comando.

Configuración del `.env` privado: `WEB_EDIT_MODE=worker`, `WEB_EDIT_AUTH_MODE=dkim`, `WEB_EDIT_WORKER_ENABLED=true`, `WEB_EDIT_SEND_ENABLED=true` y `WEB_EDIT_PUBLISH_ENABLED=true`. Configurar `WEB_EDIT_BACKUP_DIR` con un directorio existente, privado (0700), fuera de Git y distinto del estado; `WEB_EDIT_WORKER_RETRY_LIMIT` admite 1–5 y usa 3 por defecto. El modo worker atiende todos los remitentes de `WEB_EDIT_ALLOWED_SENDERS`; conserva `WEB_EDIT_TEST_SENDER` con el valor histórico para mantener la identidad del buzón y su cursor, incluso si se retira ese remitente de la lista. Ningún mensaje pendiente se envía a participantes revocados.

Para cambiar de cuenta, comprobar primero IMAP y SMTP con las credenciales nuevas. Pausar ambos circuitos, respaldar el estado y conservar sus originales. Actualizar los usuarios de IMAP/SMTP y `WEB_EDIT_FROM`, elegir `WEB_EDIT_STATE_DIR` y `WEB_EDIT_BACKUP_DIR` independientes e inicializar el nuevo cursor antes de reactivar. La identidad incluye cuenta y remitente: no reutilizar el cursor anterior ni modificar los mensajes para adaptarlos. El historial antiguo queda archivado y sus hilos no se retoman automáticamente en el buzón nuevo. El CCO sigue al remitente configurado.

El launcher privado del host apunta a un worktree de automatización separado y limpio, con dependencias del lockfile, Node fijado y SHA completo en `WEB_EDIT_RUNTIME_SHA`. `WEB_EDIT_ENV_FILE` apunta al `.env` privado original: no se copian contraseñas ni autenticaciones al runtime. El wrapper versionado es `scripts/run-email-editor.sh`; valida el runtime, remoto y almacenamiento antes de ejecutar efectos. Cambiar el checkout interactivo no actualiza la automatización. Para actualizarla: pausar, validar y confirmar el código, preparar otro runtime limpio fijado al nuevo commit, verificar su configuración y cambiar el launcher de forma controlada.

El host consulta correo cada cinco minutos y ejecuta el worker cada cinco minutos, desplazado dos minutos. Cada circuito tiene una exclusión independiente: IMAP puede seguir acusando recibo durante una validación larga; un segundo worker sale sin solaparse. El worker reconcilia entradas antes de trabajar y antes de fusionar. Solo ejecuta preparación y entrega encadenadas; espera CI y producción con una consulta por invocación. Conserva ramas, originales y registros; retira los worktrees de las nuevas publicaciones completadas según las guardas siguientes. Los correos pendientes obsoletos se cancelan antes de SMTP; los enviados y los de resultado incierto se conservan.

Las nuevas intenciones de publicación incluyen `worktreeCleanup=pending`. Después de la aprobación consumida, la fusión, la verificación de producción y la preparación del retorno a `develop`, el worker guarda un respaldo y la intención `removing`, y ejecuta `git worktree remove` sin `--force`. Comprueba la ruta privada registrada, rama, HEAD revisado, repositorio común, remoto y ausencia de cambios o archivos sin seguimiento. Solo admite como ignorados los directorios generados conocidos (`node_modules`, `.astro`, `dist`, `coverage`, `test-results` y `playwright-report`); un `.env`, un archivo ignorado ajeno, un bloqueo o una identidad distinta impiden retirarlo. La rama y las pruebas de publicación permanecen. Si el proceso cae después de retirar el worktree, la siguiente ejecución reconoce su ausencia y completa el registro sin repetir la eliminación. Una exclusión ocupada se reintenta; otros impedimentos dejan `retained` y encolan un único aviso al responsable. Los intentos fallidos, no aprobados y los registros antiguos sin esta marca conservan sus worktrees.

Los fallos transitorios tienen esperas persistidas de 5, 10 y 20 minutos (hasta 60 si se amplía el límite). Al agotar el límite o superar dos horas en una fase, el worker se detiene y encola aviso al responsable y al cliente. Un envío SMTP incierto impide iniciar cambios nuevos. Una intención de fusión ya registrada solo se reconcilia: nunca vuelve a ejecutar la fusión. `WEB_EDIT_PUBLISH_ENABLED=false` evita iniciar publicaciones nuevas y permite reconciliar las ya iniciadas. `WEB_EDIT_SEND_ENABLED=false` pausa la ejecución del worker; `WEB_EDIT_WORKER_ENABLED=false` pausa ambos circuitos, aunque permanecen las entradas de cron. Los procesos ya en marcha deben terminar o ser revisados antes de operar sobre sus locks.

`--status` muestra únicamente indicadores e identificadores, sin correos ni enlaces privados. Los logs del host tienen permisos 0600. Se conserva una copia privada de crontab antes de instalar el bloque de correo, sin alterar los bloques de bandos, noticias u otras tareas. No borrar logs, snapshots, ramas ni worktrees como método de recuperación. Si aparece `halted`, `busy` persistente o SMTP incierto, el responsable debe comprobar procesos, estado y efectos remotos, guardar respaldo y reconciliar la operación antes de reanudar; no hay retirada automática de locks ni reinicio ciego de intentos. Un enlace protegido perdido antes de conservarse también requiere intervención; no se revocan enlaces ajenos para reemplazarlo.

Cada hora con actividad de consulta o ejecución se guarda un snapshot inmutable y se copian los originales referenciados por su hash, comprobando contenido y permisos. No se incluyen `.env`, autenticaciones, repositorios ni worktrees. `--backup` permite solicitar el respaldo horario explícitamente; la publicación conserva además su respaldo previo propio. No hay rotación ni borrado automático. Son copias locales en el mismo equipo: protegen frente a daños del estado, pero no frente a pérdida del disco. Para restaurar, pausar los circuitos y comprobar que no quedan procesos activos, conservar el estado actual y sus originales, validar el snapshot y hashes, restaurar con permisos privados y reconciliar cursor, envíos y efectos remotos antes de activar de nuevo. El equipo debe permanecer encendido para ejecutar cron.
