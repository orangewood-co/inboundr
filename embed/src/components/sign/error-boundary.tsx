import { Component, type ReactNode } from "react"

interface ErrorBoundaryProps {
  children: ReactNode
  /** Shown in place of `children` after they throw; `reset` mounts them again. */
  fallback: (reset: () => void) => ReactNode
}

interface ErrorBoundaryState {
  failed: boolean
}

/**
 * Keeps a render error from unmounting the whole page. React reports the
 * error to the console on its own.
 */
export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { failed: false }

  static getDerivedStateFromError(): ErrorBoundaryState {
    return { failed: true }
  }

  reset = () => this.setState({ failed: false })

  render() {
    return this.state.failed ? this.props.fallback(this.reset) : this.props.children
  }
}
