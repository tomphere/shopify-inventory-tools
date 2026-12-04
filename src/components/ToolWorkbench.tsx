'use client';

import { useMemo, useState, type ChangeEvent, type DragEvent } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  Download,
  FileSpreadsheet,
  Lock,
  Play,
  RotateCcw,
  ShieldAlert,
  Upload,
  Zap,
} from 'lucide-react';
import { getToolBySlug } from '@/tools';
import { trackToolEvent } from '@/lib/analytics';
import type { DiagnosticIssue, ToolRunResult } from '@/lib/types';
import { StockGuardCtaCard } from './StockGuardCtaCard';

export interface ToolWorkbenchProps {
  slug: string;
}

type IssueFilter = 'all' | 'critical' | 'warning' | 'info';

function buildInitialValues(slug: string): Record<string, string | number> {
  const tool = getToolBySlug(slug);
  if (!tool) return {};
  const init: Record<string, string | number> = {};
  for (const field of tool.inputs) {
    if (field.defaultValue !== undefined) {
      init[field.id] = field.defaultValue;
    } else if (field.type === 'select' && field.options && field.options.length > 0) {
      init[field.id] = field.options[0].value;
    } else if (field.type === 'number') {
      init[field.id] = 0;
    } else {
      init[field.id] = '';
    }
  }
  return init;
}

export function ToolWorkbench({ slug }: ToolWorkbenchProps) {
  const tool = useMemo(() => getToolBySlug(slug), [slug]);
  const [values, setValues] = useState<Record<string, string | number>>(() =>
    buildInitialValues(slug),
  );
  const [result, setResult] = useState<ToolRunResult | null>(null);
  const [durationMs, setDurationMs] = useState<number | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [issueFilter, setIssueFilter] = useState<IssueFilter>('all');
  const [copiedPrimary, setCopiedPrimary] = useState(false);
  const [dragFieldId, setDragFieldId] = useState<string | null>(null);

  if (!tool) {
    return (
      <div className="rounded-2xl border border-rose-200 bg-rose-50 p-6 text-rose-800">
        Tool configuration not found for slug: <code>{slug}</code>
      </div>
    );
  }

  const executeTool = (nextValues: Record<string, string | number>) => {
    setErrorMsg(null);
    try {
      const start = performance.now();
      const output = tool.run(nextValues);
      const elapsed = Math.max(0.1, performance.now() - start);
      setResult(output);
      setDurationMs(elapsed);
      setIssueFilter('all');
      const criticalCount = output.issues.filter((i) => i.severity === 'critical').length;
      trackToolEvent('tool_diagnostic_run', {
        tool_slug: slug,
        risk_level: output.riskLevel,
        issues_count: output.issues.length,
        critical_count: criticalCount,
      });
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : 'Unable to parse input data. Please verify CSV headers or load the sample data.',
      );
    }
  };

  const handleLoadSample = () => {
    const merged: Record<string, string | number> = {
      ...buildInitialValues(slug),
      ...tool.sampleData,
    };
    setValues(merged);
    trackToolEvent('tool_sample_loaded', { tool_slug: slug });
    executeTool(merged);
  };

  const handleReset = () => {
    setValues(buildInitialValues(slug));
    setResult(null);
    setDurationMs(null);
    setErrorMsg(null);
    setIssueFilter('all');
  };

  const handleFieldChange = (id: string, nextVal: string | number) => {
    setValues((prev) => ({
      ...prev,
      [id]: nextVal,
    }));
  };

  const handleFileUpload = (fieldId: string, file: File | undefined) => {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const content = typeof reader.result === 'string' ? reader.result : '';
      const updated = { ...values, [fieldId]: content };
      setValues(updated);
      // Auto-run if all csv fields already have content or single-csv tool
      const csvFields = tool.inputs.filter((i) => i.type === 'csv');
      const allCsvPopulated = csvFields.every(
        (f) => String(updated[f.id] ?? '').trim().length > 0,
      );
      if (allCsvPopulated) {
        executeTool(updated);
      }
    };
    reader.readAsText(file);
  };

  const handleDrop = (fieldId: string, e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragFieldId(null);
    const file = e.dataTransfer.files?.[0];
    handleFileUpload(fieldId, file);
  };

  const triggerDownload = (filename: string, content: string, mimeType?: string) => {
    const blob = new Blob([content], {
      type: mimeType ?? 'text/csv;charset=utf-8;',
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.setAttribute('download', filename);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
    trackToolEvent('tool_csv_downloaded', {
      tool_slug: slug,
      risk_level: result?.riskLevel,
      issues_count: result?.issues.length,
    });
  };

  const handleCopyCsv = async (content: string) => {
    try {
      await navigator.clipboard.writeText(content);
      setCopiedPrimary(true);
      trackToolEvent('tool_csv_copied', { tool_slug: slug });
      setTimeout(() => setCopiedPrimary(false), 2000);
    } catch {
      // Fallback ignored if clipboard denied in non-HTTPS contexts
    }
  };

  const filteredIssues: DiagnosticIssue[] = useMemo(() => {
    if (!result) return [];
    if (issueFilter === 'all') return result.issues;
    return result.issues.filter((i) => i.severity === issueFilter);
  }, [result, issueFilter]);

  const issueCounts = useMemo(() => {
    if (!result) return { all: 0, critical: 0, warning: 0, info: 0 };
    return {
      all: result.issues.length,
      critical: result.issues.filter((i) => i.severity === 'critical').length,
      warning: result.issues.filter((i) => i.severity === 'warning').length,
      info: result.issues.filter((i) => i.severity === 'info').length,
    };
  }, [result]);

  return (
    <div className="space-y-6">
      {/* Main Interactive Card */}
      <div className="rounded-2xl border border-slate-200 bg-white shadow-sm overflow-hidden">
        {/* Top Action & Privacy Bar */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 bg-slate-50/90 px-4 py-3.5 sm:px-6">
          <div className="flex flex-wrap items-center gap-2 text-xs font-medium text-slate-600">
            <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-100/80 px-2.5 py-1 text-emerald-800">
              <Lock className="h-3.5 w-3.5" aria-hidden="true" />
              100% Browser-Only · Zero Server Uploads
            </span>
            {durationMs !== null && (
              <span className="inline-flex items-center gap-1 rounded-full bg-slate-200/70 px-2.5 py-1 text-slate-700">
                <Zap className="h-3.5 w-3.5 text-amber-500" aria-hidden="true" />
                Diagnosed in {durationMs.toFixed(1)} ms
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleLoadSample}
              className="inline-flex items-center gap-1.5 rounded-xl bg-amber-500 px-3.5 py-2 text-xs font-bold text-slate-950 shadow-sm transition-all hover:bg-amber-400 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 focus-visible:ring-offset-2 sm:text-sm"
            >
              <Zap className="h-4 w-4" aria-hidden="true" />
              <span>
                {tool.sampleButtonLabel ?? '⚡ Load Sample Faulty Shopify CSV / Demo Data'}
              </span>
            </button>

            <button
              type="button"
              onClick={handleReset}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-100"
            >
              <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Clear</span>
            </button>
          </div>
        </div>

        {/* Inputs Grid */}
        <div className="p-4 sm:p-6 space-y-5">
          {/* Non-CSV scalar parameters (numbers, selects, text) */}
          {tool.inputs.some((i) => i.type !== 'csv') && (
            <div className="grid grid-cols-1 gap-4 rounded-xl border border-slate-200 bg-slate-50/60 p-4 sm:grid-cols-2 lg:grid-cols-3">
              {tool.inputs
                .filter((field) => field.type !== 'csv')
                .map((field) => (
                  <div key={field.id} className="space-y-1.5">
                    <label
                      htmlFor={`input-${field.id}`}
                      className="block text-xs font-semibold uppercase tracking-wide text-slate-700"
                    >
                      {field.label}
                    </label>
                    {field.type === 'select' && field.options ? (
                      <select
                        id={`input-${field.id}`}
                        value={String(values[field.id] ?? '')}
                        onChange={(e) => handleFieldChange(field.id, e.target.value)}
                        className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 shadow-xs focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/20"
                      >
                        {field.options.map((opt) => (
                          <option key={opt.value} value={opt.value}>
                            {opt.label}
                          </option>
                        ))}
                      </select>
                    ) : field.type === 'number' ? (
                      <input
                        id={`input-${field.id}`}
                        type="number"
                        step="any"
                        value={values[field.id] ?? ''}
                        onChange={(e) =>
                          handleFieldChange(
                            field.id,
                            e.target.value === '' ? '' : Number(e.target.value),
                          )
                        }
                        placeholder={field.placeholder}
                        className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 shadow-xs focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/20"
                      />
                    ) : (
                      <input
                        id={`input-${field.id}`}
                        type="text"
                        value={String(values[field.id] ?? '')}
                        onChange={(e) => handleFieldChange(field.id, e.target.value)}
                        placeholder={field.placeholder}
                        className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 shadow-xs focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/20"
                      />
                    )}
                    {field.helperText && (
                      <p className="text-[11px] leading-snug text-slate-500">{field.helperText}</p>
                    )}
                  </div>
                ))}
            </div>
          )}

          {/* CSV Upload & Paste Fields */}
          <div
            className={
              tool.inputs.filter((i) => i.type === 'csv').length > 1
                ? 'grid grid-cols-1 gap-5 lg:grid-cols-2'
                : 'space-y-4'
            }
          >
            {tool.inputs
              .filter((field) => field.type === 'csv')
              .map((field) => {
                const isDragging = dragFieldId === field.id;
                const currentText = String(values[field.id] ?? '');
                const rowEstimate = currentText.trim()
                  ? Math.max(0, currentText.trim().split(/\r?\n/).length - 1)
                  : 0;

                return (
                  <div
                    key={field.id}
                    onDragOver={(e) => {
                      e.preventDefault();
                      setDragFieldId(field.id);
                    }}
                    onDragLeave={() => setDragFieldId(null)}
                    onDrop={(e) => handleDrop(field.id, e)}
                    className={`rounded-xl border transition-colors p-3.5 ${
                      isDragging
                        ? 'border-emerald-500 bg-emerald-50/70'
                        : 'border-slate-200 bg-slate-50/40'
                    }`}
                  >
                    <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                      <label
                        htmlFor={`csv-${field.id}`}
                        className="flex items-center gap-1.5 text-sm font-semibold text-slate-900"
                      >
                        <FileSpreadsheet className="h-4 w-4 text-emerald-600" aria-hidden="true" />
                        <span>{field.label}</span>
                        {rowEstimate > 0 && (
                          <span className="rounded-md bg-slate-200 px-1.5 py-0.5 text-[11px] font-medium text-slate-700">
                            ~{rowEstimate} rows
                          </span>
                        )}
                      </label>

                      <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:border-emerald-400 hover:text-emerald-800">
                        <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Upload .CSV</span>
                        <input
                          type="file"
                          accept=".csv,.tsv,.txt"
                          className="sr-only"
                          onChange={(e: ChangeEvent<HTMLInputElement>) =>
                            handleFileUpload(field.id, e.target.files?.[0])
                          }
                        />
                      </label>
                    </div>

                    <textarea
                      id={`csv-${field.id}`}
                      rows={field.rows ?? 8}
                      value={currentText}
                      onChange={(e) => handleFieldChange(field.id, e.target.value)}
                      placeholder={
                        field.placeholder ??
                        'Paste CSV content here or drag & drop a .csv file (100% private in browser)...'
                      }
                      spellCheck={false}
                      className="w-full rounded-lg border border-slate-300 bg-white p-3 font-mono text-xs leading-relaxed text-slate-800 placeholder:text-slate-400 focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/20"
                    />
                    {field.helperText && (
                      <p className="mt-1.5 text-xs text-slate-500">{field.helperText}</p>
                    )}
                  </div>
                );
              })}
          </div>

          {errorMsg && (
            <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">
              {errorMsg}
            </div>
          )}

          {/* Primary Execute CTA */}
          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            <p className="text-xs text-slate-500">
              Tip: Click <strong>Load Sample Faulty CSV</strong> above to inspect real Shopify errors
              before uploading your own export.
            </p>
            <button
              type="button"
              onClick={() => executeTool(values)}
              className="inline-flex items-center gap-2 rounded-xl bg-emerald-600 px-6 py-3 text-sm font-bold text-white shadow-sm transition-all hover:bg-emerald-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 focus-visible:ring-offset-2"
            >
              <Play className="h-4 w-4 fill-current" aria-hidden="true" />
              <span>Run Instant Diagnostic</span>
            </button>
          </div>
        </div>
      </div>

      {/* Diagnostic Output Section */}
      {result && (
        <div className="space-y-6 animate-fadeIn">
          {/* Risk Banner */}
          <div
            className={`rounded-2xl border p-5 sm:p-6 ${
              result.riskLevel === 'critical'
                ? 'border-rose-300 bg-rose-50 text-rose-950'
                : result.riskLevel === 'warning'
                  ? 'border-amber-300 bg-amber-50 text-amber-950'
                  : 'border-emerald-300 bg-emerald-50 text-emerald-950'
            }`}
          >
            <div className="flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
              <div className="flex items-start gap-3">
                {result.riskLevel === 'critical' ? (
                  <ShieldAlert
                    className="mt-0.5 h-6 w-6 shrink-0 text-rose-600"
                    aria-hidden="true"
                  />
                ) : result.riskLevel === 'warning' ? (
                  <AlertTriangle
                    className="mt-0.5 h-6 w-6 shrink-0 text-amber-600"
                    aria-hidden="true"
                  />
                ) : (
                  <CheckCircle2
                    className="mt-0.5 h-6 w-6 shrink-0 text-emerald-600"
                    aria-hidden="true"
                  />
                )}
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      className={`rounded-full px-2.5 py-0.5 text-[11px] font-bold uppercase tracking-wider ${
                        result.riskLevel === 'critical'
                          ? 'bg-rose-600 text-white'
                          : result.riskLevel === 'warning'
                            ? 'bg-amber-500 text-slate-950'
                            : 'bg-emerald-600 text-white'
                      }`}
                    >
                      {result.riskLevel === 'critical'
                        ? 'Critical Risk Detected'
                        : result.riskLevel === 'warning'
                          ? 'Warnings Found'
                          : 'Checks Passed'}
                    </span>
                    {durationMs !== null && (
                      <span className="text-xs font-medium opacity-75">
                        Processed locally in {durationMs.toFixed(1)} ms
                      </span>
                    )}
                  </div>
                  <h2 className="text-lg font-bold tracking-tight sm:text-xl">{result.headline}</h2>
                  <p className="text-sm leading-relaxed opacity-90">{result.summary}</p>
                </div>
              </div>

              {/* Download & Copy Buttons */}
              <div className="flex flex-wrap items-center gap-2.5 shrink-0">
                <button
                  type="button"
                  onClick={() =>
                    triggerDownload(
                      result.downloadableCsv.filename,
                      result.downloadableCsv.content,
                      result.downloadableCsv.mimeType,
                    )
                  }
                  className="inline-flex items-center gap-2 rounded-xl bg-slate-900 px-4 py-2.5 text-sm font-semibold text-white shadow-sm transition-colors hover:bg-slate-800"
                >
                  <Download className="h-4 w-4" aria-hidden="true" />
                  <span>{result.downloadableCsv.buttonLabel}</span>
                </button>

                <button
                  type="button"
                  onClick={() => handleCopyCsv(result.downloadableCsv.content)}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm font-medium text-slate-700 transition-colors hover:bg-slate-100"
                >
                  {copiedPrimary ? (
                    <>
                      <Check className="h-4 w-4 text-emerald-600" aria-hidden="true" />
                      <span>Copied</span>
                    </>
                  ) : (
                    <>
                      <Copy className="h-4 w-4" aria-hidden="true" />
                      <span>Copy CSV</span>
                    </>
                  )}
                </button>

                {result.secondaryDownload && (
                  <button
                    type="button"
                    onClick={() =>
                      triggerDownload(
                        result.secondaryDownload!.filename,
                        result.secondaryDownload!.content,
                        result.secondaryDownload!.mimeType,
                      )
                    }
                    className="inline-flex items-center gap-2 rounded-xl border border-emerald-600 bg-white px-4 py-2.5 text-sm font-semibold text-emerald-800 transition-colors hover:bg-emerald-50"
                  >
                    <Download className="h-4 w-4" aria-hidden="true" />
                    <span>{result.secondaryDownload.buttonLabel}</span>
                  </button>
                )}
              </div>
            </div>
          </div>

          {/* 4 KPI Summary Cards */}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {result.summaryMetrics.map((metric) => {
              const toneBorder =
                metric.tone === 'danger'
                  ? 'border-rose-200 bg-rose-50/40'
                  : metric.tone === 'warning'
                    ? 'border-amber-200 bg-amber-50/40'
                    : metric.tone === 'success'
                      ? 'border-emerald-200 bg-emerald-50/40'
                      : 'border-slate-200 bg-white';
              const toneText =
                metric.tone === 'danger'
                  ? 'text-rose-700'
                  : metric.tone === 'warning'
                    ? 'text-amber-700'
                    : metric.tone === 'success'
                      ? 'text-emerald-700'
                      : 'text-slate-900';

              return (
                <div
                  key={metric.label}
                  className={`rounded-2xl border p-4 shadow-xs ${toneBorder}`}
                >
                  <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                    {metric.label}
                  </p>
                  <p className={`mt-1.5 text-2xl font-extrabold tracking-tight ${toneText}`}>
                    {metric.value}
                  </p>
                  {metric.subtext && (
                    <p className="mt-1 text-xs leading-snug text-slate-600">{metric.subtext}</p>
                  )}
                </div>
              );
            })}
          </div>

          {/* Contextual StockGuard Conversion Card right below report summary */}
          <StockGuardCtaCard
            slug={tool.slug}
            hook={result.stockGuardHook}
            variant="inline"
            liveAudit={{
              riskLevel: result.riskLevel,
              criticalCount: issueCounts.critical,
              warningCount: issueCounts.warning,
              totalIssues: result.issues.length,
              headlineMetric: result.summaryMetrics[0]
                ? {
                    label: result.summaryMetrics[0].label,
                    value: result.summaryMetrics[0].value,
                  }
                : undefined,
            }}
          />

          {/* Issues Table */}
          {result.issues.length > 0 && (
            <div className="rounded-2xl border border-slate-200 bg-white shadow-xs overflow-hidden">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 bg-slate-50 px-4 py-3 sm:px-6">
                <h3 className="text-sm font-bold text-slate-900">
                  Row-Level Diagnostic Findings ({filteredIssues.length})
                </h3>

                <div className="flex flex-wrap items-center gap-1.5">
                  {(
                    [
                      ['all', 'All'],
                      ['critical', 'Critical'],
                      ['warning', 'Warning'],
                      ['info', 'Info'],
                    ] as const
                  ).map(([key, label]) => (
                    <button
                      key={key}
                      type="button"
                      onClick={() => setIssueFilter(key)}
                      className={`rounded-full px-3 py-1 text-xs font-semibold transition-colors ${
                        issueFilter === key
                          ? 'bg-slate-900 text-white'
                          : 'bg-white text-slate-600 border border-slate-200 hover:bg-slate-100'
                      }`}
                    >
                      {label} ({issueCounts[key]})
                    </button>
                  ))}
                </div>
              </div>

              <div className="overflow-x-auto">
                <table className="min-w-full divide-y divide-slate-200 text-left text-xs sm:text-sm">
                  <thead className="bg-slate-50 text-xs font-semibold uppercase tracking-wider text-slate-500">
                    <tr>
                      <th className="px-4 py-3">Severity</th>
                      <th className="px-4 py-3">SKU / Row</th>
                      <th className="px-4 py-3">Issue Detected</th>
                      <th className="px-4 py-3">Store Impact</th>
                      <th className="px-4 py-3">Clean Output Fix</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 bg-white">
                    {filteredIssues.slice(0, 100).map((item, idx) => (
                      <tr key={`${item.itemKey}-${idx}`} className="hover:bg-slate-50/70">
                        <td className="px-4 py-3 whitespace-nowrap">
                          <span
                            className={`inline-flex rounded-full px-2 py-0.5 text-[11px] font-bold uppercase ${
                              item.severity === 'critical'
                                ? 'bg-rose-100 text-rose-800'
                                : item.severity === 'warning'
                                  ? 'bg-amber-100 text-amber-800'
                                  : 'bg-sky-100 text-sky-800'
                            }`}
                          >
                            {item.severity}
                          </span>
                        </td>
                        <td className="px-4 py-3 font-mono text-xs font-semibold text-slate-900">
                          <div>{item.itemKey}</div>
                          {item.scope && (
                            <div className="text-[11px] font-normal text-slate-500">
                              {item.scope}
                            </div>
                          )}
                        </td>
                        <td className="px-4 py-3 text-slate-700">{item.issue}</td>
                        <td className="px-4 py-3 text-slate-600">{item.impact}</td>
                        <td className="px-4 py-3 font-medium text-emerald-700">
                          {item.fixApplied}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {filteredIssues.length > 100 && (
                  <p className="border-t border-slate-200 bg-slate-50 px-4 py-2.5 text-xs text-slate-500">
                    Showing first 100 of {filteredIssues.length} findings. Download the full CSV
                    report above to inspect every row.
                  </p>
                )}
              </div>
            </div>
          )}

          {/* Optional Calculated Preview Table */}
          {result.tablePreview && result.tablePreview.rows.length > 0 && (
            <div className="rounded-2xl border border-slate-200 bg-white shadow-xs overflow-hidden">
              <div className="border-b border-slate-200 bg-slate-50 px-4 py-3 sm:px-6">
                <h3 className="text-sm font-bold text-slate-900">{result.tablePreview.title}</h3>
              </div>
              <div className="overflow-x-auto">
                <table className="min-w-full divide-y divide-slate-200 text-left text-xs sm:text-sm">
                  <thead className="bg-slate-50 text-xs font-semibold uppercase tracking-wider text-slate-500">
                    <tr>
                      {result.tablePreview.headers.map((header) => (
                        <th key={header} className="px-4 py-3 whitespace-nowrap">
                          {header}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 bg-white">
                    {result.tablePreview.rows.slice(0, 60).map((row, rIdx) => (
                      <tr key={rIdx} className="hover:bg-slate-50/70">
                        {row.map((cell, cIdx) => (
                          <td key={cIdx} className="px-4 py-2.5 whitespace-nowrap text-slate-700">
                            {cell}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
                {result.tablePreview.rows.length > 60 && (
                  <p className="border-t border-slate-200 bg-slate-50 px-4 py-2.5 text-xs text-slate-500">
                    Showing first 60 rows. Export the CSV file above for the full dataset.
                  </p>
                )}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export default ToolWorkbench;
