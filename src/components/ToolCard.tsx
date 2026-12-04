import Link from 'next/link';
import { CATEGORY_MAP } from '@/lib/constants';
import type { ToolDefinition } from '@/lib/types';

export type ToolCardItem = Pick<
  ToolDefinition,
  'slug' | 'category' | 'shortName' | 'title' | 'subtitle' | 'badge'
>;

export interface ToolCardProps {
  tool: ToolCardItem;
}

export function ToolCard({ tool }: ToolCardProps) {
  const categoryInfo = CATEGORY_MAP[tool.category];

  return (
    <article className="group flex h-full flex-col justify-between rounded-2xl border border-slate-200 bg-white p-5 shadow-sm transition-all duration-150 hover:-translate-y-0.5 hover:border-emerald-300 hover:shadow-md">
      <div>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="inline-flex items-center rounded-full bg-emerald-50 px-2.5 py-1 text-xs font-semibold text-emerald-700 ring-1 ring-inset ring-emerald-600/15">
            {tool.badge}
          </span>
          {categoryInfo && (
            <span className="text-[11px] font-medium text-slate-500">
              {categoryInfo.shortName}
            </span>
          )}
        </div>

        <h3 className="mt-3.5 text-base font-bold leading-snug text-slate-900 transition-colors group-hover:text-emerald-700">
          <Link
            href={`/tools/${tool.slug}/`}
            className="focus:outline-none focus-visible:underline"
          >
            {tool.title}
          </Link>
        </h3>

        <p className="mt-2 text-sm leading-relaxed text-slate-600">
          {tool.subtitle}
        </p>
      </div>

      <div className="mt-5 border-t border-slate-100 pt-3.5">
        <Link
          href={`/tools/${tool.slug}/`}
          className="inline-flex items-center gap-1 text-sm font-semibold text-emerald-700 transition-colors group-hover:text-emerald-600"
        >
          Open Free Tool →
        </Link>
      </div>
    </article>
  );
}

export default ToolCard;
