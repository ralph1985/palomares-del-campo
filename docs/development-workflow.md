# Flujo de ramas, Preview y releases

Este proyecto mantiene `develop` como integración y Preview persistente, y `main` como rama de producción.

## Entornos

- **`develop`**: integración de cambios y Preview estable en `develop.palomaresdelcampo.conquense.dev`. Usa Convex `dev/europe-ireland`, compartido con el desarrollo local; solo debe contener datos de prueba.
- **`main`**: código listo para producción. Vercel lo despliega al dominio de producción cuando se fusiona una PR aprobada.
- **Ramas de tarea**: despliegues Preview efímeros para revisar una PR; no son una alternativa al entorno persistente `develop`.

## Trabajo habitual

1. Parte del `develop` actualizado y crea una rama corta por tarea: `feat/<slug>`, `fix/<slug>` o `docs/<slug>`.
2. Abre una Pull Request hacia `develop`. No hagas push directo a `develop` ni a `main`.
3. Antes de fusionar, espera al check requerido `Verify` y comprueba el Preview de la PR en Vercel. La fusión actualiza el Preview persistente de `develop`.
4. Conserva el cambio integrado en `develop` hasta que forme parte de una promoción autorizada a producción.

## Promoción a producción

1. Cuando haya un conjunto coherente listo, abre una PR de `develop` a `main`; mantén el diff de lanzamiento manejable.
2. Revisa `CHANGELOG.md`: `Unreleased` debe identificar los cambios relevantes que incluye la PR y cualquier cambio que todavía no se vaya a promover.
3. Espera a que `Verify` pase y revisa el diff y el Preview. La protección de `main` requiere PR y el check `Verify`; el número de aprobaciones obligatorias es cero, así que la autorización de fusión debe venir del responsable del proyecto.
4. Fusiona solo con autorización explícita. Después, verifica que el deployment de producción de Vercel corresponde al commit fusionado y cierra la clasificación del changelog: las entradas integradas pasan al histórico de `main`, con fechas de commit comprobadas; solo las pendientes permanecen en `Unreleased`. Esta comprobación también se aplica a los arreglos y automatizaciones que llegan directamente a `main`.
5. Si un arreglo urgente se hace mediante una PR separada a `main`, intégralo después también en `develop` mediante PR.

## Excepción diseñada: peticiones por correo

El [flujo de edición por correo](email-editing-workflow.md) partirá de `main` y abrirá PRs hacia `main` para pequeñas ediciones de remitentes autorizados. Cada publicación requerirá una Preview comprobada, los checks exigidos y una orden `APROBAR <código>` ligada a la versión revisada. Después se abrirá o reutilizará una PR interna hacia `develop`. El ciclo está implementado con correo autenticado, edición de código aislada, validaciones y publicación reanudable. El cron del host utiliza un runtime fijado por commit y mantiene configuración y estado privados fuera de Git. Esta excepción no modifica el circuito del trabajo interactivo habitual.

## CI y protección de ramas

El workflow `CI` ejecuta el check `Verify` en pushes a `develop` y `main`, y en PRs cuya base sea cualquiera de esas ramas. `develop` y `main` requieren PR y el check `Verify`, con ramas actualizadas respecto a su base antes de fusionar. No se exigen aprobaciones obligatorias para permitir el flujo de un solo responsable; esto no sustituye la revisión y autorización del responsable.

## Versiones e historial

- `CHANGELOG.md` empieza en `Unreleased`; no se reconstruyen versiones o releases que nunca se etiquetaron.
- Si no hay entradas pendientes, `Unreleased` lo indica expresamente. Retira ese marcador al añadir la primera entrada nueva. Conservar una sección en `Unreleased` no significa que falte una etiqueta SemVer: depende de si su código ya está integrado en `main`.
- No se incrementa `package.json` por cada despliegue del sitio. El SHA identifica exactamente cada build.
- Crear una etiqueta SemVer y un GitHub Release solo cuando se decida publicar un hito con versión. Si se adopta SemVer, usar `MAJOR.MINOR.PATCH` conforme a los cambios incompatibles, funcionalidad compatible y correcciones.
- La Preview de `develop` y sus datos siguen siendo de prueba; no usarla como si fuese producción.
