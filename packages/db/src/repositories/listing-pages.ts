import {
  AppError,
  type ListingPage,
  type ListingPageRepository,
  listingPageAreaSchema,
} from "@agentsales/core";
import { eq, like } from "drizzle-orm";
import type { SchemaDatabase } from "../client.js";
import { isUniqueViolation, withDbErrors } from "../errors.js";
import { listings } from "../schema.js";
import { toListing } from "./listings.js";

const PAGE_SLUG_UNIQUE = "listings_page_slug_unique";

const pageColumns = {
  enabled: listings.pageEnabled,
  slug: listings.pageSlug,
  tourUrl: listings.pageTourUrl,
  aerialMediaId: listings.pageAerialMediaId,
  area: listings.pageArea,
};

type PageRow = {
  enabled: boolean;
  slug: string | null;
  tourUrl: string | null;
  aerialMediaId: string | null;
  area: unknown;
};

/**
 * Fila → página. Un `page_area` que no calza (editado a mano) es `LISTING_ROW_INVALID`, como el
 * resto de la fila del aviso.
 */
function toPage(listingId: string, row: PageRow): ListingPage {
  let area: ListingPage["area"] = null;
  if (row.area !== null) {
    const parsed = listingPageAreaSchema.safeParse(row.area);
    if (!parsed.success) {
      throw new AppError(
        "LISTING_ROW_INVALID",
        `El aviso ${listingId} tiene una ubicación inválida`,
        {
          details: { id: listingId, issues: parsed.error.issues },
        },
      );
    }
    area = parsed.data;
  }
  return {
    enabled: row.enabled,
    slug: row.slug,
    tourUrl: row.tourUrl,
    aerialMediaId: row.aerialMediaId,
    area,
  };
}

/** `%` y `_` son comodines de `LIKE`: un nombre válido no los tiene, pero por si acaso. */
const escapeLike = (text: string) => text.replace(/[\\%_]/g, (char) => `\\${char}`);

/** `ListingPageRepository` sobre Drizzle: las columnas `page_*` de `listings` (migración 0031). */
export function createListingPageRepository(db: SchemaDatabase): ListingPageRepository {
  return {
    get(listingId) {
      return withDbErrors(async () => {
        const [row] = await db.select(pageColumns).from(listings).where(eq(listings.id, listingId));
        return row === undefined ? null : toPage(listingId, row);
      });
    },

    async set(listingId, page) {
      try {
        return await withDbErrors(async () => {
          const [row] = await db
            .update(listings)
            .set({
              pageEnabled: page.enabled,
              pageSlug: page.slug,
              pageTourUrl: page.tourUrl,
              pageAerialMediaId: page.aerialMediaId,
              pageArea: page.area,
            })
            .where(eq(listings.id, listingId))
            .returning(pageColumns);
          return row === undefined ? null : toPage(listingId, row);
        });
      } catch (error) {
        if (isUniqueViolation(error, PAGE_SLUG_UNIQUE)) {
          throw new AppError(
            "LISTING_PAGE_SLUG_TAKEN",
            `Ya hay una página con el nombre ${page.slug}`,
            {
              cause: error,
            },
          );
        }
        throw error;
      }
    },

    findBySlug(slug) {
      return withDbErrors(async () => {
        const [row] = await db.select().from(listings).where(eq(listings.pageSlug, slug));
        if (row === undefined) return null;
        return {
          listing: toListing(row),
          page: toPage(row.id, {
            enabled: row.pageEnabled,
            slug: row.pageSlug,
            tourUrl: row.pageTourUrl,
            aerialMediaId: row.pageAerialMediaId,
            area: row.pageArea,
          }),
        };
      });
    },

    slugsWithPrefix(prefix) {
      return withDbErrors(async () => {
        const rows = await db
          .select({ slug: listings.pageSlug })
          .from(listings)
          .where(like(listings.pageSlug, `${escapeLike(prefix)}%`));
        return rows.flatMap(({ slug }) => (slug === null ? [] : [slug])).sort();
      });
    },
  };
}
