// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { PostCounter } from "./PostTexts.js";

afterEach(cleanup);

describe("PostCounter", () => {
  it("YouTube (F9.8): el título (la primera línea) aparte, con sus 100, y la descripción con sus 5.000", () => {
    render(
      <PostCounter
        platform="youtube"
        body={"Cómo publicamos un Short\n\nLa descripción."}
        hashtags={["#agentpey"]}
      />,
    );
    expect(screen.getByText("Cómo publicamos un Short")).toBeTruthy();
    expect(screen.getByText(/· 24 \/ 100 caracteres/)).toBeTruthy();
    // La descripción lleva los hashtags al final: «La descripción.\n\n#agentpey» = 26.
    expect(screen.getByText(/Descripción: 26 \/ 5\.000 caracteres/)).toBeTruthy();
  });

  it("YouTube: sin título lo pide, y un título de más de 100 dice por cuánto se pasa", () => {
    render(<PostCounter platform="youtube" body="" hashtags={[]} />);
    expect(screen.getByText("Falta el título: escríbelo en la primera línea.")).toBeTruthy();
    cleanup();
    render(
      <PostCounter platform="youtube" body={`${"a".repeat(105)}\nDescripción`} hashtags={[]} />,
    );
    expect(screen.getByText(/105 \/ 100 caracteres · se pasa por 5/)).toBeTruthy();
  });

  it("las demás redes siguen con un solo conteo", () => {
    render(<PostCounter platform="linkedin" body="Hola" hashtags={[]} />);
    expect(screen.getByText("4 / 3000 caracteres")).toBeTruthy();
    expect(screen.queryByText(/Título/)).toBeNull();
  });
});
