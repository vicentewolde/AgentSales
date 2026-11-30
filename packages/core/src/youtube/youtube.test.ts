import { describe, expect, it } from "vitest";
import { parsePublishedUrl } from "../publish/published-url.js";
import { youtubePrivacyOf } from "./account.js";
import { parseYouTubeVideoUrl, youtubeShortUrl, youtubeWatchUrl } from "./url.js";

// F9.8: el enlace de un video de YouTube que pega el operador y la privacidad de la cuenta.

const ID = "dQw4w9WgXcQ";

describe("parseYouTubeVideoUrl", () => {
  it.each([
    [`https://www.youtube.com/watch?v=${ID}`, youtubeWatchUrl(ID)],
    [`https://youtube.com/watch?feature=share&v=${ID}&t=3`, youtubeWatchUrl(ID)],
    [`https://m.youtube.com/watch?v=${ID}`, youtubeWatchUrl(ID)],
    [`https://www.youtube.com/shorts/${ID}?si=abc`, youtubeShortUrl(ID)],
    [`https://youtu.be/${ID}?si=abc`, youtubeWatchUrl(ID)],
    [`  https://www.youtube.com/shorts/${ID}/  `, youtubeShortUrl(ID)],
  ])("%s", (value, url) => {
    expect(parseYouTubeVideoUrl(value)).toEqual({ videoId: ID, url });
  });

  it.each([
    "https://www.youtube.com/@agentpey",
    `http://www.youtube.com/watch?v=${ID}`,
    `https://evil.com/watch?v=${ID}`,
    "https://www.youtube.com/watch?v=corto",
    "no es un enlace",
  ])("rechaza %s con PUBLISHED_URL_INVALID, sin repetirlo", (value) => {
    let caught: unknown;
    try {
      parseYouTubeVideoUrl(value);
    } catch (error) {
      caught = error;
    }
    expect(caught).toMatchObject({ code: "PUBLISHED_URL_INVALID" });
    expect((caught as Error).message).not.toContain(value.trim());
  });

  it("parsePublishedUrl de YouTube da el id del video", () => {
    expect(parsePublishedUrl("youtube", `https://youtu.be/${ID}`)).toEqual({
      externalId: ID,
      url: youtubeWatchUrl(ID),
    });
  });
});

describe("youtubePrivacyOf", () => {
  it("lee la privacidad; si falta o no se entiende, no listado", () => {
    expect(youtubePrivacyOf({ privacy: "public" })).toBe("public");
    expect(youtubePrivacyOf({ privacy: "private" })).toBe("private");
    expect(youtubePrivacyOf({})).toBe("unlisted");
    expect(youtubePrivacyOf({ privacy: "todos" })).toBe("unlisted");
  });
});
