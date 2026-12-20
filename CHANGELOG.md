# Changelog

Este archivo adopta las convenciones principales de [Keep a Changelog 2.0](https://keepachangelog.com/en/2.0.0/): resume cambios notables para quienes usan y mantienen el proyecto; no reproduce cada commit. Usa las categorías `Security`, `Removed`, `Changed`, `Deprecated`, `Fixed` y `Added`, y fechas ISO `YYYY-MM-DD`. `Unreleased` recoge cambios en `develop` aún no promocionados. El histórico de `main` muestra fechas de commit, no fechas de release. El repositorio aún no tiene etiquetas ni releases publicados.

## [Unreleased]

#### Security

- Fijado `semver` en 7.8.6 para corregir la vulnerabilidad GHSA-rfgr-cjwv-66j6 en la dependencia transitiva de `sharp`.

#### Changed

- La sincronización automática de bandos conserva sus worktrees de diagnóstico en almacenamiento persistente configurable y reutiliza las dependencias del checkout del cron cuando coinciden. El hook de precommit elimina variables Git heredadas al ejecutar pruebas con repositorios temporales.

## Historial integrado en `main` — fechas de commit, no de release

### 2026-12-14

#### Security

- Seguridad: actualizado Convex a 1.48.0 y fijado `css-what` 8.1.0 para los consumidores que aún declaran 7.x (SVGO y css-select). Corrige el aviso de DNS rebinding en desarrollo local anónimo y los tres avisos de procesamiento de selectores CSS.

- Seguridad: actualizados ESLint a 10.15.0, TypeScript ESLint a 8.73.0 y sus dependencias minimatch/cross-spawn para corregir otros cinco avisos del entorno de desarrollo, incluido uno crítico en Windows.

### 2026-12-13

#### Added

- El editor de correo retira automáticamente el worktree de las nuevas publicaciones aprobadas y verificadas en producción. Conserva ramas e historial; si detecta cambios locales, archivos ignorados ajenos o una identidad distinta, mantiene el worktree y avisa al responsable.

- El editor de correo puede preparar cambios reales de código y presentación con Codex, incluyendo componentes, CSS e imágenes existentes. Sustituye el catálogo cerrado para peticiones nuevas y conserva los intentos anteriores. Añade permisos de archivos restringidos, pruebas aisladas y un manifiesto verificable del diff antes de ofrecer la Preview.

- Conectado el editor de correo a un ciclo programado con runtime fijado, consulta independiente del buzón, remitentes autorizados, aprobación por versión, exclusión, reintentos limitados y respaldos privados. Conserva el estado previo y cancela respuestas obsoletas antes de SMTP. Corregida la interpretación del enlace privado de Vercel y la reutilización comprobada de accesos conservados.

- Ampliado el editor de correo con una operación revisada para mostrar las direcciones de Los Arcos y Colin’s y el horario de Los Arcos atribuido a TodoBares, conservando sus fuentes y estados y retirando solo el rótulo de revisión de esas fichas. Permite retomar solicitudes bloqueadas tras la ampliación sin perder decisiones ni originales.

- Añadido un publicador manual reanudable para las ediciones aprobadas por correo: guarda respaldo e intención antes de fusionar con protecciones, reconcilia respuestas inciertas sin repetir la fusión, verifica el commit de producción y su dominio, encola la confirmación y abre la PR interna de retorno a `develop`. Desactivado por defecto; no instala cron ni envía SMTP. Incluye pruebas de fallos y concurrencia con APIs simuladas.

#### Fixed

- El planificador de correo recibe las fuentes y estados ya publicados como contexto de solo lectura y distingue las operaciones fuera de alcance antes de pedir más datos; evita reclamar de nuevo los enlaces existentes sin ampliar sus permisos de edición.

- Admitida la aprobación escrita antes de una conversación citada por Outlook, conservando la verificación de firma y código; añadida reconciliación supervisada de mensajes ya recibidos y respuestas de publicación sin avisos contradictorios.

### 2026-12-12

#### Added

- Añadido el núcleo local del flujo de pequeñas ediciones por correo: estados, aclaraciones en el hilo, persistencia privada, duplicados, historial y aprobaciones por versión. Incluye una simulación sin efectos remotos; conexión al buzón, edición real y activación pendientes.
- Añadidos adaptadores IMAP/SMTP en modo de prueba: remitente único, lectura sin alterar el buzón, cursor inicial sin importar históricos, conservación de originales y respuestas en el mismo hilo. Incluye plantilla privada de configuración con envíos desactivados; verificación con el proveedor y prueba real pendientes.
- Configurado el editor por correo con un buzón independiente de bandos; SMTP y dirección de salida heredan su cuenta IMAP para evitar duplicar datos. La selección de remitentes autorizados sigue siendo explícita.
- Añadida verificación DKIM criptográfica local para recibir solicitudes sin depender de las cabeceras de autenticación del proveedor; valida contenido y campos críticos firmados y conserva el cursor ante errores temporales DNS.
- Mejoradas las respuestas del editor con identidad y firma de JARVIS, instrucciones claras y CCO al propio buzón. La prueba de conversación confirma la respuesta recibida sin repetir la misma pregunta; los mensajes ya enviados se conservan.
- Añadido un preparador de borradores editoriales con Codex: catálogo de campos permitidos, validación de sustituciones y detección de versiones desactualizadas. La demo conserva el borrador privado sin modificar la web; la conexión con correo, worktrees y Preview sigue pendiente.

- Conectada la preparación manual de solicitudes de correo con Codex y worktrees propios desde `origin/main`: planes durables, aclaraciones en el hilo, reanudación, exclusión entre workers y rechazo de resultados obsoletos o cambios manuales. GitHub, Preview y publicación siguen pendientes.

- Añadida la entrega manual de borradores por correo: validaciones del proyecto, commit y push reanudables, PR a `main` y verificación de CI/Preview por SHA. Las Previews protegidas pueden usar enlaces temporales privados; la aprobación solo se solicita tras comprobar acceso. Publicación y cron siguen pendientes.

- Fijado el editor de correo a `gpt-6-luna` con razonamiento `medium`, configurable desde `.env`, sin cambiar automáticamente de modelo si hay un error.

- Corregida la recepción de respuestas Outlook con referencias de hilo sin firmar: asociación mediante datos del cuerpo firmado o código de aprobación, sin confiar en cabeceras manipulables. Añadida una operación acotada para ocultar el aviso de revisión solo en portada.

- Comprobada la primera entrega real hasta Preview; añadidas caché privada del enlace y reconciliación supervisada que conserva los avisos cancelados sin reenviarlos.

### 2026-12-06

#### Added

- Postal de fiestas en portada, con la iglesia de la Asunción nevada. Se muestra cada año del 6 de diciembre al 7 de enero, según la hora peninsular.

### 2026-11-17

#### Fixed

- Eliminadas las entradas duplicadas del menú lateral: cada destino aparece una sola vez; «Servicios del pueblo» queda en «Vecinos» y «Parques y zonas verdes» en «Visita».

### 2026-11-16

#### Changed

- Sustituido el mapa provisional de `/rutas/` por el iframe oficial de Wikiloc para la publicación de Joaquin Alcarria, con atribución visible, enlace directo y aviso de que el Ayuntamiento no la presenta como ruta oficial ni la ha verificado sobre el terreno. El iframe solo se solicita tras la acción explícita del visitante y conserva un enlace alternativo si el contenido no se muestra.
- Actualizadas la documentación de privacidad, arquitectura, pruebas y revisión municipal; se deja pendiente la validación jurídica de un mecanismo general de consentimiento para recursos externos.

#### Removed

- Eliminados el GPX provisional de OpenStreetMap, el script Leaflet específico de `/rutas/` y sus referencias y pruebas obsoletas. No se descarga ni se redistribuye el GPX o las coordenadas de Wikiloc.

#### Added

- Añadida `/parques-y-zonas-verdes/` a la navegación de «Vecinos» y «Visita» (antes de «Rutas»). La página muestra un estado de catálogo en preparación y no publica fichas sin identificación y confirmación municipal; la investigación GeoEIEL/OSM se conserva en la documentación y el modelo `publicGreenSpaces`/`ParkCard` queda listo para futuras fichas y fotografías municipales autorizadas.

### 2026-11-14

#### Security

- Actualizado Astro a 7.4.7 para corregir GHSA-r3h5-4585-7x3w; actualizadas las herramientas Astro asociadas para mantener la comprobación de tipos y el build.

### 2026-10-28

#### Changed

- Ordenadas las fechas de la Agenda de más reciente a más antigua en todas sus secciones, también al aplicar filtros.
- Aislado el servidor E2E en el primer puerto libre desde 4321 para no reutilizar por accidente servidores de otros worktrees.

### 2026-10-27

#### Changed

- Simplificados los textos de portada, patrimonio, alojamientos, rutas y «Palomareños por el mundo», con descripciones más concretas y menos lemas genéricos.
- Sustituidas las notas de desarrollo visibles en el juego por descripciones para jugadores y retiradas referencias técnicas innecesarias.
- Optimizadas las imágenes principales y la galería de la iglesia con variantes WebP responsivas; la escena Three.js del escudo no se carga en móvil o con movimiento reducido, y los vídeos de YouTube se cargan al reproducirlos.
- Mejorado el contraste de las etiquetas editoriales en portada, iglesia e información práctica.
- Acortados los títulos SEO de 28 noticias y bandos, desambiguadas por fecha las publicaciones con títulos repetidos y reforzada su comprobación en el build.

#### Fixed

- Eliminados los rótulos vacíos de adjuntos de los textos y resúmenes de los bandos, junto con 9 instrucciones de truncado; cuando el texto fuente está incompleto, la página lo indica y enlaza al comunicado original.
- Reescrito el aviso de borrador legal para que se dirija a visitantes y no incluya instrucciones de publicación; los datos oficiales pendientes siguen marcados como no confirmados.
- Recuperar adjuntos de las fichas oficiales aunque el RSS no los incluya y conservar el PDF de los talleres de salud.
- Clasificar en la Agenda los talleres fechados en plural y registrar desde el cartel el lugar confirmado, sin duplicar el evento.

#### Added

- Añadido un último recurso de clasificación Codex para bandos oficiales no resueltos con fecha vigente; no decide datos de calendario y exige una respuesta JSON validada.

### 2026-10-26

#### Changed

- Ajustado el menú lateral: accesos algo más compactos en móvil y escudo visible en escritorio.
- Añadido al menú el acceso a Inicio fuera de la portada y una marca accesible de la página o sección actual.

#### Added

- Ampliada la guía de las fiestas patronales con historia local, programas municipales y fotografías de la ermita con atribución y licencia visibles.

#### Fixed

- Corregidos espacios omitidos entre texto y enlaces, y entre los créditos y las licencias de las fotografías, en la página «Sobre el pueblo».

### 2026-10-25

#### Changed

- Rediseñada la portada con un hero editorial, accesos claros para vecinos y visitantes y una guía tipográfica para descubrir el pueblo.
- Unificados los controles de acción del sitio con una base visual compartida; los enlaces externos conservan la misma pestaña por defecto y solo abren otra con indicación accesible explícita.

### 2026-10-24

#### Added

- Añadido el control de build `PUBLIC_BALL_GAME_ENABLED`, desactivado por defecto; al activarlo muestra el juego y sus accesos en portada, navegación, pie y rutas.
- Añadida una guía ampliada de la iglesia de Nuestra Señora de la Asunción, enlazada desde la tarjeta de patrimonio y con fuentes institucionales visibles.
- Ampliada la guía de la iglesia con tres fotografías exteriores de Wikimedia Commons, crédito visible y licencia CC BY-SA 4.0.
- Añadida una guía del Castillo de Torrebuceit a «Qué ver cerca», con el testimonio familiar sobre Crescente y Eusebia, contexto documentado sobre el trabajo en la finca, cautelas de acceso y vídeo grabado por Rafa en homenaje a su abuelo Crescente.
- Añadidas tres fotografías de Torrebuceit con atribución a 19Tarrestnom65 y licencia CC BY-SA 4.0; las copias WebP locales enlazan a sus originales y a la licencia.
- Añadidas guías ampliadas de Segóbriga, la Mina de la Mora Encantada y Noheda, con fotografías licenciadas y créditos visibles, fuentes oficiales y condiciones de visita.

#### Changed

- Convertidas las imágenes raster locales, municipales y de bandos a variantes WebP responsive de Astro; se conservan las fuentes originales y se añaden URLs estáticas versionadas. Los fallos detectados en el sondeo inicial conservan la URL de origen.
- Reforzada la identidad de la cabecera con el escudo enmarcado, el nombre en dos niveles y un botón «Explorar» destacado, manteniendo el conjunto compacto en móvil.
- Aplicada una superficie verde salvia al hero de portada para separarlo de la cabecera clara y conservar su composición vertical.
- Priorizado el acceso a las guías internas de «Qué ver cerca» frente a los enlaces externos de fuentes en las tarjetas.
- Centralizadas las migas de pan de las páginas jerárquicas y eliminados los enlaces de retorno redundantes en noticias, bandos, guías cercanas y la página de la iglesia.
- Ampliado el borrador del aviso legal para aclarar el alcance informativo del sitio y marcar los datos institucionales pendientes de verificación sin conservar identificadores ficticios.

### 2026-10-22

#### Added

- Añadida a la Agenda la búsqueda de texto y filtros combinables por tipo, categoría y año, con estado de resultados accesible y filtros restaurables desde la URL.
- Añadida paginación progresiva a los grupos de Agenda con más de seis fechas, conservando el archivo cerrado por defecto y priorizando las fechas más recientes en el archivo.
- Añadido a la Agenda el plazo oficial de la convocatoria 2026 de ayudas a la accesibilidad en viviendas de Castilla-La Mancha.
- Añadidos los plazos JCCM 2026 para ayudas de conciliación mediante cuidados en el hogar y para la contratación indefinida (línea 1).
- Añadida la feature flag de build `PUBLIC_PALOMARENOS_ENABLED`, desactivada por defecto, que oculta el mapa y el formulario hasta su activación explícita.

### 2026-10-21

#### Fixed

- Interpretar las horas locales del archivo de Bandomovil en `Europe/Madrid` y corregir 124 fechas históricas mal etiquetadas como UTC; las fechas RSS con offset explícito se conservan.

#### Added

- Completada `/agenda/` con actividades, servicios públicos y plazos con fuente visible; las fechas vencidas pasan automáticamente a un archivo cerrado según `Europe/Madrid`.
- Añadida la extracción determinista de fechas elegibles desde bandos y su proyección generada en la misma PR automática de sincronización, con allowlist limitada a los bandos y el archivo generado.

### 2026-10-20

#### Added

- Añadido un worker manual de descubrimiento de noticias locales: búsqueda web de solo lectura, filtros de fuente y actualidad, PR revisable contra `main` y aviso SMTP con enlace; no instala cron ni fusiona la PR.

#### Changed

- Reutilizado `ActionLink` en los enlaces de regreso de noticias y bandos, con foco visible consistente.
- Sincronizada automáticamente la rama `main` hacia `develop` mediante una PR protegida tras cada ejecución del importador de bandos.

### 2026-10-19

#### Changed

- Componentizados los Hero de las páginas en `EditorialHero` y `SplitHero`, conservando sus variantes, accesibilidad y composiciones multimedia.
- Mejorado el contraste de las etiquetas de sección en las páginas legales sobre superficies claras.

#### Added

- Añadida la flag de build `PUBLIC_PAGE_TRANSITIONS_ENABLED`, desactivada por defecto, para controlar las transiciones de página.
- Añadida una transición de página completa en cubo con Three.js, activable mediante la flag; conserva la navegación normal, respeta `prefers-reduced-motion` y ofrece un fallback CSS.
- Añadida la guía «Qué ver cerca» con recursos culturales y naturales de la zona, fuentes oficiales y avisos de visita.
- Mejorado el nombre accesible del botón del menú para conservarlo también en móviles.

### 2026-10-18

#### Changed

- `develop` pasa a ser la rama de integración con Preview persistente y backend Convex de desarrollo compartido; debe usar solo datos de prueba.
- CI ejecuta `Verify` también en pushes y Pull Requests dirigidos a `develop`.
- Actualizada la documentación para describir las rutas, el backend y las pruebas que existen actualmente.

#### Fixed

- Evitado el zoom automático de móvil en los campos de texto del formulario de Palomareños.

#### Added

- Favicon basado en el escudo de Palomares del Campo.

### 2026-10-17

#### Security

- Añadidas comprobaciones de seguridad para GitHub Actions y revisión de dependencias.

#### Changed

- Aplicada una espera mínima de tres días para que las dependencias recién publicadas puedan instalarse.

#### Added

- Ampliada la cobertura de componentes Astro y activada su verificación en CI.

### 2026-10-16

#### Changed

- Aisladas las pruebas de mapas y adjuntos externos con fixtures; ampliadas las pruebas E2E y visuales.
- Incorporada la CI de calidad para formato, TypeScript, lint, pruebas, build y SEO.

#### Fixed

- Validados con más rigor los datos geográficos, JSON-LD y respuestas de Resend; conservado el menú si falla la escena 3D.

### 2026-10-15

#### Changed

- Documentada la configuración de producción por entorno, sin guardar valores secretos.
- Activadas comprobaciones estrictas de TypeScript para Astro, Convex, scripts y pruebas.

#### Fixed

- Corregidas la validación de respuestas de Turnstile y la presentación de tarjetas editoriales.

#### Added

- Añadido el flujo interno para retirar historias de «Palomareños por el mundo».

### 2026-10-14

#### Security

- Protegido el envío de propuestas con Turnstile server-side, límites antiabuso y controles por hostname.

#### Fixed

- Corregidos el bucle de error de Turnstile, el contraste de páginas legales y la superposición de mapas con la cabecera.

#### Added

- Publicados el mapa y el formulario moderado de «Palomareños por el mundo», con avisos a quienes envían historias cuando se aprueban.
- Añadidas páginas de privacidad y cookies, y un borrador de aviso legal.

### 2026-10-13

#### Changed

- Simplificada la navegación para visitas y los accesos a servicios municipales.
- Ampliadas las escenas opcionales de Three.js y alineada la arquitectura documentada con el código.

#### Fixed

- Mantenido visible el emblema de la página «Sobre el pueblo».

### 2026-10-12

#### Changed

- Centralizados los tokens de diseño y tipografía; reorganizados componentes, layouts y límites CSS.

#### Added

- Incorporados SEO técnico, sitemap y datos estructurados.
- Añadidos el directorio de alojamientos rurales, mapas Leaflet para rutas y carga de recorridos GPX.
- Automatizada la importación y sincronización de bandos municipales, con búsqueda, filtros y adjuntos.

### 2026-10-11

#### Fixed

- Mejorada la lectura de resúmenes y enlaces largos de bandos en móvil.

#### Added

- Añadidas páginas de información práctica, agenda, rutas, horarios de autobús y bandos municipales.
- Mejorados los accesos editoriales de portada y la navegación para vecinos y visitantes.
- Incorporadas la presencia de jugadores remotos y controles inmersivos al juego.

### 2026-10-10

#### Added

- Creado el prototipo geolocalizado del juego y un simulador de posiciones para desarrollo.
- Añadido Convex para capturas autoritativas, temporadas, identidad por nick, ranking y decaimiento de puntuación.
- Incorporadas pruebas unitarias y E2E, lint, formato y hooks de Git.

### 2026-10-09

#### Added

- Iniciado el sitio estático con Astro y pnpm, noticias, navegación compartida, imagen municipal y crédito de `conquense.dev`.
- Añadido el menú animado con Three.js y una alternativa funcional cuando WebGL falla.

---

Cada fecha del histórico resume los cambios notables de ese día; Git conserva el detalle completo de los commits.
