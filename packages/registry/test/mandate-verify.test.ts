import { generateKeyPairSync } from "node:crypto";
import { describe, expect, it } from "vitest";
import { applyAction, newNegotiation } from "../src/negotiation/engine.js";
import {
  type BuyerMandate,
  PrincipalRegistry,
  type SellerMandate,
  signMandate,
} from "../src/negotiation/mandate.js";
import { leafHash, merkleProof, merkleRoot, verifyMerkleProof } from "../src/passport/merkle.js";

const pair = generateKeyPairSync("ed25519");
const privatePem = pair.privateKey.export({ type: "pkcs8", format: "pem" }).toString();
const publicDer = pair.publicKey.export({ type: "spki", format: "der" }).toString("base64");
const registry = new PrincipalRegistry([{ id: "broker", publicKey: publicDer }]);
const now = new Date("2026-11-03T12:00:00Z");

const seller: SellerMandate = {
  id: "s",
  kind: "seller",
  principal: "broker",
  listing_id: "demo-1",
  currency: "UF",
  max_rounds: 4,
  allowed_conditions: [],
  issued_at: "2026-11-03T00:00:00Z",
  expires_at: "2026-12-03T00:00:00Z",
  salt: "0".repeat(32),
  asking: 5250,
  floor: 4900,
  closing_days: { min: 30, max: 90 },
};

describe("PrincipalRegistry.verify", () => {
  it("acepta un mandato firmado, vigente", () => {
    expect(registry.verify(signMandate(seller, privatePem), now)).toEqual({ ok: true });
  });

  it("rechaza uno vencido", () => {
    const late = new Date("2027-01-01T00:00:00Z");
    expect(registry.verify(signMandate(seller, privatePem), late)).toMatchObject({ ok: false });
  });

  it("rechaza uno con la fecha de vencimiento ilegible (no vence nunca si no)", () => {
    const bad = { ...seller, expires_at: "no-es-fecha" };
    const r = registry.verify(signMandate(bad, privatePem), now);
    expect(r).toMatchObject({ ok: false });
  });

  it("rechaza uno con la fecha de emisión ilegible", () => {
    const bad = { ...seller, issued_at: "basura" };
    expect(registry.verify(signMandate(bad, privatePem), now)).toMatchObject({ ok: false });
  });

  it("rechaza si cambian el contenido después de firmar", () => {
    const signed = signMandate(seller, privatePem);
    const tampered = { ...signed, mandate: { ...signed.mandate, floor: 1 } };
    expect(registry.verify(tampered, now)).toMatchObject({ ok: false });
  });

  it("rechaza un firmante desconocido", () => {
    const other = { ...seller, principal: "intruso" };
    expect(registry.verify(signMandate(other, privatePem), now)).toMatchObject({ ok: false });
  });
});

describe("el motor con una fecha de vencimiento ilegible", () => {
  it("rechaza toda acción", () => {
    const buyer: BuyerMandate = {
      ...seller,
      id: "b",
      kind: "buyer",
      principal: "camila",
      agent_id: "agent",
      target: 4700,
      max: 5100,
      closing_days: { min: 20, max: 80 },
      expires_at: "basura",
    } as unknown as BuyerMandate;
    const mandates = { buyer, seller };
    const state = newNegotiation("n1", mandates, now);
    const r = applyAction(
      state,
      mandates,
      "buyer",
      {
        type: "offer",
        price: 4800,
        closing_days: 45,
        conditions: [],
        rationale: "A fair offer for the condition of the flat.",
      },
      now,
    );
    expect(r).toMatchObject({ ok: false, code: "MANDATE_EXPIRED" });
  });
});

describe("merkle", () => {
  const leaves = ["a", "b", "c"].map(leafHash);

  it("la raíz cambia si cambia cualquier hoja", () => {
    expect(merkleRoot(leaves)).not.toBe(
      merkleRoot([leaves[0] as string, leaves[1] as string, leafHash("x")]),
    );
  });

  it("una prueba sale de cada hoja y se recorre hasta la raíz", () => {
    for (let i = 0; i < leaves.length; i++)
      expect(merkleProof(leaves, i).length).toBeGreaterThan(0);
  });

  it("una hoja impar no se duplica: [a,b,c] y [a,b,c,c] tienen raíces distintas", () => {
    const dup = [...leaves, leaves[2] as string];
    expect(merkleRoot(dup)).not.toBe(merkleRoot(leaves));
  });

  it("cada prueba verifica contra la raíz, con 1 a 9 hojas", () => {
    for (let n = 1; n <= 9; n++) {
      const ls = Array.from({ length: n }, (_, i) => leafHash(`hoja-${i}`));
      const root = merkleRoot(ls);
      for (let i = 0; i < n; i++)
        expect(verifyMerkleProof(ls[i] as string, merkleProof(ls, i), root)).toBe(true);
      expect(verifyMerkleProof(leafHash("ajena"), merkleProof(ls, 0), root)).toBe(false);
    }
  });
});
