import { CATEGORIES } from '@/lib/constants';
import type { CategoryId, CategoryInfo, ToolDefinition } from '@/lib/types';
import type { ToolCardItem } from '@/components/ToolCard';
import { csvRescueToolsA } from './csv-rescue-a';
import { csvRescueToolsB } from './csv-rescue-b';
import { bundlesMultilocationTools } from './bundles-multilocation';
import { financialForecastingTools } from './financial-forecasting';
import { catalogComplianceTools } from './catalog-compliance';

export const ALL_TOOLS: ToolDefinition[] = [
  ...csvRescueToolsA,
  ...csvRescueToolsB,
  ...bundlesMultilocationTools,
  ...financialForecastingTools,
  ...catalogComplianceTools,
];

export const TOOLS_BY_SLUG: Record<string, ToolDefinition> = Object.fromEntries(
  ALL_TOOLS.map((tool) => [tool.slug, tool]),
);

export function getToolBySlug(slug: string): ToolDefinition | undefined {
  return TOOLS_BY_SLUG[slug];
}

export function getToolsByCategory(category: CategoryId): ToolDefinition[] {
  return ALL_TOOLS.filter((tool) => tool.category === category);
}

export function toToolCardItem(tool: ToolDefinition): ToolCardItem {
  return {
    slug: tool.slug,
    category: tool.category,
    shortName: tool.shortName,
    title: tool.title,
    subtitle: tool.subtitle,
    badge: tool.badge,
  };
}

export const ALL_TOOL_CARD_ITEMS: ToolCardItem[] = ALL_TOOLS.map(toToolCardItem);

export interface CategoryWithTools extends CategoryInfo {
  tools: ToolDefinition[];
}

export const CATEGORIES_WITH_TOOLS: CategoryWithTools[] = CATEGORIES.map((category) => ({
  ...category,
  tools: getToolsByCategory(category.id),
}));
