// Lee el estado de una partida real en retransmisión: `pnpm smoke`.
import { expect, it } from "vitest";
import { getHeroes, getItems } from "../src/api/client";
import { fetchSnapshot, findStreamingMatch, listLiveMatches } from "../src/live/broadcast";

it("lee plantel e ítems de una partida en vivo", async () => {
  const [heroes, items, live] = await Promise.all([getHeroes(), getItems(), listLiveMatches()]);
  expect(live.length).toBeGreaterThan(0);

  const t0 = Date.now();
  const found = await findStreamingMatch(live, live.length);
  console.log(`retransmisión activa tras ${Date.now() - t0} ms: ${found?.ref.matchId}`);
  expect(found).not.toBeNull();

  const t1 = Date.now();
  const again = await fetchSnapshot({ broadcastUrl: found!.ref.broadcastUrl });
  console.log(
    `segunda instantánea en ${Date.now() - t1} ms; tick ${found!.snapshot.tick} -> ${again.tick}`,
  );
  expect(again.tick).toBeGreaterThanOrEqual(found!.snapshot.tick);

  let known = 0;
  let total = 0;
  for (const p of again.players) {
    const names = p.itemIds.map((id) => items.get(id)?.name);
    total += names.length;
    known += names.filter(Boolean).length;
    console.log(
      `  eq ${p.team}  ${(heroes.find((h) => h.id === p.heroId)?.name ?? `#${p.heroId}`).padEnd(14)} ${String(p.netWorth).padStart(6)} almas  ${names.filter(Boolean).join(", ")}`,
    );
  }
  console.log(`ítems reconocidos en el catálogo: ${known}/${total}`);
  expect(again.players.length).toBeGreaterThanOrEqual(2);
  expect(new Set(again.players.map((p) => p.team)).size).toBe(2);
  expect(known).toBeGreaterThan(0);
});
