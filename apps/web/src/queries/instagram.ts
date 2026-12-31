import {
  type IgKeywordBody,
  igConversationDetailResponseSchema,
  igConversationListResponseSchema,
  igConversationResponseSchema,
  igKeywordListResponseSchema,
  igMessageListResponseSchema,
} from "@agentsales/api/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { unwrap } from "../api/client.js";
import { useApiClient } from "../api/context.js";

// Respuestas en Instagram (F13 etapa 2, ADR-0049): la palabra clave de una propiedad, el registro
// del día y las conversaciones que esperan al corredor. Las conversaciones tienen datos personales
// de terceros: se piden solo a pedido y no se guardan fuera de la caché de la página.

export const instagramKeys = {
  all: ["instagram"] as const,
  keyword: (listingId: string) => [...instagramKeys.all, "keyword", listingId] as const,
  messages: (brokerId: string, day: string | null) =>
    [...instagramKeys.all, "messages", brokerId, day] as const,
  conversations: (brokerId: string) => [...instagramKeys.all, "conversations", brokerId] as const,
  conversation: (id: string) => [...instagramKeys.all, "conversation", id] as const,
};

/** `GET /listings/:id/instagram-keyword`: las palabras de la propiedad y las cuentas posibles. */
export function useListingKeyword(listingId: string) {
  const client = useApiClient();
  return useQuery({
    queryKey: instagramKeys.keyword(listingId),
    queryFn: ({ signal }) =>
      unwrap(
        client.listings[":id"]["instagram-keyword"].$get(
          { param: { id: listingId } },
          { init: { signal } },
        ),
        igKeywordListResponseSchema,
      ),
  });
}

/** `PUT` (guardar) o `DELETE` (quitar) la palabra; la respuesta reemplaza el estado. */
export function useSaveListingKeyword(listingId: string) {
  const client = useApiClient();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (
      input: { remove: true; accountId: string } | { remove: false; body: IgKeywordBody },
    ) =>
      input.remove
        ? unwrap(
            client.listings[":id"]["instagram-keyword"].$delete({
              param: { id: listingId },
              query: { account: input.accountId },
            }),
            igKeywordListResponseSchema,
          )
        : unwrap(
            client.listings[":id"]["instagram-keyword"].$put({
              param: { id: listingId },
              json: input.body,
            }),
            igKeywordListResponseSchema,
          ),
    onSuccess: (data) => queryClient.setQueryData(instagramKeys.keyword(listingId), data),
  });
}

/** `GET /brokers/:id/instagram/messages`: el registro de un día (por defecto, hoy en Chile). */
export function useInstagramMessages(brokerId: string | undefined, day: string | null) {
  const client = useApiClient();
  return useQuery({
    queryKey: instagramKeys.messages(brokerId ?? "", day),
    enabled: brokerId !== undefined,
    queryFn: ({ signal }) =>
      unwrap(
        client.brokers[":id"].instagram.messages.$get(
          {
            param: { id: brokerId ?? "" },
            query: { limit: "200", ...(day === null ? {} : { day }) },
          },
          { init: { signal } },
        ),
        igMessageListResponseSchema,
      ),
  });
}

/** `GET /brokers/:id/instagram/conversations?state=human`: las que esperan al corredor. */
export function useInstagramConversations(brokerId: string | undefined) {
  const client = useApiClient();
  return useQuery({
    queryKey: instagramKeys.conversations(brokerId ?? ""),
    enabled: brokerId !== undefined,
    queryFn: async ({ signal }) =>
      (
        await unwrap(
          client.brokers[":id"].instagram.conversations.$get(
            { param: { id: brokerId ?? "" }, query: { state: "human", limit: "50" } },
            { init: { signal } },
          ),
          igConversationListResponseSchema,
        )
      ).conversations,
  });
}

/** `GET /instagram/conversations/:id`: la conversación con lo que escribió la persona. */
export function useInstagramConversation(id: string | null) {
  const client = useApiClient();
  return useQuery({
    queryKey: instagramKeys.conversation(id ?? ""),
    enabled: id !== null,
    gcTime: 0,
    queryFn: ({ signal }) =>
      unwrap(
        client.instagram.conversations[":id"].$get(
          { param: { id: id ?? "" } },
          { init: { signal } },
        ),
        igConversationDetailResponseSchema,
      ),
  });
}

/** `POST /instagram/conversations/:id/return`: vuelve a las respuestas automáticas. */
export function useReturnConversation() {
  const client = useApiClient();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) =>
      unwrap(
        client.instagram.conversations[":id"].return.$post({ param: { id } }),
        igConversationResponseSchema,
      ),
    onSettled: () => void queryClient.invalidateQueries({ queryKey: instagramKeys.all }),
  });
}
