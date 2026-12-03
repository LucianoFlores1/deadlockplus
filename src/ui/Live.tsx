import { useEffect, useRef, useState } from "react";
import { getSoulCurve, type Hero, type Item } from "../api/client";
import { benchmark, damageProfile } from "../engine/recommend";
import { useAsync } from "./useAsync";
import { resyncGame } from "../native/game";
import {
  BroadcastNotReadyError,
  fetchGameStart,
  fetchSnapshot,
  gameTimeAt,
  findStreamingMatch,
  listLiveMatches,
  type LivePlayer,
  type LiveSnapshot,
  type LiveSource,
} from "../live/broadcast";

const POLL_MS = 30_000;
const RETRY_NOT_READY_MS = 15_000;

type Status =
  | { kind: "off" }
  | { kind: "connecting"; note?: string }
  | { kind: "live"; updatedAt: number }
  | { kind: "error"; message: string };

interface Props {
  byId: Map<number, Hero>;
  items: Map<number, Item>;
  /** Se llama cuando sabemos quién es el jugador y contra quién juega. */
  onRoster: (me: number, enemies: number[], myItems: number[]) => void;
  /** Partida detectada en el log del juego: se sigue sola. */
  autoMatchId?: number | null;
  /** Cuenta del jugador, para reconocerlo en el plantel sin preguntar. */
  myAccountId?: number | null;
  /** Instante en que se encontró la partida, para estimar cuándo llegan los datos. */
  foundAt?: number | null;
}

/** Medido en dos partidas propias: 3 min 27 s y 3 min 49 s desde "partida encontrada". */
const BROADCAST_ETA_MS = 210_000;

/** Cuenta atrás hasta que la retransmisión suele empezar a dar datos. */
function Eta({ foundAt }: { foundAt: number }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);
  const left = Math.ceil((foundAt + BROADCAST_ETA_MS - now) / 1000);
  if (left <= 0) return <p className="eta small">Los datos en vivo deberían llegar en cualquier momento…</p>;
  return (
    <p className="eta small">
      Datos en vivo en unos{" "}
      <strong className="num">
        {Math.floor(left / 60)}:{String(left % 60).padStart(2, "0")}
      </strong>
      <span className="muted"> · mientras tanto puedes elegir los héroes a mano</span>
    </p>
  );
}

export function LivePanel({ byId, items, onRoster, autoMatchId, myAccountId, foundAt }: Props) {
  const [matchInput, setMatchInput] = useState("");
  const [source, setSource] = useState<LiveSource | null>(null);
  const [status, setStatus] = useState<Status>({ kind: "off" });
  const [snap, setSnap] = useState<LiveSnapshot | null>(null);
  /** Clave estable del jugador elegido como "yo" (cuenta, o héroe+equipo si es bot). */
  const [meKey, setMeKey] = useState<string | null>(null);
  /** Segundo del servidor en que el reloj de la partida marcó 0:00 (se pide una vez por partida). */
  const [startS, setStartS] = useState<number | null>(null);
  const [syncing, setSyncing] = useState(false);
  const onRosterRef = useRef(onRoster);
  onRosterRef.current = onRoster;

  // Sondeo: una instantánea corta cada 30 s en lugar de un flujo permanente.
  useEffect(() => {
    if (!source) return;
    const ctrl = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let clockKnown = false;
    setStartS(null);

    const tick = async () => {
      let next = POLL_MS;
      try {
        const s = await fetchSnapshot(source, ctrl.signal);
        if (ctrl.signal.aborted) return;
        setSnap(s);
        setStatus({ kind: "live", updatedAt: Date.now() });
        if (!clockKnown) {
          // El reloj es un extra: si falla, se reintenta en el siguiente sondeo.
          const start = await fetchGameStart(source, ctrl.signal).catch(() => null);
          if (ctrl.signal.aborted) return;
          if (start !== null) {
            clockKnown = true;
            setStartS(start);
          }
        }
      } catch (e) {
        if (ctrl.signal.aborted) return;
        if (e instanceof BroadcastNotReadyError) {
          next = RETRY_NOT_READY_MS;
          setStatus({
            kind: "connecting",
            note: "Los datos en vivo llegan unos 3 minutos y medio después de encontrar partida. Mientras tanto puedes elegir los héroes a mano. Reintentando…",
          });
        } else {
          // Un fallo suelto (red, límite de consultas) no debe dejar la partida sin seguir.
          const message = e instanceof Error ? e.message : String(e);
          setStatus({ kind: "error", message: `${message} Reintentando en 30 s…` });
        }
      }
      timer = setTimeout(tick, next);
    };
    void tick();

    return () => {
      ctrl.abort();
      clearTimeout(timer);
    };
  }, [source]);

  useEffect(() => {
    if (!autoMatchId) return;
    setMatchInput(String(autoMatchId));
    start({ matchId: autoMatchId });
  }, [autoMatchId]);

  // Si el jugador aparece en el plantel, no hace falta preguntarle quién es.
  useEffect(() => {
    if (!snap || meKey || !myAccountId) return;
    if (snap.players.some((p) => p.accountId === myAccountId)) setMeKey(`a${myAccountId}`);
  }, [snap, meKey, myAccountId]);

  const me = snap && meKey ? snap.players.find((p) => keyOf(p) === meKey) : undefined;
  const enemies = snap && me ? snap.players.filter((p) => p.team !== me.team) : [];
  const enemyHeroes = enemies.map((p) => p.heroId).join(",");

  // Cuando cambia el plantel (o elijo quién soy), actualizo los picks de la app.
  useEffect(() => {
    if (me) onRosterRef.current(me.heroId, enemyHeroes.split(",").filter(Boolean).map(Number), me.itemIds);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [me?.heroId, enemyHeroes, me?.itemIds.join(",")]);

  function start(src: LiveSource) {
    setSnap(null);
    setMeKey(null);
    setStatus({ kind: "connecting" });
    setSource(src);
  }

  function stop() {
    setSource(null);
    setSnap(null);
    setMeKey(null);
    setStatus({ kind: "off" });
  }

  /**
   * Botón de rescate: relee el log, toma la partida actual y pide una
   * instantánea nueva al momento, olvidando quién era "yo" y el reloj.
   */
  async function sync() {
    setSyncing(true);
    try {
      const g = await resyncGame().catch(() => null);
      if (g?.matchId && !g.ended) {
        setMatchInput(String(g.matchId));
        start({ matchId: g.matchId });
      } else if (source) {
        start({ ...source });
      } else if (g && !g.logFound) {
        setStatus({ kind: "error", message: "No encuentro el log del juego. Comprueba que Deadlock tiene -condebug en las opciones de lanzamiento." });
      } else if (g?.ended) {
        setStatus({ kind: "error", message: `La partida ${g.matchId} ya terminó. Sincroniza de nuevo cuando empiece la siguiente.` });
      } else {
        setStatus({ kind: "error", message: "El juego todavía no ha registrado ninguna partida. Sincroniza cuando encuentres partida." });
      }
    } finally {
      setSyncing(false);
    }
  }

  async function demo() {
    setSource(null);
    setSnap(null);
    setMeKey(null);
    setStatus({ kind: "connecting", note: "Buscando una partida que esté retransmitiendo…" });
    try {
      const found = await findStreamingMatch(await listLiveMatches());
      if (!found) {
        setStatus({ kind: "error", message: "Ahora mismo ninguna partida listada está retransmitiendo." });
        return;
      }
      setMatchInput(String(found.ref.matchId));
      setSnap(found.snapshot);
      setStatus({ kind: "live", updatedAt: Date.now() });
      setSource({ broadcastUrl: found.ref.broadcastUrl });
    } catch (e) {
      setStatus({ kind: "error", message: e instanceof Error ? e.message : String(e) });
    }
  }

  const matchId = Number(matchInput.trim());
  const validId = Number.isInteger(matchId) && matchId > 0;
  const teams = snap ? [...new Set(snap.players.map((p) => p.team))].sort() : [];

  return (
    <section className="panel live">
      <form
        className="live-bar"
        onSubmit={(e) => {
          e.preventDefault();
          if (validId) start({ matchId });
        }}
      >
        <h3>
          <span className={"dot " + status.kind} aria-hidden /> En vivo
        </h3>
        <input
          inputMode="numeric"
          placeholder="ID de partida"
          value={matchInput}
          onChange={(e) => setMatchInput(e.target.value)}
          aria-label="ID de partida"
        />
        <button
          type="button"
          className="ghost sync"
          onClick={() => void sync()}
          disabled={syncing}
          title="Vuelve a leer el log del juego y recarga los datos de tu partida actual"
        >
          {syncing ? "Sincronizando…" : "⟳ Sincronizar"}
        </button>
        <button type="submit" className="ghost" disabled={!validId}>
          Seguir
        </button>
        {(status.kind === "off" || status.kind === "error") && (
          <button type="button" className="ghost" onClick={() => void demo()}>
            Probar con una partida cualquiera
          </button>
        )}
        {status.kind !== "off" && (
          <button type="button" className="ghost" onClick={stop}>
            Parar
          </button>
        )}
      </form>

      {status.kind === "connecting" &&
        // Solo tiene sentido la cuenta atrás para la partida propia recién encontrada.
        (foundAt && autoMatchId && Date.now() - foundAt < 15 * 60_000 ? (
          <Eta foundAt={foundAt} />
        ) : (
          <p className="muted small">{status.note ?? "Conectando…"}</p>
        ))}
      {status.kind === "error" && <p className="error small">{status.message}</p>}

      {snap && !me && (
        <>
          <p className="small">¿Cuál eres tú? Toca tu héroe.</p>
          {teams.map((t) => (
            <div key={t} className="team-row">
              {snap.players
                .filter((p) => p.team === t)
                .map((p) => {
                  const h = byId.get(p.heroId);
                  return (
                    <button key={keyOf(p)} className="hero" onClick={() => setMeKey(keyOf(p))}>
                      {h && <img src={h.icon} alt="" />}
                      <span>{h?.name ?? `#${p.heroId}`}</span>
                    </button>
                  );
                })}
            </div>
          ))}
        </>
      )}

      {me && snap && (
        <Situation
          snap={snap}
          me={me}
          byId={byId}
          items={items}
          timeS={startS !== null ? gameTimeAt(snap.tick, startS) : null}
        />
      )}

      {me && (
        <>
          <p className="muted small">
            Ítems enemigos (datos del espectador, con retraso)
            {status.kind === "live" && ` · actualizado ${new Date(status.updatedAt).toLocaleTimeString("es")}`}
          </p>
          {[...enemies]
            .sort((a, b) => b.netWorth - a.netWorth)
            .map((p, _, sorted) => {
              const h = byId.get(p.heroId);
              const richest = sorted[0]?.netWorth || 1;
              return (
                <div key={keyOf(p)} className="enemy">
                  {h ? <img className="portrait" src={h.icon} alt="" /> : <span className="portrait" />}
                  <div className="enemy-body">
                    <div className="enemy-head">
                      <span className="enemy-name">{h?.name ?? `#${p.heroId}`}</span>
                      <span className="souls num">{p.netWorth.toLocaleString("es")}</span>
                    </div>
                    {/* Barra relativa al enemigo más rico: de un vistazo, quién va fuerte. */}
                    <div className="nw-bar" aria-hidden>
                      <span style={{ width: `${Math.round((100 * p.netWorth) / richest)}%` }} />
                    </div>
                    <div className="enemy-items">
                      {p.itemIds.map((id, i) => {
                        const it = items.get(id);
                        return it ? (
                          <img
                            key={`${id}-${i}`}
                            className={`item-icon slot-${it.slot}`}
                            src={it.icon}
                            alt={it.name}
                            title={`${it.name} · ${it.cost} almas`}
                          />
                        ) : null;
                      })}
                    </div>
                  </div>
                </div>
              );
            })}
        </>
      )}
    </section>
  );
}

/** Cómo va la partida: ventaja de almas y de qué tipo es el daño que viene. */
function Situation(props: {
  snap: LiveSnapshot;
  me: LivePlayer;
  byId: Map<number, Hero>;
  items: Map<number, Item>;
  /** Segundos de partida en esta instantánea, si ya se conoce el reloj. */
  timeS: number | null;
}) {
  const { snap, me, byId, items, timeS } = props;
  const curve = useAsync(`soul-curve:${me.heroId}`, () => getSoulCurve(me.heroId));
  const bench =
    curve.status === "ready" && timeS !== null ? benchmark(curve.data, timeS, me.netWorth) : null;
  const clock = timeS !== null ? `${Math.floor(timeS / 60)}:${String(Math.floor(timeS % 60)).padStart(2, "0")}` : null;
  const enemies = snap.players.filter((p) => p.team !== me.team);
  const souls = (ps: LivePlayer[]) => ps.reduce((s, p) => s + p.netWorth, 0);
  const lead = souls(snap.players.filter((p) => p.team === me.team)) - souls(enemies);

  const spent = (p: LivePlayer, slot: string) =>
    p.itemIds.reduce((s, id) => s + (items.get(id)?.slot === slot ? (items.get(id)?.cost ?? 0) : 0), 0);
  const profile = damageProfile(
    enemies.map((p) => ({
      heroDamage: p.heroDamage,
      weaponSouls: spent(p, "weapon"),
      spiritSouls: spent(p, "spirit"),
    })),
  );
  const top = [...enemies].sort((a, b) => b.heroDamage - a.heroDamage)[0];
  const weaponPct = profile ? Math.round(profile.weapon * 100) : 50;
  const advice = !profile
    ? null
    : profile.weapon >= 0.6
      ? "Prioriza resistencia a balas."
      : profile.spirit >= 0.6
        ? "Prioriza resistencia a espíritu."
        : "Daño repartido: necesitas las dos resistencias.";

  return (
    <div className="situation">
      <div className="lead">
        <span className="label">Almas del equipo</span>
        <strong className={"big num " + (lead >= 0 ? "good" : "bad")}>
          {lead >= 0 ? "+" : "−"}
          {Math.abs(lead).toLocaleString("es")}
        </strong>
        <span className="label">{lead >= 0 ? "a favor" : "en contra"}</span>
      </div>
      {bench && (
        <div className="lead bench">
          <span className="label">
            Tus almas · min {clock}
            <span className="muted small sub">
              media de {byId.get(me.heroId)?.name ?? "tu héroe"}: {Math.round(bench.avg).toLocaleString("es")} ·
              superas al {Math.min(99, Math.max(1, Math.round(bench.ahead * 100)))}%
            </span>
          </span>
          <strong className={"big num " + (bench.diff >= 0 ? "good" : "bad")}>
            {bench.diff >= 0 ? "+" : "−"}
            {Math.abs(Math.round(bench.diff)).toLocaleString("es")}
          </strong>
        </div>
      )}
      {profile && (
        <div className="dmg">
          <div className="dmg-labels">
            <span className="w">
              <b className="num">{weaponPct}%</b> balas
            </span>
            <span className="label">daño enemigo · estimado</span>
            <span className="s">
              espíritu <b className="num">{100 - weaponPct}%</b>
            </span>
          </div>
          <div
            className="dmg-bar"
            role="img"
            aria-label={`${weaponPct}% balas, ${100 - weaponPct}% espíritu`}
          >
            <span className="weapon" style={{ width: `${weaponPct}%` }} />
            <span className="spirit" style={{ width: `${100 - weaponPct}%` }} />
          </div>
          <p className="advice">
            <strong>{advice}</strong>
            {top && top.heroDamage > 0 && (
              <span className="muted small">
                Quien más daño lleva: {byId.get(top.heroId)?.name ?? `#${top.heroId}`} (
                {top.heroDamage.toLocaleString("es")})
              </span>
            )}
          </p>
        </div>
      )}
    </div>
  );
}

const keyOf = (p: LivePlayer) => (p.accountId > 0 ? `a${p.accountId}` : `h${p.heroId}t${p.team}`);
