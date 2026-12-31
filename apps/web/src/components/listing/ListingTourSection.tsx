import type { TourSceneJson } from "@agentsales/api/contracts";
import { type FormEvent, useEffect, useId, useRef, useState } from "react";
import { useApiClient, useUploadDeps } from "../../api/context.js";
import { type TourUploadProgress, uploadTourScene } from "../../api/tour-upload.js";
import {
  useListingTour,
  useOrderTourScenes,
  useRefreshListingTour,
  useRemoveTourScene,
  useUpdateTourScene,
} from "../../queries/listing-tour.js";
import { ErrorAlert } from "../ErrorAlert.js";
import { TourDialog } from "../tour/TourDialog.js";
import { Badge } from "../ui/Badge.js";
import { Button } from "../ui/Button.js";
import { Field, Input } from "../ui/Field.js";

// F13-T20 (spec F13 §4.5, ADR-0050): el recorrido 3D propio dentro del bloque «Página pública»:
// subir los escaneos `.spz` de Scaniverse como vistas con nombre, ordenarlas, darlas vuelta,
// quitarlas y elegir desde dónde parte la cámara mirando el escaneo.

const megabytes = (bytes: number) =>
  `${(bytes / 1024 / 1024).toLocaleString("es-CL", { maximumFractionDigits: 1 })} MB`;

const progressText = (progress: TourUploadProgress) =>
  progress.phase === "checking"
    ? "Revisando el archivo…"
    : progress.phase === "completing"
      ? "Revisando el escaneo en el servidor…"
      : `Subiendo… ${Math.round((progress.sent / Math.max(progress.total, 1)) * 100)} %`;

/** Subir una vista: nombre y archivo. */
function AddScene({ listingId }: { listingId: string }) {
  const id = useId();
  const client = useApiClient();
  const deps = useUploadDeps();
  const refresh = useRefreshListingTour(listingId);
  const [name, setName] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [progress, setProgress] = useState<TourUploadProgress | null>(null);
  const [error, setError] = useState<Error | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const abort = useRef<AbortController | null>(null);
  const input = useRef<HTMLInputElement>(null);
  // Al salir de la página se corta lo que se estaba subiendo.
  useEffect(() => () => abort.current?.abort(), []);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (file === null || name.trim() === "") return;
    const controller = new AbortController();
    abort.current = controller;
    setError(null);
    setDone(null);
    try {
      const scene = await uploadTourScene(
        client,
        listingId,
        { file, name: name.trim() },
        { ...deps, signal: controller.signal, onProgress: setProgress },
      );
      setDone(
        `Vista «${scene.name}» lista${scene.pointCount === null ? "" : ` (${scene.pointCount.toLocaleString("es-CL")} puntos)`}.`,
      );
      setName("");
      setFile(null);
      if (input.current !== null) input.current.value = "";
    } catch (caught) {
      setError(
        caught instanceof DOMException && caught.name === "AbortError"
          ? new Error("Subida cancelada.")
          : caught instanceof Error
            ? caught
            : new Error(String(caught)),
      );
    } finally {
      abort.current = null;
      setProgress(null);
      refresh();
    }
  };

  return (
    <form
      onSubmit={(event) => void submit(event)}
      aria-label="Subir una vista 3D"
      className="mt-4 grid gap-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end"
    >
      <Field label="Nombre de la vista" hint="Exterior, Living, Dormitorio principal…">
        <Input
          value={name}
          maxLength={40}
          onChange={(event) => setName(event.target.value)}
          placeholder="Exterior"
          autoComplete="off"
        />
      </Field>
      <Field label="Escaneo (.spz)" hint="Exportado desde Scaniverse, hasta 60 MB.">
        <input
          id={`${id}-file`}
          ref={input}
          type="file"
          accept=".spz"
          className="text-sm"
          onChange={(event) => setFile(event.target.files?.[0] ?? null)}
        />
      </Field>
      <div className="flex gap-2">
        <Button
          type="submit"
          variant="secondary"
          loading={progress !== null}
          disabled={file === null || name.trim() === ""}
        >
          Subir el escaneo
        </Button>
        {progress !== null && (
          <Button variant="ghost" onClick={() => abort.current?.abort()}>
            Cancelar
          </Button>
        )}
      </div>
      <p role="status" className="text-sm text-fg-muted sm:col-span-3">
        {progress !== null ? progressText(progress) : done}
      </p>
      {error && (
        <div className="sm:col-span-3">
          <ErrorAlert error={error} />
        </div>
      )}
    </form>
  );
}

/** Una vista de la lista, con sus acciones. */
function SceneRow({
  scene,
  index,
  count,
  busy,
  onMove,
  onRename,
  onFlip,
  onPick,
  onRemove,
}: {
  scene: TourSceneJson;
  index: number;
  count: number;
  busy: boolean;
  onMove: (step: -1 | 1) => void;
  onRename: (name: string) => void;
  onFlip: () => void;
  onPick: () => void;
  onRemove: () => void;
}) {
  const [renaming, setRenaming] = useState(false);
  const [name, setName] = useState(scene.name);
  const [confirming, setConfirming] = useState(false);
  const ready = scene.status === "ready";
  return (
    <li className="rounded-2xl border border-line-soft bg-canvas p-4">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium text-fg">
          {index + 1}. {scene.name}
        </span>
        <Badge tone={ready ? "success" : "neutral"}>{ready ? "Lista" : "Sin terminar"}</Badge>
        <span className="text-sm text-fg-muted">
          {megabytes(scene.bytes)}
          {scene.pointCount !== null && ` · ${scene.pointCount.toLocaleString("es-CL")} puntos`}
          {` · inicio: ${scene.startCamera === null ? "el origen" : "elegido"}`}
          {scene.flip && " · dada vuelta"}
        </span>
      </div>
      {!ready && (
        <p className="mt-1 text-sm text-fg-muted">
          La subida no terminó: vuelve a subir el mismo archivo o quita la vista.
        </p>
      )}
      {renaming ? (
        <form
          className="mt-3 flex flex-wrap items-end gap-2"
          aria-label={`Renombrar ${scene.name}`}
          onSubmit={(event) => {
            event.preventDefault();
            onRename(name.trim());
            setRenaming(false);
          }}
        >
          <Field label="Nombre nuevo">
            <Input value={name} maxLength={40} onChange={(event) => setName(event.target.value)} />
          </Field>
          <Button type="submit" size="sm" disabled={name.trim() === ""}>
            Guardar
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setRenaming(false)}>
            Cancelar
          </Button>
        </form>
      ) : confirming ? (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <span className="text-sm text-fg">¿Quito «{scene.name}» y su archivo?</span>
          <Button size="sm" variant="danger" loading={busy} onClick={onRemove}>
            Sí, quitarla
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setConfirming(false)}>
            Cancelar
          </Button>
        </div>
      ) : (
        <div className="mt-3 flex flex-wrap gap-2">
          {ready && (
            <Button size="sm" variant="secondary" onClick={onPick}>
              Ver y elegir el inicio
            </Button>
          )}
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => setRenaming(true)}>
            Renombrar
          </Button>
          <Button size="sm" variant="ghost" disabled={busy} onClick={onFlip}>
            {scene.flip ? "Quitar la vuelta" : "Dar vuelta"}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={busy || index === 0}
            onClick={() => onMove(-1)}
            aria-label={`Subir ${scene.name} en el orden`}
          >
            ↑
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={busy || index === count - 1}
            onClick={() => onMove(1)}
            aria-label={`Bajar ${scene.name} en el orden`}
          >
            ↓
          </Button>
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => setConfirming(true)}>
            Quitar
          </Button>
        </div>
      )}
    </li>
  );
}

/** El recorrido 3D propio de una propiedad (F13-T20). */
export function ListingTourSection({ listingId }: { listingId: string }) {
  const query = useListingTour(listingId);
  const update = useUpdateTourScene(listingId);
  const order = useOrderTourScenes(listingId);
  const remove = useRemoveTourScene(listingId);
  const [viewing, setViewing] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const opener = useRef<HTMLElement | null>(null);
  const scenes = query.data?.scenes ?? [];
  const busy = update.isPending || order.isPending || remove.isPending;
  const error = update.error ?? order.error ?? remove.error;
  const viewed = scenes.find((scene) => scene.id === viewing && scene.url !== null);

  const move = (index: number, step: -1 | 1) => {
    const ids = scenes.map((scene) => scene.id);
    const [moved] = ids.splice(index, 1);
    if (moved === undefined) return;
    ids.splice(index + step, 0, moved);
    order.mutate({ sceneIds: ids });
  };

  return (
    <section aria-labelledby="recorrido-3d" className="mt-8 border-t border-line-soft pt-6">
      <h3 id="recorrido-3d" className="text-lg font-semibold">
        Recorrido 3D propio
      </h3>
      <p className="mt-1 text-sm text-fg-subtle">
        Sube los escaneos de Scaniverse (.spz): cada uno es una vista que la página muestra con el
        botón «Ver el recorrido 3D». Se ven desde tu dominio, sin servicios externos.
      </p>

      {query.isPending && <p className="mt-3 text-sm text-fg-muted">Cargando las vistas…</p>}
      {query.error && (
        <div className="mt-3">
          <ErrorAlert error={query.error} onRetry={() => void query.refetch()} />
        </div>
      )}

      {scenes.length > 0 && (
        <ol aria-label="Vistas 3D" className="mt-4 grid gap-3">
          {scenes.map((scene, index) => (
            <SceneRow
              key={scene.id}
              scene={scene}
              index={index}
              count={scenes.length}
              busy={busy}
              onMove={(step) => move(index, step)}
              onRename={(name) => update.mutate({ sceneId: scene.id, name })}
              onFlip={() => update.mutate({ sceneId: scene.id, flip: !scene.flip })}
              onPick={() => {
                opener.current = document.activeElement as HTMLElement | null;
                setSaved(null);
                setViewing(scene.id);
              }}
              onRemove={() => remove.mutate(scene.id)}
            />
          ))}
        </ol>
      )}
      {saved !== null && (
        <p role="status" className="mt-3 text-sm text-fg-muted">
          {saved}
        </p>
      )}
      {error && (
        <div className="mt-3">
          <ErrorAlert error={error} />
        </div>
      )}

      <AddScene listingId={listingId} />

      {viewed?.url != null && (
        <TourDialog
          title={viewed.name}
          scenes={[{ ...viewed, url: viewed.url }]}
          onClose={() => {
            setViewing(null);
            opener.current?.focus();
          }}
          onPickCamera={(sceneId, startCamera) =>
            update.mutate(
              {
                sceneId,
                startCamera: {
                  position: [...startCamera.position],
                  target: [...startCamera.target],
                },
              },
              { onSuccess: () => setSaved(`Inicio de «${viewed.name}» guardado.`) },
            )
          }
        />
      )}
    </section>
  );
}
