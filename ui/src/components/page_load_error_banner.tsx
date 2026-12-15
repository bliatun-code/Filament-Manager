import { RefreshCw } from "lucide-react";
import { FeedbackIcon } from "./feedback_content";
import { FeedbackBanner } from "./feedback_banner";
import { PageHeaderButton } from "./page_header_button";

export type PageRetryProps = {
  message: string;
  onRetry: () => void;
  retryDisabled?: boolean;
  retryLabel: string;
  retrying: boolean;
};

export function PageLoadErrorBanner(props: PageRetryProps) {
  return <PageRetryBanner {...props} tone="danger" />;
}

export function PageRetryBanner({
  tone,
  message,
  onRetry,
  retryDisabled = false,
  retryLabel,
  retrying,
}: PageRetryProps & { tone: "danger" | "warning" }) {
  return (
    <FeedbackBanner tone={tone} className="mt-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <span className="min-w-0 flex-[1_1_16rem]">{message}</span>
        <PageHeaderButton
          aria-busy={retrying}
          className="inline-flex max-w-full items-center gap-2 whitespace-normal"
          disabled={retryDisabled || retrying}
          onClick={onRetry}
          responsive={false}
          title={retryLabel}
          variant="soft"
        >
          {retrying ? <FeedbackIcon kind="loading" compact /> : <RefreshCw aria-hidden="true" size={16} className="shrink-0" />}
          {retryLabel}
        </PageHeaderButton>
      </div>
    </FeedbackBanner>
  );
}
