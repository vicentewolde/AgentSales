import type {
  ContentView,
  PostJson,
  PostMediaItem,
  PublicationView,
} from "@agentsales/api/contracts";
import {
  CONTENT_RUN_GUIDANCE_MAX,
  CONTENT_STATUS_TEXT,
  codePointLength,
  hasContentErrors,
  joinedPostText,
  LANGUAGE_TEXT,
  linksIn,
  PLATFORM_TEXT,
  type PostPlatform,
  postPublishesOn,
  postTextLength,
  splitYouTubeText,
  YOUTUBE_TITLE_MAX_LENGTH,
} from "@agentsales/core";
import { useEffect, useId, useRef, useState } from "react";
import { useEditPostContent, usePostApproval, useRequestPostDraft } from "../../queries/posts.js";
import { Checks } from "../content/Checks.js";
import { parseHashtags } from "../content/editor.js";
import { ErrorAlert } from "../ErrorAlert.js";
import { useAccountName } from "../preview/account-name.js";
import { PostPreview } from "../preview/PostPreview.js";
import { draftDiffers, type PreviewText } from "../preview/preview.js";
import { editBlockedReason, unapproveBlockedReason } from "../publications/publications.js";
import { Alert } from "../ui/Alert.js";
import { Badge } from "../ui/Badge.js";
import { Button } from "../ui/Button.js";
import { Field, Input, Textarea } from "../ui/Field.js";
import { cardLanguageNotice } from "./card-language.js";
import { HashtagSuggestions } from "./HashtagSuggestions.js";
import { type PostContentView, postContents } from "./labels.js";
import { needsXLinkMark, X_LINK_COST_TEXT } from "./XLinkControl.js";

/** Lo que los textos necesitan del post: sus redes, la marca del enlace en X, su tipo y su marca. */
type PostTextsPost = Pick<PostJson, "platforms" | "xLinkAllowed" | "kind" | "brokerId">;

/** El nombre de una pestaña: la red y el idioma. */
export const tabName = (content: Pick<ContentView, "platform" | "language">) =>
  `${PLATFORM_TEXT[content.platform]} · ${LANGUAGE_TEXT[content.language]}`;

/**
 * Lo que la revisión de un texto dice del estado de su pestaña (F9.5-T21): `error` si tiene un
 * error de verdad (la «!» roja), `pending` si lo único que hay es que faltan los medios del post
 * (`MEDIA_REQUIREMENT`: el texto se aprueba igual, publicar espera las imágenes) y `null` si no hay
 * nada que decir.
 */
export function textTabState(content: Pick<ContentView, "checks">): "error" | "pending" | null {
  if (hasContentErrors(content.checks)) return "error";
  return content.checks.some((check) => check.code === "MEDIA_REQUIREMENT") ? "pending" : null;
}

/**
 * Los motivos de una pestaña, uno por línea y con su nombre («Instagram · español: …»): los errores
 * y lo que falta. Con `all`, también el resto de las advertencias (para el título de la pestaña).
 */
export function textTabReasons(
  content: Pick<ContentView, "platform" | "language" | "checks">,
  { all = false }: { all?: boolean } = {},
): string[] {
  return content.checks
    .filter((check) => all || check.severity === "error" || check.code === "MEDIA_REQUIREMENT")
    .map((check) => `${tabName(content)}: ${check.message}`);
}

/**
 * El largo como lo cuenta la red (`postTextLength`, la misma función de la revisión): X ponderado
 * (enlace 23, emoji 2), LinkedIn con sus escapes, Discord con las menciones neutralizadas.
 */
export function PostCounter({
  platform,
  body,
  hashtags,
  id,
}: {
  platform: PostPlatform;
  body: string;
  hashtags: readonly string[];
  id?: string;
}) {
  const { length, max } = postTextLength(platform, { body: body.trim(), hashtags });
  const over = length > max;
  if (platform === "youtube") {
    return <YouTubeCounter body={body} hashtags={hashtags} length={length} max={max} id={id} />;
  }
  return (
    <p
      id={id}
      className={`text-xs tabular-nums ${over ? "font-semibold text-danger-700" : "text-fg-subtle"}`}
    >
      {length} / {max} caracteres
      {platform === "x" && " (conteo de X: un enlace cuenta 23 y un emoji 2)"}
      {over ? ` · se pasa por ${length - max}` : ""}
    </p>
  );
}

/**
 * YouTube (F9.8, ADR-0045 punto 3): la primera línea es el título (hasta 100 caracteres) y el
 * resto, con los hashtags al final, la descripción (hasta 5.000). Se parte con `splitYouTubeText`,
 * la misma función de la revisión y del publisher; el título se muestra aparte.
 */
function YouTubeCounter({
  body,
  hashtags,
  length,
  max,
  id,
}: {
  body: string;
  hashtags: readonly string[];
  length: number;
  max: number;
  id?: string | undefined;
}) {
  const { title } = splitYouTubeText(joinedPostText({ body: body.trim(), hashtags }));
  const titleLength = codePointLength(title);
  const titleOver = titleLength > YOUTUBE_TITLE_MAX_LENGTH;
  const over = length > max;
  const tone = (bad: boolean) => (bad ? "font-semibold text-danger-700" : "text-fg-subtle");
  return (
    <div id={id} className="space-y-0.5 text-xs tabular-nums">
      <p className="text-fg-muted">
        En YouTube, la primera línea es el título y el resto, la descripción.
      </p>
      <p className={tone(title === "" || titleOver)}>
        {title === "" ? (
          "Falta el título: escríbelo en la primera línea."
        ) : (
          <>
            Título: <span className="font-medium text-fg">{title}</span> · {titleLength} /{" "}
            {YOUTUBE_TITLE_MAX_LENGTH} caracteres
            {titleOver ? ` · se pasa por ${titleLength - YOUTUBE_TITLE_MAX_LENGTH}` : ""}
          </>
        )}
      </p>
      <p className={tone(over)}>
        Descripción: {length} / {max.toLocaleString("es-CL")} caracteres
        {over ? ` · se pasa por ${length - max}` : ""}
      </p>
    </div>
  );
}

/** El aviso del costo de un enlace en X (`x.md` §2): ese post cuesta más. */
function XLinkNote({ platform, text }: { platform: PostPlatform; text: string }) {
  if (platform !== "x" || linksIn(text).length === 0) return null;
  return (
    <p className="text-xs text-warning-800">
      Lleva un enlace: en X ese post cuesta {X_LINK_COST_TEXT}.
    </p>
  );
}

/**
 * El formulario de edición de un texto: cuerpo, hashtags y el conteo de la red mientras se escribe.
 * Cada cambio se avisa a la vista previa (`onDraft`, F9.5-T07), y al cerrar, `null`.
 */
function Editor({
  postId,
  content,
  other,
  onClose,
  onDraft,
}: {
  postId: string;
  content: PostContentView;
  /** El texto de la misma red en el otro idioma, si hay: se puede copiar aquí como borrador. */
  other?: PostContentView | undefined;
  onClose: () => void;
  onDraft: (draft: PreviewText | null) => void;
}) {
  const ids = useId();
  const { platform } = content;
  const [body, setBody] = useState(content.body);
  const [hashtags, setHashtags] = useState(content.hashtags.join(" "));
  const save = useEditPostContent(postId);
  const draftOf = (next: { body: string; hashtags: string }): PreviewText => ({
    title: content.title,
    body: next.body.trim(),
    hashtags: parseHashtags(next.hashtags),
  });
  const onDraftRef = useRef(onDraft);
  onDraftRef.current = onDraft;
  const firstDraft = useRef(draftOf({ body, hashtags }));
  useEffect(() => {
    onDraftRef.current(firstDraft.current);
    return () => onDraftRef.current(null);
  }, []);
  const changeBody = (value: string) => {
    setBody(value);
    onDraft(draftOf({ body: value, hashtags }));
  };
  const changeHashtags = (value: string) => {
    setHashtags(value);
    onDraft(draftOf({ body, hashtags: value }));
  };
  const tags = parseHashtags(hashtags);
  const changed = body.trim() !== content.body || tags.join(" ") !== content.hashtags.join(" ");
  const blank = body.trim() === "";
  return (
    <form
      aria-label={`Editar el texto de ${tabName(content)}`}
      className="space-y-3"
      onSubmit={(event) => {
        event.preventDefault();
        save.mutate(
          {
            platform,
            language: content.language,
            edit: { body: body.trim(), hashtags: tags },
          },
          { onSuccess: onClose },
        );
      }}
    >
      <Field label="Texto">
        <Textarea
          value={body}
          onChange={(event) => changeBody(event.target.value)}
          rows={8}
          aria-describedby={`${ids}-counter`}
          aria-invalid={blank}
        />
      </Field>
      <Field label="Hashtags">
        <Input
          value={hashtags}
          onChange={(event) => changeHashtags(event.target.value)}
          placeholder="#bastidores #producto"
        />
      </Field>
      <HashtagSuggestions
        platform={platform}
        body={body}
        hashtags={hashtags}
        onAdd={(tag) => changeHashtags(`${hashtags.trim()} ${tag}`.trim())}
      />
      {other !== undefined && other.body.trim() !== "" && (
        <div className="space-y-1">
          <Button
            variant="secondary"
            size="sm"
            onClick={() => {
              setBody(other.body);
              setHashtags(other.hashtags.join(" "));
              onDraft(draftOf({ body: other.body, hashtags: other.hashtags.join(" ") }));
            }}
          >
            Usar este mismo texto en el otro idioma
          </Button>
          <p className="text-xs text-fg-subtle">
            Trae aquí el texto y los hashtags de {tabName(other)} (por ejemplo, un texto con los dos
            idiomas). Queda como borrador editado y sin aprobar hasta que lo guardes y lo apruebes.
          </p>
        </div>
      )}
      <PostCounter platform={platform} body={body} hashtags={tags} id={`${ids}-counter`} />
      <XLinkNote platform={platform} text={body} />
      {blank && (
        <p className="text-xs font-medium text-danger-700">El texto no puede quedar vacío.</p>
      )}
      <div className="flex gap-2">
        <Button type="submit" size="sm" loading={save.isPending} disabled={!changed || blank}>
          {save.isPending ? "Guardando…" : "Guardar"}
        </Button>
        <Button variant="secondary" size="sm" disabled={save.isPending} onClick={onClose}>
          Cancelar
        </Button>
      </div>
      {save.error && <ErrorAlert error={save.error} />}
    </form>
  );
}

/**
 * «Rehacer este texto»: la IA rehace solo este texto (red e idioma), con una indicación opcional de
 * qué cambiar (guía de forma y tono, nunca de hechos). Si estaba aprobado o editado a mano, primero
 * pide confirmar: uno aprobado pierde la aprobación (y se descartan sus publicaciones que no
 * salieron) y uno editado pierde tu versión. Los demás textos no se tocan.
 */
function RedoBox({
  postId,
  content,
  blocked,
  onClose,
}: {
  postId: string;
  content: PostContentView;
  /** Por qué no se puede rehacer ahora (la IA redactando, una publicación en curso…). */
  blocked: string | null;
  onClose: () => void;
}) {
  const ids = useId();
  const [guidance, setGuidance] = useState("");
  const [confirming, setConfirming] = useState(false);
  const draft = useRequestPostDraft(postId);
  const approval = usePostApproval(postId);
  const approved = content.status === "approved";
  const reviewed = approved || content.status === "edited";
  const pending = draft.isPending || approval.isPending;
  const redo = async () => {
    try {
      // Uno aprobado suelta primero la aprobación (y sus publicaciones que no salieron).
      if (approved) {
        await approval.mutateAsync({
          platform: content.platform,
          language: content.language,
          approve: false,
        });
      }
      await draft.mutateAsync({
        platforms: [content.platform],
        language: content.language,
        ...(guidance.trim() === "" ? {} : { guidance: guidance.trim() }),
        ...(reviewed ? { replaceEdits: true } : {}),
      });
      onClose();
    } catch {
      // El error queda en `draft.error` o `approval.error`.
    }
  };
  return (
    <div className="space-y-2 rounded-lg border border-line bg-surface p-3">
      <Field
        label="¿Qué cambiar? (opcional)"
        hint="Por ejemplo «más corto», «sin hashtags» o «más cercano». Es una guía de forma y tono: los datos siguen saliendo del perfil de la marca y del brief."
      >
        <Textarea
          rows={2}
          maxLength={CONTENT_RUN_GUIDANCE_MAX}
          value={guidance}
          onChange={(event) => setGuidance(event.target.value)}
          aria-describedby={`${ids}-left`}
        />
      </Field>
      <p id={`${ids}-left`} className="text-xs text-fg-subtle tabular-nums">
        {guidance.length} / {CONTENT_RUN_GUIDANCE_MAX} caracteres
      </p>
      {confirming ? (
        <div
          role="alert"
          className="rounded-lg border border-warning-200 bg-warning-50 p-3 text-sm"
        >
          <p className="font-medium text-warning-800">
            {approved
              ? `${tabName(content)} está aprobado: al rehacerlo pierde la aprobación y se descartan sus publicaciones que no salieron.`
              : `Editaste ${tabName(content)} a mano: al rehacerlo se reemplaza tu versión.`}
          </p>
          <div className="mt-2 flex flex-wrap gap-2">
            <Button size="sm" loading={pending} onClick={() => void redo()}>
              Sí, rehacerlo
            </Button>
            <Button variant="ghost" size="sm" onClick={() => setConfirming(false)}>
              Cancelar
            </Button>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap gap-2">
          <Button
            size="sm"
            loading={pending}
            disabled={blocked !== null}
            title={blocked ?? undefined}
            onClick={() => (reviewed ? setConfirming(true) : void redo())}
          >
            Rehacer con IA
          </Button>
          <Button variant="secondary" size="sm" disabled={pending} onClick={onClose}>
            Cancelar
          </Button>
        </div>
      )}
      {blocked !== null && <p className="text-xs text-warning-800">{blocked}</p>}
      {approval.error && <ErrorAlert error={approval.error} />}
      {draft.error && <ErrorAlert error={draft.error} />}
    </div>
  );
}

/** Una pestaña: el texto de una red e idioma con su conteo, vista previa, revisión y aprobación. */
function TextTab({
  postId,
  post,
  content,
  media,
  publications,
  lockReason,
  other,
}: {
  postId: string;
  /**
   * Sus redes (`platforms`): el texto de una red quitada no se aprueba (F9-T21); la marca del
   * enlace en X (`xLinkAllowed`, F9-T16); y, para la vista previa, su tipo y su marca (F9.5-T07).
   */
  post: PostTextsPost;
  content: PostContentView;
  /** El texto de la misma red en el otro idioma (para copiarlo al editar). */
  other?: PostContentView | undefined;
  media: readonly PostMediaItem[];
  publications: readonly PublicationView[];
  lockReason: string | null;
}) {
  const [editing, setEditing] = useState(false);
  const [redoing, setRedoing] = useState(false);
  // La vista previa sigue al borrador mientras se edita (F9.5-T07).
  const [draft, setDraft] = useState<PreviewText | null>(null);
  const accountName = useAccountName(post.brokerId, content.platform);
  const approval = usePostApproval(postId);
  const { platform } = content;
  const editBlocked = lockReason ?? editBlockedReason(content, publications);
  const approved = content.status === "approved";
  const approveBlocked =
    lockReason ??
    // F9-T21: el texto de una red que se le quitó al post no se aprueba.
    (!postPublishesOn(post, platform)
      ? `${PLATFORM_TEXT[platform]} ya no está entre las redes del post: agrégala con «Editar el post» para aprobar este texto.`
      : needsXLinkMark(post, content)
        ? "Lleva un enlace y el post no lo permite en X: marca «Permitir un enlace en X» o quita el enlace."
        : hasContentErrors(content.checks)
          ? "La revisión tiene errores: corrígelos para poder aprobar."
          : null);
  const unapproveBlocked = lockReason ?? unapproveBlockedReason(content, publications);
  const blocked = approved ? unapproveBlocked : approveBlocked;
  // Rehacer reemplaza el texto: uno aprobado primero suelta la aprobación (y descarta sus
  // publicaciones que no salieron), así que lo frena lo mismo que quitarla; otro, lo que frena editarlo.
  const redoBlocked = approved ? unapproveBlocked : editBlocked;
  // Por qué no se edita o no se aprueba, a la vista y en tono de aviso (F9.5-T15), sin repetir.
  const notices = [
    ...new Set([
      editBlocked,
      blocked,
      // Solo si este texto va a salir (aprobado): uno sin aprobar no se publica y no necesita sus tarjetas.
      post.kind === "text" || !approved ? null : cardLanguageNotice(media, content.language),
    ]),
  ].filter((notice): notice is string => notice !== null);
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-fg-subtle">
          Texto: {CONTENT_STATUS_TEXT[content.status]}
          {content.status === "edited" ? "" : ` · ${content.promptVersion}`}
        </p>
        <div className="flex flex-wrap gap-2">
          {!editing && (
            <Button
              variant="secondary"
              size="sm"
              disabled={editBlocked !== null}
              title={editBlocked ?? undefined}
              onClick={() => setEditing(true)}
            >
              Editar
            </Button>
          )}
          {!editing && !redoing && (
            <Button
              variant="secondary"
              size="sm"
              disabled={redoBlocked !== null}
              title={redoBlocked ?? undefined}
              onClick={() => setRedoing(true)}
            >
              Rehacer este texto
            </Button>
          )}
          <Button
            variant={approved ? "secondary" : "primary"}
            size="sm"
            disabled={approval.isPending || blocked !== null || editing}
            title={blocked ?? undefined}
            onClick={() =>
              approval.mutate({ platform, language: content.language, approve: !approved })
            }
          >
            {approved ? "Quitar la aprobación" : "Aprobar"}
          </Button>
        </div>
      </div>
      {redoing && !editing && (
        <RedoBox
          postId={postId}
          content={content}
          blocked={redoBlocked}
          onClose={() => setRedoing(false)}
        />
      )}
      {!editing &&
        notices.map((notice) => (
          <Alert key={notice} tone="warning">
            {notice}
          </Alert>
        ))}
      {editing ? (
        <Editor
          postId={postId}
          content={content}
          other={other}
          onClose={() => setEditing(false)}
          onDraft={setDraft}
        />
      ) : (
        <>
          <PostCounter platform={platform} body={content.body} hashtags={content.hashtags} />
          <XLinkNote platform={platform} text={content.body} />
        </>
      )}
      <PostPreview
        label={`Vista previa de ${tabName(content)}`}
        platform={platform}
        kind={post.kind}
        media={media}
        language={content.language}
        text={draft ?? content}
        accountName={accountName}
        draft={draftDiffers(draft, content)}
      />
      <Checks content={content} />
      {approval.error && <ErrorAlert error={approval.error} />}
    </div>
  );
}

/**
 * Por qué una pestaña tiene «!» o está pendiente, a la vista y no solo al pasar el cursor
 * (F9.5-T21): una línea por motivo, con el nombre de la pestaña.
 */
function TextProblems({ contents }: { contents: readonly ContentView[] }) {
  const rows = contents.flatMap((content) =>
    content.checks
      .filter((check) => check.severity === "error" || check.code === "MEDIA_REQUIREMENT")
      .map((check) => ({
        key: `${content.platform}:${content.language}:${check.code}:${check.message}`,
        error: check.severity === "error",
        text: `${tabName(content)}: ${check.message}`,
      })),
  );
  if (rows.length === 0) return null;
  return (
    <ul aria-label="Qué falta o qué corregir" className="mt-2 space-y-1 text-sm">
      {rows.map((row) => (
        <li key={row.key} className={row.error ? "text-danger-700" : "text-warning-800"}>
          {row.error ? "Error" : "Pendiente"} · {row.text}
        </li>
      ))}
    </ul>
  );
}

/**
 * Los textos del post: una pestaña por red e idioma (en el orden de la API), con el texto editable,
 * el conteo de la red, la vista previa con la forma de la red, la revisión con su consejo y aprobar o quitar la
 * aprobación. `lockReason` bloquea todo mientras la IA redacta o si el post está archivado.
 */
export function PostTexts({
  postId,
  post,
  contents,
  media,
  publications,
  lockReason,
}: {
  postId: string;
  post: PostTextsPost;
  contents: readonly ContentView[];
  media: readonly PostMediaItem[];
  publications: readonly PublicationView[];
  lockReason: string | null;
}) {
  const ids = useId();
  const [selected, setSelected] = useState<string | null>(null);
  const all = postContents(contents);
  if (all.length === 0) {
    return <p className="text-sm text-fg-muted">Todavía no hay textos: pídelos a la IA.</p>;
  }
  // F9.6: los textos de las redes que se le quitaron al post van aparte, plegados.
  const texts = all.filter((content) => postPublishesOn(post, content.platform));
  const removed = all.filter((content) => !postPublishesOn(post, content.platform));
  const current =
    texts.find((content) => `${content.platform}:${content.language}` === selected) ?? texts[0];
  if (current === undefined) {
    return (
      <div className="space-y-3">
        <p className="text-sm text-fg-muted">
          Ninguna red del post tiene texto todavía: pídelos a la IA.
        </p>
        <RemovedTexts texts={removed} />
      </div>
    );
  }
  const keyOf = (content: ContentView) => `${content.platform}:${content.language}`;
  return (
    <div>
      <div
        role="tablist"
        aria-label="Textos por red e idioma"
        className="flex flex-wrap gap-1 rounded-lg bg-sand p-1"
      >
        {texts.map((content) => {
          const active = keyOf(content) === keyOf(current);
          const reasons = textTabReasons(content, { all: true });
          const state = textTabState(content);
          return (
            <button
              key={keyOf(content)}
              type="button"
              role="tab"
              id={`${ids}-${keyOf(content)}`}
              aria-selected={active}
              aria-controls={`${ids}-panel`}
              onClick={() => setSelected(keyOf(content))}
              {...(reasons.length > 0 ? { title: reasons.join("\n") } : {})}
              className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-sm transition-colors ${
                active
                  ? "bg-surface font-semibold text-fg shadow-xs ring-1 ring-line"
                  : "font-medium text-fg-muted hover:text-fg"
              }`}
            >
              {tabName(content)}
              {content.status === "approved" && (
                <span aria-hidden="true" className="text-success-600">
                  {" "}
                  ✓
                </span>
              )}
              {state === "error" && (
                <span aria-hidden="true" className="font-bold text-danger-600">
                  {" "}
                  !
                </span>
              )}
              {state === "pending" && <Badge tone="warning">pendiente</Badge>}
            </button>
          );
        })}
      </div>
      <TextProblems contents={texts} />
      <div
        role="tabpanel"
        id={`${ids}-panel`}
        aria-labelledby={`${ids}-${keyOf(current)}`}
        className="mt-3 rounded-lg border border-line bg-canvas p-4"
      >
        <TextTab
          key={current.id}
          postId={postId}
          post={post}
          content={current}
          other={texts.find(
            (content) =>
              content.platform === current.platform && content.language !== current.language,
          )}
          media={media}
          publications={publications}
          lockReason={lockReason}
        />
      </div>
      {removed.length > 0 && (
        <div className="mt-3">
          <RemovedTexts texts={removed} />
        </div>
      )}
    </div>
  );
}

/**
 * Los textos de las redes que se le quitaron al post (F9-T21), plegados: no se aprueban, publican
 * ni programan, pero no se borran y vuelven si la red vuelve al post.
 */
function RemovedTexts({ texts }: { texts: readonly PostContentView[] }) {
  if (texts.length === 0) return null;
  const networks = [...new Set(texts.map((content) => PLATFORM_TEXT[content.platform]))];
  return (
    <details className="rounded-lg border border-line bg-canvas p-3 text-sm">
      <summary className="cursor-pointer font-medium text-fg">
        Redes quitadas ({networks.join(", ")})
      </summary>
      <p className="mt-2 text-xs text-fg-muted">
        Estos textos no se publican ni se programan: la red ya no está entre las del post. No se
        borran: vuelven si agregas la red con «Editar el post».
      </p>
      <ul className="mt-2 space-y-3">
        {texts.map((content) => (
          <li key={`${content.platform}:${content.language}`}>
            <p className="text-xs font-medium text-fg-subtle">
              {tabName(content)} · {CONTENT_STATUS_TEXT[content.status]}
            </p>
            <p className="mt-1 whitespace-pre-wrap text-fg">{content.body}</p>
            {content.hashtags.length > 0 && (
              <p className="mt-1 text-xs text-fg-muted">{content.hashtags.join(" ")}</p>
            )}
          </li>
        ))}
      </ul>
    </details>
  );
}
