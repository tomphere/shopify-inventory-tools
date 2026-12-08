'use client';

import { useMemo, useState, type ChangeEvent, type DragEvent } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ClipboardPaste,
  Copy,
  Download,
  FileSpreadsheet,
  Lock,
  Play,
  RotateCcw,
  ShieldAlert,
  SlidersHorizontal,
  Sparkles,
  Upload,
  Zap,
} from 'lucide-react';
import { getToolBySlug } from '@/tools';
import { trackToolEvent } from '@/lib/analytics';
import {
  IMAGE_NOISE_EXEMPT_SLUGS,
  RAW_PASSTHROUGH_SLUGS,
  extractExpectedHeaders,
  inspectCsvColumns,
  prepareCsvWithMapping,
  type CsvInspection,
} from '@/lib/column-mapper';
import type { DiagnosticIssue, ToolRunResult } from '@/lib/types';
import { StockGuardCtaCard } from './StockGuardCtaCard';

export interface ToolWorkbenchProps {
  slug: string;
}

type IssueFilter = 'all' | 'critical' | 'warning' | 'info';

interface FieldMapperState {
  open: boolean;
  overrides: Record<string, string>;
  skipImageNoise: boolean;
  useEstimatedCogs: boolean;
  estimatedCogsPct: number;
  applySmartDefaults: boolean;
}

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

function createDefaultMapperState(slug: string): FieldMapperState {
  return {
    open: false,
    overrides: {},
    skipImageNoise: !IMAGE_NOISE_EXEMPT_SLUGS.has(slug),
    useEstimatedCogs: true,
    estimatedCogsPct: 35,
    applySmartDefaults: true,
  };
}

export function ToolWorkbench({ slug }: ToolWorkbenchProps) {
  const tool = useMemo(() => getToolBySlug(slug), [slug]);
  const [values, setValues] = useState<Record<string, string | number>>(() =>
    buildInitialValues(slug),
  );
  const [mapperStates, setMapperStates] = useState<Record<string, FieldMapperState>>({});
  const [prepNotes, setPrepNotes] = useState<string[]>([]);
  const [pasteNoticeField, setPasteNoticeField] = useState<string | null>(null);
  const [result, setResult] = useState<ToolRunResult | null>(null);
  const [durationMs, setDurationMs] = useState<number | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [issueFilter, setIssueFilter] = useState<IssueFilter>('all');
  const [copiedPrimary, setCopiedPrimary] = useState(false);
  const [dragFieldId, setDragFieldId] = useState<string | null>(null);

  const isRawPassthrough = RAW_PASSTHROUGH_SLUGS.has(slug);

  const expectedHeadersByField = useMemo(() => {
    const map: Record<string, string[]> = {};
    if (!tool) return map;
    for (const field of tool.inputs) {
      if (field.type === 'csv') {
        const sample = tool.sampleData[field.id];
        map[field.id] = typeof sample === 'string' ? extractExpectedHeaders(sample) : [];
      }
    }
    return map;
  }, [tool]);

  const inspectionsByField = useMemo(() => {
    const out: Record<string, CsvInspection | null> = {};
    if (!tool || isRawPassthrough) return out;
    for (const field of tool.inputs) {
      if (field.type !== 'csv') continue;
      const raw = String(values[field.id] ?? '');
      const expected = expectedHeadersByField[field.id] ?? [];
      if (!raw.trim() || expected.length === 0) {
        out[field.id] = null;
        continue;
      }
      const mState = mapperStates[field.id] ?? createDefaultMapperState(slug);
      out[field.id] = inspectCsvColumns(raw, expected, {
        skipImageNoise: mState.skipImageNoise,
      });
    }
    return out;
  }, [tool, isRawPassthrough, values, expectedHeadersByField, mapperStates, slug]);

  if (!tool) {
    return (
      <div className="rounded-2xl border border-rose-200 bg-rose-50 p-6 text-rose-800">
        Tool configuration not found for slug: <code>{slug}</code>
      </div>
    );
  }

  const getMapperState = (fieldId: string): FieldMapperState =>
    mapperStates[fieldId] ?? createDefaultMapperState(slug);

  const updateMapperState = (fieldId: string, patch: Partial<FieldMapperState>) => {
    setMapperStates((prev) => ({
      ...prev,
      [fieldId]: {
        ...(prev[fieldId] ?? createDefaultMapperState(slug)),
        ...patch,
      },
    }));
  };

  const executeTool = (
    nextValues: Record<string, string | number>,
    opts?: { bypassPrep?: boolean; customMapperStates?: Record<string, FieldMapperState> },
  ) => {
    setErrorMsg(null);
    const activeMapperStates = opts?.customMapperStates ?? mapperStates;
    const preparedValues: Record<string, string | number> = { ...nextValues };
    const notes: string[] = [];

    if (!opts?.bypassPrep && !isRawPassthrough) {
      for (const field of tool.inputs) {
        if (field.type !== 'csv') continue;
        const raw = String(nextValues[field.id] ?? '');
        const expected = expectedHeadersByField[field.id] ?? [];
        if (!raw.trim() || expected.length === 0) continue;

        const mState = activeMapperStates[field.id] ?? createDefaultMapperState(slug);
        const prepared = prepareCsvWithMapping(raw, expected, {
          skipImageNoise: mState.skipImageNoise,
          columnOverrides: mState.overrides,
          useEstimatedCogs: mState.useEstimatedCogs,
          estimatedCogsPct: mState.estimatedCogsPct,
          applySmartDefaults: mState.applySmartDefaults,
        });

        if (prepared.transformed) {
          preparedValues[field.id] = prepared.csv;
          if (prepared.skippedNoiseRows > 0) {
            notes.push(
              `Skipped ${prepared.skippedNoiseRows} Shopify extra image row${
                prepared.skippedNoiseRows === 1 ? '' : 's'
              }`,
            );
          }
          if (prepared.appliedAliases.length > 0) {
            notes.push(`Mapped ${prepared.appliedAliases.slice(0, 3).join(', ')}`);
          }
          if (prepared.appliedFallbacks.length > 0) {
            notes.push(`Smart defaults: ${prepared.appliedFallbacks.slice(0, 2).join(', ')}`);
          }
        }
      }
    }

    setPrepNotes(notes);

    try {
      const start = performance.now();
      const output = tool.run(preparedValues);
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
          : 'Unable to parse input data. Open the Column Mapper above to match your headers, or load the sample data.',
      );
    }
  };

  const handleLoadSample = () => {
    const merged: Record<string, string | number> = {
      ...buildInitialValues(slug),
      ...tool.sampleData,
    };
    setValues(merged);
    setMapperStates({});
    trackToolEvent('tool_sample_loaded', { tool_slug: slug });
    executeTool(merged, { bypassPrep: true });
  };

  const handleReset = () => {
    setValues(buildInitialValues(slug));
    setMapperStates({});
    setPrepNotes([]);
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

  const applyCsvInputAndMaybeRun = (fieldId: string, content: string) => {
    const updated = { ...values, [fieldId]: content };
    setValues(updated);

    const expected = expectedHeadersByField[fieldId] ?? [];
    const nextMapperStates = { ...mapperStates };
    if (!isRawPassthrough && expected.length > 0 && content.trim()) {
      const existing = nextMapperStates[fieldId] ?? createDefaultMapperState(slug);
      const inspection = inspectCsvColumns(content, expected, {
        skipImageNoise: existing.skipImageNoise,
      });
      nextMapperStates[fieldId] = {
        ...existing,
        overrides: {},
        open: inspection.missingCount > 0 || inspection.costColumnNeedsFallback,
      };
      setMapperStates(nextMapperStates);
    }

    const csvFields = tool.inputs.filter((i) => i.type === 'csv');
    const allCsvPopulated = csvFields.every((f) => String(updated[f.id] ?? '').trim().length > 0);
    if (allCsvPopulated) {
      executeTool(updated, { customMapperStates: nextMapperStates });
    }
  };

  const handleFileUpload = (fieldId: string, file: File | undefined) => {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const content = typeof reader.result === 'string' ? reader.result : '';
      applyCsvInputAndMaybeRun(fieldId, content);
    };
    reader.readAsText(file);
  };

  const handlePasteFromClipboard = async (fieldId: string) => {
    try {
      const text = await navigator.clipboard.readText();
      if (!text.trim()) {
        setErrorMsg(
          'Your clipboard is empty. Copy cells from Excel, Google Sheets, or a CSV file first, then click Paste.',
        );
        return;
      }
      setPasteNoticeField(fieldId);
      setTimeout(() => setPasteNoticeField(null), 2000);
      applyCsvInputAndMaybeRun(fieldId, text);
    } catch {
      setErrorMsg(
        'Browser clipboard access was blocked. Click directly inside the text box below and press Ctrl+V (or Cmd+V) to paste from Excel or Google Sheets.',
      );
    }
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

  const openAllColumnMappers = () => {
    const next: Record<string, FieldMapperState> = { ...mapperStates };
    for (const field of tool.inputs) {
      if (field.type === 'csv') {
        next[field.id] = {
          ...(next[field.id] ?? createDefaultMapperState(slug)),
          open: true,
        };
      }
    }
    setMapperStates(next);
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

  const resultNeedsRecoveryHint = useMemo(() => {
    if (!result) return false;
    const text = `${result.headline} ${result.summary}`.toLowerCase();
    return (
      text.includes('missing required') ||
      text.includes('no valid') ||
      text.includes('0 rows') ||
      text.includes('empty csv')
    );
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
              100% Browser-Only · Zero Uploads
            </span>
            <span className="inline-flex items-center gap-1.5 rounded-full bg-sky-100/80 px-2.5 py-1 text-sky-800">
              <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
              Native Shopify CSV &amp; Excel/Sheets Paste Ready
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

          {/* CSV Upload, Direct Excel/Sheets Paste & Smart Column Mapper */}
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
                const inspection = inspectionsByField[field.id] ?? null;
                const mState = getMapperState(field.id);

                return (
                  <div
                    key={field.id}
                    onDragOver={(e) => {
                      e.preventDefault();
                      setDragFieldId(field.id);
                    }}
                    onDragLeave={() => setDragFieldId(null)}
                    onDrop={(e) => handleDrop(field.id, e)}
                    className={`rounded-xl border transition-colors p-3.5 space-y-2.5 ${
                      isDragging
                        ? 'border-emerald-500 bg-emerald-50/70'
                        : 'border-slate-200 bg-slate-50/40'
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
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

                      <div className="flex flex-wrap items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => handlePasteFromClipboard(field.id)}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:border-emerald-400 hover:text-emerald-800"
                        >
                          {pasteNoticeField === field.id ? (
                            <>
                              <Check className="h-3.5 w-3.5 text-emerald-600" aria-hidden="true" />
                              <span>Pasted!</span>
                            </>
                          ) : (
                            <>
                              <ClipboardPaste className="h-3.5 w-3.5" aria-hidden="true" />
                              <span>Paste Excel / Sheets</span>
                            </>
                          )}
                        </button>

                        <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:border-emerald-400 hover:text-emerald-800">
                          <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>Upload .CSV / .TSV</span>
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
                    </div>

                    <textarea
                      id={`csv-${field.id}`}
                      rows={field.rows ?? 8}
                      value={currentText}
                      onChange={(e) => handleFieldChange(field.id, e.target.value)}
                      placeholder={
                        field.placeholder ??
                        'Drop raw Shopify products_export.csv / inventory_export.csv or paste directly from Excel / Google Sheets (Tab or Comma)...'
                      }
                      spellCheck={false}
                      className="w-full rounded-lg border border-slate-300 bg-white p-3 font-mono text-xs leading-relaxed text-slate-800 placeholder:text-slate-400 focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/20"
                    />

                    {/* Zero-Prep Format Detection & Visual Column Mapper */}
                    {inspection && inspection.sourceHeaders.length > 0 && (
                      <div className="rounded-lg border border-slate-200 bg-white p-3 space-y-2.5">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-medium">
                            <span className="rounded-full bg-slate-100 px-2 py-0.5 text-slate-700">
                              {inspection.format.label}
                            </span>
                            {inspection.skippedNoiseRows > 0 && (
                              <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-emerald-800">
                                Auto-skipped {inspection.skippedNoiseRows} Shopify extra image row
                                {inspection.skippedNoiseRows === 1 ? '' : 's'}
                              </span>
                            )}
                            {inspection.aliasCount > 0 && (
                              <span className="rounded-full bg-sky-100 px-2 py-0.5 text-sky-800">
                                Auto-mapped {inspection.aliasCount} Shopify/ERP col
                                {inspection.aliasCount === 1 ? '' : 's'}
                              </span>
                            )}
                            {inspection.missingCount > 0 && (
                              <span className="rounded-full bg-amber-100 px-2 py-0.5 text-amber-900">
                                {inspection.missingCount} column
                                {inspection.missingCount === 1 ? '' : 's'} using smart fallback
                              </span>
                            )}
                          </div>

                          <button
                            type="button"
                            onClick={() => updateMapperState(field.id, { open: !mState.open })}
                            className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs font-semibold text-slate-700 hover:border-emerald-400 hover:text-emerald-800"
                          >
                            <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>
                              Map Columns ({inspection.exactCount + inspection.aliasCount}/
                              {inspection.mappings.length})
                            </span>
                            {mState.open ? (
                              <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
                            ) : (
                              <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
                            )}
                          </button>
                        </div>

                        {mState.open && (
                          <div className="border-t border-slate-100 pt-3 space-y-3">
                            <p className="text-xs text-slate-600">
                              No need to rename headers in Excel. Match your file&apos;s columns
                              below or rely on smart defaults, then click{' '}
                              <strong>Apply &amp; Re-Run</strong>.
                            </p>

                            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                              {inspection.mappings.map((m) => {
                                const currentSelection =
                                  mState.overrides[m.expected] !== undefined
                                    ? mState.overrides[m.expected]
                                    : m.matchedSource;
                                return (
                                  <div
                                    key={m.expected}
                                    className="flex flex-col gap-1 rounded-lg border border-slate-200 bg-slate-50/70 p-2"
                                  >
                                    <div className="flex items-center justify-between gap-1 text-[11px]">
                                      <span className="font-semibold text-slate-800">
                                        {m.expected}
                                      </span>
                                      <span
                                        className={`rounded px-1.5 py-0.5 text-[10px] font-bold uppercase ${
                                          currentSelection
                                            ? m.status === 'exact' &&
                                              mState.overrides[m.expected] === undefined
                                              ? 'bg-emerald-100 text-emerald-800'
                                              : 'bg-sky-100 text-sky-800'
                                            : 'bg-amber-100 text-amber-800'
                                        }`}
                                      >
                                        {currentSelection
                                          ? m.status === 'exact' &&
                                            mState.overrides[m.expected] === undefined
                                            ? 'Matched'
                                            : 'Mapped'
                                          : m.isCostField && inspection.hasPriceColumn
                                            ? `Est. ${mState.estimatedCogsPct}% COGS`
                                            : m.smartDefault
                                              ? `Default: ${m.smartDefault.value}`
                                              : 'Unmapped'}
                                      </span>
                                    </div>
                                    <select
                                      aria-label={`Map column for ${m.expected}`}
                                      value={currentSelection}
                                      onChange={(e) =>
                                        updateMapperState(field.id, {
                                          overrides: {
                                            ...mState.overrides,
                                            [m.expected]: e.target.value,
                                          },
                                        })
                                      }
                                      className="w-full rounded border border-slate-300 bg-white px-2 py-1 text-xs text-slate-800 focus:border-emerald-500 focus:outline-none"
                                    >
                                      <option value="">
                                        — Use smart fallback / leave blank —
                                      </option>
                                      {inspection.sourceHeaders.map((src) => (
                                        <option key={src} value={src}>
                                          {src}
                                        </option>
                                      ))}
                                    </select>
                                  </div>
                                );
                              })}
                            </div>

                            {/* Smart Fallback Controls (Noise Filter + Estimated COGS % Slider + Smart Defaults) */}
                            <div className="flex flex-col gap-2.5 rounded-lg border border-emerald-200/80 bg-emerald-50/40 p-3 text-xs text-slate-700">
                              {!IMAGE_NOISE_EXEMPT_SLUGS.has(slug) && (
                                <label className="flex items-center gap-2 cursor-pointer">
                                  <input
                                    type="checkbox"
                                    checked={mState.skipImageNoise}
                                    onChange={(e) =>
                                      updateMapperState(field.id, {
                                        skipImageNoise: e.target.checked,
                                      })
                                    }
                                    className="rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
                                  />
                                  <span>
                                    Auto-skip Shopify extra image rows (rows with{' '}
                                    <code>Image Src</code> only and blank SKU/Price)
                                  </span>
                                </label>
                              )}

                              {inspection.costColumnNeedsFallback && (
                                <div className="space-y-1.5 pt-1">
                                  <label className="flex items-center justify-between gap-2 cursor-pointer font-medium text-slate-800">
                                    <span className="flex items-center gap-2">
                                      <input
                                        type="checkbox"
                                        checked={mState.useEstimatedCogs}
                                        onChange={(e) =>
                                          updateMapperState(field.id, {
                                            useEstimatedCogs: e.target.checked,
                                          })
                                        }
                                        className="rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
                                      />
                                      <span>
                                        Estimate missing <code>Cost per item</code> / COGS from
                                        Price:
                                      </span>
                                    </span>
                                    <span className="rounded bg-emerald-600 px-2 py-0.5 font-mono text-[11px] font-bold text-white">
                                      {mState.estimatedCogsPct}% of Price
                                    </span>
                                  </label>
                                  {mState.useEstimatedCogs && (
                                    <input
                                      type="range"
                                      min={5}
                                      max={85}
                                      step={5}
                                      value={mState.estimatedCogsPct}
                                      onChange={(e) =>
                                        updateMapperState(field.id, {
                                          estimatedCogsPct: Number(e.target.value),
                                        })
                                      }
                                      className="w-full accent-emerald-600"
                                    />
                                  )}
                                </div>
                              )}

                              <label className="flex items-center gap-2 cursor-pointer">
                                <input
                                  type="checkbox"
                                  checked={mState.applySmartDefaults}
                                  onChange={(e) =>
                                    updateMapperState(field.id, {
                                      applySmartDefaults: e.target.checked,
                                    })
                                  }
                                  className="rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
                                />
                                <span>
                                  Fill unmapped planning columns (Lead Time, Daily Sales, etc.) with
                                  editable Shopify store defaults
                                </span>
                              </label>

                              <div className="flex justify-end pt-1">
                                <button
                                  type="button"
                                  onClick={() => executeTool(values)}
                                  className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-1.5 text-xs font-bold text-white hover:bg-emerald-700"
                                >
                                  <Play className="h-3 w-3 fill-current" aria-hidden="true" />
                                  <span>Apply Mapping &amp; Re-Run</span>
                                </button>
                              </div>
                            </div>
                          </div>
                        )}
                      </div>
                    )}

                    {field.helperText && (
                      <p className="text-xs text-slate-500">{field.helperText}</p>
                    )}
                  </div>
                );
              })}
          </div>

          {errorMsg && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">
              <span>{errorMsg}</span>
              <div className="flex items-center gap-2">
                {!isRawPassthrough && (
                  <button
                    type="button"
                    onClick={openAllColumnMappers}
                    className="rounded-lg border border-rose-300 bg-white px-3 py-1 text-xs font-semibold text-rose-800 hover:bg-rose-100"
                  >
                    Open Column Mapper
                  </button>
                )}
                <button
                  type="button"
                  onClick={handleLoadSample}
                  className="rounded-lg bg-amber-500 px-3 py-1 text-xs font-bold text-slate-950 hover:bg-amber-400"
                >
                  Load Sample CSV
                </button>
              </div>
            </div>
          )}

          {/* Primary Execute CTA */}
          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            <p className="text-xs text-slate-500">
              Drop raw Shopify <code>products_export.csv</code> / <code>inventory_export.csv</code>,
              paste directly from Excel/Sheets, or click <strong>Load Sample</strong> above.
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

      {/* Zero-Prep Auto-Normalization Summary Banner */}
      {prepNotes.length > 0 && result && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-sky-200 bg-sky-50/80 px-4 py-2.5 text-xs text-sky-900">
          <div className="flex flex-wrap items-center gap-2">
            <Sparkles className="h-4 w-4 shrink-0 text-sky-600" aria-hidden="true" />
            <span className="font-semibold">Zero-Prep Auto-Adapter:</span>
            <span>{prepNotes.join(' · ')}</span>
          </div>
          <button
            type="button"
            onClick={openAllColumnMappers}
            className="font-semibold text-sky-800 underline hover:text-sky-950"
          >
            Adjust Column Mapping
          </button>
        </div>
      )}

      {/* Actionable Recovery Bar if tool reported missing columns / 0 rows */}
      {resultNeedsRecoveryHint && !isRawPassthrough && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-xs sm:text-sm text-amber-950">
          <span>
            <strong>Columns didn&apos;t line up automatically?</strong> Don&apos;t edit Excel—click{' '}
            <strong>Map Columns</strong> to pick which columns match your export in 5 seconds.
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={openAllColumnMappers}
              className="rounded-lg bg-amber-500 px-3.5 py-1.5 text-xs font-bold text-slate-950 hover:bg-amber-400"
            >
              Open Column Mapper
            </button>
            <button
              type="button"
              onClick={handleLoadSample}
              className="rounded-lg border border-amber-400 bg-white px-3 py-1.5 text-xs font-semibold text-amber-900 hover:bg-amber-100"
            >
              Try Sample Data
            </button>
          </div>
        </div>
      )}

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
