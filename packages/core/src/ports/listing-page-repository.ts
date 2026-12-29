import type { Listing } from "../listing.js";
import type { ListingPage } from "../listing-page.js";

/**
 * La página pública de cada propiedad (spec F13 §4.3): las columnas `page_*` de `listings`. Aparte
 * de `ListingRepository` para no cambiar la entidad `Listing` (que va al panel, la CLI y la IA).
 * Errores (`AppError`):
 * - `set` con un nombre que ya usa otra propiedad → `LISTING_PAGE_SLUG_TAKEN` (409);
 * - fallo de conexión → `DB_UNAVAILABLE`, reintentable.
 */
export interface ListingPageRepository {
  /** La página de la propiedad (la vacía si nunca la tuvo), o `null` si la propiedad no existe. */
  get(listingId: string): Promise<ListingPage | null>;
  /** Guarda la página entera; `null` si la propiedad no existe. Validar es de core. */
  set(listingId: string, page: ListingPage): Promise<ListingPage | null>;
  /**
   * La propiedad y su página por el nombre exacto, encendida o no (decidir qué se muestra es de
   * core); `null` si ningún aviso lo usa.
   */
  findBySlug(slug: string): Promise<{ listing: Listing; page: ListingPage } | null>;
  /** Los nombres en uso que empiezan con `prefix` (para sugerir uno libre, D5). */
  slugsWithPrefix(prefix: string): Promise<string[]>;
}
