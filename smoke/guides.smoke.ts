// Prueba contra la API real: build con más victorias y orden de habilidades.
import { expect, it } from "vitest";
import { getAbilities, getAbilityOrders, getBuild, getBuildStats, getHeroBase, getItems } from "../src/api/client";
import { baseWr, maxPriority, rankByWinrate } from "../src/engine/recommend";

const VIOLET = 86;

it("encuentra la build con más victorias y sus ítems", async () => {
  const [base, items, stats] = await Promise.all([getHeroBase(), getItems(), getBuildStats(VIOLET)]);
  const [best] = rankByWinrate(stats, baseWr(base, VIOLET));
  expect(best).toBeDefined();
  const build = await getBuild(VIOLET, best!.buildId);
  const ids = build.categories.flatMap((c) => c.itemIds);
  const known = ids.filter((id) => items.has(id));
  console.log(`${build.name}: ${(100 * best!.wins / best!.matches).toFixed(1)}% en ${best!.matches} partidas, ` +
    `${known.length}/${ids.length} ítems reconocidos, categorías: ${build.categories.map((c) => c.name).join(" | ")}`);
  expect(known.length).toBeGreaterThan(ids.length * 0.9);
});

it("encuentra el orden de habilidades más usado", async () => {
  const [abilities, orders] = await Promise.all([getAbilities(), getAbilityOrders(VIOLET)]);
  const best = [...orders].sort((a, b) => b.matches - a.matches)[0];
  expect(best).toBeDefined();
  const names = maxPriority(best!.abilities).map((id) => abilities.get(id)?.name);
  console.log(`${names.join(" > ")}: ${(100 * best!.wins / best!.matches).toFixed(1)}% en ${best!.matches} partidas (${orders.length} órdenes)`);
  expect(names).toHaveLength(4);
  expect(names.every(Boolean)).toBe(true);
});
