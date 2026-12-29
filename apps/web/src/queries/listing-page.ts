import {
  type ListingPageBody,
  type ListingPageResponse,
  listingPageResponseSchema,
  publicListingResponseSchema,
} from "@agentsales/api/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ApiError, unwrap } from "../api/client.js";
import { useApiClient } from "../api/context.js";

// F13 (spec §4.2, ADR-0047): la página pública de una propiedad. El bloque del panel la lee y la
// cambia con sesión; la página `/p/:slug` la lee sin sesión.

export const listingPageKeys = {
  all: ["listing-page"] as const,
  state: (id: string) => [...listingPageKeys.all, "state", id] as const,
  public: (slug: string) => [...listingPageKeys.all, "public", slug] as const,
};

/** `GET /listings/:id/page`: encendida o no, su nombre, extras, enlace y nombre sugerido. */
export function useListingPage(id: string) {
  const client = useApiClient();
  return useQuery({
    queryKey: listingPageKeys.state(id),
    queryFn: ({ signal }) =>
      unwrap(
        client.listings[":id"].page.$get({ param: { id } }, { init: { signal } }),
        listingPageResponseSchema,
      ),
  });
}

/** `PUT /listings/:id/page`: encender, apagar o ajustar; la respuesta reemplaza el estado. */
export function useSetListingPage(id: string) {
  const client = useApiClient();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: ListingPageBody) =>
      unwrap(
        client.listings[":id"].page.$put({ param: { id }, json: body }),
        listingPageResponseSchema,
      ),
    onSuccess: (state: ListingPageResponse) => {
      queryClient.setQueryData(listingPageKeys.state(id), state);
    },
  });
}

/**
 * Las URLs firmadas de la página pública vencen a la hora (`PUBLIC_LISTING_URL_TTL_SECONDS`): los
 * datos se consideran frescos 10 min y se descartan a los 30 sin uso, bien antes de que venzan.
 */
const PUBLIC_STALE_MS = 10 * 60 * 1000;
const PUBLIC_GC_MS = 30 * 60 * 1000;

/** Si el error es «esta página no existe» (apagada, inexistente o un nombre mal escrito). */
export const isPublicPageMissing = (error: unknown): boolean =>
  error instanceof ApiError &&
  (error.code === "LISTING_PAGE_NOT_FOUND" || error.code === "REQUEST_INVALID");

/** `GET /public/listings/:slug`, sin sesión. Un 404 no se reintenta. */
export function usePublicListing(slug: string) {
  const client = useApiClient();
  return useQuery({
    queryKey: listingPageKeys.public(slug),
    queryFn: ({ signal }) =>
      unwrap(
        client.public.listings[":slug"].$get({ param: { slug } }, { init: { signal } }),
        publicListingResponseSchema,
      ),
    staleTime: PUBLIC_STALE_MS,
    gcTime: PUBLIC_GC_MS,
    retry: (failureCount, error) => !isPublicPageMissing(error) && failureCount < 1,
  });
}
