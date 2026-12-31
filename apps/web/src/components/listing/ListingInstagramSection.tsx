import type { IgKeywordListResponse } from "@agentsales/api/contracts";
import { type FormEvent, useState } from "react";
import { useListingKeyword, useSaveListingKeyword } from "../../queries/instagram.js";
import { ErrorAlert } from "../ErrorAlert.js";
import { Badge } from "../ui/Badge.js";
import { Button } from "../ui/Button.js";
import { Field, Input, Select, Textarea } from "../ui/Field.js";

// F13-T13 (spec F13 §7.4.2, ADR-0049): el bloque «Respuestas en Instagram» del detalle de una
// propiedad. Quien comenta la palabra recibe por privado el enlace de la página pública. Encender
// la palabra se confirma en la misma página; con el servidor en simulación, la marca apagada o las
// respuestas de la cuenta apagadas, se anota lo que se habría mandado sin mandar nada.

type Keyword = IgKeywordListResponse["keywords"][number];
type KeywordInput = {
  accountId: string;
  keyword: string;
  mediaExternalId: string | null;
  replyText: string | null;
};

function KeywordForm({
  data,
  current,
  saving,
  onSave,
}: {
  data: IgKeywordListResponse;
  current: Keyword | undefined;
  saving: boolean;
  onSave: (body: KeywordInput) => void;
}) {
  const [accountId, setAccountId] = useState(
    current?.trigger.accountId ?? data.accounts[0]?.id ?? "",
  );
  const [keyword, setKeyword] = useState(current?.trigger.keyword.toUpperCase() ?? "");
  const [media, setMedia] = useState(current?.trigger.mediaExternalId ?? "");
  const [text, setText] = useState(current?.trigger.replyText ?? "");
  const submit = (event: FormEvent) => {
    event.preventDefault();
    onSave({
      accountId,
      keyword: keyword.trim(),
      mediaExternalId: media.trim() === "" ? null : media.trim(),
      replyText: text.trim() === "" ? null : text.trim(),
    });
  };
  return (
    <form onSubmit={submit} className="mt-5 grid gap-4 sm:grid-cols-2">
      {data.accounts.length > 1 && (
        <Field label="Cuenta de Instagram" htmlFor="ig-account">
          <Select
            id="ig-account"
            value={accountId}
            onChange={(event) => setAccountId(event.target.value)}
          >
            {data.accounts.map((account) => (
              <option key={account.id} value={account.id}>
                {account.displayName}
              </option>
            ))}
          </Select>
        </Field>
      )}
      <Field
        label="Palabra clave"
        htmlFor="ig-keyword"
        hint="Una sola palabra (CASA, HUELQUEN); da lo mismo con mayúsculas o tildes."
      >
        <Input
          id="ig-keyword"
          value={keyword}
          maxLength={30}
          required
          onChange={(event) => setKeyword(event.target.value)}
        />
      </Field>
      <Field
        label="Solo un post o reel (opcional)"
        htmlFor="ig-media"
        hint="El id del post; vacío, todos los de la cuenta."
      >
        <Input id="ig-media" value={media} onChange={(event) => setMedia(event.target.value)} />
      </Field>
      <div className="sm:col-span-2">
        <Field
          label="Texto propio (opcional)"
          htmlFor="ig-text"
          hint="Con {titulo} y {enlace}; hasta 600 caracteres. Vacío, el texto por defecto."
        >
          <Textarea
            id="ig-text"
            rows={3}
            maxLength={600}
            value={text}
            onChange={(event) => setText(event.target.value)}
          />
        </Field>
      </div>
      <div className="sm:col-span-2">
        <Button type="submit" variant="secondary" loading={saving} disabled={accountId === ""}>
          Guardar la palabra
        </Button>
      </div>
    </form>
  );
}

/** El bloque «Respuestas en Instagram» de una propiedad (F13-T13). */
export function ListingInstagramSection({ listingId }: { listingId: string }) {
  const query = useListingKeyword(listingId);
  const save = useSaveListingKeyword(listingId);
  const [confirming, setConfirming] = useState(false);
  const data = query.data;
  const current = data?.keywords[0];
  const account = data?.accounts.find((a) => a.id === current?.trigger.accountId);

  const store = (enabled: boolean, body?: KeywordInput) => {
    const base: KeywordInput = body ?? {
      accountId: current?.trigger.accountId ?? "",
      keyword: current?.trigger.keyword ?? "",
      mediaExternalId: current?.trigger.mediaExternalId ?? null,
      replyText: current?.trigger.replyText ?? null,
    };
    save.mutate(
      { remove: false, body: { ...base, enabled } },
      { onSuccess: () => setConfirming(false) },
    );
  };

  return (
    <section
      aria-labelledby="respuestas-instagram"
      className="mt-8 rounded-3xl bg-surface p-6 shadow-card"
    >
      <div className="flex flex-wrap items-center gap-3">
        <h2 id="respuestas-instagram" className="text-xl font-semibold">
          Respuestas en Instagram
        </h2>
        {current && (
          <Badge tone={current.trigger.enabled ? "success" : "neutral"}>
            {current.trigger.enabled ? "Encendida" : "Apagada"}
          </Badge>
        )}
      </div>
      <p className="mt-1 text-sm text-fg-subtle">
        Quien comente la palabra en tus posts recibe por mensaje privado el enlace de la página
        pública. Las preguntas por mensaje se responden solo con los datos de la página; lo demás
        pasa a ti.
      </p>

      {query.isPending && <p className="mt-4 text-sm text-fg-muted">Cargando…</p>}
      {query.error && (
        <div className="mt-4">
          <ErrorAlert error={query.error} onRetry={() => void query.refetch()} />
        </div>
      )}

      {data && data.accounts.length === 0 && (
        <p className="mt-4 text-sm text-fg-muted">
          Para usar las respuestas, conecta la cuenta de Instagram del corredor por la API en
          Cuentas.
        </p>
      )}

      {data && data.accounts.length > 0 && (
        <>
          {current && (
            <div className="mt-4 rounded-2xl border border-line-soft bg-canvas p-4 text-sm">
              <p className="font-medium text-fg">
                {current.trigger.keyword.toUpperCase()} en {account?.displayName ?? "la cuenta"}
              </p>
              <p className="mt-1 text-fg-muted">
                {current.counts.replied} enviadas · {current.counts.simulated} simuladas ·{" "}
                {current.counts.skipped} saltadas
              </p>
              <p className="mt-2 text-fg-subtle">Vista previa: {current.preview}</p>
              {account !== undefined && !account.repliesEnabled && (
                <p className="mt-2 text-fg-subtle">
                  Las respuestas de la cuenta están apagadas: los comentarios quedan simulados. Las
                  enciende el administrador.
                </p>
              )}
            </div>
          )}

          {current && (
            <div className="mt-4 flex flex-wrap gap-2">
              {current.trigger.enabled ? (
                <Button variant="secondary" loading={save.isPending} onClick={() => store(false)}>
                  Apagar la palabra
                </Button>
              ) : confirming ? (
                <fieldset className="rounded-2xl border border-line-soft bg-canvas p-4">
                  <legend className="sr-only">Confirmar</legend>
                  <p className="text-sm font-medium text-fg">
                    Quien comente {current.trigger.keyword.toUpperCase()} recibirá un mensaje
                    privado con el enlace. ¿La enciendo?
                  </p>
                  <div className="mt-3 flex flex-wrap gap-2">
                    <Button loading={save.isPending} onClick={() => store(true)}>
                      Sí, encender
                    </Button>
                    <Button variant="ghost" onClick={() => setConfirming(false)}>
                      Cancelar
                    </Button>
                  </div>
                </fieldset>
              ) : (
                <Button onClick={() => setConfirming(true)}>Encender la palabra</Button>
              )}
              <Button
                variant="ghost"
                loading={save.isPending}
                onClick={() => save.mutate({ remove: true, accountId: current.trigger.accountId })}
              >
                Quitar la palabra
              </Button>
            </div>
          )}

          {save.error && (
            <div className="mt-4">
              <ErrorAlert error={save.error} />
            </div>
          )}

          <KeywordForm
            key={JSON.stringify(current?.trigger ?? null)}
            data={data}
            current={current}
            saving={save.isPending}
            onSave={(body) => store(current?.trigger.enabled ?? false, body)}
          />
        </>
      )}
    </section>
  );
}
