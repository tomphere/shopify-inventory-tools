export type ToolAnalyticsEvent =
  | 'tool_sample_loaded'
  | 'tool_diagnostic_run'
  | 'tool_csv_downloaded'
  | 'tool_csv_copied'
  | 'stockguard_cta_clicked';

export interface AnalyticsPayload {
  tool_slug: string;
  risk_level?: 'critical' | 'warning' | 'healthy';
  issues_count?: number;
  critical_count?: number;
  cta_variant?: string;
}

declare global {
  interface Window {
    gtag?: (...args: unknown[]) => void;
    plausible?: (eventName: string, opts?: { props?: Record<string, string | number> }) => void;
  }
}

export function trackToolEvent(event: ToolAnalyticsEvent, payload: AnalyticsPayload): void {
  if (typeof window === 'undefined') return;

  const props: Record<string, string | number> = {
    tool_slug: payload.tool_slug,
  };
  if (payload.risk_level) props.risk_level = payload.risk_level;
  if (typeof payload.issues_count === 'number') props.issues_count = payload.issues_count;
  if (typeof payload.critical_count === 'number') props.critical_count = payload.critical_count;
  if (payload.cta_variant) props.cta_variant = payload.cta_variant;

  try {
    if (typeof window.gtag === 'function') {
      window.gtag('event', event, props);
    }
    if (typeof window.plausible === 'function') {
      window.plausible(event, { props });
    }
  } catch {
    // Privacy-first no-op if blocked by ad blockers or offline
  }
}
