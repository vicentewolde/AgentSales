import { describe, expect, it } from "vitest";
import {
  answerFromListing,
  commentMatches,
  decideCommentReply,
  IG_MESSAGE_MAX_BYTES,
  IG_REPLY_TEXT_MAX,
  igReplyMode,
  normalizeKeyword,
  pageSlugInText,
  renderPrivateReply,
  replyTextProblem,
  utf8Bytes,
  withAutomaticNote,
} from "./instagram-replies.js";
import type { PublicListing } from "./listing-page.js";

// F13-T07 y T08 (spec F13 §7): la palabra, las reglas, el modo y las plantillas.

describe("normalizeKeyword y commentMatches", () => {
  it("normaliza a una palabra en minúsculas y sin tildes", () => {
    expect(normalizeKeyword(" HUELQUÉN ")).toBe("huelquen");
    expect(normalizeKeyword("Casa")).toBe("casa");
    expect(normalizeKeyword("dos palabras")).toBeNull();
    expect(normalizeKeyword("x")).toBeNull();
    expect(normalizeKeyword("a".repeat(31))).toBeNull();
  });

  it("calza con la palabra completa sin importar mayúsculas, tildes ni puntuación", () => {
    expect(commentMatches("¡CASÁ!", "casa")).toBe(true);
    expect(commentMatches("quiero la casa por favor", "casa")).toBe(true);
    expect(commentMatches("Huelquén 🙌", "huelquen")).toBe(true);
    expect(commentMatches("casas lindas", "casa")).toBe(false);
    expect(commentMatches("micasa", "casa")).toBe(false);
  });
});

describe("decideCommentReply", () => {
  const base = {
    fromId: "p",
    accountExternalId: "cuenta",
    commentedAt: new Date("2027-01-05T10:00:00Z"),
    now: new Date("2027-01-05T12:00:00Z"),
    triggerEnabled: true,
    pageAvailable: true,
    humanConversation: false,
    alreadyRepliedRecently: false,
    sentToday: 0,
    dailyCap: 30,
  };
  it("responde si todo está en orden", () => {
    expect(decideCommentReply(base)).toEqual({ action: "reply" });
  });
  it.each([
    [{ fromId: "cuenta" }, "own_account"],
    [{ triggerEnabled: false }, "trigger_off"],
    [{ pageAvailable: false }, "page_off"],
    [{ commentedAt: new Date("2026-12-28T11:00:00Z") }, "comment_too_old"],
    [{ humanConversation: true }, "human_conversation"],
    [{ alreadyRepliedRecently: true }, "duplicate"],
    [{ sentToday: 30 }, "cap"],
  ])("salta (%o) con %s", (change, reason) => {
    expect(decideCommentReply({ ...base, ...change })).toEqual({ action: "skip", reason });
  });
});

describe("igReplyMode (tres llaves, D9)", () => {
  const broker = { liveEnabled: true, operatorOwned: true };
  it("sale de verdad solo con el servidor, la marca y la cuenta encendidos", () => {
    expect(
      igReplyMode({ serverMode: "live", broker, repliesEnabled: true, origin: "webhook" }),
    ).toBe("live");
    expect(
      igReplyMode({ serverMode: "dry-run", broker, repliesEnabled: true, origin: "poll" }),
    ).toBe("dry-run");
    expect(
      igReplyMode({
        serverMode: "live",
        broker: { liveEnabled: false, operatorOwned: true },
        repliesEnabled: true,
        origin: "poll",
      }),
    ).toBe("dry-run");
    expect(igReplyMode({ serverMode: "live", broker, repliesEnabled: false, origin: "poll" })).toBe(
      "dry-run",
    );
    expect(
      igReplyMode({ serverMode: "live", broker, repliesEnabled: true, origin: "simulate" }),
    ).toBe("dry-run");
  });
});

describe("textos", () => {
  it("la respuesta privada por defecto lleva el título, el enlace y el aviso de automática", () => {
    const text = renderPrivateReply(null, {
      title: "Casa en venta en Paine",
      link: "https://x/p/a",
    });
    expect(text).toContain("Casa en venta en Paine");
    expect(text).toContain("https://x/p/a");
    expect(text).toContain("(respuesta automática)");
    expect(utf8Bytes(text)).toBeLessThan(IG_MESSAGE_MAX_BYTES);
  });
  it("un texto propio exige el enlace y hasta 600 caracteres", () => {
    expect(replyTextProblem("Hola {enlace}")).toBeNull();
    expect(replyTextProblem("Hola")).not.toBeNull();
    expect(replyTextProblem(`${"a".repeat(IG_REPLY_TEXT_MAX)}{enlace}`)).not.toBeNull();
  });
  it("el aviso de automática va solo en la primera y una vez", () => {
    expect(withAutomaticNote("Hola", true)).toBe("Hola (respuesta automática)");
    expect(withAutomaticNote("Hola", false)).toBe("Hola");
    expect(withAutomaticNote("Hola (respuesta automática)", true)).toBe(
      "Hola (respuesta automática)",
    );
  });
  it("cuenta los bytes en UTF-8", () => {
    expect(utf8Bytes("ñ")).toBe(2);
    expect(utf8Bytes("🙌")).toBe(4);
  });
  it("encuentra /p/<nombre> dentro de un mensaje", () => {
    expect(pageSlugInText("vi https://agentsales.agentpey.com/p/casa-paine-2 ¿sigue?")).toBe(
      "casa-paine-2",
    );
    expect(pageSlugInText("hola")).toBeNull();
  });
});

describe("answerFromListing", () => {
  const view: PublicListing = {
    available: true,
    title: "Casa en venta en Paine",
    operation: "sale",
    propertyType: "Casa",
    price: { amount: 5800, currency: "UF", formatted: "UF 5.800" },
    comuna: "Paine",
    region: "Metropolitana",
    address: null,
    attributes: [{ key: "dormitorios", label: "Dormitorios", value: "4" }],
    highlights: null,
    photos: [],
    tourUrl: null,
    aerialVideoUrl: null,
    area: null,
    tour3d: [],
    whatsapp: null,
  };
  const link = "https://x/p/casa";
  it("responde con el dato y el enlace", () => {
    expect(answerFromListing("price", view, link)).toContain("UF 5.800");
    expect(answerFromListing("bedrooms", view, link)).toContain("4 dormitorios");
    expect(answerFromListing("location", view, link)).toContain(
      "La dirección exacta se entrega al coordinar la visita",
    );
    expect(answerFromListing("link", view, link)).toContain(link);
  });
  it("sin el dato o con otra clase, nada (pasa al corredor)", () => {
    expect(answerFromListing("bathrooms", view, link)).toBeNull();
    expect(answerFromListing("parking", view, link)).toBeNull();
    expect(answerFromListing("other", view, link)).toBeNull();
  });
  it("con la propiedad no disponible, solo la disponibilidad", () => {
    expect(answerFromListing("availability", { available: false }, link)).toContain(
      "ya no está disponible",
    );
    expect(answerFromListing("price", { available: false }, link)).toBeNull();
  });
});
