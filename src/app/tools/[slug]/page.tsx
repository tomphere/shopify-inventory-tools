import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { BookOpen, CheckCircle2, ChevronRight, Cpu, HelpCircle, Lock, ShieldCheck } from 'lucide-react';
import {
  CATEGORY_MAP,
  OG_IMAGE_URL,
  SITE_NAME,
  SITE_URL,
  STOCKGUARD_PRODUCT_URL,
} from '@/lib/constants';
import { ALL_TOOLS, getToolBySlug, getToolsByCategory, toToolCardItem } from '@/tools';
import { ToolWorkbench } from '@/components/ToolWorkbench';
import { ToolCard } from '@/components/ToolCard';
import { StockGuardCtaCard } from '@/components/StockGuardCtaCard';
import { SeoJsonLd } from '@/components/SeoJsonLd';

export async function generateStaticParams() {
  return ALL_TOOLS.map((tool) => ({ slug: tool.slug }));
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const { slug } = await params;
  const tool = getToolBySlug(slug);
  if (!tool) return {};

  const canonicalUrl = `${SITE_URL}/tools/${tool.slug}/`;
  return {
    title: tool.seoTitle,
    description: tool.metaDescription,
    alternates: {
      canonical: canonicalUrl,
    },
    openGraph: {
      title: tool.seoTitle,
      description: tool.metaDescription,
      url: canonicalUrl,
      siteName: SITE_NAME,
      type: 'website',
      images: [
        {
          url: OG_IMAGE_URL,
          width: 1200,
          height: 630,
          alt: tool.seoTitle,
        },
      ],
    },
    twitter: {
      card: 'summary_large_image',
      title: tool.seoTitle,
      description: tool.metaDescription,
      images: [OG_IMAGE_URL],
    },
  };
}

export default async function ToolPage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  const tool = getToolBySlug(slug);
  if (!tool) notFound();

  const categoryInfo = CATEGORY_MAP[tool.category];
  const sameCategoryTools = getToolsByCategory(tool.category).filter((t) => t.slug !== tool.slug);
  const crossCategoryFallback = ALL_TOOLS.filter(
    (t) => t.category !== tool.category && t.slug !== tool.slug,
  );
  const relatedTools = [...sameCategoryTools, ...crossCategoryFallback].slice(0, 6);

  const canonicalUrl = `${SITE_URL}/tools/${tool.slug}/`;

  const softwareApplicationSchema = {
    '@context': 'https://schema.org',
    '@type': 'SoftwareApplication',
    name: tool.title,
    description: tool.metaDescription,
    url: canonicalUrl,
    applicationCategory: 'BusinessApplication',
    operatingSystem: 'Any (Web Browser)',
    offers: {
      '@type': 'Offer',
      price: '0',
      priceCurrency: 'USD',
    },
    publisher: {
      '@type': 'Organization',
      name: 'StockGuard',
      url: STOCKGUARD_PRODUCT_URL,
    },
  };

  const faqSchema = {
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: tool.seo.faqs.map((faq) => ({
      '@type': 'Question',
      name: faq.question,
      acceptedAnswer: {
        '@type': 'Answer',
        text: faq.answer,
      },
    })),
  };

  const breadcrumbSchema = {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: [
      {
        '@type': 'ListItem',
        position: 1,
        name: 'Home',
        item: `${SITE_URL}/`,
      },
      {
        '@type': 'ListItem',
        position: 2,
        name: categoryInfo?.name ?? tool.category,
        item: `${SITE_URL}/category/${tool.category}/`,
      },
      {
        '@type': 'ListItem',
        position: 3,
        name: tool.shortName,
        item: canonicalUrl,
      },
    ],
  };

  return (
    <>
      <SeoJsonLd data={[softwareApplicationSchema, faqSchema, breadcrumbSchema]} />

      {/* Tool Hero Header (SSR Pre-rendered) */}
      <section className="border-b border-slate-200 bg-white">
        <div className="mx-auto max-w-7xl px-4 py-8 sm:px-6 lg:px-8">
          <nav aria-label="Breadcrumb" className="flex flex-wrap items-center gap-1.5 text-xs text-slate-500">
            <Link href="/" className="hover:text-emerald-700">
              All Tools
            </Link>
            <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
            <Link href={`/category/${tool.category}/`} className="hover:text-emerald-700">
              {categoryInfo?.name ?? tool.category}
            </Link>
            <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
            <span className="font-semibold text-slate-900">{tool.shortName}</span>
          </nav>

          <div className="mt-4 space-y-3">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-3 py-1 text-xs font-semibold text-emerald-700 ring-1 ring-inset ring-emerald-600/15">
                <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
                {tool.badge}
              </span>
              <span className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-3 py-1 text-xs font-medium text-slate-700">
                <Lock className="h-3.5 w-3.5 text-emerald-600" aria-hidden="true" />
                Free Forever · Zero Server Upload
              </span>
            </div>

            <h1 className="text-2xl font-extrabold tracking-tight text-slate-900 sm:text-4xl">
              {tool.h1}
            </h1>
            <p className="max-w-3xl text-base leading-relaxed text-slate-600">{tool.subtitle}</p>
          </div>
        </div>
      </section>

      {/* Main Client Interactive Workbench + Static Long-Form SEO Content */}
      <div className="mx-auto max-w-7xl px-4 py-8 sm:px-6 lg:px-8 space-y-12">
        <ToolWorkbench slug={tool.slug} />

        {/* Pain Point Long-Form Merchant Guide (SSR) */}
        <article className="rounded-2xl border border-slate-200 bg-white p-6 sm:p-8 space-y-8">
          <div className="space-y-4">
            <div className="inline-flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-emerald-700">
              <BookOpen className="h-4 w-4" aria-hidden="true" />
              <span>Why This Breaks Shopify Stores &amp; How To Prevent It</span>
            </div>
            <h2 className="text-2xl font-bold tracking-tight text-slate-900">
              {tool.seo.painPointHeadline}
            </h2>
            <div className="space-y-4 text-sm leading-relaxed text-slate-700 sm:text-base">
              {tool.seo.painPointParagraphs.map((paragraph, idx) => (
                <p key={idx}>{paragraph}</p>
              ))}
            </div>
          </div>

          {/* 4-Step Guide */}
          <div className="border-t border-slate-200 pt-8">
            <h2 className="text-xl font-bold text-slate-900">
              How to Use the {tool.shortName} in 4 Steps
            </h2>
            <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
              {tool.seo.howToSteps.map((step, idx) => (
                <div
                  key={step.title}
                  className="rounded-xl border border-slate-200 bg-slate-50/70 p-4 space-y-2"
                >
                  <span className="inline-flex h-7 w-7 items-center justify-center rounded-full bg-emerald-600 text-xs font-bold text-white">
                    {idx + 1}
                  </span>
                  <h3 className="text-sm font-bold text-slate-900">{step.title}</h3>
                  <p className="text-xs leading-relaxed text-slate-600">{step.description}</p>
                </div>
              ))}
            </div>
          </div>

          {/* Technical Rules & Formulas */}
          <div className="border-t border-slate-200 pt-8">
            <div className="flex items-center gap-2 text-sm font-bold text-slate-900">
              <Cpu className="h-4 w-4 text-emerald-600" aria-hidden="true" />
              <h2 className="text-lg font-bold text-slate-900">
                Deterministic Logic &amp; Shopify Validation Rules
              </h2>
            </div>
            <ul className="mt-4 grid grid-cols-1 gap-3 md:grid-cols-2">
              {tool.seo.technicalNotes.map((note, idx) => (
                <li
                  key={idx}
                  className="flex items-start gap-2.5 rounded-xl border border-slate-100 bg-slate-50 p-3.5 text-sm text-slate-700"
                >
                  <CheckCircle2
                    className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600"
                    aria-hidden="true"
                  />
                  <span>{note}</span>
                </li>
              ))}
            </ul>
          </div>
        </article>

        {/* Merchant FAQ Section (SSR matching FAQPage JSON-LD) */}
        <section className="rounded-2xl border border-slate-200 bg-white p-6 sm:p-8 space-y-5">
          <div className="flex items-center gap-2">
            <HelpCircle className="h-5 w-5 text-emerald-600" aria-hidden="true" />
            <h2 className="text-2xl font-bold tracking-tight text-slate-900">
              Frequently Asked Questions
            </h2>
          </div>
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            {tool.seo.faqs.map((faq) => (
              <div
                key={faq.question}
                className="rounded-xl border border-slate-200 bg-slate-50/60 p-5 space-y-2"
              >
                <h3 className="text-base font-bold text-slate-900">{faq.question}</h3>
                <p className="text-sm leading-relaxed text-slate-600">{faq.answer}</p>
              </div>
            ))}
          </div>
        </section>

        {/* Banner CTA */}
        <StockGuardCtaCard slug={`${tool.slug}_footer_banner`} variant="banner" />

        {/* Related Tools Grid */}
        <section className="space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-xl font-bold text-slate-900">Related Free Shopify Tools</h2>
            <Link
              href={`/category/${tool.category}/`}
              className="text-sm font-semibold text-emerald-700 hover:underline"
            >
              View all in {categoryInfo?.shortName ?? 'category'} →
            </Link>
          </div>
          <div className="grid grid-cols-1 gap-5 md:grid-cols-2 lg:grid-cols-3">
            {relatedTools.map((rel) => (
              <ToolCard key={rel.slug} tool={toToolCardItem(rel)} />
            ))}
          </div>
        </section>
      </div>
    </>
  );
}
