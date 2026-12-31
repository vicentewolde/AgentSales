import {
  type TourOrderBody,
  type TourScenePatchBody,
  type TourScenesResponse,
  tourSceneResponseSchema,
  tourScenesResponseSchema,
} from "@agentsales/api/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { unwrap } from "../api/client.js";
import { useApiClient } from "../api/context.js";
import { listingPageKeys } from "./listing-page.js";

// F13 §4.5 (ADR-0050): las vistas del recorrido 3D propio de una propiedad en el panel.

export const listingTourKeys = {
  all: ["listing-tour"] as const,
  scenes: (id: string) => [...listingTourKeys.all, id] as const,
};

/** `GET /listings/:id/tour`: las vistas en su orden (las URLs firmadas vencen a la hora). */
export function useListingTour(id: string) {
  const client = useApiClient();
  return useQuery({
    queryKey: listingTourKeys.scenes(id),
    queryFn: ({ signal }) =>
      unwrap(
        client.listings[":id"].tour.$get({ param: { id } }, { init: { signal } }),
        tourScenesResponseSchema,
      ),
    staleTime: 10 * 60 * 1000,
  });
}

/** Después de un cambio: las vistas y la página pública (que las muestra). */
function useRefresh(id: string) {
  const queryClient = useQueryClient();
  return (scenes?: TourScenesResponse) => {
    if (scenes !== undefined) queryClient.setQueryData(listingTourKeys.scenes(id), scenes);
    else void queryClient.invalidateQueries({ queryKey: listingTourKeys.scenes(id) });
    void queryClient.invalidateQueries({ queryKey: listingPageKeys.all });
  };
}

/** `PATCH …/tour/scenes/:sceneId`: nombre, punto inicial o dar vuelta. */
export function useUpdateTourScene(id: string) {
  const client = useApiClient();
  const refresh = useRefresh(id);
  return useMutation({
    mutationFn: ({ sceneId, ...json }: TourScenePatchBody & { sceneId: string }) =>
      unwrap(
        client.listings[":id"].tour.scenes[":sceneId"].$patch({ param: { id, sceneId }, json }),
        tourSceneResponseSchema,
      ),
    onSuccess: () => refresh(),
  });
}

/** `PUT …/tour/order`: todas las vistas en el orden nuevo. */
export function useOrderTourScenes(id: string) {
  const client = useApiClient();
  const refresh = useRefresh(id);
  return useMutation({
    mutationFn: (json: TourOrderBody) =>
      unwrap(
        client.listings[":id"].tour.order.$put({ param: { id }, json }),
        tourScenesResponseSchema,
      ),
    onSuccess: (scenes) => refresh(scenes),
  });
}

/** `DELETE …/tour/scenes/:sceneId`: quita la vista y su archivo. */
export function useRemoveTourScene(id: string) {
  const client = useApiClient();
  const refresh = useRefresh(id);
  return useMutation({
    mutationFn: async (sceneId: string) => {
      const response = await client.listings[":id"].tour.scenes[":sceneId"].$delete({
        param: { id, sceneId },
      });
      if (!response.ok) await unwrap(Promise.resolve(response), tourSceneResponseSchema);
    },
    onSuccess: () => refresh(),
  });
}

export { useRefresh as useRefreshListingTour };
