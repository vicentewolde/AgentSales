# ADR-0050 · El recorrido 3D se sirve desde AgentSales con three.js y Spark, en carga diferida

- **Estado:** Propuesto
- **Fecha:** 2026-12-30
- **Modifica a:** ADR-0047 (lo que muestra la página pública), la CSP del panel (spec F8 §4.3)

## Contexto
La página pública de una propiedad (ADR-0047) solo enlazaba un recorrido 3D externo (`page_tour_url`). El 30-dic el operador escaneó la casa de Huelquén con Scaniverse y un prototipo con three.js y Spark mostró los escaneos *Gaussian splat* (formato SPZ) en el navegador, sin servicios externos. Pidió agregarlo a la etapa 1 de F13 (spec §4.5). Un SPZ pesa de 3 a 60 MB; el visor, unos 3,5 MB de JavaScript y WebAssembly.

## Decisión
- Cada propiedad puede tener hasta 8 **vistas 3D** (un archivo SPZ cada una) con nombre, orden, punto inicial de cámara opcional y la opción de darla vuelta, en la tabla `listing_tour_scenes` (no en `media`: la preparación, los publicadores y la IA no deben verlas).
- La subida es la de ADR-0025 (URL prefirmada con tamaño y sha256, directa a R2) con un tope de 60 MB; al completar, la API valida la cabecera SPZ leyendo solo el comienzo del objeto, y si no calza borra el objeto y la vista.
- `GET /public/listings/:slug` entrega las vistas listas con URLs firmadas por 1 hora, como las fotos; el navegador las baja directo de R2 (la regla de CORS del bucket debe aceptar `GET` desde el dominio).
- El visor usa `three` y `@sparkjsdev/spark` (MIT), dependencias nuevas de `apps/web`, y se carga con `import()` solo al tocar «Recorrido 3D»: no entra en el trozo principal del panel ni en la primera pintura de la página.
- La CSP del panel suma `'wasm-unsafe-eval'` en `script-src` (Spark compila su WebAssembly) y `worker-src 'self' blob:` (su *worker* nace de un `blob:`). Sigue sin `'unsafe-eval'` ni scripts de otros orígenes.
- `page_tour_url` sigue existiendo como alternativa.

## Consecuencias
- Gana: un recorrido propio, sin suscripciones ni iframes de terceros, que ningún portal muestra.
- Pierde: dos dependencias pesadas (en un trozo aparte) y una CSP un poco más abierta: `'wasm-unsafe-eval'` permite compilar WebAssembly a un script que ya corra en el panel (no abre la puerta a uno nuevo).
- La regla de CORS del bucket cambia (operador). Visitar la página baja hasta 60 MB por vista desde R2 (sin costo de salida en R2).

## Alternativas descartadas
- **Servicio externo (Matterport, Polycam, Luma):** costo por propiedad, los datos fuera y un iframe que exige abrir la CSP a terceros.
- **Guardar los SPZ en `media`:** cada lectura de medios de una propiedad tendría que excluirlos; un descuido los mandaría a sharp, a Portal o a la IA.
- **Servir el archivo a través de la API:** evita el CORS, pero 60 MB por visita pasarían por el servidor del Dell y su conexión.
- **Cargar el visor desde un CDN (como el prototipo):** la CSP no permite scripts de otros orígenes, y la página dependería de un tercero.
- **Visor propio sin Spark:** dibujar *splats* bien (orden por profundidad, armónicos esféricos) es un proyecto aparte.
