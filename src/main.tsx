import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./ui/App";
import { ErrorBoundary } from "./ui/ErrorBoundary";
// Tipografías empaquetadas con la app: funciona sin conexión y sin pedir nada a terceros.
// Expediente: rótulo de imprenta antigua, máquina de escribir, anotación a mano y texto corrido legible.
import "@fontsource/im-fell-english-sc/latin-400";
import "@fontsource/courier-prime/latin-400";
import "@fontsource/courier-prime/latin-700";
import "@fontsource/special-elite/latin-400";
import "@fontsource/caveat/latin-600";
import "@fontsource/caveat/latin-700";
import "@fontsource/barlow-semi-condensed/latin-400";
import "@fontsource/barlow-semi-condensed/latin-500";
import "@fontsource/barlow-semi-condensed/latin-600";
import "./ui/styles.css";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </StrictMode>,
);
