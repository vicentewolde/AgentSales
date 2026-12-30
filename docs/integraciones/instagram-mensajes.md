# Instagram: comentarios, respuestas privadas y mensajes directos (nota para F13, etapa 2)

Nota verificada el **2026-12-30** con la documentación oficial vigente de Meta, para planificar la etapa 2 de F13 («Respuestas en Instagram»). **Complementa** a `instagram.md` (OAuth, tokens, publicar, App Review §12 y §13), a `instagram-contenido-propio.md` (§6, leer y responder comentarios) y a `manychat.md` (§3, resumen de mensajería del 2026-10-19). No repite lo ya verificado allí.

Convención: **DOC** = documentación oficial de Meta leída en esta ronda; **PISTA** = foros o terceros; **INFERENCIA** = deducido; **NO VERIFICADO** = falta prueba real con la cuenta del operador. No se hizo ninguna llamada a la API ni se abrió el panel de la app.

Aviso de método: las páginas se leyeron con una herramienta que extrae y resume el texto (páginas oficiales en `developers.facebook.com/docs/…` y `…/documentation/…`), no en el navegador. Las citas cortas pueden tener paráfrasis. Los ejemplos de la doc ya usan **v27.0** (antes v25.0); la constante de versión del adaptador de Instagram se revisa al implementar.

## 1. Resumen

- **Comentario con palabra clave → mensaje privado:** existe y se llama *private reply*. `POST graph.instagram.com/<versión>/<IG_ID>/messages` con `recipient: { comment_id }`. **Un solo mensaje por comentario, dentro de 7 días** desde que se escribió el comentario. Después solo se puede seguir si la persona responde, y dentro de 24 h de su respuesta (DOC).
- **Permisos con Instagram Login (DOC):** la respuesta privada pide `instagram_business_basic` + `instagram_business_manage_comments`. Contestar mensajes directos y leer conversaciones pide `instagram_business_basic` + `instagram_business_manage_messages`. Hoy la app AgentPey solo tiene `basic` y `content_publish`: hay que **agregar los dos permisos al caso de uso** y **reconectar** la cuenta para que el token los tenga.
- **Cuentas propias:** con **acceso estándar** (sin App Review) la API de mensajes y de conversaciones sirve para cuentas «que posees o administras» y agregadas a la app (DOC). Meta advierte que «algunas funciones pueden no funcionar bien» sin acceso avanzado, sin decir cuáles.
- **Webhooks: el punto crítico.** La guía de configuración dice que la app **debe estar publicada (Live)** para recibir notificaciones de sus usuarios, y que con Instagram Login los webhooks piden **acceso avanzado**; para `comments` y `live_comments`, acceso avanzado siempre (DOC). Eso significa **App Review de los dos permisos nuevos**, aunque la cuenta sea propia. La página de App Review, en cambio, dice que una app solo para un negocio propio no necesita revisión. **Contradicción de la doc; si los webhooks llegan en modo desarrollo a una cuenta con rol: NO VERIFICADO** (prueba R0 del operador, sección 8).
- **Sin webhooks hay camino:** leer comentarios (`GET /<IG_MEDIA_ID>/comments`) y conversaciones (`GET /me/conversations?platform=instagram`) por consulta funciona con acceso estándar según la doc. Es más lento (minutos, no segundos) y gasta el límite de llamadas, pero permite el piloto antes del App Review.
- **Límites (DOC):** respuestas privadas a posts y reels, **750 por hora por cuenta**; Send API, 100 por segundo (texto); Conversations API, 2 por segundo por cuenta. Los mensajes no cuentan en el límite general de llamadas (Business Use Case).
- **Ventana de mensajería (DOC):** solo se puede escribir a quien escribió antes, dentro de **24 h** desde su último mensaje (hasta 7 días si vino de un anuncio a Direct). La etiqueta **Human Agent** abre 7 días, solo para respuestas de una persona y con su propia aprobación en App Review.
- **Bot (DOC):** declarar que es automático donde la ley lo exija (Meta nombra California y Alemania) y lo recomienda siempre.

## 2. Respuesta privada a un comentario (DOC, página *Private Replies*)

| Tema | Dato |
|---|---|
| Endpoint | `POST https://graph.instagram.com/<versión>/<IG_ID>/messages` (con Facebook Login, `graph.facebook.com`) |
| Cuerpo | `{"recipient": {"comment_id": "<COMMENT_ID>"}, "message": {"text": "<TEXTO>"}}` |
| Respuesta | `recipient_id` (el id de la persona con alcance de Instagram, IGSID) y `message_id` |
| Permisos (Instagram Login) | `instagram_business_basic`, `instagram_business_manage_comments` |
| Permisos (Facebook Login) | `instagram_basic`, `instagram_manage_comments`, `pages_read_engagement` (y `ads_management`/`ads_read` si el rol en la Página es por Business Manager) |
| Plazo | «within 7 days of the creation time of the comment»; en un Live, solo durante la transmisión |
| Cantidad | «Only one message can be sent to the commenter» por comentario |
| Seguimiento | «Follow-up messages can only be sent if the recipient responds, and must be sent within 24 hours of the response» |
| Dónde llega | En la bandeja principal si la persona sigue a la cuenta; en **Solicitudes** si no la sigue. El mensaje lleva un enlace al post comentado |
| Sobre qué | posts, reels, historias, Live y anuncios (la introducción); la sección del pedido nombra solo posts, reels e historias |

- **Texto:** hasta **1000 bytes** en UTF-8 (límite de la Send API, página de mensajes). Un enlace va como texto; Instagram puede mostrar su vista previa (que muestre la de Open Graph de `/p/:slug`: NO VERIFICADO).
- **El mensaje privado no abre la ventana de 24 h:** hasta que la persona responda, no se le puede escribir otra vez (DOC, y `manychat.md` §7).
- **Reintento:** como es uno por comentario, un segundo intento después de uno que sí salió debería fallar (qué código devuelve: NO VERIFICADO). El sistema no reintenta solo un envío con resultado dudoso.

## 3. Mensajes directos (DOC, *Messaging API* y *Conversations API*)

- **Enviar:** `POST graph.instagram.com/<versión>/<IG_ID>/messages` (o `/me/messages`) con `recipient: { id: <IGSID> }` y `message: { text }`. El IGSID sale del webhook o de la conversación.
- **Solo a quien escribió primero** y dentro de la ventana (24 h). Sin grupos.
- **Tipos:** texto y enlaces (1000 bytes), imágenes (hasta 10), audio, video, PDF, `like_heart`, reacciones, compartir un post propio (`MEDIA_SHARE`), responder a un mensaje (`reply_to`) y plantillas (genéricas y respuestas rápidas en páginas aparte, no leídas aquí).
- **Bandejas:** una conversación nueva de un seguidor entra en Principal; de alguien que no sigue, en Solicitudes. Las carpetas no se manejan por la API. Un mensaje no queda «leído» hasta que se responde. Las solicitudes inactivas 30 días no salen en la API.
- **Leer conversaciones:** `GET /me/conversations?platform=instagram`, `GET /<CONVERSATION_ID>?fields=messages`, `GET /<MESSAGE_ID>?fields=id,created_time,from,to,message`. Solo los **20 mensajes más recientes** de cada conversación traen detalle. Permisos: `basic` + `manage_messages`. No exige webhooks.
- **Quién puede probar en desarrollo (DOC):** «Your app testers must have a role on your app, grant your app access to all the required permissions, and have a role on the Instagram professional account that owns the app».
- **Interruptor de la cuenta:** la opción de Instagram *Configuración → Privacidad → Mensajes → Herramientas conectadas → Permitir acceso a los mensajes* debe estar encendida para que una app lea y envíe mensajes. PISTA (guías de terceros; la página oficial leída no la menciona): NO VERIFICADO.
- **Varias apps sobre la misma cuenta:** la doc menciona el *Handover Protocol* para repartir la conversación entre apps. Cómo convive con ManyChat: NO VERIFICADO (`manychat.md` §3); no aplica a la cuenta del operador, que no usa ManyChat.

## 4. Webhooks (DOC, *Webhooks*, *Setup*, *Fields* y *Examples*)

### 4.1 Requisitos
- «Your app must be published or **Live** to receive notifications for app users.»
- Con Instagram Login, **acceso avanzado**; «Advanced Access is required for `comments` and `live_comments` notifications». Verificación del negocio para producción (AgentPey ya la tiene: Certilink SpA, 2026-10-21).
- «The account that owns the media must be public. Private accounts do not receive comment or mention notifications.»
- HTTPS con certificado válido (sin autofirmados). El túnel de Cloudflare del Dell cumple (INFERENCIA).

### 4.2 Campos y permisos (Instagram Login)
| Campo | Permisos |
|---|---|
| `comments` (incluye las menciones) | `instagram_business_basic`, `instagram_business_manage_comments` |
| `live_comments` | ídem |
| `messages`, `messaging_postbacks`, `messaging_seen`, `message_reactions`, `messaging_referral` | `instagram_business_basic`, `instagram_business_manage_messages` |

Con Facebook Login, `messages` y los demás de mensajería **no** están soportados: la mensajería de Instagram exige Instagram Login (o Unified Login). AgentSales ya usa Instagram Login.

### 4.3 Verificación y firma
- **Verificar la URL:** Meta manda `GET` con `hub.mode=subscribe`, `hub.challenge` (un entero) y `hub.verify_token`. Si el token coincide con el «Verify Token» del panel, se responde con el `hub.challenge`.
- **Firma:** cada aviso trae `X-Hub-Signature-256: sha256=<HMAC-SHA256 del cuerpo crudo>` con «your app's App Secret». La página no dice si es el secreto de la app de Instagram o el de la app de Meta (Configuración → Básica); el ejemplo lo toma de Básica. **NO VERIFICADO:** se prueba en R0 (el adaptador acepta configurar cuál).
- **Activar por cuenta:** `POST graph.instagram.com/<versión>/<IG_ID>/subscribed_apps?subscribed_fields=comments,messages` con el token de la cuenta (o `/me/subscribed_apps`); responde `{"success": true}`. Antes hay que configurar la URL en el panel.

### 4.4 Entrega
- Responder `200` rápido y hacer el trabajo después. Si falla, Meta reintenta enseguida y luego cada vez menos durante **36 horas**; después lo descarta. **Hay que deduplicar.**
- Lotes de hasta **1000** avisos por pedido, sin garantía de lote. No hay historial: lo que no se guarda se pierde.

### 4.5 Forma de los avisos
- **`comments`** (Instagram Login, según la página de ejemplos): `{ object: "instagram", entry: [{ id: <IG_ID de la cuenta>, time, field: "comments", value: { id: <COMMENT_ID>, from: { id: <IGSID>, username }, text, media: { id, media_product_type } } }] }`. En los ejemplos de Facebook Login el contenido va dentro de `changes[]` y trae `parent_id`. **Qué forma llega de verdad con Instagram Login: NO VERIFICADO**; el parser acepta las dos.
- **`messages`:** `entry[].messaging[]` con `sender.id`, `recipient.id`, `timestamp` y `message: { mid, text }`. Los mensajes que manda la propia cuenta llegan con `is_echo: true` (también los que escribe el operador desde la app de Instagram: INFERENCIA); `is_self` marca un mensaje de prueba a la propia cuenta. Si el eco trae el `app_id` que lo envió (para distinguir lo del sistema de lo escrito a mano): NO VERIFICADO.
- El comentario de la propia cuenta también puede llegar como aviso (INFERENCIA): se ignora si `from.id` es la cuenta.

## 5. Límites (DOC, resumen de la plataforma)
| Qué | Límite |
|---|---|
| Respuestas privadas a posts y reels | 750 por hora por cuenta |
| Respuestas privadas a comentarios de un Live | 100 por segundo por cuenta |
| Send API, texto, enlaces, reacciones | 100 por segundo por cuenta |
| Send API, audio o video | 10 por segundo por cuenta |
| Conversations API | 2 por segundo por cuenta |
| Resto (leer comentarios, medios) | Business Use Case: 4800 × impresiones de 24 h; los mensajes no cuentan |

Un tope propio y mucho menor (por ejemplo, decenas al día) es prudente: muchos mensajes rápidos o repetidos pueden restringir la cuenta (PISTA, `manychat.md` §7).

## 6. Ventana de 24 h, Human Agent y normas
- **24 h** desde el último mensaje de la persona; 7 días desde el primer mensaje que viene de un anuncio a Direct (DOC).
- **Human Agent:** una respuesta humana puede ir con la etiqueta de 7 días; es una función propia de App Review (DOC, página de App Review la lista sin detalle). Solo para una persona que responde y con una bandeja propia; no para mensajes automáticos ni promocionales (`manychat.md` §3). La etapa 2 no la usa: el operador contesta desde la app de Instagram.
- **Bots:** declarar la automatización donde la ley lo exija; Meta lo recomienda siempre (DOC). Escalar a una persona: la misma app con una bandeja propia o varias apps con el *Handover Protocol* (DOC).
- **Datos personales (Chile):** el nombre de usuario, el IGSID y el texto de un mensaje son datos personales; aplica lo de ADR-0033 y la Ley 21.719 (`manychat.md` §7).

## 7. App Review de los dos permisos nuevos
- La página de App Review lista `instagram_business_manage_comments`, `instagram_business_manage_messages` y *Human Agent* entre los de Instagram Login; cada uno pide un **video de punta a punta** de cómo se usa (sin guion por permiso en la página). La nota `instagram-contenido-propio.md` §6 anotó que el de comentarios pide mostrar crear, actualizar y borrar un comentario en la app y en Instagram (DOC de la ronda del 2026-10-19).
- **Pedir todo junto:** cambiar la función de la app después de aprobada obliga a otra revisión (Platform Terms 3.a.vii, `instagram.md` §13.1). Si el envío de `basic` y `content_publish` sigue pendiente (`docs/11-app-review-meta.md`), conviene sumar los dos permisos nuevos al mismo envío.
- **Plazo:** la guía de envío habla de una decisión en cerca de una semana (`instagram.md` §13.7); en la práctica hay rechazos y reenvíos. Los «unas 5 semanas» de ESTADO cubrían verificación del negocio, Tech Provider y revisión, y la verificación ya está hecha. Estimación: **1 a 3 semanas** si sale a la primera (INFERENCIA, NO VERIFICADO).
- Una llamada exitosa de cada permiso en los 30 días previos al envío: se logra en modo desarrollo con la cuenta del operador (prueba R1 y R2).

## 8. Pruebas del operador (no las corre Claude)
- **R0 · Webhooks en desarrollo:** configurar la URL y el «Verify Token» en el panel (Webhooks del caso de uso de Instagram), suscribir `comments` y `messages` para la cuenta y comentar desde otra cuenta. ¿Llega el aviso con la app en desarrollo? ¿Con qué forma (plana o `changes[]`)? ¿Qué secreto firma?
- **R1 · Respuesta privada:** con el sistema en vivo para esa marca y la palabra clave de una propiedad, comentar desde otra cuenta (que no sigue a la del operador) y ver que el mensaje llega a Solicitudes con el enlace. Repetir sobre el mismo comentario y anotar el error.
- **R2 · Mensaje directo:** responder ese mensaje desde la otra cuenta con «¿cuál es el precio?» y ver la respuesta automática; escribir algo que no sepa y ver que pasa al operador.
- **R3 · Herramientas conectadas:** si R1 o R2 fallan con un error de permisos, revisar el interruptor «Permitir acceso a los mensajes» de la cuenta.

## 9. Fuentes (consultadas el 2026-12-30)
- Private Replies: https://developers.facebook.com/docs/instagram-platform/private-replies
- Messaging API (Instagram Login): https://developers.facebook.com/docs/instagram-platform/instagram-api-with-instagram-login/messaging-api
- Conversations API (Instagram Login): https://developers.facebook.com/docs/instagram-platform/instagram-api-with-instagram-login/conversations-api
- Webhooks (resumen): https://developers.facebook.com/docs/instagram-platform/webhooks
- Webhooks, configuración (Live, acceso avanzado, firma, reintentos 36 h, lotes de 1000, `subscribed_apps`): https://developers.facebook.com/documentation/instagram-platform/webhooks/setup
- Webhooks, campos y permisos: https://developers.facebook.com/documentation/instagram-platform/webhooks/fields
- Webhooks, ejemplos de avisos: https://developers.facebook.com/documentation/instagram-platform/webhooks/examples
- Resumen de la plataforma (límites de mensajería, acceso estándar y avanzado): https://developers.facebook.com/docs/instagram-platform/overview
- App Review de Instagram: https://developers.facebook.com/docs/instagram-platform/app-review
- Comment Moderation (leer comentarios por consulta): https://developers.facebook.com/docs/instagram-platform/comment-moderation
- PISTA, comentarios que no llegan por webhook (sin respuesta confirmada): https://community.n8n.io/t/instagram-creator-account-webhook-for-comments-not-firing-to-n8n/182907 y https://developers.facebook.com/community/threads/2029428894384878/
