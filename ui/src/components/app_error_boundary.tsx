import { Component, type ReactNode } from "react";
import { useI18n } from "../lib/i18n";
import { PageLoadErrorBanner } from "./page_load_error_banner";

type AppErrorBoundaryProps = {
  children: ReactNode;
  /** Pass null for optional content that should disappear if it fails. */
  fallback?: ReactNode;
  /** A new value tries the children again, for example after navigation. */
  resetKey?: string;
};

export class AppErrorBoundary extends Component<AppErrorBoundaryProps, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidUpdate(previous: AppErrorBoundaryProps) {
    if (this.state.failed && previous.resetKey !== this.props.resetKey) {
      this.setState({ failed: false });
    }
  }

  render() {
    const { children, fallback = <AppErrorNotice /> } = this.props;
    return this.state.failed ? fallback : children;
  }
}

function AppErrorNotice() {
  const { t } = useI18n();
  return (
    <div className="mx-auto w-[calc(100%-2rem)] max-w-[1500px]">
      <PageLoadErrorBanner
        message={t("errors.internal", "Something went wrong. Try again.")}
        // React caches a failed lazy import, so only a reload can fetch the page again.
        onRetry={() => window.location.reload()}
        retryLabel={t("common.refresh", "Refresh")}
        retrying={false}
      />
    </div>
  );
}
