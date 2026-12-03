// Motor de recomendaciones. Funciones puras: reciben agregados estadísticos
// (ya descargados) y devuelven rankings. Sin red, sin estado: corre en local
// en microsegundos, así que no compite con el juego por CPU.

export interface WinLoss {
  wins: number;
  matches: number;
}

/** hero_id -> estadísticas globales del héroe. */
export type HeroBase = Map<number, WinLoss>;

/** Clave `${hero}:${enemy}` -> resultados de hero contra enemy. */
export type CounterTable = Map<string, WinLoss>;

/** item_id -> estadísticas del ítem comprado por un héroe concreto. */
export interface ItemRow extends WinLoss {
  itemId: number;
  avgBuyTimeS: number;
}

export const counterKey = (hero: number, enemy: number) => `${hero}:${enemy}`;

const rawWr = (x: WinLoss | undefined): number | null =>
  x && x.matches > 0 ? x.wins / x.matches : null;

/**
 * Winrate suavizado hacia `prior` con peso de `k` partidas ficticias.
 * Con pocas partidas manda el prior; con muchas, el dato observado.
 */
export function shrunkWr(x: WinLoss | undefined, prior: number, k: number): number {
  if (!x || x.matches <= 0) return prior;
  return (x.wins + prior * k) / (x.matches + k);
}

export function baseWr(base: HeroBase, hero: number): number {
  return rawWr(base.get(hero)) ?? 0.5;
}

const MATCHUP_PRIOR_K = 300;

export interface Matchup {
  enemyId: number;
  /** Winrate observado de mi héroe contra ese enemigo (suavizado). */
  winrate: number;
  /** Ventaja respecto a lo esperable dados los winrates base de ambos. >0 = favorable. */
  delta: number;
  matches: number;
}

/**
 * Qué tan bien le va a `hero` contra `enemy`, descontando lo fuerte que es cada
 * uno en general: un héroe con 54 % global no "countera" a todos por tener >50 %.
 */
export function matchup(
  hero: number,
  enemy: number,
  base: HeroBase,
  counters: CounterTable,
): Matchup {
  const expected = baseWr(base, hero) - (baseWr(base, enemy) - 0.5);
  const row = counters.get(counterKey(hero, enemy));
  const winrate = shrunkWr(row, expected, MATCHUP_PRIOR_K);
  return { enemyId: enemy, winrate, delta: winrate - expected, matches: row?.matches ?? 0 };
}

export interface PickSuggestion {
  heroId: number;
  /** Winrate estimado contra esta composición enemiga. */
  expectedWr: number;
  baseWr: number;
  /** Suma de ventajas de matchup contra los enemigos elegidos. */
  counterEdge: number;
}

/**
 * Sugerencias de pick contra la composición enemiga. Aproximación aditiva:
 * winrate base + suma de ventajas por enemigo (válida mientras los efectos
 * sean pequeños, que es el caso: cada matchup mueve ~1-4 puntos).
 */
export function suggestPicks(
  candidates: number[],
  enemies: number[],
  base: HeroBase,
  counters: CounterTable,
): PickSuggestion[] {
  const taken = new Set(enemies);
  return candidates
    .filter((h) => !taken.has(h))
    .map((heroId) => {
      const b = baseWr(base, heroId);
      const counterEdge = enemies.reduce(
        (sum, e) => sum + matchup(heroId, e, base, counters).delta,
        0,
      );
      const expectedWr = Math.min(0.95, Math.max(0.05, b + counterEdge));
      return { heroId, expectedWr, baseWr: b, counterEdge };
    })
    .sort((a, b) => b.expectedWr - a.expectedWr);
}

export interface ItemAgainst {
  enemyId: number;
  rows: ItemRow[];
}

export interface ItemRecommendation {
  itemId: number;
  /** Puntos de winrate que el ítem rinde de más contra estos enemigos. */
  lift: number;
  /** Enemigo contra el que más aporta, y cuánto. */
  bestAgainst: { enemyId: number; lift: number } | null;
  pickRate: number;
  baselineWr: number;
  avgBuyTimeS: number;
}

const ITEM_PRIOR_K = 400;

function weightedWr(rows: ItemRow[]): number | null {
  let wins = 0;
  let matches = 0;
  for (const r of rows) {
    wins += r.wins;
    matches += r.matches;
  }
  return matches > 0 ? wins / matches : null;
}

/**
 * Ítems situacionales: los que rinden *más de lo normal* cuando ese enemigo
 * está enfrente.
 *
 * Para cada enemigo comparamos el winrate del ítem contra él con el winrate
 * habitual del ítem, y restamos el desplazamiento general del enfrentamiento
 * (si contra Haze ganas 3 puntos menos con cualquier build, eso no es mérito
 * ni culpa del ítem). Lo que queda es el efecto específico del ítem.
 */
export function recommendCounterItems(
  baseline: ItemRow[],
  against: ItemAgainst[],
  heroMatches: number,
  opts: { minPickRate?: number } = {},
): ItemRecommendation[] {
  const minPickRate = opts.minPickRate ?? 0.03;
  const baseById = new Map(baseline.map((r) => [r.itemId, r]));
  const baselineAvg = weightedWr(baseline);
  if (baselineAvg === null || heroMatches <= 0) return [];

  const acc = new Map<number, { lift: number; best: { enemyId: number; lift: number } | null }>();

  for (const { enemyId, rows } of against) {
    const vsAvg = weightedWr(rows);
    if (vsAvg === null) continue;
    const matchupShift = vsAvg - baselineAvg;

    for (const row of rows) {
      const b = baseById.get(row.itemId);
      const bWr = rawWr(b);
      if (!b || bWr === null) continue;
      const expected = bWr + matchupShift;
      const lift = shrunkWr(row, expected, ITEM_PRIOR_K) - expected;
      const cur = acc.get(row.itemId) ?? { lift: 0, best: null };
      cur.lift += lift;
      if (!cur.best || lift > cur.best.lift) cur.best = { enemyId, lift };
      acc.set(row.itemId, cur);
    }
  }

  const out: ItemRecommendation[] = [];
  for (const [itemId, { lift, best }] of acc) {
    const b = baseById.get(itemId)!;
    const pickRate = b.matches / heroMatches;
    if (pickRate < minPickRate) continue;
    out.push({
      itemId,
      lift,
      bestAgainst: best,
      pickRate,
      baselineWr: b.wins / b.matches,
      avgBuyTimeS: b.avgBuyTimeS,
    });
  }
  return out.sort((a, b) => b.lift - a.lift);
}

/**
 * Ordena por winrate suavizado: una build con 58 % en 300 partidas no debe
 * ganarle a otra con 56 % en 20.000 solo por suerte.
 */
export function rankByWinrate<T extends WinLoss>(rows: T[], prior: number, k = 500): T[] {
  return [...rows].sort((a, b) => shrunkWr(b, prior, k) - shrunkWr(a, prior, k));
}

/** En qué orden terminan de subirse las habilidades (la primera es la que se prioriza). */
export function maxPriority(upgradeOrder: number[]): number[] {
  const last = new Map<number, number>();
  upgradeOrder.forEach((id, i) => last.set(id, i));
  return [...last.entries()].sort((a, b) => a[1] - b[1]).map(([id]) => id);
}

export interface FullOrderPick<T> {
  order: T;
  winrate: number;
  /** Winrate conjunto de todos los órdenes completos: la vara de medir justa. */
  groupWr: number;
}

/**
 * El orden de habilidades completo (todas al máximo) que más gana.
 *
 * Solo se comparan órdenes completos entre sí: quien llega a subirlo todo ha
 * jugado una partida larga y con muchas almas, así que gana mucho más que la
 * media sea cual sea el orden. Mezclarlos con órdenes cortos premiaría "llegar
 * lejos", no "subir bien".
 */
export function bestFullOrder<T extends WinLoss & { abilities: number[] }>(
  orders: T[],
): FullOrderPick<T> | null {
  const maxLen = Math.max(0, ...orders.map((o) => o.abilities.length));
  const full = orders.filter((o) => o.abilities.length === maxLen && o.matches > 0);
  const matches = full.reduce((s, o) => s + o.matches, 0);
  if (maxLen === 0 || matches === 0) return null;
  const groupWr = full.reduce((s, o) => s + o.wins, 0) / matches;
  const order = rankByWinrate(full, groupWr)[0]!;
  return { order, winrate: order.wins / order.matches, groupWr };
}

export interface CurvePoint {
  timeS: number;
  avg: number;
  std: number;
}

export interface Benchmark {
  /** Almas medias del héroe en ese momento de la partida. */
  avg: number;
  diff: number;
  /** Fracción de jugadores de ese héroe a los que se supera (0–1), suponiendo reparto normal. */
  ahead: number;
}

/** Función de distribución normal estándar (aproximación de Abramowitz-Stegun). */
function normalCdf(z: number): number {
  const t = 1 / (1 + 0.2316419 * Math.abs(z));
  const tail =
    0.3989423 * Math.exp((-z * z) / 2) *
    t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274))));
  return z >= 0 ? 1 - tail : tail;
}

/**
 * Compara unas almas con la media del héroe en ese segundo de partida,
 * interpolando entre los puntos de la curva. `null` fuera del tramo con datos.
 */
export function benchmark(curve: CurvePoint[], timeS: number, netWorth: number): Benchmark | null {
  const first = curve[0];
  const last = curve[curve.length - 1];
  if (!first || !last || timeS < first.timeS || timeS > last.timeS) return null;
  const i = curve.findIndex((p) => p.timeS >= timeS);
  const b = curve[i]!;
  const a = curve[Math.max(0, i - 1)]!;
  const f = b.timeS === a.timeS ? 0 : (timeS - a.timeS) / (b.timeS - a.timeS);
  const avg = a.avg + f * (b.avg - a.avg);
  const std = a.std + f * (b.std - a.std);
  const diff = netWorth - avg;
  return { avg, diff, ahead: std > 0 ? normalCdf(diff / std) : 0.5 };
}

export interface DamageSource {
  /** Daño a héroes acumulado por ese enemigo en la partida. */
  heroDamage: number;
  /** Almas gastadas en ítems de arma y de espíritu. */
  weaponSouls: number;
  spiritSouls: number;
}

/**
 * Reparto estimado del daño enemigo entre balas y espíritu. El juego no publica
 * el tipo de cada golpe en la retransmisión, así que se aproxima: el daño de
 * cada enemigo se reparte según en qué ha invertido. Es una pauta, no una medida.
 */
export function damageProfile(sources: DamageSource[]): { weapon: number; spirit: number } | null {
  const invested = sources.filter((s) => s.weaponSouls + s.spiritSouls > 0);
  if (invested.length === 0) return null;
  // Al principio nadie ha hecho daño todavía: entonces todos pesan igual.
  const anyDamage = invested.some((s) => s.heroDamage > 0);
  let weapon = 0;
  let total = 0;
  for (const s of invested) {
    const weight = anyDamage ? s.heroDamage : 1;
    weapon += weight * (s.weaponSouls / (s.weaponSouls + s.spiritSouls));
    total += weight;
  }
  if (total <= 0) return null;
  return { weapon: weapon / total, spirit: 1 - weapon / total };
}

export type Phase = "early" | "mid" | "late";

export const phaseOf = (avgBuyTimeS: number): Phase =>
  avgBuyTimeS < 9 * 60 ? "early" : avgBuyTimeS < 20 * 60 ? "mid" : "late";

export interface PopularItem {
  itemId: number;
  pickRate: number;
  winrate: number;
  avgBuyTimeS: number;
  phase: Phase;
}

/** Build "estándar": los ítems más comprados del héroe, ordenados por cuándo se compran. */
export function popularBuild(
  baseline: ItemRow[],
  heroMatches: number,
  perPhase = 6,
): Record<Phase, PopularItem[]> {
  const out: Record<Phase, PopularItem[]> = { early: [], mid: [], late: [] };
  if (heroMatches <= 0) return out;
  const items = baseline
    .filter((r) => r.matches > 0)
    .map((r) => ({
      itemId: r.itemId,
      pickRate: r.matches / heroMatches,
      winrate: r.wins / r.matches,
      avgBuyTimeS: r.avgBuyTimeS,
      phase: phaseOf(r.avgBuyTimeS),
    }))
    .sort((a, b) => b.pickRate - a.pickRate);
  for (const it of items) {
    if (out[it.phase].length < perPhase) out[it.phase].push(it);
  }
  for (const p of Object.keys(out) as Phase[]) {
    out[p].sort((a, b) => a.avgBuyTimeS - b.avgBuyTimeS);
  }
  return out;
}
