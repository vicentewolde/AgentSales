import { inScope } from "../access.js";
import { composePhotoSet } from "../content/compose.js";
import { AppError, isAppError } from "../errors.js";
import {
  APPROX_AREA_DEFAULT_RADIUS_M,
  EMPTY_LISTING_PAGE,
  isValidPageSlug,
  isValidTourUrl,
  LISTING_PAGE_UNAVAILABLE_STATUSES,
  type ListingPage,
  type ListingPageArea,
  listingPageAreaSchema,
  listingPagePath,
  type PublicListing,
  pageSlugBase,
  publicListingView,
  roundCoordinate,
  suggestPageSlug,
  whatsappNumber,
} from "../listing-page.js";
import { assertCan, scopeOf } from "../permissions.js";
import type { BrokerRepository } from "../ports/broker-repository.js";
import type { ListingPageRepository } from "../ports/listing-page-repository.js";
import type { ListingRepository } from "../ports/listing-repository.js";
import type { MediaRepository } from "../ports/media-repository.js";
import type { MediaStorage } from "../ports/media-storage.js";
import type { TourSceneRepository } from "../ports/tour-scene-repository.js";
import { listingSubject } from "../subject.js";
import type { User } from "../user.js";

// La página pública de una propiedad (spec F13 §4, ADR-0047): encenderla, apagarla, su nombre y
// sus extras (`setListingPage`), y lo que ve quien abre el enlace (`getPublicListing`).

type Actor = Pick<User, "role" | "brokerId">;

/** Lo que devuelve `PUT /listings/:id/page`: la página, su ruta y si tiene a quién escribir. */
export type ListingPageState = {
  page: ListingPage;
  /** `/p/<nombre>`, o `null` si todavía no tiene nombre. */
  path: string | null;
  /** Si el corredor tiene un WhatsApp que sirve para el botón de contacto. */
  hasContact: boolean;
};

export type SetListingPageDeps = {
  listings: Pick<ListingRepository, "get">;
  listingPages: Pick<ListingPageRepository, "get" | "set" | "slugsWithPrefix">;
  brokers: Pick<BrokerRepository, "findById">;
  media: Pick<MediaRepository, "get">;
};

export type SetListingPageInput = {
  listingId: string;
  enabled: boolean;
  /** Sin el campo, el que tenía; si no tenía y se enciende, el sugerido (D5). */
  slug?: string;
  /** `null` lo quita; sin el campo, queda como estaba. Igual los demás extras. */
  tourUrl?: string | null;
  aerialMediaId?: string | null;
  /** El centro y el radio (por defecto 500 m); se guarda con 3 decimales. */
  approxArea?: { lat: number; lng: number; radiusM?: number } | null;
  /** Encender sin WhatsApp del corredor (la página queda sin botón de contacto). */
  allowNoContact?: boolean;
};

const notFound = (listingId: string) =>
  new AppError("LISTING_NOT_FOUND", `No existe el aviso ${listingId}`, {
    details: { listingId },
  });

/** Un nombre sugerido que choca en la carrera entre dos pedidos se vuelve a sugerir, hasta 3 veces. */
const SUGGEST_ATTEMPTS = 3;

function checkArea(input: NonNullable<SetListingPageInput["approxArea"]>): ListingPageArea {
  const parsed = listingPageAreaSchema.safeParse({
    lat: roundCoordinate(input.lat),
    lng: roundCoordinate(input.lng),
    radiusM: input.radiusM ?? APPROX_AREA_DEFAULT_RADIUS_M,
  });
  if (!parsed.success) {
    throw new AppError(
      "LISTING_PAGE_AREA_INVALID",
      "La ubicación aproximada no sirve: latitud entre -90 y 90, longitud entre -180 y 180 y radio entre 100 y 5000 m",
    );
  }
  return parsed.data;
}

/**
 * Enciende, apaga o ajusta la página pública de una propiedad (spec F13 §4.2). Permiso: el de
 * editar la propiedad (`listings.manage`); la de otro corredor no existe (`LISTING_NOT_FOUND`).
 * Encender (de apagada a encendida) exige que el corredor tenga un WhatsApp que sirva o
 * `allowNoContact` (`LISTING_PAGE_NO_CONTACT`, 409); ajustar una ya encendida no lo vuelve a pedir. Valida el nombre (`LISTING_PAGE_SLUG_INVALID`), el recorrido 3D
 * (solo `https://`, `LISTING_PAGE_TOUR_URL_INVALID`), el video aéreo (un video original de la misma
 * propiedad, `LISTING_PAGE_AERIAL_INVALID`) y la ubicación (`LISTING_PAGE_AREA_INVALID`). Un nombre
 * en uso es `LISTING_PAGE_SLUG_TAKEN` (409). Nunca se llama sin la instrucción del corredor: es
 * publicar (D2).
 */
export async function setListingPage(
  deps: SetListingPageDeps,
  actor: Actor,
  input: SetListingPageInput,
): Promise<ListingPageState> {
  const listing = await deps.listings.get(input.listingId);
  if (listing === null || !inScope(scopeOf(actor), listing.brokerId)) {
    throw notFound(input.listingId);
  }
  assertCan(actor, "listings.manage", listing.brokerId);
  const current = (await deps.listingPages.get(listing.id)) ?? EMPTY_LISTING_PAGE;

  if (input.slug !== undefined && !isValidPageSlug(input.slug)) {
    throw new AppError(
      "LISTING_PAGE_SLUG_INVALID",
      "El nombre de la página va de 3 a 60 caracteres: minúsculas sin tildes, números y guiones entre palabras",
    );
  }
  if (input.tourUrl !== undefined && input.tourUrl !== null && !isValidTourUrl(input.tourUrl)) {
    throw new AppError(
      "LISTING_PAGE_TOUR_URL_INVALID",
      "El enlace del recorrido 3D tiene que empezar con https:// (hasta 500 caracteres)",
    );
  }
  if (input.aerialMediaId !== undefined && input.aerialMediaId !== null) {
    const media = await deps.media.get(input.aerialMediaId);
    if (
      media === null ||
      media.listingId !== listing.id ||
      media.role !== "original" ||
      media.kind !== "video"
    ) {
      throw new AppError(
        "LISTING_PAGE_AERIAL_INVALID",
        "El video aéreo tiene que ser un video subido a esta propiedad",
      );
    }
  }
  const area =
    input.approxArea === undefined
      ? current.area
      : input.approxArea === null
        ? null
        : checkArea(input.approxArea);

  const broker = await deps.brokers.findById(listing.brokerId);
  const hasContact = whatsappNumber(broker?.whatsapp) !== null;
  // Solo al encenderla: una página ya encendida sin contacto se ajusta sin volver a pedirlo.
  if (input.enabled && !current.enabled && !hasContact && input.allowNoContact !== true) {
    throw new AppError(
      "LISTING_PAGE_NO_CONTACT",
      "El corredor no tiene un WhatsApp que sirva para el botón de contacto: agrégalo en su marca o confirma que la página va sin contacto",
    );
  }

  const base: Omit<ListingPage, "slug"> = {
    enabled: input.enabled,
    tourUrl: input.tourUrl === undefined ? current.tourUrl : input.tourUrl,
    aerialMediaId: input.aerialMediaId === undefined ? current.aerialMediaId : input.aerialMediaId,
    area,
  };
  const explicit = input.slug ?? current.slug;
  for (let attempt = 1; ; attempt++) {
    const slug =
      explicit ??
      (input.enabled
        ? suggestPageSlug(
            listing,
            new Set(await deps.listingPages.slugsWithPrefix(pageSlugBase(listing))),
          )
        : null);
    try {
      const saved = await deps.listingPages.set(listing.id, { ...base, slug });
      if (saved === null) throw notFound(listing.id);
      return {
        page: saved,
        path: saved.slug === null ? null : listingPagePath(saved.slug),
        hasContact,
      };
    } catch (error) {
      const retry =
        explicit === null &&
        attempt < SUGGEST_ATTEMPTS &&
        isAppError(error) &&
        error.code === "LISTING_PAGE_SLUG_TAKEN";
      if (!retry) throw error;
    }
  }
}

/** Lo que muestra el bloque «Página pública» del panel y `listing page` (F13-T05). */
export type ListingPageDetail = ListingPageState & {
  /** El nombre que tomaría al encenderla (D5), o `null` si ya tiene uno. */
  suggestedSlug: string | null;
};

export type GetListingPageDeps = {
  listings: Pick<ListingRepository, "get">;
  listingPages: Pick<ListingPageRepository, "get" | "slugsWithPrefix">;
  brokers: Pick<BrokerRepository, "findById">;
};

/**
 * El estado de la página pública de una propiedad para el panel y la CLI (F13-T05): la página, su
 * ruta, si el corredor tiene WhatsApp y el nombre sugerido si todavía no tiene. Permiso: el de la
 * propiedad (`listings.manage`); la de otro corredor no existe (`LISTING_NOT_FOUND`).
 */
export async function getListingPage(
  deps: GetListingPageDeps,
  actor: Actor,
  listingId: string,
): Promise<ListingPageDetail> {
  const listing = await deps.listings.get(listingId);
  if (listing === null || !inScope(scopeOf(actor), listing.brokerId)) {
    throw notFound(listingId);
  }
  assertCan(actor, "listings.manage", listing.brokerId);
  const page = (await deps.listingPages.get(listing.id)) ?? EMPTY_LISTING_PAGE;
  const broker = await deps.brokers.findById(listing.brokerId);
  const suggestedSlug =
    page.slug === null
      ? suggestPageSlug(
          listing,
          new Set(await deps.listingPages.slugsWithPrefix(pageSlugBase(listing))),
        )
      : null;
  return {
    page,
    path: page.slug === null ? null : listingPagePath(page.slug),
    hasContact: whatsappNumber(broker?.whatsapp) !== null,
    suggestedSlug,
  };
}

export type GetPublicListingDeps = {
  listingPages: Pick<ListingPageRepository, "findBySlug">;
  brokers: Pick<BrokerRepository, "findById">;
  media: Pick<MediaRepository, "listBySubject">;
  /** El recorrido 3D propio (spec F13 §4.5): solo las vistas listas salen. */
  tourScenes: Pick<TourSceneRepository, "listByListing">;
  storage: Pick<MediaStorage, "signedReadUrl">;
};

/** Las fotos que muestra la página, como mucho (las primeras: la portada y luego el orden). */
export const PUBLIC_LISTING_MAX_PHOTOS = 40;

/** El mismo error para una página apagada y un nombre que no existe (spec F13 §4.2). */
export const listingPageNotFound = () =>
  new AppError("LISTING_PAGE_NOT_FOUND", "Esta página no existe");

/**
 * Lo que ve quien abre `/p/<nombre>` (spec F13 §4.2): `LISTING_PAGE_NOT_FOUND` si el nombre no
 * existe, no es válido o la página está apagada (los tres iguales). Si la propiedad no está
 * disponible, `{ available: false }` sin leer medios ni el corredor. Las fotos son las variantes
 * `pi_4x3` (nunca el original, que puede traer datos del archivo), firmadas por `ttlSeconds`; el
 * video aéreo es el original que eligió el corredor; el recorrido 3D, las vistas listas en su orden
 * (spec F13 §4.5), firmadas igual.
 */
export async function getPublicListing(
  deps: GetPublicListingDeps,
  { slug, ttlSeconds }: { slug: string; ttlSeconds?: number },
): Promise<{ slug: string; view: PublicListing }> {
  if (!isValidPageSlug(slug)) throw listingPageNotFound();
  const found = await deps.listingPages.findBySlug(slug);
  if (found === null || !found.page.enabled) throw listingPageNotFound();
  const { listing, page } = found;
  if (LISTING_PAGE_UNAVAILABLE_STATUSES.includes(listing.status)) {
    return { slug, view: { available: false } };
  }

  const [broker, media, scenes] = await Promise.all([
    deps.brokers.findById(listing.brokerId),
    deps.media.listBySubject(listingSubject(listing.id)),
    deps.tourScenes.listByListing(listing.id),
  ]);
  const sign = (path: string) => deps.storage.signedReadUrl(path, ttlSeconds);
  const photos = await Promise.all(
    composePhotoSet(media)
      .slice(0, PUBLIC_LISTING_MAX_PHOTOS)
      .map(async (photo) => ({
        url: await sign(photo.storagePath),
        width: photo.width,
        height: photo.height,
      })),
  );
  const aerial =
    page.aerialMediaId === null
      ? undefined
      : media.find(
          (item) =>
            item.id === page.aerialMediaId && item.role === "original" && item.kind === "video",
        );
  return {
    slug,
    view: publicListingView({
      listing,
      page,
      brokerWhatsapp: broker?.whatsapp ?? null,
      photos,
      aerialVideoUrl: aerial === undefined ? null : await sign(aerial.storagePath),
      tour3d: await Promise.all(
        scenes
          .filter((scene) => scene.status === "ready")
          .map(async (scene) => ({
            id: scene.id,
            name: scene.name,
            url: await sign(scene.storagePath),
            startCamera: scene.startCamera,
            flip: scene.flip,
          })),
      ),
    }),
  };
}
