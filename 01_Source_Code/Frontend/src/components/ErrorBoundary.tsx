import { Component, type ErrorInfo, type ReactNode } from 'react';

interface ErrorBoundaryProps {
  children: ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = {
    hasError: false,
    message: '',
  };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      message: error.message || 'An unexpected rendering error occurred.',
    };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('NyayaFlow UI ErrorBoundary caught error:', error, info.componentStack);
  }

  private handleReset = (): void => {
    this.setState({ hasError: false, message: '' });
  };

  private handleReload = (): void => {
    window.location.reload();
  };

  render(): ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }

    return (
      <div className="min-h-screen flex items-center justify-center bg-[#F4F3F0] text-[#1E1E1C] p-6 orb-atmosphere">
        <div className="tactile-panel rounded-2xl max-w-lg w-full p-8 space-y-5">
          <div className="space-y-2">
            <p className="text-xs font-mono font-semibold text-[#B91C1C]">Display Interrupted</p>
            <h1 className="text-2xl font-serif-editorial font-medium text-[#1E1E1C]">
              NyayaFlow hit an unexpected view error
            </h1>
            <p className="text-sm text-[#55544F] leading-relaxed">
              {this.state.message}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-3 pt-1">
            <button
              type="button"
              onClick={this.handleReset}
              className="tactile-btn-primary px-4 py-2 text-xs font-medium rounded-full"
            >
              Try Again
            </button>
            <button
              type="button"
              onClick={this.handleReload}
              className="tactile-btn-secondary px-4 py-2 text-xs font-medium rounded-full"
            >
              Reload Page
            </button>
          </div>
        </div>
      </div>
    );
  }
}
