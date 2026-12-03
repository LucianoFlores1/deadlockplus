// Si un panel falla al pintarse, React desmonta toda la interfaz y la ventana
// queda en blanco. Aquí se contiene el fallo: se muestra qué pasó y el resto sigue.
import { Component, type ReactNode } from "react";

interface Props {
  /** Nombre de la zona, para el mensaje. Sin nombre es la app entera. */
  name?: string;
  children: ReactNode;
}

export class ErrorBoundary extends Component<Props, { error: Error | null }> {
  state = { error: null as Error | null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error) {
    console.error(`Fallo en ${this.props.name ?? "la app"}:`, error);
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <div className={this.props.name ? "panel crash" : "center crash"}>
        <p className="error">
          {this.props.name ? `No se pudo mostrar «${this.props.name}».` : "DeadlockPlus tuvo un fallo."}
        </p>
        <p className="muted small">{error.message}</p>
        <button className="ghost" onClick={() => this.setState({ error: null })}>
          Reintentar
        </button>
      </div>
    );
  }
}
