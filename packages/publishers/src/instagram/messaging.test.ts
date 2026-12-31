import { HttpResponse, http } from "msw";
import { describe, expect, it } from "vitest";
import { usePlatformServer } from "../../test/msw-server.js";
import { createInstagramAuth } from "./auth.js";
import { createInstagramMessaging } from "./messaging.js";
import { parseInstagramWebhook } from "./webhook.js";

// F13-T10 (spec F13 §7.4.1): la mensajería de Instagram con msw; nada llega a Meta.

const BASE = "https://graph.instagram.com/v25.0";
const TOKEN = "IGAA-token-secreto-123";
const IG_USER = "17841400000000001";

const { server, requests } = usePlatformServer();
const messaging = createInstagramMessaging();

describe("createInstagramMessaging", () => {
  it("la respuesta privada va como JSON al comentario, con el token en la cabecera", async () => {
    server.use(
      http.post(`${BASE}/${IG_USER}/messages`, () =>
        HttpResponse.json({ recipient_id: "igsid-1", message_id: "mid-1" }),
      ),
    );
    await expect(messaging.privateReply(TOKEN, IG_USER, "c-1", "Hola {enlace}")).resolves.toEqual({
      messageId: "mid-1",
      recipientId: "igsid-1",
    });
    expect(requests[0]?.json).toEqual({
      recipient: { comment_id: "c-1" },
      message: { text: "Hola {enlace}" },
    });
    expect(requests[0]?.authorization).toBe(`Bearer ${TOKEN}`);
    expect(requests[0]?.url.toString()).not.toContain(TOKEN);
  });

  it("un mensaje va a la persona por su IGSID", async () => {
    server.use(
      http.post(`${BASE}/${IG_USER}/messages`, () => HttpResponse.json({ message_id: "mid-2" })),
    );
    await expect(messaging.sendMessage(TOKEN, IG_USER, "igsid-1", "UF 5.800")).resolves.toEqual({
      messageId: "mid-2",
    });
    expect(requests[0]?.json).toEqual({
      recipient: { id: "igsid-1" },
      message: { text: "UF 5.800" },
    });
  });

  it("un error de Meta es un AppError sin el texto ni el token", async () => {
    server.use(
      http.post(`${BASE}/${IG_USER}/messages`, () =>
        HttpResponse.json({ error: { code: 10, message: "texto secreto" } }, { status: 403 }),
      ),
    );
    const error = await messaging.sendMessage(TOKEN, IG_USER, "x", "texto secreto").catch((e) => e);
    expect(error.code).toBe("IG_PERMISSION_DENIED");
    expect(JSON.stringify(error)).not.toContain("texto secreto");
  });

  it("lee comentarios, conversaciones y mensajes para la consulta de respaldo", async () => {
    server.use(
      http.get(`${BASE}/media-1/comments`, () =>
        HttpResponse.json({
          data: [
            {
              id: "c-1",
              text: "CASA",
              timestamp: "2027-01-05T10:00:00+0000",
              from: { id: "igsid-1", username: "persona" },
            },
            { id: "c-2", text: "sin autor", timestamp: "2027-01-05T10:01:00+0000" },
          ],
        }),
      ),
      http.get(`${BASE}/me/conversations`, () =>
        HttpResponse.json({ data: [{ id: "conv-1", updated_time: "2027-01-05T10:02:00+0000" }] }),
      ),
      http.get(`${BASE}/conv-1`, () =>
        HttpResponse.json({
          messages: { data: [{ id: "m-1", created_time: "2027-01-05T10:02:00+0000" }] },
          id: "conv-1",
        }),
      ),
      http.get(`${BASE}/m-1`, () =>
        HttpResponse.json({
          id: "m-1",
          created_time: "2027-01-05T10:02:00+0000",
          from: { id: "igsid-1" },
          to: { data: [{ id: IG_USER }] },
          message: "¿precio?",
        }),
      ),
      http.get(`${BASE}/${IG_USER}/media`, () =>
        HttpResponse.json({ data: [{ id: "media-1", timestamp: "2027-01-04T10:00:00+0000" }] }),
      ),
    );
    const comments = await messaging.listComments(TOKEN, "media-1");
    expect(comments.map((c) => [c.id, c.fromId, c.fromUsername])).toEqual([
      ["c-1", "igsid-1", "persona"],
      ["c-2", null, null],
    ]);
    expect(await messaging.listConversations(TOKEN)).toEqual([
      { id: "conv-1", updatedAt: new Date("2027-01-05T10:02:00Z") },
    ]);
    expect(await messaging.conversationMessages(TOKEN, "conv-1")).toEqual([
      { id: "m-1", createdAt: new Date("2027-01-05T10:02:00Z") },
    ]);
    expect(await messaging.message(TOKEN, "m-1")).toMatchObject({
      fromId: "igsid-1",
      toId: IG_USER,
      text: "¿precio?",
    });
    expect(await messaging.recentMedia(TOKEN, IG_USER)).toEqual([
      { id: "media-1", createdAt: new Date("2027-01-04T10:00:00Z") },
    ]);
    const conversations = requests.find((r) => r.url.pathname.endsWith("/me/conversations"));
    expect(conversations?.url.searchParams.get("platform")).toBe("instagram");
  });

  it("suscribe la cuenta a comentarios y mensajes", async () => {
    server.use(
      http.post(`${BASE}/${IG_USER}/subscribed_apps`, () => HttpResponse.json({ success: true })),
    );
    await messaging.subscribeAccount(TOKEN, IG_USER, ["comments", "messages"]);
    expect(requests[0]?.url.searchParams.get("subscribed_fields")).toBe("comments,messages");
  });
});

describe("authorizeUrl con respuestas (D7)", () => {
  it("pide los dos permisos nuevos solo con replies", () => {
    const auth = createInstagramAuth({
      appId: "app",
      appSecret: "secreto",
      redirectUri: "https://x.test/cb",
    });
    const plain = new URL(auth.authorizeUrl("s")).searchParams.get("scope");
    const replies = new URL(auth.authorizeUrl("s", { replies: true })).searchParams.get("scope");
    expect(plain).not.toContain("manage_messages");
    expect(replies).toContain("instagram_business_manage_comments");
    expect(replies).toContain("instagram_business_manage_messages");
  });
});

describe("parseInstagramWebhook", () => {
  const now = new Date("2027-01-05T12:00:00Z");
  it("lee un comentario plano y dentro de changes[]", () => {
    const value = {
      id: "c-1",
      text: "CASA",
      from: { id: "igsid-1", username: "persona" },
      media: { id: "media-1", media_product_type: "REELS" },
    };
    const flat = parseInstagramWebhook(
      { object: "instagram", entry: [{ id: IG_USER, time: 1767614400, field: "comments", value }] },
      now,
    );
    const nested = parseInstagramWebhook(
      {
        object: "instagram",
        entry: [{ id: IG_USER, time: 1767614400, changes: [{ field: "comments", value }] }],
      },
      now,
    );
    expect(flat).toEqual(nested);
    expect(flat[0]).toMatchObject({
      kind: "comment",
      accountExternalId: IG_USER,
      commentId: "c-1",
      fromId: "igsid-1",
      mediaId: "media-1",
    });
  });

  it("lee mensajes y ecos, y descarta lo demás", () => {
    const events = parseInstagramWebhook(
      {
        object: "instagram",
        entry: [
          {
            id: IG_USER,
            time: 1,
            messaging: [
              {
                sender: { id: "igsid-1" },
                recipient: { id: IG_USER },
                timestamp: 1767614400000,
                message: { mid: "mid-1", text: "precio?" },
              },
              {
                sender: { id: IG_USER },
                recipient: { id: "igsid-1" },
                timestamp: 1767614400000,
                message: { mid: "mid-2", text: "hola", is_echo: true },
              },
              { sender: { id: "igsid-1" }, recipient: { id: IG_USER }, read: { mid: "mid-1" } },
            ],
          },
        ],
      },
      now,
    );
    expect(events).toEqual([
      expect.objectContaining({ kind: "dm", mid: "mid-1", personId: "igsid-1", isEcho: false }),
      expect.objectContaining({ kind: "dm", mid: "mid-2", personId: "igsid-1", isEcho: true }),
    ]);
  });

  it("un cuerpo que no es de Instagram no da eventos", () => {
    expect(parseInstagramWebhook({ object: "page", entry: [] }, now)).toEqual([]);
    expect(parseInstagramWebhook("basura", now)).toEqual([]);
  });
});
