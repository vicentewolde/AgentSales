import { describe, expect, it } from "vitest";
import type { Language, PostPlatform } from "./enums.js";
import { isAppError } from "./errors.js";
import {
  cardImageLimit,
  cardPoints,
  cardSource,
  cardSourceText,
  cardText,
  coverFromText,
  describeCardPlan,
  POST_CARDS,
  postCardDeck,
  postCardPlan,
} from "./post-cards.js";

// F9.5-T25: qué dice cada tarjeta. Todo sale del post (tema y texto) o de la marca; nada se inventa.

const BRAND = { brandName: "AgentPey", instagramHandle: "agentpey", website: null };
const post = (kind: "image" | "carousel" | "video", platforms: PostPlatform[] | null = null) => ({
  id: "p1",
  topic: "Cómo fijar el precio",
  kind,
  platforms,
});
const text = (platform: PostPlatform, body: string, language: Language = "es") => ({
  platform,
  language,
  body,
});

describe("cardText", () => {
  it("quita emojis y hashtags, y deja tildes y ñ", () => {
    expect(cardText("🏡 Año nuevo,  casa nueva ✨ #inmobiliaria #Chile")).toBe(
      "Año nuevo, casa nueva",
    );
  });
});

describe("cardPoints", () => {
  it("usa las viñetas si hay al menos dos", () => {
    const body =
      "Tres claves:\n- Mira el mercado 📈\n- Revisa los gastos\n1. Pide una tasación\n\n#casa";
    expect(cardPoints(body, "Precio")).toEqual([
      "Mira el mercado",
      "Revisa los gastos",
      "Pide una tasación",
    ]);
  });

  it("sin viñetas usa los párrafos; un solo párrafo, sus oraciones", () => {
    expect(cardPoints("Primero esto.\n\nDespués aquello.", "x")).toEqual([
      "Primero esto.",
      "Después aquello.",
    ]);
    expect(cardPoints("Una idea. Otra idea! ¿Y otra?", "x")).toEqual([
      "Una idea.",
      "Otra idea!",
      "¿Y otra?",
    ]);
  });

  it("no repite el tema ni puntos iguales, corta los largos y respeta el tope", () => {
    const long = `${"palabra ".repeat(40)}final`;
    const body = [
      "- Tema",
      "- Punto",
      "- Punto",
      `- ${long}`,
      ...Array.from({ length: 12 }, (_, i) => `- Extra ${i}`),
    ].join("\n");
    const points = cardPoints(body, "tema");
    expect(points[0]).toBe("Punto");
    expect(points[1]?.length).toBeLessThanOrEqual(POST_CARDS.pointMaxChars);
    expect(points[1]?.endsWith("…")).toBe(true);
    expect(points).toHaveLength(POST_CARDS.maxPoints);
  });
});

describe("cardSourceText", () => {
  it("prefiere Instagram, después LinkedIn, y salta los vacíos", () => {
    expect(
      cardSourceText([text("x", "de X"), text("instagram", "  "), text("linkedin", "de LinkedIn")]),
    ).toBe("de LinkedIn");
    expect(cardSourceText([])).toBe("");
  });

  it("usa un solo texto, en el idioma principal, sin mezclar idiomas ni redes", () => {
    const four = [
      text("x", "X en español", "es"),
      text("x", "X in English", "en"),
      text("discord", "Discord en español", "es"),
      text("discord", "Discord in English", "en"),
    ];
    expect(cardSource(four, "es")).toEqual({
      body: "Discord en español",
      platform: "discord",
      language: "es",
    });
    expect(cardSource(four, "en").body).toBe("Discord in English");
  });

  it("un post solo de YouTube usa su texto, y las otras redes van antes", () => {
    expect(cardSource([text("youtube", "Título\nDescripción", "es")], "es", true)).toEqual({
      body: "Título\nDescripción",
      platform: "youtube",
      language: "es",
    });
    expect(cardSourceText([text("youtube", "de YouTube"), text("x", "de X")])).toBe("de X");
  });

  it("si el idioma principal no tiene texto, usa un solo texto del primer idioma que sí", () => {
    const onlyEnglish = [text("x", "X in English", "en"), text("discord", "Discord", "en")];
    expect(cardSource(onlyEnglish, "es")).toEqual({
      body: "Discord",
      platform: "discord",
      language: "en",
    });
  });
});

describe("cardImageLimit", () => {
  it("toma el límite más estricto de las redes del post", () => {
    expect(cardImageLimit("carousel", ["x", "discord"])).toEqual({ max: 4, platform: "x" });
    expect(cardImageLimit("carousel", ["instagram", "x"])).toEqual({ max: 4, platform: "x" });
    expect(cardImageLimit("carousel", ["instagram", "discord"])).toEqual({
      max: 10,
      platform: "instagram",
    });
    expect(cardImageLimit("carousel", ["discord"])).toEqual({ max: 10, platform: "discord" });
  });

  it("sin redes con tope (o sin redes), el máximo general; fuera de un carrusel no hay tope", () => {
    expect(cardImageLimit("carousel", ["linkedin"])).toEqual({ max: 10, platform: null });
    expect(cardImageLimit("carousel", [])).toEqual({ max: 10, platform: null });
    expect(cardImageLimit("video", ["x"])).toEqual({ max: 10, platform: null });
  });
});

describe("postCardDeck", () => {
  const contents = [text("instagram", "- Uno primero\n- Dos después")];

  it("imagen: una tarjeta con el tema", () => {
    expect(postCardDeck(post("image"), contents, BRAND)).toEqual([
      { role: "cover", text: "Cómo fijar el precio", detail: "@agentpey", position: 1, total: 1 },
    ]);
  });

  it("carrusel: portada, un punto por tarjeta y el cierre con la marca, y su cuenta en el pie de todas", () => {
    const deck = postCardDeck(post("carousel"), contents, BRAND);
    expect(
      deck.map((card) => [card.role, card.text, card.detail, `${card.position}/${card.total}`]),
    ).toEqual([
      ["cover", "Cómo fijar el precio", "@agentpey", "1/4"],
      ["point", "Uno primero", "@agentpey", "2/4"],
      ["point", "Dos después", "@agentpey", "3/4"],
      ["closing", "AgentPey", "@agentpey", "4/4"],
    ]);
  });

  it("sin cuenta de Instagram, el cierre usa el sitio; sin nada, sin contacto", () => {
    const site = postCardDeck(post("carousel"), [], {
      brandName: "M",
      instagramHandle: null,
      website: "https://agentpey.com/",
    });
    expect(site.at(-1)?.detail).toBe("agentpey.com");
    const none = postCardDeck(post("carousel"), [], { ...BRAND, instagramHandle: null });
    expect(none.at(-1)?.detail).toBeNull();
    expect(none.every((card) => card.detail === null)).toBe(true);
    expect(site.every((card) => card.detail === "agentpey.com")).toBe(true);
  });

  it("video sin texto redactado: POST_IMAGE_NEEDS_TEXT (no inventa puntos)", () => {
    let error: unknown;
    try {
      postCardDeck(post("video"), [], BRAND);
    } catch (caught) {
      error = caught;
    }
    expect(isAppError(error) && error.code).toBe("POST_IMAGE_NEEDS_TEXT");
    expect(postCardDeck(post("video"), contents, BRAND)).toHaveLength(4);
  });
});

describe("postCardPlan: el caso de las 10 tarjetas", () => {
  const points = (n: number, prefix: string) =>
    Array.from({ length: n }, (_, i) => `- ${prefix} punto ${i + 1}`).join("\n");
  // Un carrusel para X y Discord, con español e inglés en cada una (los cuatro textos).
  const four = [
    text("x", points(6, "X es"), "es"),
    text("x", points(6, "X en"), "en"),
    text("discord", points(6, "Discord es"), "es"),
    text("discord", points(6, "Discord en"), "en"),
  ];

  it("X y Discord, cuatro textos: 4 tarjetas (portada, 2 puntos y cierre) de un solo idioma", () => {
    const plan = postCardPlan(post("carousel", ["x", "discord"]), four, BRAND, { language: "es" });
    expect(plan.cards).toHaveLength(4);
    expect(plan.cards.map((card) => card.role)).toEqual(["cover", "point", "point", "closing"]);
    expect(plan.cards.every((card) => card.total === 4)).toBe(true);
    // Un solo texto: el de Discord en español (el primero en el orden), sin mezclar con X ni inglés.
    const pointTexts = plan.cards.filter((c) => c.role === "point").map((c) => c.text);
    expect(pointTexts).toEqual(["Discord es punto 1", "Discord es punto 2"]);
    expect(plan.limit).toEqual({ max: 4, platform: "x" });
    expect(plan.limited).toBe(true);
    expect(plan.source).toEqual({ platform: "discord", language: "es" });
    expect(describeCardPlan(plan, "carousel")).toBe(
      "4 tarjetas: X admite hasta 4 imágenes por post; portada, 2 puntos y cierre, del texto en español.",
    );
  });

  it("el idioma principal manda: en inglés, los puntos salen del texto en inglés", () => {
    const plan = postCardPlan(post("carousel", ["x", "discord"]), four, BRAND, { language: "en" });
    expect(plan.cards.filter((c) => c.role === "point").map((c) => c.text)).toEqual([
      "Discord en punto 1",
      "Discord en punto 2",
    ]);
  });

  it("Instagram admite hasta 10: portada, 8 puntos y cierre", () => {
    const plan = postCardPlan(
      post("carousel", ["instagram", "discord"]),
      [text("instagram", points(12, "IG"))],
      BRAND,
      { language: "es" },
    );
    expect(plan.cards).toHaveLength(10);
    expect(plan.limit).toEqual({ max: 10, platform: "instagram" });
    expect(describeCardPlan(plan, "carousel")).toContain("Instagram admite hasta 10 imágenes");
  });

  it("con poco texto salen menos tarjetas que el tope y no se nombra la red", () => {
    const plan = postCardPlan(
      post("carousel", ["x"]),
      [text("x", "- Uno primero\n- Dos después")],
      BRAND,
    );
    expect(plan.cards).toHaveLength(4);
    const short = postCardPlan(post("carousel", ["x"]), [text("x", "- Solo uno aquí")], BRAND);
    expect(short.cards).toHaveLength(3);
    expect(describeCardPlan(short, "carousel")).toBe(
      "3 tarjetas: portada, 1 punto y cierre, del texto en español.",
    );
  });

  it("un video no se limita por las imágenes de X: hasta 8 puntos", () => {
    const plan = postCardPlan(post("video", ["x"]), [text("x", points(9, "V"))], BRAND);
    expect(plan.cards).toHaveLength(10);
  });

  it("las redes salen de los textos que hay, aunque el post no fije redes", () => {
    const plan = postCardPlan(post("carousel"), [text("x", points(6, "X"))], BRAND);
    expect(plan.cards).toHaveLength(4);
    // Sin textos ni redes fijadas, no hay tope de red: solo portada y cierre porque no hay puntos.
    const empty = postCardPlan(post("carousel"), [], BRAND);
    expect(empty.cards).toHaveLength(2);
    expect(empty.limit).toEqual({ max: 10, platform: null });
  });

  it("con redes fijadas cuentan todas, aunque solo una tenga texto", () => {
    // X y Discord fijadas, texto solo de Discord: el tope sigue siendo el de X.
    const plan = postCardPlan(
      post("carousel", ["x", "discord"]),
      [text("discord", points(6, "Discord"))],
      BRAND,
    );
    expect(plan.cards).toHaveLength(4);
    expect(plan.limit).toEqual({ max: 4, platform: "x" });
    // Sin redes fijadas (null), solo cuentan las que tienen texto: aquí, solo Discord.
    const open = postCardPlan(post("carousel"), [text("discord", points(6, "Discord"))], BRAND);
    expect(open.cards).toHaveLength(8);
  });
});

describe("tarjetas de un idioma: la portada y los puntos salen del texto de ese idioma", () => {
  const bilingual = [
    text(
      "x",
      "Fijar el precio es difícil. Estas son tres claves.\n- Mira el mercado\n- Revisa los gastos",
      "es",
    ),
    text("x", "Pricing is hard. Here are three keys.\n- Check the market\n- Review costs", "en"),
  ];
  const carousel = post("carousel", ["x"]);

  it("coverFromText: su primera oración, sin punto final, emojis ni hashtags, y el resto del texto", () => {
    expect(coverFromText("🏡 Fijar el precio es difícil. Y mucho.\n- Uno primero #casa")).toEqual({
      cover: "Fijar el precio es difícil",
      rest: "Y mucho.\n- Uno primero #casa",
    });
    // Sin primera oración que sirva (empieza con una viñeta o está vacío): no hay título.
    expect(coverFromText("- Uno primero\n- Dos después")).toBeNull();
    expect(coverFromText("  \n ")).toBeNull();
  });

  it("en español: portada y puntos en español, aunque el tema esté en otro idioma", () => {
    const plan = postCardPlan({ ...carousel, topic: "How to set a price" }, bilingual, BRAND, {
      language: "es",
    });
    expect(plan.cards.map((card) => [card.role, card.text])).toEqual([
      ["cover", "Fijar el precio es difícil"],
      ["point", "Mira el mercado"],
      ["point", "Revisa los gastos"],
      ["closing", "AgentPey"],
    ]);
    expect(plan.source).toEqual({ platform: "x", language: "es" });
  });

  it("en inglés: todo sale del texto en inglés, sin mezclar", () => {
    const plan = postCardPlan(carousel, bilingual, BRAND, { language: "en" });
    expect(plan.cards.map((card) => card.text)).toEqual([
      "Pricing is hard",
      "Check the market",
      "Review costs",
      "AgentPey",
    ]);
    expect(describeCardPlan(plan, "carousel")).toContain("del texto en inglés");
  });

  it("si el post tiene texto solo en otro idioma, pedir este idioma es POST_IMAGE_NEEDS_TEXT", () => {
    let error: unknown;
    try {
      postCardPlan(carousel, [bilingual[0] as (typeof bilingual)[number]], BRAND, {
        language: "en",
      });
    } catch (caught) {
      error = caught;
    }
    expect(isAppError(error) && error.code).toBe("POST_IMAGE_NEEDS_TEXT");
    expect(isAppError(error) && error.message).toContain("no tiene texto en inglés");
  });

  it("si el post no tiene ningún texto todavía, hace portada con el tema y cierre, sin puntos", () => {
    const plan = postCardPlan(carousel, [], BRAND, { language: "en" });
    expect(plan.cards.map((card) => [card.role, card.text])).toEqual([
      ["cover", "Cómo fijar el precio"],
      ["closing", "AgentPey"],
    ]);
    expect(plan.source).toBeNull();
  });

  it("una imagen sola lleva la primera frase del texto de su idioma", () => {
    const plan = postCardPlan(post("image", ["x"]), bilingual, BRAND, { language: "en" });
    expect(plan.cards).toEqual([
      { role: "cover", text: "Pricing is hard", detail: "@agentpey", position: 1, total: 1 },
    ]);
    expect(describeCardPlan(plan, "image")).toBe(
      "1 tarjeta con la primera frase del texto en inglés.",
    );
  });

  it("sin idioma (un pedido anterior), la portada sigue siendo el tema", () => {
    const plan = postCardPlan(carousel, bilingual, BRAND);
    expect(plan.cards[0]?.text).toBe("Cómo fijar el precio");
  });
});
