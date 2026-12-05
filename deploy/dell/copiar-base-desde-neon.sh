#!/usr/bin/env bash
# Copia la base de Neon a la base del Dell (ADR-0046, docs/15-servidor-dell.md, paso 6). Lo corre
# el operador UNA vez, con Fly ya detenido (si no, lo que pase en Fly después de copiar se pierde).
#
#   cd deploy/dell && ./copiar-base-desde-neon.sh
#
# Lee la conexión de Neon de NEON_DATABASE_URL en ../../.env.dell, sin imprimirla nunca. Vuelca con
# pg_dump 18 (el de la imagen postgres:18, la misma versión que Neon) y restaura en el servicio `db`
# sin los dueños ni permisos de Neon. Se niega si la base del Dell ya tiene tablas (no pisa nada).
set -euo pipefail

cd "$(dirname "$0")"
ENV_FILE=../../.env.dell
[ -f "$ENV_FILE" ] || { echo "Falta $ENV_FILE (paso 4 de la guía)."; exit 1; }

NEON_URL="$(grep -E '^NEON_DATABASE_URL=' "$ENV_FILE" | head -1 | cut -d= -f2-)"
[ -n "$NEON_URL" ] || { echo "Falta NEON_DATABASE_URL en $ENV_FILE (la conexión directa de Neon, sin -pooler)."; exit 1; }

compose() { docker compose --env-file "$ENV_FILE" "$@"; }

echo "Encendiendo solo la base del Dell…"
compose up -d --wait db

tables="$(compose exec -T db psql -U agentsales -d agentsales -tAc \
  "select count(*) from information_schema.tables where table_schema not in ('pg_catalog','information_schema')")"
if [ "$tables" != "0" ]; then
  echo "La base del Dell ya tiene $tables tablas: no copio encima. Si quieres empezar de cero, pregunta antes (borra datos)."
  exit 1
fi

dump="$(mktemp -d)/neon.dump"
trap 'rm -rf "$(dirname "$dump")"' EXIT

echo "Volcando Neon (puede tardar un par de minutos)…"
# La URL va por variable de entorno, nunca en los argumentos (se vería en `ps`).
docker run --rm -e NEON_URL="$NEON_URL" -v "$(dirname "$dump")":/out postgres:18 \
  sh -c 'pg_dump --format=custom --no-owner --no-acl --file=/out/neon.dump "$NEON_URL"'

echo "Restaurando en el Dell…"
compose exec -T db pg_restore --no-owner --no-acl -U agentsales -d agentsales < "$dump"

echo "Listo. Filas de publicaciones copiadas:"
compose exec -T db psql -U agentsales -d agentsales -tAc "select count(*) from publications"
