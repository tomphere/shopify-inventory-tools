export type CategoryId =
  | 'csv-rescue'
  | 'bundles-multilocation'
  | 'financial-forecasting'
  | 'catalog-compliance';

export interface CategoryInfo {
  id: CategoryId;
  name: string;
  shortName: string;
  description: string;
  seoTitle: string;
  metaDescription: string;
  heroBadge: string;
}

export interface ToolInputField {
  id: string;
  label: string;
  type: 'csv' | 'number' | 'text' | 'select';
  placeholder?: string;
  helperText?: string;
  defaultValue?: string | number;
  options?: { label: string; value: string }[];
  rows?: number;
}

export interface SummaryMetric {
  label: string;
  value: string;
  subtext?: string;
  tone: 'danger' | 'warning' | 'success' | 'neutral';
}

export interface DiagnosticIssue {
  severity: 'critical' | 'warning' | 'info';
  itemKey: string;
  scope?: string;
  issue: string;
  impact: string;
  fixApplied: string;
}

export interface TablePreview {
  title: string;
  headers: string[];
  rows: (string | number)[][];
}

export interface DownloadableFile {
  filename: string;
  buttonLabel: string;
  content: string;
  mimeType?: string;
}

export interface ToolRunResult {
  riskLevel: 'critical' | 'warning' | 'healthy';
  headline: string;
  summary: string;
  summaryMetrics: SummaryMetric[];
  issues: DiagnosticIssue[];
  tablePreview?: TablePreview;
  downloadableCsv: DownloadableFile;
  secondaryDownload?: DownloadableFile;
  stockGuardHook: {
    riskBadge: string;
    headline: string;
    body: string;
    featureHighlight: string;
  };
}

export interface ToolFaq {
  question: string;
  answer: string;
}

export interface ToolDefinition {
  slug: string;
  category: CategoryId;
  shortName: string;
  title: string;
  seoTitle: string;
  metaDescription: string;
  h1: string;
  subtitle: string;
  badge: string;
  inputs: ToolInputField[];
  sampleButtonLabel?: string;
  sampleData: Record<string, string | number>;
  run: (values: Record<string, string | number>) => ToolRunResult;
  seo: {
    painPointHeadline: string;
    painPointParagraphs: string[];
    howToSteps: { title: string; description: string }[];
    technicalNotes: string[];
    faqs: [ToolFaq, ToolFaq, ToolFaq, ToolFaq];
  };
  communityPlaybook: {
    targetCommunities: string[];
    searchTriggers: string[];
    threadArchetype: string;
    replyTemplate: string;
  };
}
