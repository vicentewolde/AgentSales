# ADR-0049 · Instagram entra por un webhook firmado y por consulta; las respuestas automáticas salen solo de datos públicos

- **Estado:** Aceptado (2026-12-30: el operador respondió P1 a P7 del spec F13 §7.7 y pidió implementar la etapa 2)
- **Fecha:** 2026-12-30
- **Reemplaza a / Modifica a:** precisa ADR-0033 (punto 6 dejaba fuera el comentario → mensaje directo y la Instagram Messaging API: la etapa 2 de F13 los incorpora para cuentas propias, y ManyChat sigue conviviendo donde ya está) y amplía ADR-0036 (una tercera llave por cuenta para los mensajes)

## Contexto
La etapa 2 de F13 responde solo a comentarios y mensajes de Instagram (spec F13, sección 7). Para eso AgentSales tiene que **recibir** eventos de Meta, algo que nunca hizo: hasta hoy solo llama a las redes. La doc de Meta (`docs/integraciones/instagram-mensajes.md`) dice que los webhooks de Instagram exigen la app en Live y acceso avanzado (App Review), aunque la cuenta sea propia, y que leer comentarios y conversaciones por consulta funciona con acceso estándar. Además, un mensaje automático le habla a un desconocido en nombre del corredor: un dato inventado o privado es peor que no responder.

## Decisión
1. **Una ruta pública nueva que escribe:** `GET /webhooks/instagram` (verificación con `hub.verify_token`) y `POST /webhooks/instagram`, en `ROUTE_ACCESS` como públicas. El `POST` verifica `X-Hub-Signature-256` sobre el cuerpo crudo antes de leerlo, guarda cada evento de forma idempotente (por el id de Meta), encola `ig.event` y responde 200. Nunca llama a Meta ni a la IA dentro del pedido.
2. **Consulta de respaldo:** mientras los webhooks no funcionen (sin App Review), el worker consulta comentarios y conversaciones de las cuentas con respuestas encendidas cada 2 minutos; después, cada 15 como red de seguridad. Los dos caminos guardan el mismo evento y llaman al mismo caso de uso de core (`handleInstagramEvent`).
3. **Las respuestas salen de datos públicos:** la IA solo clasifica la pregunta en una lista cerrada; la respuesta la arma una plantilla con `publicListingView` (ADR-0047). Lo que no está en la lista o no tiene dato pasa al corredor.
4. **Tres llaves:** un mensaje sale de verdad solo con el servidor en `live`, la marca encendida (ADR-0036) y `platform_accounts.replies_enabled`; si no, queda simulado y anotado. Tope diario por cuenta y registro de cada mensaje recibido y enviado (`ig_messages`).
5. **Datos personales:** el IGSID, el usuario y el texto entrante van cifrados (el IGSID también con un hash con sal para buscar), el texto entrante se borra a los 90 días y todo se va con el corredor y con el borrado de datos de Meta (ADR-0027, ADR-0035). Quien pidió información queda como lead de F10 con la base «pidió información», que no autoriza a mandarle novedades.

## Consecuencias
- Gana: la etapa 2 puede empezar con la cuenta propia antes del App Review, y pasar a webhooks sin cambiar la lógica.
- Gana: «no inventar» queda garantizado por construcción, no por el prompt.
- Pierde: una superficie pública más que escribe en la base (firma, límite de pedidos, tamaño máximo, pruebas de rechazo) y un secreto más en el servidor (`INSTAGRAM_WEBHOOK_VERIFY_TOKEN`).
- Pierde: la consulta cada 2 minutos mantiene al worker trabajando (en el Dell con Postgres local no cuesta transferencia, a diferencia de Neon) y responde con minutos de demora.
- Las respuestas son rígidas (plantillas); una conversación más rica queda para después.

## Alternativas descartadas
- **Solo webhooks:** bloquea la etapa hasta que Meta apruebe el App Review (semanas, con posibles rechazos).
- **Solo consulta:** más lenta y gasta llamadas; Meta recomienda webhooks.
- **ManyChat para la cuenta del operador:** costo mensual, no expone el `ad_id` y la lógica de la propiedad (página, datos, leads) quedaría fuera (ADR-0033 lo mantiene donde la corredora ya lo usa).
- **Que la IA redacte la respuesta con los datos en el prompt:** más natural, pero puede inventar o mezclar datos; con plantillas no puede.
- **Procesar el evento dentro del pedido del webhook:** si Meta o la IA tardan, el aviso vence y Meta reintenta 36 horas.
