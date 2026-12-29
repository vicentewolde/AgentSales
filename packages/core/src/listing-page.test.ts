import { describe, expect, it } from "vitest";
import type { ListingStatus } from "./enums.js";
import {
  EMPTY_LISTING_PAGE,
  isValidPageSlug,
  isValidTourUrl,
  type ListingPage,
  pageSlugBase,
  publicListingTitle,
  publicListingView,
  suggestPageSlug,
  whatsappNumber,
} from "./listing-page.js";
import { contentListingFixture } from "./testing/index.js";

// F13-T01 (spec F13 §2 y §4, ADR-0047): qué muestra la página pública.

const page: ListingPage = {
  ...EMPTY_LISTING_PAGE,
  enabled: true,
  slug: "departamento-nunoa",
  area: { lat: -33.45678, lng: -70.61234, radiusM: 150 },
};
const photos = [{ url: "https://r2.test/a.jpg?firma", width: 1600, height: 1200 }];
const view = (overrides: Parameters<typeof contentListingFixture>[0] = {}, p = page) =>
  publicListingView({
    listing: contentListingFixture(overrides),
    page: p,
    brokerWhatsapp: "+56 9 1234 5678",
    photos,
    aerialVideoUrl: null,
  });

describe("publicListingView", () => {
  it("nunca trae las notas internas, el número de departamento ni lo que no es público", () => {
    const text = JSON.stringify(view({ showExactAddress: true }));
    expect(text).not.toContain("Dueño acepta");
    expect(text).not.toContain("Depto 506");
    expect(text).not.toContain("Cerca de Plaza Inventada");
    expect(text).not.toContain("comision");
    expect(text).not.toContain("clave suelta");
    expect(text).not.toContain("tour.example.com");
    expect(text).not.toContain("Inmediata");
  });

  it("muestra la dirección solo con showExactAddress", () => {
    const hidden = view();
    expect(hidden.available && hidden.address).toBeNull();
    expect(JSON.stringify(hidden)).not.toContain("Calle Inventada");
    const shown = view({ showExactAddress: true });
    expect(shown.available && shown.address).toBe("Calle Inventada 1234");
  });

  it.each<ListingStatus>(["draft", "paused", "closed", "archived"])(
    "una propiedad en %s no está disponible y no trae datos",
    (status) => {
      expect(view({ status })).toEqual({ available: false });
    },
  );

  it("una página apagada tampoco trae datos", () => {
    expect(view({}, { ...page, enabled: false })).toEqual({ available: false });
  });

  it("arma el título, el precio con formato chileno y los atributos públicos", () => {
    const result = view();
    if (!result.available) throw new Error("debería estar disponible");
    expect(result.title).toBe("Departamento en venta en Ñuñoa");
    expect(result.price).toEqual({ amount: 5800, currency: "UF", formatted: "UF 5.800" });
    expect(result.attributes).toEqual([
      { key: "dormitorios", label: "Dormitorios", value: "3" },
      { key: "banos", label: "Baños", value: "2" },
      { key: "sup_util_m2", label: "Superficie útil", value: "72,5 m²" },
      { key: "sup_total_m2", label: "Superficie total", value: "80 m²" },
      { key: "estacionamientos", label: "Estacionamientos", value: "1" },
      { key: "bodegas", label: "Bodegas", value: "1" },
      { key: "gastos_comunes_clp", label: "Gastos comunes", value: "$120.000" },
      { key: "orientacion", label: "Orientación", value: "Norte" },
      { key: "amoblado", label: "Amoblado", value: "No" },
      { key: "amenities", label: "Amenities", value: "Quincho, Gimnasio" },
    ]);
    expect(result.photos).toEqual([
      { ...photos[0], alt: "Departamento en venta en Ñuñoa, foto 1" },
    ]);
    expect(result.whatsapp).toEqual({
      number: "56912345678",
      text: "Hola, me interesa la propiedad «Departamento en venta en Ñuñoa» (ref. departamento-nunoa).",
    });
  });

  it("en arriendo y en pesos el precio lleva /mes", () => {
    const result = view({ operation: "rent", priceAmount: 450000, priceCurrency: "CLP" });
    expect(result.available && result.price.formatted).toBe("$450.000/mes");
  });

  it("la ubicación va con 3 decimales y, sin showExactAddress, con al menos 400 m", () => {
    const approx = view();
    expect(approx.available && approx.area).toEqual({ lat: -33.457, lng: -70.612, radiusM: 400 });
    const exact = view({ showExactAddress: true });
    expect(exact.available && exact.area).toEqual({ lat: -33.457, lng: -70.612, radiusM: 150 });
    const wide = view({}, { ...page, area: { lat: -33.4, lng: -70.6, radiusM: 900 } });
    expect(wide.available && wide.area).toEqual({ lat: -33.4, lng: -70.6, radiusM: 900 });
  });

  it("sin WhatsApp que sirva, sin botón; un tour que no es https no sale", () => {
    const result = publicListingView({
      listing: contentListingFixture(),
      page: { ...page, tourUrl: "javascript:alert(1)" },
      brokerWhatsapp: "123",
      photos: [],
      aerialVideoUrl: null,
    });
    expect(result.available && result.whatsapp).toBeNull();
    expect(result.available && result.tourUrl).toBeNull();
  });
});

describe("nombre de la página", () => {
  it.each([
    ["casa-paine", true],
    ["abc", true],
    ["ab", false],
    ["Casa-Paine", false],
    ["casa--paine", false],
    ["-casa", false],
    ["casa-", false],
    ["casa_paine", false],
    ["ñuñoa", false],
    ["a".repeat(60), true],
    ["a".repeat(61), false],
  ])("%s → %s", (slug, valid) => {
    expect(isValidPageSlug(slug)).toBe(valid);
  });

  it("sugiere tipo y comuna sin tildes y agrega un número si choca", () => {
    const listing = { propertyType: "Casa", comuna: "Paine" };
    expect(pageSlugBase({ propertyType: "Local comercial", comuna: "Ñuñoa" })).toBe(
      "local-comercial-nunoa",
    );
    expect(suggestPageSlug(listing, new Set())).toBe("casa-paine");
    expect(suggestPageSlug(listing, new Set(["casa-paine", "casa-paine-2"]))).toBe("casa-paine-3");
    expect(pageSlugBase({ propertyType: null, comuna: null })).toBe("propiedad");
    const long = pageSlugBase({ propertyType: "Casa", comuna: "palabra ".repeat(20) });
    expect(isValidPageSlug(`${long}-99`)).toBe(true);
  });
});

describe("otros", () => {
  it("el enlace del recorrido solo con https y un dominio", () => {
    expect(isValidTourUrl("https://my.matterport.com/show/?m=abc123")).toBe(true);
    expect(isValidTourUrl("http://my.matterport.com/show")).toBe(false);
    expect(isValidTourUrl("https://localhost/x")).toBe(false);
    expect(isValidTourUrl('https://a.com/"onload=')).toBe(false);
    expect(isValidTourUrl(`https://a.com/${"x".repeat(500)}`)).toBe(false);
  });

  it("el número de WhatsApp: dígitos y el 56 delante de un celular chileno", () => {
    expect(whatsappNumber("+56 9 1234 5678")).toBe("56912345678");
    expect(whatsappNumber("9 1234 5678")).toBe("56912345678");
    expect(whatsappNumber("12")).toBeNull();
    expect(whatsappNumber(null)).toBeNull();
  });

  it("el título sin operación ni comuna", () => {
    expect(publicListingTitle({ propertyType: null, operation: null, comuna: null })).toBe(
      "Propiedad",
    );
  });
});
