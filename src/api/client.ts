// Cliente de deadlock-api.com. Cada usuario consulta desde su propia IP
// (límite: 200 req/min en analítica), así que no hace falta backend propio.
// Las respuestas de analítica ya vienen cacheadas 1 h en el servidor; aquí
// replicamos ese TTL para no repetir peticiones.

import {
  counterKey,
  type CounterTable,
  type CurvePoint,
  type HeroBase,
  type ItemRow,
} from "../engine/recommend";

const BASE = "https://api.deadlock-api.com";
const HOUR = 60 * 60 * 1000;
const CACHE_VERSION = "v1";

export interface Hero {
  id: number;
  name: string;
  icon: string;
}

export interface Item {
  id: number;
  name: string;
  icon: string;
  cost: number;
  tier: number;
  slot: "weapon" | "vitality" | "spirit" | string;
  active: boolean;
}

interface Stored<T> {
  at: number;
  data: T;
}

const memory = new Map<string, Stored<unknown>>();
const inflight = new Map<string, Promise<unknown>>();

function readDisk<T>(key: string): Stored<T> | null {
  try {
    const raw = globalThis.localStorage?.getItem(key);
    return raw ? (JSON.parse(raw) as Stored<T>) : null;
  } catch {
    return null;
  }
}

function writeDisk(key: string, value: Stored<unknown>) {
  try {
    globalThis.localStorage?.setItem(key, JSON.stringify(value));
  } catch {
    // Cuota llena o almacenamiento no disponible: seguimos solo con memoria.
  }
}

/**
 * Caché memoria + disco con TTL. Si la red falla y hay un dato viejo, lo
 * devolvemos: en mitad de una partida es mejor un dato de ayer que nada.
 */
async function cached<T>(
  name: string,
  ttlMs: number,
  persist: boolean,
  load: () => Promise<T>,
): Promise<T> {
  const key = `dlp:${CACHE_VERSION}:${name}`;
  const now = Date.now();
  const hit = (memory.get(key) as Stored<T> | undefined) ?? (persist ? readDisk<T>(key) : null);
  if (hit && now - hit.at < ttlMs) {
    memory.set(key, hit);
    return hit.data;
  }
  const pending = inflight.get(key) as Promise<T> | undefined;
  if (pending) return pending;

  const p = load()
    .then((data) => {
      const entry = { at: Date.now(), data };
      memory.set(key, entry);
      if (persist) writeDisk(key, entry);
      return data;
    })
    .catch((err) => {
      if (hit) return hit.data;
      throw err;
    })
    .finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}

async function getJson<T>(path: string): Promise<T> {
  const res = await fetch(BASE + path);
  if (!res.ok) {
    const retry = res.headers.get("Retry-After");
    throw new Error(
      `deadlock-api respondió ${res.status}` + (retry ? ` (reintentar en ${retry}s)` : ""),
    );
  }
  return (await res.json()) as T;
}

// --- Catálogo (cambia solo con parches: 24 h) ------------------------------

interface RawHero {
  id: number;
  name: string;
  player_selectable: boolean;
  disabled: boolean;
  images?: Record<string, string>;
}

export function getHeroes(): Promise<Hero[]> {
  return cached("heroes", 24 * HOUR, true, async () => {
    const raw = await getJson<RawHero[]>("/v1/assets/heroes?only_active=true");
    return raw
      .filter((h) => h.player_selectable && !h.disabled)
      .map((h) => ({
        id: h.id,
        name: h.name,
        icon: h.images?.icon_image_small_webp ?? h.images?.icon_image_small ?? "",
      }))
      .sort((a, b) => a.name.localeCompare(b.name));
  });
}

interface RawItem {
  id: number;
  name: string;
  shopable?: boolean;
  disabled?: boolean;
  cost?: number;
  item_tier?: number;
  item_slot_type?: string;
  is_active_item?: boolean;
  shop_image_webp?: string;
  shop_image?: string;
  image_webp?: string;
}

export function getItems(): Promise<Map<number, Item>> {
  return cached("items", 24 * HOUR, true, async () => {
    const raw = await getJson<RawItem[]>("/v1/assets/items?type=upgrade");
    return raw
      .filter((i) => i.shopable && !i.disabled)
      .map((i) => ({
        id: i.id,
        name: i.name,
        icon: i.shop_image_webp ?? i.shop_image ?? i.image_webp ?? "",
        cost: i.cost ?? 0,
        tier: i.item_tier ?? 0,
        slot: i.item_slot_type ?? "",
        active: i.is_active_item ?? false,
      }));
  }).then((list) => new Map(list.map((i) => [i.id, i])));
}

// --- Analítica (ventana por defecto de la API: últimos 30 días) -------------

export function getHeroBase(): Promise<HeroBase> {
  return cached("hero-stats", HOUR, true, async () => {
    const raw = await getJson<{ hero_id: number; wins: number; matches: number }[]>(
      "/v1/analytics/hero-stats",
    );
    return raw.map((r) => [r.hero_id, r.wins, r.matches] as const);
  }).then((rows) => new Map(rows.map(([id, wins, matches]) => [id, { wins, matches }])));
}

export function getCounters(): Promise<CounterTable> {
  return cached("counters", HOUR, true, async () => {
    const raw = await getJson<
      { hero_id: number; enemy_hero_id: number; wins: number; matches_played: number }[]
    >("/v1/analytics/hero-counter-stats?same_lane_filter=false&min_matches=50");
    return raw.map((r) => [r.hero_id, r.enemy_hero_id, r.wins, r.matches_played] as const);
  }).then(
    (rows) =>
      new Map(rows.map(([h, e, wins, matches]) => [counterKey(h, e), { wins, matches }])),
  );
}

export interface Ability {
  id: number;
  name: string;
  icon: string;
}

export function getAbilities(): Promise<Map<number, Ability>> {
  return cached("abilities", 24 * HOUR, true, async () => {
    const raw = await getJson<
      { id: number; name: string; hero?: number | null; ability_type?: string; image_webp?: string; image?: string }[]
    >("/v1/assets/items?type=ability");
    return raw
      .filter((a) => a.hero && (a.ability_type === "signature" || a.ability_type === "ultimate"))
      .map((a) => ({ id: a.id, name: a.name, icon: a.image_webp ?? a.image ?? "" }));
  }).then((list) => new Map(list.map((a) => [a.id, a])));
}

export interface BuildStat {
  buildId: number;
  wins: number;
  matches: number;
}

/** Resultados de quienes empezaron la partida con cada build pública seleccionada. */
export function getBuildStats(heroId: number): Promise<BuildStat[]> {
  return cached(`build-stats:${heroId}`, HOUR, false, async () => {
    const raw = await getJson<{ hero_build_id: number; wins: number; matches: number }[]>(
      `/v1/analytics/hero-build-stats/${heroId}?min_matches=300`,
    );
    return raw.map((r) => ({ buildId: r.hero_build_id, wins: r.wins, matches: r.matches }));
  });
}

export interface Build {
  id: number;
  name: string;
  categories: { name: string; itemIds: number[] }[];
}

export function getBuild(heroId: number, buildId: number): Promise<Build> {
  return cached(`build:${heroId}:${buildId}`, HOUR, false, async () => {
    const raw = await getJson<{
      hero_build: {
        name: string;
        details: { mod_categories?: { name: string; mods?: { ability_id: number }[] }[] };
      };
    }>(`/v1/builds/${heroId}/${buildId}`);
    return {
      id: buildId,
      name: raw.hero_build.name,
      categories: (raw.hero_build.details.mod_categories ?? []).map((c) => ({
        name: c.name,
        itemIds: (c.mods ?? []).map((m) => m.ability_id),
      })),
    };
  });
}

export interface AbilityOrder {
  abilities: number[];
  wins: number;
  matches: number;
}

export function getAbilityOrders(heroId: number): Promise<AbilityOrder[]> {
  return cached(`ability-orders:${heroId}`, HOUR, false, async () => {
    const raw = await getJson<{ abilities: number[]; wins: number; matches: number }[]>(
      `/v1/analytics/ability-order-stats?hero_id=${heroId}&min_matches=500`,
    );
    return raw.map((r) => ({ abilities: r.abilities, wins: r.wins, matches: r.matches }));
  });
}

/** Almas medias de un héroe según el minuto de partida, con su dispersión. */
export function getSoulCurve(heroId: number): Promise<CurvePoint[]> {
  return cached(`soul-curve:${heroId}`, HOUR, false, async () => {
    const raw = await getJson<{ game_time: number; net_worth_avg: number; net_worth_std: number }[]>(
      `/v1/analytics/player-performance-curve?hero_ids=${heroId}&resolution=0`,
    );
    return raw
      .map((r) => ({ timeS: r.game_time, avg: r.net_worth_avg, std: r.net_worth_std }))
      .sort((a, b) => a.timeS - b.timeS);
  });
}

/** Estadísticas de ítems de un héroe; con `enemyId`, solo partidas contra ese enemigo. */
export function getItemStats(heroId: number, enemyId?: number): Promise<ItemRow[]> {
  const q = enemyId === undefined ? "" : `&enemy_hero_ids=${enemyId}`;
  // Solo memoria: hay ~44×44 combinaciones y llenarían localStorage.
  return cached(`item-stats:${heroId}:${enemyId ?? "all"}`, HOUR, false, async () => {
    const raw = await getJson<
      { item_id: number; wins: number; matches: number; avg_buy_time_s: number }[]
    >(`/v1/analytics/item-stats?hero_id=${heroId}&min_matches=30${q}`);
    return raw.map((r) => ({
      itemId: r.item_id,
      wins: r.wins,
      matches: r.matches,
      avgBuyTimeS: r.avg_buy_time_s,
    }));
  });
}
