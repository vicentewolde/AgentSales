# Spec F13 · El corredor completo

- **Estado:** Borrador del 2026-12-29 (pedido del operador: «hagámoslo así y comencemos»). Etapa 1 especificada en detalle y hecha (lotes 1 y 2); etapa 2 especificada el 2026-12-30 (sección 7); etapas 3 a 5 en hoja de ruta, cada una con su spec al empezar.
- **Rama base:** `main`
- **Tag al cerrar la etapa 1:** `v1.9.0` (o el siguiente libre)
- **Referencias:** `docs/06-roadmap.md` (F13), ADR-0047 (página pública por propiedad, propuesto), F10 (leads con atribución, `docs/specs/fase-10-piloto-oficina.md`), F12-T11 (vitrina pública, `docs/specs/fase-12-registro-verificable.md`), ADR-0022 (tabla de permisos), ADR-0033 (leads y ManyChat), ADR-0049 (entrada de Instagram, propuesto)

## 0. Por qué
El 29-dic el operador revisó cuentas de Instagram que ofrecen «agentes de IA para corredores» (recepcionista de WhatsApp, agendar visitas, seguimiento, estudio de contenido, editor de video, sitio web de propiedades, CRM, precios de la competencia) y una que vende sitios 3D de terrenos. Quiere que AgentSales llegue a hacer eso, primero con sus propias propiedades (la casa de Huelquén) y después para otros corredores.

**Lo que AgentSales ya hace:** textos por red, plan de ideas, imágenes y tarjetas, reels desde fotos con música, publicar y programar en Instagram, Portal y Marketplace con aprobación, seguimiento por aviso, y leads con atribución por el webhook de ManyChat (F10 lotes 1 a 3).

**Lo que falta, en el orden decidido por el operador (2026-12-29):**

| Etapa | Qué | Depende de |
|---|---|---|
| 1 | **Página pública por propiedad:** fotos, ficha, recorrido 3D, vista aérea, ubicación aproximada y botón de WhatsApp, generada desde la propiedad | Nada nuevo de terceros |
| 2 | **Respuestas en Instagram:** comentario con palabra clave → mensaje directo con la página; respuesta a mensajes directos con lo que dice la propiedad | Permisos `instagram_business_manage_comments` e `instagram_business_manage_messages` (App Review para los webhooks); reglas de F10 (consentimiento). Detalle en la sección 7 |
| 3 | **WhatsApp:** recepcionista que responde con los datos de la propiedad, pregunta presupuesto y fecha, agenda la visita y la recuerda | API de WhatsApp Business (Cloud API), número propio, plantillas aprobadas; costo por mensaje a confirmar |
| 4 | **Interesados y seguimiento:** sobre los leads de F10: estado por propiedad, borrador de seguimiento tras la visita, recontactar antiguos | F10 (ya existe la base) |
| 5 | **Precios de la zona:** comparar con avisos parecidos y avisar si bajan | Lectura de Mercado Libre (ya conectada en F4) |

Ideas anotadas para después (sin etapa): amoblado virtual con IA sobre la foto real (exige editar una imagen, no generarla), editor de video con las grabaciones del corredor, lector de contratos de arriendo.

## 1. Objetivo (etapa 1)
Que cada propiedad pueda tener, con un clic del corredor, una página pública y bonita en `agentsales.agentpey.com/p/<nombre>` que muestre la casa mejor que un portal (fotos, ficha, recorrido 3D, vista aérea y contacto por WhatsApp), y que esa página sea el enlace de la bio y de cada post.

## 2. Alcance (etapa 1)
- La página se enciende y se apaga por propiedad; nace apagada.
- Muestra solo datos públicos: tipo, operación, precio con formato chileno, comuna y región, atributos (dormitorios, baños, superficies, estacionamientos), destacados y fotos con sus variantes. Nunca `internal_notes` ni el número de departamento; la dirección exacta solo con `show_exact_address`.
- Contacto: botón de WhatsApp del corredor (`brokers.whatsapp`) con un mensaje que nombra la propiedad.
- Extras opcionales por propiedad: enlace a un recorrido 3D externo (Matterport u otro), un video aéreo subido como medio, y una ubicación aproximada (círculo de unos 500 m, sin pin exacto, salvo `show_exact_address`).
- Al compartir el enlace en WhatsApp o Instagram se ve la foto, el título y el precio (etiquetas Open Graph servidas por la API).
- Una propiedad cerrada, archivada o en borrador muestra «Esta propiedad ya no está disponible» sin datos.

## 3. Fuera de alcance (etapa 1)
- ~~Escena 3D continua (*Gaussian splatting*) dentro de la página~~: el operador la pidió el 2026-12-30; queda en la etapa 1 como **recorrido 3D propio** (sección 4.5, ADR-0050).
- Mapa satelital dentro de la página: exige un proveedor de mapas y sus términos. Por ahora, el video aéreo que sube el operador (Google Earth Studio) y el texto de la zona.
- Formulario de contacto que guarde el lead (etapa 4; reusa `receiveLead` con consentimiento).
- Dominio propio por corredor y posicionamiento en buscadores: la página lleva `noindex` hasta que el operador diga lo contrario.
- La vitrina con búsqueda de F12-T11: la página de F13 es su primera pieza; la búsqueda queda en F12.

## 4. Diseño
### 4.1 Componentes afectados
- `packages/core`: `publicListingView` (función pura que decide qué se muestra) y el caso de uso `setListingPage` (encender, apagar, nombre y extras), con su permiso.
- `packages/db`: columnas nuevas en `listings` (migración aditiva) y lectura por nombre.
- `apps/api`: `GET /public/listings/:slug` (pública, con límite de pedidos), `PUT /listings/:id/page` (sesión) y las etiquetas Open Graph al servir `/p/:slug`.
- `apps/web`: la ruta pública `/p/:slug` (sin el marco del panel, como las páginas legales) y el bloque «Página pública» en el detalle de la propiedad.
- `apps/cli`: `listing page <id> on|off [--slug <nombre>] [--tour-url <url>] [--aerial <id_medio>] [--approx-area]`.

### 4.2 Contratos
- `GET /public/listings/:slug` → `200 { title, operation, propertyType, price: { amount, currency, formatted }, comuna, region, address|null, attributes, highlights, photos: [{ url, width, height, alt }], tourUrl|null, aerialVideoUrl|null, area: { lat, lng, radiusM }|null, whatsapp: { number, text }|null, available: boolean }`; `404` si no existe o está apagada (la misma respuesta en ambos casos). Las URLs de fotos son firmadas y vencen; la página no las guarda.
- `PUT /listings/:id/page` `{ enabled, slug?, tourUrl?, aerialMediaId?, approxArea? }` → la vista del bloque. Permiso: el de editar la propiedad. Encender exige que el corredor tenga WhatsApp o que se acepte publicar sin contacto (`allowNoContact`).
- CLI: el comando de arriba; sin `on|off` muestra el estado y el enlace.

### 4.3 Datos
Migración aditiva en `listings`: `page_enabled boolean not null default false`, `page_slug text` (único por instancia, minúsculas, letras, números y guiones, 3 a 60), `page_tour_url text`, `page_aerial_media_id uuid` (referencia a `media` de la misma propiedad), `page_area jsonb` (`{ lat, lng, radiusM }`, coordenadas redondeadas a 3 decimales). Se borran con el corredor (purga de ADR-0035).

### 4.4 Decisiones
- **D1.** La página es de la propiedad (`Listing`), no del post: tiene precio, comuna y atributos estructurados. Para el piloto, la casa de Huelquén se carga como propiedad del corredor `vicentewolde-propiedades`.
- **D2.** Nace apagada y la enciende el corredor; Claude no enciende una página pública sin instrucción del operador en el chat (es publicar).
- **D3.** La ubicación nunca es exacta salvo `show_exact_address`: centro redondeado y radio de al menos 400 m.
- **D4.** El tour 3D externo se muestra como botón que abre otra pestaña (sin iframes de terceros, que exigirían abrir la CSP).
- **D5.** El nombre se sugiere de la propiedad (`casa-huelquen-paine`) y, si choca, se le agrega un número.
- **D6.** Estructural (superficie pública nueva sin sesión): ADR-0047.

### 4.5 Recorrido 3D propio (agregado el 2026-12-30)
Pedido del operador el 30-dic, con un prototipo que ya funciona (tres escaneos de Huelquén hechos con Scaniverse en el teléfono y vistos con three.js y Spark). El recorrido externo (`page_tour_url`) sigue como alternativa.

**Qué es:** el corredor exporta desde Scaniverse un escaneo *Gaussian splat* en formato **SPZ** (gzip; al descomprimir, la cabecera de 16 bytes empieza con `NGSP`, versión y número de puntos) y lo sube como una **vista** de la propiedad («Exterior», «Living»…). Quien abre `/p/:slug` ve el botón «Recorrido 3D»; al tocarlo se carga el visor (y recién ahí las librerías y el archivo), con un botón por vista y «Volver al inicio». Todo desde el propio dominio y R2, sin servicios externos.

#### 4.5.1 Contratos
- `POST /listings/:id/tour/scenes` `{ name, size, sha256 }` (sesión, `listings.manage`) → `201 { scene, upload: { url, headers } | null }`: crea la vista **pendiente** y firma un `PUT` directo a R2 (ADR-0025) con su tamaño y su sha256 (1 hora). El mismo archivo pedido otra vez es la misma vista (`upload` nuevo si sigue pendiente; `null` si ya está lista). Errores: `TOUR_SCENE_INVALID` (nombre, tamaño o sha256), `TOUR_SCENE_TOO_LARGE` (413, más de 60 MB), `TOUR_SCENES_LIMIT` (409, más de 8 vistas).
- `POST /listings/:id/tour/scenes/:sceneId/complete` → la vista lista. La API revisa en R2 que el objeto exista con ese tamaño y lee solo su comienzo para validar la cabecera SPZ (gzip, `NGSP`, versión 1 a 3, entre 1 y 20 millones de puntos). Si no es un SPZ, borra el objeto y la vista y responde `TOUR_SCENE_FILE_INVALID` (400); si el objeto no llegó, `TOUR_SCENE_UPLOAD_MISSING` (409; se puede volver a subir).
- `GET /listings/:id/tour` → `{ scenes: [{ id, name, sortOrder, status, bytes, pointCount, startCamera, flip, url|null }] }` (la URL firmada solo en las listas, para «Elegir el inicio» en el panel).
- `PATCH /listings/:id/tour/scenes/:sceneId` `{ name?, startCamera?|null, flip? }` → la vista. `startCamera` es `{ position: [x, y, z], target: [x, y, z] }` (números finitos entre -1000 y 1000, posición distinta del objetivo).
- `PUT /listings/:id/tour/order` `{ sceneIds }` → la lista en ese orden (todas las vistas, sin repetir).
- `DELETE /listings/:id/tour/scenes/:sceneId` → `204`; borra la fila y después el objeto de R2.
- `GET /public/listings/:slug` suma `tour3d: [{ id, name, url, startCamera, flip }]` (solo las listas, en su orden, firmadas por 1 hora como las fotos; `[]` si no hay). Una propiedad no disponible no lo trae.
- **CLI:** `listing tour <id_propiedad> list`, `add <archivo.spz> --name "Exterior" [--camera x,y,z --target x,y,z] [--flip]` (revisa la cabecera antes de subir, calcula el sha256 en streaming y muestra el avance), `edit <id_vista> [--name] [--camera … --target …|--camera ninguna] [--flip|--no-flip]`, `order <id_vista…>` y `remove <id_vista>` (pregunta; `--yes`).

#### 4.5.2 Datos
Tabla nueva **`listing_tour_scenes`** (migración aditiva): `id`, `broker_id`, `listing_id`, `name` (1 a 40 caracteres), `sort_order`, `status` (`pending`, `ready`), `storage_path` (única; `brokers/{broker}/listings/{propiedad}/tour/{sha256}.spz`), `bytes`, `checksum` (sha256), `point_count` (al completar), `start_camera` (jsonb, opcional), `flip` (por defecto `false`), fechas. Única `(listing_id, checksum)`. Se borra con el corredor (purga de ADR-0035; los archivos caen con el prefijo `brokers/{id}/`).

#### 4.5.3 Decisiones
- **D18. Un medio de la propiedad en su propia tabla.** Un SPZ no es foto ni video: si entrara en `media`, la preparación (sharp y ffmpeg), los publicadores y la IA lo verían. Va en `listing_tour_scenes`, con la misma identidad (sha256 en la clave), la misma subida directa a R2 y el mismo borrado que los demás medios.
- **D19. Validar sin descargar entero.** Al completar, la API lee solo el comienzo del objeto (hasta 64 KB), lo descomprime parcialmente y valida la cabecera; el tope de 60 MB va en la firma del `PUT` (R2 rechaza otro largo) y en la tabla. La CLI y el panel revisan la cabecera antes de subir, para avisar sin gastar la subida.
- **D20. Varias vistas con nombre y orden**, hasta 8 por propiedad. La página muestra las listas, en su orden; las pendientes no salen.
- **D21. El punto inicial de la cámara es opcional** (`start_camera`). La lección del prototipo: la cámara debe partir cerca del origen del escaneo (donde estaba el teléfono); lejos se ven las manchas de lo no escaneado. Sin él, la cámara parte en el origen mirando hacia adelante. En el panel, «Elegir el inicio» abre el visor y guarda la vista actual; en la CLI, `--camera` y `--target`. `flip` da vuelta la escena (algunos exportes quedan cabeza abajo).
- **D22. Carga diferida.** El visor (three.js y Spark, unos 3,5 MB) va en un trozo aparte que se pide con `import()` solo al tocar «Recorrido 3D»; el panel y la primera pintura de la página no lo cargan. El archivo de la vista se baja con `fetch` desde la URL firmada recién entonces. Sin WebGL, la página dice que el navegador no puede mostrar 3D y no carga nada más.
- **D23. Dependencias nuevas en `apps/web`:** `three@0.180.0` (motor 3D y controles de órbita), `@sparkjsdev/spark@2.4.0` (el visor de *Gaussian splats* que lee SPZ, MIT, de World Labs) y `@types/three` (solo desarrollo). Spark compila WebAssembly y usa un *worker* desde un `blob:`, así que la CSP del panel suma `'wasm-unsafe-eval'` en `script-src` y `worker-src 'self' blob:` (ADR-0050).
- **D24. La bajada es directa de R2**, como las fotos y el video aéreo (sin pasar por el servidor del Dell). Como `fetch` lee el archivo, la regla de CORS del bucket de producción debe aceptar también `GET` desde el dominio del panel (paso del operador; `pnpm storage:check` lo avisa).

## 5. Tareas (etapa 1)

| Id | Qué | Lote |
|---|---|---|
| F13-T01 | Core: `publicListingView` (qué se muestra según estado y `show_exact_address`, precio con formato chileno, área redondeada) y `setListingPage` (validar nombre, extras y permiso) | 1 ✅ |
| F13-T02 | Base: columnas de la página (migración aditiva), lectura por nombre y purga con el corredor | 1 ✅ |
| F13-T03 | API: `GET /public/listings/:slug` en la tabla de permisos como pública, con límite de pedidos; `PUT /listings/:id/page`; Open Graph en `/p/:slug` | 1 ✅ |
| F13-T04 | Web: la página pública `/p/:slug` (diseño del prototipo de Huelquén, móvil primero, galería, botón de WhatsApp, recorrido 3D, video aéreo) | 2 ✅ |
| F13-T05 | Panel y CLI: bloque «Página pública» en la propiedad (encender, nombre, extras, copiar enlace) y `listing page` | 2 ✅ |
| F13-T06 | Piloto: cargar la casa de Huelquén como propiedad, encender su página con instrucción del operador y ponerla en la bio | 3 (operador) |
| F13-T18 | Recorrido 3D, core y base: `parseSpzHeader`, validación de nombre, tamaño y cámara, casos de uso (`requestTourSceneUpload`, `completeTourScene`, `listTourScenes`, `updateTourScene`, `orderTourScenes`, `removeTourScene`) y `tour3d` en `getPublicListing`; tabla `listing_tour_scenes`, repositorio y purga (sección 4.5) | 4 ✅ |
| F13-T19 | Recorrido 3D, API: rutas de la sección 4.5.1 en `ROUTE_ACCESS`, lectura del comienzo del objeto con gunzip parcial, `tour3d` en la ruta pública y la CSP con `'wasm-unsafe-eval'` y `worker-src blob:`; `storage:check` avisa si el CORS no acepta `GET` | 4 ✅ |
| F13-T20 | Recorrido 3D, web: botón «Recorrido 3D» en `/p/:slug` con el visor en carga diferida (vistas, «Volver al inicio», sin WebGL); en el bloque «Página pública», subir el `.spz` (sha256 y avance), renombrar, ordenar, dar vuelta, quitar y «Elegir el inicio» | 4 ✅ |
| F13-T21 | Recorrido 3D, CLI y docs: `listing tour` (list, add, edit, order y remove); `CLAUDE.md`, `docs/02-modelo-datos.md`, `docs/08-guia-operador.md`, `docs/01-arquitectura.md` y la nota del CORS en `docs/10-despliegue.md` | 4 ✅ |

### Hecho cuando (etapa 1)
- [ ] Una propiedad con la página apagada responde 404 en `/public/listings/:slug`, igual que un nombre que no existe.
- [ ] La respuesta nunca trae `internal_notes`, `unit_number` ni la dirección sin `show_exact_address` (pruebas del caso de uso y de la ruta).
- [ ] Una propiedad cerrada o archivada responde `available: false` y sin datos.
- [ ] El enlace compartido muestra foto, título y precio (prueba de las etiquetas Open Graph).
- [ ] La página se ve bien a 400 px y en escritorio, en claro y oscuro.
- [ ] Recorrido 3D: un archivo que no es SPZ (o pasa de 60 MB) se rechaza antes de quedar en la página; la página pública trae solo las vistas listas, firmadas; el visor no se carga hasta tocar «Recorrido 3D» (el trozo del visor no está en el del panel) y sin WebGL se explica (pruebas de core, de la ruta y del panel).
- [ ] `pnpm check` en verde; nada llama a servicios externos en las pruebas.

## 6. Dependencias y bloqueos del operador
- El WhatsApp del corredor `vicentewolde-propiedades` en su perfil (hoy falta).
- El material de Huelquén: videos, el enlace de Matterport (o los escaneos `.spz` de Scaniverse para el recorrido propio) y el video aéreo.
- Para el recorrido 3D propio: agregar `GET` a la regla de CORS del bucket de producción (D24).
- Decidir si la página se muestra con el dominio `agentsales.agentpey.com` o con uno propio más adelante.

## 7. Etapa 2 · Respuestas en Instagram

- **Estado:** aprobado el 2026-12-30 (el operador respondió P1 a P7, §7.8). Investigación en `docs/integraciones/instagram-mensajes.md`; decisión estructural en ADR-0049 (aceptado).
- **Tag al cerrar:** el siguiente libre después del de la etapa 1.

### 7.1 Objetivo
Que el corredor publique un post o reel con «comenta CASA y te mando el recorrido» y que, cuando alguien comenta esa palabra, el sistema le mande solo un mensaje privado con el enlace a la página pública de la propiedad (`/p/:slug`) y anote a esa persona como interesada. Si después la persona pregunta por mensaje directo el precio, los dormitorios o si sigue disponible, el sistema responde con lo que dice la propiedad, sin inventar, y lo que no sabe se lo pasa a Vicente.

### 7.2 Alcance
- **Palabra clave por propiedad:** el corredor asocia una palabra (CASA, HUELQUEN) a una propiedad con la página encendida, para todos sus posts o para uno solo. Nace apagada.
- **Comentario → respuesta privada:** un comentario que contiene la palabra (sin importar mayúsculas ni tildes) recibe **una** respuesta privada de Instagram con el enlace a `/p/:slug`. Una vez por persona y palabra cada 30 días; nunca a la propia cuenta; nunca después de 7 días del comentario (regla de Meta).
- **Interesado:** cada persona que recibe la respuesta queda como lead de F10 con `source = instagram`, su IGSID como id externo, su nombre de usuario cifrado y la propiedad (D11).
- **Preguntas por mensaje directo:** dentro de la ventana de 24 h que abre la persona, el sistema responde preguntas de una lista cerrada (precio, dormitorios, baños, superficie, estacionamientos, comuna, disponibilidad, enlace de la página) con los datos públicos de la propiedad (los de `publicListingView`). Hasta 3 respuestas automáticas por conversación al día.
- **Pasar a Vicente:** lo que no está en la lista o no tiene dato (visitas, negociar, rebajas, financiamiento, cualquier otra cosa) recibe una sola vez «Le paso tu pregunta a <nombre del corredor>, te responde pronto» y la conversación queda **para el corredor**: el sistema se calla en esa conversación hasta que el corredor la devuelva o pasen 7 días. También se calla si el corredor escribe a mano desde Instagram.
- **Seguridad de siempre:** el modo de cada mensaje sale de `effectivePublishMode` (ADR-0036): con el servidor en `dry-run` o la marca apagada, el mensaje queda **simulado** (se anota lo que se habría mandado, sin llamar a Meta). Además, las respuestas se encienden por cuenta (tercera llave, D9). Tope diario por cuenta y registro de cada mensaje recibido y enviado.
- **Dos entradas, una lógica:** los avisos de Meta (webhook firmado) y, mientras no haya webhooks, la consulta periódica de comentarios y conversaciones (D8). Los dos terminan en el mismo caso de uso.

### 7.3 Fuera de alcance (etapa 2)
- Respuestas públicas al comentario («¡te mandé un DM!»): más riesgo de parecer spam; queda como opción después (pregunta abierta P6).
- Agendar visitas por mensaje (etapa 3, con WhatsApp) y seguimiento de interesados (etapa 4).
- Responder con texto libre de la IA: la IA solo **clasifica** la pregunta; la respuesta la arma una plantilla con los datos (D12).
- La etiqueta *Human Agent* (7 días) y una bandeja de mensajes dentro del panel: el corredor contesta desde la app de Instagram.
- Historias, Live, anuncios «clic a Direct», respuestas rápidas y botones.
- Marcas en Instagram «a mano» (ADR-0041) y cuentas de clientes (`operator_owned = false`): no pueden encender las respuestas hasta que haya App Review y un ADR de clientes.
- Convivir con ManyChat en la misma cuenta (NO VERIFICADO, ADR-0033): la cuenta piloto no lo usa.

### 7.4 Diseño
#### 7.4.1 Componentes afectados
- `packages/core`: `normalizeKeyword` y `commentMatches` (puras), `decideCommentReply` (decide responder, saltar y por qué), `classifyDmQuestion` (puerto de IA con salida cerrada), `answerFromListing` (plantillas con los datos de `publicListingView`), `handleInstagramEvent` (el caso de uso que recibe un comentario o un mensaje ya normalizado), `setKeywordTrigger`, `setAccountReplies`, `returnConversation`; permisos nuevos en la tabla de core.
- `packages/db`: tablas nuevas (7.4.3), repositorios y purga con el corredor (ADR-0035).
- `packages/publishers` (o un paquete hermano, a decidir en T10 sin dependencia nueva): adaptador `InstagramMessaging` detrás de un puerto de core: `privateReply(commentId, text)`, `sendMessage(igsid, text)`, `listRecentComments(mediaId, since)`, `listConversations(since)`, `subscribeAccount(fields)`. Pruebas con msw.
- `packages/llm`: el prompt corto de clasificación (`DM_INTENT_PROMPT_VERSION`), con el proveedor `fake` para pruebas y evaluaciones.
- `apps/api`: `GET /webhooks/instagram` (verificación) y `POST /webhooks/instagram` (avisos), públicas en `ROUTE_ACCESS`; rutas con sesión para palabras clave, mensajes y conversaciones.
- `apps/worker`: jobs `ig.event` (procesa un aviso guardado) y `ig.poll` (consulta de respaldo, cada 2 minutos, solo cuentas con respuestas encendidas).
- `apps/cli` y `apps/web`: comandos, bloque en la propiedad, lista de mensajes y la clase «Mensajes para ti» en la agenda.

#### 7.4.2 Contratos
- `GET /webhooks/instagram?hub.mode=subscribe&hub.verify_token=…&hub.challenge=…` → `200` con el `challenge` en texto si el token coincide con `INSTAGRAM_WEBHOOK_VERIFY_TOKEN`; si no, `403`.
- `POST /webhooks/instagram` (cuerpo crudo, hasta 1 MB) → verifica `X-Hub-Signature-256` con HMAC-SHA256 y comparación de tiempo constante; firma mala o ausente, `401` sin leer nada. Con firma buena responde **`200` siempre** (también con una cuenta desconocida, que se descarta), guarda cada comentario o mensaje como evento entrante (idempotente por su id de Meta) y encola `ig.event`. Nunca llama a Meta ni a la IA dentro del pedido. Límite de pedidos propio, aparte del de las páginas públicas.
- `PUT /listings/:id/instagram-keyword` `{ keyword, accountId, mediaExternalId?|null, replyText?, enabled }` → la palabra con su vista previa del mensaje. Permiso `listings.manage`. Exige que la propiedad tenga la página encendida para encender la palabra (`LISTING_PAGE_REQUIRED`); una palabra ya usada en la misma cuenta y el mismo alcance da `IG_KEYWORD_TAKEN`.
- `GET /listings/:id/instagram-keyword` → la palabra, su estado y los conteos (respondidos, saltados, simulados).
- `PUT /accounts/:id/replies` `{ enabled, dailyCap? }` → solo el administrador; encender exige una cuenta de Instagram en modo API, de un corredor propio, con los permisos nuevos en el token (`IG_SCOPE_MISSING` si no).
- `GET /brokers/:id/instagram/messages?day=AAAA-MM-DD&status=` y `GET /brokers/:id/instagram/conversations?state=human` (sesión, alcance de ADR-0022): el registro y las conversaciones que esperan al corredor. Sin el texto entrante en la lista; el detalle lo muestra descifrado solo a quien tiene el permiso.
- `POST /instagram/conversations/:id/return` → la conversación vuelve a respuestas automáticas.
- `POST /brokers/:id/instagram/simulate` `{ kind: comment|dm, text, mediaExternalId? }` → solo con la marca en simulación (si está en vivo, `PUBLISH_MODE_MISMATCH`): inyecta un evento inventado y recorre el flujo completo, para probar y para la demo.
- **CLI:** `listing keyword <id_propiedad> <PALABRA>|ninguna [--account <id>] [--media <id|permalink>] [--text-file <archivo>] [--on|--off]`; `accounts replies <id> on|off [--cap N]` (administrador; pregunta siempre); `ig messages [--broker] [--day] [--json]`; `ig conversations [--broker]` y `ig return <id_conversación>`; `ig simulate --broker <slug> comment|dm "<texto>"`; `accounts connect instagram --broker <slug> --respuestas` (pide los permisos nuevos).

#### 7.4.3 Datos (migración aditiva)
- **`ig_keyword_triggers`:** `id`, `broker_id`, `account_id` (la cuenta de Instagram), `listing_id`, `keyword` (normalizada: minúsculas, sin tildes, 2 a 30 letras o números, una palabra), `media_external_id` (null = todos los posts de la cuenta), `reply_text` (plantilla con `{titulo}` y `{enlace}`, hasta 600 caracteres para quedar bajo los 1000 bytes; null = la de por defecto), `enabled` (por defecto `false`), fechas. Único `(account_id, keyword, coalesce(media_external_id, ''))`.
- **`ig_conversations`:** `id`, `broker_id`, `account_id`, `igsid_hash` (sha256 con una sal del servidor, para buscar sin guardar el id en claro), `igsid_encrypted` y `username_encrypted` (cifrados como los leads, con el id de la fila como dato asociado), `lead_id`, `listing_id` (la propiedad de la que se está hablando), `state` (`auto`, `human`), `human_since`, `last_inbound_at` (para la ventana de 24 h), `auto_replies_today`, fechas. Único `(account_id, igsid_hash)`.
- **`ig_messages`:** el registro. `id`, `broker_id`, `account_id`, `conversation_id`, `direction` (`in`, `out`), `kind` (`comment`, `dm`, `private_reply`, `dm_reply`, `handoff`), `external_id` (id del comentario o `mid` de Meta; único por cuenta y dirección, para no procesar dos veces un aviso repetido o uno que llega por webhook y por consulta), `trigger_id`, `listing_id`, `intent` (la clase de la pregunta), `text_in_encrypted` (lo que escribió la persona, cifrado; se borra a los 90 días), `text_out` (lo que mandó o habría mandado el sistema: no es dato personal), `mode` (`dry_run`, `live`), `status` (`received`, `processed`, `simulated`, `sent`, `skipped`, `failed`, `outcome_unknown`), `skip_reason` (`cap`, `duplicate`, `window_expired`, `comment_too_old`, `page_off`, `trigger_off`, `own_account`, `human_conversation`, `replies_off`), `error_code`, `llm_usage`, fechas.
- **`platform_accounts`:** `replies_enabled boolean not null default false` y `replies_daily_cap int not null default 30` (1 a 200). Los permisos del token ya se guardan al conectar (se leen de ahí).
- **`leads`:** sin columnas nuevas; `source = 'instagram'` y el contacto puede ser el nombre de usuario (cambio de regla en core, D11).
- Todo se borra con el corredor; quitar la app o borrar los datos (ADR-0027) también borra las conversaciones y el texto entrante de esa cuenta.

#### 7.4.4 Decisiones
- **D7. Instagram Login y la misma app.** Las respuestas usan la app AgentPey y el token de la cuenta ya conectada, con dos permisos más: `instagram_business_manage_comments` (respuesta privada) e `instagram_business_manage_messages` (mensajes y conversaciones). Se piden solo al conectar con `--respuestas` (o la casilla del panel), para no cambiar la conexión de las marcas que no las usan. Con Facebook Login la mensajería de Instagram no está soportada.
- **D8. Dos entradas, una lógica.** El destino es el webhook (segundos de demora), pero la doc dice que exige la app en Live y acceso avanzado, es decir, App Review. Mientras tanto, el worker **consulta** cada 2 minutos los comentarios de los posts con palabra activa (de los últimos 7 días) y las conversaciones de las cuentas con respuestas encendidas, con acceso estándar. Los dos caminos guardan el mismo evento entrante (idempotente por el id de Meta) y llaman a `handleInstagramEvent`. Cuando los webhooks funcionen, la consulta queda como red de seguridad cada 15 minutos.
- **D9. Tres llaves y la prueba de entrada.** Un mensaje sale de verdad solo con el servidor en `live`, la marca encendida (`live_enabled`, corredor propio) **y** `replies_enabled` en la cuenta. Con cualquiera apagada queda `simulated` con su texto. Además, como S1 a S6, las respuestas en vivo esperan las pruebas R1 y R2 del operador (`instagram-mensajes.md` §8). Claude no enciende ninguna llave ni corre R0 a R3.
- **D10. Tope y no insistir.** Por cuenta, como máximo `replies_daily_cap` mensajes automáticos al día de Chile (por defecto 30, muy bajo los 750 por hora de Meta); al llegar, lo demás queda `skipped: cap` y la agenda lo avisa. Por persona: una respuesta privada por palabra cada 30 días y 3 respuestas automáticas por conversación al día. Nada se reintenta solo si pudo haber salido (`sendOnce`, resultado dudoso como en las publicaciones).
- **D11. El interesado es un lead de F10.** Quien recibe la respuesta privada queda como lead (`source = instagram`, id externo = IGSID, nombre = su usuario, la propiedad de la palabra). Cambia una regla de F10: para `source = instagram`, el contacto puede ser el usuario de Instagram (sin teléfono ni correo), y el consentimiento se anota como `{ basis: 'request', text: 'Comentó <PALABRA> para recibir información', at }`: la persona pidió la información; **no** es permiso para mandarle novedades. La etapa 4 tendrá que pedir ese permiso antes de recontactar. Lo revisa el abogado junto con el aviso de privacidad (pregunta P3).
- **D12. La IA clasifica; la plantilla responde.** Para un mensaje directo, la IA (el proveedor del corredor, con su tope de gasto) solo elige una clase de una lista cerrada (`price`, `bedrooms`, `bathrooms`, `area`, `parking`, `location`, `availability`, `link`, `greeting`, `other`) y el idioma. La respuesta la arma `answerFromListing` con los datos de `publicListingView` (los mismos de la página pública: nunca `internal_notes`, número de departamento ni dirección sin `show_exact_address`; la disponibilidad es el estado de la propiedad, no el campo `disponibilidad`). Si la clase es `other` o falta el dato, se pasa al corredor. Así no hay datos inventados por construcción. Si la IA falla o se acabó el tope, también se pasa al corredor.
- **D13. De qué propiedad se habla.** La conversación toma la propiedad de la respuesta privada que la abrió; si la persona escribe primero, la de una palabra clave o un `/p/<nombre>` dentro del mensaje. Sin propiedad, se pasa al corredor (con una sola propiedad con página encendida en la cuenta, se usa esa).
- **D14. El corredor manda.** Un mensaje escrito a mano desde Instagram en esa conversación (eco que no está en el registro) la pasa a `human` y el sistema se calla 7 días o hasta `ig return`. El aviso de «te paso con…» se manda una sola vez por conversación.
- **D15. Se dice que es automático.** La primera respuesta automática de cada conversación termina con «(respuesta automática)». Meta lo recomienda y en Chile no hay regla clara (pregunta P4).
- **D16. El webhook guarda y encola.** La API solo verifica la firma, guarda y encola (como ADR-0033 punto 4); nunca llama a Meta ni a la IA en el pedido, y responde 200 a todo aviso bien firmado para que Meta no reintente 36 horas. Estructural (otra superficie pública que escribe en la base): ADR-0049.
- **D17. Textos por defecto (español).** Respuesta privada: «¡Hola! Aquí está el recorrido de {titulo}: {enlace} Si tienes preguntas, escríbeme por aquí. (respuesta automática)». Pasar al corredor: «Gracias por escribir. Le paso tu pregunta a {corredor} y te responde pronto.». Precio y demás: una frase con el dato y el enlace. Revisión con `docs/04-formato-publicaciones.md` (precio con formato chileno, sin requisitos discriminatorios).

### 7.5 Tareas (etapa 2)

| Id | Qué | Lote |
|---|---|---|
| F13-T07 | Core: `normalizeKeyword`, `commentMatches`, `decideCommentReply` (página encendida, palabra activa, 7 días, una vez por persona y palabra en 30 días, propia cuenta, tope, modo con las tres llaves) y `setKeywordTrigger` con su permiso | 1 ✅ |
| F13-T08 | Core: `classifyDmQuestion` (puerto de IA, salida validada con zod, tope de gasto), `answerFromListing` (plantillas sobre `publicListingView`), pasar al corredor, eco a mano y `handleInstagramEvent`; regla nueva de `receiveLead` para `source = instagram` (D11) | 1 ✅ |
| F13-T09 | Base: `ig_keyword_triggers`, `ig_conversations`, `ig_messages` y las columnas de `platform_accounts` (migración aditiva), repositorios con cifrado y hash del IGSID, borrado del texto entrante a los 90 días, purga con el corredor y con el borrado de datos de Meta | 1 ✅ |
| F13-T10 | Adaptador `InstagramMessaging` (respuesta privada, mensaje, leer comentarios y conversaciones, suscribir la cuenta) con msw; conectar con `--respuestas` pide los dos permisos y guarda los concedidos | 2 ✅ |
| F13-T11 | API: `GET` y `POST /webhooks/instagram` (verificación, firma sobre el cuerpo crudo, 200 rápido, eventos idempotentes, límite propio), públicas en `ROUTE_ACCESS`; rutas de palabra, respuestas de la cuenta, mensajes, conversaciones, devolver y simular | 2 ✅ |
| F13-T12 | Worker: `ig.event` (procesa, manda con `sendOnce`, anota el registro y el gasto de IA) e `ig.poll` (consulta de respaldo cada 2 minutos, solo cuentas encendidas); los dos llegan al mismo caso de uso | 2 ✅ |
| F13-T13 | CLI y panel: `listing keyword`, `accounts replies`, `ig messages|conversations|return|simulate`; bloque «Respuestas en Instagram» en la propiedad (palabra, texto, vista previa, conteos), lista de mensajes por día y la clase «Mensajes para ti» en la agenda y en «Hoy» | 3 ✅ |
| F13-T14 | Docs: `docs/03-plataformas.md`, `docs/08-guia-operador.md` (encender, simular y probar), `docs/11-app-review-meta.md` (textos y guion de video de los dos permisos nuevos), borrador de la página de privacidad (mensajes y comentarios) para el OK del operador | 3 ✅ |
| F13-T15 | Operador: agregar los dos permisos al caso de uso de la app, configurar el webhook (URL y token), reconectar la cuenta con `--respuestas`, suscribirla y hacer R0 a R3 (`instagram-mensajes.md` §8) | 4 (operador) |
| F13-T16 | Operador: enviar el App Review con `manage_comments` y `manage_messages` (junto con `basic` y `content_publish` si sigue pendiente) y, aprobado, publicar la app (Live) | 4 (operador) |
| F13-T17 | Piloto: la palabra de la casa de Huelquén en un reel, en vivo con instrucción del operador en el chat | 4 (operador) |

### Hecho cuando (etapa 2)
- [ ] Un comentario con la palabra (con tildes o mayúsculas distintas) produce **una** respuesta privada con el enlace a `/p/:slug`; el mismo comentario repetido (webhook dos veces, o webhook y consulta) no produce otra.
- [ ] Con el servidor en `dry-run`, la marca apagada o las respuestas de la cuenta apagadas, el mensaje queda `simulated` con su texto y ninguna prueba llama a Meta (msw, prueba del worker).
- [ ] Al llegar al tope diario, lo demás queda `skipped: cap`; un comentario de más de 7 días, de la propia cuenta o con la página apagada queda saltado con su motivo.
- [ ] Quien recibe la respuesta queda como lead `instagram` de la propiedad, con el usuario cifrado; en la base no hay usuario, IGSID ni texto entrante legibles.
- [ ] Una pregunta de precio, dormitorios o disponibilidad recibe la respuesta con los datos públicos; una que no está en la lista, o sin dato, pasa al corredor con un solo aviso y el sistema se calla en esa conversación; un mensaje a mano del corredor también la calla.
- [ ] Una prueba muestra que la respuesta nunca trae `internal_notes`, el número de departamento ni la dirección sin `show_exact_address`, aunque la IA devuelva otra cosa.
- [ ] El webhook rechaza una firma mala (401) sin guardar nada, responde 200 a una cuenta desconocida y la verificación `GET` solo devuelve el `challenge` con el token correcto.
- [ ] `ig simulate` recorre el flujo completo en simulación (para la demo).
- [ ] `pnpm check` en verde.

### 7.6 Dependencias y bloqueos del operador
- **Meta (T15 y T16):** agregar los permisos, el webhook y el App Review. Sin App Review, la etapa funciona por consulta con la cuenta propia (D8), si R1 y R2 confirman que la respuesta privada y el mensaje salen en modo desarrollo.
- La cuenta de Instagram del piloto **pública y profesional**, conectada por la API (no «a mano») al corredor de las propiedades.
- La página pública de Huelquén encendida (T06).
- Las variables `INSTAGRAM_WEBHOOK_VERIFY_TOKEN` y, si R0 dice que firma el secreto de Meta y no el de Instagram, `META_APP_SECRET` en el servidor (las pone el operador; Claude no lee `.env`).

### 7.7 Preguntas abiertas para el operador
- **P1.** ¿Partimos con la consulta cada 2 minutos y la cuenta propia mientras se tramita el App Review (recomendado), o esperamos los webhooks?
- **P2.** ¿Qué cuenta responde: `@vicentewoldec` u otra solo para propiedades? ¿Con qué nombre firma «te paso con…»?
- **P3.** ¿Guardamos como interesado a quien solo comentó (sin teléfono ni correo) con la base «pidió información» (D11)? Lo revisa el abogado con el aviso de privacidad.
- **P4.** ¿Se dice «(respuesta automática)» en la primera respuesta (D15)?
- **P5.** ¿Tope de 30 mensajes automáticos al día por cuenta, o otro número?
- **P6.** ¿Además de la respuesta privada, una respuesta pública corta al comentario («¡te escribí por interno!»)? Fuera de alcance por ahora.
- **P7.** Cuando algo pasa al corredor, ¿basta con la agenda y «Hoy», o quieres un aviso al teléfono (exige elegir un servicio de correo o mensajería: F10-T06b)?

### 7.8 Decisiones del operador (2026-12-30)
- **D25 (P1).** Se parte con la **consulta cada 2 minutos** con la cuenta propia, sin esperar el App Review; el webhook firmado queda listo para cuando Meta apruebe.
- **D26 (P2).** Responde la cuenta de Instagram de la marca `vicentewolde-propiedades` (**@vicentewolde.propiedades**), y «te paso con…» firma **«Vicente»** (`replies_signature` de la cuenta; sin firma, el nombre del corredor).
- **D27 (P3).** Sí se anota como interesado a quien solo comentó (base «pidió información», sin teléfono ni correo), pero como cambia una regla de F10 queda detrás de un **ajuste por cuenta apagado por defecto** (`replies_leads_enabled`, `accounts replies <id> --leads on`). Antes de encenderlo: **revisión del abogado** (tarea pendiente en `docs/ESTADO.md`). Solo se anota si la respuesta salió de verdad (no en simulación).
- **D28 (P4).** La primera respuesta automática de cada conversación dice «(respuesta automática)».
- **D29 (P5).** Tope de **30** mensajes automáticos al día por cuenta (por defecto; de 1 a 200).
- **D30 (P6).** No se responde en público al comentario.
- **D31 (P7).** Basta con la agenda (`cli agenda` y el panel); el aviso al teléfono queda fuera de alcance.

## 8. Cambios
- 2026-12-29: borrador inicial. Prototipo a mano de la página de Huelquén publicado como artifact privado para validar el diseño.
- 2026-12-29: lote 1 (T01 a T03) hecho. Decisiones tomadas al implementar (la opción que expone menos datos):
  - **Pausada también es «no disponible»**, además de borrador, cerrada y archivada: una propiedad pausada no se está ofreciendo.
  - **Atributos de una lista cerrada** (`PUBLIC_ATTRIBUTES` en core): dormitorios, baños, superficies, estacionamientos, bodegas, gastos comunes, año de construcción, orientación, amoblado, acepta mascotas y amenities, ya formateados como texto. Nunca salen `sector_referencia`, `piso` (junto al número de departamento), `requisitos_arriendo`, `disponibilidad`, enlaces ni un campo propio del corredor.
  - **Fotos:** solo la variante `pi_4x3` (1600×1200, la de Portal), la portada primero y hasta 40; nunca el original (puede traer datos del archivo o ser HEIC). Firmadas por 1 hora en la API y por 24 horas la de las etiquetas Open Graph (WhatsApp e Instagram la leen al compartir).
  - **Video aéreo:** se firma el original que elige el corredor (un video de la misma propiedad), porque los videos de una propiedad no tienen otra variante horizontal (el reel es 9:16). Si viene de un teléfono puede traer la ubicación en sus metadatos: conviene exportarlo desde Google Earth Studio.
  - **Ubicación:** `approxArea` en la API es `{ lat, lng, radiusM? }` (radio por defecto 500 m, de 100 a 5.000); se guarda con 3 decimales y, sin `show_exact_address`, se muestra con al menos 400 m. No hay geocodificación (sería un servicio externo): las coordenadas las pone el corredor, así que la CLI de T05 necesita `--approx-area <lat,lng[,radio]>` en vez de un indicador sin valor. **Pregunta para el operador:** con el centro a 3 decimales (unos 110 m) sobre la casa, el círculo igual la deja cerca del centro; conviene poner como centro un punto del sector y no la casa.
  - **WhatsApp:** el número del botón son los dígitos de `brokers.whatsapp` (con 56 delante si es un celular de 9 dígitos); si no parece un número (8 a 15 dígitos), la página va sin botón y encender pide `allowNoContact`. El mensaje es «Hola, me interesa la propiedad «<título>» (ref. <nombre>).».
  - **Nombre:** sin guiones al principio, al final ni dobles (además de 3 a 60, minúsculas y números); lo valida core y un `CHECK` en la base. Un nombre inválido en la ruta pública también es 404, como uno que no existe.
  - **Columnas aparte de la entidad:** las `page_*` se leen con `ListingPageRepository` (puerto nuevo), no en `Listing`, para no cambiar lo que va al panel, la CLI y la IA. La página del bloque del panel (T05) necesitará leerla (`GET /listings/:id/page` o sumarla al detalle).
  - **`/p/:slug`** responde 200 con el panel en los dos casos (con o sin página) y siempre `noindex`; las etiquetas Open Graph solo si existe y está encendida. Comparte el límite de 60 pedidos por minuto por IP con `/api/public/*`. Si la lectura falla, el HTML sale sin etiquetas.
- 2026-12-29: lote 2 (T04 y T05) hecho. Decisiones tomadas al implementar (la opción que expone menos datos):
  - **`GET /listings/:id/page`** (sesión, `getListingPage` en core, permiso `listings.manage` y lo ajeno 404) da el estado al panel y a la CLI. `PUT` responde lo mismo (se amplió el contrato del lote 1, solo campos nuevos): la página, `path`, `url` (el enlace completo: el origen del panel, el primero de `allowedOrigins`, más la ruta; en el servidor, el de `PUBLIC_URL`), `hasContact` y `suggestedSlug` (el nombre que tomaría al encenderla, o `null` si ya tiene).
  - **`allowNoContact` solo al encender** (de apagada a encendida): una página ya encendida sin WhatsApp se ajusta (nombre, extras) sin volver a pedirlo; el corredor ya lo aceptó al encenderla.
  - **Panel:** encender pide confirmar en el mismo bloque (con la casilla «sin botón de contacto» si la marca no tiene WhatsApp) y manda solo `enabled`; el nombre y los extras se guardan aparte con su botón, encendida o no. Apagar no pide confirmación (deja de mostrar). Copiar el enlace avisa si el portapapeles lo rechaza.
  - **CLI:** `listing page <propiedad> on` pregunta antes de encender (`--yes` no pregunta), como los demás cambios que publican; con opciones y sin `on|off` guarda sin encender ni apagar; `ninguno`/`ninguna` quita el recorrido, el video aéreo o la zona.
  - **Página `/p/:slug`:** ruta fuera del marco del panel (como entrar e invitación), sin sesión: solo pide `GET /public/listings/:slug`. Estilos en `public-listing.css` (la CSP no deja estilos en línea) con la paleta de campo del prototipo y las fuentes del panel (Fraunces y DM Sans), claro y oscuro según el sistema (sin botón para cambiarlo) y sin animaciones con `prefers-reduced-motion`. La fila de la ficha toma hasta 4 de dormitorios, baños, superficies y estacionamientos; el resto va en «Detalles». El visor de fotos es un diálogo modal propio (teclado ← → Esc, anterior y siguiente, el foco queda dentro y vuelve a la miniatura de la foto que se estaba viendo).
  - **Ubicación en la página:** sin mapa (ningún proveedor); dice «Ubicación aproximada: comuna, región», el radio si hay zona y que la dirección exacta se entrega al coordinar la visita. Las coordenadas no se muestran (la dirección, solo con `show_exact_address`). **Pregunta para el operador:** la API pública igual entrega el centro redondeado de la zona (contrato del lote 1); si la página no lo usa, se puede quitar de la respuesta hasta que haya un mapa.
  - **«Ya no está disponible»** no dice por qué (pausada, vendida o retirada): «Gracias por tu interés». Una página apagada, inexistente o con un nombre inválido dice «Esta página no existe» y no se reintenta.
  - **Pendiente de mirar a ojo (el operador):** la página a 400 px y en escritorio, en claro y oscuro (criterio de «Hecho cuando»); en este equipo no hay Chromium de Playwright para capturas.
- 2026-12-30: etapa 2 (respuestas en Instagram) especificada en la sección 7, con la nota `docs/integraciones/instagram-mensajes.md` y ADR-0049 (propuesto). Hallazgo principal: según la doc de Meta, los webhooks de Instagram exigen la app en Live y acceso avanzado (App Review), aunque la cuenta sea propia; por eso la etapa entra también por consulta periódica (D8).
- 2026-12-30: el operador pidió el **recorrido 3D propio** dentro de la etapa 1 (sección 4.5, D18 a D24, tareas T18 a T21, ADR-0050): escaneos SPZ de Scaniverse como vistas de la propiedad, visor con three.js y Spark en carga diferida.
- 2026-12-30: lote 4 (T18 a T21) hecho. Decisiones tomadas al implementar:
  - **Códigos de error:** `TOUR_SCENE_FILE_INVALID` (400) para lo que no es SPZ, `TOUR_SCENE_UPLOAD_MISSING` (409), `TOUR_SCENES_LIMIT` (409), `TOUR_SCENE_TOO_LARGE` (413), `TOUR_SCENE_CONFLICT` (409) y `TOUR_ORDER_INVALID` (400).
  - **La cabecera** la lee `@agentsales/media/splat` (solo `node:zlib`, sin sharp): la API pide el objeto en streaming, lee 64 KB y descomprime hasta 64 bytes (una bomba gzip no ocupa memoria). La CLI usa lo mismo antes de subir; el panel, `DecompressionStream` del navegador.
  - **Quitar** borra la fila y después el archivo; si R2 falla, la vista igual queda quitada y el archivo cae con la purga del prefijo del corredor. Una vista que quedó pendiente (subida a medias) se ve como «Sin terminar» en el panel y la CLI: se completa subiendo el mismo archivo o se quita. No hay limpieza automática de pendientes (cada una pesa como mucho 60 MB y la ve el operador).
  - **La CSP** suma `'wasm-unsafe-eval'` y `worker-src 'self' blob:` en todo el panel (no solo en `/p/:slug`), para que «Ver y elegir el inicio» funcione también en el detalle de la propiedad.
  - **Sin WebGL** se revisa antes de pedir el trozo del visor (`TourDialog`): no se baja nada.
  - **Pendiente de mirar a ojo (el operador):** el visor con los escaneos reales de Huelquén en el teléfono y en escritorio (en este equipo no hay navegador para capturas); y agregar `GET` al CORS del bucket de producción.
- 2026-12-30: el operador respondió P1 a P7 (§7.8, D25 a D31); ADR-0049 pasa a aceptado. Lote 1 de la etapa 2 (T07 a T09: core y base). Decisiones tomadas al implementar (la opción que expone menos datos):
  - **Comentarios que no calzan no se guardan:** el ingreso compara con las palabras de la cuenta (también las apagadas, para dejar el salto `trigger_off` en el registro) y descarta lo demás sin escribir.
  - **El eco** de un mensaje propio se guarda como evento de entrada `echo` (sin su texto). Es del sistema si su `mid` es el de un mensaje enviado o si hubo un envío en esa conversación en los últimos 2 minutos (el eco puede llegar antes de anotar el id); si no, lo escribió el corredor a mano y la conversación pasa a él (D14).
  - **«Mandar una vez»:** lo que sale se anota antes de llamar a Meta (`sending`, único por evento con `reply_to_id`); si la respuesta se pierde (`IG_UNAVAILABLE`, `IG_ABORTED`, `IG_UNEXPECTED_RESPONSE` o un error que no es de Meta) queda `outcome_unknown`, y un reintento del job que encuentra `sending` lo pasa a `outcome_unknown` sin volver a mandar. Estado nuevo `sending` (no estaba en §7.4.3).
  - **Motivo nuevo `conversation_cap`:** la cuarta respuesta automática del día en una conversación se salta (antes no tenía motivo). `replies_off` queda para cuentas que no pueden usar las respuestas (a mano, de un cliente o desconocidas); con las respuestas de la cuenta apagadas el mensaje queda simulado, como dice «Hecho cuando».
  - **Los topes y «una vez por persona y palabra»** cuentan lo `simulated`, `sending`, `sent` y `outcome_unknown` **del mismo modo** (lo simulado no gasta el tope de lo real).
  - **Sin columna `auto_replies_today`:** se cuenta del registro, desde el inicio del día de Chile.
  - **Lead:** `external_id` es el HMAC del IGSID (no el IGSID), el nombre es el usuario, y la base es `request` (`leadConsentSchema.basis`, nueva; los leads de antes son `consent`). Solo con el ajuste encendido y la respuesta `sent`.
  - **El prompt de clasificación** vive en core (`DM_INTENT_PROMPT_VERSION`, como los demás prompts, ADR-0013), no en `packages/llm`; su gasto se anota en el mensaje (`ig_messages.llm_usage`) y entra en el tope del mes del corredor.
  - **Permisos sin cambios en la tabla:** la palabra pide `listings.manage`; las respuestas de la cuenta, `accounts.manage` (solo el administrador); el registro, las conversaciones y devolver, `leads.manage` (datos de terceros); simular, `listings.manage`.
  - **Respuestas en DM:** con la propiedad no disponible solo se responde la disponibilidad («ya no está disponible»); un mensaje sin texto (una foto, un audio) pasa al corredor.
- 2026-12-30: lote 2 de la etapa 2 (T10 a T12: adaptador, API y worker). Decisiones tomadas al implementar:
  - **Firma:** se acepta la de `INSTAGRAM_APP_SECRET` o la de `FACEBOOK_APP_SECRET` (como las vueltas de Meta de F8-T17), en vez de una variable nueva `META_APP_SECRET` (ese nombre ya es un alias viejo de `INSTAGRAM_APP_SECRET` en config). La única variable nueva es `INSTAGRAM_WEBHOOK_VERIFY_TOKEN` (16 caracteres o más).
  - **El webhook responde 200 también si encolar falla:** el evento queda guardado y `ig.poll` retoma los `received` de más de 2 minutos.
  - **Límite propio del webhook:** 120 por minuto por IP (aparte de los 60 de las páginas públicas y los 300 de toda la API).
  - **El eco por consulta:** como el eco se ve minutos después, es del sistema si hubo un envío en esa conversación hasta 2 minutos antes o después de la hora del eco (no de la hora en que se procesa).
  - **El worker no se apaga solo** mientras alguna cuenta tenga las respuestas encendidas (la consulta es trabajo); el job `ig.poll` en la cola no cuenta.
  - **`ig simulate`** usa una persona inventada fija por corredor (para seguir la conversación entre simulaciones) y la primera cuenta de Instagram por la API del corredor; responde `messageId: null` si el comentario no calza con ninguna palabra. Con `LLM_PROVIDER=fake` la clasificación es por palabras (`sampleDmIntent`).
  - **`GET /accounts/:id/replies`** (no estaba en §7.4.2) da los ajustes y los permisos que faltan, para la CLI y el panel. **`DELETE /listings/:id/instagram-keyword`** (tampoco) quita la palabra (`listing keyword <id> ninguna`).
- 2026-12-30: lote 3 de la etapa 2 (T13 y T14: CLI, panel y docs). Decisiones tomadas al implementar:
  - **CLI:** `listing keyword <propiedad> [<PALABRA>|ninguna] [--account] [--media <id>|todos] [--text-file <archivo>|ninguno] [--on|--off]` (encender pregunta antes, `--yes`); `accounts replies <id> [on|off] [--cap N] [--firma <nombre>|ninguna] [--leads on|off] [--subscribe]` (pregunta siempre); `ig messages|conversations [--all]|show <id>|return <id>|simulate <comment|dm> "<texto>"` (espera al worker hasta un minuto; `--no-wait`); `accounts connect instagram --broker <slug> --respuestas`. `--media` pide el id numérico del medio: un enlace de Instagram no sirve (Meta no lo traduce sin otra llamada).
  - **Suscribir la cuenta al webhook** (T15) quedó como `POST /accounts/:id/replies/subscribe` (solo el administrador) y `accounts replies <id> --subscribe`, para no tener que llamar a Meta a mano. Habla con Meta pero no publica; lo corre el operador.
  - **Agenda:** clase nueva `instagram_messages` («Mensajes para ti (Instagram)», después de «Te toca»), con la acción `reply_instagram` (una conversación que pasó al corredor, con su id en `conversationId`) e `instagram_cap` (una cuenta que hoy saltó mensajes por su tope). Entra en «Hoy» por la regla de siempre (`needsAction`).
  - **Panel:** el bloque «Respuestas en Instagram» en la propiedad (palabra, texto propio, vista previa, conteos, encender con confirmación en la página y quitar) y la página **Mensajes** (`/mensajes`: «Mensajes para ti» con la conversación al abrirla y «Volver a automático», y el registro del día). Los textos de estados, motivos y tipos viven en core (`IG_STATUS_TEXT`, `IG_SKIP_TEXT`, `IG_KIND_TEXT`) y los comparten la CLI y el panel.
  - **Docs:** pasos del operador en `docs/08-guia-operador.md` («Respuestas en Instagram», T15 a T17 en orden), textos, instrucciones al revisor, guion de video y borrador de privacidad en `docs/11-app-review-meta.md` §8, y `docs/03-plataformas.md`. La variable `INSTAGRAM_WEBHOOK_VERIFY_TOKEN` no se agregó a `.env.example` (Claude no lee ese archivo): la anota el operador.
