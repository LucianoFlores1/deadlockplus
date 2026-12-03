// Estado del juego que publica la parte nativa leyendo console.log.
// En el navegador (sin Tauri) no hay nada que escuchar y todo queda en manual.
import { useEffect, useState } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

export interface GameStatus {
  logFound: boolean;
  accountId: number | null;
  matchId: number | null;
  /** Marca del log ("MM/DD HH:MM:SS", hora local) en que se encontró la partida. */
  matchFoundAt: string | null;
  state: string | null;
  ended: boolean;
}

/**
 * Convierte la marca del log en un instante. El log no trae año: se usa el actual,
 * y el anterior si eso cayera en el futuro (partida de Nochevieja).
 */
export function parseLogStamp(stamp: string | null, now = new Date()): number | null {
  const m = stamp?.match(/^(\d\d)\/(\d\d) (\d\d):(\d\d):(\d\d)$/);
  if (!m) return null;
  const [mo, d, h, mi, s] = m.slice(1).map(Number) as [number, number, number, number, number];
  const at = new Date(now.getFullYear(), mo - 1, d, h, mi, s);
  if (at.getTime() > now.getTime() + 24 * 3600 * 1000) at.setFullYear(at.getFullYear() - 1);
  return at.getTime();
}

/**
 * Relee el log del juego desde el principio y devuelve lo detectado.
 * `null` fuera de la app de escritorio.
 */
export async function resyncGame(): Promise<GameStatus | null> {
  if (!isTauri()) return null;
  return invoke<GameStatus>("resync_game");
}

/** `null` fuera de la app de escritorio o mientras llega el primer estado. */
export function useGameStatus(): GameStatus | null {
  const [status, setStatus] = useState<GameStatus | null>(null);

  useEffect(() => {
    if (!isTauri()) return;
    let alive = true;
    const stop = listen<GameStatus>("game-status", (e) => alive && setStatus(e.payload));
    // Lo ocurrido antes de cargar la interfaz se recupera preguntando.
    invoke<GameStatus>("game_status")
      .then((s) => alive && setStatus((cur) => cur ?? s))
      .catch(() => {});
    return () => {
      alive = false;
      void stop.then((off) => off());
    };
  }, []);

  return status;
}
