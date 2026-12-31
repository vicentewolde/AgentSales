import { open, stat } from "node:fs/promises";
import { basename, resolve } from "node:path";
import {
  TOUR_SCENE_MAX_BYTES,
  type TourSceneJson,
  type TourScenePatchBody,
  tourSceneResponseSchema,
  tourScenesResponseSchema,
  tourSceneUploadResponseSchema,
} from "@agentsales/api/contracts";
import { parseSpzHeader, TOUR_SCENE, type TourCamera } from "@agentsales/core";
import { gunzipHead } from "@agentsales/media/splat";
import { z } from "zod";
import { type ApiClient, unwrap } from "../api-client.js";
import type { Terminal } from "../context.js";
import { CliError, formatBytes, guarded, type Io } from "../output.js";
import {
  createNodePutFile,
  type LocalUpload,
  type PutFile,
  sha256Of,
  uploadAll,
} from "../upload.js";
import { fetchBrokers, resolveListingId } from "./shared.js";

// `agentsales listing tour <propiedad> [list|add|edit|order|remove]` (spec F13 §4.5, ADR-0050): las
// vistas del recorrido 3D propio de una propiedad (escaneos SPZ de Scaniverse). Subir revisa la
// cabecera antes de gastar la subida, calcula el sha256 en streaming y sube directo a R2.

export type ListingTourDeps = Io &
  Pick<Terminal, "confirm"> & {
    client: ApiClient;
    /** Base de las rutas relativas del archivo (`INIT_CWD`). */
    cwd: string;
    sleep: (ms: number) => Promise<void>;
    /** El `PUT` a R2 (por defecto `node:http(s)`; los tests pasan un doble). */
    putFile?: PutFile;
  };

export type ListingTourOptions = {
  broker?: string;
  name?: string;
  camera?: string;
  target?: string;
  flip?: boolean;
  yes?: boolean;
  json?: boolean;
};

export const TOUR_ACTIONS = ["list", "add", "edit", "order", "remove"] as const;
type TourAction = (typeof TOUR_ACTIONS)[number];

const NONE_WORDS: ReadonlySet<string> = new Set(["ninguno", "ninguna"]);
const isNone = (value: string) => NONE_WORDS.has(value.trim().toLowerCase());

/** `1.5,0,-2` → `[1.5, 0, -2]`; otra cosa es un error en español. */
export function parseVector(value: string, flag: string): [number, number, number] {
  const parts = value.split(",").map((part) => part.trim());
  const numbers = parts.map(Number);
  if (parts.length !== 3 || parts.some((part) => part === "") || !numbers.every(Number.isFinite)) {
    throw new CliError(
      "TOUR_CAMERA_INVALID",
      `${flag} va como x,y,z (tres números): "${value}"`,
      "Ejemplo: --camera 0,1.5,0 --target -3.9,-0.3,-4.6",
    );
  }
  return numbers as [number, number, number];
}

/** La cámara de `--camera` y `--target` (van juntas); `undefined` sin ninguna. */
function cameraOf(options: ListingTourOptions): TourCamera | undefined {
  if (options.camera === undefined && options.target === undefined) return undefined;
  if (options.camera === undefined || options.target === undefined) {
    throw new CliError(
      "TOUR_CAMERA_INVALID",
      "--camera y --target van juntas: dónde está la cámara y hacia dónde mira",
      "Ejemplo: --camera 0,1.5,0 --target -3.9,-0.3,-4.6",
    );
  }
  return {
    position: parseVector(options.camera, "--camera"),
    target: parseVector(options.target, "--target"),
  };
}

const formatVector = (vector: readonly number[]) => vector.join(", ");

export function renderTourScenes(ref: string, scenes: readonly TourSceneJson[], c: Io["colors"]) {
  const lines = [c.bold(`Recorrido 3D de ${ref} (${scenes.length} vista(s))`)];
  if (scenes.length === 0) {
    lines.push(
      `  ${c.dim(`Sin vistas: agentsales listing tour ${ref} add <archivo.spz> --name "Exterior"`)}`,
    );
  }
  for (const [index, scene] of scenes.entries()) {
    const status = scene.status === "ready" ? c.green("lista") : c.yellow("subiendo");
    const points =
      scene.pointCount === null ? "" : ` · ${scene.pointCount.toLocaleString("es-CL")} puntos`;
    lines.push(`  ${index + 1}. ${scene.name}  ${status}  ${formatBytes(scene.bytes)}${points}`);
    lines.push(
      `     Inicio: ${
        scene.startCamera === null
          ? "el origen (donde estaba el teléfono)"
          : `cámara ${formatVector(scene.startCamera.position)} → ${formatVector(scene.startCamera.target)}`
      }${scene.flip ? " · dada vuelta" : ""}`,
    );
    lines.push(c.dim(`     id: ${scene.id}`));
  }
  return lines.join("\n");
}

/** Lee el comienzo del archivo y revisa que sea un SPZ (gzip con la cabecera `NGSP`). */
async function checkLocalSpz(path: string): Promise<{ pointCount: number }> {
  const handle = await open(path, "r");
  try {
    const buffer = new Uint8Array(TOUR_SCENE.headReadBytes);
    const { bytesRead } = await handle.read(buffer, 0, buffer.byteLength, 0);
    const head = await gunzipHead(buffer.subarray(0, bytesRead));
    const header = head === null ? null : parseSpzHeader(head);
    if (header === null) {
      throw new CliError(
        "TOUR_SCENE_FILE_INVALID",
        `${basename(path)} no es un escaneo SPZ`,
        "Expórtalo desde Scaniverse como .spz (Gaussian splat)",
      );
    }
    return { pointCount: header.pointCount };
  } finally {
    await handle.close();
  }
}

async function addScene(
  deps: ListingTourDeps,
  listingId: string,
  ref: string,
  args: readonly string[],
  options: ListingTourOptions,
) {
  const c = deps.colors;
  const [file] = args;
  if (file === undefined || args.length > 1) {
    throw new CliError(
      "TOUR_SCENE_INVALID",
      "Indica un archivo .spz",
      `Ejemplo: agentsales listing tour ${ref} add exterior.spz --name "Exterior"`,
    );
  }
  const name = options.name?.trim();
  if (!name) {
    throw new CliError(
      "TOUR_SCENE_INVALID",
      "Falta el nombre de la vista: --name",
      `Ejemplo: agentsales listing tour ${ref} add ${file} --name "Exterior"`,
    );
  }
  const startCamera = cameraOf(options);
  const full = resolve(deps.cwd, file);
  const info = await stat(full).catch(() => null);
  if (info === null) throw new CliError("TOUR_FILE_NOT_FOUND", `No existe ${full}`);
  if (!info.isFile()) throw new CliError("TOUR_FILE_INVALID", `${full} no es un archivo`);
  if (info.size > TOUR_SCENE_MAX_BYTES) {
    throw new CliError(
      "TOUR_SCENE_TOO_LARGE",
      `${basename(full)} pesa ${formatBytes(info.size)}: el máximo es ${formatBytes(TOUR_SCENE_MAX_BYTES)}`,
      "Expórtalo con menos detalle desde Scaniverse",
    );
  }
  await checkLocalSpz(full);
  const sha256 = await sha256Of(full);
  const { scene, upload } = await unwrap(
    deps.client.listings[":id"].tour.scenes.$post({
      param: { id: listingId },
      json: {
        name,
        size: info.size,
        sha256,
        ...(startCamera === undefined ? {} : { startCamera }),
        ...(options.flip ? { flip: true } : {}),
      },
    }),
    tourSceneUploadResponseSchema,
  );
  if (upload === null) {
    deps.print(`${c.green("✓")} ${basename(full)} ya era la vista «${scene.name}»: nada que subir`);
    return 0;
  }
  const uploadName = basename(full);
  const local = new Map<string, LocalUpload>([
    [`file:${uploadName}`, { path: full, size: info.size, sha256 }],
  ]);
  deps.printError(c.dim(`Subiendo ${uploadName} (${formatBytes(info.size)}) a R2…`));
  let lastQuarter = 0;
  await uploadAll(
    [{ kind: "file", name: uploadName, url: upload.url, headers: upload.headers }],
    local,
    {
      putFile: deps.putFile ?? createNodePutFile(),
      sleep: deps.sleep,
      onProgress: ({ sentBytes, totalBytes }) => {
        const quarter = totalBytes === 0 ? 4 : Math.floor((sentBytes / totalBytes) * 4);
        if (quarter > lastQuarter && quarter < 4) {
          lastQuarter = quarter;
          deps.printError(c.dim(`  ${quarter * 25} %`));
        }
      },
    },
  );
  const done = await unwrap(
    deps.client.listings[":id"].tour.scenes[":sceneId"].complete.$post({
      param: { id: listingId, sceneId: scene.id },
    }),
    tourSceneResponseSchema,
  );
  if (options.json) {
    deps.print(JSON.stringify(done.scene, null, 2));
    return 0;
  }
  deps.print(
    `${c.green("✓")} Vista «${done.scene.name}» lista: ${(done.scene.pointCount ?? 0).toLocaleString("es-CL")} puntos (id ${done.scene.id})`,
  );
  deps.print(c.dim("→ Se ve en la página pública con el botón «Recorrido 3D»"));
  return 0;
}

async function editScene(
  deps: ListingTourDeps,
  listingId: string,
  ref: string,
  args: readonly string[],
  options: ListingTourOptions,
) {
  const [sceneId] = args;
  if (sceneId === undefined || args.length > 1) {
    throw new CliError(
      "TOUR_SCENE_INVALID",
      "Indica el id de la vista",
      `Míralo con agentsales listing tour ${ref}`,
    );
  }
  const body: TourScenePatchBody = {};
  if (options.name !== undefined) body.name = options.name.trim();
  if (options.camera !== undefined && isNone(options.camera)) {
    if (options.target !== undefined) {
      throw new CliError("TOUR_CAMERA_INVALID", "--camera ninguna va sin --target");
    }
    body.startCamera = null;
  } else {
    const camera = cameraOf(options);
    if (camera !== undefined) body.startCamera = camera;
  }
  if (options.flip !== undefined) body.flip = options.flip;
  if (Object.keys(body).length === 0) {
    throw new CliError(
      "TOUR_SCENE_INVALID",
      "No hay nada que cambiar",
      "Usa --name, --camera x,y,z --target x,y,z, --camera ninguna, --flip o --no-flip",
    );
  }
  const { scene } = await unwrap(
    deps.client.listings[":id"].tour.scenes[":sceneId"].$patch({
      param: { id: listingId, sceneId: sceneId.trim() },
      json: body,
    }),
    tourSceneResponseSchema,
  );
  if (options.json) deps.print(JSON.stringify(scene, null, 2));
  else deps.print(`${deps.colors.green("✓")} Vista «${scene.name}» guardada`);
  return 0;
}

const listScenes = (deps: ListingTourDeps, listingId: string) =>
  unwrap(
    deps.client.listings[":id"].tour.$get({ param: { id: listingId } }),
    tourScenesResponseSchema,
  );

/**
 * `agentsales listing tour <propiedad> [accion] [args…]`: sin acción, o con `list`, las vistas en su
 * orden; `add <archivo.spz> --name`, `edit <id_vista>`, `order <id_vista…>` y `remove <id_vista>`
 * (pregunta; `--yes` no pregunta). Nunca imprime las URLs firmadas (salvo `--json` de `list`).
 */
export function runListingTour(
  deps: ListingTourDeps,
  ref: string,
  action: string | undefined,
  args: readonly string[],
  options: ListingTourOptions = {},
) {
  const c = deps.colors;
  return guarded(deps, async () => {
    const word = (action ?? "list").trim().toLowerCase();
    if (!(TOUR_ACTIONS as readonly string[]).includes(word)) {
      throw new CliError(
        "TOUR_ACTION_INVALID",
        `Acción desconocida: "${action}"`,
        `Usa ${TOUR_ACTIONS.join(", ")}`,
      );
    }
    const tourAction = word as TourAction;
    const label = ref.trim();
    const brokers = await fetchBrokers(deps.client);
    const listingId = await resolveListingId(deps.client, label, brokers, options.broker);
    switch (tourAction) {
      case "add":
        return addScene(deps, listingId, label, args, options);
      case "edit":
        return editScene(deps, listingId, label, args, options);
      case "order": {
        if (args.length === 0) {
          throw new CliError(
            "TOUR_ORDER_INVALID",
            "Indica todas las vistas en el orden nuevo (sus ids)",
            `Míralas con agentsales listing tour ${label}`,
          );
        }
        const { scenes } = await unwrap(
          deps.client.listings[":id"].tour.order.$put({
            param: { id: listingId },
            json: { sceneIds: args.map((id) => id.trim()) },
          }),
          tourScenesResponseSchema,
        );
        deps.print(`${c.green("✓")} Orden guardado`);
        deps.print(renderTourScenes(label, scenes, c));
        return 0;
      }
      case "remove": {
        const [sceneId] = args;
        if (sceneId === undefined || args.length > 1) {
          throw new CliError(
            "TOUR_SCENE_INVALID",
            "Indica el id de la vista",
            `Míralo con agentsales listing tour ${label}`,
          );
        }
        const { scenes } = await listScenes(deps, listingId);
        const scene = scenes.find((item) => item.id === sceneId.trim());
        if (scene === undefined) {
          throw new CliError(
            "TOUR_SCENE_NOT_FOUND",
            `${label} no tiene la vista ${sceneId}`,
            `Míralas con agentsales listing tour ${label}`,
          );
        }
        if (!options.yes) {
          const ok = await deps.confirm(
            `¿Quitar la vista «${scene.name}» del recorrido 3D de ${label}? Se borra su archivo y no se deshace`,
          );
          if (!ok) {
            deps.printError(c.yellow("No se cambió nada: confirma en la terminal o usa --yes"));
            return 1;
          }
        }
        await unwrap(
          deps.client.listings[":id"].tour.scenes[":sceneId"].$delete({
            param: { id: listingId, sceneId: scene.id },
          }),
          z.unknown(),
        );
        deps.print(`${c.green("✓")} Vista «${scene.name}» quitada`);
        return 0;
      }
      case "list": {
        if (args.length > 0) {
          throw new CliError("TOUR_ACTION_INVALID", "list no lleva más argumentos");
        }
        const { scenes } = await listScenes(deps, listingId);
        deps.print(
          options.json ? JSON.stringify(scenes, null, 2) : renderTourScenes(label, scenes, c),
        );
        return 0;
      }
    }
  });
}
