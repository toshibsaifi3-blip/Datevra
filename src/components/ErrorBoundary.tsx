import { Component, type ErrorInfo, type ReactNode } from "react";

interface ErrorBoundaryProps {
  children: ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
}

/**
 * Top-level render error boundary so an unexpected UI exception shows a calm
 * Datevra recovery screen instead of a blank page. Never exposes stack traces.
 */
export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { hasError: false };

  static getDerivedStateFromError(): ErrorBoundaryState {
    return { hasError: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error("[ErrorBoundary] Unhandled render error:", error.message, info.componentStack);
  }

  private handleReload = () => {
    window.location.reload();
  };

  render(): ReactNode {
    if (this.state.hasError) {
      return (
        <main className="min-h-screen flex items-center justify-center px-6 py-16 bg-obsidian text-ivory">
          <div className="glass-strong max-w-md w-full rounded-3xl p-8 text-center space-y-4">
            <p className="text-xs uppercase tracking-[0.26em] text-rosegold">Datevra</p>
            <h1 className="font-display text-3xl text-gradient-gold">Something went wrong</h1>
            <p className="text-sm text-mist leading-relaxed">
              We hit an unexpected error while loading this page. Please refresh to continue.
            </p>
            <div className="flex flex-wrap justify-center gap-3 pt-2">
              <button
                type="button"
                onClick={this.handleReload}
                className="btn-gold rounded-full px-6 py-2.5 text-sm font-semibold"
              >
                Refresh page
              </button>
              <a
                href="/"
                className="btn-ghost rounded-full px-6 py-2.5 text-sm font-medium"
              >
                Go home
              </a>
            </div>
          </div>
        </main>
      );
    }
    return this.props.children;
  }
}
