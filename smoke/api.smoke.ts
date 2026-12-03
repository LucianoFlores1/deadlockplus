// Prueba de humo contra la API real: `pnpm smoke`.
import { expect, it } from "vitest";
import { getCounters, getHeroBase, getHeroes, getItemStats, getItems } from "../src/api/client";
import {
  matchup,
  popularBuild,
  recommendCounterItems,
  suggestPicks,
} from "../src/engine/recommend";

it("recomienda con datos reales", async () => {
  const [heroes, items, base, counters] = await Promise.all([
    getHeroes(),
    getItems(),
    getHeroBase(),
    getCounters(),
  ]);
  expect(heroes.length).toBeGreaterThan(30);
  expect(items.size).toBeGreaterThan(100);

  const name = (id: number) => heroes.find((h) => h.id === id)?.name ?? `#${id}`;
  const id = (n: string) => heroes.find((h) => h.name === n)!.id;
  const me = id("Infernus");
  const enemies = ["Haze", "Abrams", "Seven", "Kelvin", "Lash", "Vindicta"].map(id);

  console.log("\nMatchups de Infernus:");
  for (const e of enemies) {
    const m = matchup(me, e, base, counters);
    console.log(
      `  vs ${name(e).padEnd(10)} wr ${(m.winrate * 100).toFixed(1)}%  delta ${(m.delta * 100).toFixed(1)}  (${m.matches} partidas)`,
    );
  }

  const picks = suggestPicks(heroes.map((h) => h.id), enemies, base, counters).slice(0, 5);
  console.log("\nMejores picks contra esa composición:");
  for (const p of picks) {
    console.log(
      `  ${name(p.heroId).padEnd(14)} esperado ${(p.expectedWr * 100).toFixed(1)}%  base ${(p.baseWr * 100).toFixed(1)}%`,
    );
  }
  expect(picks.length).toBe(5);

  const t = Date.now();
  const [baseline, ...vs] = await Promise.all([
    getItemStats(me),
    ...enemies.map((e) => getItemStats(me, e)),
  ]);
  console.log(`\n7 consultas de ítems en ${Date.now() - t} ms`);
  const heroMatches = base.get(me)!.matches;
  const recs = recommendCounterItems(
    baseline!,
    enemies.map((enemyId, i) => ({ enemyId, rows: vs[i]! })),
    heroMatches,
  );
  console.log("Ítems situacionales:");
  for (const r of recs.slice(0, 8)) {
    const it = items.get(r.itemId);
    console.log(
      `  ${(it?.name ?? r.itemId).toString().padEnd(24)} +${(r.lift * 100).toFixed(2)} pts  pick ${(r.pickRate * 100).toFixed(0)}%  mejor vs ${r.bestAgainst ? name(r.bestAgainst.enemyId) : "-"}`,
    );
  }
  expect(recs.length).toBeGreaterThan(5);
  const known = recs.filter((r) => items.has(r.itemId)).length;
  console.log(`  (${known}/${recs.length} ítems con ficha en el catálogo)`);

  const build = popularBuild(baseline!.filter((r) => items.has(r.itemId)), heroMatches);
  for (const phase of ["early", "mid", "late"] as const) {
    console.log(`${phase}: ${build[phase].map((i) => items.get(i.itemId)?.name).join(", ")}`);
  }
  expect(build.early.length).toBeGreaterThan(0);
});
