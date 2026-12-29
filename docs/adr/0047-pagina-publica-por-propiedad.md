# ADR-0047 · Cada propiedad puede tener una página pública, apagada por defecto

- **Estado:** Propuesto
- **Fecha:** 2026-12-29

## Contexto
El operador quiere mostrar sus propiedades mejor que en un portal (fotos, ficha, recorrido 3D, vista aérea y WhatsApp) y usar ese enlace en la bio y en cada post (spec F13, etapa 1). Hasta hoy la API solo tiene rutas públicas para salud, inicio de sesión, invitaciones y el webhook de ManyChat (ADR-0022); todo dato de una propiedad exige sesión.

## Decisión
- Se agrega una sola ruta pública de lectura, `GET /public/listings/:slug`, y la ruta del panel `/p/:slug` que la muestra.
- La página es por propiedad, nace apagada y solo el corredor (o el administrador) la enciende. Apagada o inexistente responden igual (404).
- Lo que se muestra lo decide una función pura de core (`publicListingView`): nunca notas internas ni número de departamento; dirección exacta y ubicación precisa solo con `show_exact_address`; si no, comuna y un área redondeada.
- La ruta pública tiene límite de pedidos y no devuelve datos del corredor más allá de su WhatsApp de contacto.
- Las fotos van con URLs firmadas que vencen; la página no expone el bucket.
- La página lleva `noindex` hasta que el operador decida lo contrario.

## Consecuencias
- Gana: una pieza que ningún portal da y que sirve de destino para las etapas 2 a 4 (respuestas en Instagram, WhatsApp, leads).
- Pierde: la API tiene una superficie pública más que hay que cuidar (límite de pedidos, pruebas de qué no sale).
- La vitrina de F12-T11 se construye sobre esta página.

## Alternativas descartadas
- **Página estática generada y subida a R2:** más barata de servir, pero el precio y el estado quedarían viejos y habría que regenerarla en cada cambio.
- **Página por post:** el post no tiene precio, comuna ni atributos estructurados.
- **Servicio externo de sitios inmobiliarios:** costo y datos fuera del proyecto.
