import { describe, expect, it } from "vitest";
import { accountIdFromSteam64, decodeItemId, readFirstSnapshot } from "./broadcast";

async function* chunks(...parts: string[]) {
  for (const p of parts) yield p;
}

const row = (tick: number, steam: string, team: number, hero: number, items: string[] = []) =>
  `data: ${JSON.stringify({ tick, steam, team, hero, nw: 1000, items })}\n\n`;

describe("decodeItemId", () => {
  it("lee los 4 primeros bytes en little-endian", () => {
    expect(decodeItemId("0100000000000000")).toBe(1);
    expect(decodeItemId("e0ab3ee600000000")).toBe(0xe63eabe0);
  });
  it("rechaza valores mal formados", () => {
    expect(decodeItemId("zz")).toBeNull();
  });
});

describe("accountIdFromSteam64", () => {
  it("convierte sin perder precisión", () => {
    expect(accountIdFromSteam64("76561198202328134")).toBe(242062406);
  });
  it("devuelve 0 para bots o basura", () => {
    expect(accountIdFromSteam64("0")).toBe(0);
    expect(accountIdFromSteam64("x")).toBe(0);
  });
});

describe("readFirstSnapshot", () => {
  it("devuelve solo el primer tick, sin duplicar jugadores", async () => {
    const a = "76561198202328134";
    const b = "76561199065828037";
    const text =
      row(100, a, 2, 13, ["0100000000000000"]) +
      row(100, b, 3, 19) +
      row(100, a, 2, 13, ["0100000000000000", "0200000000000000"]) +
      row(101, a, 2, 13);
    // Partido en trozos arbitrarios, como llega por la red.
    const snap = await readFirstSnapshot(chunks(text.slice(0, 37), text.slice(37, 150), text.slice(150)));
    expect(snap).not.toBe("not-ready");
    const s = snap as Exclude<typeof snap, "not-ready" | null>;
    expect(s.tick).toBe(100);
    expect(s.players).toHaveLength(2);
    expect(s.players.find((p) => p.heroId === 13)!.itemIds).toEqual([1, 2]);
  });

  it("ignora pings y distingue la retransmisión que aún no arranca", async () => {
    const status = `event: status\ndata: {"message":"Broadcast relay not ready yet"}\n\n`;
    expect(await readFirstSnapshot(chunks(": ping\n\n", status, status))).toBe("not-ready");
  });

  it("un aviso suelto no impide leer datos que llegan después", async () => {
    const status = `event: status\ndata: {"message":"retrying"}\n\n`;
    const snap = await readFirstSnapshot(chunks(status, row(5, "76561198202328134", 2, 13), "event: end\ndata: {}\n\n"));
    expect(snap).toMatchObject({ tick: 5 });
  });

  it("propaga los errores del servidor", async () => {
    await expect(
      readFirstSnapshot(chunks(`event: error\ndata: {"status":400,"error":"Invalid query"}\n\n`)),
    ).rejects.toThrow("Invalid query");
  });

  it("devuelve null si termina sin datos", async () => {
    expect(await readFirstSnapshot(chunks("event: end\ndata: {}\n\n"))).toBeNull();
  });
});

import { gameTimeAt, readFirstData } from "./broadcast";

describe("reloj de partida", () => {
  it("lee el primer mensaje de datos saltando avisos de estado", async () => {
    async function* parts() {
      yield "event: status\ndata: {\"message\":\"retrying\"}\n\n";
      yield "data: {\"start\":53.9";
      yield "53125,\"paused\":0}\n\n";
    }
    expect(await readFirstData(parts())).toEqual({ start: 53.953125, paused: 0 });
  });

  it("convierte tick en segundos de partida (medido: tick 28828, inicio 53,95 s → 6:36)", () => {
    expect(Math.round(gameTimeAt(28828, 53.953125))).toBe(396);
    expect(gameTimeAt(100, 53.9)).toBe(0);
  });
});
