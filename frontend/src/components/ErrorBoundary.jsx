import { Component } from 'react';
import { AlertTriangle, RefreshCw } from 'lucide-react';

export default class ErrorBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error) {
    return {
      hasError: true,
      message: error?.message || 'An unexpected UI rendering error occurred.'
    };
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="page-main" style={{ paddingTop: '4rem', maxWidth: '640px' }}>
          <div className="card" role="alert">
            <div className="row-inline" style={{ marginBottom: '0.65rem' }}>
              <AlertTriangle size={20} style={{ color: 'var(--missing)' }} />
              <h2 style={{ margin: 0 }}>Console View Recovered Safely</h2>
            </div>
            <p className="muted" style={{ marginTop: 0 }}>
              {this.state.message}
            </p>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => {
                this.setState({ hasError: false, message: '' });
                window.location.assign('/');
              }}
            >
              <RefreshCw size={14} /> Reload Console
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
