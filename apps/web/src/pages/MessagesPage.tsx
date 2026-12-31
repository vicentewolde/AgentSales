import type { IgMessageView } from "@agentsales/api/contracts";
import {
  chileDateOf,
  formatChileTime,
  IG_KIND_TEXT,
  IG_MESSAGE_STATUSES,
  IG_SKIP_TEXT,
  IG_STATUS_TEXT,
} from "@agentsales/core";
import { useState } from "react";
import { useSearchParams } from "react-router";
import { ErrorAlert } from "../components/ErrorAlert.js";
import { Badge } from "../components/ui/Badge.js";
import { Button } from "../components/ui/Button.js";
import { Input } from "../components/ui/Field.js";
import { PageHeader } from "../components/ui/PageHeader.js";
import { useMe } from "../queries/auth.js";
import {
  useInstagramConversation,
  useInstagramConversations,
  useInstagramMessages,
  useReturnConversation,
} from "../queries/instagram.js";
import { useRole } from "../scope/broker-scope.js";
import { useScopedBrokerId } from "./PostsPage.js";

// Mensajes de Instagram (F13-T13, ADR-0049): las conversaciones que pasaron al corredor («Mensajes
// para ti») y el registro del día. Lo que escribió la persona es dato personal: se ve solo al abrir
// una conversación, con el permiso de leads.

const timeOf = (date: Date) => formatChileTime(date).slice(11, 16);

function statusTone(status: IgMessageView["status"]) {
  if (status === "sent") return "success" as const;
  if (status === "failed" || status === "outcome_unknown") return "danger" as const;
  if (status === "simulated" || status === "skipped") return "neutral" as const;
  return "info" as const;
}

function Conversation({ id, onClose }: { id: string; onClose: () => void }) {
  const query = useInstagramConversation(id);
  const back = useReturnConversation();
  const data = query.data;
  return (
    <div className="mt-3 rounded-2xl border border-line-soft bg-canvas p-4">
      {query.error && <ErrorAlert error={query.error} />}
      {data && (
        <ol aria-label="Mensajes de la conversación" className="space-y-2 text-sm">
          {[...data.messages].reverse().map((m) => (
            <li key={m.id}>
              <span className="text-fg-subtle">
                {timeOf(m.createdAt)} {m.direction === "in" ? "←" : "→"} {IG_KIND_TEXT[m.kind]}
              </span>{" "}
              <span className="text-fg">
                {m.direction === "in" ? (m.textIn ?? "(texto borrado)") : (m.textOut ?? "")}
              </span>
            </li>
          ))}
        </ol>
      )}
      <div className="mt-3 flex flex-wrap gap-2">
        {data?.conversation.state === "human" && (
          <Button
            size="sm"
            loading={back.isPending}
            onClick={() => back.mutate(id, { onSuccess: onClose })}
          >
            Volver a automático
          </Button>
        )}
        <Button size="sm" variant="ghost" onClick={onClose}>
          Cerrar
        </Button>
      </div>
      {back.error && <ErrorAlert error={back.error} />}
    </div>
  );
}

export function MessagesPage() {
  const role = useRole();
  const me = useMe();
  const scoped = useScopedBrokerId();
  const brokerId = role === "admin" ? scoped : (me.data?.brokerId ?? undefined);
  const [params, setParams] = useSearchParams();
  const day = params.get("dia");
  const conversations = useInstagramConversations(brokerId);
  const messages = useInstagramMessages(brokerId, day);
  const [open, setOpen] = useState<string | null>(null);
  return (
    <div>
      <PageHeader
        title="Mensajes de Instagram"
        description="Lo que pasó a ti (respóndele desde la app de Instagram) y lo que el sistema respondió o habría respondido."
      />
      {brokerId === undefined ? (
        <p className="text-fg-muted">Elige un corredor arriba para ver sus mensajes.</p>
      ) : (
        <>
          <section aria-labelledby="para-ti" className="rounded-3xl bg-surface p-6 shadow-card">
            <h2 id="para-ti" className="text-xl font-semibold">
              Mensajes para ti
            </h2>
            {conversations.error && <ErrorAlert error={conversations.error} />}
            {conversations.data?.length === 0 && (
              <p className="mt-2 text-sm text-fg-muted">Ninguna conversación espera por ti.</p>
            )}
            <ul className="mt-3 space-y-2">
              {conversations.data?.map((conversation) => (
                <li key={conversation.id} className="rounded-2xl border border-line-soft p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-medium text-fg">
                      {conversation.username === null
                        ? "(sin usuario)"
                        : `@${conversation.username}`}
                    </span>
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => setOpen(open === conversation.id ? null : conversation.id)}
                    >
                      {open === conversation.id ? "Ocultar" : "Ver la conversación"}
                    </Button>
                  </div>
                  {open === conversation.id && (
                    <Conversation id={conversation.id} onClose={() => setOpen(null)} />
                  )}
                </li>
              ))}
            </ul>
          </section>

          <section
            aria-labelledby="registro"
            className="mt-8 rounded-3xl bg-surface p-6 shadow-card"
          >
            <div className="flex flex-wrap items-end justify-between gap-3">
              <h2 id="registro" className="text-xl font-semibold">
                Registro del día
              </h2>
              <label className="flex flex-col gap-1 text-xs font-medium text-fg-muted">
                Día
                <Input
                  type="date"
                  width="auto"
                  value={day ?? chileDateOf(new Date())}
                  onChange={(event) => {
                    const next = new URLSearchParams(params);
                    next.set("dia", event.target.value);
                    setParams(next, { replace: true });
                  }}
                />
              </label>
            </div>
            {messages.error && <ErrorAlert error={messages.error} />}
            {messages.data?.messages.length === 0 && (
              <p className="mt-2 text-sm text-fg-muted">Sin mensajes ese día.</p>
            )}
            <ul aria-label="Registro" className="mt-3 space-y-2 text-sm">
              {[...(messages.data?.messages ?? [])].reverse().map((m) => (
                <li key={m.id} className="flex flex-wrap items-baseline gap-2">
                  <span className="text-fg-subtle">
                    {timeOf(m.createdAt)} {m.direction === "in" ? "←" : "→"}
                  </span>
                  <span className="text-fg">{IG_KIND_TEXT[m.kind]}</span>
                  <Badge tone={statusTone(m.status)}>{IG_STATUS_TEXT[m.status]}</Badge>
                  <span className="text-fg-muted">
                    {m.direction === "out"
                      ? m.textOut
                      : m.skipReason === null
                        ? ""
                        : IG_SKIP_TEXT[m.skipReason]}
                  </span>
                </li>
              ))}
            </ul>
            <p className="mt-3 text-xs text-fg-subtle">
              Estados posibles: {IG_MESSAGE_STATUSES.map((s) => IG_STATUS_TEXT[s]).join(", ")}.
            </p>
          </section>
        </>
      )}
    </div>
  );
}
