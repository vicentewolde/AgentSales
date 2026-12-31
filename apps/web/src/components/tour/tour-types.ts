// Las vistas que muestra el visor del recorrido 3D (spec F13 §4.5): las mismas en la página pública
// (`tour3d` de `GET /public/listings/:slug`) y en el panel (`GET /listings/:id/tour`). Este archivo
// es liviano: no importa three ni Spark (esos van en el trozo diferido de `TourViewer`).

export type TourCamera = {
  position: readonly [number, number, number];
  target: readonly [number, number, number];
};

export type TourViewScene = {
  id: string;
  name: string;
  url: string;
  startCamera: TourCamera | null;
  flip: boolean;
};

/** Sin punto inicial: el origen del escaneo (donde estaba el teléfono), mirando hacia adelante. */
export const DEFAULT_CAMERA: TourCamera = { position: [0, 0, 0], target: [0, 0, -1] };

/** Una coordenada con 2 decimales (centímetros), como se guarda al elegir el inicio. */
export const roundCoordinate = (value: number) => Math.round(value * 100) / 100;

/** Si el navegador puede dibujar 3D (WebGL 2 o 1). Sin él, el visor no se carga (D22). */
export function hasWebGL(): boolean {
  try {
    const canvas = document.createElement("canvas");
    return Boolean(canvas.getContext("webgl2") ?? canvas.getContext("webgl"));
  } catch {
    return false;
  }
}
