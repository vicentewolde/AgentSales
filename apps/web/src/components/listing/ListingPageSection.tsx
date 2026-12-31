import type { ListingPageBody, ListingPageResponse } from "@agentsales/api/contracts";
import { type FormEvent, useState } from "react";
import { useListingPage, useSetListingPage } from "../../queries/listing-page.js";
import { ErrorAlert } from "../ErrorAlert.js";
import { Badge } from "../ui/Badge.js";
import { Button } from "../ui/Button.js";
import { Field, Input, Select } from "../ui/Field.js";
import { buttonClasses } from "../ui/styles.js";
import { ListingTourSection } from "./ListingTourSection.js";
import { parseLatLng } from "./listing-page-format.js";

// F13-T05 (spec F13 §4.2, ADR-0047): el bloque «Página pública» del detalle de una propiedad.
// Encender es publicar (D2): se confirma en la misma página, nunca con `window.confirm`.

export type ListingVideo = { id: string; durationS: number | null };

type CopyState = "idle" | "copied" | "failed";

const videoLabel = (video: ListingVideo, index: number): string =>
  `Video ${index + 1}${video.durationS === null ? "" : ` (${Math.round(video.durationS)} s)`}`;

/** El formulario de nombre y extras; guarda sin cambiar si está encendida o no. */
function PageForm({
  state,
  videos,
  saving,
  onSave,
}: {
  state: ListingPageResponse;
  videos: readonly ListingVideo[];
  saving: boolean;
  onSave: (body: ListingPageBody) => void;
}) {
  const { page } = state;
  const [slug, setSlug] = useState(page.slug ?? "");
  const [tourUrl, setTourUrl] = useState(page.tourUrl ?? "");
  const [aerial, setAerial] = useState(page.aerialMediaId ?? "");
  const [center, setCenter] = useState(page.area ? `${page.area.lat}, ${page.area.lng}` : "");
  const [radius, setRadius] = useState(page.area ? String(page.area.radiusM) : "");
  const [centerError, setCenterError] = useState<string | null>(null);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    let approxArea: ListingPageBody["approxArea"] = null;
    if (center.trim() !== "") {
      const point = parseLatLng(center);
      const radiusM = radius.trim() === "" ? undefined : Number(radius);
      if (point === null || (radiusM !== undefined && !Number.isInteger(radiusM))) {
        setCenterError(
          "Escribe latitud y longitud separadas por coma (por ejemplo -33.812, -70.735) y el radio en metros enteros.",
        );
        return;
      }
      approxArea = { ...point, ...(radiusM === undefined ? {} : { radiusM }) };
    }
    setCenterError(null);
    const name = slug.trim();
    onSave({
      enabled: page.enabled,
      ...(name === "" || name === page.slug ? {} : { slug: name }),
      tourUrl: tourUrl.trim() === "" ? null : tourUrl.trim(),
      aerialMediaId: aerial === "" ? null : aerial,
      approxArea,
    });
  };

  return (
    <form
      onSubmit={submit}
      className="mt-5 grid gap-4 sm:grid-cols-2"
      aria-label="Datos de la página"
    >
      <Field
        label="Nombre en el enlace"
        hint={`Minúsculas, números y guiones. Queda en /p/${slug.trim() || state.suggestedSlug || "nombre"}.`}
      >
        <Input
          value={slug}
          onChange={(event) => setSlug(event.target.value)}
          placeholder={state.suggestedSlug ?? undefined}
          autoComplete="off"
          spellCheck={false}
        />
      </Field>
      <Field
        label="Recorrido 3D externo (enlace)"
        hint="Matterport u otro, con https://. Se abre en otra pestaña. El propio va más abajo."
      >
        <Input
          type="url"
          value={tourUrl}
          onChange={(event) => setTourUrl(event.target.value)}
          placeholder="https://my.matterport.com/show/?m=…"
        />
      </Field>
      <Field
        label="Video aéreo"
        hint={
          videos.length === 0
            ? "Esta propiedad no tiene videos subidos."
            : "Uno de los videos de la propiedad."
        }
      >
        <Select value={aerial} onChange={(event) => setAerial(event.target.value)}>
          <option value="">Sin video aéreo</option>
          {videos.map((video, index) => (
            <option key={video.id} value={video.id}>
              {videoLabel(video, index)}
            </option>
          ))}
        </Select>
      </Field>
      <div className="grid grid-cols-[1fr_7rem] gap-3">
        <Field
          label="Zona aproximada (lat, lng)"
          hint="Un punto del sector, no la casa. Vacío: sin zona."
          error={centerError}
        >
          <Input
            value={center}
            onChange={(event) => setCenter(event.target.value)}
            placeholder="-33.812, -70.735"
            inputMode="decimal"
            autoComplete="off"
          />
        </Field>
        <Field label="Radio (m)" hint="500 si lo dejas vacío.">
          <Input
            type="number"
            min={100}
            max={5000}
            step={50}
            value={radius}
            onChange={(event) => setRadius(event.target.value)}
            placeholder="500"
          />
        </Field>
      </div>
      <div className="sm:col-span-2">
        <Button type="submit" variant="secondary" loading={saving}>
          Guardar los datos de la página
        </Button>
      </div>
    </form>
  );
}

/** El enlace de la página con sus botones de copiar y abrir. */
function PageLink({ url }: { url: string }) {
  const [copy, setCopy] = useState<CopyState>("idle");
  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(url);
      setCopy("copied");
    } catch {
      setCopy("failed");
    }
  };
  return (
    <div className="mt-3 flex flex-wrap items-center gap-2">
      <code className="rounded-lg bg-sand px-2 py-1 text-sm break-all select-all">{url}</code>
      <Button variant="secondary" size="sm" onClick={() => void copyLink()}>
        Copiar el enlace
      </Button>
      <a
        href={url}
        target="_blank"
        rel="noopener noreferrer"
        className={buttonClasses("ghost", "sm")}
      >
        Abrir la página
      </a>
      <span role="status" className="text-xs text-fg-muted">
        {copy === "copied" && "Enlace copiado"}
        {copy === "failed" && "No se pudo copiar: selecciónalo a mano"}
      </span>
    </div>
  );
}

/** El bloque «Página pública» de una propiedad (F13-T05). */
export function ListingPageSection({
  listingId,
  videos,
}: {
  listingId: string;
  videos: readonly ListingVideo[];
}) {
  const query = useListingPage(listingId);
  const save = useSetListingPage(listingId);
  const [confirming, setConfirming] = useState(false);
  const [noContactOk, setNoContactOk] = useState(false);
  const state = query.data;

  const turnOn = () => {
    save.mutate(
      { enabled: true, ...(state?.hasContact === false ? { allowNoContact: true } : {}) },
      { onSuccess: () => setConfirming(false) },
    );
  };

  return (
    <section
      aria-labelledby="pagina-publica"
      className="mt-8 rounded-3xl bg-surface p-6 shadow-card"
    >
      <div className="flex flex-wrap items-center gap-3">
        <h2 id="pagina-publica" className="text-xl font-semibold">
          Página pública
        </h2>
        {state && (
          <Badge tone={state.page.enabled ? "success" : "neutral"}>
            {state.page.enabled ? "Encendida" : "Apagada"}
          </Badge>
        )}
      </div>
      <p className="mt-1 text-sm text-fg-subtle">
        Una página con las fotos, la ficha, el precio, la comuna y tu WhatsApp, para la bio y los
        posts. Nunca muestra las notas internas ni el número de departamento.
      </p>

      {query.isPending && <p className="mt-4 text-sm text-fg-muted">Cargando la página…</p>}
      {query.error && (
        <div className="mt-4">
          <ErrorAlert
            error={query.error}
            onRetry={() => void query.refetch()}
            retrying={query.isFetching}
          />
        </div>
      )}

      {state && (
        <>
          {state.page.enabled && state.url !== null && <PageLink url={state.url} />}

          <div className="mt-4">
            {state.page.enabled ? (
              <Button
                variant="secondary"
                loading={save.isPending}
                onClick={() => save.mutate({ enabled: false })}
              >
                Apagar la página
              </Button>
            ) : confirming ? (
              <fieldset className="rounded-2xl border border-line-soft bg-canvas p-4">
                <legend className="sr-only">Confirmar</legend>
                <p className="text-sm font-medium text-fg">
                  La página quedará visible para cualquiera que tenga el enlace
                  {state.page.slug === null && state.suggestedSlug
                    ? ` (/p/${state.suggestedSlug})`
                    : state.page.slug
                      ? ` (/p/${state.page.slug})`
                      : ""}
                  . ¿La enciendo?
                </p>
                {!state.hasContact && (
                  <label className="mt-3 flex items-start gap-2 text-sm text-fg">
                    <input
                      type="checkbox"
                      className="mt-1"
                      checked={noContactOk}
                      onChange={(event) => setNoContactOk(event.target.checked)}
                    />
                    <span>
                      Tu marca no tiene WhatsApp: publicar la página sin botón de contacto (puedes
                      agregarlo en Mi marca).
                    </span>
                  </label>
                )}
                <div className="mt-3 flex flex-wrap gap-2">
                  <Button
                    loading={save.isPending}
                    disabled={!state.hasContact && !noContactOk}
                    onClick={turnOn}
                  >
                    Sí, encender la página
                  </Button>
                  <Button variant="ghost" onClick={() => setConfirming(false)}>
                    Cancelar
                  </Button>
                </div>
              </fieldset>
            ) : (
              <Button onClick={() => setConfirming(true)}>Encender la página</Button>
            )}
          </div>

          {save.error && (
            <div className="mt-4">
              <ErrorAlert error={save.error} />
            </div>
          )}

          <PageForm
            // Un estado nuevo de la API rehace el formulario con lo guardado.
            key={JSON.stringify(state.page)}
            state={state}
            videos={videos}
            saving={save.isPending}
            onSave={(body) => save.mutate(body)}
          />

          <ListingTourSection listingId={listingId} />
        </>
      )}
    </section>
  );
}
