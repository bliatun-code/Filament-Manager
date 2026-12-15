import { PageRetryBanner, type PageRetryProps } from "./page_load_error_banner";

export function PageDataFallbackBanner(props: PageRetryProps) {
  return <PageRetryBanner {...props} tone="warning" />;
}
