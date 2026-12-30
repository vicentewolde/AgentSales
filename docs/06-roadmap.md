# 06 · Roadmap

Cada fase entrega algo **usable y demostrable**. Una fase empieza con su spec en `docs/specs/` (con `/fase-plan`) y termina con `/fase-cerrar` cuando se cumplen todos sus criterios de aceptación.

| Fase | Nombre | Entregable | Tag |
|---|---|---|---|
| F0 | Fundaciones | Monorepo que compila, con base de datos, almacenamiento R2, API, worker, panel y CLI vacíos | v0.0.1 |
| F1 | Carga | Importar Excel con fotos y ver las propiedades en panel y CLI | v0.1.0 |
| F2 | Contenido | Textos IA, imágenes procesadas, carrusel y reel en vista previa | v0.2.0 |
| F3 | Aprobación + Instagram | Aprobar y publicar en Instagram al instante | v0.3.0 |
| F4 | Portal Inmobiliario | Publicar, pausar y cerrar en Portal Inmobiliario | v0.4.0 |
| F5 | Marketplace | Flujo semiautomático en Facebook Marketplace | v0.5.0 |
| F6 | Calendario + seguimiento | Programación, reintentos, sincronización, "vendida" cierra Portal y deja tareas a mano en Instagram y Marketplace | v0.6.0 |
| F7 | Varios corredores | Login, cada corredor ve solo lo suyo, alta de corredores, IA por API con gasto por corredor (en el Mac del operador) | v0.7.0 |
| F8 | En internet | Despliegue con HTTPS (en modo demo), subidas a R2, respaldos fuera del Mac, OAuth de Instagram y términos (el App Review de Meta queda como trámite pendiente del operador) | v1.0.0 |
| F9 | Contenido de marca | **Cerrada (2026-10-20), desplegada (2026-10-21).** Posts de las marcas del operador en Instagram, X, LinkedIn, Discord y TikTok, con perfil editorial, textos por red e idioma, calendario y un plan de ideas de la IA, en tres entregas | v1.1.0, v1.2.0 y v1.3.0 |
| F9.5 | Lista para mostrar | **Cerrada (2026-10-22).** El panel con un sistema visual, portada, lenguaje claro y vista previa; «salió / no salió» en Instagram y Portal; textos e ideas de la IA más humanos; y la deuda interna de F9, antes de la demo con la oficina del 2026-10-30 | v1.4.0, v1.5.0 y v1.6.0 |
| F10 | Piloto con una oficina | Anuncios de Meta, leads y ManyChat para una oficina de una corredora grande (hoja de ruta) | — |
| F11 | Organizaciones | Organización → oficina → agente, roles y aprobación por niveles (hoja de ruta) | — |

## F0 · Fundaciones
Spec detallado: `docs/specs/fase-0-fundaciones.md`.

**Criterios de aceptación**
- `pnpm install && pnpm check` pasa en limpio.
- `pnpm dev` levanta API, worker y web; `GET /health` responde con estado de base de datos, storage y cola.
- Migración inicial aplicada en Neon con todas las tablas de `02-modelo-datos.md`.
- `pnpm -s cli doctor` (con `pnpm dev` corriendo) verifica Node, `.env`, `PUBLISH_MODE`, API, base de datos, storage, cola, ffmpeg, Playwright y Claude CLI.
- CI en GitHub Actions ejecuta `pnpm check`, verifica que las migraciones estén al día y construye el panel en cada PR y push a `main`; el check es obligatorio para hacer merge.

## F1 · Carga
Spec detallado: `docs/specs/fase-1-carga.md`.

**Criterios de aceptación**
- `pnpm cli import ./data/muestras/propiedades.xlsx --media ./data/muestras/medios` crea o actualiza propiedades y sube los medios.
- Reimportar el mismo archivo no duplica nada (idempotencia).
- Filas inválidas no detienen la carga; el reporte muestra fila, columna y motivo.
- Agregar un campo en `field_definitions` hace que se importe sin tocar el código.
- El panel lista propiedades con portada, estado y detalle con galería.

## F2 · Contenido
Spec detallado: `docs/specs/fase-2-contenido.md`.

- Proveedor `LLMProvider` con `claude-cli` y `fake`; `anthropic-api` como stub.
- Prompt versionado; salida validada con zod según `04-formato-publicaciones.md`. Textos híbridos: los datos los pone el código y la IA redacta las frases (ADR-0013).
- Procesamiento de medios: variantes `thumb`, `ig_4x5`, `pi_4x3`, `ig_reel`; HEIC → JPEG; sin metadatos GPS. La portada es la del operador (`foto_portada`).
- Render de plantillas (portada y ficha) con Playwright, en JPEG.
- Vista previa en el panel: carrusel IG, caption, reel, textos de Portal y Marketplace, con edición manual.
- `pnpm eval:content` corre el generador sobre las 3 propiedades de muestra y revisa las reglas editoriales (sin datos inventados).
- Mínimos y máximos en los campos numéricos (deuda de F1).

**Aceptación:** las 3 propiedades de muestra quedan con contenido listo para revisar (`contents` en `draft` o `edited`, sin publicaciones: ADR-0012) que el operador aprobaría sin cambios mayores.

## F3 · Aprobación + Instagram
Spec detallado: `docs/specs/fase-3-aprobacion-instagram.md`.

- Se aprueba el texto de cada canal; las publicaciones nacen aprobadas, una por formato (carrusel y reel), con lo aprobado fijo (ADR-0014). Máquina de estados con eventos.
- Aprobar y quitar la aprobación desde el panel y la CLI (`agentsales approve <id>`); los textos se editan en el panel (spec F3, D9).
- Conectar la cuenta con el token del panel de Meta (spec F3, D4; el OAuth de Instagram Login queda implementado y se usa en F7, con HTTPS); tokens cifrados y refresco automático.
- Publicar carrusel y reel en la cuenta del operador, primero en `dry-run` y luego en `live`.

**Aceptación:** una propiedad aprobada aparece publicada en la cuenta de Instagram del operador y el sistema guarda su URL.

## F4 · Portal Inmobiliario
Spec detallado: `docs/specs/fase-4-portal-inmobiliario.md`.

- OAuth de Mercado Libre pegando la dirección de vuelta en la CLI (sin túnel), con tokens que rotan y un candado por cuenta (ADR-0015).
- Descubrimiento y caché en la base de las categorías, atributos y ubicaciones MLC de inmuebles que se usan.
- Mapeo de campos → atributos, con validación previa de obligatorios (sin inventar datos) y, en `dry-run`, la validación de Mercado Libre sin publicar (ADR-0016).
- Publicar con `CMG_SITE` y el WhatsApp del corredor; pausar, reactivar y cerrar; sincronizar estado (a pedido y después de publicar).

**Aceptación:** en simulación, una propiedad aprobada pasa la revisión de AgentSales y la consulta a Mercado Libre sin publicar, y se pausa, reactiva y cierra desde el panel y la CLI (spec F4 §6). La prueba en vivo pasa al inicio de F5 (decisión del operador, 2026-10-09): un aviso visible con un usuario de prueba y su paquete sin cargo (D15), pausable desde el panel.

## F5 · Marketplace
- Perfil de navegador persistente por corredor (login manual una vez).
- Llenado del formulario, subida de fotos y estado `awaiting_manual_confirm`.
- Límite diario, pausas, capturas ante error y detención ante captcha o verificación.

**Al empezar, pendiente de F4:** la prueba en vivo de Portal (spec F4 §6, criterios 1 a 3, y §7, paso 6), y confirmar lo que `validate` no revisó sin cupo: `CMG_SITE` oculto, la forma de las superficies, `address_line` con `show_exact_address = false`, la descripción dentro del cuerpo y que el 402 sea por falta de cupo.

**Aceptación:** el operador publica 3 propiedades en Marketplace haciendo solo el clic final. Desde el spec (D10, respuesta del operador): en `live` el sistema llena 3 formularios y el operador los revisa sin publicarlos, salvo una propiedad real; la confirmación con enlace se prueba con tests.

**Spec:** `docs/specs/fase-5-marketplace.md` (ADR-0017). Suma la conversión de UF a pesos con el valor oficial del día (D9) y el plan B de copiar y pegar en el panel (D13).

**Cerrada el 2026-10-14 (`v0.5.0`):** en `live` se llenaron 3 formularios (P002, P004 y P005) y el operador los revisó sin publicarlos. El formulario de Chile es solo de arriendo (D15: las ventas no van a Marketplace) y la ubicación usa la dirección de la planilla (D16).

## F6 · Calendario + seguimiento
- Programar por publicación y por lote ("publicar estas 5 el lunes a las 10:00").
- Reintentos con backoff exponencial; `failed` con causa legible.
- Job de sincronización periódica (F4 deja `publication.sync` a pedido, después de publicar y al arrancar el worker).
- Portal Inmobiliario: editar un aviso publicado, republicar (`relist`) uno vencido o cerrado y avisar antes del vencimiento (spec F4, §3).
- Cerrar un listing (vendido/arrendado) cierra Portal, descarta lo pendiente y deja Instagram y Marketplace en vivo como tareas a mano (D3 y D4).
- Vista de seguimiento: matriz de propiedad × plataforma con estado y enlace.
- `auto_publish` por corredor.
- Respaldo local periódico de la base (`pg_dump`): el plan gratis de Neon solo conserva 6 horas de historial.
- **Deuda heredada de F3** (detalle en `docs/ESTADO.md` → Deuda técnica):
  - las publicaciones que quedan en `publishing` sin job (`PUBLISH_ABORTED`, `PUBLISH_RESULT_NOT_SAVED`) las cubre `publication.sync` o un reencolado periódico;
  - redefinir los cambios manuales del aviso (`LISTING_MANUAL_TRANSITIONS`) para que pausar, archivar o cerrar orquesten sus publicaciones (spec F3 §3);
  - la espera automática ante `IG_RATE_LIMITED` (spec F3, D10).

**Spec:** `docs/specs/fase-6-calendario-seguimiento.md` (ADR-0018, ADR-0019 y ADR-0020), aprobado el 2026-10-15. Respuestas del operador: lo programado con el worker apagado sale si el atraso es de 12 h o menos (D2); vendida o arrendada **cierra** Portal (D3); Instagram y Marketplace quedan como tareas a mano (D4); `auto_publish` aprueba y publica de inmediato los textos sin errores (D5). Marketplace en el calendario es solo un recordatorio. Suma el respaldo con `pg_dump` (cliente de Postgres de Homebrew) y la vista de Seguimiento con la agenda.

## F7 · Varios corredores
Spec detallado: `docs/specs/fase-7-varios-corredores.md` (2026-10-16: el operador partió la antigua "Listo para terceros" en F7 y F8).

- Usuarios (operador administrador y usuarios de corredor), autenticación propia con sesiones e invitaciones (ADR-0021).
- Separación estricta por corredor en la API y los repositorios, con 404 para lo ajeno (ADR-0022; RLS se evalúa en F8).
- Alta de corredores: marca, logo, su planilla de Excel y la lista de pasos; el corredor hace casi todo con lo suyo y el operador lo sensible.
- Proveedor `anthropic-api` para los corredores (la clave del operador), con el gasto por corredor y un tope mensual opcional; el plan del operador para sus corredores propios.
- Marketplace a mano para los corredores (ADR-0023); Instagram del corredor como evaluador de la app (App Review en F8).
- **Deuda que cierra:** el actor de la bitácora desde la sesión y quién conecta cada corredor (F3); el `state` de Mercado Libre de un solo uso (F4); `/tracking` y `/agenda` filtrados en el servidor, `listCurrentMany` y el `now` de la ruta (F6); `GET /listings` con una proyección acotada (F1); `/health` con el detalle solo para el administrador (F6).

## F8 · En internet
- Despliegue en Fly.io (modo demo, con Neon gratis) con HTTPS y dominio propio; `NODE_ENV=production`, el panel servido sin Vite, host, panel y orígenes por configuración; respaldos fuera del Mac.
- App Review de Meta y el OAuth de Instagram de verdad, con HTTPS; términos de uso y privacidad básicos; revisar los términos comerciales de Anthropic para atender a varios clientes con una clave.
- Endurecer el login para internet (límites por IP, doble factor opcional) y evaluar RLS como segunda barrera (ADR-0021 y ADR-0022).
- Marketplace en un servidor: **decidido** (D4): a mano para todos en producción; el formulario automático queda solo para desarrollo en el Mac (ADR-0023 y ADR-0024).
- **Deuda heredada de F1** (detalle en `docs/ESTADO.md` → Deuda técnica):
  - las subidas del panel pasan a ser directas a R2, con una URL prefirmada, y `import_runs.input` pasa de rutas locales a claves de R2 (seguimiento de ADR-0005); **hecho en el lote B** (ADR-0025);
  - se quita `POST /imports/local` y el staging compartido en disco entre la API y el worker (**hecho en el lote B**: la CLI también sube a R2);
  - el despliegue fija `NODE_ENV=production`.
- **Deuda heredada de F3** (detalle en `docs/ESTADO.md` → Deuda técnica):
  - probar el OAuth de Instagram de verdad, con HTTPS;
  - no repetir un `state` válido de Instagram (guardar el nonce usado);
  - derivar el inicio del OAuth si la API queda tras un prefijo;
  - el tope de tiempo de `tokens.refresh` con muchas cuentas.
- **Deuda heredada de F6:** ocultar o proteger en `/health` la versión de Postgres al desplegar; un `auto_publish` cortado por el apagado no se reintenta; una pausa que un sync aplicó antes que la propiedad queda sin `byListing`; la prueba en vivo de Portal (D15 de F4) confirma el `relist` y la regla de `pictures` en pausar y cerrar.
- **Deuda heredada de F7** (detalle en `docs/ESTADO.md` → Deuda técnica):
  - restringir el CORS a los orígenes propios, porque la API acepta `Authorization` sin el control de origen del panel (seguimiento de ADR-0021);
  - la cookie de sesión con prefijo `__Host-` y `Secure` al servir con HTTPS;
  - `/oauth/instagram/start` en el mismo host que el panel;
  - la API arrastra Playwright a través de `@agentsales/media` (el logo usa solo sharp): separarlo al desplegar;
  - la dirección de vuelta de Mercado Libre con el dominio real.

**Spec:** `docs/specs/fase-8-en-internet.md` (ADR-0024, ADR-0025 y ADR-0026), aprobado el 2026-10-18. Respuestas del operador: por ahora un servidor **en modo demo** en Fly.io (encendido los días de demo, con Neon gratis) y después un plan pagado (D1); `agentsales.agentpey.com` (D2); Marketplace a mano para todos en producción (D4); F8 se cierra con la app enviada a App Review (D5). La IA de todos los corredores va por la API en producción (los términos del plan Max). RLS se evaluó y no se adopta (ADR-0026). **Cerrada el 2026-10-19 (`v1.0.0`)**; el operador cambió D5: se cierra con el App Review pendiente (verificación del negocio, de proveedor técnico y envío).

## F9 · Contenido de marca
**Estado (2026-10-21): cerrada con `v1.3.0` y desplegada en `https://agentsales.agentpey.com` (en `dry-run`, worker apagado). Las cinco redes se probaron de punta a punta con la marca AgentPey; quedan S2 y S3 de LinkedIn y varios pasos del operador (abajo).**

- Gestor de contenido de redes sociales para el operador (su marca personal y AgentPey), con el mismo calendario, aprobación y seguimiento que los avisos: Instagram, X, LinkedIn, Discord y TikTok (video como borrador en la bandeja del creador).
- El post como otro sujeto de publicación junto al aviso (ADR-0029); el perfil editorial de cada marca; la IA propone ideas y fechas y el operador acepta, aprueba y programa (ADR-0030); dos idiomas por marca; el resultado dudoso `outcome_unknown`.
- Pruebas de entrada con las cuentas reales (S1 a S6). Desde el 2026-10-20 (decisión del operador) cada red se construye contra simulaciones y su prueba es obligatoria **antes de publicar de verdad** en ella, no antes de construirla.
- Sin código de anuncios, pero sin cerrar puertas para ellos ni para las organizaciones.

**Spec:** `docs/specs/fase-9-contenido-de-marca.md`, **cerrado** el 2026-10-20 (ADR-0029 y ADR-0030). Ejecución en paralelo con agentes en worktrees y la CI como juez (las tareas, #169 a #201; el cierre, #202; el despliegue, las pruebas y los arreglos posteriores, hasta #215). Una instancia ahora y dos del mismo código al llegar el primer cliente (D19; el despliegue ya acepta una segunda instancia, T27).

| Entrega | Tareas | Etiqueta | Queda funcionando |
|---|---|---|---|
| 1 · Publicar lo mío | T01 a T14 y T27 | `v1.1.0` (cerrada) | Posts con perfil editorial, texto con IA por red e idioma, aprobación, calendario y CLI; Instagram y Discord |
| 2 · Más redes y panel | T15, T16, T26, T17, T18 y T19 | `v1.2.0` (cerrada) | LinkedIn (a mano), X, TikTok (borrador), la pantalla Contenido, el calendario y la guía |
| 3 · La IA propone | T20 a T25 | `v1.3.0` (cerrada) | El plan de ideas (panel y CLI), `pnpm eval:social`, la documentación completa y el cierre |

**Cierre y después (2026-10-20 y 21)**
- **El ensayo de la demo** en simulación con la IA real y AgentPey sacó varios fallos que las pruebas no vieron, ya corregidos: la lista de alta de una marca, `post accept --wait`, `--broker` en subcomandos, publicar sin cuenta conectada, y los meses y días tomados por nombres propios.
- **La marca del enlace en X** desde la CLI y el panel.
- **Desplegada** (migraciones `0014` a `0018`), marcas del operador sembradas y el perfil editorial de AgentPey cargado con sus datos; cuentas de AgentPey conectadas en producción: Instagram (`@vicentewoldec`), X (`@vicentewolde`), TikTok (Sandbox), LinkedIn (a mano) y Discord.
- **Pruebas de entrada con las cuentas reales** (todas con instrucción explícita del operador; `live` solo durante la prueba y de vuelta a `dry-run`):

| Prueba | Resultado |
|---|---|
| S1 · Instagram | ✅ Un post de imagen publicado de verdad; **una cuenta sin rol en la app lo vio** (la app en modo desarrollo no oculta lo publicado) |
| S4 · X | ✅ Conexión OAuth, un post real (US$0,02), el 402 sin créditos queda fallido sin reintento y un texto repetido queda `outcome_unknown` |
| S5 · Discord | ✅ Servidor privado con un webhook; texto, imagen y video publicados; la URL del webhook no aparece en los logs |
| S6 · TikTok | ✅ En el servidor (TikTok exige `https`): el video llegó como borrador, avisó en la app del teléfono y el operador lo publicó |
| LinkedIn a mano | ✅ Un post real y público: AgentSales dejó el texto aprobado, Claude lo escribió en el editor y el operador pulsó Publicar y confirmó con el enlace |
| S2 y S3 · LinkedIn | ⏳ **Pendientes**: publicar por la API (los términos de LinkedIn parecen prohibir automatizar en un perfil personal) y consultar a LinkedIn Developer Support |

**Lo aprendido**
- Los borradores de TikTok por la API **no aparecen en tiktok.com**: se abren desde la notificación en la app del teléfono.
- **X:** autorizar la misma cuenta en el Mac y en el servidor con la misma app invalida el token del otro; no conectes una cuenta en dos entornos con la misma app.
- **LinkedIn:** «Copiar enlace a la publicación» da el enlace corto `lnkd.in`; AgentSales pide el de la barra de direcciones (el error lo explica).
- Una marca solo publica posts: su lista de alta pide el perfil editorial y una red, no WhatsApp ni Mercado Libre.

**Pendientes**
- **Del operador, cortos:**
  - la **medición real del costo** del plan de ideas (`pnpm eval:social --provider anthropic-api`, unos centavos; `docs/integraciones/anthropic-api.md` §13);
  - borrar las publicaciones de prueba: el post de Instagram, el video de TikTok y los mensajes del canal de Discord (el post de LinkedIn es real);
  - llenar el perfil editorial de `vinny` (hoy vacío; la IA solo afirma lo que esté en sus hechos);
  - decidir si AgentPey publica en X desde `@agentpeyai` (hoy está conectada `@vicentewolde`) y renombrar la app de X en la consola (la pantalla de autorización muestra un nombre numérico).
- **Para publicar en serio desde el servidor:**
  - hacer la **prueba programada** de F9 (criterio 3 del spec): programar un post, con el worker del servidor encendido y el Mac apagado, y ver que sale a su hora en Instagram, Discord y X (`docs/10-despliegue.md`, paso 11, el worker siempre encendido es decisión del operador);
  - **S2 y S3** de LinkedIn, antes de pasar esa cuenta a la API;
  - la **revisión de Production de TikTok** (video demo; hoy solo Sandbox);
  - el **App Review de Meta**, para que otros (corredores que no son evaluadores) conecten su Instagram (`docs/11-app-review-meta.md`).
- La lista completa y vigente de los pendientes del operador está en `docs/ESTADO.md`, «Pendiente tuyo de F9».
- **Deuda técnica** (detalle en `docs/ESTADO.md`):
  - el resultado dudoso de Instagram y de Portal queda `failed` en vez de `outcome_unknown`;
  - retirar borrando en X y TikTok no existe, el tope de gasto de X no es atómico y el video de X se baja entero a memoria;
  - un video de más de 20 MiB no se publica en Discord (falta un dominio de medios);
  - la revisión de nombres propios crece a fuerza de excepciones: con marcas de clientes, evaluar hechos estructurados;
  - para F10 y F11: enums de las respuestas de la API cerrados (CLI y servidor de versiones distintas), quién es dueño de una cuenta decidido en dos lugares, y quién hace cada paso de la lista de alta.
- **Para el piloto (F10), sin código y de plazo largo:** la segunda app de Meta, la Página y la cuenta publicitaria de la oficina, ManyChat y el abogado (spec F9 §4.17).

## F9.5 · Lista para mostrar
**Estado (2026-10-22): cerrada con `v1.4.0`** (14 PR, #217 a #230, con agentes en paralelo y la CI como juez). Falta desplegarla (el operador) y la demo del viernes 30 (`docs/12-demo-oficina.md`). Fase corta entre F9 y F10 para la demo con la oficina del piloto del viernes 2026-10-30, que el operador hace desde el servidor y con publicaciones reales en sus cuentas.

- **Lo que se ve:** sistema visual del panel, portada «Hoy», lenguaje claro y los detalles del cierre de F9, vista previa por red y «salió / no salió» en Instagram y Portal.
- **La IA:** textos que no suenan a IA e ideas variadas con fechas y redes puestas por la cadencia.
- **Lo interno:** X (tope atómico, video en streaming, borrar), Discord con video liviano, CLI y servidor de versiones distintas, y el dueño de una cuenta en una sola función.
- Corte el miércoles 2026-10-28: lo interno que no esté integrado pasa a F10 (D1).

**Spec:** `docs/specs/fase-9.5-lista-para-mostrar.md`.

## F10 · Piloto con una oficina (hoja de ruta; spec `docs/specs/fase-10-piloto-oficina.md`, lote 1 de leads en curso)
- Una oficina (3 a 10 agentes) de una corredora grande, con servicio operado por el operador.
- Anuncios de Meta sobre publicaciones de Instagram: impulsar un post y campañas por aviso, siempre pausados al crear, dos aprobaciones (texto y gasto) y tres topes; la corredora paga a Meta directo. Una segunda app de Meta (Facebook Login for Business). ADR-0031 y ADR-0032 (propuestos).
- Leads con atribución a anuncio, aviso y oficina; ManyChat conviviendo con una interfaz propia; reporte de gasto. ADR-0033 (propuesto).
- TikTok público y con fotos (auditoría de la app).
- Los formularios instantáneos de Meta quedan para después.

## F11 · Organizaciones (hoja de ruta)
- Organización → oficina → agente, membresías y roles por nodo, alcance por conjunto (modifica ADR-0022), aprobación por niveles, contenido corporativo como plantilla con una copia por agente, reportes por oficina y agente. Su propio spec y ADR.

## F12 · Registro verificable (Aval dentro de AgentSales)
- El prototipo Aval del hackatón de Meta pasa a ser parte del proyecto: cada propiedad con un registro donde cada dato dice de dónde sale, política de qué se divulga, consulta por agentes (MCP) y vitrina web, y textos con pie verificado.
- Lote 1: paquete `@agentsales/registry` con la lógica pura (afirmaciones, política, búsqueda, negociación acotada, revisión de títulos). Spec: `docs/specs/fase-12-registro-verificable.md`; ADR-0039 y ADR-0040 (propuestos).
- Puede ir antes o en paralelo a F10; el orden lo decide el operador según los primeros clientes.

## F13 · El corredor completo (spec `docs/specs/fase-13-corredor-completo.md`, borrador del 2026-12-29)
- Lo que ofrecen las cuentas de «agentes de IA para corredores», hecho dentro de AgentSales, en cinco etapas en el orden del operador:
  1. Página pública por propiedad (fotos, ficha, recorrido 3D, vista aérea, ubicación aproximada, WhatsApp). ADR-0047 (propuesto).
  2. Respuestas en Instagram (comentario con palabra clave → mensaje privado con la página; respuestas a mensajes directos con los datos de la propiedad; lo demás al corredor). Especificada el 2026-12-30 (spec §7), ADR-0049 (propuesto); necesita dos permisos de Meta y, para los webhooks, App Review.
  3. WhatsApp: recepcionista, agendar y recordar visitas.
  4. Interesados y seguimiento, sobre los leads de F10.
  5. Precios de la zona con la lectura de Mercado Libre.
- Piloto con la casa de Huelquén del operador.

## Post-MVP (backlog)
- Respuestas a DMs, comentarios y preguntas de ML (siguiente gran fase).
- Google Sheets y Drive como origen directo de la carga (spec F2, D8: durante el piloto basta con Excel y zip).
- Sugerencia de portada y orden de fotos con visión de la IA (spec F2, D3).
- Carga por chat (WhatsApp o Telegram).
- Yapo, Facebook Page.
- Categoría `product` para vendedores generales.
- Métricas de desempeño por publicación.
