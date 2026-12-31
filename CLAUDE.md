# CLAUDE.md — AgentSales

Sistema que toma avisos (propiedades hoy, productos después) con fotos y videos, redacta el contenido con IA, procesa los medios y los publica en Instagram, Portal Inmobiliario y Facebook Marketplace, con aprobación, calendario y seguimiento. Proyecto personal de Vinny (operador) para aprender y luego ofrecer a corredores independientes.

## Al empezar cada sesión
1. Lee `docs/ESTADO.md`: fase actual, última tarea y siguiente paso.
2. Lee el spec de la fase en curso: `docs/specs/fase-N-*.md`.
3. Si la tarea toca un área, lee el doc correspondiente (mapa abajo) **antes** de escribir código.

## Mapa de documentación
| Doc | Cuándo leerlo |
|---|---|
| `docs/00-vision.md` | Alcance, qué está fuera del MVP |
| `docs/01-arquitectura.md` | Paquetes, flujos, máquina de estados, contratos Publisher y LLM |
| `docs/02-modelo-datos.md` | Cualquier cambio de base de datos |
| `docs/03-plataformas.md` | Cualquier integración externa |
| `docs/04-formato-publicaciones.md` | Prompts, plantillas y textos |
| `docs/05-convenciones.md` | Estilo, tests y git (reglas obligatorias) |
| `docs/06-roadmap.md` | Fases y criterios de aceptación |
| `docs/07-checklist-cuentas.md` | Trámites que hace el operador, no tú |
| `docs/11-app-review-meta.md` | Enviar la app de Meta a App Review: bloqueos, textos, instrucciones al revisor y guion de videos |
| `docs/12-demo-oficina.md` | La demo con la oficina del piloto (F9.5): preparar, en vivo solo durante la demo y volver |
| `docs/10-despliegue.md` | Desplegar en Fly.io, encender y apagar, logs y volver atrás (lo hace el operador) |
| `docs/15-servidor-dell.md` | Desde ADR-0046 la instancia principal corre en el Dell (Docker Compose, Postgres local, túnel de Cloudflare): instalar, cortar desde Fly y Neon, día a día (lo hace el operador) |
| `docs/adr/` | Decisiones tomadas; no las contradigas sin un ADR nuevo |

## Stack (resumen; detalle en 05-convenciones)
Node 26 · pnpm 11 workspaces · TypeScript 7 strict · Hono (+ cliente RPC `hc`) · React + Vite + Tailwind + TanStack Query + React Router · Drizzle + `pg` + Neon (Postgres) · Cloudflare R2 (archivos, API S3) · pg-boss · exceljs + yauzl (xlsx y zip) · commander + picocolors (CLI) · sharp · ffmpeg · Playwright · zod · Vitest (+ PGlite para los repositorios) · Biome · pino.

## Estructura
```
apps/     api · worker · cli · web
packages/ config · core · db · storage · queue · importers · llm · media · templates · publishers
docs/     documentación, specs y ADRs
data/     plantillas (en git) y muestras (fuera de git)
```
`packages/core` no depende de infraestructura. Las apps componen adaptadores y llaman casos de uso.

## Comandos
```bash
pnpm dev                 # api + worker + web (apágalo al terminar: mantiene Neon despierto)
pnpm check               # lint + typecheck + tests (obligatorio antes de commit)
pnpm lint | pnpm format  # Biome (revisar | corregir)
pnpm typecheck           # tsc -b
pnpm test                # solo tests
pnpm build               # build de producción sin tests (API, worker y paquetes con tsconfig.build.json; el panel con Vite)
pnpm db:generate         # generar migración tras cambiar el esquema
pnpm db:migrate          # aplicar migraciones
pnpm db:seed             # seeds idempotentes (--operator-brands: también las marcas vinny y agentpey con su perfil vacío; solo en la instancia del operador, nunca en la de clientes: spec F9 D19)
pnpm db:backup           # respaldo local de la base con pg_dump a BACKUP_DIR (fuera del proyecto; deja los últimos 14; no necesita pnpm dev; necesita brew install libpq)
pnpm db:dev-scrub        # borra las credenciales copiadas en la rama dev de Neon (solo .env; se niega si parece producción: la misma base o clave que .env.production, o credenciales que la clave de .env abre; pide confirmación, --yes; lo corre el operador)
pnpm storage:check       # verifica acceso al bucket de R2, el PUT prefirmado (y que R2 rechace otro contenido) y la regla de CORS para el panel (--origin <url>; con ENV_FILE=.env.production y --origin https://agentsales.agentpey.com, el bucket de producción; habla con R2: lo corre el operador)
pnpm music:upload <carpeta>   # sube a R2 las pistas de música de los reels que el operador bajó, escuchó y aprobó (cada una <id>.mp3 del catálogo de core; solo MP3 que ffmpeg lee entero; informa el sha256 y las que faltan; con ENV_FILE=.env.production, el bucket de producción; habla con R2: lo corre el operador; guía en docs/integraciones/musica-reels.md)
pnpm auth:admin --email <correo>  # (en el servidor: ENV_FILE=.env.production pnpm auth:admin …) crea el administrador o le da un enlace de restablecer, en el portapapeles sin imprimirlo (habla directo con la base; lo corre el operador)
gh workflow run deploy.yml --ref main  # despliega en Fly.io la instancia principal (solo main con la CI en verde; con -f instance=<instancia>, otra instancia del mismo código, D19 de F9; lo corre el operador, nunca Claude: D8). Guía docs/10-despliegue.md: secretos, dominio, encender y apagar el worker para una demo, logs y volver atrás
pnpm -s cli login --email <correo>  # la sesión de la CLI (pide la contraseña sin mostrarla y, con el doble factor, el código de la app: lo corre el operador en su terminal); con --api https://<dominio>, la de un servidor (queda guardada; AGENTSALES_API_URL manda sobre ella); whoami (dice el servidor), logout
pnpm -s cli doctor       # salud del entorno (con pnpm dev corriendo, o contra el servidor si el login es con --api)
pnpm -s cli status       # /health, PUBLISH_MODE del servidor y las marcas en vivo (con pnpm dev corriendo, o contra el servidor si el login es con --api)
pnpm worker:ping         # encola un job de prueba (con el worker corriendo)
pnpm llm:smoke           # una llamada real y corta a la CLI de Claude con datos inventados (gasta cuota; la corre el operador); con --provider anthropic-api [--model <id>], a la API con ANTHROPIC_API_KEY, e imprime los tokens y el costo estimado (gasta centavos)
pnpm ig:smoke            # crea UN contenedor de imagen en Instagram desde una URL firmada de R2 y espera FINISHED, sin publicar (--broker <slug>, --listing <id_propiedad>; habla con Meta: lo corre el operador)
pnpm fb:smoke --broker <slug>  # (solo un corredor propio) abre con ventana el perfil de Facebook del corredor (inicias sesión a mano si hace falta) y guarda en tmp/fb-smoke/ la captura y el árbol del formulario de Marketplace, sin llenar nada ni hacer clic; con --menus, además, el árbol de cada menú que abres a mano, al apretar Enter. Con --listing <id_propiedad> llena el formulario real con esa propiedad después de tu s/N (--yes), respeta el límite del día, nunca hace Siguiente ni Publicar ni cambia estados, y deja la ventana abierta hasta que la cierras; con --diagnostico errores,sin-evidencia,sin-fotos,lento (solo para investigar un fallo) anota los errores técnicos de la página sin datos del operador (habla con Facebook: lo corre el operador)
pnpm uf:smoke            # pide el valor de la UF de hoy y los próximos 31 días a la API BDE del Banco Central con BCCH_API_TOKEN, y una consulta con un token inventado, sin tocar la base (habla con el Banco Central: lo corre el operador)
pnpm ml:test-user --broker <slug>  # crea UN usuario de prueba de Mercado Libre con la cuenta real conectada y deja su clave en el portapapeles, sin imprimirla (habla con Mercado Libre: lo corre el operador)
pnpm ml:smoke            # recorre el catálogo de Inmuebles y las ubicaciones de Chile, pregunta a validate por un aviso de prueba y sus variantes, y lee la búsqueda de ítems y los paquetes, sin crear ni cambiar nada en Mercado Libre (--broker <slug>, --category <MLC…>; informe en tmp/ml-smoke/; escribe el catálogo en la base; habla con Mercado Libre: lo corre el operador). Con --listing <id_propiedad>, arma el aviso real y solo pregunta a validate si lo aceptaría
pnpm eval:content        # evalúa el prompt sobre las propiedades listas de agentsales-pruebas, sin escribir en la base (--broker <slug>; --provider fake no gasta cuota; con claude-cli lo corre el operador; --provider anthropic-api [--model <id>] usa la API, gasta centavos e imprime el costo estimado)
pnpm eval:social         # evalúa el plan de ideas y los textos de posts sobre perfiles de prueba inventados, sin la base: ideas repetidas, afirmaciones fuera del perfil, largos, escapes y menciones masivas, y el costo del plan y de los textos (--provider fake|claude-cli|anthropic-api, --model, --profile <nombre>, --ideas N, --strict también falla si el plan descartó ideas, --out deja el JSON en tmp/eval-social/; fake no gasta cuota; con claude-cli o anthropic-api lo corre el operador)
pnpm -s cli import <xlsx> --media <carpeta|zip>  # carga propiedades: sube la planilla y los medios directo a R2 y espera (con pnpm dev corriendo; --dry-run simula por el mismo camino; --no-wait)
pnpm -s cli listings     # propiedades cargadas (detalle: cli listing <id>; historial: cli imports)
pnpm -s cli prepare <id_propiedad>  # prepara fotos, portada, reel y textos y espera (con pnpm dev; --no-texts, --replace-edits, --no-wait)
pnpm -s cli content <id_propiedad>  # textos por canal con su revisión (--platform instagram|portal|marketplace, --json)
pnpm -s cli approve <id_propiedad>  # aprueba los textos sin errores (--platform, --undo para quitar la aprobación)
pnpm -s cli publish <id_propiedad>  # publica y espera: carrusel y reel, el aviso con --platform portal, o el formulario de Marketplace con --platform marketplace (espera el formulario listo y el enlace; tú haces Siguiente y Publicar) (en live pide confirmación; --yes, --no-wait)
pnpm -s cli publications [<id_propiedad>]  # estado, modo, enlace y, en Portal, el estado en Mercado Libre y el vencimiento; en Marketplace, el precio en pesos con la UF usada (--events; publications cancel|retire <id>; retire --delete borra un post de LinkedIn o X por la API con la cuenta en modo api, solo en live; TikTok se borra a mano en la app)
pnpm -s cli publications pause|resume|close|sync <id>  # Portal: pausa, reactiva, cierra (en live pide confirmación; --yes) o pide leer el estado en Mercado Libre
pnpm -s cli publications update|relist <id>  # Portal: manda al aviso el precio, los atributos o el texto nuevos, o republica uno vencido o cerrado (en live pide confirmación; --yes)
pnpm -s cli schedule <id_propiedad…> --at "2026-10-19 10:00"  # programa en hora de Chile (--platform, --spacing <min>; --publication <id> para una sola; en live pide confirmación, --yes); unschedule <id> la desprograma
pnpm -s cli agenda       # lo pendiente de avisos y posts (atrasadas, te toca, atascadas, fallas, resultado dudoso, tareas a mano, espera tu revisión, aprobadas sin publicar, por vencer, cuentas por reconectar, próximas, respaldo) con el comando de cada una (--broker, --json)
pnpm -s cli tracking     # cada propiedad y cada post por plataforma (--broker, --archived, --json)
pnpm -s cli listing ready|pause|resume|reopen|archive <id_propiedad>  # la propiedad manda sobre sus publicaciones; listing close <id_propiedad> --reason vendida|arrendada|retirada (pide confirmación; --yes)
pnpm -s cli listing music <id_propiedad> <pista|ninguna>  # la música del reel (F9.5-T19: calm-piano, sunny-side-up, champ-de-tournesol, serenade-guitar, up-in-the-sky; se aplica al preparar: prepare <id> --no-texts); en un post, post edit <id> --music <pista|ninguna> (los videos se rehacen solos)
pnpm -s cli listing page <id_propiedad> [on|off] [--slug <nombre>] [--tour-url <url>|ninguno] [--aerial <id_medio>|ninguno] [--approx-area <lat,lng[,radio]>|ninguna] [--allow-no-contact]  # (F13, ADR-0047) la página pública /p/<nombre> de la propiedad: sin on|off ni opciones muestra su estado y su enlace; con opciones las guarda sin encenderla ni apagarla; on la enciende (es publicar: pregunta antes, --yes; Claude no la enciende sin instrucción del operador en el chat, D2); off la apaga. En el panel, el bloque «Página pública» del detalle
pnpm -s cli listing tour <id_propiedad> [list|add <archivo.spz> --name "Exterior" [--camera x,y,z --target x,y,z] [--flip]|edit <id_vista> [--name] [--camera …|ninguna] [--flip|--no-flip]|order <id_vista…>|remove <id_vista> [--yes]]  # (F13 §4.5, ADR-0050) el recorrido 3D propio: escaneos SPZ de Scaniverse como vistas de la página pública (hasta 8, 60 MB cada una); add revisa la cabecera, calcula el sha256 y sube directo a R2; la cámara parte donde digas (cerca de donde estaba el teléfono). En el panel, «Recorrido 3D propio» dentro del bloque «Página pública» («Ver y elegir el inicio»). El CORS del bucket debe aceptar GET (storage:check avisa)
pnpm -s cli brokers auto-publish <slug> on|off  # publicación automática del corredor (pregunta siempre; --yes)
pnpm -s cli brokers live <slug> on|off  # el modo en vivo de la marca (F9.5-T22, ADR-0036; la segunda llave: publica de verdad solo con el servidor en PUBLISH_MODE=live y la marca encendida; solo el administrador y solo corredores propios; pregunta siempre, y encender exige --confirm <slug>, --yes no basta; lo corre el operador, nunca Claude)
pnpm -s cli brokers create|edit|show|logo|template  # corredores: crear (--slug --name --brand --color …; --kind brand crea una marca, F9), editar la marca (--own/--not-own y --cap/--no-cap, solo el administrador), su lista de alta, el logo (PNG, JPEG o WebP) y su planilla (--out, --force)
pnpm -s cli brokers delete <slug> [--confirm <slug>]  # (administrador; F9.5-T14, ADR-0035) sin --confirm muestra lo que se borra; con --confirm igual al slug (--yes no basta) borra el corredor y todo lo suyo en una transacción y después sus archivos en R2, y dice lo que quedó pendiente. Se niega con publicaciones publicándose, programadas, esperando el clic o dudosas. No se deshace: respaldo antes (pnpm db:backup). Borra datos: lo corre el operador, nunca Claude contra un servidor o base que no sea de prueba
pnpm -s cli post create "<tema>" [--brief] [--kind text|image|carousel|video] [--pillar] [--date "AAAA-MM-DD HH:MM"] [--broker <slug>]  # un post de una marca (F9) en borrador; post list (--broker, --status, --from/--to AAAA-MM-DD, --json) y post show <id> (medios y variantes, textos por red e idioma con su revisión, publicaciones con su comando; --json)
pnpm -s cli post upload <id> <archivos…>  # sube fotos o videos del post directo a R2 (sha256 en streaming, avance, reintento; repite complete hasta que no falte nada; las URLs no se imprimen)
pnpm -s cli post media-remove <id> <id_medio> [--yes]  # (2026-11-21) quita una foto o un video del post con sus variantes y archivos (pregunta antes; no se deshace); se niega si una publicación programada, publicándose, esperando el clic, publicada o dudosa lo usa, y a las aprobadas o fallidas se les quita; en el panel, «Quitar» bajo cada medio
pnpm -s cli post media-language <id> <id_medio> en|es|todos  # (ADR-0042) el idioma de una foto o un video del post (post upload --language en|es lo marca al subir): en X, LinkedIn, Discord y TikTok cada texto lleva lo de su idioma y lo de todos; en Instagram, todo en un carrusel, primero lo del idioma del texto; con textos aprobados se niega (POST_MEDIA_IN_USE: quita la aprobación antes)
pnpm -s cli post media <id> [--card [--format 4:5|1:1|9:16] [--composition announce|explain] [--language es|en|all] [--replace] | --stock "<búsqueda>" [--pick <n>] [--people] | --ai "<indicación>"]  # (F9.5-T25, ADR-0038) consigue imágenes para un post sin medios y espera: sin opción, lo disponible y lo que falta; --card tarjetas de la marca (un post de video, su video), US$0, de un idioma cada pedido (--language; all, las de cada idioma) y cada texto se publica con las de su idioma; --stock lista la biblioteca de Pixabay (sin personas) y --pick elige; --ai una imagen con IA (gasta, con tope por marca; cli usage la muestra aparte). Quedan como medios del post. Sin PIXABAY_API_KEY o GEMINI_API_KEY, esa fuente dice qué falta (--no-wait)
pnpm -s cli post draft <id>  # pide a la IA un texto por red e idioma y espera (--replace-edits, --no-wait); con --platform <red> [--language es|en] [--guidance "<qué cambiar>"] rehace solo ese texto (la indicación, hasta 300 caracteres, guía forma y tono, nunca hechos; respeta el tope de IA), o con --missing redacta solo lo que falta de esa red; post edit <id> --platform <red> [--language es|en] (texto por --file o la entrada estándar; --hashtags), y del post mismo --platforms x,linkedin|todas (una red agregada a un post ya redactado: la IA redacta solo esa al guardar), --date "AAAA-MM-DD HH:MM"|ninguna (con publicaciones programadas, sugiere el post schedule para moverlas; nunca las mueve), --brief, --x-link/--no-x-link (permite o quita un enlace en el texto de X: US$0,20 en vez de US$0,015) y --languages es|es,en|marca (los idiomas de este post; un idioma quitado no se redacta y sus textos sin aprobar se ocultan); post approve <id> [--platform] [--language] [--undo]
pnpm -s cli post approve-week [--broker <slug>] [--start AAAA-MM-DD]  # (F9.5-T27) «Aprobar la semana»: muestra los posts aceptados de la semana (sin --start, la de mañana) y aprueba los textos sin errores y programa cada post a su fecha; nunca publica en el momento ni pisa lo ya programado, fallido o desprogramado; con la marca en vivo pide confirmación (--yes); dice lo que no pudo y por qué (--json)
pnpm -s cli post publish <id> [--platform <red>]  # publica ya y espera (en vivo pide confirmación; --yes, --no-wait); post schedule <id> --at "AAAA-MM-DD HH:MM" [--platform …] (hora de Chile; en vivo pide confirmación); sin --platform, solo las redes del post; post archive <id>
pnpm -s cli plan [--broker <slug>] [--days 14] [--platform x,linkedin] [--count N] [--start AAAA-MM-DD] [--guidance "<texto>"]  # la IA propone ideas con fecha para la marca y espera (--no-wait); --guidance dice qué quieres que trate (hasta 500 caracteres; guía temas y tono, los hechos salen del perfil); con el perfil vacío avisa antes; imprime las ideas por semana con su id; plan show <id> (con el pedido; --json), plan list (--broker, --json)
pnpm -s cli post accept|discard <id_idea>  # una idea del plan: aceptar (pasa a borrador y la IA redacta sus textos; sin esperar, o --wait espera esa redacción; post draft pide otra y gasta IA) o descartar (no se vuelve a proponer en 60 días); nada se publica sin aprobar y programar
pnpm -s cli brand ready [--broker <slug>]  # (F9.5-T27) la lista «Lista para publicar a diario» (la misma de Cuentas): modo de la marca, el worker (solo para el administrador), tope de IA y de imágenes con IA y, por red, la cuenta, la prueba de entrada (solo lo anotado en docs/integraciones/) y lo propio de la red (tope de X, LinkedIn a mano, borrador de TikTok), con qué falta y el comando; solo lee (--json)
pnpm -s cli brand show|edit [--broker <slug>]  # el perfil editorial de una marca (F9): show legible o --json; edit con una opción por campo (--languages, --audience, --pillar "clave|nombre|peso|descripción", --fact/--add-fact, --avoid/--add-avoid, --cadence "red/posts/días/horas/espacio", --remove-cadence, --hashtags (los que siempre van al final en Instagram, X, LinkedIn y TikTok, con los fijos de la marca), --hashtags-language "es:#ia #chatgpt" (repetible; los que van solo en los textos de ese idioma, 2026-11-21), --ai-hashtags si|no|auto (si la IA agrega otros; por defecto no cuando hay hashtags que siempre van)) o --file <perfil.json>; lo demás queda como estaba
pnpm -s cli brand knowledge show|edit [--broker <slug>] [--stance <texto>] [--tone <texto>] [--file <conocimiento.json>]  # (F9.7 B1, ADR-0043) qué transmite la marca, su tono y hasta 10 ejemplos que gustan (guía de forma, nunca de hechos); show --json para editar y cargar con --file
pnpm -s cli brand update add --project <p> [--date AAAA-MM-DD] --text <t> | list [--archived] | archive <id>  # (F9.7 B1) las novedades de los proyectos: fuente de hechos de la IA (ve las de 90 días, hasta 20); archivar las saca
pnpm -s cli brand propose --file <notas.txt> [--no-wait]  # (F9.7 B2) la IA lee un texto largo (o la entrada estándar) y propone novedades y hechos; gasta IA de la marca (con su tope); brand proposals [--json] las lista, brand proposals accept <id> [--text --project --date --as update|fact] | discard <id>; nada entra sin aceptar
pnpm -s cli brand style show|edit --file <estilo.json>|preview [--theme 1-4] [--composition announce|explain] [--format 4:5|1:1|9:16] [--out muestra.png]  # (F9.7 B4) el estilo de las imágenes de la marca (colores, fuentes, logo y hasta 4 temas que se rotan; AgentPey: docs/marca/agentpey/estilo.json); preview guarda una lámina de muestra
pnpm -s cli post cards-text <id> [--language es|en] [--file láminas.json] [--json]  # (F9.7 B5) los textos de las láminas (titular y subtítulo de cada una) con su revisión; con --file y --language los reemplaza (ya no los pisa una redacción nueva)
pnpm -s cli post pdf <id> [--language es] [--out carrusel.pdf]  # (F9.7 B7) las láminas JPEG de un idioma en un PDF para LinkedIn (se ve como carrusel)
pnpm -s cli users list|invite|reset|disable|enable  # usuarios (administrador): invite --email --name --broker <slug>|--admin; el enlace va al portapapeles, nunca a la pantalla (no lo pegues en el chat)
pnpm -s cli usage [--month AAAA-MM]  # el gasto de IA del mes por corredor (estimado), con su tope; aparte, las imágenes con IA (F9.5-T25)
pbpaste | pnpm -s cli publications confirm <id> --url-stdin  # Marketplace o una red a mano (aviso o post): lo publicaste (el enlace no se imprime; LinkedIn también `publications confirm <id> --no-url`, sin enlace); publications not-published <id> si no
pnpm -s cli publications resolve <id> --published [--url-stdin]|--not-published  # una publicación (aviso o post) que no se sabe si salió (outcome_unknown): la dices tú después de mirar la red; nunca se reintenta sola
pnpm -s cli publications retry <id>  # publica ya o reintenta una publicación por su id, de un aviso o un post (en vivo pide confirmación; --yes)
pnpm -s cli accounts     # cuentas y vencimiento, y las redes que faltan con su comando (guía de las redes de F9 en docs/08-guia-operador.md; pbpaste | pnpm -s cli accounts connect instagram --broker <slug> --token-stdin; Mercado Libre: accounts connect mercadolibre --broker <slug> y después pbpaste | … --url-stdin (en el servidor con su dominio, el botón del panel); Marketplace: accounts connect marketplace --broker <slug> abre Chromium para iniciar sesión a mano (lo pide el operador; solo corredores propios y no en producción, donde es a mano para todos), o --manual activa Marketplace a mano; Discord: pbpaste | pnpm -s cli accounts connect discord --broker <slug> --webhook-stdin guarda cifrada la URL del webhook del canal, sin imprimirla (S5 antes de publicar de verdad); LinkedIn: accounts connect linkedin --broker <slug> abre el OAuth en el navegador con la sesión del panel (la cuenta nace a mano; S2 y S3 antes de publicar de verdad); TikTok: accounts connect tiktok --broker <slug> abre el inicio de Login Kit en el navegador (con la sesión del panel), el video va como borrador a la bandeja y se confirma con el enlace (S6 antes de publicar de verdad); accounts mode <id> manual|api cambia cómo publica una cuenta de LinkedIn, X, Discord o TikTok (administrador; pregunta antes de api, --yes); Instagram a mano de una marca (F9.6, ADR-0041): accounts connect instagram --broker <slug> --manual --handle <usuario> (sin token; solo marcas; se niega si la cuenta por la API que reemplaza tiene publicaciones por salir); accounts refresh <id> [--force]; accounts disconnect <id> pide confirmación, --yes)
pnpm -s cli accounts connect x --broker <slug>  # X (F9-T16): imprime y abre el inicio del OAuth con PKCE (con la sesión del panel en el host de X_REDIRECT_URI: en el Mac, 127.0.0.1); accounts spend-limit <id> <dólares> fija el tope de gasto del mes (administrador; por defecto US$10). Contra simulaciones: S4 antes de publicar de verdad en X
pnpm -s cli listing keyword <id_propiedad> [<PALABRA>|ninguna] [--on|--off]  # (F13 etapa 2, ADR-0049) la palabra clave de Instagram de la propiedad: quien la comenta recibe por privado el enlace de su página pública (nace apagada; encender pregunta, --yes; --media <id> un solo post; --text-file con {titulo} y {enlace})
pnpm -s cli accounts replies <id> [on|off] [--cap N] [--firma <nombre>] [--leads on|off] [--subscribe]  # las respuestas automáticas de Instagram de una cuenta (administrador; pregunta siempre). La tercera llave: un mensaje sale de verdad solo con PUBLISH_MODE=live, la marca encendida y esto encendido; encenderlo lo corre el operador, nunca Claude. --leads on espera la revisión del abogado; --subscribe suscribe la cuenta al webhook (habla con Meta)
pnpm -s cli ig messages|conversations|show <id>|return <id>  # el registro del día (sin el texto de la persona), las conversaciones que pasaron a ti, una con su texto (dato personal) y devolverla a lo automático
pnpm -s cli ig simulate --broker <slug> comment|dm "<texto>"  # inventa un comentario o un mensaje y recorre el flujo en simulación (para probar y la demo; con la marca en vivo se niega)
pnpm -s cli accounts connect youtube --broker <slug>  # YouTube (F9.8, ADR-0045; solo marcas propias y el administrador): abre el inicio del OAuth de Google en el navegador con la sesión del panel (scope youtube.force-ssl; elige el canal de la marca); los videos suben no listados; accounts youtube-privacy <id> public|unlisted|private cambia la privacidad de la cuenta (pregunta antes de public, --yes; public solo después de E3); desconectar revoca el acceso en Google. Contra simulaciones: E2 y E3 antes de publicar de verdad (docs/integraciones/youtube.md §8)
```
(Los comandos existen desde F0; si alguno falta, la tarea que lo introduce debe crearlo.)

## Glosario (español → código)
corredor → `Broker` · marca → `Broker` con `kind = brand` (solo publica posts, F9) · post (contenido de marca) → `Post` · propiedad/aviso → `Listing` · medio (foto/video) → `Media` · texto generado → `Content` · publicación (aviso × cuenta × formato: carrusel, reel o aviso en Portal) → `Publication` · cuenta conectada → `PlatformAccount` · campo configurable → `FieldDefinition` · carga → `ImportRun`.

## Reglas de trabajo (obligatorias)
1. **Spec primero.** No implementes nada que no esté en el spec aprobado de la fase. Si falta algo, propónlo y actualiza el spec antes.
2. **Una tarea, o un lote de tareas relacionadas, a la vez** (desde 2026-10-09: tareas de la misma zona van juntas), en su propia rama `<tipo>/<id-tarea(s)>-<resumen>` (ej. `feat/f4-t21-t22-panel-portal`), con commits Conventional Commits. Desde 2026-10-19 (F9) pueden ir varias ramas en paralelo, cada una en su worktree y con un agente: **como máximo 3 con código a la vez**, sin tocar los mismos archivos calientes (esquema y migraciones, `enums.ts`, `permissions.ts`, `apps/api/src/access.ts`, los `index.ts` que reexportan) y **nunca dos `pnpm check` completos a la vez** (la Mac de 8 GB): en paralelo, cada rama corre solo las pruebas y el typecheck de sus paquetes y el juez es la CI.
3. **Planifica antes de editar:** para tareas de más de un archivo, presenta el plan (archivos, pasos, tests) y espera el OK del operador, salvo su aprobación permanente (desde 2026-10-01: aplica tu recomendación y cuéntale después; las preguntas de sus cuentas o de producto sí se hacen).
4. **Tests con el código:** el caso de uso o adaptador nuevo viene con sus tests en el mismo commit. Nunca debilites un test para que pase.
5. **`pnpm check` en verde** antes de dar una tarea por terminada (una vez; se repite solo si falla por "timed out" de PGlite o del panel). Para una rama que corrió en paralelo, vale el `check` de la CI en verde sobre su último commit. La CI de GitHub corre en un clon limpio y el merge la exige en verde sobre el último commit.
6. **Documentación viva:** si el código cambia algo documentado, actualiza el doc en el mismo PR. Al terminar la tarea, actualiza `docs/ESTADO.md`.
7. **Decisiones estructurales → ADR** (`/adr`). No cambies stack, patrones ni contratos en silencio.
8. **Dependencias:** solo las del stack. Una nueva requiere justificación en el PR.
9. **Si algo es ambiguo, pregunta.** Mejor una pregunta que una suposición cara.

## Reglas de seguridad (no negociables)
- `PUBLISH_MODE=dry-run` por defecto. **Nunca** cambies a `live` ni publiques de verdad sin instrucción explícita del operador en el chat. Desde F9.5-T22 (ADR-0036) el modo en vivo tiene **dos llaves**: el servidor en `PUBLISH_MODE=live` y la marca encendida (`brokers.live_enabled`, `brokers live <slug> on`, solo corredores propios). **Nunca** enciendas una marca (CLI, panel, API, SQL ni seed) ni cambies `PUBLISH_MODE` en ningún servidor sin instrucción explícita del operador en el chat; el modo de una publicación sale solo de `effectivePublishMode` (core), y un test falla si algo más lee el modo del servidor para decidirlo. En `dry-run`, Portal puede leer de Mercado Libre y validar sin publicar (ADR-0016), nunca crear ni cambiar un aviso.
- Respuestas en Instagram (F13 etapa 2, ADR-0049): un mensaje automático sale de verdad solo con **tres llaves** (el servidor en `live`, la marca encendida y `accounts replies <id> on`). **Nunca** enciendas las respuestas de una cuenta, una palabra clave (`listing keyword … --on`), `--leads on` ni la suscripción al webhook sin instrucción explícita del operador en el chat, ni corras las pruebas R0 a R3: solo preparas los pasos y anotas lo que te cuenta.
- `pnpm ml:test-user` es la única escritura en Mercado Libre que no mira `PUBLISH_MODE` (crea un usuario de prueba con la cuenta real; la corre solo el operador, ADR-0015).
- Redes de los posts (F9): cada una publica de verdad solo después de su **prueba de entrada** (S1 a S6, spec F9 §4.8), que hace el operador a mano con su cuenta y su instrucción en el chat; hasta entonces, solo `dry-run`. Claude no ejecuta ni propone ejecutar S1 a S6: solo prepara los pasos y anota el resultado que le cuenta el operador. `pnpm social:smoke` (uno por red) no se construyó: si se construye, publica de verdad en una cuenta propia y, como `ml:test-user`, lo corre solo el operador, solo en cuentas o servidores de prueba y con su instrucción en el chat.
- Ningún test llama APIs reales de Instagram, Mercado Libre, Facebook, X, LinkedIn, Discord, TikTok ni Anthropic. Usa msw o fakes.
- No leas, muestres ni commitees `.env`. No loguees tokens ni secretos.
- La sesión de la CLI (`~/.agentsales/cli-session.json`) es del operador: úsala a través de la CLI, pero nunca leas ni muestres ese archivo. Los enlaces de invitación (`/invitacion#…`) son secretos: no los imprimas ni los pegues en el chat.
- No subas datos reales de clientes (`data/muestras/`) a git.
- Marketplace: nunca automatices el clic final (ni el de Siguiente), ni resuelvas o evadas captchas o verificaciones, ni disfraces la automatización. Conectar la cuenta de Marketplace y `pnpm fb:smoke` abren Facebook en cualquier modo, porque no publican (ADR-0017): los pide y corre solo el operador. No leas la carpeta de perfiles (`BROWSER_PROFILES_DIR`: guarda la sesión de Facebook); de `tmp/fb-smoke/` lee solo, y siempre con el permiso del operador en el chat: `summary.json` y los árboles que lista (`*.aria.yml`), y de una corrida de `--listing` los archivos de diagnóstico de su carpeta `fb-smoke-<id>/` (`formulario.aria.yml`, `control-faltante.aria.yml`, `listas-abiertas.aria.yml`, `errores-de-la-pagina.txt`); nunca las capturas `.png`.
- Nunca `git push --force` a `main` ni reescribas su historia.
- Desplegar es del operador (spec F8, D8): nunca corras `gh workflow run deploy.yml`, `gh workflow run worker-schedule.yml` (enciende la máquina del worker en Fly, F9.5-T24), `fly deploy`, `fly secrets`, `fly machine start/stop` ni otro comando que hable con Fly.io; preparas los archivos y la guía (`docs/10-despliegue.md`).

## Reglas editoriales de la IA (resumen)
Solo datos entregados; nunca inventar. Respetar `show_exact_address`. Precio con formato chileno (`UF 5.800`, `$650.000`). Sin requisitos discriminatorios. Detalle completo en `docs/04-formato-publicaciones.md`.

## Flujo con skills del proyecto
- `/estado` — dónde estamos y qué sigue (usar al abrir sesión).
- `/fase-plan N` — redactar o revisar el spec de la fase N.
- `/tarea FN-TXX` — ejecutar una tarea (o un lote: `/tarea F4-T21 F4-T22`) del spec de punta a punta.
- `/revisar` — revisión del diff actual con el subagente `revisor`.
- `/adr "título"` — registrar una decisión.
- `/fase-cerrar N` — verificar criterios, changelog y tag.

Subagentes: `arquitecto` (coherencia con ADRs y diseño), `revisor` (calidad, tests, seguridad), `integraciones` (investiga APIs externas y documenta).

## Definición de terminado (por tarea)
- [ ] Criterios "Hecho cuando" del spec cumplidos
- [ ] Tests nuevos o actualizados, y `pnpm check` en verde
- [ ] Docs afectados actualizados, y `docs/ESTADO.md` al día
- [ ] Commit(s) convencional(es) en la rama de la tarea o del lote
- [ ] Resumen al operador: qué cambió, cómo probarlo y siguiente paso
