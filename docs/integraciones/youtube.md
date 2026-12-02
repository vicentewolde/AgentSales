# YouTube: Data API v3 para subir videos y Shorts (nota de integración)

Verificada el **2026-11-30**, solo lectura de documentación pública (sin llamadas a la API ni cuentas). Las páginas se leyeron con un extractor que resume el texto, así que las citas son aproximadas: antes de codificar algo crítico (cuotas, la regla de videos privados), abrir la página y confirmar.

Convención: **DOC** = página oficial leída (developers.google.com o support.google.com); **SNIPPET** = visto solo en un resultado de búsqueda; **PISTA** = blog o foro de terceros, nunca fuente final; **INFERENCIA** = deducido; **NO VERIFICADO** = falta una prueba real. Cada dato lleva su fuente en la sección 11 (todas consultadas el 2026-11-30).

## 0. Qué hace hoy AgentSales

Desde F9.8 (ADR-0045, spec `docs/specs/fase-9.8-youtube.md`) YouTube es una red más de los posts de video, **solo en marcas propias**: conectar con el OAuth de Google (`youtube.force-ssl`, `accounts connect youtube` o el botón de Cuentas), la privacidad por cuenta (`unlisted` al conectar, `accounts youtube-privacy`), la subida resumible del video original con título (la primera línea del texto) y descripción, borrar con `retire --delete` y revocar al desconectar. En el panel, el editor muestra el título aparte y la vista previa lo pone arriba del video (9:16 si sale como Short). Todo construido y probado solo contra simulaciones; **E2 y E3 (sección 8) siguen pendientes**. Lo que sigue de esta nota fue el insumo para decidir; en el código valen las mismas reglas que para las otras redes: `dry-run` por defecto, ningún test llama a la API real, y publicar de verdad solo después de una **prueba de entrada** (sección 8) que hace el operador a mano.

## 1. Resumen

- **Mecanismo:** `videos.insert` de la YouTube Data API v3, con subida resumible (HTTP puro, sin SDK obligatorio) y OAuth 2.0 de servidor web con scope `youtube.upload`. Madurez alta; riesgo **medio** (cuotas y revisiones de Google, no cambios de precio).
- **Se puede publicar desde un servidor: sí.** Un Short es un video vertical de hasta 3 minutos; no hay endpoint especial (sección 4.2).
- **Cambio importante y reciente (DOC):** la regla de 2020 que dejaba **privados** los videos subidos por proyectos de API sin verificar **se retiró el 2026-11-02** según el historial de cambios de la API y las páginas de `videos.insert` y de la guía de subida. Pero una página de ayuda de YouTube (support.google.com/youtube/answer/7300965) todavía describe el bloqueo, y la fecha está tan cerca de hoy que **hay que probarlo con un video real** (sección 8, prueba E3). Si se mantiene la regla vieja, sin auditoría solo habría videos privados.
- **Cuota:** `videos.insert` tiene su propio cupo de **100 llamadas por día** (desde el 2026-06-01) y cada llamada cuenta 1 en ese cupo. Alcanza de sobra para un operador. Pedir más exige una auditoría.
- **Pantalla de consentimiento:** en modo *Testing* los refresh tokens duran **7 días**. Para que dure, la app debe pasar a *Production*, y con `youtube.upload` (un scope de YouTube, que Google trata en general como sensible) eso puede pedir la **verificación de la app** (sección 3).
- **Programar:** la API tiene `status.publishAt` (subir en privado y que YouTube lo publique a la hora). AgentSales puede usarlo o, como en las otras redes, publicar a la hora con su propio calendario.

## 2. Requisitos de cuenta y app

| Tema | Dato | Fuente |
|---|---|---|
| Cuenta | Un canal de YouTube del usuario que autoriza (la marca o el corredor). Sin canal no hay a dónde subir. | INFERENCIA |
| Proyecto | Un proyecto de Google Cloud con la **YouTube Data API v3** activada y credenciales OAuth tipo **aplicación web** (Client ID y Secret). | DOC (guía de OAuth de servidor web) |
| Pantalla de consentimiento | Se crea como *External*. Una app nueva **empieza en modo prueba** y solo la usan los usuarios de la lista de prueba. | DOC (support cloud 13461325) |
| Scopes mínimos | `https://www.googleapis.com/auth/youtube.upload` ("Manage your YouTube videos", acceso de subida sin otros permisos de la cuenta). | DOC |
| Verificación de la app | Las apps con scopes sensibles o restringidos deben pasar la verificación de OAuth. Qué etiqueta tiene `youtube.upload` (sensible o restringido) **NO VERIFICADO**: se ve con el candado en la consola al agregarlo. Búsqueda: Google llama sensibles a los scopes de YouTube en general. | DOC + SNIPPET |
| Auditoría de YouTube API Services | Distinta de la verificación de OAuth (sección 6.3). Hoy solo hace falta para **más cuota** (y, según la página de ayuda vieja, para publicar en público; ver sección 6.3). | DOC |
| Costo | La API es gratis dentro de la cuota. Nada de pago por uso. | DOC (cuota) |

## 3. Autenticación (OAuth 2.0, servidor web)

1. **Inicio:** redirigir a `https://accounts.google.com/o/oauth2/v2/auth` con `client_id`, `redirect_uri`, `response_type=code`, `scope=https://www.googleapis.com/auth/youtube.upload`, `state` y **`access_type=offline`** (sin él no hay refresh token). Para volver a recibir un refresh token en una reconexión, `prompt=consent` (INFERENCIA: la página leída dice que el refresh token solo viene en la primera autorización). DOC.
2. **Canje:** `POST https://oauth2.googleapis.com/token` con el código. El access token vive unos 60 min (valor habitual; **NO VERIFICADO** en las páginas leídas). Revocar: `POST https://oauth2.googleapis.com/revoke`. DOC.
3. **Redirect URI (DOC):** debe ser `https` (localhost es la excepción), sin IP cruda, sin fragmento, sin comodines, y coincidir **exacto** (esquema, mayúsculas y barra final) con la registrada. Para AgentSales: `https://agentsales.agentpey.com/api/oauth/youtube/callback` (propuesta, igual que las otras redes); en el Mac, `http://localhost:8787/...` (si se acepta, DOC dice que localhost está exento).
4. **Cuándo vence el refresh token (DOC, guía de OAuth):**
   - app **externa en modo Testing**: expira a los **7 días** (solo se salvan los scopes básicos de nombre, correo y perfil);
   - **6 meses sin usarlo**;
   - el usuario **revoca** el acceso;
   - **límite de 100 refresh tokens por cuenta de Google y por Client ID**: al pasarse, se invalida el más viejo en silencio;
   - un administrador de Google Workspace puede limitar la duración de la sesión.
   - Tras publicar la app (*Production*) ya no rige el límite de 7 días (INFERENCIA, es lo que dice la regla de *Testing*; confirmarlo en la prueba E1).
5. **Qué cambia al publicar la app (DOC):** hay que publicar a *Production* **antes** de pedir la verificación ("Publish App", "Prepare for Verification", "Submit for Verification"). Mientras esté sin verificar, la app con scopes sensibles muestra la pantalla de "app no verificada" y **solo 100 usuarios nuevos** en total pueden autorizarla. Para un operador y una marca propia, 100 sobra: podría quedarse sin verificar (con la pantalla de advertencia) o verificarse (sección 3.1).
6. **Desconectar revoca en Google, también en `dry-run`** (F9.8, ADR-0045 punto 7): `accounts disconnect` y el botón de Cuentas llaman a `POST https://oauth2.googleapis.com/revoke` con el refresh token antes de borrar las credenciales, sea cual sea `PUBLISH_MODE`, porque la política de YouTube API Services exige revocar de inmediato cuando el usuario revoca desde la app (§9). Revocar no publica, no cambia ni borra nada en el canal: solo quita el acceso de AgentSales. Un token que Google ya no reconoce cuenta como revocado; si Google no responde, la cuenta sigue conectada y se reintenta.
7. **Usuarios de prueba:** en *Testing* se agrega por correo cada cuenta que puede autorizar. El máximo de usuarios de prueba **NO VERIFICADO** en las páginas leídas (se suele citar 100: PISTA).

### 3.1 Verificación de la app de OAuth (si se pide)
- **Demora (DOC):** "puede tardar hasta **10 días**" para scopes sensibles; los restringidos exigen una evaluación de seguridad anual de un tercero y tardan semanas. La verificación de marca (nombre y logo) tarda unos 2 a 3 días hábiles (resultado de búsqueda).
- **Qué hay que tener (DOC):** marca publicada; **dominio verificado** en Search Console (una cuenta Owner o Editor del proyecto); política de privacidad en el mismo dominio de la página de inicio y enlazada en la pantalla de consentimiento, que diga cómo se usan, guardan y comparten los datos de Google; justificación de cada scope; **video demo** (flujo de consentimiento en inglés, nombre de la app, el Client ID en la barra de direcciones y cómo se usa el scope), subido a YouTube como *No listado*.
- AgentSales ya tiene `/legal/` con términos y privacidad en el dominio, y el dominio `agentpey.com` ya se verificó en TikTok con un TXT (la verificación de Search Console es otra y es aparte).

## 4. Operaciones

### 4.1 Publicar: `videos.insert` (subida resumible)
- **Inicio de la sesión:** `POST https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status` con el recurso `video` en el cuerpo JSON y las cabeceras `Authorization`, `Content-Type: application/json; charset=UTF-8`, `X-Upload-Content-Length` (tamaño total) y `X-Upload-Content-Type` (`video/*` o `application/octet-stream`). Responde `200` con la cabecera **`Location`**: la URL de subida. DOC.
- **Subir:** `PUT` a esa URL con los bytes. Un solo `PUT` es lo normal; el modo por trozos "se desaconseja" salvo conexiones inestables: trozos **múltiplos de 256 KB** (menos el último, que es libre; todos los demás del mismo tamaño), cada uno con `Content-Range: bytes a-b/total`. Los intermedios responden `308`; el final, `201` con el recurso `video`. DOC.
- **Reanudar:** `PUT` vacío con `Content-Length: 0` y `Content-Range: bytes */TOTAL`; la respuesta `308` trae `Range` con lo recibido; continuar desde el byte siguiente (sin solapar ni saltar). Respetar `Retry-After`. DOC.
- **Reintentos (DOC):** reanudables: corte de red, `500`, `502`, `503`, `504`, con espera exponencial (el ejemplo oficial usa hasta 10 reintentos con espera aleatoria de hasta 2^n segundos). Permanente: cualquier 4xx u otro 5xx. **`404`** en la URL de subida: la sesión caducó, hay que empezar otra desde cero (cuánto dura la URL, **NO VERIFICADO**: la guía dice solo "tiene vida finita").
- **Qué guardar:** la `Location` en el progreso de la publicación. Un corte **después** de enviar el último byte y antes de la respuesta no dice si el video quedó: consultar el estado con el `PUT` vacío antes de repetir (así evita duplicados; compatible con el `outcome_unknown` de AgentSales).

**Campos (recurso `video`, DOC):**

| Campo | Regla |
|---|---|
| `part` (parámetro) | obligatorio; poner `snippet,status` (más `processingDetails` si se quiere leer el proceso en la respuesta) |
| `snippet.title` | hasta **100 caracteres**, UTF-8 sin `<` ni `>`; vacío da `invalidTitle` |
| `snippet.description` | hasta **5000 bytes** (son bytes, no caracteres), sin `<` ni `>` |
| `snippet.tags[]` | opcional; largo total hasta **500 caracteres** (las comas cuentan; un tag con espacios cuenta con sus comillas) |
| `snippet.categoryId` | opcional en la página de referencia, pero la doc lo trata como dato esperado: listar con `videoCategories.list`; uno inválido da `invalidCategoryId`. Por ejemplo `22` (People & Blogs) es el valor de los ejemplos habituales (PISTA; **NO VERIFICADO** como obligatorio) |
| `snippet.defaultLanguage` | idioma del título y la descripción; **obligatorio** si se agregan `localizations` (`defaultLanguageNotSet`) |
| `status.privacyStatus` | `private`, `unlisted` o `public`; **si se omite, es `public`** |
| `status.publishAt` | fecha ISO 8601; solo con `privacyStatus=private` y un video nunca publicado; una fecha pasada publica al instante |
| `status.selfDeclaredMadeForKids` | la declaración "hecho para niños" (la ayuda de YouTube dice que hay que elegirla en un Short); para inmuebles y marcas, `false` (decisión del operador, sección 10) |
| `status.containsSyntheticMedia` | **existe**: declara contenido realista alterado o sintético (por ejemplo una persona que parece decir o hacer lo que no hizo, o una escena realista que no ocurrió) |
| `status.license`, `status.embeddable`, `status.publicStatsViewable` | opcionales |
| `notifySubscribers` (parámetro) | opcional, por defecto `true`; `false` evita avisar a los suscriptores |
| `status.paidProductPlacementDetails.hasPaidProductPlacement` | desde el **2026-11-16** ya **no vale `false` por defecto**: hay que mandarlo explícito (DOC, historial). Para publicidad de marca propia, la respuesta correcta la decide el operador (sección 10) |

### 4.2 Shorts
- **Qué lo hace Short (DOC, ayuda de YouTube):** un video **vertical** de hasta **3 minutos**, de resolución máxima 1080p. La página no da una proporción numérica; **cuadrado** como Short **NO VERIFICADO** (el texto habla solo de vertical).
- **API:** `videos.insert` no tiene ningún campo ni endpoint para Shorts (la página de referencia y la guía de subida no los mencionan). YouTube decide por el propio video. Si hace falta `#Shorts` en el título o la descripción: **NO VERIFICADO**; la prueba E4 lo mide.
- **Enlace final:** `https://www.youtube.com/watch?v=<id>` funciona para cualquier video; `https://www.youtube.com/shorts/<id>` es la forma de un Short (formato habitual, **NO VERIFICADO** en las páginas leídas). El `id` viene en la respuesta de `videos.insert`.
- **Miniatura de un Short (DOC, historial 2026-11-03):** `thumbnails.set` ahora la admite, pero **solo después de terminar el procesamiento** (`processingDetails.processingStatus = succeeded`); antes puede ignorarse. El recurso gana la propiedad `shortsAspectRatio`.

### 4.3 Editar, pausar y consultar estado
- **Editar** título, descripción o privacidad: `videos.update` (50 unidades; scope `youtube` o `youtube.force-ssl`, **NO VERIFICADO** si `youtube.upload` alcanza). **Para programar** a una hora, `publishAt` en `videos.update` exige mandar también `privacyStatus: private`.
- **Pausar** no existe: se cambia la privacidad a `private` (con `videos.update`, mismo punto).
- **Estado de proceso:** `videos.list` con `part=status,processingDetails` (1 unidad; scope `youtube.readonly` o amplios: **NO VERIFICADO** si `youtube.upload` alcanza para leer lo propio). La respuesta de `videos.insert` ya puede traer `status` y `processingDetails` si se piden en `part`. DOC (valores abajo).
- **Valores (DOC):** `status.uploadStatus`: `uploaded`, `processed`, `failed`, `rejected`, `deleted`. `status.failureReason` (si `failed`): `codec`, `conversion`, `emptyFile`, `invalidFile`, `tooSmall`, `uploadAborted`. `status.rejectionReason` (si `rejected`): `claim`, `copyright`, `duplicate`, `inappropriate`, `legal`, `length`, `termsOfUse`, `trademark`, `uploaderAccountClosed`, `uploaderAccountSuspended`. `processingDetails.processingStatus`: `processing`, `succeeded`, `failed`, `terminated`.

### 4.4 Miniaturas, playlists
- **`thumbnails.set` (DOC):** `POST` con `videoId`; imagen **JPEG o PNG, hasta 50 MB**; **50 unidades**; acepta el scope `youtube.upload`. Errores: `invalidImage`, `mediaBodyRequired`, `forbidden` (sin permiso para miniaturas personalizadas), `videoNotFound`, `uploadRateLimitExceeded` (429, demasiadas miniaturas del canal: reintentar más tarde). Que exija un **canal verificado**: la página de la API no lo dice; la ayuda de YouTube lo vincula a "funciones que exigen verificar el teléfono" (no se pudo leer la lista). **NO VERIFICADO**; se mide en E5. Proporción recomendada: no leída (NO VERIFICADO).
- **Playlists (opcional):** `playlistItems.insert`, **50 unidades**. Scope amplio (`youtube`), no `youtube.upload` (INFERENCIA). No se usa en la primera versión.

### 4.5 Borrar
`DELETE https://www.googleapis.com/youtube/v3/videos?id=<id>`; responde `204`. **50 unidades.** Errores: `forbidden` (403) y `videoNotFound` (404, tratar como ya borrado). **Scopes:** solo `youtube`, `youtube.force-ssl` o `youtubepartner`: **`youtube.upload` NO alcanza** (DOC). Es decir, `publications retire --delete` obligaría a pedir un scope más amplio (decisión del operador, sección 10); sin él, se borra a mano en YouTube Studio, como TikTok.

## 5. Medios

| Tema | Dato | Fuente |
|---|---|---|
| Tamaño máximo | **256 GB** o **12 horas**, lo que sea menos | DOC (`videos.insert` y ayuda de verificación) |
| Duración por defecto | **15 min** sin verificar el canal; verificado, más. Un Short (≤3 min) no se ve afectado | DOC (ayuda 71673) |
| Formato recomendado | MP4 (moov al inicio, sin edit lists), H.264 High, 4:2:0, progresivo, BT.709; audio AAC-LC 48 kHz | DOC (ayuda 1722171) |
| Otros formatos | La API acepta `video/*` y `application/octet-stream`; la lista de contenedores soportados está en otra página que **no se pudo leer** (NO VERIFICADO) | DOC |
| Proporción | 16:9 lo normal; **vertical y cuadrado** se aceptan y el reproductor se adapta | DOC |
| URL pública | **No**: se sube el archivo en el `PUT` (desde R2 en streaming, como TikTok) | DOC |
| Encaje con AgentSales | el `ig_reel` (9:16, H.264, hasta 90 s) cumple como Short; para video largo, `x_video` o un original (INFERENCIA) | INFERENCIA |

## 6. Límites y cuota

### 6.1 Cuota (DOC, `determine_quota_cost` y historial)
- **Por defecto:** **10.000 unidades por día** para todos los demás métodos, más cupos propios de **100 llamadas por día** para `videos.insert` y para `search.list`. Se reinicia a medianoche, hora del Pacífico.
- **`videos.insert`:** desde el **2026-06-01** tiene **su propio cupo**: 100 llamadas por día, cada una cuenta **1** en ese cupo y no gasta de las 10.000. Antes (hasta el 2025-12-04) costaba unas 1.600 unidades; el 2025-12-04 la doc lo bajó a unas 100. La nota que menciona "100 unidades" puede ser el valor viejo: con el cupo propio, el límite que importa son las **100 subidas al día**. NO VERIFICADO cómo lo muestra la consola de cuotas (lo mide E2).
- **`thumbnails.set` 50**, **`videos.delete` 50**, `playlistItems.insert` 50, `videos.update` 50 (regla general de "crear, actualizar y borrar: 50"), `videos.list` y `channels.list` **1**. Toda llamada cuesta al menos 1, incluso las inválidas.
- **Ejemplo diario:** 10 videos con miniatura y consulta de estado = 10 en el cupo de subida + 500 + ~10 = ~510 de 10.000.
- **Pedir más:** el **Formulario de auditoría y extensión de cuota** (`support.google.com/youtube/contact/yt_api_form`). Para pedir más cuota, "primero hay que completar una auditoría"; la consola de Google Cloud muestra el uso en la página de Cuotas.

### 6.2 Límites de YouTube (no de la API)
- Hay un tope de **subidas diarias por canal** (`uploadLimitExceeded`) que fija YouTube, sin cifra en la doc leída (NO VERIFICADO). Un canal sin verificar y nuevo puede toparse antes.

### 6.3 La auditoría de cumplimiento (el punto de la regla del 28-jul-2020)
- **La regla histórica (DOC, ayuda de YouTube 7300965, todavía publicada):** los videos subidos por servicios de API **sin verificar** (proyectos creados después del 2020-07-28) quedan **bloqueados como privados**, "no se puede apelar", y la salida es volver a subirlos por un servicio verificado o por la app o el sitio de YouTube; el servicio sin verificar puede pedir una auditoría de API.
- **El cambio (DOC, historial de cambios, entrada del 2026-11-02; también en la guía de subida y en la página de `videos.insert`):** los videos subidos con `videos.insert` desde proyectos sin verificar "**ya no están restringidos al modo privado**"; esto "revierte la política del 28 de julio de 2020"; sin `privacyStatus` el video sale **público**, aunque la configuración de la cuenta puede dejar algunas subidas en privado por defecto. La guía de subida agrega: "no necesitas una auditoría de cumplimiento para subir videos públicos o no listados" y recomienda `unlisted` o `private` para las pruebas.
- **Dudas:** (a) la entrada del 2026-11-02 aparece en el historial **fuera de orden** (antes que las del 27 de agosto), lo que pudo ser un error de ordenamiento o de transcripción; (b) la página de ayuda 7300965 no se actualizó; (c) la búsqueda web devolvió resultados que mezclan ambas versiones. Hasta que una subida real lo confirme, trátalo como **"documentado como retirado, NO VERIFICADO en la práctica"** (prueba E3). **Esto es el bloqueo principal: si E3 sale privado, el plan es la auditoría.**
- **Qué exige la auditoría (DOC, formulario):** cumplir los Términos de YouTube API Services y las Developer Policies. El formulario pide: tipo de solicitante (organización o persona, o "self"); nombre legal; sitio principal `https://`; dirección legal; descripción del trabajo con YouTube (100 a 5000 caracteres), público y modelo de ingresos; nombre del cliente de API (no puede contener "YouTube" sin permiso escrito); **URL de acceso y URL de privacidad**; **cuenta demo con acceso completo y datos de muestra** (sin datos falsos), o en su defecto un **screencast de punta a punta**; número del **proyecto de Google Cloud**; categoría de uso (por ejemplo, subida de videos o herramientas de creador); si se usa OAuth 2.0; volumen esperado de llamadas; **capturas de la política de privacidad y de la página de inicio con el enlace**, y los términos de servicio; para subida de videos, "las capturas estáticas no bastan": hace falta un **script de subida completo o un screencast de punta a punta**; y la cuota que se pide, con justificación aparte para `videos.insert`. "Los formularios incompletos causan demoras."
- **Cuánto demora:** la doc solo dice que "un miembro del equipo se pondrá en contacto lo antes posible": **NO VERIFICADO** (sin cifra oficial). Hay re-auditorías periódicas sin frecuencia publicada, y quien tenga una auditoría de los últimos 12 meses y necesite más cuota debe volver a llenar el formulario.
- **Datos que se pueden guardar:** estadísticas públicas y métricas derivadas hasta **36 meses**; el resto, 30 días (sección 9).

## 7. Errores comunes (DOC, páginas de `videos.insert`, `thumbnails.set`, `videos.delete` y guía de subida)

| Código | Detalle | Significa | ¿Reintentar? |
|---|---|---|---|
| 400 | `invalidTitle`, `invalidDescription`, `invalidTags`, `invalidCategoryId`, `invalidPublishAt`, `invalidVideoMetadata`, `defaultLanguageNotSet`, `invalidRecordingDetails`, `invalidFilename`, `mediaBodyRequired` | metadatos o cuerpo inválidos | No: corregir el contenido |
| 400 | `uploadLimitExceeded` | el canal pasó su límite de subidas | No ahora; **sí** después (hora fija desconocida) |
| 401 | token vencido o inválido | access token | Una vez, tras renovarlo; si falla, `invalid_grant`: reconectar |
| 403 | `forbidden`, `forbiddenPrivacySetting`, `forbiddenLicenseSetting` | permiso o ajuste no permitido | No |
| 403 | `quotaExceeded` (cuota diaria) | **NO VERIFICADO en las páginas leídas** (error conocido de la API; PISTA) | Sí, **al día siguiente** (se reinicia a medianoche del Pacífico) |
| 404 | `videoNotFound` | id incorrecto o ya borrado | No (en borrar, éxito) |
| 404 | en la `Location` de subida | la sesión caducó | Empezar otra subida |
| 429 | `uploadRateLimitExceeded` (miniaturas) | demasiadas miniaturas | Sí, más tarde |
| 500, 502, 503, 504 y cortes de red | transitorio | Sí, con espera exponencial |

El rechazo posterior (`uploadStatus=rejected` con su `rejectionReason`) y el fallo de procesamiento (`failed` con su `failureReason`) **no son errores HTTP**: llegan después, al leer el estado. `duplicate` y `copyright` no se reintentan; `codec`/`conversion`/`invalidFile` piden re-codificar.

## 8. Prueba de entrada (la hace el operador, a mano; ninguna es del código)

Hasta que una prueba pase y se anote aquí, YouTube no se usa en `live`. Todas con un canal **propio** de prueba y videos de prueba; subir siempre `unlisted` o `private` primero.

**Trámites previos (una vez):**
1. En console.cloud.google.com, crear un proyecto (por ejemplo "AgentSales") y activar **YouTube Data API v3**.
2. En *Google Auth Platform*: pantalla de consentimiento **Externa**, nombre de la app, correo de soporte, dominio `agentpey.com`, enlaces `https://agentsales.agentpey.com/legal/…` de privacidad y términos; agregar el scope `youtube.upload` (anotar si dice sensible o restringido); en **Usuarios de prueba**, agregar el correo del canal.
3. En *Clientes*, crear un cliente **Aplicación web** con la redirect `https://agentsales.agentpey.com/api/oauth/youtube/callback` (y la de localhost si el Mac la va a usar). Guardar Client ID y Secret en `.env`/secretos (nunca en el chat).

**Pruebas:** (E2 y E3 son la prueba de entrada que mira «Lista para publicar a diario», `ENTRY_TESTS` de core)

<!-- entry-test: E2 passed 2026-12-02 -->
<!-- entry-test: E3 passed 2026-12-02 -->

**Resultado (2026-12-02):** proyecto `agentpey-youtube` en la cuenta del operador, app «AgentPey» externa en *Testing*; Google marca `youtube.force-ssl` como **sensible** (no restringido). El canal conectado es el **personal** del operador (decisión suya: AgentPey publica ahí, sin canal de marca); la cuenta vence a los 7 días, como se esperaba en *Testing*. **E2 pasó**: el post de tarjetas 9:16 (unos segundos, `unlisted`) subió por la API y quedó en `https://www.youtube.com/shorts/<id>` (también cubre el enlace de E4 y E6). El oEmbed público del video responde 200 sin sesión (no está privado). **E3 pasó:** el operador abrió el enlace en una ventana de incógnito y el video se ve. Después, con su sí, la app pasó a *Producción* (sin verificar); el permiso dado en *Testing* conserva su vencimiento de 7 días, así que se reconecta una vez.

- **E1 (conexión y vencimiento):** conectar el canal con el OAuth (`access_type=offline`). Anotar si el canje trae `refresh_token` y `refresh_token_expires_in`. Dejarlo ocho días y ver si ya no sirve (esperado en *Testing*). Después, **publicar la app** a *Production* sin verificar y comprobar que el refresh token ya no vence a los 7 días y que Google muestra la advertencia de "app no verificada".
- **E2 (subida resumible y cuota):** subir un video vertical de 6 s con `privacyStatus: private`. Anotar la `Location`, cuánto tarda, la respuesta `201`, el cupo de subidas que muestra la consola de cuotas y el costo de la llamada.
- **E3 (LA CLAVE: ¿se bloquea como privado?):** con la app *sin verificar* y un proyecto creado después de 2020, subir un video de prueba con `privacyStatus: unlisted` y abrir su enlace **desde una ventana de incógnito** (sin sesión). Si se ve, la regla vieja está retirada. Si dice privado o llega un correo de YouTube que lo bloquea, el camino es la auditoría (sección 6.3). **Anotar con fecha exacta**: la doc cambió el 2026-11-02.
- **E4 (Short):** subir un reel de 9:16 de menos de 3 min con y sin `#Shorts` y mirar si YouTube lo trata como Short (aparece en la pestaña Shorts del canal y el enlace `/shorts/<id>` abre). Probar también uno cuadrado.
- **E5 (miniatura):** después de `processingStatus=succeeded`, `thumbnails.set` con un JPEG. Anotar si falla con `forbidden` (canal sin verificar con teléfono) y su costo.
- **E6 (estado y enlace):** leer `status.uploadStatus` y `processingDetails` con el scope elegido; anotar si `youtube.upload` solo alcanza o hace falta `youtube.readonly`. Comprobar el formato del enlace del Short.
- **E7 (borrar):** `videos.delete` del video de prueba; ver que `youtube.upload` es rechazado (esperado) y probar con el scope más amplio solo si se decide pedirlo.
- **E8 (errores):** un título vacío (esperado `invalidTitle`) y, si se puede, anotar el texto exacto de `quotaExceeded` cuando llegue.
- **E9 (cuenta de marca):** conectar un **canal de marca** (no el personal) y confirmar que el selector de canal de Google lo ofrece; las marcas de AgentSales probablemente publican en canales de marca (INFERENCIA).

## 9. Riesgos y términos de uso relevantes (YouTube API Services Developer Policies, DOC)
- **Privacidad (III.A.2):** el usuario debe aceptar la política de privacidad antes de usar el cliente; debe estar visible siempre, decir que el cliente usa **YouTube API Services**, enlazar la **Política de Privacidad de Google** (`http://www.google.com/policies/privacy`) y explicar qué datos se recogen, guardan, usan y comparten.
- **Términos de YouTube (III.A.1):** mostrar un enlace a `https://www.youtube.com/t/terms` y decir en los propios términos que el usuario acepta los de YouTube.
- **Revocar:** la política de privacidad debe decir que el usuario puede revocar el acceso en la página de seguridad de Google (la doc da `https://security.google.com/settings/security/permissions`; `myaccount.google.com/permissions` es el equivalente actual, **NO VERIFICADO** en la doc). Si el usuario revoca **desde AgentSales**, hay que revocar el token **de inmediato** y borrar sus datos autorizados en **7 días**; si lo hace desde Google, borrar en **30 días**. Hay que ofrecer un modo de pedir el borrado de datos (7 días).
- **Guardar datos (III.E.4):** lo autorizado se guarda como máximo **30 días** sin refrescarse; estadísticas públicas y derivadas, hasta 36 meses; reconfirmar la autorización cada 30 días para datos de analítica.
- **Mostrar datos (III.E.3.b):** los datos autorizados no se muestran a nadie que no sea el usuario que autorizó (o quien él apruebe). Ojo con el panel multiusuario.
- **Marca (III.F.2):** donde se muestre algo de YouTube, dejar claro que viene de YouTube y seguir las guías de marca; el nombre del cliente de la API no puede llevar "YouTube" sin permiso.
- **Contenido:** declarar `containsSyntheticMedia` cuando el video lleve contenido realista alterado o generado por IA, y el "hecho para niños" y la publicidad pagada de forma correcta es responsabilidad de quien publica. La política completa de contenido de YouTube no se leyó.
- **Riesgo operativo:** sin verificar la app, 100 usuarios nuevos como tope; con verificación de OAuth, hasta ~10 días; con auditoría, tiempo sin cifra oficial; un incumplimiento de las políticas puede suspender el proyecto (INFERENCIA).

## 10. Preguntas abiertas para el operador (decisiones)
1. ¿YouTube solo para videos propios de AgentPey y marcas (un solo canal) o también para corredores? Con más de 100 usuarios, la verificación de OAuth y probablemente la auditoría pasan de opcionales a obligatorias.
2. ¿Aceptas pedir un scope más ancho (`youtube` o `youtube.force-ssl`) para poder **borrar** y leer el estado, o prefieres el mínimo `youtube.upload` y borrar a mano en Studio?
3. Cómo declarar "hecho para niños" (propuesta: siempre `false`), `hasPaidProductPlacement` (propuesta: `false` para su propio contenido; con clientes, a revisar) y `containsSyntheticMedia` (propuesta: `true` si el video lleva imagen o voz generada por IA realista).
4. ¿Se publica `public` directo o primero `unlisted` hasta confirmar E3?
5. ¿Hace falta verificar el canal con un teléfono (miniaturas y videos largos)?

## 11. Fuentes (todas consultadas el 2026-11-30)
**Oficiales (DOC):**
- Guía de subida de videos: https://developers.google.com/youtube/v3/guides/uploading_a_video
- Protocolo de subida resumible: https://developers.google.com/youtube/v3/guides/using_resumable_upload_protocol
- `videos.insert`: https://developers.google.com/youtube/v3/docs/videos/insert
- Recurso `videos` (campos y valores): https://developers.google.com/youtube/v3/docs/videos
- `videos.delete`: https://developers.google.com/youtube/v3/docs/videos/delete
- `thumbnails.set`: https://developers.google.com/youtube/v3/docs/thumbnails/set
- Costo de cuota: https://developers.google.com/youtube/v3/determine_quota_cost
- Historial de cambios (2025-12-04, 2026-06-01, 2026-11-02, 2026-11-03, 2026-11-16): https://developers.google.com/youtube/v3/revision_history
- Auditorías y extensión de cuota: https://developers.google.com/youtube/v3/guides/quota_and_compliance_audits
- Formulario de auditoría y cuota: https://support.google.com/youtube/contact/yt_api_form
- Videos bloqueados como privados por un servicio de API sin verificar (publicada, posiblemente desactualizada): https://support.google.com/youtube/answer/7300965
- OAuth de servidor web: https://developers.google.com/youtube/v3/guides/auth/server-side-web-apps
- Vencimiento de refresh tokens: https://developers.google.com/identity/protocols/oauth2#expiration
- Scopes de YouTube: https://developers.google.com/youtube/v3/guides/authentication#scopes
- Verificación de apps (envío y modo prueba): https://support.google.com/cloud/answer/13461325
- Verificación de scopes sensibles: https://developers.google.com/identity/protocols/oauth2/production-readiness/sensitive-scope-verification
- Apps sin verificar (100 usuarios): https://support.google.com/cloud/answer/7454865
- Políticas para desarrolladores de YouTube API Services: https://developers.google.com/youtube/terms/developer-policies
- Shorts (3 minutos, vertical): https://support.google.com/youtube/answer/10059070
- Verificar el canal (15 minutos, 256 GB o 12 horas): https://support.google.com/youtube/answer/71673
- Ajustes de codificación: https://support.google.com/youtube/answer/1722171

**No leídos o con cifras no confirmadas:** la lista de formatos soportados de YouTube, la lista de funciones que exigen verificar el teléfono, el máximo de usuarios de prueba, la duración del access token y de la URL de subida, el tiempo de la auditoría, el límite diario de subidas por canal y la etiqueta (sensible o restringido) de `youtube.upload`.
