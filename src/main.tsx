import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./ui/App";
import { ErrorBoundary } from "./ui/ErrorBoundary";
// Tipografías empaquetadas con la app: funciona sin conexión y sin pedir nada a terceros.
import "@fontsource/big-shoulders-display/latin-600";
import "@fontsource/big-shoulders-display/latin-800";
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
