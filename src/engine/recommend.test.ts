import { describe, expect, it } from "vitest";
import {
  counterKey,
  matchup,
  popularBuild,
  recommendCounterItems,
  shrunkWr,
  suggestPicks,
  type CounterTable,
  type HeroBase,
  type ItemRow,
} from "./recommend";

const wl = (wr: number, matches: number) => ({ wins: Math.round(wr * matches), matches });
const item = (itemId: number, wr: number, matches: number, buy = 600): ItemRow => ({
  itemId,
  ...wl(wr, matches),
  avgBuyTimeS: buy,
});

describe("shrunkWr", () => {
  it("devuelve el prior sin datos y converge al dato con muchos", () => {
    expect(shrunkWr(undefined, 0.5, 300)).toBe(0.5);
    expect(shrunkWr(wl(1, 3), 0.5, 300)).toBeLessThan(0.52);
    expect(shrunkWr(wl(0.6, 1_000_000), 0.5, 300)).toBeCloseTo(0.6, 3);
  });
});

describe("matchup", () => {
  const base: HeroBase = new Map([
    [1, wl(0.55, 100_000)],
    [2, wl(0.5, 100_000)],
    [3, wl(0.45, 100_000)],
  ]);

  it("no premia a un héroe fuerte por ganar lo esperado", () => {
    const counters: CounterTable = new Map([[counterKey(1, 2), wl(0.55, 50_000)]]);
    expect(matchup(1, 2, base, counters).delta).toBeCloseTo(0, 2);
  });

  it("detecta un counter real y uno desfavorable", () => {
    const counters: CounterTable = new Map([
      [counterKey(2, 1), wl(0.5, 50_000)], // esperado 0.45 contra un héroe de 55 %
      [counterKey(2, 3), wl(0.5, 50_000)], // esperado 0.55 contra uno de 45 %
    ]);
    expect(matchup(2, 1, base, counters).delta).toBeGreaterThan(0.04);
    expect(matchup(2, 3, base, counters).delta).toBeLessThan(-0.04);
  });

  it("sin datos del cruce, delta 0", () => {
    expect(matchup(2, 1, base, new Map()).delta).toBe(0);
  });
});

describe("suggestPicks", () => {
  it("ordena por winrate esperado y excluye héroes ya elegidos", () => {
    const base: HeroBase = new Map([
      [1, wl(0.5, 100_000)],
      [2, wl(0.5, 100_000)],
      [3, wl(0.5, 100_000)],
    ]);
    const counters: CounterTable = new Map([
      [counterKey(2, 1), wl(0.56, 50_000)],
      [counterKey(3, 1), wl(0.47, 50_000)],
    ]);
    const res = suggestPicks([1, 2, 3], [1], base, counters);
    expect(res.map((r) => r.heroId)).toEqual([2, 3]);
    expect(res[0]!.counterEdge).toBeGreaterThan(0.05);
  });
});

describe("recommendCounterItems", () => {
  // Contra el enemigo 9 todo rinde 4 puntos menos; solo el ítem 100 aguanta.
  const baseline = [item(100, 0.5, 20_000), item(200, 0.5, 20_000), item(300, 0.5, 100)];
  const against = [
    { enemyId: 9, rows: [item(100, 0.52, 5_000), item(200, 0.4, 5_000), item(300, 0.9, 20)] },
  ];

  it("destaca el ítem que rinde por encima del desplazamiento del matchup", () => {
    const res = recommendCounterItems(baseline, against, 40_000);
    expect(res[0]!.itemId).toBe(100);
    expect(res[0]!.lift).toBeGreaterThan(0.03);
    expect(res[0]!.bestAgainst?.enemyId).toBe(9);
    expect(res.find((r) => r.itemId === 200)!.lift).toBeLessThan(0);
  });

  it("descarta ítems de nicho con pocas partidas", () => {
    const res = recommendCounterItems(baseline, against, 40_000);
    expect(res.some((r) => r.itemId === 300)).toBe(false);
  });

  it("devuelve vacío sin datos", () => {
    expect(recommendCounterItems([], against, 40_000)).toEqual([]);
  });
});

describe("popularBuild", () => {
  it("agrupa por fase y ordena por tiempo de compra", () => {
    const rows = [item(1, 0.5, 900, 700), item(2, 0.5, 800, 120), item(3, 0.5, 700, 1500)];
    const b = popularBuild(rows, 1000);
    expect(b.early.map((i) => i.itemId)).toEqual([2]);
    expect(b.mid.map((i) => i.itemId)).toEqual([1]);
    expect(b.late.map((i) => i.itemId)).toEqual([3]);
  });
});

import { damageProfile, maxPriority, rankByWinrate } from "./recommend";

describe("guías", () => {
  it("una build con pocas partidas no gana por suerte a otra muy jugada", () => {
    const lucky = { id: "a", wins: 20, matches: 30 };
    const solid = { id: "b", wins: 5600, matches: 10000 };
    expect(rankByWinrate([lucky, solid], 0.5)[0]!.id).toBe("b");
  });

  it("ordena las habilidades según cuál se termina de subir antes", () => {
    expect(maxPriority([1, 2, 3, 1, 2, 1, 3, 2, 3])).toEqual([1, 2, 3]);
  });

  it("reparte el daño enemigo según la inversión, pesando a quien más daño hace", () => {
    const p = damageProfile([
      { heroDamage: 9000, weaponSouls: 6000, spiritSouls: 0 },
      { heroDamage: 1000, weaponSouls: 0, spiritSouls: 6000 },
    ])!;
    expect(p.weapon).toBeCloseTo(0.9);
    expect(p.spirit).toBeCloseTo(0.1);
  });

  it("sin ítems de arma ni de espíritu no hay estimación", () => {
    expect(damageProfile([{ heroDamage: 500, weaponSouls: 0, spiritSouls: 0 }])).toBeNull();
  });
});

import { bestFullOrder } from "./recommend";

describe("orden de habilidades", () => {
  it("compara solo órdenes completos entre sí", () => {
    const short = { abilities: [1, 2], wins: 90, matches: 100 };
    const fullA = { abilities: [1, 2, 1, 2], wins: 6500, matches: 10000 };
    const fullB = { abilities: [2, 1, 2, 1], wins: 7000, matches: 10000 };
    const pick = bestFullOrder([short, fullA, fullB])!;
    expect(pick.order).toBe(fullB);
    expect(pick.groupWr).toBeCloseTo(0.675);
  });

  it("sin datos no recomienda nada", () => {
    expect(bestFullOrder([])).toBeNull();
  });
});

import { benchmark } from "./recommend";

describe("comparación con la media del héroe", () => {
  const curve = [
    { timeS: 180, avg: 1800, std: 300 },
    { timeS: 360, avg: 3600, std: 600 },
  ];

  it("interpola entre puntos de la curva", () => {
    const b = benchmark(curve, 270, 2700)!;
    expect(b.avg).toBeCloseTo(2700);
    expect(b.diff).toBeCloseTo(0);
    expect(b.ahead).toBeCloseTo(0.5, 3);
  });

  it("una desviación típica por encima supera a ~84 %", () => {
    expect(benchmark(curve, 180, 2100)!.ahead).toBeCloseTo(0.841, 2);
  });

  it("fuera del tramo con datos no opina", () => {
    expect(benchmark(curve, 60, 500)).toBeNull();
    expect(benchmark(curve, 9999, 500)).toBeNull();
    expect(benchmark([], 200, 500)).toBeNull();
  });
});
