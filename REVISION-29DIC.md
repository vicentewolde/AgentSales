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

**A2. Dependencias con avisos conocidos** · `pnpm audit --prod`: 16 (4 altas, 10 medias, 2 bajas) · **[verificado] · ARREGLADO** (ahora: «No known vulnerabilities found»)
- `hono` 4.13.10 fijado en `apps/api/package.json`: parche en **4.13.26**. Incluye `csrf()` que no revisa `text/ping`, `validator('form')` que se salta la validación con multipart y middleware que se salta con rutas codificadas. Esta API depende de `csrfGuard`/`originGuard`: es lo más urgente de la lista.
- `@hono/node-server` (dos avisos: ruta con `\`, `ECONNRESET` que tumba el proceso): subir a ≥ 2.1.6.
- `zod` < 4.6.6 (alta, agota memoria con colecciones enormes): la API valida cuerpos públicos con zod.
- `react-router` 8.0 a 8.5.0 (altas): el panel es SPA, los avisos son de renderizado en servidor; probablemente no aplican, pero se arregla subiendo.
- `exceljs` → `unzipper` ≤ 0.12.4 (zip-slip) y `uuid`: el zip-slip de unzipper es al extraer a disco; exceljs lo usa en memoria. Probablemente no explotable aquí, pero se arregla al actualizar exceljs.
Arreglo: `hono` 4.13.26, `@hono/node-server` 2.2.0, `zod` 4.6.7, `react-router` 8.5.5, y `overrides` en `pnpm-workspace.yaml` para `unzipper`, `uuid` y `semver` (exceljs 4.4.0 es la última y los arrastra viejos). La suite de la API (813 pruebas) pasa con todo.

### MEDIA

**M1. Sin límite global de tamaño del cuerpo JSON** · `apps/api/src/app.ts` · **[leído] · ARREGLADO** (`jsonBodyLimit`, 1 MB, 413; los multipart y webhooks siguen con su tope propio)
`/auth/login`, `/auth/login/totp` y `/auth/invitations/accept` son públicas y leen el cuerpo entero antes de validar. Un POST de decenas de MB repetido infla la memoria. Tests en `security.test.ts`.

**M2. IP del límite de intentos confiable a ciegas** · `apps/api/src/rate-limit.ts:120` · **[leído] · ARREGLADO (código y Dell: el compose deja la API solo en 127.0.0.1 y la base sin puertos; revisado 29-dic)**
Toma `CLIENT_IP_HEADER` sin validar que sea una IP. Si el puerto de la API se alcanza sin pasar por el túnel de Cloudflare, se puede rotar la cabecera para saltarse los topes de login. Hecho: la cabecera solo se acepta si parece una IP (hex, `:` y `.`, máx. 45 caracteres); si no, cuenta la del socket. **Pendiente del Dell** (no pude verlo): que el puerto de la API solo se alcance por el túnel de Cloudflare.

**M3. Bloqueo de cuenta usable como DoS** · `core/use-cases/auth/sessions.ts:106,170` · **[leído]** (aceptado en ADR-0021)
10 contraseñas malas bloquean 15 min a ese usuario, venga de donde venga. Quien conozca el correo del administrador lo mantiene bloqueado. Escape: `pnpm auth:admin`. Arreglo posible: bloqueo por (usuario, IP) o con espera creciente.

**M4. ffmpeg/ffprobe sin lista de protocolos** · `packages/media/src/video.ts` · **[verificado] · ARREGLADO**
Un contenedor con referencias externas o una lista HLS/concat podría hacer leer archivos locales o pedir URLs desde el worker. El importador pide cabecera `ftyp`/`.mov`, pero no verifiqué las rutas de subida de posts. Arreglo: `-protocol_whitelist file,pipe` (`LOCAL_INPUT_ONLY`, en `run.ts`) antes de cada `-i` y en ffprobe. Probado a mano con el ffmpeg 8.0.1 de esta máquina: un MP4 normal se lee igual y una lista HLS con una URL se rechaza. `local-input.test.ts` avisa si alguien agrega una entrada sin la lista.

**M5. Una fila inválida rompe listados enteros** · `packages/db/src/repositories/publications.ts:42-80,336-385` · **[leído] · ARREGLADO**
`toPublication` lanza por una fila corrupta y `listByStatus`, `listDue` y `listStalePublishing` hacen `rows.map(toPublication)`: una sola fila mala detiene `publication.due`, la vigilancia y el re-encolado de arranque para todas. Arreglo: los tres recorridos del sistema saltan la fila corrupta (`toPublications`); pedirla por id sigue dando `PUBLICATION_ROW_INVALID`. Test con PGlite.

**M6. Arranque del worker con errores tragados** · `apps/worker/src/worker.ts:684-890` · **[leído] · ARREGLADO (la parte que importa)**
Cada paso de recuperación hace `catch` + `warn`. Si la base no responde al arrancar, no se reencolan las publicaciones en `publishing`; la vigilancia horaria lo corrige, por eso es media y no alta. Arreglo: el re-encolado de publicaciones en curso reintenta 3 veces (esperas de 5 y 15 s; `retry.ts` con test). Los demás pasos de recuperación siguen con aviso, porque la vigilancia los repite.

**M7. Merkle con hoja impar duplicada** · `packages/registry/src/passport/merkle.ts:23-27` · **[verificado]** · **ARREGLADO (ADR-0048)**: la hoja impar se promueve sin duplicar; ninguna raíz se guardaba, así que no hubo migración
`[a,b,c]` y `[a,b,c,c]` dan la misma raíz (ambigüedad tipo CVE-2012-2459). Corregirlo cambia las raíces de los registros ya guardados, así que necesita una decisión (versionar la raíz o incluir el número de hojas). Hay un test que documenta el comportamiento; si se corrige, hay que invertirlo.

**M8. `pdftotext` sin timeout** · `packages/registry/src/adapters/pdf.ts:9` · **[leído] · ARREGLADO**
Un PDF hostil puede colgar el proceso. Arreglo: timeout de 60 s y `--` antes de la ruta (comprobado que `pdftotext` lo acepta).

**M9. Adaptador de R2 sin validación de claves** · `packages/storage/src/r2-storage.ts:273-483` · **[leído] · ARREGLADO**
`delete("")`, `list("")` o prefijos sin `/` final pasan directo al bucket, y `purge-broker` borra todo lo que `list(prefix)` devuelva. Hoy el prefijo sale de un UUID; es una red de seguridad contra un error futuro. Arreglo: `assertSafeKey` (vacías, `..`, `//`, `\`, controles, `/` inicial, más de 1024) en todas las operaciones, y `list` exige prefijo terminado en `/`. Tests nuevos.

### BAJA

| # | Hallazgo | Dónde | Estado |
|---|---|---|---|
| B1 | El webhook de ManyChat con `:brokerId` que no es uuid hacía fallar a Postgres (500 y ruido en el log, en vez de 401) | `db/repositories/lead-webhook-keys.ts` | **[verificado] ARREGLADO** + test con PGlite |
| B2 | La purga de un corredor leía `lead_events` con `db` y no con `tx` (otra instantánea; un lead nuevo en medio haría fallar la FK) | `db/repositories/broker-purge.ts:359` | **[verificado] ARREGLADO** (una palabra) |
| B3 | `signed_request` de Meta: `issued_at` se leía y nunca se comparaba; un pedido capturado se podía repetir | `config/signed-request.ts` | **ARREGLADO**: vale 1 h (y 5 min de reloj adelantado); sin `issued_at` se acepta. Tests |
| B4 | `/health` sin sesión ejecuta chequeos de base y R2 (hasta 300/min por IP) | `apps/api/src/app.ts` | **ARREGLADO**: el informe público se reutiliza 5 s; el administrador ve siempre el fresco. Tests |
| B5 | `updateBroker` lee, mezcla y escribe la fila entera: dos ediciones simultáneas se pisan | `core/use-cases/update-broker.ts:128` | [leído] |
| B6 | `signedReadUrl` no validaba `ttlSeconds` | `r2-storage.ts:389` | **ARREGLADO** |
| B7 | `get()` de R2 carga el objeto entero en memoria (hay `getStream`) | `r2-storage.ts:335` | [leído] |
| B8 | `mergeMeta` lee y escribe sin candado | `db/repositories/platform-accounts.ts:282` | [leído] |
| B9 | El mes del gasto de imágenes sale de `createdAt` del pedido | `post-image-runs.ts:149` | [leído] |
| B10 | `MetaModelClient` no libera la reserva si falla y no protege `res.json()` | `registry/.../meta-model-client.ts:106` | [leído] |
| B11 | `pnpm auth:admin` y la CLI dependían de `pbcopy` (macOS); el servidor es Linux | `config/clipboard.ts` | **ARREGLADO** (prueba `wl-copy`, `xclip`, `xsel`). Un servidor sin escritorio ni esos programas sigue sin portapapeles: ahí la recuperación de admin necesita una sesión con él |
| B12 | Se podía asignar un lead a un usuario desactivado | `routes/leads.ts` (`/assign`) | **ARREGLADO** + test |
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

Arreglos (cada uno con su prueba): A1, A2, M1, M2 (código), M4, M5, M6, M8, M9, B1, B2, B3, B4, B6, B11, B12. Pruebas nuevas: `security.test.ts` (guardias y límite de cuerpo), `mandate-verify.test.ts`, `local-input.test.ts`, `retry.test.ts`, `clipboard.test.ts`, y casos nuevos en las de la API, `db`, `storage`, `config` y `signed-request`.

Comprobado: `pnpm typecheck` y `biome check .` limpios; `pnpm audit --prod` sin avisos; la suite completa solo falla en lo que ya fallaba en esta máquina (ffmpeg 8.0.1 en vez de 8.1+, sin Chromium: `media`, `marketplace`, `fb-smoke`, y `f9-posts-migration` por tiempo). El juez es la CI.

## Lo que dejé sin tocar, y por qué

- **M7 (Merkle):** arreglado después (ADR-0048); sin datos guardados que migrar.
- **M3 (bloqueo de cuenta como DoS):** es una decisión de diseño aceptada en ADR-0021; cambiarla pide un ADR nuevo.
- **M2 en el Dell:** revisado el compose: API en 127.0.0.1:8080, base sin puertos, túnel por la red interna. Menor: `cloudflared:latest` sin versión fija.
- **B5, B7 a B10, B13 a B16:** bajas; los listo arriba para cuando toquen esas zonas.

## Lo que queda por hacer (poco)

1. (hecho) Compose del Dell revisado.
2. (hecho) Merkle arreglado, ADR-0048.
3. Pruebas pendientes de escribir: `marketplace/fill.ts` (la regla del clic final), `x/api.ts`, `linkedin/api.ts`, y el arranque completo del worker.
