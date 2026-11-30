# 07 · Checklist de cuentas y trámites (tareas del operador)

Cosas que **solo tú puedes hacer** (cuentas, aprobaciones, datos reales). Claude Code no las hace. Marca cada una al completarla. Las primeras son necesarias para F0; las demás pueden avanzar en paralelo mientras se desarrolla.

## Antes de F0

- [x] Node.js 26 instalado (`node -v`; ADR-0008)
- [x] pnpm 11 instalado (`npm i -g pnpm@11` o `brew install pnpm`; Node 26 ya no trae corepack)
- [x] Git configurado con tu nombre y correo
- [x] ffmpeg instalado (`ffmpeg -version`). Desde F2 debe ser **8.1 o más nuevo**, con ffprobe (viene con él): arma las fotos HEIC del iPhone. `pnpm -s cli doctor` lo revisa; si es viejo, `brew upgrade ffmpeg` (verificado 9.0.1 el 2026-10-03)
- [x] Claude Code instalado y con sesión iniciada con tu plan Max (`claude` → `/status`)
- [x] Repositorio en GitHub: `AgentSales`. Público desde 2026-09-30, con protección de `main`: el merge exige el check `check` de la CI
- [x] Proyecto en Neon (plan gratis, región AWS São Paulo) — pasos en `docs/09-alta-neon-r2.md`
  - [x] Copiar a `.env`: `DATABASE_URL` (conexión **directa**, sin `-pooler`, terminada en `?sslmode=require`)
- [x] Cuenta de Cloudflare con R2 activado (pide tarjeta: retención temporal de US$5, sin cobro dentro del plan gratis)
  - [x] Bucket privado `agentsales-media`
  - [x] Token S3 con permiso "Object Read & Write" limitado a ese bucket
  - [x] Copiar a `.env`: `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET`
- [x] Generar `APP_ENCRYPTION_KEY`: 44 caracteres aleatorios alfanuméricos con tu gestor de contraseñas (o `openssl rand -base64 32`)

## Antes de F1

Hecho el 2026-10-02: 3 propiedades de muestra (P001, P002 y P003, corredor `agentsales-pruebas`), usadas en las demos de F1.

- [x] Llenar `data/plantillas/plantilla_propiedades.xlsx` con 3 propiedades distintas y guardarla como `data/muestras/propiedades.xlsx`
- [x] Fotos y videos en `data/muestras/medios/P001/`, `P002/` y `P003/` (al menos una con video)
- [x] Llenar la hoja **Corredor** con tu marca de prueba, y poner el logo PNG en `data/muestras/medios/_marca/logo.png`

## Antes de F2 (contenido)

- [x] La CLI de Claude con sesión de tu plan (2026-10-03, con `claude auth login`): `claude auth status` debe decir `"loggedIn": true` (si no, abre `claude` y usa `/login`). `pnpm -s cli doctor` también lo revisa.
- [x] Una vez, en tu terminal: `pnpm llm:smoke` (2026-10-03: salida estructurada correcta, modelo `claude-sonnet-5`). Hace una sola llamada corta con un aviso inventado (descuenta del plan) y confirma que la CLI responde la salida estructurada. Cuéntale a Claude el resultado que imprime.
- [x] El Chromium de Playwright (instalado el 2026-10-03; desde F2-T09; una descarga de ~150 MB a `~/Library/Caches/ms-playwright`): `pnpm --filter @agentsales/media exec playwright install chromium`. Hay que repetirlo cuando se actualice Playwright; `pnpm -s cli doctor` lo marca como error si falta

## En paralelo, antes de F3 (Instagram) — empieza pronto, es lo más lento

- [x] Confirmar que tu Instagram es cuenta **profesional** (Empresa o Creador): lo es, categoría Emprendedor y vinculada a la página de Facebook AgentSales (2026-10-02)
- [x] Crear cuenta de desarrollador en developers.facebook.com
- [x] Crear una app de tipo **Empresa** y agregar el producto **Instagram** (API con inicio de sesión de Instagram): app `AgentSales-IG`
- [x] Agregar tu cuenta de Instagram como **tester** de la app y aceptar la invitación desde Instagram (aceptada el 2026-10-02). En la web en inglés: *Settings → App website permissions → Apps and websites → Tester Invites* (atajo: instagram.com/accounts/manage_access/)
- [x] Anotar el ID y la clave de la app de Instagram en `.env` (2026-10-03); renombrados a `INSTAGRAM_APP_ID` e `INSTAGRAM_APP_SECRET` (2026-10-05). Son el "Identificador de la aplicación de Instagram" y su clave (Casos de uso > Administrar mensajes y contenido en Instagram > Personalizar > Configuración de la API con el inicio de sesión de Instagram), no el identificador general de la app
- [x] Agregar al caso de uso los permisos `instagram_business_basic` e `instagram_business_content_publish` (pestaña "Permisos y funciones"; quedan "Listo para prueba", 2026-10-05)
- [x] Probar la dirección de retorno local: Meta rechaza `http://localhost` (2026-10-05). En F3 la cuenta se conecta con el token del botón **Generate token** (paso 2 de esa pantalla, con tu cuenta como tester de Instagram)
- [x] (2026-10-06: `✓`, Meta descargó la portada de P001 al instante; cuenta @vicentewoldec conectada con el token de Generate token) Antes de la prueba en `live` (demo de F3): con la cuenta conectada, `pnpm ig:smoke` en tu terminal. Le pide a Instagram que prepare una portada desde un enlace temporal de R2 y espera, **sin publicar nada** (lo preparado vence solo en 24 h). Cuéntale a Claude lo que imprime: `✓` o el código del error
- [x] Prueba en `live` de la demo de F3 (2026-10-06): P002 publicada en @vicentewoldec (carrusel y reel), borrada a mano y marcada como retirada
- [ ] Desde el 2026-10-07 a las 16:31 (hora de Chile): el refresco del token (cuéntale a Claude y lo corre contigo); falta también confirmar si la portada del reel fue el cuadro del segundo 1
- [ ] (Para terceros, en F8) Verificación del negocio y App Review de `instagram_business_content_publish`: ver "Antes de F8"

## En paralelo, antes de F4 (Portal Inmobiliario)

Detalle en `docs/integraciones/mercadolibre.md` (§2, §3 y §8) y en el spec F4 (§4.2, D15). Nada de esto bloquea empezar F4: hasta T09 todo se prueba con simulaciones; T10 (`ml:smoke`) necesita la cuenta conectada.

- [x] Crear tu cuenta en Mercado Libre Chile (mercadolibre.cl) con tus datos reales: la app solo se puede crear con los datos del titular validados
- [x] Crear una app en el DevCenter de Mercado Libre (developers.mercadolibre.cl > Mis aplicaciones > Crear nueva aplicación; antes pide **vincular** la cuenta). Hecho el 2026-10-08: "AgentSales VW Portal", con Refresh Token marcado y las unidades Mercado Libre y VIS (detalle en la nota, §3.2.1):
  - [x] Dirección de retorno (redirect URI): el panel **rechaza** `https://localhost/oauth/mercadolibre/callback`; quedó `https://agentsales.test/oauth/mercadolibre/callback` (`.test` no existe en internet), anotada también en `ML_REDIRECT_URI`. `http://` no sirve (Mercado Libre lo exige y `.env` la rechaza)
  - [x] **PKCE desactivado** (si se activa, Mercado Libre lo exige y F4 no lo usa)
  - [x] Scopes de lectura, escritura y `offline_access` (el flujo "Refresh Token"), y el permiso funcional "Publicación y sincronización" en lectura y escritura (se comprueba al conectar: sin `write` y `offline_access` la conexión falla con `ML_PERMISSION_DENIED`)
  - [x] Unidades Mercado Libre y VIS (Vehículos, Inmuebles y Servicios), sin Mercado Pago
- [x] Anotar `ML_APP_ID` y `ML_CLIENT_SECRET` en `.env`, y `ML_REDIRECT_URI` solo si registraste otra dirección que la de por defecto (`https://agentsales.test/oauth/mercadolibre/callback` desde el 2026-10-08) (nunca se pegan en el chat). `pnpm -s cli doctor` avisa si falta el par y muestra la dirección de retorno que usa. `ML_SITE_ID` ya no se usa (el sitio es fijo, Chile): si la tienes con `MLC` se ignora, y con otro valor `.env` da error; puedes borrarla
- [x] Revisar el precio del paquete de publicación de inmuebles (`silver`): `ml:smoke` (2026-10-08) leyó 31 paquetes de 30 días, desde 5 publicaciones a 1,32 (precio sin moneda, probablemente UF) hasta 24.000; tu cuenta no tiene ninguno (nota §12.4). **No se paga** (tu decisión, 2026-10-08): la simulación lo toma como advertencia (D14) y la prueba real usa un usuario de prueba (D15)
- [ ] Confirmar que el corredor `agentsales-pruebas` tiene WhatsApp en la hoja Corredor: Mercado Libre lo exige y sale en el aviso (D5). La copia de Google Sheets lo tiene; falta que llegue a la base (reimportar la planilla con la hoja Corredor completa)
- [x] Conectar la cuenta (2026-10-08: `VICENTEWOLDE`, cuenta `normal`, al corredor `agentsales-pruebas`, con `offline_access`, `read`, `write` y `urn:ml:{all,mktp,vis}:publish-sync:/read-write`): `pnpm -s cli accounts connect mercadolibre --broker <slug>` (con `pnpm dev` corriendo), autorizar con la cuenta administradora, copiar la dirección que queda con error de conexión y correr `pbpaste | pnpm -s cli accounts connect mercadolibre --broker <slug> --url-stdin`
- [ ] Usuario de prueba de Mercado Libre para la prueba en `live` (D15). Paso a paso revisado en la doc el 2026-10-09 (detalle en la nota, §8 punto 2). La clave del usuario de prueba va **solo a tu gestor de claves**: nunca al chat, al repo ni a los logs.
  1. [ ] **Crear el usuario.** Mercado Libre lo crea con el token de tu cuenta real, que AgentSales guarda cifrado. Córrelo en la terminal de tu Mac, desde `~/dev/AgentSales` (no necesita `pnpm dev`): `pnpm ml:test-user --broker agentsales-pruebas`. Primero vacía tu portapapeles (así revisa que funciona). Muestra el id y el apodo (`TESTUSER…`) y deja la clave en el portapapeles. Pega de inmediato la clave, el id y el apodo en tu gestor de claves. No se pueden recuperar: si los pierdes, se crea otro (hasta 10 por cuenta). Si pasa 60 días sin uso, Mercado Libre lo borra
  2. [ ] **Entrar con el usuario de prueba** a mercadolibre.cl en una **ventana privada** (así no se mezcla con tu cuenta real). Si pide verificar el correo, el código son los últimos 6 dígitos del id (si no sirve, los últimos 4)
  3. [ ] **Registrarlo como inmobiliaria**, en esa ventana: Ayuda > Configuración de mi cuenta > Registrarme como empresa, concesionaria e inmobiliaria > Como inmobiliaria
  4. [ ] **Pedir la activación a soporte** en su formulario (el enlace está en la nota, §10): tu correo y tu nombre (ahí llega la respuesta), organización "AgentSales (pruebas, Chile MLC)", Requerimiento **"Activar usuario"**, "ID de usuario a activar" = el id del usuario de prueba y "¿Registraste este usuario como inmobiliaria?" = Sí. La doc no dice cuánto tarda. Cuéntale a Claude la fecha para anotarla en ESTADO
  5. [ ] **Contratar el paquete sin cargo**, cuando soporte confirme: con el usuario de prueba (ventana privada), Mi perfil > Ventas > Resumen > Paquetes de publicación > Contratar (o mercadolibre.cl/seller-packs/publications). Elige uno chico de "Publicaciones Plata" y confirma; sin destaques. Con el usuario de prueba no se cobra: **confirma que el total sea $0; si aparece un precio, detente.** **Nunca lo hagas con tu cuenta real: ahí sí cobra.** Si no ves la sección, la activación aún no llega
  6. [ ] **Conectarlo al corredor `agentsales-pruebas`** (reemplaza tu cuenta real en ese corredor; para volver, la reconectas igual). Con `pnpm dev` corriendo: `pnpm -s cli accounts connect mercadolibre --broker agentsales-pruebas`. Si el enlace se abre solo en tu navegador de siempre, ciérralo sin autorizar y pégalo en la ventana privada del usuario de prueba. Autoriza, copia la dirección completa que queda con error de conexión (vale 10 min) y corre `pbpaste | pnpm -s cli accounts connect mercadolibre --broker agentsales-pruebas --url-stdin`
  7. [ ] **Verificar** en **Cuentas** del panel (o `pnpm -s cli accounts`): Mercado Libre de `agentsales-pruebas` conectada con el apodo `TESTUSER…`, no `VICENTEWOLDE`. Después, `pnpm ml:smoke --listing P001`: con el paquete, Mercado Libre ya revisa el aviso completo (cuéntale a Claude lo que imprime)
- [x] `pnpm ml:smoke` (F4-T10), corrido el 2026-10-08: no publica nada; lo leído quedó en la nota de Mercado Libre (§12). El aviso de prueba usó un contacto de muestra porque el corredor aún no tiene WhatsApp

## Antes de F5 (Marketplace)

- [ ] Perfil de Facebook personal con Marketplace habilitado (sin restricciones previas): en Facebook, Perfil → Estado del perfil → Marketplace. Es tu propia cuenta (spec F5, D2): Meta pide una sola cuenta por persona y no dar acceso a otros, y si restringe la automatización, la restricción cae sobre ella
- [x] Límite diario de publicaciones: 3 por cuenta (spec F5, D8; 2026-10-09)
- [ ] Token de la API BDE del Banco Central para el valor de la UF (gratis, inmediato; `docs/integraciones/uf.md` §3.1): crear la cuenta en la BDE, en la página de la API aceptar los términos y pulsar "Activar el uso de la API", copiar el token en "Mi Cuenta" → "Apikey Token" y dejarlo en `.env` como `BCCH_API_TOKEN` (con `pbpaste`; no me lo muestres). Dura 1 año: anota cuándo vence. Con el lote B, `pnpm uf:smoke`
- [ ] Que el corredor `agentsales-pruebas` tenga **3 arriendos de casa o departamento** en la planilla: el formulario de Marketplace es solo de arriendo y solo ofrece los tipos Casa y Apartamento o piso (entre los tuyos). Las ventas no van a Marketplace: Facebook en Chile solo tiene el formulario de arriendo (confirmado el 2026-10-13)
- [x] `pnpm fb:smoke --broker agentsales-pruebas --menus` (2026-10-13): guardó el formulario real ("Nueva vivienda", solo de arriendo, sin menú de operación) y el menú de tipos que abriste a mano
- [x] Con el lote C (la CLI, con `pnpm dev` corriendo): `pnpm -s cli accounts connect marketplace --broker agentsales-pruebas` (conectada el 2026-10-14 como "Facebook de Vinny"). Se abre una ventana de Chromium: inicias sesión a mano (también la verificación, si la pide) y la CLI espera hasta ver la sesión (hasta unos 11 min). Abre Facebook aunque estés en simulación: no publica nada

## Antes de F6 (calendario y seguimiento)

- [x] Cliente de Postgres para el respaldo local de la base (spec F6 §4.11, nota `docs/integraciones/neon-backup.md`): `brew install libpq`. Queda en `/opt/homebrew/opt/libpq/bin` (no entra solo al `PATH`); con el lote del respaldo, `doctor` dice si sirve y si su versión alcanza a la de Neon
- [ ] Saber que el calendario funciona **con el worker encendido** (`pnpm dev`): lo programado con el worker apagado sale al encenderlo si el atraso es de 12 h o menos; si no, queda "atrasado" esperando tu decisión (spec F6, D2)

## Antes de F7 (terceros)

- [x] API key de Anthropic en console.anthropic.com, en `.env` como `ANTHROPIC_API_KEY` (2026-10-17; vence el 2026-12-31). Al crearla: sin vencimiento, o anota la fecha y renuévala antes (una clave vencida da `LLM_AUTH_REQUIRED` en la IA de los corredores). Después, `pnpm llm:smoke --provider anthropic-api` (gasta centavos)
- [x] **Límite de gasto mensual en la consola de Anthropic** (2026-10-19: US$ 20 al mes) (Settings → Limits): el tope por corredor de AgentSales solo cubre lo que AgentSales anota; el de la consola corta todo si algo se dispara
- [ ] **Un corredor en Instagram (D16, evaluador de Meta):** en developers.facebook.com, tu app `AgentSales-IG` → Roles de la app → Roles → agregar a la persona como **Instagram Tester** con su usuario de Instagram (su cuenta debe ser profesional). Ella acepta en Instagram (web: *Configuración → Permisos de apps y sitios web → Invitaciones de evaluador*, atajo instagram.com/accounts/manage_access/). Después, **en persona y en tu Mac**, abre en el panel de Meta la pantalla de **Generate token**, que la persona inicie sesión con su Instagram, copia el token y córrelo como hoy: `pbpaste | pnpm -s cli accounts connect instagram --broker <slug> --token-stdin`. Antes de publicar en vivo, `pnpm ig:smoke --broker <slug>` (que Meta acepte la cuenta de un evaluador es NO VERIFICADO)
- [ ] Primer corredor piloto confirmado

## Antes de F8 (en internet)

Spec: `docs/specs/fase-8-en-internet.md` (modo demo en Fly.io con Neon gratis, en `agentsales.agentpey.com`). Ningún secreto va al chat: los pegas tú con `pbpaste` o en el panel de cada servicio.

**Antes del lote B (desarrollo separado de producción, §4.6):**
- [x] **Rama `dev` en Neon** (2026-10-18) (consola de Neon → Branches → New branch, desde la principal) y su `DATABASE_URL` directa en el `.env` del Mac. La de hoy pasa a `.env.production` (archivo nuevo en la raíz, fuera de git)
- [x] **Otra `APP_ENCRYPTION_KEY` para desarrollo** en `.env` (2026-10-18) (la de hoy se queda en `.env.production` y en tu gestor de claves: sin ella no se leen los tokens de producción)
- [x] **`pnpm db:dev-scrub`** (2026-10-18: borró las 2 credenciales copiadas, Instagram y Portal) (con la rama y la clave nueva en `.env`, **antes de cualquier `pnpm dev`**): borra las credenciales copiadas en la rama y deja esas cuentas desconectadas, así el Mac nunca renueva el token de Mercado Libre de producción. Usa solo `.env` (con `ENV_FILE` se niega), compara con `.env.production` sin mostrarlo y se niega si la base o la clave son las mismas, o si la clave de `.env` abre alguna credencial (sería producción). Muestra la base (sin contraseña) y cuántas cuentas borra, y pregunta (`--yes` para no preguntar). Correrlo dos veces no hace nada la segunda. Para usar una cuenta en desarrollo, se conecta de nuevo (con la clave de desarrollo)
- [x] **Bucket `agentsales-media-dev`** (2026-10-18; `pnpm storage:check` pasó; la regla de CORS: solo `PUT`, con las cabeceras `content-type` y `x-amz-checksum-sha256`) en R2 con su token "Object Read & Write" limitado a él, en `.env`; y en los dos buckets una **regla de CORS** que acepte `PUT` desde el panel (`http://localhost:5173` en el de desarrollo y `https://agentsales.agentpey.com` en el de producción). `pnpm storage:check` la revisa

**Al terminar el lote B (subidas directas a R2):**
- [x] `pnpm db:dev-scrub` (arriba), y después **`pnpm storage:check`** de nuevo (2026-10-18: pasó entero; R2 rechazó el contenido alterado con 400, otro largo con 403, y el CORS respondió 204): ahora también sube con una URL prefirmada, comprueba que R2 rechaza un archivo alterado (lo NO VERIFICADO de la nota de R2) y revisa la regla de CORS desde `http://localhost:5173`
- [x] **El bucket de producción** (2026-10-18: pasó; CORS 204 desde el dominio): `ENV_FILE=.env.production pnpm storage:check --origin https://agentsales.agentpey.com` (revisa su CORS con el dominio; no toca la base)
- [x] **Una carga real de prueba desde el panel** (2026-10-18, en Chrome con una carpeta; F8-T07, con `pnpm dev` y el bucket de desarrollo): Claude avisa antes de levantar `pnpm dev`

**Antes del primer despliegue (T21):**
- [x] **Cuenta de Fly.io** (2026-10-19) con tarjeta (cobra por segundo encendido: unos US$ 0,56 por día de demo) y su token de despliegue en los secretos de GitHub (`FLY_API_TOKEN`, vence en 6 meses: renovar antes de ~2027-04)
- [x] **El subdominio** (2026-10-19: registros `A` y `AAAA`, certificado emitido): en el DNS de `agentpey.com` (Vercel → Domains) el registro que pida Fly para `agentsales.agentpey.com` (`CNAME` o `A`/`AAAA`, y el de validación del certificado). No toca tu otro proyecto
- [x] **Bucket `agentsales-backups`** (2026-10-19) en R2 con su token propio limitado a él (solo lo tiene el worker; F8-T13). Sin CORS (nadie sube desde el navegador):
  1. **dash.cloudflare.com** → **R2 Object Storage** → **Create bucket**, nombre `agentsales-backups` (la ubicación, la misma de `agentsales-media`) → **Create bucket**
  2. **R2 Object Storage** → **Manage API tokens** (o **API Tokens**) → **Create API token**: permiso **Object Read & Write**, **Apply to specific buckets only** → `agentsales-backups` → **Create API Token**
  3. Copia el **Access Key ID** y el **Secret Access Key** a `.env.production` como `BACKUP_R2_ACCESS_KEY_ID=` y `BACKUP_R2_SECRET_ACCESS_KEY=` (en el editor, sin pegarlos en el chat). El bucket (`agentsales-backups`) y `BACKUP_TARGET=r2` ya van en `fly.toml`: **no** pongas `BACKUP_TARGET=r2` en `.env.production` (si lo pones, los scripts con `ENV_FILE=.env.production` piden también `BACKUP_R2_BUCKET`; `pnpm db:backup` respalda siempre a la carpeta del Mac)
  4. Al desplegar van a Fly con los demás secretos (`docs/10-despliegue.md`, paso 2). El primer respaldo lo hace el worker al encenderse; `doctor` contra el servidor lo muestra
- [x] **Los secretos del servidor** (2026-10-19) en Fly (`fly secrets import`, la lista está en `docs/10-despliegue.md`): los de `.env.production`. `PUBLIC_URL`, `LLM_PROVIDER=anthropic-api` y `PUBLISH_MODE=dry-run` van en `fly.toml`, no como secretos
- [x] **Dirección de vuelta de Mercado Libre (F8-T19)** (2026-10-19: el panel deja varias direcciones con *Agregar Redirect URI*; se agregó la del dominio junto a la de `agentsales.test`; guardar pide el QR, los términos y el captcha, y la conexión con el botón funcionó): en developers.mercadolibre.cl → tu app → **Editar**, en **Redirect URI** agrega `https://agentsales.agentpey.com/api/oauth/mercadolibre/callback` (exacta, sin `/` al final) y guarda. Si el campo solo acepta una dirección, reemplaza la de `agentsales.test`: desde ese momento el pegado de la dirección en el Mac deja de calzar (es lo único que se pierde; en el servidor se conecta con el botón del panel). Que acepte dos a la vez es NO VERIFICADO; cuéntame qué hace tu panel
- [x] **Direcciones de vuelta de Meta** (2026-10-19; las dos vueltas, probadas con Meta de verdad): en la app de Meta `AgentSales-IG` (F8-T17), en **Casos de uso → Administrar mensajes y contenido en Instagram → Personalizar → Configuración de la API con el inicio de sesión de Instagram**, baja al paso 3 (*Set up Instagram business login*) y abre *Business login settings* (los nombres en español pueden variar; la nota de Instagram §2.1 y §13.3 tiene la ruta en inglés):
  1. **URI de redireccionamiento de OAuth válidos:** agrega `https://agentsales.agentpey.com/api/oauth/instagram/callback` (exacta, sin `/` al final) y guarda
  2. **URL de devolución de llamada para cancelar la autorización** (*Deauthorization callback URL*): `https://agentsales.agentpey.com/api/meta/deauthorize`
  3. **URL de solicitud de eliminación de datos** (*Data deletion request URL*): `https://agentsales.agentpey.com/api/meta/data-deletion`
  4. Guarda. Las dos vueltas solo responden con el servidor encendido; se prueban en T21 quitando la app desde tu Instagram
- [x] **`FACEBOOK_APP_SECRET` (opcional, F8-T17)** (2026-10-19): la **clave secreta de la app** de **Configuración → Información básica** de `AgentSales-IG` (no la de Instagram), en `.env.production`, en el editor y sin pegarla en el chat. No se sabe si Meta firma las vueltas con esa clave o con la de Instagram (`INSTAGRAM_APP_SECRET`): con las dos, el servidor acepta cualquiera. Agrégala también, comentada y vacía, a `.env.example` (`# FACEBOOK_APP_SECRET=`)
- [x] **Límite de gasto mensual en la consola de Anthropic** (2026-10-19: US$ 20 al mes en total)

**Meta (para el App Review; F8 cierra con la solicitud enviada, D5):** detalle en `docs/integraciones/instagram.md` §13
- [ ] **Verificación del negocio** en Business Manager (hasta 14 días hábiles), **con Certilink SpA** (decisión del operador, 2026-10-19; pasos y decisiones previas en `docs/integraciones/meta-verificacion-empresa.md`, y el kit del envío en `docs/11-app-review-meta.md`). Lo que sigue de este ítem sobre persona natural queda solo como respaldo: Si puedes hacerla como persona natural es NO VERIFICADO: crea el negocio con tus datos reales y pulsa "Iniciar verificación" para ver qué documentos pide para Chile (quizás inicio de actividades en el SII)
- [ ] **Verificación de acceso como proveedor técnico** (Tech Provider, unos 5 días), después de la anterior
- [ ] **App Review** de `instagram_business_basic` e `instagram_business_content_publish` (ya puestos el 2026-10-19: ícono de 1024x1024, categoría, correo de contacto `vicente@agentpey.com` y la URL de privacidad; el corredor `demo-meta` y su usuario `revisor-meta@agentpey.com` ya existen, falta elegir la contraseña): un video por permiso con el flujo real en el dominio, una llamada exitosa por permiso en los 30 días previos, y el corredor y el usuario de demostración para el revisor
- [x] **Términos de uso y política de privacidad** aprobados por ti (2026-10-19; en `apps/web/public/legal/`, con tus datos: Vicente Wolde Cepeda, `vicente@agentpey.com`, 15 días hábiles, piloto sin costo por 7 días). Conviene que un abogado los revise por la Ley 21.719. Ojo: las páginas prometen borrar por correo; ese borrado hoy es a mano (desconectar la cuenta en el panel, archivar las propiedades y pedirle a Claude el resto con la base)
- [x] **En la app de Meta, Configuración → Información básica** (2026-10-19: guardadas las tres, con el dominio ya encendido; la de instrucciones de eliminación ya fue aceptada. Antes Meta la había rechazado porque el dominio no respondía): la **URL de la política de privacidad** `https://agentsales.agentpey.com/legal/privacidad.html`, la de **condiciones del servicio** `https://agentsales.agentpey.com/legal/terminos.html` y la de instrucciones de eliminación de datos `https://agentsales.agentpey.com/legal/eliminacion-de-datos.html`: (Meta la había rechazado con "should represent a valid URL" mientras el dominio no respondía; ya se aceptó)

**Anthropic:**
- [x] Términos comerciales revisados por el subagente (`docs/integraciones/anthropic-terminos.md`): tu clave puede atender a los clientes de tu producto, sin revender el servicio. Opcional: escribirle a Anthropic para confirmar el cobro por aviso y si una persona natural puede ofrecerlo a terceros

## F9 · Contenido de marca

Todas las redes de F9 están construidas y probadas **solo con simulaciones**. Cada una exige su **prueba de entrada** (S1 a S6, spec F9 §4.8) antes de la primera publicación real; la haces tú, a mano, con tu cuenta, y anotas el resultado en su nota de `docs/integraciones/` (y se lo cuentas a Claude para `docs/ESTADO.md`). Hasta entonces, esa red se usa solo en `dry-run`. Ningún par de claves pasa por el chat: van al `.env` (Mac), a `.env.production` y a los secretos de Fly (`docs/10-despliegue.md`, paso 2), en el editor. Agrega también cada variable nueva, comentada y vacía, a `.env.example`. Después de anotar un par, reinicia `pnpm dev` (o, en el servidor, súbelo con `fly secrets import`). Cómo se conecta cada red, en `docs/08-guia-operador.md` ("Conectar las redes de los posts").

### Las marcas y su perfil
- [ ] Tus dos marcas, **solo en tu instancia** (spec F9 D19): `pnpm db:seed --operator-brands` crea `vinny` y `agentpey` (`kind = brand`, propias, sin cuentas y con el perfil vacío; correrlo de nuevo no las duplica ni pisa lo tuyo). En el servidor, `ENV_FILE=.env.production pnpm db:seed --operator-brands`. Nunca en la instancia de clientes. Una marca más: `pnpm -s cli brokers create --kind brand …`
- [ ] **El perfil editorial** de cada marca (idiomas, público, líneas, **hechos**, cosas que evitar, cadencia por red y hashtags): `pnpm -s cli brand edit --broker <slug> …` o **Mi marca** en el panel. Los hechos son lo único que la IA puede afirmar: revísalos tú
- [ ] (Opcional, gasta centavos) Medir el costo real de un plan y sus textos: `pnpm eval:social --provider anthropic-api --profile dos-idiomas --ideas 10 --out` (y con `--model claude-haiku-5-5`); cuéntale a Claude el costo que imprime para `docs/integraciones/anthropic-api.md` §13

### Instagram para posts (S1)
- [ ] Conectar la cuenta profesional de cada marca a la app `AgentSales-IG` como hasta hoy (en el servidor, el botón **Conectar Instagram**; en el Mac, `--token-stdin` con *Generate token*). La cuenta debe ser tester de la app mientras esté en modo desarrollo
- [x] **S1** (pasó el 2026-10-21, `docs/integraciones/instagram-contenido-propio.md` §13): una publicación real y neutra en tu cuenta (con tu instrucción en el chat) y verla desde una cuenta **sin rol** en la app. Si no se ve, Instagram espera el App Review; las demás redes siguen. Resultado en `docs/integraciones/instagram-contenido-propio.md` §13

### Discord (S5)
- [ ] Un **servidor privado de pruebas** con un canal; en Ajustes del servidor → Integraciones → Webhooks → **Nuevo webhook** → **Copiar URL del webhook**. No necesita app ni variables: la URL es el secreto (nunca al chat)
- [ ] Conectarlo: `pbpaste | pnpm -s cli accounts connect discord --broker <slug> --webhook-stdin`
- [x] **S5** (pasó el 2026-10-21, `docs/integraciones/discord.md`, «Resultado de S5»): con tu instrucción, un mensaje con texto, una imagen y un video en ese canal. Resultado en `docs/integraciones/discord.md` §0

### LinkedIn (S2 y S3)

La cuenta nace **a mano** (D5). Nada de esto lo hace Claude.
- [x] **Página de empresa** (2026-10-20/21): LinkedIn no deja crear una app sin una Página asociada. Se creó la Página "AgentSales" (`linkedin.com/company/agentsales`; Desarrollo de software, 0-1 empleados, tipo Autónomo, con logo). Existe **solo para tener la app**: AgentSales publica en tu **perfil personal** (spec F9, P1).
- [x] **App de LinkedIn** "AgentSales" en `linkedin.com/developers/apps` (2026-10-20/21), asociada a esa Página, con la privacidad `https://agentsales.agentpey.com/legal/privacidad` y **verificada por la Página** (un administrador de la Página la aprueba desde la consola). Productos activos: *Share on LinkedIn* (Default Tier) y *Sign In with LinkedIn using OpenID Connect*. En Auth quedaron `http://localhost:8787/api/oauth/linkedin/callback` (Mac) y `https://agentsales.agentpey.com/api/oauth/linkedin/callback` (servidor): LinkedIn aceptó guardar la de `localhost`.
- [x] `LINKEDIN_CLIENT_ID` y `LINKEDIN_CLIENT_SECRET` en `.env` (2026-10-20/21), en el editor y sin pasar por el chat; `LINKEDIN_REDIRECT_URI` **vacía** (sale de `PUBLIC_URL`, o `localhost` en el Mac).
- [ ] Subir `LINKEDIN_CLIENT_ID` y `LINKEDIN_CLIENT_SECRET` a `.env.production` y a los secretos de Fly (`docs/10-despliegue.md`, paso 2).
- [ ] **Probar la conexión** desde el panel: `pnpm dev`, el panel en `http://localhost:5173` (la vuelta de LinkedIn es `localhost`; el panel avisa si estás en otro) y Cuentas → **Conectar LinkedIn**. O `pnpm -s cli accounts connect linkedin --broker <slug>`. La cuenta queda a mano.
- [ ] **S2** (spec F9 §4.8, `docs/integraciones/linkedin.md` §0 y §8): con el generador de tokens, un post de texto en `/rest/posts` con `visibility: CONNECTIONS`, `userinfo`, el enlace y el `DELETE`; anotar el resultado en `linkedin.md` y `docs/ESTADO.md`.
- [ ] **S3:** escribir a LinkedIn Developer Support (`linkedin.com/help/linkedin/ask/dsapi`) sobre el §3.1(26) de los API Terms. Hasta su respuesta, LinkedIn sigue a mano.
- [ ] Pasar a `api` (`accounts mode <id> api`) solo con S2 y S3 resueltas.
- [ ] Anotar en tu calendario reconectar LinkedIn cada **60 días** (el token no se renueva solo; la agenda avisa 7 días antes).

### X (S4)
- [x] **Cuenta de desarrollador** en console.x.com y la app de AgentPey (2026-10-20/21): tipo **Web App**, OAuth 2.0 (cliente confidencial) de **lectura y escritura**. Direcciones de retorno: `http://127.0.0.1:8787/api/oauth/x/callback` (Mac; X no acepta `localhost`) y `https://agentsales.agentpey.com/api/oauth/x/callback` (servidor); web `https://agentsales.agentpey.com`.
- [x] `X_CLIENT_ID` y `X_CLIENT_SECRET` en `.env` (2026-10-20/21); `X_REDIRECT_URI` **vacía** (sale de `PUBLIC_URL`, o `127.0.0.1` en el Mac). El worker también los usa para renovar el token (vive unas 2 h): al publicar, si le quedan 30 min o menos, y en el refresco diario de `tokens.refresh`.
- [ ] Subir `X_CLIENT_ID` y `X_CLIENT_SECRET` a `.env.production` y a los secretos de Fly cuando vayas a usar X en el servidor (`docs/10-despliegue.md`, paso 2).
- [ ] **Créditos y tope duro** en la consola de X (Billing): pago por uso, unos US$0,015 por post y US$0,20 con un enlace. Carga créditos y pon un *spending limit* bajo en la consola; el de AgentSales (US$10 al mes por cuenta, `accounts spend-limit`) es una segunda barrera. Es un pago: lo haces tú.
- [ ] **Probar la conexión:** `pnpm dev`, el panel en `http://127.0.0.1:5173` (no `localhost`) y Cuentas → **Conectar X**. O `pnpm -s cli accounts connect x --broker <slug>`.
- [x] **S4** (pasó el 2026-10-21, `docs/integraciones/x.md` §8; quedan el hilo y si un 4xx cobra): con tu instrucción, crear un post, ver el saldo descontado, un reply a ti mismo, el rechazo de un texto repetido y si un 4xx cobra. Resultado en `docs/integraciones/x.md` §0.

### TikTok (S6)
- [x] **App de TikTok** "AgentSales" en developers.tiktok.com (2026-10-20/21): propietario Individual, tipo Other. El borrador de **Production** no se guarda sin un video demo y el texto de la revisión, así que todo se configuró en un **Sandbox** ("agentsales-pruebas"): **Login Kit** y **Content Posting API** con `user.info.basic` y `video.upload`, **Direct Post apagado** (solo borradores). Dirección de retorno `https://agentsales.agentpey.com/api/oauth/tiktok/callback`, web `https://agentsales.agentpey.com`, y los términos y la privacidad de `/legal/`.
- [x] **Dominio verificado** (2026-10-20/21): un registro **TXT** en la raíz de `agentpey.com` (DNS en Vercel) con el código `tiktok-developers-site-verification=…` de la consola. TikTok lo verificó. El SPF del correo no se tocó.
- [x] `TIKTOK_CLIENT_KEY` y `TIKTOK_CLIENT_SECRET` **del Sandbox** en `.env` (2026-10-20/21); `TIKTOK_REDIRECT_URI` **vacía** (sale de `PUBLIC_URL`).
- [ ] En el Sandbox, **Sandbox settings → Target Users → Add account**: inicia sesión con tu cuenta de TikTok. En un Sandbox solo esas cuentas pueden autorizar.
- [ ] Subir `TIKTOK_CLIENT_KEY` y `TIKTOK_CLIENT_SECRET` (los del Sandbox) a `.env.production` y a los secretos de Fly (`docs/10-despliegue.md`, paso 2). TikTok exige `https`: **solo se conecta desde el servidor**, no desde el Mac, así que S6 necesita el par allá.
- [ ] Conectar en el servidor: el botón **Conectar TikTok**, o `pnpm -s cli accounts connect tiktok --broker <slug>`, dejando marcado el permiso de subir videos.
- [x] **S6** (pasó el 2026-10-21, `docs/integraciones/tiktok.md` §10): autorizar tu cuenta, subir un video de R2 y ver el borrador en la bandeja de la app; anotar si el refresh token rota. Si una cuenta personal no puede autorizar, probar una Creator o Business; si el borrador no llega sin auditoría, TikTok pasa al piloto. Resultado en `docs/integraciones/tiktok.md` §0.
- [ ] (Después) **La revisión de Production** con el video demo y el texto de la revisión. Al aprobarse, el par del `.env` y de Fly pasa a ser el de Production.

### YouTube (F9.8, E2 y E3)
Solo marcas propias (AgentPey primero). Pasos completos en `docs/integraciones/youtube.md` §8 y en la guía (`docs/08-guia-operador.md`, «Conectar las redes de los posts»).
- [ ] **Proyecto de Google Cloud** en console.cloud.google.com (por ejemplo "AgentPey") con la **YouTube Data API v3** activada. Gratis dentro de la cuota (100 subidas por día).
- [ ] **Pantalla de consentimiento** (*Google Auth Platform*): **Externa**, nombre AgentPey, correo de soporte, dominio `agentpey.com`, privacidad `https://agentsales.agentpey.com/legal/privacidad.html` y términos `https://agentsales.agentpey.com/legal/terminos.html` (ya dicen YouTube API Services; se publican con el despliegue de T04); el scope `youtube.force-ssl`; en **Usuarios de prueba**, el correo dueño del canal.
- [ ] **Cliente OAuth tipo Aplicación web** con la redirect `https://agentsales.agentpey.com/api/oauth/youtube/callback` (y `http://localhost:8787/api/oauth/youtube/callback` si vas a conectar desde el Mac). Copia el Client ID y el Secret a `YOUTUBE_CLIENT_ID` y `YOUTUBE_CLIENT_SECRET` en `.env`, `.env.production` y los secretos de Fly (`docs/10-despliegue.md`, paso 2); `YOUTUBE_REDIRECT_URI` puede quedar vacía (sale de `PUBLIC_URL`). Nunca en el chat.
- [ ] **Conectar el canal** de AgentPey: en Cuentas, **Conectar YouTube**, o `pnpm -s cli accounts connect youtube --broker agentpey`; en Google, elige el canal de la marca. Los videos suben **no listados**.
- [ ] **E2 y E3** (con tu instrucción en el chat): un post de video corto, no listado; abre el enlace en incógnito. Anota el resultado en la nota (§8).
- [ ] Si se ve: **publicar la app** de Google a *Production* (en *Testing* el acceso vence a los 7 días) y, si quieres, `pnpm -s cli accounts youtube-privacy <id> public`.

## F9.5 · Imágenes para posts sin fotos (ADR-0038)
Sin estas claves, «Conseguir imagen» ofrece solo las tarjetas de la marca (gratis).
- [ ] **Pixabay:** crea una cuenta en pixabay.com y copia tu clave de API (pixabay.com/api/docs, con la sesión iniciada). Va en `.env` y, para el servidor, en `.env.production` y los secretos de Fly (`docs/10-despliegue.md`, paso 2). Gratis.
- [ ] **Google AI Studio (imágenes con IA):** en aistudio.google.com, crea una clave de API de Gemini en un proyecto con facturación (Nano Banana 2.1 cobra unos US$0,034 por imagen). Pon un tope de gasto en Google Cloud además del de AgentSales (US$2 al mes por marca). Va en `.env`, `.env.production` y los secretos de Fly. Es un pago: lo haces tú.
