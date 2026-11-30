# ADR-0045 · YouTube como red de los posts de video

- **Estado:** Aceptado (2026-11-30)
- **Fecha:** 2026-11-30
- **Reemplaza a / Modifica a:** amplía ADR-0029 (el post como sujeto de publicación) con una sexta red.

## Contexto
- El operador quiere publicar en YouTube los posts de video de sus marcas, primero en el canal de AgentPey, como Shorts y como videos largos (2026-11-30).
- La YouTube Data API v3 sube con `videos.insert` en una subida resumible. No hay un endpoint de Shorts: YouTube trata como Short un video vertical o cuadrado de hasta 3 minutos (`docs/integraciones/youtube.md` §4.2).
- `videos.insert` acepta los scopes `youtube.upload`, `youtube` y `youtube.force-ssl`. Borrar (`videos.delete`) no acepta `youtube.upload`.
- Una app de Google sin verificar admite 100 usuarios nuevos como máximo. En modo *Testing*, el refresh token vence a los 7 días.
- Según el historial de la API, desde el 2026-11-02 los proyectos sin auditar ya no quedan limitados a videos privados. Una página de ayuda todavía dice lo contrario: NO VERIFICADO hasta la prueba E3.
- Un video de YouTube necesita título (hasta 100 caracteres) y admite una descripción de hasta 5.000. Las otras redes tienen un solo texto.

## Decisión
1. **`youtube` es una plataforma más** de los posts (enum, migración aditiva `0030`). Solo publica posts de tipo video, y solo en **marcas propias** (`brokers.own`). El permiso `youtube.connect` no se da a los corredores.
2. **Short o largo lo decide el video**, no un campo: el mismo video del post sube tal cual. El enlace guardado es el de Short o el de video según lo que YouTube devuelva (prueba E4).
3. **Un solo texto por red e idioma, como siempre:** en YouTube la primera línea es el título y el resto, la descripción. No se agrega una columna de título. La revisión controla los dos largos.
4. **Scope `youtube.force-ssl`:** con él se sube, se lee el estado y se borra. Se prefiere a pedir dos scopes, porque el operador pidió borrar desde AgentSales.
5. **Privacidad por cuenta** en `platform_accounts.meta.privacy`: `unlisted` al conectar, y `public` solo cuando lo cambia el operador después de la prueba E3.
6. **El calendario es de AgentSales:** se publica a la hora con el worker, igual que en las otras redes. No se usa `status.publishAt`.
7. Al desconectar se revoca el token en Google de inmediato, porque lo exige la política de YouTube API Services. Pasa también en `dry-run`: revocar no publica ni cambia nada en el canal, solo quita el acceso.

## Consecuencias
- Positivas:
  - YouTube reutiliza el camino completo de los posts: aprobar, programar, `outcome_unknown`, retirar, en vivo por marca y prueba de entrada.
  - Sin columna nueva y con una migración aditiva.
- Negativas:
  - El título depende de que la primera línea sea buena. La revisión y la vista previa lo muestran aparte.
  - `force-ssl` muestra en la pantalla de Google un permiso más amplio que solo subir.
  - Para corredores habrá que verificar la app de Google y quizás auditarla. Eso será otro ADR.

## Alternativas consideradas
- **Campo de título propio:** es más claro, pero toca el modelo de textos de todas las redes. Se descartó por ahora.
- **Solo `youtube.upload`:** es el scope mínimo, pero no permite borrar ni, probablemente, leer el estado. El operador eligió borrar desde AgentSales.
- **`publishAt` de YouTube:** obligaría a subir antes y en privado, y sería un camino distinto al de las otras redes.
