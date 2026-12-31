import { type ComponentType, type KeyboardEvent, useEffect, useRef, useState } from "react";
import type { TourViewerStatus } from "./TourViewer.js";
import { hasWebGL, type TourCamera, type TourViewScene } from "./tour-types.js";
import "./tour-viewer.css";

// El recorrido 3D en pantalla completa (spec F13 §4.5, D22): revisa WebGL y recién entonces pide el
// visor (three.js y Spark) con `import()`, en un trozo aparte que ni el panel ni la primera pintura
// de la página cargan. Sin WebGL, lo dice y no carga nada más.

type ViewerProps = {
  scenes: readonly TourViewScene[];
  onPickCamera?: (sceneId: string, camera: TourCamera) => void;
  onStatus: (status: TourViewerStatus) => void;
};

/** El visor se pide una sola vez por pestaña. */
let viewerModule: Promise<{ default: ComponentType<ViewerProps> }> | null = null;
export const loadTourViewer = () => {
  viewerModule ??= import("./TourViewer.js");
  return viewerModule;
};

type Props = {
  title: string;
  scenes: readonly TourViewScene[];
  onClose: () => void;
  onPickCamera?: (sceneId: string, camera: TourCamera) => void;
  /** Para las pruebas: por defecto revisa el navegador. */
  webglSupported?: () => boolean;
};

const NO_WEBGL =
  "Tu navegador no puede mostrar el recorrido 3D (no tiene WebGL o está desactivado). Prueba en Chrome o Safari actualizados.";

export function TourDialog({
  title,
  scenes,
  onClose,
  onPickCamera,
  webglSupported = hasWebGL,
}: Props) {
  const [supported] = useState(webglSupported);
  const [Viewer, setViewer] = useState<ComponentType<ViewerProps> | null>(null);
  const [status, setStatus] = useState<TourViewerStatus>({ kind: "loading", progress: null });
  const closeRef = useRef<HTMLButtonElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    closeRef.current?.focus();
    const root = document.documentElement;
    root.classList.add("tv-locked");
    return () => root.classList.remove("tv-locked");
  }, []);

  useEffect(() => {
    if (!supported) return;
    let alive = true;
    loadTourViewer().then(
      (module) => {
        if (alive) setViewer(() => module.default);
      },
      () => {
        if (alive) {
          setStatus({
            kind: "error",
            message: "No se pudo cargar el visor 3D. Recarga la página para intentar de nuevo.",
          });
        }
      },
    );
    return () => {
      alive = false;
    };
  }, [supported]);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      onClose();
    } else if (event.key === "Tab") {
      // Modal: el foco da la vuelta entre los botones del visor.
      const buttons = [...(boxRef.current?.querySelectorAll("button:not(:disabled)") ?? [])];
      const first = buttons[0] as HTMLElement | undefined;
      const last = buttons[buttons.length - 1] as HTMLElement | undefined;
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last?.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first?.focus();
      }
    }
  };

  const message = !supported
    ? NO_WEBGL
    : status.kind === "error"
      ? status.message
      : status.kind === "loading"
        ? status.progress === null
          ? "Cargando el recorrido 3D…"
          : `Cargando el recorrido 3D… ${Math.round(status.progress * 100)} %`
        : null;

  return (
    <div
      ref={boxRef}
      role="dialog"
      aria-modal="true"
      aria-label={`Recorrido 3D · ${title}`}
      className="tv"
      onKeyDown={onKeyDown}
    >
      {supported && Viewer !== null && (
        <Viewer
          scenes={scenes}
          onStatus={setStatus}
          {...(onPickCamera === undefined ? {} : { onPickCamera })}
        />
      )}
      <div className="tv-bar">
        <p className="tv-title">
          {title}
          <small>Recorrido 3D</small>
        </p>
        <button ref={closeRef} type="button" className="tv-tool" onClick={onClose}>
          Cerrar
        </button>
      </div>
      {message !== null && (
        <div className="tv-status" role="status" aria-live="polite">
          <div>{message}</div>
        </div>
      )}
    </div>
  );
}
