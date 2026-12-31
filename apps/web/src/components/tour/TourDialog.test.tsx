// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useEffect } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TourDialog } from "./TourDialog.js";
import type { TourCamera, TourViewScene } from "./tour-types.js";

// F13-T20 (spec F13 §4.5, D22): el diálogo del recorrido 3D revisa WebGL y recién entonces pide el
// visor. El visor de verdad (three.js y Spark) no corre en jsdom: aquí va uno falso.

const loaded = vi.hoisted(() => ({ count: 0 }));

vi.mock("./TourViewer.js", () => {
  loaded.count += 1;
  return {
    default: function FakeViewer(props: {
      scenes: readonly TourViewScene[];
      onStatus: (status: { kind: "ready" }) => void;
      onPickCamera?: (sceneId: string, camera: TourCamera) => void;
    }) {
      useEffect(() => props.onStatus({ kind: "ready" }), [props.onStatus]);
      return (
        <div>
          <p>visor con {props.scenes.map((scene) => scene.name).join(" y ")}</p>
          {props.onPickCamera && (
            <button
              type="button"
              onClick={() =>
                props.onPickCamera?.("v1", { position: [0, 1, 0], target: [0, 0, -1] })
              }
            >
              Usar esta vista como inicio
            </button>
          )}
        </div>
      );
    },
  };
});

afterEach(() => {
  cleanup();
  loaded.count = 0;
});

const scenes: TourViewScene[] = [
  { id: "v1", name: "Exterior", url: "https://r2.test/a.spz", startCamera: null, flip: false },
  { id: "v2", name: "Living", url: "https://r2.test/b.spz", startCamera: null, flip: true },
];

describe("TourDialog", () => {
  it("sin WebGL lo dice y no pide el visor", async () => {
    render(
      <TourDialog title="Casa" scenes={scenes} onClose={() => {}} webglSupported={() => false} />,
    );
    expect(screen.getByRole("dialog", { name: "Recorrido 3D · Casa" })).toBeTruthy();
    expect(screen.getByRole("status").textContent).toMatch(/no puede mostrar el recorrido 3D/);
    await new Promise((done) => setTimeout(done, 20));
    expect(loaded.count).toBe(0);
  });

  it("con WebGL carga el visor con las vistas; Esc y Cerrar cierran", async () => {
    const onClose = vi.fn();
    render(
      <TourDialog title="Casa" scenes={scenes} onClose={onClose} webglSupported={() => true} />,
    );
    expect(screen.getByRole("status").textContent).toContain("Cargando el recorrido 3D");
    expect(await screen.findByText("visor con Exterior y Living")).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole("status")).toBeNull());
    expect(screen.queryByRole("button", { name: "Usar esta vista como inicio" })).toBeNull();
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    fireEvent.click(screen.getByRole("button", { name: "Cerrar" }));
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it("en el panel ofrece guardar la vista actual como inicio", async () => {
    const onPickCamera = vi.fn();
    render(
      <TourDialog
        title="Casa"
        scenes={scenes}
        onClose={() => {}}
        onPickCamera={onPickCamera}
        webglSupported={() => true}
      />,
    );
    fireEvent.click(await screen.findByRole("button", { name: "Usar esta vista como inicio" }));
    expect(onPickCamera).toHaveBeenCalledWith("v1", { position: [0, 1, 0], target: [0, 0, -1] });
  });
});
