# Spec F9.8 · Videos de las marcas en YouTube

- **Estado:** Aprobado por el operador el 2026-11-30 (decisiones de §9 respondidas en el chat)
- **Rama base:** `main`
- **Tag al cerrar:** `v1.8.0`
- **Referencias:** `docs/integraciones/youtube.md` (nota verificada el 2026-11-30), `docs/specs/fase-9-contenido-de-marca.md` (las redes de los posts, §4.6 a §4.8, T26 TikTok como modelo), ADR-0029 (el post como sujeto), ADR-0036 (en vivo por marca), ADR-0042 (el idioma de cada imagen), **ADR-0045** (nuevo)

## 1. Objetivo
El operador publica los posts de video de sus marcas (AgentPey primero) en el canal de YouTube de la marca, como un Short o como un video largo según el video, con la misma rutina de las otras redes: redactar, aprobar, programar y ver el enlace en Seguimiento. Puede borrarlo desde AgentSales.

## 2. Alcance
- YouTube es la **sexta red de los posts** (`platform = youtube`). Solo publica posts de tipo **video**, igual que TikTok.
- **Solo marcas propias** del operador (`brokers.own = true`). Los corredores no ven «Conectar YouTube» (decisión del operador, 2026-11-30: así la app de Google no pasa de 100 usuarios ni necesita la verificación de OAuth).
- **Short o video largo, sin elegir:** el video del post sale tal cual. YouTube lo trata como Short si es vertical o cuadrado y dura hasta 3 minutos; si no, es un video largo. El enlace guardado es el que corresponde (`/shorts/<id>` o `watch?v=<id>`, según la prueba E4).
- **Texto de YouTube:** la **primera línea es el título** (hasta 100 caracteres, sin `<` ni `>`) y **el resto es la descripción** (hasta 5.000 caracteres). La IA lo redacta así y la revisión lo controla. Los hashtags fijos de la marca van al final de la descripción.
- **Conectar el canal** con el OAuth de Google (Cuentas → «Conectar YouTube» y `accounts connect youtube --broker <slug>`). Se guarda el canal (id y nombre) y los tokens cifrados. El token de acceso se renueva solo.
- **Publicar** con la subida resumible de `videos.insert` desde R2, en streaming. Después lee el estado del procesamiento y guarda el enlace.
- **Privacidad por cuenta:** `unlisted` (no listado) por defecto hasta que pase la prueba E3; después, el operador la cambia a `public` con `accounts youtube-privacy <id> public|unlisted|private`.
- **Valores fijos de la subida:** «hecho para niños» = no, publicidad pagada = no, contenido sintético = no (los videos de las marcas son láminas y grabaciones propias). Idioma = el del texto. Categoría 28 (Ciencia y tecnología) por defecto, editable por cuenta más adelante.
- **Borrar** desde AgentSales: `publications retire <id> --delete` (solo en `live` y con la cuenta en modo `api`), como X y LinkedIn.
- **Desconectar** revoca el token en Google de inmediato (política de YouTube, nota §9).
- Panel: la tarjeta de YouTube en Cuentas, YouTube en las redes del post, su vista previa (título y descripción) y su columna en Seguimiento.
- Las páginas legales dicen que AgentPey usa YouTube API Services y enlazan los términos de YouTube y la privacidad de Google.

## 3. Fuera de alcance
- Corredores conectando su canal (necesita verificar la app de Google; después del piloto).
- Miniaturas propias (`thumbnails.set`), listas de reproducción, `publishAt` de YouTube (se usa el calendario de AgentSales), estadísticas.
- Reels de las propiedades en YouTube.
- Producir videos largos: se suben los que el operador ya tiene.

## 4. Diseño

### 4.1 Componentes afectados
- `packages/core`: `youtube` en `PLATFORMS` y sus etiquetas; credenciales `{ accessToken, refreshToken }` con vencimiento; `youtube.connect` en permisos; YouTube solo con video (`kindProblem`); reglas del texto (título y descripción) en la revisión; consejo para cada error `YOUTUBE_*`; retirar con `deleteRemote`.
- `packages/db`: migración `0030` (`ALTER TYPE platform ADD VALUE 'youtube'`, aditiva).
- `packages/config`: `YOUTUBE_CLIENT_ID`, `YOUTUBE_CLIENT_SECRET`, `YOUTUBE_REDIRECT_URI` (opcionales; sin ellas, `YOUTUBE_NOT_CONFIGURED`).
- `packages/llm` y el prompt de los posts: el formato de YouTube (título en la primera línea).
- `packages/publishers/src/youtube/`: `auth.ts` (OAuth, canje, refresco, revocar), `publisher.ts` (subida resumible, estado, borrar), `content.ts`, `errors.ts`, con pruebas `msw`.
- `apps/api`: `/api/oauth/youtube/start` y `/callback` (state firmado de un solo uso en cookie `__Host-`, como X y TikTok), conexión y desconexión.
- `apps/worker`: el publisher en `publication.publish` y el refresco en `tokens.refresh`.
- `apps/cli`: `accounts connect youtube`, `accounts youtube-privacy`, y YouTube en `post`, `publications`, `tracking` y `agenda`.
- `apps/web`: Cuentas, editor del post, vista previa y Seguimiento.

### 4.2 Contratos
- **OAuth:** `GET /api/oauth/youtube/start?broker=<slug>` (con la sesión del panel y el permiso `youtube.connect`) redirige a Google con `access_type=offline`, `prompt=consent`, `include_granted_scopes=true` y el scope `https://www.googleapis.com/auth/youtube.force-ssl` (subir, leer el estado y borrar; la prueba E7 lo confirma). `GET /api/oauth/youtube/callback` canjea el código, lee el canal con `channels.list?mine=true` (id = `external_account_id`, título = nombre de la cuenta) y guarda.
- **Publisher:** `publish(input)` → sube y devuelve `published` con el enlace, o `processing` y el worker vuelve a consultar con `videos.list?part=status,processingDetails` hasta `processed` (enlace) o `rejected`/`failed` (`YOUTUBE_VIDEO_REJECTED` con el motivo). `remove(externalId)` → `videos.delete` (204 o 404 = ok).
- **Subida resumible:** guarda la URL de subida en el progreso de la publicación. Un corte después del último byte consulta la sesión (`PUT` vacío con `Content-Range: bytes */TOTAL`) antes de repetir; si no se sabe, `outcome_unknown` (nunca un video duplicado). Reintenta 500, 502, 503 y 504 con espera exponencial; 404 en la URL de subida empieza otra sesión.
- **Errores (`YOUTUBE_*`):** `NOT_CONFIGURED`, `AUTH_EXPIRED` (refresh inválido → reconectar), `QUOTA_EXCEEDED` (sin reintento hasta mañana), `UPLOAD_LIMIT` (`uploadLimitExceeded`), `FORBIDDEN`, `INVALID_METADATA` (título o descripción), `VIDEO_REJECTED`, `NO_CHANNEL` (la cuenta de Google no tiene canal), `PUBLISH_OUTCOME_UNKNOWN`. Cada uno con su consejo.
- **CLI:** `accounts connect youtube --broker <slug>` (abre el OAuth con la sesión del panel); `accounts youtube-privacy <id> public|unlisted|private` (administrador; pregunta antes de `public`, `--yes`).

### 4.3 Datos
- Migración `0030_youtube.sql`: solo el valor nuevo del enum. La privacidad va en `platform_accounts.meta` (`{ channelTitle, privacy }`), sin columna nueva.

### 4.4 Decisiones
Detalle en ADR-0045:
1. YouTube publica solo posts de video de marcas propias, y Short o largo lo decide el propio video.
2. Primera línea = título, resto = descripción.
3. Un solo scope, `youtube.force-ssl`, para subir, leer el estado y borrar.
4. Privacidad por cuenta, no listado hasta pasar E3.
5. Se publica con el calendario de AgentSales, no con `publishAt`.

## 5. Tareas

### F9.8-T01 · YouTube como red (base)
- **Depende de:** —
- **Descripción:** enum y migración `0030`, etiquetas, credenciales y vencimiento, permiso `youtube.connect` (solo marcas propias), configuración, `kindProblem` (solo video), cadencia en el perfil, reglas del texto de YouTube en la revisión y en el prompt, y los consejos de error. Sin publisher todavía.
- **Archivos principales:** `packages/core/src/enums.ts`, `labels.ts`, `permissions.ts`, `platform-account.ts`, `content/*`, `packages/db/drizzle/0030_youtube.sql`, `packages/config/src/env.ts`, `packages/llm` (prompt).
- **Hecho cuando:**
  - [x] un post de video puede tener YouTube; uno de imagen no (`POST_NO_PLATFORMS` o la red quitada)
  - [x] la revisión marca título vacío, título de más de 100 o con `<`/`>`, y descripción de más de 5.000
  - [ ] los tests de enums, permisos y consejos de error cubren YouTube; `pnpm check` (CI) en verde

### F9.8-T02 · Conectar el canal
- **Depende de:** T01
- **Descripción:** `auth.ts` (inicio, canje, refresco, revocar, canal), rutas OAuth, `tokens.refresh`, desconectar con revocación, `accounts connect youtube`, `accounts youtube-privacy`, y la tarjeta de Cuentas.
- **Hecho cuando:**
  - [x] con `msw`: canje con `refresh_token`, cuenta sin canal (`YOUTUBE_NO_CHANNEL`), refresco, `invalid_grant` → `YOUTUBE_AUTH_EXPIRED`, revocar al desconectar
  - [x] el `state` es de un solo uso y un corredor que no es marca propia recibe 403
  - [ ] `pnpm check` (CI) en verde

### F9.8-T03 · Publicar y borrar
- **Depende de:** T01 (y T02 para probar de punta a punta)
- **Descripción:** el publisher (subida resumible desde R2, metadatos, estado, enlace, borrar) en el worker y en retirar.
- **Hecho cuando:**
  - [x] con `msw`: sesión y `PUT` en un trozo, reanudar con `308` y `Range`, 503 reintentado, 404 reinicia, corte final → consulta → `outcome_unknown` si no se sabe, `quotaExceeded` sin reintento, procesamiento `processed`/`rejected`
  - [x] en `dry-run` no se llama a Google
  - [x] `retire --delete` borra (204 y 404) solo en `live` y modo `api`
  - [ ] `pnpm check` (CI) en verde

### F9.8-T04 · Panel, legales y documentación
- **Depende de:** T01 a T03
- **Descripción:** YouTube en el editor del post, la vista previa (título arriba y descripción), Seguimiento, Calendario y Agenda; páginas legales con YouTube API Services; `docs/03-plataformas.md`, `04-formato-publicaciones.md`, `07-checklist-cuentas.md`, `08-guia-operador.md`, `10-despliegue.md` (las tres variables), `CLAUDE.md` (comandos) y `ESTADO.md`.
- **Hecho cuando:**
  - [x] pruebas del panel con YouTube; `legal.test.ts` exige la mención de YouTube
  - [ ] `pnpm check` (CI) en verde

## 6. Criterios de aceptación de la fase
- [ ] El canal de AgentPey queda conectado desde Cuentas y se ve su nombre.
- [ ] Un post de video vertical aprobado y programado sale a su hora en YouTube como Short, con su título y descripción, y Seguimiento muestra el enlace.
- [ ] Un video horizontal sale como video largo.
- [ ] Borrar desde AgentSales lo quita de YouTube.
- [ ] Nada llama a Google en `dry-run` ni en las pruebas.

## 7. Plan de demo
1. Tú: los trámites previos de la nota (§8: proyecto de Google Cloud, pantalla de consentimiento externa con tu correo como usuario de prueba, cliente web con la redirect `https://agentsales.agentpey.com/api/oauth/youtube/callback`) y las tres variables en los secretos.
2. Desplegar (con tu «despliega»).
3. Cuentas de AgentPey → Conectar YouTube → elegir el canal de AgentPey.
4. Prueba de entrada E2/E3 (con tu instrucción en el chat): un post de video de 6 s, no listado; abrir el enlace en incógnito.
5. Si se ve: publicar la app de Google a *Production* (para que el token no venza en 7 días) y cambiar la privacidad a `public`.
6. Un post real de AgentPey en YouTube, con tu OK al texto y la hora.

## 8. Riesgos y mitigaciones
| Riesgo | Mitigación |
|---|---|
| La regla de 2020 sigue y el video queda privado (E3) | Privacidad `unlisted` por defecto; si sale privado, se pide la auditoría de YouTube API Services (nota §6.3) antes de publicar en público |
| En modo *Testing* el refresh token vence a los 7 días | Publicar la app a *Production* (sin verificar alcanza para menos de 100 usuarios); `YOUTUBE_AUTH_EXPIRED` avisa en Cuentas y en la agenda |
| `youtube.force-ssl` asusta más en la pantalla de Google | Es la cuenta del operador; la nota y la guía lo explican |
| Un corte al final de la subida duplica el video | Se consulta la sesión antes de repetir; si no se sabe, `outcome_unknown` y lo resuelve el operador |
| Cupo de 100 subidas por día | Sobra para una marca; `YOUTUBE_QUOTA_EXCEEDED` no reintenta hasta el día siguiente |

## 9. Preguntas abiertas
- [x] ¿Qué videos? Posts de marca (2026-11-30)
- [x] ¿Formato? Shorts y videos largos (2026-11-30)
- [x] ¿Canal? El de AgentPey primero (2026-11-30)
- [x] ¿Quién conecta? Solo marcas propias (2026-11-30)
- [x] ¿Borrar desde AgentSales? Sí, con el permiso amplio (2026-11-30)

## 10. Registro de cambios del spec
| Fecha | Cambio |
|---|---|
| 2026-11-30 | Spec inicial con las decisiones del operador en el chat y la nota `docs/integraciones/youtube.md` |
| 2026-11-30 | T01 a T03 (rama `feat/f98-t01-t03-youtube`), precisiones del código: la revisión usa el código `YOUTUBE_TITLE` (título vacío, de más de 100 o con `<`/`>`, también en la descripción) y `TOO_LONG` para la descripción (5.000 caracteres; el publisher además revisa los 5.000 **bytes** que cuenta la API); «`processing`» es `YOUTUBE_STILL_PROCESSING` reintentable con `waitMinutes`, como TikTok (el reintento solo vuelve a mirar el estado); el video que sube es el **original** medido por el procesamiento; `publicidad pagada = no` va explícito (`paidProductPlacementDetails`, obligatorio desde el 2026-11-16); si Google no responde al revocar, desconectar falla y la cuenta sigue conectada (se reintenta); `GET /accounts` dice `connect.youtube.allowed` (el administrador) y el panel ofrece YouTube solo en marcas propias |
| 2026-11-30 | T04 (rama `feat/f98-t04-youtube-panel`): el editor muestra el título (la primera línea) aparte con sus conteos de 100 y 5.000; la vista previa de YouTube va en 9:16 si el video sale como Short (vertical o cuadrado y de hasta 3 minutos, la regla de `isYouTubeShort`) y en 16:9 si no; Seguimiento, Calendario y Agenda ya traían YouTube por `POST_PLATFORMS` (se agregó la prueba de la columna con el enlace). Las páginas legales nombran YouTube API Services, los Términos de YouTube, la Política de privacidad de Google y cómo revocar; la de borrar datos, también (las tres comparten la fecha del 30-nov en `legal.test.ts`) |
