import { SparkRenderer, SplatFileType, SplatMesh } from "@sparkjsdev/spark";
import { useEffect, useRef, useState } from "react";
import { Color, PerspectiveCamera, Scene, WebGLRenderer } from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import {
  DEFAULT_CAMERA,
  roundCoordinate,
  type TourCamera,
  type TourViewScene,
} from "./tour-types.js";

// El visor del recorrido 3D propio (spec F13 §4.5, ADR-0050): three.js y Spark dibujan el escaneo
// SPZ con controles de órbita. Este módulo es pesado (unos 3,5 MB) y **solo** se pide con
// `import()` desde `TourDialog` al tocar «Recorrido 3D» (D22): nunca lo importa el panel directo.
// Lecciones del prototipo de Huelquén: la cámara parte cerca del origen del escaneo (donde estaba
// el teléfono) y hay un botón «Volver al inicio».

type Props = {
  scenes: readonly TourViewScene[];
  /** El panel: guardar la vista actual como punto inicial de esa vista. */
  onPickCamera?: (sceneId: string, camera: TourCamera) => void;
  /** Lo que avisa el visor (cargando, error), para mostrarlo fuera del lienzo. */
  onStatus: (status: TourViewerStatus) => void;
};

export type TourViewerStatus =
  | { kind: "loading"; progress: number | null }
  | { kind: "ready" }
  | { kind: "error"; message: string };

/** Baja el escaneo con su avance (la URL firmada de R2; necesita `GET` en el CORS del bucket). */
async function download(
  url: string,
  signal: AbortSignal,
  onProgress: (progress: number | null) => void,
): Promise<Uint8Array> {
  const response = await fetch(url, { signal });
  if (!response.ok || response.body === null) throw new Error(`HTTP ${response.status}`);
  const total = Number(response.headers.get("content-length")) || 0;
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let loaded = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    loaded += value.byteLength;
    onProgress(total > 0 ? Math.min(1, loaded / total) : null);
  }
  const bytes = new Uint8Array(loaded);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

type Engine = {
  scene: Scene;
  camera: PerspectiveCamera;
  controls: OrbitControls;
  mesh: SplatMesh | null;
};

/** Pone la cámara en el punto inicial de la vista (o en el origen, mirando adelante). */
function placeCamera(engine: Engine | null, view: TourViewScene) {
  if (engine === null) return;
  const { position, target } = view.startCamera ?? DEFAULT_CAMERA;
  engine.camera.position.set(...position);
  engine.controls.target.set(...target);
  engine.controls.update();
}

export default function TourViewer({ scenes, onPickCamera, onStatus }: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [current, setCurrent] = useState(0);
  const [ready, setReady] = useState(false);
  const engine = useRef<Engine | null>(null);
  const statusRef = useRef(onStatus);
  statusRef.current = onStatus;

  // El motor: uno por visor, con su lazo de dibujo y su tamaño.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (canvas === null) return;
    let renderer: WebGLRenderer;
    try {
      renderer = new WebGLRenderer({ canvas, antialias: false });
    } catch {
      statusRef.current({
        kind: "error",
        message:
          "Tu navegador no puede mostrar 3D (WebGL desactivado). Prueba en Chrome o Safari actualizados.",
      });
      return;
    }
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    const scene = new Scene();
    scene.background = new Color(0x0f1411);
    const camera = new PerspectiveCamera(60, 1, 0.05, 500);
    scene.add(new SparkRenderer({ renderer }));
    const controls = new OrbitControls(camera, canvas);
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    engine.current = { scene, camera, controls, mesh: null };

    const resize = () => {
      const width = canvas.clientWidth || 1;
      const height = canvas.clientHeight || 1;
      renderer.setSize(width, height, false);
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
    };
    const observer = new ResizeObserver(resize);
    observer.observe(canvas);
    resize();
    renderer.setAnimationLoop(() => {
      controls.update();
      renderer.render(scene, camera);
    });
    return () => {
      observer.disconnect();
      renderer.setAnimationLoop(null);
      engine.current?.mesh?.dispose();
      controls.dispose();
      renderer.dispose();
      engine.current = null;
    };
  }, []);

  const place = (view: TourViewScene) => placeCamera(engine.current, view);

  // La vista elegida: se baja recién ahora y reemplaza a la anterior.
  useEffect(() => {
    const view = scenes[current];
    const target = engine.current;
    if (view === undefined || target === null) return;
    const abort = new AbortController();
    setReady(false);
    statusRef.current({ kind: "loading", progress: null });
    if (target.mesh !== null) {
      target.scene.remove(target.mesh);
      target.mesh.dispose();
      target.mesh = null;
    }
    (async () => {
      try {
        const bytes = await download(view.url, abort.signal, (progress) =>
          statusRef.current({ kind: "loading", progress }),
        );
        if (abort.signal.aborted) return;
        const mesh = new SplatMesh({
          fileBytes: bytes,
          fileType: SplatFileType.SPZ,
          fileName: "escaneo.spz",
        });
        // Dar vuelta: 180° en el eje X (algunos exportes quedan cabeza abajo).
        if (view.flip) mesh.quaternion.set(1, 0, 0, 0);
        target.scene.add(mesh);
        target.mesh = mesh;
        await mesh.initialized;
        if (abort.signal.aborted) return;
        placeCamera(engine.current, view);
        setReady(true);
        statusRef.current({ kind: "ready" });
      } catch {
        if (abort.signal.aborted) return;
        statusRef.current({
          kind: "error",
          message: "No se pudo cargar esta vista. Revisa tu conexión y vuelve a intentarlo.",
        });
      }
    })();
    return () => abort.abort();
  }, [current, scenes]);

  const pick = () => {
    const view = scenes[current];
    const target = engine.current;
    if (view === undefined || target === null || onPickCamera === undefined) return;
    const position = target.camera.position.toArray().map(roundCoordinate);
    const lookAt = target.controls.target.toArray().map(roundCoordinate);
    onPickCamera(view.id, {
      position: [position[0] ?? 0, position[1] ?? 0, position[2] ?? 0],
      target: [lookAt[0] ?? 0, lookAt[1] ?? 0, lookAt[2] ?? 0],
    });
  };

  return (
    <div className="tv-stage">
      <canvas ref={canvasRef} className="tv-canvas" aria-label="Recorrido 3D de la propiedad" />
      {scenes.length > 1 && (
        <fieldset className="tv-views">
          <legend className="tv-sr">Vistas</legend>
          {scenes.map((view, index) => (
            <button
              key={view.id}
              type="button"
              aria-pressed={index === current}
              onClick={() => setCurrent(index)}
            >
              {view.name}
            </button>
          ))}
        </fieldset>
      )}
      <div className="tv-foot">
        <span className="tv-help">
          Arrastra para girar · pellizca o rueda para acercar · dos dedos para moverte
        </span>
        <span className="tv-tools">
          {onPickCamera !== undefined && (
            <button type="button" className="tv-tool" onClick={pick} disabled={!ready}>
              Usar esta vista como inicio
            </button>
          )}
          <button
            type="button"
            className="tv-tool"
            onClick={() => {
              const view = scenes[current];
              if (view !== undefined) place(view);
            }}
            disabled={!ready}
          >
            Volver al inicio
          </button>
        </span>
      </div>
    </div>
  );
}
