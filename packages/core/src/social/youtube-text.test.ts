import { describe, expect, it } from "vitest";
import { socialCaption } from "../content/assemble.js";
import { youtubeTextProblems } from "./check.js";
import { kindProblem, postTextLength, splitYouTubeText } from "./networks.js";

// F9.8-T01 (ADR-0045 punto 3): en YouTube la primera línea es el título y el resto, la
// descripción; solo publica video.

describe("splitYouTubeText", () => {
  it("la primera línea es el título y el resto la descripción, sin bordes vacíos", () => {
    expect(splitYouTubeText("\n  Cómo funciona  \n\nUna descripción.\nOtra línea.\n")).toEqual({
      title: "Cómo funciona",
      description: "Una descripción.\nOtra línea.",
    });
    expect(splitYouTubeText("Solo título")).toEqual({ title: "Solo título", description: "" });
    expect(splitYouTubeText("Título\r\nDescripción")).toEqual({
      title: "Título",
      description: "Descripción",
    });
  });

  it("los hashtags quedan al final de la descripción (socialCaption)", () => {
    const caption = socialCaption("youtube", {
      body: "El título\n\nLa descripción.",
      hashtags: ["#agentpey"],
    });
    expect(splitYouTubeText(caption)).toEqual({
      title: "El título",
      description: "La descripción.\n\n#agentpey",
    });
  });
});

describe("youtubeTextProblems", () => {
  it("un texto correcto no tiene problemas", () => {
    expect(youtubeTextProblems("Un buen título\n\nUna descripción")).toEqual([]);
  });

  it("título vacío", () => {
    expect(youtubeTextProblems("   \n")).toEqual([
      "Falta el título: en YouTube la primera línea del texto es el título del video",
    ]);
  });

  it("título de más de 100 caracteres", () => {
    expect(youtubeTextProblems(`${"a".repeat(100)}\nok`)).toEqual([]);
    expect(youtubeTextProblems(`${"á".repeat(101)}\nok`)[0]).toContain("101 caracteres");
  });

  it("< o > en el título o la descripción", () => {
    expect(youtubeTextProblems("Uno <dos>\nok")).toEqual([
      "El título (la primera línea) no puede llevar < ni >",
    ]);
    expect(youtubeTextProblems("Título\na > b")).toEqual(["La descripción no puede llevar < ni >"]);
  });
});

describe("postTextLength y kindProblem de YouTube", () => {
  it("mide la descripción (con los hashtags) contra 5.000", () => {
    expect(
      postTextLength("youtube", { body: `Título\n\n${"a".repeat(10)}`, hashtags: ["#x"] }),
    ).toEqual({ length: 14, max: 5000 });
  });

  it("solo video", () => {
    expect(kindProblem("youtube", "video")).toBeNull();
    expect(kindProblem("youtube", "image")).toBe("YouTube publica solo video");
    expect(kindProblem("youtube", "text")).toBe("YouTube publica solo video");
    expect(kindProblem("youtube", "carousel")).toBe("YouTube publica solo video");
  });
});
