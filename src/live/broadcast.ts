// Estado en vivo de una partida a partir de su retransmisión de espectador
// (la misma que ve cualquiera en "Watch"), consultada vía deadlock-api.
// No se toca el proceso del juego: es información pública y con retraso.
//
// Cómo se comporta el servidor (medido, noviembre 2026):
//  - Cada conexión nueva empieza con el estado completo de todos los jugadores
//    en el tick actual, y luego manda ~1.700 filas/s de cambios.
//  - Las filas salen en lotes de 8.192: un filtro que deja pocas filas
//    (p. ej. `tick % 600 = 0`) tarda minutos en llenar un lote y parece mudo.
// Por eso no mantenemos el flujo abierto: abrimos, leemos el primer tick y
// cerramos. Repetido cada 30 s cuesta unos pocos KB en vez de ~400 KB/s.

const BASE = "https://api.deadlock-api.com";
const STEAM64_BASE = 76561197960265728n;

export interface LivePlayer {
  accountId: number;
  /** Identificador de equipo tal como lo da el juego (dos valores distintos por partida). */
  team: number;
  heroId: number;
  netWorth: number;
  /** Daño a héroes acumulado en la partida. */
  heroDamage: number;
  itemIds: number[];
}

export interface LiveSnapshot {
  tick: number;
  players: LivePlayer[];
}

export type LiveSource = { matchId: number } | { broadcastUrl: string };

export interface LiveMatchRef {
  matchId: number;
  broadcastUrl: string;
}

/** La retransmisión existe pero el relé de Valve todavía no entrega datos. */
export class BroadcastNotReadyError extends Error {
  constructor() {
    super("La retransmisión de esta partida todavía no está disponible.");
    this.name = "BroadcastNotReadyError";
  }
}

/** Partidas con URL de retransmisión conocida. Ojo: muchas aún no transmiten. */
export async function listLiveMatches(): Promise<LiveMatchRef[]> {
  const res = await fetch(`${BASE}/v1/matches/live/urls`);
  if (!res.ok) throw new Error(`deadlock-api respondió ${res.status}`);
  const raw = (await res.json()) as { match_id: number; broadcast_url: string; updated_at: number }[];
  return raw
    .sort((a, b) => b.updated_at - a.updated_at)
    .map((r) => ({ matchId: r.match_id, broadcastUrl: r.broadcast_url }));
}

/** Los ítems llegan como 8 bytes en hexadecimal; el id son los 4 primeros, little-endian. */
export function decodeItemId(hex: string): number | null {
  if (!/^[0-9a-f]{8}/i.test(hex)) return null;
  const b = (i: number) => parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return (b(0) | (b(1) << 8) | (b(2) << 16) | (b(3) << 24)) >>> 0;
}

export function accountIdFromSteam64(steam64: string): number {
  try {
    const id = BigInt(steam64);
    return id > STEAM64_BASE ? Number(id - STEAM64_BASE) : 0;
  } catch {
    return 0;
  }
}

interface Row {
  tick: number;
  steam: string;
  team: number;
  hero: number;
  nw: number;
  dmg?: number | null;
  items: string[] | null;
}

// El SteamID se pide como texto: supera la precisión de los números de JavaScript.
const QUERY =
  `SELECT tick, CAST("m_steamID" AS VARCHAR) AS steam, "m_iTeamNum" AS team, ` +
  `"m_PlayerDataGlobal__m_nHeroID" AS hero, "m_PlayerDataGlobal__m_iGoldNetWorth" AS nw, ` +
  `"m_PlayerDataGlobal__m_iHeroDamage" AS dmg, "m_PlayerDataGlobal__m_vecUpgrades" AS items ` +
  `FROM CCitadelPlayerController WHERE "m_PlayerDataGlobal__m_nHeroID" > 0`;

function toPlayer(r: Row): LivePlayer {
  return {
    accountId: accountIdFromSteam64(r.steam),
    team: r.team,
    heroId: r.hero,
    netWorth: r.nw,
    heroDamage: r.dmg ?? 0,
    itemIds: (r.items ?? []).map(decodeItemId).filter((x): x is number => x !== null),
  };
}

/**
 * Interpreta el flujo SSE y devuelve el estado del primer tick recibido.
 * Separado de la red para poder probarlo.
 */
export async function readFirstSnapshot(
  chunks: AsyncIterable<string>,
): Promise<LiveSnapshot | "not-ready" | null> {
  let buffer = "";
  let event = "message";
  let tick: number | null = null;
  let sawNotReady = false;
  // Un jugador puede venir repetido dentro del mismo tick: nos quedamos con el último.
  const players = new Map<string, LivePlayer>();
  const result = (): LiveSnapshot | "not-ready" | null =>
    tick !== null && players.size > 0
      ? { tick, players: [...players.values()] }
      : sawNotReady
        ? "not-ready"
        : null;

  for await (const chunk of chunks) {
    buffer += chunk;
    let nl: number;
    while ((nl = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, nl).replace(/\r$/, "");
      buffer = buffer.slice(nl + 1);
      if (line === "") {
        event = "message";
        continue;
      }
      if (line.startsWith("event:")) {
        event = line.slice(6).trim();
        continue;
      }
      if (!line.startsWith("data:")) continue; // comentarios (": ping")
      const data = line.slice(5).trim();
      if (event === "error") {
        throw new Error(`Retransmisión: ${(JSON.parse(data) as { error?: string }).error ?? "error"}`);
      }
      if (event === "end") return result();
      if (event === "status") {
        // Tras varios avisos seguidos no merece la pena seguir esperando.
        if (sawNotReady) return "not-ready";
        sawNotReady = true;
        continue;
      }
      if (event !== "message") continue;
      const row = JSON.parse(data) as Row;
      if (typeof row.tick !== "number") continue;
      if (tick !== null && row.tick !== tick) return result();
      tick = row.tick;
      players.set(row.steam, toPlayer(row));
    }
  }
  return result();
}

async function* textChunks(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return;
      yield decoder.decode(value, { stream: true });
    }
  } finally {
    void reader.cancel().catch(() => {});
  }
}

/**
 * Estado actual de la partida. Con `matchId` el servidor tiene que "espectar"
 * la partida: sin clave de API eso está limitado a 6 partidas nuevas por hora
 * (una partida ya espectada en la última hora no vuelve a contar).
 */
export async function fetchSnapshot(source: LiveSource, signal?: AbortSignal): Promise<LiveSnapshot> {
  const params = new URLSearchParams({ query: QUERY });
  if ("matchId" in source) params.set("match_id", String(source.matchId));
  else params.set("broadcast_url", source.broadcastUrl);

  const ctrl = new AbortController();
  const onAbort = () => ctrl.abort();
  signal?.addEventListener("abort", onAbort);
  try {
    const res = await fetch(`${BASE}/v1/matches/demo/live/query?${params}`, {
      headers: { Accept: "text/event-stream" },
      signal: ctrl.signal,
    });
    if (!res.ok || !res.body) {
      if (res.status === 429) throw new Error("Límite de consultas en vivo alcanzado; prueba en unos minutos.");
      throw new Error(`No se pudo abrir la retransmisión (${res.status}).`);
    }
    const snap = await readFirstSnapshot(textChunks(res.body));
    if (snap === "not-ready") throw new BroadcastNotReadyError();
    if (snap === null) throw new Error("La retransmisión terminó sin datos (¿partida finalizada?).");
    return snap;
  } finally {
    signal?.removeEventListener("abort", onAbort);
    ctrl.abort(); // corta el flujo: solo queríamos el primer tick
  }
}

/** Ticks de servidor por segundo (medido: ~64 entre instantáneas consecutivas). */
const TICK_RATE = 64;

const CLOCK_QUERY =
  `SELECT "m_pGameRules__m_flGameStartTime" AS start, "m_pGameRules__m_nTotalPausedTicks" AS paused ` +
  `FROM CCitadelGameRulesProxy`;

/** Primer mensaje de datos de un flujo SSE, o `null` si no llega ninguno. */
export async function readFirstData(chunks: AsyncIterable<string>): Promise<unknown | null> {
  let buffer = "";
  let event = "message";
  for await (const chunk of chunks) {
    buffer += chunk;
    let nl: number;
    while ((nl = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, nl).replace(/\r$/, "");
      buffer = buffer.slice(nl + 1);
      if (line === "") event = "message";
      else if (line.startsWith("event:")) event = line.slice(6).trim();
      else if (line.startsWith("data:")) {
        if (event === "message") return JSON.parse(line.slice(5).trim());
        if (event !== "status") return null; // error o fin
      }
    }
  }
  return null;
}

/**
 * Segundo del servidor en el que el reloj de la partida marcó 0:00, ya corregido
 * por pausas. Es fijo durante la partida (salvo pausas nuevas), así que basta
 * pedirlo una vez. `null` si la partida aún no ha empezado o no hay datos.
 */
export async function fetchGameStart(source: LiveSource, signal?: AbortSignal): Promise<number | null> {
  const params = new URLSearchParams({ query: CLOCK_QUERY });
  if ("matchId" in source) params.set("match_id", String(source.matchId));
  else params.set("broadcast_url", source.broadcastUrl);

  const ctrl = new AbortController();
  const onAbort = () => ctrl.abort();
  signal?.addEventListener("abort", onAbort);
  try {
    const res = await fetch(`${BASE}/v1/matches/demo/live/query?${params}`, {
      headers: { Accept: "text/event-stream" },
      signal: ctrl.signal,
    });
    if (!res.ok || !res.body) return null;
    const row = (await readFirstData(textChunks(res.body))) as { start?: number; paused?: number } | null;
    if (!row || typeof row.start !== "number" || row.start <= 0) return null;
    return row.start + (row.paused ?? 0) / TICK_RATE;
  } finally {
    signal?.removeEventListener("abort", onAbort);
    ctrl.abort();
  }
}

/** Segundos de partida (lo que marca el reloj del juego) en un tick dado. */
export const gameTimeAt = (tick: number, startS: number): number => Math.max(0, tick / TICK_RATE - startS);

/** Entre las retransmisiones listadas, la primera que ya entrega datos. */
export async function findStreamingMatch(
  candidates: LiveMatchRef[],
  maxTries = 30,
): Promise<{ ref: LiveMatchRef; snapshot: LiveSnapshot } | null> {
  for (const ref of candidates.slice(0, maxTries)) {
    try {
      return { ref, snapshot: await fetchSnapshot({ broadcastUrl: ref.broadcastUrl }) };
    } catch {
      // No lista, terminada o con error: probamos la siguiente.
    }
  }
  return null;
}
