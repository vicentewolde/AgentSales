# Spec F13 · El corredor completo

- **Estado:** Borrador del 2026-12-29 (pedido del operador: «hagámoslo así y comencemos»). Etapa 1 especificada en detalle; etapas 2 a 5 en hoja de ruta, cada una con su spec al empezar.
- **Rama base:** `main`
- **Tag al cerrar la etapa 1:** `v1.9.0` (o el siguiente libre)
- **Referencias:** `docs/06-roadmap.md` (F13), ADR-0047 (página pública por propiedad, propuesto), F10 (leads con atribución, `docs/specs/fase-10-piloto-oficina.md`), F12-T11 (vitrina pública, `docs/specs/fase-12-registro-verificable.md`), ADR-0022 (tabla de permisos), ADR-0033 (leads y ManyChat)

## 0. Por qué
El 29-dic el operador revisó cuentas de Instagram que ofrecen «agentes de IA para corredores» (recepcionista de WhatsApp, agendar visitas, seguimiento, estudio de contenido, editor de video, sitio web de propiedades, CRM, precios de la competencia) y una que vende sitios 3D de terrenos. Quiere que AgentSales llegue a hacer eso, primero con sus propias propiedades (la casa de Huelquén) y después para otros corredores.

**Lo que AgentSales ya hace:** textos por red, plan de ideas, imágenes y tarjetas, reels desde fotos con música, publicar y programar en Instagram, Portal y Marketplace con aprobación, seguimiento por aviso, y leads con atribución por el webhook de ManyChat (F10 lotes 1 a 3).

**Lo que falta, en el orden decidido por el operador (2026-12-29):**

| Etapa | Qué | Depende de |
|---|---|---|
| 1 | **Página pública por propiedad:** fotos, ficha, recorrido 3D, vista aérea, ubicación aproximada y botón de WhatsApp, generada desde la propiedad | Nada nuevo de terceros |
| 2 | **Respuestas en Instagram:** comentario con palabra clave → mensaje directo con la página; respuesta a mensajes directos con lo que dice la propiedad | Permiso `instagram_business_manage_messages` y su App Review; reglas de F10 (consentimiento) |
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
- Escena 3D continua (*Gaussian splatting*) dentro de la página: exige un visor nuevo (dependencia nueva, ADR aparte). Lote 2 de la etapa 1, si el operador lo pide.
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

## 5. Tareas (etapa 1)

| Id | Qué | Lote |
|---|---|---|
| F13-T01 | Core: `publicListingView` (qué se muestra según estado y `show_exact_address`, precio con formato chileno, área redondeada) y `setListingPage` (validar nombre, extras y permiso) | 1 ✅ |
| F13-T02 | Base: columnas de la página (migración aditiva), lectura por nombre y purga con el corredor | 1 ✅ |
| F13-T03 | API: `GET /public/listings/:slug` en la tabla de permisos como pública, con límite de pedidos; `PUT /listings/:id/page`; Open Graph en `/p/:slug` | 1 ✅ |
| F13-T04 | Web: la página pública `/p/:slug` (diseño del prototipo de Huelquén, móvil primero, galería, botón de WhatsApp, recorrido 3D, video aéreo) | 2 ✅ |
| F13-T05 | Panel y CLI: bloque «Página pública» en la propiedad (encender, nombre, extras, copiar enlace) y `listing page` | 2 ✅ |
| F13-T06 | Piloto: cargar la casa de Huelquén como propiedad, encender su página con instrucción del operador y ponerla en la bio | 3 (operador) |

### Hecho cuando (etapa 1)
- [ ] Una propiedad con la página apagada responde 404 en `/public/listings/:slug`, igual que un nombre que no existe.
- [ ] La respuesta nunca trae `internal_notes`, `unit_number` ni la dirección sin `show_exact_address` (pruebas del caso de uso y de la ruta).
- [ ] Una propiedad cerrada o archivada responde `available: false` y sin datos.
- [ ] El enlace compartido muestra foto, título y precio (prueba de las etiquetas Open Graph).
- [ ] La página se ve bien a 400 px y en escritorio, en claro y oscuro.
- [ ] `pnpm check` en verde; nada llama a servicios externos en las pruebas.

## 6. Dependencias y bloqueos del operador
- El WhatsApp del corredor `vicentewolde-propiedades` en su perfil (hoy falta).
- El material de Huelquén: videos, el enlace de Matterport y el video aéreo.
- Decidir si la página se muestra con el dominio `agentsales.agentpey.com` o con uno propio más adelante.

## 7. Cambios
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
