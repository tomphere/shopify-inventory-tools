'use client';

import {
  AlertOctagon,
  ArrowRight,
  ExternalLink,
  Layers,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react';
import { buildStockGuardUrl } from '@/lib/constants';
import { trackToolEvent } from '@/lib/analytics';
import type { ToolRunResult } from '@/lib/types';

export interface LiveAuditContext {
  riskLevel: ToolRunResult['riskLevel'];
  criticalCount: number;
  warningCount: number;
  totalIssues: number;
  headlineMetric?: { label: string; value: string };
}

export interface StockGuardCtaCardProps {
  slug: string;
  hook?: ToolRunResult['stockGuardHook'];
  variant?: 'inline' | 'banner';
  liveAudit?: LiveAuditContext;
}

const PROOF_PILLS = [
  {
    label: '$0 Sandbox Forever',
    icon: ShieldCheck,
  },
  {
    label: '20% Zero-Out Circuit Breaker',
    icon: ShieldAlert,
  },
  {
    label: '1-Click Rollback & Zero-Write Uninstall',
    icon: RotateCcw,
  },
  {
    label: 'Bundle BOM Sync & Multi-Location Restock',
    icon: Layers,
  },
] as const;

export function StockGuardCtaCard({
  slug,
  hook,
  variant = 'inline',
  liveAudit,
}: StockGuardCtaCardProps) {
  const isBanner = variant === 'banner';
  const riskBadge = hook?.riskBadge ?? 'Automated 24/7 Protection';
  const headline =
    hook?.headline ?? 'Stop Auditing Spreadsheets by Hand Before Every Shopify Import';
  const body =
    hook?.body ??
    'Connect your Shopify store and supplier feeds to StockGuard in under two minutes. Simulate every sync in a $0 Sandbox, auto-halt suspicious N/A or blank zero-outs at the 20% Circuit Breaker, and recover any import with 1-Click Rollback.';

  const utmContent = liveAudit ? `risk_${liveAudit.riskLevel}` : undefined;
  const primaryHref = buildStockGuardUrl(slug, utmContent);
  const pricingHref = buildStockGuardUrl(`${slug}_pricing`, utmContent);

  const handleCtaClick = (ctaVariant: string) => {
    trackToolEvent('stockguard_cta_clicked', {
      tool_slug: slug,
      risk_level: liveAudit?.riskLevel,
      issues_count: liveAudit?.totalIssues,
      critical_count: liveAudit?.criticalCount,
      cta_variant: ctaVariant,
    });
  };

  const liveBannerText = (() => {
    if (!liveAudit) return null;
    const metricPart = liveAudit.headlineMetric
      ? ` · ${liveAudit.headlineMetric.label}: ${liveAudit.headlineMetric.value}`
      : '';
    if (liveAudit.criticalCount > 0) {
      return `Live Diagnostic Alert: ${liveAudit.criticalCount} critical risk${
        liveAudit.criticalCount === 1 ? '' : 's'
      } (${liveAudit.totalIssues} total findings)${metricPart} detected in your data. StockGuard intercepts incidents like this automatically before they touch live Shopify inventory.`;
    }
    if (liveAudit.warningCount > 0) {
      return `Live Diagnostic Alert: ${liveAudit.warningCount} warning${
        liveAudit.warningCount === 1 ? '' : 's'
      }${metricPart} flagged in your data. Automate pre-sync safety checks in StockGuard's Forever Free $0 Sandbox.`;
    }
    return `Clean Audit Verified${metricPart}. Lock in 24/7 automated protection with StockGuard's 20% Zero-Out Circuit Breaker & 1-Click Rollback.`;
  })();

  return (
    <section
      aria-label="StockGuard automated inventory protection"
      className={
        isBanner
          ? 'rounded-2xl border border-emerald-800/60 bg-gradient-to-br from-slate-900 via-slate-900 to-emerald-950 p-6 text-white shadow-lg sm:p-8'
          : 'rounded-2xl border border-emerald-200 bg-gradient-to-br from-emerald-50/90 via-white to-slate-50 p-6 text-slate-900 shadow-sm sm:p-7'
      }
    >
      <div className="flex flex-col gap-5">
        {liveBannerText && !isBanner && (
          <div
            className={`flex items-start gap-2.5 rounded-xl border px-4 py-3 text-xs font-semibold leading-relaxed sm:text-sm ${
              liveAudit?.riskLevel === 'critical'
                ? 'border-rose-200 bg-rose-50 text-rose-900'
                : liveAudit?.riskLevel === 'warning'
                  ? 'border-amber-200 bg-amber-50 text-amber-900'
                  : 'border-emerald-200 bg-emerald-50 text-emerald-900'
            }`}
          >
            <AlertOctagon
              className={`mt-0.5 h-4 w-4 shrink-0 ${
                liveAudit?.riskLevel === 'critical'
                  ? 'text-rose-600'
                  : liveAudit?.riskLevel === 'warning'
                    ? 'text-amber-600'
                    : 'text-emerald-600'
              }`}
              aria-hidden="true"
            />
            <span>{liveBannerText}</span>
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-3">
          <span
            className={
              isBanner
                ? 'inline-flex items-center gap-1.5 rounded-full border border-emerald-500/40 bg-emerald-500/15 px-3 py-1 text-xs font-semibold text-emerald-300'
                : 'inline-flex items-center gap-1.5 rounded-full border border-emerald-200 bg-emerald-100/80 px-3 py-1 text-xs font-semibold text-emerald-800'
            }
          >
            <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{riskBadge}</span>
          </span>

          {hook?.featureHighlight && (
            <span
              className={
                isBanner
                  ? 'text-xs font-medium text-emerald-200/90'
                  : 'text-xs font-medium text-emerald-700'
              }
            >
              {hook.featureHighlight}
            </span>
          )}
        </div>

        <div className="space-y-2">
          <h3
            className={
              isBanner
                ? 'text-xl font-bold tracking-tight text-white sm:text-2xl'
                : 'text-lg font-bold tracking-tight text-slate-900 sm:text-xl'
            }
          >
            {headline}
          </h3>
          <p
            className={
              isBanner
                ? 'max-w-3xl text-sm leading-relaxed text-slate-300 sm:text-base'
                : 'max-w-3xl text-sm leading-relaxed text-slate-600'
            }
          >
            {body}
          </p>
        </div>

        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
          {PROOF_PILLS.map((pill) => {
            const Icon = pill.icon;
            return (
              <div
                key={pill.label}
                className={
                  isBanner
                    ? 'flex items-center gap-2 rounded-lg border border-slate-700/80 bg-slate-800/70 px-3 py-2 text-xs font-medium text-slate-100'
                    : 'flex items-center gap-2 rounded-lg border border-slate-200/90 bg-white px-3 py-2 text-xs font-medium text-slate-700 shadow-sm'
                }
              >
                <Icon
                  className={
                    isBanner
                      ? 'h-4 w-4 shrink-0 text-emerald-400'
                      : 'h-4 w-4 shrink-0 text-emerald-600'
                  }
                  aria-hidden="true"
                />
                <span>{pill.label}</span>
              </div>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center gap-3 pt-1">
          <a
            href={primaryHref}
            target="_blank"
            rel="noopener noreferrer"
            onClick={() => handleCtaClick(`${variant}_primary_sandbox`)}
            className="inline-flex items-center justify-center gap-2 rounded-xl bg-emerald-600 px-5 py-2.5 text-sm font-semibold text-white shadow-sm transition-all hover:bg-emerald-500 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 focus-visible:ring-offset-2"
          >
            <span>Start Free $0 Sandbox Plan →</span>
          </a>

          <a
            href={pricingHref}
            target="_blank"
            rel="noopener noreferrer"
            onClick={() => handleCtaClick(`${variant}_secondary_pricing`)}
            className={
              isBanner
                ? 'inline-flex items-center gap-1.5 rounded-xl border border-slate-600 px-4 py-2.5 text-sm font-medium text-slate-200 transition-colors hover:border-slate-400 hover:text-white'
                : 'inline-flex items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-medium text-slate-700 transition-colors hover:border-slate-400 hover:text-slate-900'
            }
          >
            <span>Explore StockGuard ($19–$79/mo)</span>
            <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
            <ArrowRight className="sr-only" aria-hidden="true" />
          </a>
        </div>
      </div>
    </section>
  );
}

export default StockGuardCtaCard;
