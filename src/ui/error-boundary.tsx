// error-boundary.tsx - Preact error boundary component

import { Component } from 'preact';

interface ErrorBoundaryProps {
  children: preact.ComponentChildren;
}

interface ErrorBoundaryState {
  hasError: boolean;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false };
  }

  static getDerivedStateFromError(): Partial<ErrorBoundaryState> {
    return { hasError: true };
  }

  componentDidCatch(error: Error): void {
    console.error('[DSO] ErrorBoundary caught:', error);
  }

  private handleReload = (): void => {
    this.setState({ hasError: false });
  };

  render() {
    if (this.state.hasError) {
      return (
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            gap: '12px',
            padding: '24px 16px',
            fontFamily:
              "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif",
            fontSize: '13px',
            color: '#e0e0e0',
            background: '#111',
            minHeight: '200px',
            textAlign: 'center',
          }}
        >
          <div
            style={{
              width: '32px',
              height: '32px',
              borderRadius: '50%',
              background: 'rgba(239, 68, 68, 0.12)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              fontSize: '18px',
              color: '#ef4444',
            }}
          >
            !
          </div>
          <div style={{ fontSize: '14px', fontWeight: 600 }}>Something went wrong</div>
          <div
            style={{
              fontSize: '12px',
              color: '#999',
              maxWidth: '240px',
              lineHeight: 1.5,
            }}
          >
            An unexpected error occurred while rendering the panel.
          </div>
          <button
            onClick={this.handleReload}
            style={{
              marginTop: '4px',
              padding: '7px 16px',
              background: '#4f8cff',
              border: 'none',
              borderRadius: '6px',
              color: '#fff',
              fontSize: '13px',
              fontWeight: 500,
              cursor: 'pointer',
              fontFamily: 'inherit',
            }}
          >
            Reload Panel
          </button>
        </div>
      );
    }

    return this.props.children;
  }
}
