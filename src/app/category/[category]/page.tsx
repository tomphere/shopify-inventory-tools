import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ChevronRight, ShieldCheck } from 'lucide-react';
import { CATEGORIES, CATEGORY_MAP, OG_IMAGE_URL, SITE_NAME, SITE_URL } from '@/lib/constants';
import type { CategoryId } from '@/lib/types';
import { getToolsByCategory, toToolCardItem } from '@/tools';
import { ToolCard } from '@/components/ToolCard';
import { StockGuardCtaCard } from '@/components/StockGuardCtaCard';
import { SeoJsonLd } from '@/components/SeoJsonLd';

export async function generateStaticParams() {
  return CATEGORIES.map((cat) => ({ category: cat.id }));
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ category: string }>;
}): Promise<Metadata> {
  const { category } = await params;
  const info = CATEGORY_MAP[category];
  if (!info) return {};

  const canonicalUrl = `${SITE_URL}/category/${info.id}/`;
  return {
    title: info.seoTitle,
    description: info.metaDescription,
    alternates: {
      canonical: canonicalUrl,
    },
    openGraph: {
      title: info.seoTitle,
      description: info.metaDescription,
      url: canonicalUrl,
      siteName: SITE_NAME,
      type: 'website',
      images: [
        {
          url: OG_IMAGE_URL,
          width: 1200,
          height: 630,
          alt: info.seoTitle,
        },
      ],
    },
    twitter: {
      card: 'summary_large_image',
      title: info.seoTitle,
      description: info.metaDescription,
      images: [OG_IMAGE_URL],
    },
  };
}

export default async function CategoryPage({
  params,
}: {
  params: Promise<{ category: string }>;
}) {
  const { category } = await params;
  const info = CATEGORY_MAP[category];
  if (!info) notFound();

  const tools = getToolsByCategory(info.id as CategoryId);
  const otherCategories = CATEGORIES.filter((c) => c.id !== info.id);

  const collectionSchema = {
    '@context': 'https://schema.org',
    '@type': 'CollectionPage',
    name: info.name,
    description: info.metaDescription,
    url: `${SITE_URL}/category/${info.id}/`,
    mainEntity: {
      '@type': 'ItemList',
      numberOfItems: tools.length,
      itemListElement: tools.map((tool, index) => ({
        '@type': 'ListItem',
        position: index + 1,
        name: tool.title,
        url: `${SITE_URL}/tools/${tool.slug}/`,
      })),
    },
  };

  const breadcrumbSchema = {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: [
      {
        '@type': 'ListItem',
        position: 1,
        name: 'All Shopify Tools',
        item: `${SITE_URL}/`,
      },
      {
        '@type': 'ListItem',
        position: 2,
        name: info.name,
        item: `${SITE_URL}/category/${info.id}/`,
      },
    ],
  };

  return (
    <>
      <SeoJsonLd data={[collectionSchema, breadcrumbSchema]} />

      <div className="border-b border-slate-200 bg-white">
        <div className="mx-auto max-w-7xl px-4 py-10 sm:px-6 lg:px-8">
          <nav aria-label="Breadcrumb" className="flex items-center gap-1.5 text-xs text-slate-500">
            <Link href="/" className="hover:text-emerald-700">
              Home
            </Link>
            <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
            <span className="font-semibold text-slate-900">{info.name}</span>
          </nav>

          <div className="mt-4 max-w-3xl space-y-3">
            <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-50 px-3 py-1 text-xs font-semibold text-emerald-700 ring-1 ring-inset ring-emerald-600/15">
              <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
              {info.heroBadge} · 100% Browser-Only
            </span>
            <h1 className="text-3xl font-extrabold tracking-tight text-slate-900 sm:text-4xl">
              {info.name}
            </h1>
            <p className="text-base leading-relaxed text-slate-600">{info.description}</p>
          </div>
        </div>
      </div>

      <section className="mx-auto max-w-7xl px-4 py-10 sm:px-6 lg:px-8 space-y-12">
        <div className="grid grid-cols-1 gap-5 md:grid-cols-2 lg:grid-cols-3">
          {tools.map((tool) => (
            <ToolCard key={tool.slug} tool={toToolCardItem(tool)} />
          ))}
        </div>

        <StockGuardCtaCard
          slug={`category-${info.id}`}
          variant="banner"
          hook={{
            riskBadge: `${info.shortName} Automation`,
            headline: `Automate ${info.shortName} Safeguards Inside Shopify`,
            body: 'Love these instant free calculators? StockGuard runs continuous inventory safeguards directly inside your Shopify Admin—blocking 20%+ supplier zero-outs, keeping shared bundle components synced in real time, and giving you 1-click rollbacks.',
            featureHighlight: 'Free $0 Sandbox Plan Forever · 14-Day Free Paid Trial',
          }}
        />

        <div className="rounded-2xl border border-slate-200 bg-white p-6">
          <h2 className="text-lg font-bold text-slate-900">Explore Other Shopify Tool Categories</h2>
          <div className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-3">
            {otherCategories.map((cat) => (
              <Link
                key={cat.id}
                href={`/category/${cat.id}/`}
                className="rounded-xl border border-slate-200 p-4 transition-colors hover:border-emerald-300 hover:bg-emerald-50/30"
              >
                <div className="text-xs font-semibold text-emerald-700">{cat.heroBadge}</div>
                <div className="mt-1 font-bold text-slate-900">{cat.name}</div>
                <p className="mt-1 text-xs leading-relaxed text-slate-600">{cat.description}</p>
              </Link>
            ))}
          </div>
        </div>
      </section>
    </>
  );
}
