# AgentSales en el Dell (guía del operador)

Desde ADR-0046 la instancia principal deja Fly.io y Neon. Todo corre en el Dell con Docker:

- la base de datos;
- la API con el panel;
- el worker;
- un túnel de Cloudflare.

El dominio sigue siendo `https://agentsales.agentpey.com`. R2 sigue igual: medios y respaldos.

**Lo hace el operador.** Instalar, encender, apagar y actualizar el Dell, cambiar DNS y todo lo de Fly es tuyo, como era desplegar (spec F8, D8). Claude prepara los archivos y te acompaña paso a paso, pero no corre `fly`, no lee `.env.dell` y no cambia `PUBLISH_MODE`.

**Tiempo:**
- Pasos 1 a 5, preparación sin corte: unas 2 a 3 horas, más la propagación del DNS (hasta 24 h).
- Paso 6, el corte: unos 30 minutos, con minutos sin servicio.
- Paso 7: mirar 2 o 3 días.
- Paso 8: cancelar Fly y Neon.

---

## 1. Docker en el Dell

```bash
sudo apt update
sudo apt install -y docker.io docker-compose-v2
sudo systemctl enable --now docker     # que arranque solo con el equipo
sudo usermod -aG docker "$USER"        # cierra sesión y vuelve a entrar para que valga
docker compose version                 # debe responder
```

Revisa que el Dell no se suspenda (Configuración → Energía → Suspensión automática: nunca). Lo ideal es que vuelva a encender solo si se corta la luz: es una opción de la BIOS («AC Power Recovery» o «Restore on AC Power Loss»: On).

## 2. Cloudflare: cuenta y DNS de `agentpey.com`

Un túnel con el nombre `agentsales.agentpey.com` exige que el DNS de `agentpey.com` esté en Cloudflare. Hoy está en Vercel. El sitio sigue en Vercel: solo cambia quién responde el DNS.

1. Crea una cuenta en **dash.cloudflare.com** (plan **Free**).
2. **Add a domain** → `agentpey.com` → plan Free. Cloudflare copia los registros que encuentra.
3. **Compara registro por registro** con Vercel (Vercel → Domains → `agentpey.com` → DNS records), y agrega a mano los que falten. Son obligatorios:
   - los del sitio (la raíz y `www`, hacia Vercel);
   - el `TXT` de TikTok (`tiktok-developers-site-verification=…`);
   - cualquier otro `TXT` de verificación (Meta, Google);
   - el correo (`MX`), si lo hay;
   - el de `agentsales` (hoy, hacia Fly).

   Pon **todos** en «DNS only» (nube gris), no en «Proxied»: Vercel y Fly hacen su propio HTTPS.
4. Cambia los nameservers por los dos que te da Cloudflare, donde está registrado el dominio. Si el dominio se compró en Vercel, es en Vercel → Domains → `agentpey.com` → Nameservers.
5. Espera a que Cloudflare diga **Active**: minutos u horas, hasta 24 h. Después revisa que `agentpey.com` y `agentsales.agentpey.com` abran como siempre. Si no, revisa el paso 3 antes de seguir.

## 3. El túnel

1. En Cloudflare: **Zero Trust** → **Networks** → **Tunnels** → **Create a tunnel** → **Cloudflared** → nombre `agentsales-dell`.
2. Copia el **token** que aparece en el comando de instalación (lo que va después de `--token`). No instales nada con ese comando: el túnel corre dentro de Docker. Guárdalo en `.env.dell` (paso 4) y no lo pegues en el chat.
3. **Public hostname**, por ahora uno de **prueba**:
   - Subdomain `agentsales-dell`, domain `agentpey.com`.
   - Type `HTTP`, URL `api:8080`.

   El nombre de verdad (`agentsales`) se cambia en el corte (paso 6).

## 4. El archivo `.env.dell`

En la raíz del repo del Dell (`~/agentes/AgentSales/.env.dell`; git no lo sube porque `.gitignore` cubre `.env.*`). Copia los valores **exactos** de tu `.env.production`, los mismos que subiste a Fly:

- `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET`
- `BACKUP_R2_ACCESS_KEY_ID`, `BACKUP_R2_SECRET_ACCESS_KEY`
- **`APP_ENCRYPTION_KEY`, idéntica.** Si cambia, los tokens guardados de todas las redes quedan ilegibles y hay que reconectarlo todo.
- `ANTHROPIC_API_KEY`
- `INSTAGRAM_APP_ID`, `INSTAGRAM_APP_SECRET`, `FACEBOOK_APP_SECRET`
- `INSTAGRAM_WEBHOOK_VERIFY_TOKEN` (F13 etapa 2, opcional): solo cuando configures el webhook de Instagram; una clave larga (16 caracteres o más) que escribes igual en el panel de Meta (`docs/08-guia-operador.md`, «Respuestas en Instagram», paso 10)
- `ML_APP_ID`, `ML_CLIENT_SECRET`
- `LINKEDIN_CLIENT_ID`, `LINKEDIN_CLIENT_SECRET`
- `X_CLIENT_ID`, `X_CLIENT_SECRET`
- `YOUTUBE_CLIENT_ID`, `YOUTUBE_CLIENT_SECRET`
- `TIKTOK_CLIENT_KEY`, `TIKTOK_CLIENT_SECRET`, si los tienes
- `PIXABAY_API_KEY`, `GEMINI_API_KEY`, `BCCH_API_TOKEN`
- las `*_REDIRECT_URI` que hayas subido como secreto (si no, salen solas de `PUBLIC_URL`);
- cualquier otro secreto que hayas subido a Fly. Compara con `fly secrets list -a agentsales`, que muestra solo los nombres.

**No** copies `FLY_WORKER_WAKE_TOKEN` ni `PUBLISH_MODE` como secreto.

Y agrega estas líneas nuevas:

```bash
# La base del Dell. Genera la clave con: openssl rand -hex 24
POSTGRES_PASSWORD=<clave larga>
DATABASE_URL=postgresql://agentsales:<la misma clave>@db:5432/agentsales?sslmode=disable
# Solo para copiar la base en el corte (el DATABASE_URL de Neon de hoy, el directo, sin -pooler).
NEON_DATABASE_URL=postgresql://…neon.tech/neondb?sslmode=require
# El túnel (paso 3).
TUNNEL_TOKEN=<token del túnel>
# Déjalo en dry-run hasta el corte. En el corte lo cambias tú a live (paso 6).
PUBLISH_MODE=dry-run
```

`chmod 600 .env.dell`, para que solo tu usuario lo lea.

El resto de la configuración (`PUBLIC_URL`, la cabecera de la IP, el respaldo diario a R2 y el worker siempre encendido) está en `deploy/dell/docker-compose.yml`.

## 5. Ensayo sin corte

Con Fly todavía funcionando, pruebas el Dell con una copia de la base, **sin el worker**, para que nada publique.

```bash
cd ~/agentes/AgentSales && git pull
cd deploy/dell
docker compose --env-file ../../.env.dell build          # la primera vez, unos 10 minutos
./copiar-base-desde-neon.sh                               # copia de prueba
docker compose --env-file ../../.env.dell up -d db migrate api tunnel   # SIN worker
curl -s http://127.0.0.1:8080/api/health/live             # debe responder ok
```

Abre `https://agentsales-dell.agentpey.com`: entra con tu usuario y el doble factor, y mira que estén tus posts, la agenda y las cuentas.

Después **borra el ensayo**. El corte copia la base de nuevo, con lo último:

```bash
docker compose --env-file ../../.env.dell down -v        # -v borra la base de PRUEBA del Dell
```

## 6. El corte

Hazlo lejos de un post programado: mira la agenda, por ejemplo a media tarde, no cerca de las 11:00 ni de las 21:00. Durante estos minutos el panel no responde y nada publica.

1. **Que Fly no vuelva a encenderse**, para que nunca haya dos workers publicando:
   ```bash
   gh workflow disable worker-schedule.yml     # el encendido horario del worker en Fly
   gh workflow disable deploy.yml              # ya no se despliega a Fly
   fly scale count api=0 worker=0 -a agentsales --yes   # Fly sin máquinas (la app queda, para volver)
   fly status -a agentsales                    # no debe quedar ninguna máquina
   ```
2. **Copiar la base:**
   ```bash
   cd ~/agentes/AgentSales/deploy/dell
   ./copiar-base-desde-neon.sh
   ```
3. **Modo en vivo:** en `.env.dell`, cambia `PUBLISH_MODE=dry-run` por `PUBLISH_MODE=live` (instrucción tuya, igual que en Fly). Las marcas en vivo vienen con la base.
4. **Encender todo:**
   ```bash
   docker compose --env-file ../../.env.dell up -d
   docker compose --env-file ../../.env.dell ps              # db, api, worker y tunnel «running»; migrate «exited (0)»
   ```
5. **El dominio de verdad:**
   - En Cloudflare → DNS, **borra** los registros de `agentsales` que apuntaban a Fly.
   - Después, en el túnel (Zero Trust → Tunnels → `agentsales-dell` → Public hostname), agrega `agentsales` · `agentpey.com` → `HTTP` `api:8080`.
   - Puedes dejar o borrar el de prueba.
6. **Comprobar:**
   ```bash
   curl -s https://agentsales.agentpey.com/api/health
   pnpm -s cli status      # PUBLISH_MODE live y las marcas en vivo
   pnpm -s cli agenda --broker agentpey
   ```
   Entra al panel. Las cuentas deben seguir conectadas.

## 7. Mirar 2 o 3 días

- Que cada post programado salga a su hora (`pnpm -s cli agenda`, o «Hoy» en el panel).
- Logs: `docker compose --env-file ../../.env.dell logs -f worker`, o `api`, `tunnel`, `db`.
- El respaldo diario a R2 (13:00 de Chile): «Respaldo de la base» en la agenda.
- Recomendado: un monitor gratuito (UptimeRobot o similar) a `https://agentsales.agentpey.com/api/health/live`, que te avise por correo si el Dell se cae.

**Volver a Fly** si algo sale mal en estos días:
1. `docker compose … down`.
2. Copia la base del Dell de vuelta a Neon; pídele a Claude el comando, porque lo nuevo está solo en el Dell.
3. `fly scale count api=1 worker=1 -a agentsales`.
4. Vuelve a poner el registro de `agentsales` hacia Fly y quita el nombre del túnel.
5. `gh workflow enable worker-schedule.yml deploy.yml`.

## 8. Cancelar Fly y Neon

Después de 2 o 3 días con todo publicando bien desde el Dell:

1. Fly: `fly apps destroy agentsales`. Después, en fly.io → Billing, revisa que no quede nada cobrando.
2. Neon: baja el proyecto al plan **Free**, o bórralo. Puedes dejarlo una semana en Free, sin usar, como copia extra. Lo que se paga es el plan Build.

## Día a día

| Qué | Comando (en `deploy/dell`) |
|---|---|
| Estado | `docker compose --env-file ../../.env.dell ps` |
| Logs | `docker compose --env-file ../../.env.dell logs -f worker` |
| Actualizar a una versión nueva de `main` | `git pull && docker compose --env-file ../../.env.dell up -d --build` (aplica las migraciones solo) |
| Reiniciar | `docker compose --env-file ../../.env.dell restart api worker` |
| Apagar todo | `docker compose --env-file ../../.env.dell down` (sin `-v`: **`-v` borra la base**) |

Si el Dell se apaga o pierde internet: al volver, Docker levanta todo solo. Lo programado que venció hace menos de 12 horas sale al tiro. Lo más viejo queda «atrasado» en la agenda para reprogramar.
