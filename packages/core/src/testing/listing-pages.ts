import { AppError } from "../errors.js";
import { EMPTY_LISTING_PAGE, type ListingPage } from "../listing-page.js";
import type { ListingPageRepository } from "../ports/listing-page-repository.js";
import type { ListingRepository } from "../ports/listing-repository.js";
import { structuredCopy } from "./copy.js";

/**
 * Las páginas públicas en memoria (spec F13 §4.3), sobre un repositorio de avisos (en memoria o
 * no): como en la base, el nombre es único en toda la instancia.
 */
export function createInMemoryListingPageRepository(deps: {
  listings: Pick<ListingRepository, "get">;
}): ListingPageRepository {
  const pages = new Map<string, ListingPage>();
  return {
    async get(listingId) {
      if ((await deps.listings.get(listingId)) === null) return null;
      return structuredCopy(pages.get(listingId) ?? EMPTY_LISTING_PAGE);
    },
    async set(listingId, page) {
      if ((await deps.listings.get(listingId)) === null) return null;
      const clash =
        page.slug !== null &&
        [...pages].some(([id, other]) => id !== listingId && other.slug === page.slug);
      if (clash) {
        throw new AppError(
          "LISTING_PAGE_SLUG_TAKEN",
          `Ya hay una página con el nombre ${page.slug}`,
        );
      }
      pages.set(listingId, structuredCopy(page));
      return structuredCopy(page);
    },
    async findBySlug(slug) {
      for (const [listingId, page] of pages) {
        if (page.slug !== slug) continue;
        const listing = await deps.listings.get(listingId);
        return listing === null ? null : { listing, page: structuredCopy(page) };
      }
      return null;
    },
    async slugsWithPrefix(prefix) {
      return [...pages.values()]
        .flatMap((page) => (page.slug?.startsWith(prefix) ? [page.slug] : []))
        .sort();
    },
  };
}
