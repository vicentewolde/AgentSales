# ADR-0046 · El servidor de producción pasa de Fly.io y Neon al Dell

- **Estado:** Aceptado (2026-12-05)
- **Fecha:** 2026-12-05
- **Reemplaza a / Modifica a:**
  - Modifica **ADR-0007** (Neon + R2): la base de producción pasa a un Postgres en el Dell. R2 sigue igual (medios y respaldos).
  - Modifica el hosting de la spec F8 (D7, D8): Fly.io deja de alojar la instancia principal.
  - **ADR-0037** y **ADR-0044** (apagar el worker y encenderlo con la API de Machines) quedan sin efecto en el Dell: el worker queda siempre encendido. El código sigue y se apaga solo sin `FLY_WORKER_WAKE_TOKEN`.

## Contexto
- El 2026-12-05 Vinny decidió dejar de pagar Fly.io (unos US$10 al mes) y Neon (plan Build, US$10 al mes). Correrá todo en el Dell, que queda dedicado y casi siempre encendido. El Dell tiene 16 núcleos, 30 GB de RAM, 1,8 TB de disco, Ubuntu 26.04 y la suspensión desactivada.
- Eligió mover la base al mismo tiempo («todo al Dell de una vez») en vez de dejarla en Neon.
- La app ya es una imagen Docker con dos procesos (la API con el panel, y el worker). Nada del código depende de Fly salvo:
  - el encendido del worker (opcional);
  - la cabecera de la IP del cliente (`CLIENT_IP_HEADER`, configurable).
- La validación del entorno exigía `sslmode=require`, pensada para Neon. Una base en la red interna de Docker no tiene certificado.
- El respaldo era semanal para no gastar la transferencia de Neon. Con la base en un solo disco, el respaldo es la única copia fuera del equipo.

## Decisión
1. **Docker Compose en el Dell** (`deploy/dell/docker-compose.yml`), con cinco servicios:
   - `db`: `postgres:18`, la misma versión mayor que Neon, en un volumen y sin puertos hacia afuera.
   - `migrate`: las migraciones antes de arrancar; reemplaza el `release_command` de Fly.
   - `api`.
   - `worker`.
   - `tunnel`: `cloudflared`, un túnel con token.

   Todos con `restart: unless-stopped`. Los secretos van en `.env.dell`, fuera de git.
2. **El dominio no cambia:** `agentsales.agentpey.com` llega al Dell por el túnel de Cloudflare.
   - Así siguen valiendo las direcciones de retorno registradas en Meta, Google, X, LinkedIn, TikTok y Mercado Libre.
   - El DNS de `agentpey.com` pasa de Vercel a Cloudflare, el plan gratis. Un túnel con un nombre propio lo exige.
   - El sitio `agentpey.com` sigue en Vercel, con los mismos registros copiados a Cloudflare.
3. **`DATABASE_URL` acepta `sslmode=disable` solo con un host local**: `localhost`, `127.0.0.1`, `::1` o un nombre sin puntos (el servicio `db`). Cualquier otra base sigue exigiendo `sslmode=require`.
4. **`BACKUP_FREQUENCY`** (`weekly` por defecto, `daily` en el Dell):
   - el respaldo a R2 pasa a ser diario a las 13:00 de Chile;
   - el del arranque corre si el último tiene más de 20 horas.
5. **`PUBLISH_MODE`** lo decide el operador en `.env.dell`; si no lo escribe, Compose usa `dry-run`. La segunda llave (la marca en vivo) viaja con la base.
6. **Corte:**
   - se copia la base de Neon con `deploy/dell/copiar-base-desde-neon.sh`, con Fly detenido y sin máquinas, y con `worker-schedule.yml` desactivado, para que nunca publiquen dos workers;
   - Fly y Neon se cancelan después de 2 o 3 días de posts publicados desde el Dell.
7. Levantar, bajar y actualizar el Dell es del operador, como lo era desplegar en Fly (spec F8, D8). Claude prepara los archivos y la guía (`docs/15-servidor-dell.md`).

## Consecuencias
- **Ahorro:** unos US$20 al mes (Fly más Neon). Cloudflare (túnel y DNS) es gratis.
- **Disponibilidad:**
  - el servicio depende de la luz, del internet y del encendido del Dell;
  - si el Dell está abajo, se cae el panel y los posts no salen;
  - al volver, salen los atrasados de menos de 12 h, y los demás quedan «atrasados» para reprogramar a mano;
  - Docker arranca solo con el equipo y los servicios con él.
- **Datos:**
  - la base vive en un solo disco, sin la restauración a cualquier hora que daba Neon;
  - la protección es el respaldo diario en R2 (se guardan los últimos 14);
  - un disco dañado pierde lo hecho desde el último respaldo.
- **Actualizar:** `deploy.yml` ya no sirve para la instancia principal. Se actualiza en el Dell con `git pull` y `docker compose up -d --build`.
- **Seguridad:**
  - el túnel sale del Dell y no abre puertos en la casa;
  - la base no tiene puertos hacia afuera;
  - el panel sigue con su login, el doble factor y los límites por IP con `CF-Connecting-IP`.

## Alternativas descartadas
- **Mover solo el programa y dejar Neon:** era lo más prudente, pero el ahorro es la mitad, y con el worker siempre encendido Neon no duerme, así que el plan de pago no se ahorra. Vinny eligió mover todo.
- **Un dominio nuevo en Cloudflare** (sin mover el DNS de `agentpey.com`): obligaría a cambiar las direcciones de retorno en todas las redes y rompería el App Review de Meta en curso.
- **Tailscale Funnel** o abrir puertos del router: el primero da un nombre `*.ts.net` (mismo problema del dominio); lo segundo expone la casa y depende de la IP del proveedor.
- **Seguir en Fly con la base en el Dell:** sigue pagando Fly y la base quedaría lejos del programa.
