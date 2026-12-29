import { type GetPublicListingDeps, getPublicListing, isAppError } from "@agentsales/core";
import { Hono } from "hono";
import type { AppEnv } from "../auth.js";
import { type PublicListingResponse, publicListingParamSchema } from "../contracts/index.js";
import { validated } from "../validation.js";

/** Las URLs firmadas de la página pública: lo que dura abierta sin recargar (1 hora). */
export const PUBLIC_LISTING_URL_TTL_SECONDS = 60 * 60;

/**
 * Las cabeceras de toda respuesta pública de una propiedad: nada en caché (las URLs firmadas
 * vencen y la página puede apagarse) y fuera de los buscadores hasta que el operador lo decida
 * (spec F13 §3, ADR-0047).
 */
export const PUBLIC_LISTING_HEADERS = {
  "Cache-Control": "no-store",
  "X-Robots-Tag": "noindex, nofollow",
} as const;

/**
 * `/public/listings/:slug` (F13, ADR-0047): la única lectura de una propiedad sin sesión. Una
 * página apagada y un nombre que no existe responden el mismo 404 (`LISTING_PAGE_NOT_FOUND`); el
 * límite de pedidos propio va en `rateLimitByIp`.
 */
export function publicListingRoutes(deps: GetPublicListingDeps) {
  return new Hono<AppEnv>().get(
    "/listings/:slug",
    validated("param", publicListingParamSchema),
    async (c) => {
      for (const [name, value] of Object.entries(PUBLIC_LISTING_HEADERS)) c.header(name, value);
      const { view } = await getPublicListing(deps, {
        slug: c.req.valid("param").slug,
        ttlSeconds: PUBLIC_LISTING_URL_TTL_SECONDS,
      });
      const body: PublicListingResponse = view;
      return c.json(body, 200);
    },
  );
}

/** Lo que llevan las etiquetas Open Graph de `/p/:slug` (las pone `server-app.ts`). */
export type PublicListingMeta = { title: string; description: string; imageUrl: string | null };

/**
 * La foto de las etiquetas Open Graph se firma por un día: WhatsApp e Instagram la leen al
 * compartir el enlace y guardan su copia.
 */
export const PUBLIC_LISTING_OG_IMAGE_TTL_SECONDS = 24 * 60 * 60;

/**
 * Las etiquetas Open Graph de una página pública (spec F13 §2): título, precio y comuna, y la
 * primera foto. `null` si la página no existe o está apagada (lo mismo para las dos); una
 * propiedad que no está disponible lleva solo «ya no está disponible», sin datos.
 */
export async function publicListingMeta(
  deps: GetPublicListingDeps,
  slug: string,
): Promise<PublicListingMeta | null> {
  try {
    const { view } = await getPublicListing(deps, {
      slug,
      ttlSeconds: PUBLIC_LISTING_OG_IMAGE_TTL_SECONDS,
    });
    if (!view.available) {
      return {
        title: "Propiedad no disponible",
        description: "Esta propiedad ya no está disponible.",
        imageUrl: null,
      };
    }
    return {
      title: view.title,
      description: [view.price.formatted, view.comuna].filter(Boolean).join(" · "),
      imageUrl: view.photos[0]?.url ?? null,
    };
  } catch (error) {
    if (isAppError(error) && error.code === "LISTING_PAGE_NOT_FOUND") return null;
    throw error;
  }
}
