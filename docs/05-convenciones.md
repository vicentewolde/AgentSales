# 05 · Convenciones de desarrollo

## Idioma

- **Código, base de datos, commits (tipo) y nombres técnicos:** inglés.
- **Documentación, UI, mensajes al usuario y descripción de commits:** español.
- Glosario de dominio en `CLAUDE.md`.

## Stack y herramientas

| Área | Elección |
|---|---|
| Runtime | Node.js 26 (LTS previsto para 2026-10-28), ESM — ADR-0008 |
| Paquetes | pnpm 11 workspaces (versión fija en `packageManager`) |
| Lenguaje | TypeScript 7 `strict`, sin `any` (usar `unknown` y validar) — ADR-0009 |
| Lint y formato | Biome 2 |
| Validación | zod en todos los bordes: HTTP, archivos, IA, APIs externas, env, datos de jobs |
| API | Hono y su cliente RPC tipado (`hc`) para web y CLI |
| ORM | Drizzle ORM + drizzle-kit (migraciones SQL versionadas) |
| Base de datos | Postgres en Neon (plan gratis), conexión directa; driver `pg` |
| Archivos | Cloudflare R2 vía API S3 (`@aws-sdk/client-s3`) |
| Cola | pg-boss |
| Importación | exceljs (xlsx) y yauzl (zip), en `packages/importers` (spec F1 §4.9) |
| Medios | sharp (imágenes) y ffmpeg 8.1 o más nuevo con ffprobe (HEIC y video, programas del sistema), en `packages/media` (spec F2 §4.2) |
| Plantillas y render | HTML propio en `packages/templates`, con Inter de `@fontsource/inter` (OFL); desde F9.7 (ADR-0043), Inter Tight de `@fontsource/inter-tight` (OFL) para las láminas con estilo, que `packages/media` convierte de WOFF a TTF para Pango; Playwright 1.63 (Chromium) en `packages/media` para dibujarlo (spec F2 §4.2) y, desde F5, en `packages/publishers` (subruta `./marketplace`) para el formulario de Marketplace |
| Tests | Vitest 5; msw para HTTP externo; Testing Library + jsdom para componentes; PGlite para los repositorios de `packages/db` (D4 del spec F1); Playwright para el render de plantillas (F2) y, más adelante, e2e del panel (pendiente) |
| Logs | pino, JSON en producción y pretty en dev |
| UI | React + Vite + Tailwind + TanStack Query + React Router |
| CLI | commander + picocolors; cliente RPC `hc<AppType>` de Hono |

Cualquier dependencia nueva que no esté en esta tabla requiere justificación en el PR (y un ADR si es estructural). Las herramientas de desarrollo se fijan con versión exacta. `hono` va en la **misma versión** en `apps/api`, `apps/cli` y `apps/web`: si difieren, `hc<AppType>` puede tiparse mal sin avisar.

## Código

- Funciones puras en `core`; efectos en adaptadores. `core` solo importa `zod` e imports relativos (y `vitest` en `*.test.ts(x)` y `test/`): Biome lo exige con `noRestrictedImports` y su tsconfig no carga tipos de Node. Biome no revisa `require()` ni `import()` dinámico: no se usan en `core`.
- Valores de dominio como tuplas `as const` en `core` (`PLATFORMS`, `PUBLICATION_STATUSES`…), reutilizadas por `z.enum()` y `pgEnum()`; nunca se repiten los literales en otro paquete.
- Un caso de uso por archivo: `packages/core/src/use-cases/import-listings.ts`.
- Errores tipados: `AppError` con `code` (ej. `IMPORT_INVALID_ROW`, `PUBLISH_RATE_LIMITED`) y `retriable: boolean`. Nada de `throw "string"`. Se reconocen con `isAppError`, no con `instanceof`.
- La API traduce el código a HTTP en este orden (`apps/api/src/errors.ts`), y responde `{ error: { code, message, issues?, publicationId? } }`, nunca `details` ni `cause`. Desde F9-T06, `publicationId` también en `OUTCOME_UNKNOWN_PENDING` (la publicación con resultado dudoso que hay que resolver). Las excepciones (seguimiento de ADR-0011) son `issues`, lo que le falta al aviso, en `PORTAL_NOT_READY` (F4-T19) y `MARKETPLACE_NOT_READY` (F5-T08), y desde F7-T13 en `BROKER_INVALID` (el campo de la marca que no sirve), y `publicationId`, la publicación que espera la confirmación del operador (el clic final de Marketplace o, desde ADR-0029, una cuenta a mano de cualquier red), en `MANUAL_CONFIRM_PENDING` y `MARKETPLACE_FORM_OPEN` (F5-T08):

  | Código | HTTP |
  |---|---|
  | `AUTH_REQUIRED` (sin sesión o vencida), `AUTH_INVALID` (correo o contraseña) (F7); desde F8-T15, `TOTP_CODE_INVALID` (el código del doble factor no sirve o ya se usó) y `LOGIN_CHALLENGE_INVALID` (el segundo paso venció o ya se usó) | 401; antes de los patrones |
  | `FORBIDDEN` (un corredor en lo del administrador), `ORIGIN_NOT_ALLOWED` (el CSRF con la cookie) (F7); desde F7-T15, `MARKETPLACE_AUTOMATION_NOT_ALLOWED` (el formulario automático para un corredor que no es propio; desde F8-T20, en producción para todos) | 403 |
  | `INVITATION_INVALID` (el enlace venció, ya se usó o no existe) (F7) | 410 |
  | `AUTH_LOCKED` (10 fallos seguidos, 15 min) (F7) | 423 |
  | `TOTP_ALREADY_ENABLED`, `TOTP_NOT_STARTED`, `TOTP_NOT_ENABLED` (F8-T15: activar o desactivar el doble factor en el orden que no corresponde); `IMPORT_UPLOAD_INCOMPLETE` (F8-T06: empezar una carga a la que le faltan archivos) | 409 |
  | `INVALID_TRANSITION`, `LISTING_NOT_READY`, `CONTENT_EDITED`, `CONTENT_NOT_CURRENT`, `CONTENT_RUN_ACTIVE`, `CONTENT_LOCKED`, `PUBLICATION_PENDING`; desde F3-T14, `ACCOUNT_NOT_CONNECTED` y `ACCOUNT_REFRESH_UNSUPPORTED`; desde F3-T15, `CONTENT_HAS_ERRORS`, `CONTENT_NOT_READY`, `CONTENT_NOT_APPROVED`, `PUBLICATION_IN_PROGRESS`, `PUBLICATION_CONFLICT`, `NOTHING_TO_PUBLISH`, `REMOVAL_NOT_CONFIRMED` y `PUBLISH_MODE_LOCKED`; desde F4-T16, `PORTAL_NOT_READY`; desde F4-T17 y T19, `PORTAL_CATEGORY_NOT_FOUND`, `PORTAL_LOCATION_NOT_FOUND`, `PUBLICATION_LISTING_CHANGED`, `RETIRE_NOT_SUPPORTED`, `OPERATION_NOT_SUPPORTED`, `PUBLISH_MODE_MISMATCH`, `CLOSE_NOT_CONFIRMED`, `PORTAL_PROGRESS_UNUSABLE`, `PUBLICATION_NOT_PUBLISHED`, `PUBLICATION_SYNC_STALE`, `ML_ITEM_REJECTED`, `ML_CONFLICT` y `ML_NO_QUOTA`; desde F5-T08, `MARKETPLACE_NOT_READY`, `MARKETPLACE_DAILY_LIMIT`, `MARKETPLACE_FORM_OPEN`, `MANUAL_CONFIRM_PENDING`, `PUBLICATION_ALREADY_CONFIRMED`, `DISCONNECT_NOT_CONFIRMED` y `MARKETPLACE_PROFILE_ACTION_PENDING`; desde F6-T08 y T10, `LISTING_ACTION_NOT_CONFIRMED`, `LISTING_HAS_LIVE_PUBLICATIONS` (archivar con algo publicado o pausado, también simulado), `PUBLICATION_STALE`, `PORTAL_UPDATE_NEEDS_RELIST`, `PORTAL_NOTHING_TO_UPDATE`, `RELIST_NOT_ALLOWED`, `UPDATE_NOT_CONFIRMED` y `RELIST_NOT_CONFIRMED`; desde F7-T05, `USER_EMAIL_TAKEN`, `USER_SELF_DISABLE`, `INVITATION_CONFLICT` (otro enlace del mismo usuario a la vez: repetir) y `USER_NOT_ADMIN`; desde F7-T08, `BROKER_MISMATCH`; desde F7-T12, `LLM_BUDGET_EXCEEDED` (el tope de IA del mes); desde F7-T13, `BROKER_SLUG_TAKEN`; desde F9-T01, `BROKER_IS_BRAND` (cargar propiedades en una marca o activar su publicación automática); desde F9-T05, `POST_NOT_READY` (pedir o aprobar los textos de una idea sin aceptar o de un post archivado) y `CONTENT_NOT_FOR_LISTING` (un texto de post en `/contents/:id`, que es solo de avisos hasta las rutas de posts de T12); desde F9-T06, `OUTCOME_UNKNOWN_PENDING` (una publicación con resultado dudoso espera que el operador diga si salió; lleva `publicationId`); desde F9.5-T04a, `PORTAL_ITEM_IN_USE` (decir que salió un aviso de Portal con el ítem de otra publicación de la misma propiedad y cuenta); desde F9-T11, `POST_NO_PLATFORMS` (pedir los textos de un post de una marca sin cuentas ni cadencia en su perfil); desde F9-T15, `ACCOUNT_MODE_NOT_SUPPORTED` (cambiar a `manual` o `api` una cuenta que no es de una red de contenido de marca); desde F9.8, `ACCOUNT_PRIVACY_NOT_SUPPORTED` (elegir la privacidad de los videos en una cuenta que no es de YouTube); desde F9-T19, `RETIRE_DELETE_UNSUPPORTED` y `LINKEDIN_DELETE_UNSUPPORTED` (retirar con `deleteRemote` no puede borrar por la API: la red, la cuenta a mano o el enlace pegado a mano; se borra a mano y se retira sin borrar); desde F9.5-T09, `TIKTOK_DELETE_UNSUPPORTED` (TikTok no tiene cómo borrar por la API, D9: se borra a mano en la app); desde F9.5-T14, `BROKER_DELETE_NOT_CONFIRMED` (borrar un corredor sin repetir su `slug`) y `BROKER_HAS_ACTIVE_PUBLICATIONS` (borrarlo con publicaciones publicándose, programadas, esperando el clic o dudosas); desde F9.5-T25, `POST_IMAGE_NOT_NEEDED` (pedir imágenes para un post de solo texto), `POST_IMAGE_RUN_ACTIVE` (otro pedido de imágenes del post en curso), `POST_IMAGE_NEEDS_TEXT` (el video de las tarjetas sin texto redactado), `POST_CARDS_IN_USE` (quitar las tarjetas de un post cuyas imágenes ya están en una publicación aprobada, programada o publicada) e `IMAGE_AI_BUDGET_EXCEEDED` (la IA de imágenes llegó al tope del mes de la marca); desde 2026-11-11, `SCHEDULE_SAME_TIME` (dos textos de un post programados en la misma red a menos de 10 minutos); desde 2026-11-15, `POST_LANGUAGE_EXCLUDED` (aprobar el texto de un idioma que no está entre los del post ni los de la marca, o guardar las láminas de uno así); desde F9.7 (ADR-0043), `KNOWLEDGE_RUN_CONFLICT` (otra lectura de texto en curso de la marca), `KNOWLEDGE_TOO_MANY_UPDATES` (200 novedades activas), `KNOWLEDGE_UPDATE_ARCHIVED` (editar una novedad archivada), `KNOWLEDGE_PROPOSAL_RESOLVED` (aceptar o descartar una propuesta ya resuelta) y `POST_PDF_NO_IMAGES` (el PDF para LinkedIn sin imágenes JPEG de ese idioma); desde F13-T03 (ADR-0047), `LISTING_PAGE_SLUG_TAKEN` (el nombre de la página pública ya lo usa otra propiedad) y `LISTING_PAGE_NO_CONTACT` (encender la página sin WhatsApp del corredor y sin `allowNoContact`) | 409 (un pedido válido que el estado actual no permite: esperar, recargar, descartar o confirmar) |
  | `REQUEST_TOO_LARGE`; desde F8-T06, `IMPORT_UPLOAD_TOO_LARGE` (un archivo sobre `MAX_IMPORT_UPLOAD_MB`) e `IMPORT_XLSX_TOO_LARGE` (la planilla descomprimida pasa de 50 MB) | 413 |
  | `LOGO_INVALID` (F7-T14: el logo no es PNG, JPEG ni WebP) | 415 |
  | `MARKETPLACE_URL_REQUIRED` (F5-T08); desde F9-T06, `PUBLISHED_URL_REQUIRED` (confirmar en vivo una publicación a mano de otra red sin su enlace y, desde F9.5-T04a, decir en vivo que salió un aviso de Portal sin su enlace ni su id `MLC…`; `PUBLISHED_URL_INVALID` es 400 por su patrón); desde F6-T10, `SCHEDULE_TOO_SOON`, `SCHEDULE_TOO_FAR` y `CLOSE_REASON_REQUIRED`; desde F7, `PASSWORD_TOO_SHORT`, `PASSWORD_TOO_LONG` y `OAUTH_STATE_USED` (un `state` de Mercado Libre ya usado). `BROKER_INVALID` (F7-T13, con `issues` por campo) y `MONTH_INVALID` (F7-T12) son 400 por su patrón | 400 (falta el enlace del aviso al confirmar en vivo; la hora de programar está fuera de 2 min a 60 días; cerrar sin el motivo). `SCHEDULE_AT_INVALID` y `SCHEDULE_BATCH_INVALID` son 400 por su patrón |
  | `IG_AUTH_INVALID`, `IG_PERMISSION_DENIED`, `IG_REQUEST_REJECTED`; desde F4-T06, `ML_AUTH_INVALID`, `ML_PERMISSION_DENIED`, `ML_SITE_MISMATCH` y `ML_REQUEST_REJECTED`; desde F9-T15, `LINKEDIN_AUTH_INVALID`, `LINKEDIN_PERMISSION_DENIED`, `LINKEDIN_FORBIDDEN` y `LINKEDIN_REQUEST_REJECTED` (en la vuelta del OAuth de LinkedIn van como `?error=` al panel); desde F9.8, `YOUTUBE_AUTH_INVALID`, `YOUTUBE_AUTH_EXPIRED`, `YOUTUBE_PERMISSION_DENIED`, `YOUTUBE_NO_CHANNEL`, `YOUTUBE_FORBIDDEN` y `YOUTUBE_REQUEST_REJECTED` | 400 (la plataforma rechazó el código, el token, el permiso o la cuenta al conectar y, desde F4-T19, al pausar, reactivar y cerrar; F3-T13, F4-T06 y F4-T19. Al publicar solo viajan en `last_error`. Al refrescar a pedido, un rechazo no es error: responde 200 con `outcome: "expired"`, F3-T14 y F4-T08) |
  | `IG_UNEXPECTED_RESPONSE`, `ML_UNEXPECTED_RESPONSE`; desde F9-T15, `LINKEDIN_UNEXPECTED_RESPONSE`; desde F9.8, `YOUTUBE_UNEXPECTED_RESPONSE`; desde F9.5-T25, `STOCK_UNEXPECTED_RESPONSE` (la biblioteca de Pixabay); desde F5-T08, `UF_UNEXPECTED_RESPONSE`, `UF_VALUE_INVALID` y `UF_VALUE_SUSPICIOUS`; desde F7-T11, `LLM_REQUEST_REJECTED` | 502 (la plataforma o el Banco Central respondió algo con otra forma o fuera de rango) |
  | `MERCADOLIBRE_NOT_CONFIGURED`, `ML_APP_CREDENTIALS_INVALID` (F4-T06); desde F9-T15, `LINKEDIN_NOT_CONFIGURED` y `LINKEDIN_APP_CREDENTIALS_INVALID`; desde F9.8, `YOUTUBE_NOT_CONFIGURED` y `YOUTUBE_APP_CREDENTIALS_INVALID`; desde F9.5-T25, `POST_IMAGE_SOURCE_NOT_CONFIGURED` (falta `PIXABAY_API_KEY` o `GEMINI_API_KEY`) y `STOCK_AUTH_INVALID` (Pixabay no reconoce la suya) | 503 (falta el par de la app o la clave en `.env`, o la plataforma no lo reconoce: lo corrige el operador y reinicia la API) |
  | `LLM_NOT_CONFIGURED`, `LLM_ACCOUNT_LIMIT` (F7; viajan en la corrida) | 503 (falta `ANTHROPIC_API_KEY`, o la cuenta de Anthropic llegó a su tope o no tiene saldo) |
  | `PUBLISHER_NOT_CONFIGURED` (F4-T19); desde F6-T14, `BACKUP_TOOL_NOT_INSTALLED`; desde F9-T06, `TOKEN_REFRESH_NOT_CONFIGURED` (falta la app de X o TikTok para renovar el acceso; solo viaja en `last_error`) | 503 (la API no tiene las operaciones de esa plataforma, o falta `pg_dump`; no llegan a la API) |
  | `UF_SOURCE_NOT_CONFIGURED`, `UF_SOURCE_AUTH_INVALID`, `UF_VALUE_MISSING` (F5-T08; la API no consulta la UF, solo viajan en `last_error`) | 503 (falta o no sirve `BCCH_API_TOKEN`, o el Banco Central todavía no publica el valor de hoy) |
  | `ACCOUNT_LOCK_TIMEOUT` (F4-T08); desde F4-T19, `ML_ABORTED`; desde F5-T08, `MARKETPLACE_PROFILE_BUSY`; desde F6-T14, `BACKUP_IN_PROGRESS` y `BACKUP_ABORTED` (no llegan a la API); desde F9-T14, `DISCORD_UNREACHABLE` y `DISCORD_ABORTED` (conectar un webhook no llegó a Discord o se cortó); desde F9-T15, `LINKEDIN_UNREACHABLE` y `LINKEDIN_ABORTED`; desde F9-T19, `LINKEDIN_CONFLICT` (al borrar un post al retirar, LinkedIn respondió 409 y pide reintentar); desde F9.8, `YOUTUBE_UNREACHABLE`, `YOUTUBE_ABORTED` y `YOUTUBE_QUOTA_EXCEEDED` (la cuota diaria de la API de YouTube, al borrar o desconectar) | 503 (otro proceso está renovando el acceso de la cuenta, o la operación se cortó por el tope de la API: se reintenta en un momento) |
  | `JOB_PAYLOAD_INVALID`, `IMPORT_RUN_INVALID`, `*_ROW_INVALID`; desde F3-T15, `PUBLICATION_EVENT_INVALID`, `PUBLICATION_REFERENCE_INVALID` y `PUBLICATION_PROGRESS_INVALID`; desde F4-T06, `ML_ID_INVALID`, `ML_BODY_INVALID` y `ML_PICTURE_INVALID`; desde F4-T08, `CREDENTIALS_INVALID` (credenciales guardadas que no sirven, como `CREDENTIALS_UNREADABLE`); desde F4-T17, `PUBLICATION_REMOTE_STATE_INVALID` (lo que informó la plataforma no calza); desde F5-T08, `ACCESS_TOKEN_UNAVAILABLE`, `ACCOUNT_CREDENTIALS_REQUIRED`, `ACCOUNT_CREDENTIALS_NOT_ALLOWED`, `MARKETPLACE_PROFILE_PATH_INVALID` y `MARKETPLACE_SESSION_ID_INVALID`; desde F9-T04, `POST_REFERENCE_INVALID`, `POST_UPLOAD_REFERENCE_INVALID`, `PLAN_RUN_REFERENCE_INVALID`, `EDITORIAL_PROFILE_REFERENCE_INVALID`, `MEDIA_SUBJECT_INVALID`, `SUBJECT_NOT_LISTING` (un post en un camino que todavía es solo de avisos) y `LOCK_SUBJECT_MISMATCH` (`arrange` de otro sujeto dentro de un candado); desde F9-T05, `PUBLICATION_SUBJECT_MISMATCH` (una publicación de post cuyo texto, idioma o medios no son de ese post); desde F9-T11, `POST_REVIEW_UNAVAILABLE` (revisar un texto de post sin el perfil editorial: un error de cableado de quien llama, `postReview`), 500 por defecto (errores de programación o del worker) | 500 (datos que arma el servidor, o una fila corrupta en la base: no es culpa del cliente) |
  | `TOTP_UNREADABLE` (F8-T15: la clave del doble factor no se abre con `APP_ENCRYPTION_KEY`; la salida es restablecer el usuario) | 500 (por defecto) |
  | `*_NOT_FOUND` | 404 |
  | `*_INVALID*` o `INVALID_*` | 400 |
  | `RATE_LIMITED` (F8-T14: los límites por IP y por usuario de la API, con `Retry-After`) y `*_RATE_LIMITED` | 429 |
  | `*_UNAVAILABLE` | 503 |
  | cualquier otro | 500 (también `*_CONFLICT`, salvo `PUBLICATION_CONFLICT` y `ML_CONFLICT`: es una carrera entre intentos del job, no un error del cliente. `PUBLICATION_CONFLICT` es 409 por el spec F3 §4.8: bajo el candado no debería ocurrir, y si ocurre, el operador puede recargar. `ML_CONFLICT` es 409 desde F4-T19: Mercado Libre estaba cambiando el aviso al mismo tiempo, y el pedido se repite. Desde F6, `PUBLICATION_SCHEDULE_REQUIRED` y `BACKUP_FAILED` también son 500) |

  Además:
  - Un `AppError` que resulta en 500 mantiene su `code` pero responde un mensaje genérico; el detalle queda solo en el log.
  - Un error que no es `AppError` responde `500 INTERNAL_ERROR`.
  - Una `HTTPException` 4xx de Hono responde `HTTP_<status>` (por ejemplo `HTTP_429`) y conserva sus headers.
  - Un cuerpo JSON mal formado responde `400 INVALID_JSON`, también cuando lo detecta `hono/validator`.
  - Un `Host` no local responde `403 HOST_NOT_ALLOWED`; una ruta inexistente, `404 ROUTE_NOT_FOUND`.
- Nada de secretos en el código. Todo por `packages/config` (env validado con zod al arrancar).
- Solo los puntos de entrada cargan el entorno (`loadEnvFile`/`loadEnv`): las apps y los `src/scripts/*` de cada paquete. El resto de un paquete recibe opciones concretas (`createDb(url)`, `createR2Storage({...})`, `createJobQueue({...})`); Biome lo exige en `db`, `storage`, `importers`, `queue`, `llm`, `media`, `templates` y `publishers`, que además no se importan entre sí (los adaptadores no dependen unos de otros). Excepciones, solo como `devDependency` y prohibidas por Biome en `src`: los tests de `importers` usan `TEMPLATE_COLUMNS` de `@agentsales/db`, y los tests y el script de muestras de `media` (`render:samples`) usan `@agentsales/templates`.
- `drizzle-orm` va en la **misma versión exacta** en `packages/db` y `packages/queue` (`checkQueueSchema` recibe un `SQL` de Drizzle): si difieren, falla el typecheck.
- Nombres de archivos: `kebab-case.ts`. Componentes React: `PascalCase.tsx`.
- Imports entre paquetes solo por su nombre público (`@agentsales/core`), nunca por ruta relativa a otro paquete.

## Sistema visual del panel

Desde F9.5-T26, «un diseño acogedor» (reemplaza el de T01): tonos tierra, como lo haría una diseñadora de interiores, con las fotos de las propiedades como protagonistas.

- **Tokens** en el tema de Tailwind v4 (`apps/web/src/index.css`, `@theme`), con nombres de uso: `canvas` (fondo crema `#F6F0E6`), `surface` (tarjetas y campos `#FFFCF7`, también el texto sobre terracota), `sand` (barra lateral `#EFE5D6`), `sand-strong` (la nota de la barra `#E4D6C1`), `line` y `line-soft` (separadores y bordes decorativos), `line-strong` (el borde de los controles), `fg`, `fg-muted` y `fg-subtle` (madera). Escalas: `brand` (terracota: `brand-700` `#A8532F` el botón primario, `brand-800` `#9A4A29` el enlace, `brand-900` `#7A3A1F` al pasar el cursor; `text-brand-700` sigue sirviendo de enlace), `accent` (madera y ocre), `success` (salvia: «publicado» es `success-50` con `success-800`), `warning` (miel: «espera tu revisión» es `warning-50` con `warning-800`), `danger` (rojo ladrillo) e `info` (azul piedra).
- **Nada de la paleta por defecto de Tailwind** (`slate`, `gray`, `red`…, ni `white` o `black`): todo pasa por los tokens. `apps/web/src/design-tokens.test.ts` lo revisa archivo por archivo y calcula el contraste de cada par de texto que usa el panel (AA, 4,5:1; íconos 3:1), con los valores de `index.css`. Un color nuevo entra con su par en esa prueba.
- **Tipografía:** títulos en Fraunces (`h1` y `h2` por defecto; `font-display` para otro texto en serif; 400 en los grandes, 600 en los de sección) y texto en DM Sans, servidas desde el propio sitio (D2 de F9.5 y la CSP del servidor, `font-src 'self'`): `@fontsource-variable/fraunces` y `@fontsource-variable/dm-sans` (OFL, versión fija), con sus `@font-face` en `apps/web/src/fonts.css` (solo `latin` y `latin-ext`, `display=swap`), que Vite copia a `dist/assets`. Ninguna fuente se pide a otro sitio: la prueba de tokens lo revisa. Mientras cargan, Georgia y la del sistema.
- **Formas:** esquinas suaves (`rounded-xl` 20 px, `rounded-2xl` 22 px, `rounded-3xl` 24 px: el tema las agranda), botones en píldora de 44 px de alto (los chicos, 36 px con el mouse y 44 px en pantallas táctiles) y sombras tibias (`shadow-card`, `shadow-lift`).
- **Bordes (WCAG 1.4.11):** `line-strong` (`#988770`) es el borde de los controles (campos, botón secundario): 3:1 sobre `canvas` y `surface`. `line-soft` (`#DCCDB8`, el de la muestra) y `line` (`#EFE5D6`) son para separadores y bordes decorativos (insignias neutras, vacíos, el banner), que no dan información. Un campo con el foco conserva el contorno terracota (`focus-visible:outline-brand-700`) además del anillo suave.
- **Sobre arena:** en `sand` los enlaces van en `brand-800` (`brand-700` queda bajo AA, 4,27:1) y en `sand-strong` el texto secundario va en `fg-muted` (`fg-subtle` queda en 4,44:1).
- **Toque (WCAG 2.5.5):** en una pantalla táctil (`pointer-coarse`), los botones chicos, los días del perfil editorial y el «×» de sus horas miden 44 px, y cada casilla se toca en 44 px: `index.css` agranda la casilla y la etiqueta que la envuelve (toda la etiqueta es clicable). Una casilla con la etiqueta aparte lleva `pointer-coarse:min-h-11` en la etiqueta (como «Solo simular» en Importar).
- **Componentes base** en `apps/web/src/components/ui/` (`Button`, `Badge`, `Card`, `Field`, `Alert`, `Table`, `EmptyState`, `PageHeader`); las clases, en `styles.ts`. Los estados vacíos llevan una ilustración de hogar en SVG en línea (`illustrations.tsx`); los íconos son de trazo, en `icons.tsx`, sin emoji.
- **Teléfono:** la barra lateral queda arriba y su menú se abre con el botón «Menú»; ninguna pantalla se desplaza de lado.

## Estructura de un paquete

Cada paquete o app en `packages/<nombre>` o `apps/<nombre>` sigue esta estructura:

```
package.json      # "name": "@agentsales/<nombre>", "type": "module"
tsconfig.json
src/              # código y tests unitarios (*.test.ts junto al código)
test/             # opcional: fixtures, helpers y tests de integración
```

`tsconfig.json` del paquete:

```json
{
  "extends": "../../tsconfig.base.json",
  "compilerOptions": { "rootDir": ".", "outDir": "dist", "types": ["node"] },
  "include": ["src", "test"],
  "references": [{ "path": "../config" }]
}
```

- `include` tiene `src` y `test`, así `tsc -b` también tipa los tests.
- `types` se declara siempre. `packages/core` usa `"types": []` para que el compilador rechace `process`, `Buffer` y compañía.
- `references` enumera solo los paquetes internos de los que depende (el ejemplo depende de `config`; `packages/core` no tiene ninguna). Además, cada paquete nuevo se agrega a `references` del `tsconfig.json` raíz.
- `apps/web` sobrescribe `lib` (con DOM), `jsx`, `module`/`moduleResolution` (`Bundler`) y `types: ["vite/client"]`, y usa `emitDeclarationOnly` en vez de `noEmit`, porque un proyecto referenciado no puede tener `noEmit`. `vite.config.ts` tiene su propio `tsconfig.node.json` (con tipos de Node). Las declaraciones de la web van a `node_modules/.cache/tsc/`, fuera de `dist/`, porque `vite build` vacía esa carpeta. Los tests del panel tienen su propio `tsconfig.test.json` (con tipos de Node, porque Vitest los trae) y quedan fuera del `tsconfig.json` de la app, donde la guardia `no-node-types.ts` exige que no haya tipos de Node. La web **no** debe ver tipos de Node: lo que exporta la API para `AppType` usa tipos mínimos (por ejemplo `AppLogger`), nunca los de pino o Node.

`exports` del `package.json` del paquete:

```json
"exports": {
  ".": {
    "@agentsales/source": "./src/index.ts",
    "types": "./dist/src/index.d.ts",
    "default": "./dist/src/index.js"
  }
}
```

Una subruta (por ejemplo `./contracts` y `./testing` en `apps/api`, `./testing` en `packages/core` o `./staging` en `packages/importers`, desde F1, o `./tools` en `packages/media`, desde F2: la versión mínima de ffmpeg sin cargar sharp, para `doctor`) repite las tres condiciones con su propio punto de entrada: `"@agentsales/source": "./src/contracts/index.ts"`, `"types": "./dist/src/contracts/index.d.ts"` y `"default": "./dist/src/contracts/index.js"`. Una salida de dobles de prueba (`./testing`: los repositorios en memoria de core, o `testDeps` de la API) solo se importa desde tests, y Biome lo hace cumplir.

- En desarrollo se usa la condición `@agentsales/source`, que resuelve al código fuente sin compilar antes (ADR-0010). Se activa una sola vez por herramienta:
  - `tsc`: `customConditions` en `tsconfig.base.json`.
  - Vitest: `ssr.resolve.conditions` en `vitest.config.ts`.
  - tsx: `NODE_OPTIONS=--conditions=@agentsales/source` en los scripts `dev` y `cli`.
  - Vite: `resolve.conditions`.
- Sin la condición, Node cae **en silencio** a `dist/`, que puede estar viejo. Si un cambio "no se ve", revisa que la herramienta tenga la condición.
- En producción se usa `dist/`, que genera `tsc -b`.
- Las dependencias internas se declaran como `"@agentsales/<nombre>": "workspace:*"`.
- Los scripts no se llaman como comandos propios de pnpm (`ping`, `test` de un filtro, `install`…): `pnpm --filter x ping` ejecuta el comando de pnpm, no el script. Se usan nombres como `job:ping` y, si el nombre podría chocar, se invocan con `pnpm --filter x run <script>`.
- Los scripts de paquete que ejecutan TypeScript usan `NODE_OPTIONS=--conditions=@agentsales/source tsx …` (y lo mismo para `drizzle-kit`).

## Dependencias y pnpm

- pnpm 11 exige una antigüedad mínima a cada versión publicada (`minimumReleaseAge`). **No se agregan excepciones** (`minimumReleaseAgeExclude`): si una versión es demasiado nueva, se usa la anterior.
- Los scripts de instalación de dependencias se aprueban uno a uno en `allowBuilds` de `pnpm-workspace.yaml`, con un comentario del motivo.
- **Biome:** un override reemplaza las opciones de `noRestrictedImports` en vez de sumarlas. Por eso `@agentsales/core/testing` se repite en cada override que restringe imports. Además, el override de tests (el último) apaga la regla, así que un override nuevo que restrinja imports va **antes** que él.

## Tests

- **core:** tests unitarios obligatorios (máquina de estados, validaciones, formateo de precios).
- **Adaptadores externos:** tests de contrato con respuestas grabadas (msw). **Ningún test llama a APIs reales ni publica.**
- **Instagram y Mercado Libre (`packages/publishers`, F3 y F4):** `usePlatformServer()` (`packages/publishers/test/msw-server.ts`, desde F4-T03; antes `useInstagramServer`) levanta msw con `onUnhandledFrame: "error"` (una llamada sin handler falla el test) y registra cada petición (método, URL, cabecera `Authorization`, `Content-Type`, cuerpo crudo, formulario y JSON) para afirmar qué se mandó; espera a terminar de registrar antes de limpiar entre tests. Un `multipart` no se registra (su flujo se cierra al terminar la llamada): el test lo lee dentro de su handler con `request.formData()`. `errorText(error)` junta mensaje, pila, detalles y causa: los tests revisan que ningún token, secret ni código aparezca ahí. En Instagram, cada respuesta se prueba con y sin la envoltura `data: [ ]`; y los cortes (sin red, tope de tiempo, señal) con `HttpResponse.error()` y `delay("infinite")`. El test de `pnpm ig:smoke` (`apps/worker/src/smoke/ig-smoke.test.ts`) arma su propio servidor msw, porque una app no importa los `test/` de un paquete, y revisa en cada caso que no hubo `media_publish`. La prueba con Meta de verdad es manual (`pnpm ig:smoke`, sin publicar; la publicación real, solo en la demo con `live` autorizado).
- **Repositorios (`packages/db`):**
  - Se prueban contra Postgres en memoria con PGlite (`createTestDatabase()` de `packages/db/test/pglite.ts`, que aplica todas las migraciones), sin Neon ni red.
  - Reciben `SchemaDatabase` y no usan nada propio del driver (`$client`, `rowCount`, el tipo de resultado de `execute` de pg).
  - Los casos de uso se prueban con los repositorios en memoria de `@agentsales/core/testing`, que solo se importa desde tests (Biome).
  - Los dos repositorios se prueban con los mismos fixtures, para que tengan la misma semántica.
  - Cada `describe` usa sus propios datos (otra categoría u otras filas), para que se pueda correr solo.
- **Importadores:** los Excel de prueba se arman **en memoria** con exceljs (`buildWorkbook` y `syntheticRow` de `packages/importers/test/workbook.ts`), con datos inventados: no hay binarios de fixtures en git. La plantilla real (`data/plantillas/plantilla_propiedades.xlsx`) se prueba directamente. Si hace falta un archivo real (por ejemplo, un export de Google Sheets), va en `packages/importers/test/fixtures/` y solo con datos inventados.
- **Panel (React):**
  - Tests de componentes con Testing Library en jsdom, activado por archivo con `// @vitest-environment jsdom`.
  - Patrón: `createApiClient` (el `hc` completo) y `unwrap(res, schema)`, que lanza `ApiError { code, status }`. Un solo `ApiClientContext`, hooks por recurso en `src/queries/` con fábricas de `queryKey`, y páginas en `React.lazy` desde `routes.tsx`.
  - Componentes: uno por archivo en `src/components/`, y una carpeta por sección cuando pasa de unas 300 líneas o tiene varios archivos (`src/components/content/`), como `commands/doctor/` en la CLI. Un archivo de componente solo exporta componentes (la recarga en caliente de Vite lo pide): las constantes y funciones van en un `.ts` aparte (`content/caption.ts`).
  - Nada de red: `App` recibe el cliente, y el arnés `apps/web/test/harness.tsx` lo arma contra la API real en proceso (`createApp(testDeps(...))` de `@agentsales/api/testing`, quitando el prefijo `/api` como el proxy de Vite). `intercept` responde en lugar de la API para simular caídas o respuestas puntuales. `contentSetup` arma un aviso con fotos y hace de worker con `prepareContent` y dobles (la sección Contenido). Las cargas suben directo a R2 (spec F8 §4.4): el arnés le pasa al panel un R2 en memoria (`upload` de `App`, `UploadDepsContext`) que entrega cada `PUT` a `receiveUpload` del doble de la API (exige las cabeceras firmadas, el largo y el sha256, calculado con Node porque jsdom no tiene Web Crypto); `transport` permite simular fallos o esperas, y `transfers` guarda lo subido. El flujo completo se prueba también en Node (`apps/web/src/api/upload.test.ts`). Para el sondeo se usa `vi.useFakeTimers({ shouldAdvanceTime: true })`, que deja cargar las páginas en `React.lazy`. El router en memoria acepta la ruta inicial (`initialPath`, con `initialEntries`).
  - Del paquete de la API, el código del panel solo hace `import type` de la raíz; en tiempo de ejecución, solo `@agentsales/api/contracts`. Biome no distingue `import type`, así que lo revisa un test (`apps/web/src/api-imports.test.ts`).
- **CLI:** un comando por archivo (`apps/cli/src/commands/<nombre>.ts`), o una carpeta con `index.ts` si el comando tiene varios módulos (`commands/doctor/`). Las ayudas compartidas van en `commands/shared.ts`, la espera de una corrida en `commands/wait-run.ts` (`waitForRun`, de `import`, `prepare` y `publish`, con `isQueued` cuando lo que se espera no tiene `queued`) y las vistas en `commands/<x>-view.ts` (`import-run-view.ts`, `content-view.ts`, `publication-view.ts`), y ningún comando importa a otro. Lo que se le pide a la terminal (confirmar, leer la entrada estándar, abrir un enlace) va en `Terminal` (`context.ts`), y los tests lo reemplazan. Cada comando tiene una función `run<Nombre>(deps)` que devuelve el código de salida y un `register(program, ctx)`. Los tests corren contra la API real en proceso: `createApp(testDeps(...))` de `@agentsales/api/testing`, con `app.request` como `fetch` del cliente (`apps/cli/test/harness.ts`), sin red; para publicar, `publicationHarness` sobre el escenario de core (en el panel, `publicationSetup`). La espera se prueba con un reloj falso (`sleep` y `now` inyectados). Si un comando y su subcomando comparten una opción (`plan` y `plan list` con `--broker`), commander se la entrega al padre: el subcomando la lee con `command.optsWithGlobals()` y se prueba por commander (`register` y `parseAsync`), con la opción antes y después del subcomando.
  - **Versiones distintas (F9.5-T11, ADR-0011):** la CLI lee cada respuesta con `unwrap(res, schema)` (`api-client.ts`). Si **todos** los errores de zod son `invalid_value` (un `z.enum` o `z.literal`) sobre un texto que sí llegó, acepta el valor tal como vino (valida y convierte lo demás) y avisa una vez en stderr; cualquier otro error sigue siendo `UNEXPECTED_RESPONSE`. Por eso las etiquetas se leen con `TEXT[v] ?? v`: un valor nuevo se muestra tal como llega. Si la cabecera `X-AgentSales-Version` del servidor no es la de la CLI (las dos, la del `package.json` raíz: `readProductVersion` de config), también avisa una vez. Los avisos van por `noticeOnce` (`notices.ts`), nunca a stdout; los tests los guardan con `captureNotices()` y simulan un servidor más nuevo con `rewriteJson` en `afterResponse` del arnés (`apps/cli/src/version-skew.test.ts`).
- **Marketplace (`packages/publishers/src/marketplace`, F5):** excepción a "msw para lo externo", como los medios: el navegador se prueba de verdad con Playwright, sin ventana, contra un **Facebook falso** de páginas locales inventadas (`packages/publishers/test/marketplace/fake-facebook.ts` y `fixtures/`). Toda petición pasa por `context.route`: las de `https://www.facebook.com` con página local se responden desde los fixtures y cualquier otra se corta y queda en `unexpected`, que cada test exige vacía; así ningún test sale a Facebook. Los perfiles se abren en un temporal. Las páginas locales registran los clics, para afirmar que nunca se hace clic en Siguiente ni Publicar. Las apps arman su propio Facebook falso (`apps/worker/test/fake-facebook.ts`, o páginas en el test como `apps/worker/src/smoke/fb-smoke.test.ts`), porque no importan los `test/` de un paquete. Para el formulario, eso sí, leen como **archivo** los mismos fixtures de `packages/publishers/test/marketplace/fixtures/`, así hay una sola copia del formulario armado desde el árbol real. La prueba con Facebook de verdad es manual (`pnpm fb:smoke`, la corre el operador). Biome prohíbe importar `playwright` y `@agentsales/publishers/marketplace` en la API, la CLI y el panel, y `playwright` en `packages/publishers` fuera de `src/marketplace/`.
- **Medios (`packages/media`):** excepción a "msw para lo externo" (spec F2, D6): el adaptador se prueba de verdad con sharp, ffmpeg y ffprobe, que la CI instala (ffmpeg 9.0.1 estático, fijado por versión y sha256). Las fotos de prueba las genera sharp en memoria (`packages/media/test/images.ts`), y los videos ffmpeg (`testsrc`, `color` y `sine`) en el temporal del test, que revisa el reel con ffprobe. Los tests limitan a sharp y ffmpeg a 2 hilos (`TEST_THREADS`), para no atrasar a los demás archivos que corren en paralelo, y los casos que ffmpeg no puede dar (una versión vieja, un proceso que no termina) usan un ffmpeg falso. El único binario versionado es un HEIC sintético de 5,6 KB hecho de mosaicos (`packages/media/test/fixtures/`, con el script que lo generó: `sips` de macOS sobre un JPEG de sharp, sin personas). Los casos de uso usan `createInMemoryMediaProcessor` (`@agentsales/core/testing`). En local, `pnpm test` necesita ffmpeg y ffprobe 8.1 o más nuevos en el `PATH` (o `FFMPEG_PATH` y `FFPROBE_PATH`), y el Chromium de Playwright (`pnpm --filter @agentsales/media exec playwright install chromium`), los mismos que pide `doctor`. El render se prueba de verdad (`packages/media/test/render.test.ts`): tamaños, transparencia y que una plantilla no pueda pedir nada a la red (un servidor local cuenta las peticiones). Las plantillas se prueban como HTML (`packages/templates/src/slides.test.ts`), y `pnpm --filter @agentsales/media run render:samples` deja imágenes de muestra con datos inventados en `tmp/render-samples/`.
- **LLM:** los tests de core usan `createInMemoryLlmProvider` (`@agentsales/core/testing`), con respuestas en orden. El adaptador `claude-cli` se prueba con un ejecutable falso que se genera en el temporal (`packages/llm/test/fake-claude.ts`) e imita los sobres de la CLI, incluido uno real de sesión vencida. **Guardia:** `vitest.config.ts` fija `CLAUDE_CLI_PATH` a un ejecutable que no existe, así ningún test llama a la CLI real. La prueba con la CLI real es manual (`pnpm llm:smoke`). Evaluación de prompts aparte con `pnpm eval:content` (F2-T16) y, para el plan y los textos de posts, `pnpm eval:social` (F9-T22); sus tests usan `fake` o respuestas inyectadas, nunca un proveedor real.
- Ubicación: `src/**/*.test.ts(x)` o `test/**/*.test.ts(x)` dentro de cada paquete. Es el patrón que busca `vitest.config.ts`; un test fuera de él no corre.
- Tope por test: 20 s (`testTimeout` en `vitest.config.ts`, desde F2-T09). Los tests de medios cargan el procesador y atrasaban a otros; el tope solo da margen.
- `pnpm check` = lint + typecheck + tests. Debe pasar antes de cada commit (una vez; desde 2026-10-09 se repite solo si fallan pruebas por "timed out" de PGlite o del panel).

## Git

- Rama principal: `main`, siempre estable.
- Una rama por tarea o por lote de tareas relacionadas (desde 2026-10-09): `<tipo>/<id-tarea(s)>-<resumen>`. Ejemplos: `feat/f1-t03-import-xlsx`, `feat/f4-t21-t22-panel-portal`.
- **Conventional Commits:** `feat(importers): importa hoja Propiedades desde xlsx`. Tipos: `feat`, `fix`, `refactor`, `test`, `docs`, `chore`, `build`, `ci`.
- Un PR por tarea o por lote, con squash merge a `main`. La descripción del PR enlaza las tareas del spec.
- **`main` está protegida:** todo cambio entra por PR, y el merge exige los checks `check` y, desde F8 (2026-10-18), `image` de `.github/workflows/ci.yml` en verde sobre el último commit, con la rama al día respecto de `main`. La regla aplica también a los administradores, y bloquea el force push y el borrado.
- **La CI** instala con el lockfile congelado y corre `pnpm check`. También verifica que `pnpm db:generate` no produzca cambios y hace el build del panel. No usa secretos. **Desde F8-T10**, un segundo job (`image`) construye la imagen de producción (`Dockerfile`, con `pnpm build`: `tsconfig.build.json` sin tests), revisa que no traiga secretos ni datos reales, la arranca sin secretos y abre el panel en Chromium sin errores de la CSP.
- **Migraciones compatibles con la versión anterior (F8):** al desplegar, las migraciones corren antes de reemplazar la API y el worker (`release_command`), y volver a una versión anterior no las deshace. Por eso cada migración es **aditiva**: tablas, columnas que aceptan `null` o con valor por defecto, índices y `UPDATE` de relleno. Borrar o renombrar una columna o tabla, o volver `NOT NULL` una columna sin default, se hace en dos despliegues: primero el código deja de usarla, después la migración la quita.
- **El repositorio es público:** nada de secretos, datos de clientes ni capturas con datos reales en commits, issues o PRs.
- Al cerrar cada fase: tag `vX.Y.0` (F0 → `v0.0.1`, F1 → `v0.1.0`, …).
- **La versión del producto es solo la del `package.json` raíz** (`readProductVersion`; la de `apps/*` y `packages/*` no se usa): la API la manda en `X-AgentSales-Version` y la CLI la compara con la suya (ADR-0011). El PR del cierre de fase la sube a la del tag.
- Nunca `git push --force` a `main`. Nunca commitear `.env` ni datos reales de clientes.

## Seguridad operacional

- **Ambientes (F8, spec §4.2 y §4.6):** el `.env` del Mac es el de desarrollo; `.env.production` (también fuera de git, y Claude no lo lee) es el de producción para los scripts que hablan directo con la base: `ENV_FILE=.env.production pnpm auth:admin --email …`. Un `ENV_FILE` que no existe es un error (nunca cae en `.env`). Con `NODE_ENV=production`, `loadEnv` exige `PUBLIC_URL` con `https://` (solo el origen), `API_HOST` y `CLIENT_IP_HEADER` explícitos, las vueltas de los OAuth dentro de `PUBLIC_URL`, `LLM_PROVIDER=anthropic-api` (ni `claude-cli` ni `fake`), `BACKUP_TARGET=r2` con las credenciales del bucket de respaldos y sin `BROWSER_PROFILES_DIR`.
- `PUBLISH_MODE=dry-run` es el default. Solo se cambia a `live` a mano: en `.env` o, para una sesión, `PUBLISH_MODE=live pnpm dev` (la variable del entorno gana sobre `.env`, y la API y el worker la reciben juntos), y el sistema lo muestra en rojo en el panel y la CLI.
- Primeras publicaciones `live`: solo en cuentas de prueba del operador.
- Los logs pasan por el redactor de `@agentsales/config`:
  - Oculta el valor de toda clave que contenga `token`, `secret`, `password`, `authorization` o `key`, a cualquier profundidad, también dentro de errores y bindings.
  - Oculta las credenciales de URLs (`usuario:clave@`) y los parámetros sensibles (`access_token=`, `X-Amz-Signature=`…) en cualquier texto.
  - Oculta los tokens de Mercado Libre (`APP_USR-…`, `TG-…`) en cualquier texto, aunque no vayan en un parámetro sensible o estén codificados (F4-T02).
- La parte de texto del redactor (`redactText`) vive en core y la usa también `scrubMessage`, así que las mismas reglas valen para `last_error` y la bitácora, no solo para los logs.
- Aun así, no se loguea el objeto `env` completo ni respuestas crudas de APIs externas.
- Como `key` también oculta nombres como `objectKey`, en los logs se usan nombres como `objectPath`.

## Documentación viva

- Cada tarea que cambia comportamiento actualiza la documentación afectada **en el mismo PR**.
- `docs/ESTADO.md` se actualiza al terminar cada tarea: qué se hizo y cuál es el siguiente paso.
- `CHANGELOG.md` se actualiza al cerrar cada fase.
- Decisiones relevantes → ADR nuevo en `docs/adr/`.
