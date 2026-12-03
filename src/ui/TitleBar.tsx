// Barra propia de la ventana de escritorio: sin el marco de Windows, hace falta
// algo por donde arrastrarla, ocultarla y cerrarla.
import { useEffect, useState } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";

const OPACITY_KEY = "dlp:opacity";
const MIN_OPACITY = 35;

function loadOpacity(): number {
  try {
    const v = Number(localStorage.getItem(OPACITY_KEY));
    if (v >= MIN_OPACITY && v <= 100) return v;
  } catch {
    // Sin almacenamiento: valor por defecto.
  }
  return 80;
}

export function TitleBar() {
  const [opacity, setOpacity] = useState(loadOpacity);
  const [hotkey, setHotkey] = useState<string | null>(null);

  useEffect(() => {
    document.documentElement.style.setProperty("--alpha", String(opacity / 100));
    // Con el juego asomando por detrás, el texto pequeño necesita más contraste.
    document.documentElement.classList.toggle("see-through", opacity < 100);
    try {
      localStorage.setItem(OPACITY_KEY, String(opacity));
    } catch {
      // No pasa nada si no se puede guardar.
    }
  }, [opacity]);

  useEffect(() => {
    if (isTauri()) invoke<string | null>("hotkey_label").then(setHotkey).catch(() => {});
  }, []);

  if (!isTauri()) return null;
  const win = getCurrentWindow();
  const back = hotkey ? `vuelve con ${hotkey}` : "vuelve desde el icono junto al reloj";

  return (
    <div className="titlebar" data-tauri-drag-region>
      <span className="muted small" data-tauri-drag-region>
        {hotkey ? `${hotkey} muestra / oculta` : "Sin atajo libre: usa el icono junto al reloj"}
      </span>
      <label className="muted small opacity">
        Opacidad
        <input
          type="range"
          min={MIN_OPACITY}
          max={100}
          step={5}
          value={opacity}
          onChange={(e) => setOpacity(Number(e.target.value))}
        />
      </label>
      <button className="ghost" onClick={() => void win.hide()} title={`Ocultar (${back})`} aria-label="Ocultar">
        —
      </button>
      <button className="ghost" onClick={() => void win.close()} title="Salir de DeadlockPlus (para solo ocultarlo usa —)" aria-label="Cerrar">
        ×
      </button>
    </div>
  );
}
