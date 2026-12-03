import { useEffect, useMemo, useState } from "react";
import {
  getCounters,
  getHeroBase,
  getHeroes,
  getItemStats,
  getItems,
  type Hero,
  type Item,
} from "../api/client";
import { ErrorBoundary } from "./ErrorBoundary";
import { AbilityOrder, BestBuild, Help, NextBuy } from "./Guides";
import {
  baseWr,
  matchup,
  popularBuild,
  recommendCounterItems,
  suggestPicks,
  type Phase,
} from "../engine/recommend";
import { parseLogStamp, useGameStatus, type GameStatus } from "../native/game";
import { LivePanel } from "./Live";
import { TitleBar } from "./TitleBar";
import { useAsync } from "./useAsync";

const ENEMY_SLOTS = 6;
const STORAGE_KEY = "dlp:picks";

interface Picks {
  me: number | null;
  enemies: (number | null)[];
}

const emptyPicks = (): Picks => ({ me: null, enemies: Array(ENEMY_SLOTS).fill(null) });

function loadPicks(): Picks {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const p = JSON.parse(raw) as Picks;
      if (Array.isArray(p.enemies) && p.enemies.length === ENEMY_SLOTS) return p;
    }
  } catch {
    // Sin almacenamiento o dato corrupto: empezamos de cero.
  }
  return emptyPicks();
}

/** Slot activo: "me" o índice de enemigo. */
type Slot = "me" | number;

const pts = (x: number) => `${x >= 0 ? "+" : "−"}${Math.abs(x * 100).toFixed(1)}`;
const pct = (x: number) => `${(x * 100).toFixed(1)}%`;
const minute = (s: number) => `min ${Math.round(s / 60)}`;
const PHASE_LABEL: Record<Phase, string> = { early: "Inicio", mid: "Medio", late: "Tardío" };

export function App() {
  const [picks, setPicks] = useState<Picks>(loadPicks);
  const [slot, setSlot] = useState<Slot>("me");
  const [filter, setFilter] = useState("");
  const game = useGameStatus();
  /** Con el plantel llegando solo, el selector de héroes sobra y se pliega. */
  const [compact, setCompact] = useState(false);
  /** Ítems que ya llevo, según la partida en vivo (vacío en modo manual). */
  const [owned, setOwned] = useState<number[]>([]);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(picks));
    } catch {
      // No pasa nada si no se puede guardar.
    }
  }, [picks]);

  const core = useAsync("core", async () => {
    const [heroes, items, base, counters] = await Promise.all([
      getHeroes(),
      getItems(),
      getHeroBase(),
      getCounters(),
    ]);
    return { heroes, items, base, counters, byId: new Map(heroes.map((h) => [h.id, h])) };
  });

  const enemies = useMemo(
    () => picks.enemies.filter((e): e is number => e !== null),
    [picks.enemies],
  );

  const itemKey = picks.me !== null ? `${picks.me}|${[...enemies].sort().join(",")}` : null;
  const itemData = useAsync(itemKey, async () => {
    const me = picks.me!;
    const [baseline, ...vs] = await Promise.all([
      getItemStats(me),
      ...enemies.map((e) => getItemStats(me, e)),
    ]);
    return { baseline: baseline!, against: enemies.map((enemyId, i) => ({ enemyId, rows: vs[i]! })) };
  });

  function assign(heroId: number) {
    setPicks((p) => {
      // Un héroe solo puede estar en un sitio: lo quitamos de donde estuviera.
      const me = p.me === heroId ? null : p.me;
      const en = p.enemies.map((e) => (e === heroId ? null : e));
      if (slot === "me") return { me: heroId, enemies: en };
      en[slot] = heroId;
      return { me, enemies: en };
    });
    // Avanzar al siguiente hueco enemigo libre.
    setSlot((s) => {
      const en = picks.enemies.map((e, i) => (i === s ? heroId : e === heroId ? null : e));
      const start = s === "me" ? 0 : s + 1;
      for (let k = 0; k < ENEMY_SLOTS; k++) {
        const i = (start + k) % ENEMY_SLOTS;
        if (en[i] === null || en[i] === undefined) return i;
      }
      return s;
    });
  }

  function clear(s: Slot) {
    setPicks((p) =>
      s === "me"
        ? { ...p, me: null }
        : { ...p, enemies: p.enemies.map((e, i) => (i === s ? null : e)) },
    );
    setSlot(s);
  }

  if (core.status === "loading" || core.status === "idle") {
    return <div className="center muted">Cargando datos de Deadlock…</div>;
  }
  if (core.status === "error") {
    return (
      <div className="center">
        <p>No se pudieron cargar los datos.</p>
        <p className="muted">{core.error}</p>
        <button onClick={() => location.reload()}>Reintentar</button>
      </div>
    );
  }

  const { heroes, items, base, counters, byId } = core.data;
  const me = picks.me;
  const q = filter.trim().toLowerCase();
  const shown = q ? heroes.filter((h) => h.name.toLowerCase().includes(q)) : heroes;
  const used = new Set<number>([...(me !== null ? [me] : []), ...enemies]);
  const ownedSet = new Set(owned);

  return (
    <div className="app">
      <TitleBar />
      <header className="top">
        <h1>
          Deadlock<span>Plus</span>
        </h1>
        <div className="top-actions">
          <button className="ghost" onClick={() => setCompact((c) => !c)} aria-pressed={!compact}>
            {compact ? "Elegir héroes" : "Ocultar héroes"}
          </button>
          <button
            className="ghost"
            onClick={() => (setPicks(emptyPicks()), setSlot("me"), setCompact(false), setOwned([]))}
          >
            Nueva partida
          </button>
        </div>
      </header>

      {game && <GameBar game={game} />}

      <ErrorBoundary name="En vivo">
      <LivePanel
        byId={byId}
        items={items}
        autoMatchId={game && !game.ended ? game.matchId : null}
        myAccountId={game?.accountId}
        foundAt={parseLogStamp(game?.matchFoundAt ?? null)}
        onRoster={(liveMe, liveEnemies, myItems) => {
          setOwned(myItems);
          setPicks({
            me: liveMe,
            enemies: Array.from({ length: ENEMY_SLOTS }, (_, i) => liveEnemies[i] ?? null),
          });
          setCompact(true);
        }}
      />
      </ErrorBoundary>

      {!compact && <section className="slots">
        <div className="slot-group">
          <h2>Tú</h2>
          <SlotButton
            hero={me !== null ? byId.get(me) : undefined}
            active={slot === "me"}
            onSelect={() => setSlot("me")}
            onClear={() => clear("me")}
            mine
          />
        </div>
        <div className="slot-group">
          <h2>Equipo enemigo</h2>
          <div className="slot-row">
            {picks.enemies.map((e, i) => (
              <SlotButton
                key={i}
                hero={e !== null ? byId.get(e) : undefined}
                active={slot === i}
                onSelect={() => setSlot(i)}
                onClear={() => clear(i)}
              />
            ))}
          </div>
        </div>
      </section>}

      <main className={compact ? "cols compact" : "cols"}>
        {!compact && <section className="picker">
          <input
            type="search"
            placeholder={slot === "me" ? "Elige tu héroe…" : `Enemigo ${slot + 1}…`}
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            aria-label="Buscar héroe"
          />
          <div className="grid">
            {shown.map((h) => (
              <button
                key={h.id}
                className={"hero" + (used.has(h.id) ? " used" : "")}
                onClick={() => (assign(h.id), setFilter(""))}
                title={h.name}
              >
                <img src={h.icon} alt="" loading="lazy" />
                <span>{h.name}</span>
              </button>
            ))}
            {shown.length === 0 && <p className="muted">Ningún héroe coincide.</p>}
          </div>
        </section>}

        <section className="results">
          {me === null && enemies.length === 0 && (
            <p className="hint">
              Elige tu héroe y los enemigos que vayas viendo. Las recomendaciones se actualizan con
              cada pick.
            </p>
          )}

          {me === null && enemies.length > 0 && (
            <Panel title="Mejores picks contra este equipo">
              {suggestPicks(heroes.map((h) => h.id), enemies, base, counters)
                .slice(0, 8)
                .map((p) => {
                  const h = byId.get(p.heroId)!;
                  return (
                    <button key={p.heroId} className="row clickable" onClick={() => (setSlot("me"), setPicks((x) => ({ ...x, me: p.heroId })))}>
                      <img src={h.icon} alt="" />
                      <span className="grow">{h.name}</span>
                      <span className="muted small">base {pct(p.baseWr)}</span>
                      <Delta value={p.counterEdge} />
                      <strong className="num">{pct(p.expectedWr)}</strong>
                    </button>
                  );
                })}
            </Panel>
          )}

          {me !== null && enemies.length > 0 && (
            <Panel title="Enfrentamientos" note="puntos de winrate frente a lo esperado">
              {enemies
                .map((e) => matchup(me, e, base, counters))
                .sort((a, b) => a.delta - b.delta)
                .map((m) => {
                  const h = byId.get(m.enemyId)!;
                  return (
                    <div key={m.enemyId} className="row">
                      <img src={h.icon} alt="" />
                      <span className="grow">{h.name}</span>
                      <span className="muted small">{pct(m.winrate)}</span>
                      <Delta value={m.delta} />
                    </div>
                  );
                })}
            </Panel>
          )}

          {me !== null && (
            <ItemPanels
              state={itemData}
              heroMatches={base.get(me)?.matches ?? 0}
              items={items}
              byId={byId}
              hasEnemies={enemies.length > 0}
              heroId={me}
              heroWr={baseWr(base, me)}
              owned={ownedSet}
            />
          )}

          {me !== null && (
            <ErrorBoundary name="Build con más victorias">
              <BestBuild heroId={me} heroWr={baseWr(base, me)} items={items} owned={ownedSet} />
            </ErrorBoundary>
          )}
          {me !== null && (
            <ErrorBoundary name="Orden de habilidades">
              <AbilityOrder heroId={me} />
            </ErrorBoundary>
          )}
          <Help />
        </section>
      </main>

      <footer className="muted small">
        Datos de <a href="https://deadlock-api.com" target="_blank" rel="noreferrer">deadlock-api.com</a>{" "}
        (últimos 30 días). DeadlockPlus no está afiliado a Valve.
      </footer>
    </div>
  );
}

function ItemPanels(props: {
  state: ReturnType<typeof useAsync<{ baseline: import("../engine/recommend").ItemRow[]; against: import("../engine/recommend").ItemAgainst[] }>>;
  heroMatches: number;
  items: Map<number, Item>;
  byId: Map<number, Hero>;
  hasEnemies: boolean;
  heroId: number;
  heroWr: number;
  owned: Set<number>;
}) {
  const { state, heroMatches, items, byId, hasEnemies, heroId, heroWr, owned } = props;
  if (state.status === "loading" || state.status === "idle") {
    return <p className="muted">Calculando ítems…</p>;
  }
  if (state.status === "error") {
    return <p className="error">No se pudieron cargar los ítems: {state.error}</p>;
  }
  const known = state.data.baseline.filter((r) => items.has(r.itemId));
  const counters = recommendCounterItems(known, state.data.against, heroMatches)
    .filter((r) => r.lift > 0.004 && items.has(r.itemId))
    .slice(0, 8);
  const build = popularBuild(known, heroMatches);

  return (
    <>
      <NextBuy heroId={heroId} heroWr={heroWr} items={items} owned={owned} counters={counters} />

      {hasEnemies && (
        <Panel title="Ítems para esta partida" note="rinden más de lo normal contra estos enemigos">
          {counters.length === 0 && (
            <p className="muted">Ningún ítem destaca contra esta composición; sigue la build habitual.</p>
          )}
          {counters.map((r) => {
            const it = items.get(r.itemId)!;
            const vs = r.bestAgainst ? byId.get(r.bestAgainst.enemyId) : undefined;
            return (
              <div key={r.itemId} className={"row" + (owned.has(r.itemId) ? " owned" : "")}>
                <ItemIcon item={it} />
                <span className="grow">
                  {it.name}
                  {owned.has(r.itemId) && " ✓"}
                  <span className="muted small sub">
                    {it.cost.toLocaleString("es")} almas · {minute(r.avgBuyTimeS)}
                    {vs ? ` · sobre todo vs ${vs.name}` : ""}
                  </span>
                </span>
                <Delta value={r.lift} />
              </div>
            );
          })}
        </Panel>
      )}

      <Panel title="Build habitual" note="lo más comprado en este héroe">
        {(Object.keys(build) as Phase[]).map((phase) => (
          <div key={phase} className="phase">
            <h4>{PHASE_LABEL[phase]}</h4>
            <div className="chips">
              {build[phase].map((b) => {
                const it = items.get(b.itemId)!;
                return (
                  <span
                    key={b.itemId}
                    className="chip"
                    title={`${it.name} · ${it.cost} almas · lo compra el ${pct(b.pickRate)} · gana ${pct(b.winrate)}`}
                  >
                    <ItemIcon item={it} />
                    {it.name}
                  </span>
                );
              })}
            </div>
          </div>
        ))}
      </Panel>
    </>
  );
}

const STATE_LABEL: Record<string, string> = {
  WaitingForPlayersToJoin: "esperando jugadores",
  HeroSelection: "selección de héroe",
  MatchIntro: "presentación",
  WaitForMapToLoad: "cargando mapa",
  PreGameWait: "a punto de empezar",
  GameInProgress: "en juego",
  PostGame: "terminada",
};

/** Lo que la app ha detectado sola en el log del juego. */
function GameBar({ game }: { game: GameStatus }) {
  if (!game.logFound) {
    return (
      <p className="muted small">
        No encuentro el registro de Deadlock. Añade <code>-condebug</code> a las opciones de
        lanzamiento en Steam y abre el juego.
      </p>
    );
  }
  if (game.matchId === null) {
    return (
      <p className="gamebar">
        <span className="tag">Deadlock</span>
        <span className="state waiting">esperando partida</span>
      </p>
    );
  }
  const label = game.state ? (STATE_LABEL[game.state] ?? game.state) : "partida encontrada";
  return (
    <p className="gamebar">
      <span className="tag">Partida</span>
      <span className="num">{game.matchId}</span>
      <span className={"state" + (game.ended ? " ended" : "")}>{label}</span>
    </p>
  );
}

function Panel(props: { title: string; note?: string; children: React.ReactNode }) {
  return (
    <div className="panel">
      <h3>
        {props.title}
        {props.note && <span className="muted small">{props.note}</span>}
      </h3>
      {props.children}
    </div>
  );
}

function Delta({ value }: { value: number }) {
  const cls = value > 0.003 ? "good" : value < -0.003 ? "bad" : "flat";
  return <span className={`delta num ${cls}`}>{pts(value)}</span>;
}

function ItemIcon({ item }: { item: Item }) {
  return <img className={`item-icon slot-${item.slot}`} src={item.icon} alt="" loading="lazy" />;
}

function SlotButton(props: {
  hero: Hero | undefined;
  active: boolean;
  mine?: boolean;
  onSelect: () => void;
  onClear: () => void;
}) {
  const { hero, active, mine, onSelect, onClear } = props;
  return (
    <div className={"slot" + (active ? " active" : "") + (mine ? " mine" : "")}>
      <button className="slot-main" onClick={onSelect} aria-pressed={active}>
        {hero ? <img src={hero.icon} alt="" /> : <span className="plus">+</span>}
        <span className="slot-name">{hero?.name ?? (mine ? "Tu héroe" : "Vacío")}</span>
      </button>
      {hero && (
        <button className="slot-clear" onClick={onClear} aria-label={`Quitar ${hero.name}`}>
          ×
        </button>
      )}
    </div>
  );
}
