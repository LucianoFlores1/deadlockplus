// Paneles de guía para el héroe elegido: la build pública que más gana, el
// orden de habilidades que más gana y la explicación de los números.
import {
  getAbilities,
  getAbilityOrders,
  getBuild,
  getBuildStats,
  type Item,
} from "../api/client";
import { bestFullOrder, rankByWinrate } from "../engine/recommend";
import { useState } from "react";
import { useAsync } from "./useAsync";

const pct = (x: number) => `${(x * 100).toFixed(1)}%`;

const CATEGORY_LABEL: Record<string, string> = {
  "#Citadel_HeroBuilds_EarlyGame": "Inicio",
  "#Citadel_HeroBuilds_MidGame": "Medio",
  "#Citadel_HeroBuilds_LateGame": "Tardío",
};
const categoryLabel = (name: string) =>
  CATEGORY_LABEL[name] ?? name.replace(/^#Citadel_HeroBuilds_/, "");

async function loadBestBuild(heroId: number, heroWr: number) {
  const [stat] = rankByWinrate(await getBuildStats(heroId), heroWr);
  return stat ? { stat, build: await getBuild(heroId, stat.buildId) } : null;
}

/**
 * Qué comprar ahora: lo siguiente de la build que más gana que aún no llevas,
 * más los ítems que mejor rinden contra este equipo. Solo con partida en vivo,
 * que es cuando se sabe qué llevas puesto.
 */
export function NextBuy(props: {
  heroId: number;
  heroWr: number;
  items: Map<number, Item>;
  owned: Set<number>;
  counters: { itemId: number; lift: number }[];
}) {
  const { heroId, heroWr, items, owned, counters } = props;
  const state = useAsync(`next-buy:${heroId}`, () => loadBestBuild(heroId, heroWr));
  if (owned.size === 0) return null;

  const buildIds = state.status === "ready" && state.data ? state.data.build.categories.flatMap((c) => c.itemIds) : [];
  const fromBuild = [...new Set(buildIds)].filter((id) => items.has(id) && !owned.has(id)).slice(0, 3);
  const versus = counters.filter((c) => !owned.has(c.itemId) && !fromBuild.includes(c.itemId)).slice(0, 2);
  if (fromBuild.length + versus.length === 0) return null;

  const row = (id: number, tag: string, good: boolean) => {
    const it = items.get(id)!;
    return (
      <div key={id} className="row">
        <img className={`item-icon slot-${it.slot}`} src={it.icon} alt="" loading="lazy" />
        <span className="grow">
          {it.name}
          <span className="muted small sub">{it.cost.toLocaleString("es")} almas</span>
        </span>
        <span className={"delta " + (good ? "good" : "flat")}>{tag}</span>
      </div>
    );
  };

  return (
    <div className="panel next-buy">
      <h3>
        Tu siguiente compra
        <span className="muted small">según lo que ya llevas en esta partida</span>
      </h3>
      {versus.map((c) => row(c.itemId, `+${(c.lift * 100).toFixed(1)}`, true))}
      {fromBuild.map((id) => row(id, "build", false))}
    </div>
  );
}

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // Sin permiso de portapapeles: copia clásica desde un campo oculto.
    const el = document.createElement("textarea");
    el.value = text;
    el.style.position = "fixed";
    el.style.opacity = "0";
    document.body.appendChild(el);
    el.select();
    const ok = document.execCommand("copy");
    el.remove();
    return ok;
  }
}

/**
 * Lleva la build al juego. Deadlock no deja importar builds desde fuera, pero
 * esta ya es pública: se copia su número y el jugador la busca en la tienda.
 * No se envían teclas ni se toca el juego.
 */
function UseInGame({ buildId }: { buildId: number }) {
  const [copied, setCopied] = useState<number | "error" | null>(null);
  const done = copied === buildId;

  return (
    <div className="use-build">
      <button
        className="ghost"
        onClick={() => void copyText(String(buildId)).then((ok) => setCopied(ok ? buildId : "error"))}
      >
        {done ? `Copiado · ${buildId}` : "Usar en el juego"}
      </button>
      {done && (
        <ol className="small muted">
          <li>En el juego abre la tienda y pulsa «Explorar builds».</li>
          <li>Pestaña «Públicas»: pega el número con Ctrl+V en el buscador.</li>
          <li>Márcala como favorita y pulsa «Usar build».</li>
        </ol>
      )}
      {copied === "error" && (
        <p className="small error">No se pudo copiar. Busca la build número {buildId} a mano.</p>
      )}
    </div>
  );
}

export function BestBuild(props: {
  heroId: number;
  heroWr: number;
  items: Map<number, Item>;
  owned: Set<number>;
}) {
  const { heroId, heroWr, items, owned } = props;
  const state = useAsync(`best-build:${heroId}`, () => loadBestBuild(heroId, heroWr));

  if (state.status !== "ready") {
    return state.status === "error" ? (
      <p className="error small">No se pudo cargar la build con más victorias: {state.error}</p>
    ) : null;
  }
  if (!state.data) return null;
  const { stat, build } = state.data;

  return (
    <div className="panel">
      <h3>
        Build con más victorias
        <span className="muted small">
          gana el {pct(stat.wins / stat.matches)} en {stat.matches.toLocaleString("es")} partidas
        </span>
      </h3>
      <p className="small build-name">{build.name}</p>
      <UseInGame buildId={build.id} />
      {build.categories.map((c, i) => {
        const known = c.itemIds.map((id) => items.get(id)).filter((it): it is Item => !!it);
        if (known.length === 0) return null;
        return (
          <div key={i} className="phase">
            <h4>{categoryLabel(c.name)}</h4>
            <div className="chips">
              {known.map((it, j) => (
                <span
                  key={`${it.id}-${j}`}
                  className={"chip" + (owned.has(it.id) ? " owned" : "")}
                  title={`${it.name} · ${it.cost} almas` + (owned.has(it.id) ? " · ya lo llevas" : "")}
                >
                  <img className={`item-icon slot-${it.slot}`} src={it.icon} alt="" loading="lazy" />
                  {it.name}
                </span>
              ))}
            </div>
          </div>
        );
      })}
    </div>
  );
}

export function AbilityOrder(props: { heroId: number }) {
  const { heroId } = props;
  const state = useAsync(`ability-order:${heroId}`, async () => {
    const [abilities, orders] = await Promise.all([getAbilities(), getAbilityOrders(heroId)]);
    const pick = bestFullOrder(orders);
    return pick ? { abilities, pick } : null;
  });

  if (state.status !== "ready" || !state.data) return null;
  const { abilities, pick } = state.data;
  const steps = pick.order.abilities;
  // Filas en el orden en que se desbloquea cada habilidad.
  const rows = [...new Set(steps)];
  const edge = (pick.winrate - pick.groupWr) * 100;

  return (
    <div className="panel">
      <h3>
        Orden de habilidades
        <span className="muted small">
          el que más gana de principio a fin: {edge >= 0 ? "+" : "−"}
          {Math.abs(edge).toFixed(1)} puntos sobre los demás órdenes completos (
          {pick.order.matches.toLocaleString("es")} partidas)
        </span>
      </h3>
      <div className="skill-grid" style={{ ["--steps" as string]: steps.length }}>
        {rows.map((id) => {
          const a = abilities.get(id);
          let level = 0;
          return (
            <div key={id} className="skill-row">
              <span className="skill-name" title={a?.name}>
                {a?.icon && <img className="ability-icon" src={a.icon} alt="" loading="lazy" />}
                <span>{a?.name ?? `#${id}`}</span>
              </span>
              {steps.map((s, i) => {
                if (s !== id) return <span key={i} className="cell" />;
                level += 1;
                return (
                  <span
                    key={i}
                    className={"cell on" + (level === 1 ? " unlock" : "")}
                    title={`Punto ${i + 1}: ${level === 1 ? "desbloquear" : `mejora ${level - 1}`}`}
                  >
                    {i + 1}
                  </span>
                );
              })}
            </div>
          );
        })}
      </div>
      <p className="muted small skill-legend">
        El número es el orden del punto. Círculo rojo: desbloqueo; punto de tinta: mejora.
      </p>
    </div>
  );
}

export function Help() {
  return (
    <details className="panel help">
      <summary>¿Qué significan los números?</summary>
      <dl className="small">
        <dt>
          <span className="delta good">+1.2</span> / <span className="delta bad">−1.2</span>
        </dt>
        <dd>
          Puntos de porcentaje de victoria respecto a lo normal. En «Enfrentamientos», +1.2 quiere
          decir que tu héroe gana contra ese enemigo 1,2 puntos más de lo que cabría esperar por lo
          fuerte que es cada uno en general. En «Ítems para esta partida», que ese ítem gana 1,2
          puntos más de lo habitual cuando esos enemigos están enfrente.
        </dd>
        <dt>Porcentajes de victoria</dt>
        <dd>
          Partidas ganadas entre partidas jugadas en los últimos 30 días, con todos los rangos
          mezclados. Con pocas partidas el dato se acerca a la media, para que una racha de suerte
          no parezca una ventaja.
        </dd>
        <dt>Build con más victorias</dt>
        <dd>
          La build pública cuyos usuarios más ganan, con al menos 300 partidas. Ojo: parte del
          mérito es de quién la usa, no solo de la build.
        </dd>
        <dt>Daño enemigo: balas o espíritu</dt>
        <dd>
          Estimación. El daño que lleva hecho cada enemigo se reparte según cuántas almas ha gastado
          en ítems de arma o de espíritu. No es el daño real por tipo, que el juego no publica.
        </dd>
      </dl>
    </details>
  );
}
