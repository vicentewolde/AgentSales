# Revisión a fondo · 29 de diciembre de 2026

Encargo de Vicente. Base: `main` en `dfa71015`. Rama: `revision-29dic` (sin push, sin merge, sin deploy; no se tocó ninguna base ni servicio).

## Cómo se hizo (y sus límites)

- Tres revisiones de **solo lectura** por área (API y seguridad · base, almacenamiento, cola y worker · publicadores, IA, importadores, panel y CLI), más un escaneo propio de secretos, `PUBLISH_MODE` y `pnpm audit`.
- Lo marcado **[verificado]** lo comprobé leyendo el código yo mismo o con un test que falla sin el arreglo. Lo marcado **[leído]** viene de un revisor y no lo reproduje. Lo marcado **[no verificado]** depende de algo que no pude mirar (red del Dell, producción).
- **No es una auditoría completa.** Quedaron sin leer a fondo: los adaptadores OAuth (X, LinkedIn, TikTok, Meta, Mercado Libre), `content-prepare`, `users.ts` (sesiones y doble factor), el cifrado de credenciales por cuenta, `marketplace/*`, `registry/gateway` y `registry/diligence` (inyección de prompt), y la configuración real de producción (Docker y túnel del Dell). No corrí la suite completa ni cobertura.

## Veredicto

**No hay nada crítico.** No encontré forma de publicar de verdad sin las dos llaves, ni bypass de autenticación, ni acceso de un corredor a datos de otro, ni inyección SQL, ni secretos en git. Lo más serio es la lista de dependencias con avisos y dos fallos en `packages/registry`, que ya corregí.

Lo bueno, comprobado: `effectivePublishMode` es el único que decide el modo y se vuelve a revisar al publicar; todo recurso por id pasa por `ownedBy` (404 si es de otro corredor); SecretBox AES-GCM con AAD; sesiones guardadas solo como sha256; zip y xlsx con defensas en capas (zip-slip, bombas, símbolicos, tope de filas); ffmpeg se lanza sin shell; las descargas de imágenes no siguen redirecciones y solo van a hosts permitidos; la web no usa `dangerouslySetInnerHTML`; la sesión de la CLI queda en 0600.

---

## Hallazgos por gravedad

### ALTA

**A1. Un mandato con fecha ilegible no vencía nunca** · `packages/registry/src/negotiation/mandate.ts` y `engine.ts:192` · **[verificado] · ARREGLADO**
`issued_at` y `expires_at` eran texto libre. `Date.parse("basura")` da `NaN`, y tanto `now > NaN` como `now < NaN` son falsos, así que `verify` daba «ok» y el motor aceptaba ofertas sin límite de tiempo.
Arreglo: se rechaza si alguna fecha da `NaN` (en `verify` y en el motor). Tests nuevos: `packages/registry/test/mandate-verify.test.ts` (3 de ellos fallan sin el arreglo).

**A2. Dependencias con avisos conocidos** · `pnpm audit --prod`: 16 (4 altas, 10 medias, 2 bajas) · **[verificado]** · **no arreglado** (cambia `pnpm-lock.yaml`; decisión tuya)
- `hono` 4.13.10 fijado en `apps/api/package.json`: parche en **4.13.26**. Incluye `csrf()` que no revisa `text/ping`, `validator('form')` que se salta la validación con multipart y middleware que se salta con rutas codificadas. Esta API depende de `csrfGuard`/`originGuard`: es lo más urgente de la lista.
- `@hono/node-server` (dos avisos: ruta con `\`, `ECONNRESET` que tumba el proceso): subir a ≥ 2.1.6.
- `zod` < 4.6.6 (alta, agota memoria con colecciones enormes): la API valida cuerpos públicos con zod.
- `react-router` 8.0 a 8.5.0 (altas): el panel es SPA, los avisos son de renderizado en servidor; probablemente no aplican, pero se arregla subiendo.
- `exceljs` → `unzipper` ≤ 0.12.4 (zip-slip) y `uuid`: el zip-slip de unzipper es al extraer a disco; exceljs lo usa en memoria. Probablemente no explotable aquí, pero se arregla al actualizar exceljs.
Recomendación: un PR aparte «actualizar dependencias» con la CI como juez.

### MEDIA

**M1. Sin límite global de tamaño del cuerpo JSON** · `apps/api/src/app.ts` (solo hay `bodyLimit` en leads, meta y logo/plantilla) · **[leído]**
`/auth/login`, `/auth/login/totp` y `/auth/invitations/accept` son públicas y leen el cuerpo entero antes de validar. Un POST de decenas de MB repetido infla la memoria. Arreglo: `bodyLimit` global (~1 MB) antes de `validated`, con excepción para los `multipart`.

**M2. IP del límite de intentos confiable a ciegas** · `apps/api/src/rate-limit.ts:120` · **[leído] [no verificado en el Dell]**
Toma `CLIENT_IP_HEADER` sin validar que sea una IP. Si el puerto de la API se alcanza sin pasar por el túnel de Cloudflare, se puede rotar la cabecera para saltarse los topes de login. Arreglo: que solo el túnel llegue a la API (red interna de Docker o `127.0.0.1`), validar con `net.isIP`, usar `CF-Connecting-IP`. **Mira el `docker-compose` del Dell.**

**M3. Bloqueo de cuenta usable como DoS** · `core/use-cases/auth/sessions.ts:106,170` · **[leído]** (aceptado en ADR-0021)
10 contraseñas malas bloquean 15 min a ese usuario, venga de donde venga. Quien conozca el correo del administrador lo mantiene bloqueado. Escape: `pnpm auth:admin`. Arreglo posible: bloqueo por (usuario, IP) o con espera creciente.

**M4. ffmpeg/ffprobe sin lista de protocolos** · `packages/media/src/video.ts` · **[verificado que no hay `-protocol_whitelist`]**
Un contenedor con referencias externas o una lista HLS/concat podría hacer leer archivos locales o pedir URLs desde el worker. El importador pide cabecera `ftyp`/`.mov`, pero no verifiqué las rutas de subida de posts. Arreglo: `-protocol_whitelist file,pipe` antes de cada `-i` y forzar el formato de entrada.

**M5. Una fila inválida rompe listados enteros** · `packages/db/src/repositories/publications.ts:42-80,336-385` · **[leído]**
`toPublication` lanza por una fila corrupta y `listByStatus`, `listDue` y `listStalePublishing` hacen `rows.map(toPublication)`: una sola fila mala detiene `publication.due`, la vigilancia y el re-encolado de arranque para todas. Arreglo: parsear por fila, registrar la mala y seguir.

**M6. Arranque del worker con errores tragados** · `apps/worker/src/worker.ts:684-890` · **[leído]**
Cada paso de recuperación hace `catch` + `warn`. Si la base no responde al arrancar, no se reencolan las publicaciones en `publishing`; la vigilancia horaria lo corrige, por eso es media y no alta. Arreglo: reintentar con espera.

**M7. Merkle con hoja impar duplicada** · `packages/registry/src/passport/merkle.ts:23-27` · **[verificado]** · **no arreglado** a propósito
`[a,b,c]` y `[a,b,c,c]` dan la misma raíz (ambigüedad tipo CVE-2012-2459). Corregirlo cambia las raíces de los registros ya guardados, así que necesita una decisión (versionar la raíz o incluir el número de hojas). Hay un test que documenta el comportamiento; si se corrige, hay que invertirlo.

**M8. `pdftotext` sin timeout** · `packages/registry/src/adapters/pdf.ts:9` · **[leído]**
Un PDF hostil puede colgar el proceso. Arreglo: `{ timeout: 30_000 }` y pasar `--` antes de la ruta.

**M9. Adaptador de R2 sin validación de claves** · `packages/storage/src/r2-storage.ts:273-483` · **[leído]**
`delete("")`, `list("")` o prefijos sin `/` final pasan directo al bucket, y `purge-broker` borra todo lo que `list(prefix)` devuelva. Hoy el prefijo sale de un UUID; es una red de seguridad contra un error futuro. Arreglo: rechazar claves vacías, con `..`, `//` o caracteres de control, y exigir prefijos terminados en `/`.

### BAJA

| # | Hallazgo | Dónde | Estado |
|---|---|---|---|
| B1 | El webhook de ManyChat con `:brokerId` que no es uuid hacía fallar a Postgres (500 y ruido en el log, en vez de 401) | `db/repositories/lead-webhook-keys.ts` | **[verificado] ARREGLADO** + test con PGlite |
| B2 | La purga de un corredor leía `lead_events` con `db` y no con `tx` (otra instantánea; un lead nuevo en medio haría fallar la FK) | `db/repositories/broker-purge.ts:359` | **[verificado] ARREGLADO** (una palabra) |
| B3 | `signed_request` de Meta: `issued_at` se lee y nunca se compara; un pedido capturado se puede repetir (quitar la app / borrar datos) | `config/signed-request.ts` | [leído] no arreglado: rechazar si pasó más de ~1 h |
| B4 | `/health` sin sesión ejecuta chequeos de base y R2 (hasta 300/min por IP): mantiene la base despierta y gasta operaciones | `apps/api/src/app.ts`, `security.ts:41` | [leído]: cachear 5–10 s |
| B5 | `updateBroker` lee, mezcla y escribe la fila entera: dos ediciones simultáneas se pisan | `core/use-cases/update-broker.ts:128` | [leído] |
| B6 | `signedReadUrl` no valida `ttlSeconds` (la subida sí) | `r2-storage.ts:389` | [leído] |
| B7 | `get()` de R2 carga el objeto entero en memoria (hay `getStream`) | `r2-storage.ts:335` | [leído] |
| B8 | `mergeMeta` lee y escribe sin candado | `db/repositories/platform-accounts.ts:282` | [leído] |
| B9 | El mes del gasto de imágenes sale de `createdAt` del pedido | `post-image-runs.ts:149` | [leído] |
| B10 | `MetaModelClient` no libera la reserva si falla y no protege `res.json()` | `registry/.../meta-model-client.ts:106` | [leído] |
| B11 | `pnpm auth:admin` depende de `pbcopy` (macOS); el servidor ahora es Linux | `auth-admin.ts:27` | [leído] |
| B12 | `LEAD_ASSIGNEE_INVALID` no comprueba que el usuario asignado esté activo | `routes/leads.ts` (`/assign`) | [leído] |
| B13 | `POST /schedule` carga todas las propiedades del corredor para validar el lote | `routes/schedule.ts:40` | [leído] rendimiento |
| B14 | `post-cards.ts:137` y `brand-style.ts:206` escriben `--out` sin `wx` (pisan sin avisar) | `apps/cli` | [leído] |
| B15 | El modo de publicación se lee en dos procesos (API y worker); si difieren, queda un `PUBLISH_MODE_MISMATCH` confuso (seguro, no peligroso) | `server.ts:201`, `worker.ts:344` | [leído] |
| B16 | Las rutas bajo `/webhooks/` y `/meta/` quedan fuera de CSRF/Origin: una ruta nueva con cookie ahí no se protegería. Hoy todas llevan firma o secreto | `security.ts:49` | [leído] diseño |

**Descartados al verificar** (los revisores los marcaron, no son problemas): la clave de Pixabay en logs (el `catch` no incluye la URL); las variables que hereda la CLI de Claude (`claudeCliEnv` usa lista blanca); inyección de fórmulas en el CSV de leads (sí se neutraliza, ADR-0033).

## Deuda técnica

- `apps/worker/src/worker.ts` (1008 líneas) y `apps/api/src/server.ts` (536): mucha orquestación en un archivo; el arranque del worker no tiene prueba.
- Dos documentos numerados `15` en `docs/` (`15-precios-y-paquetes.md` y `15-servidor-dell.md`).
- `docs/10-despliegue.md` sigue siendo la guía de Fly; la del Dell es otro archivo. CLAUDE.md todavía describe el despliegue en Fly y no lista los comandos `cli leads …` ni el paquete `registry`.
- Faltan pruebas propias en: `packages/media/src/run.ts`, `publishers/marketplace/fill.ts` (la regla «nunca el clic final»), `x/api.ts` y `linkedin/api.ts`, `youtube/content.ts` y `tiktok/content.ts`, `mercadolibre/http.ts`, `queue/boss.ts` (solo fakes), y la concurrencia real de `reserveCostUsd` (PGlite no reproduce candados entre conexiones).

## Qué cambié en la rama `revision-29dic`

| Cambio | Archivos |
|---|---|
| Fix A1 (mandato con fecha ilegible) | `registry/src/negotiation/mandate.ts`, `engine.ts` |
| Fix B1 (webhook con id no uuid) | `db/src/repositories/lead-webhook-keys.ts` |
| Fix B2 (purga con `tx`) | `db/src/repositories/broker-purge.ts` |
| Tests nuevos: mandatos, motor con fecha mala, Merkle | `registry/test/mandate-verify.test.ts` (10) |
| Tests nuevos: guardias de Host, Origin y CSRF (antes sin pruebas propias) | `apps/api/src/security.test.ts` (11) |
| Test nuevo: id no uuid en el webhook, contra PGlite | `db/test/lead-webhook-keys.test.ts` |
| README: estado y despliegue desactualizados (decía v1.4.0 y Fly.io) | `README.md` |

Comprobado: `pnpm typecheck` y `biome check .` limpios; los tests de `registry`, `security`, `lead-webhook-keys` y `broker-purge` pasan. **No corrí `pnpm check` completo** (esta máquina no tiene ffmpeg ni Chromium, así que fallarían las pruebas de medios; el juez es la CI).

## Orden sugerido para actuar

1. Subir `hono` (≥ 4.13.26), `@hono/node-server`, `zod`, `react-router` (A2).
2. Revisar que la API del Dell no sea alcanzable sin el túnel (M2) y poner el `bodyLimit` global (M1).
3. `-protocol_whitelist` en ffmpeg (M4) y el aislamiento por fila de `toPublication` (M5).
4. Decidir lo del Merkle (M7) antes de que haya registros reales de clientes.
5. Escribir pruebas para `marketplace/fill.ts` (regla del clic final) y para el arranque del worker.
