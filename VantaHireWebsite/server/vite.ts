import express, { type Express } from "express";
import fs from "fs";
import path from "path";
import { fileURLToPath, pathToFileURL } from "url";
import { type Server } from "http";
import { nanoid } from "nanoid";
import { storage } from "./storage";
import { generateJobPostingSchema, stripHtml } from "./seoUtils";
import { jobMetaDescription, resolveJobDescription, serializeJobJsonLd } from '@shared/jobDescription';
import { toPublicJob } from '@shared/publicJob';
import { jobBriefEnabled } from './job-brief/contracts';

export function log(message: string, source = "express") {
  const formattedTime = new Date().toLocaleTimeString("en-US", {
    hour: "numeric",
    minute: "2-digit",
    second: "2-digit",
    hour12: true,
  });

  console.log(`${formattedTime} [${source}] ${message}`);
}

/**
 * Detect crawler/bot user agents that benefit from SSR content.
 * Real users get fast CSR (no hydration cost); bots get full SSR for indexing.
 */
const BOT_UA_PATTERN = /googlebot|bingbot|yandexbot|duckduckbot|slurp|baiduspider|facebookexternalhit|linkedinbot|twitterbot|applebot|semrushbot|ahrefsbot|mj12bot|dotbot|petalbot|bytespider|gptbot|claudebot|perplexitybot|chatgpt-user|ia_archiver|archive\.org_bot/i;

function isCrawler(req: express.Request): boolean {
  const ua = req.headers['user-agent'] || '';
  return BOT_UA_PATTERN.test(ua);
}

/**
 * Inject SSR-rendered HTML into the root div.
 * Adds data-ssr attribute so the client knows to hydrate instead of full render.
 */
function injectSSR(html: string, ssrHtml: string): string {
  if (!ssrHtml) return html;
  return html.replace(
    '<div id="root"></div>',
    `<div id="root" data-ssr="true">${ssrHtml}</div>`,
  );
}

function normalizeRoutePath(pathOrUrl: string): string {
  const pathOnly = pathOrUrl.split('?')[0] || '/';
  return pathOnly.replace(/\/+$/, '') || '/';
}

function isPublicJobDetailRoute(path: string): boolean {
  const match = path.match(/^\/jobs\/([^/]+)$/);
  return Boolean(match?.[1] && !RESERVED_JOB_PATHS.has(match[1]));
}

function isPublicRecruiterProfileRoute(path: string): boolean {
  return /^\/recruiters\/[^/]+$/.test(path);
}

function isPublicSsrRoute(path: string, marketingRoutes: Set<string>): boolean {
  return (
    marketingRoutes.has(path) ||
    isPublicJobDetailRoute(path) ||
    isPublicRecruiterProfileRoute(path)
  );
}

function isProtectedAppRoute(path: string): boolean {
  if (
    path === '/onboarding' ||
    path === '/my-dashboard' ||
    path === '/candidate-setup' ||
    path === '/recruiter-dashboard' ||
    path === '/hiring-manager' ||
    path === '/applications' ||
    path === '/candidates' ||
    path === '/my-jobs' ||
    path === '/clients' ||
    path === '/profile/settings' ||
    path === '/analytics' ||
    path === '/blocked/seat-removed'
  ) {
    return true;
  }

  return (
    path === '/jobs/post' ||
    /^\/jobs\/[^/]+\/(applications|edit|pipeline|analytics|sourcing|bulk-import)$/.test(path) ||
    /^\/hiring-manager\/jobs\/[^/]+\/review$/.test(path) ||
    /^\/admin(\/|$)/.test(path) ||
    /^\/org\//.test(path)
  );
}

export async function setupVite(app: Express, server: Server) {
  // Compute dirname in ESM
  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  const { createServer: createViteServer, createLogger } = await import("vite");
  const viteConfigModule = (await import("../vite.config"))?.default as
    | Record<string, unknown>
    | ((env: { command: "serve" | "build"; mode: string; isSsrBuild?: boolean; isPreview?: boolean }) => Record<string, unknown> | Promise<Record<string, unknown>>)
    | undefined;
  const viteConfig =
    typeof viteConfigModule === "function"
      ? await viteConfigModule({
          command: "serve",
          mode: process.env.NODE_ENV === "production" ? "production" : "development",
          isSsrBuild: false,
          isPreview: false,
        })
      : viteConfigModule ?? {};
  const viteLogger = createLogger();
  const port = Number(process.env.PORT) || 5000;
  const serverOptions: any = {
    middlewareMode: true,
    hmr: { server, port },
    allowedHosts: true,
  };

  const vite = await createViteServer({
    ...viteConfig,
    configFile: false,
    customLogger: {
      ...viteLogger,
      error: (msg, options) => {
        viteLogger.error(msg, options);
        process.exit(1);
      },
    },
    server: serverOptions,
    appType: "custom",
  });

  app.use(vite.middlewares);

  // 301 redirects for killed pages (before static middleware to catch /brand)
  app.get(['/product', '/compare'], (_req, res) => res.redirect(301, '/features'));
  app.get(['/brand', '/brand-assets'], (_req, res) => res.redirect(301, '/'));
  app.get(['/consultants', '/demo'], (_req, res) => res.redirect(301, '/recruiter-auth'));

  // Serve static HTML files from client/public (e.g., landing pages)
  // These bypass SPA routing
  const publicDir = path.resolve(__dirname, "..", "client", "public");
  app.use(express.static(publicDir, {
    extensions: ['html'],
    index: false, // Don't serve index.html for directories
  }));

  // SSR meta injection for marketing pages (dev mode)
  const MARKETING_PAGES_DEV: Record<string, { title: string; description: string; canonical: string; keywords?: string; jsonLd?: object[] }> = {
    '/': {
      title: 'ealana — The Neural OS for Talent',
      description: 'ealana remembers every candidate, every search — so your next hire starts smarter than your last. The Neural OS for Talent. Start free.',
      canonical: 'https://ealana.com/',
      keywords: 'Neural OS for Talent, AI candidate sourcing, applicant tracking system India, recruiting automation, ATS for startups, recruiting agencies APAC',
    },
    '/features': {
      title: 'Features | ealana — Decision Intelligence for Recruiting',
      description: 'ealana turns recruiting into decision intelligence: Discover ranks candidates by real fit, Memory compounds what your team learns, and Flow runs the outreach.',
      canonical: 'https://ealana.com/features',
      keywords: 'AI candidate discovery, hiring memory, recruiter outreach, email outreach with delivery tracking, AI-ranked shortlist, candidate fit scoring, client feedback portal',
      jsonLd: [{ "@context": "https://schema.org", "@type": "BreadcrumbList", "itemListElement": [{ "@type": "ListItem", "position": 1, "name": "Home", "item": "https://ealana.com/" }, { "@type": "ListItem", "position": 2, "name": "Features", "item": "https://ealana.com/features" }] }],
    },
    '/pricing': {
      title: 'Pricing | ealana — Start Free, Upgrade as You Grow',
      description: 'Start free, upgrade when your team grows. AI sourcing, email outreach with WhatsApp status updates, client portal, and pipeline management. No long contracts, no hidden fees.',
      canonical: 'https://ealana.com/pricing',
      keywords: 'ealana pricing, ATS pricing India, recruiting software cost, free ATS plan, Growth plan, enterprise recruiting',
      jsonLd: [
        { "@context": "https://schema.org", "@type": "BreadcrumbList", "itemListElement": [{ "@type": "ListItem", "position": 1, "name": "Home", "item": "https://ealana.com/" }, { "@type": "ListItem", "position": 2, "name": "Pricing", "item": "https://ealana.com/pricing" }] },
        { "@context": "https://schema.org", "@type": "FAQPage", "mainEntity": [
          { "@type": "Question", "name": "Is there really a free plan?", "acceptedAnswer": { "@type": "Answer", "text": "Yes. No credit card required. No time limit. Start using ealana today and upgrade when you need more capacity." } },
          { "@type": "Question", "name": "Can I switch plans anytime?", "acceptedAnswer": { "@type": "Answer", "text": "Yes. Upgrade or downgrade from billing at any time. Paid access is purchased for the selected monthly or annual term." } },
          { "@type": "Question", "name": "How does seat-based pricing work?", "acceptedAnswer": { "@type": "Answer", "text": "You pay per recruiter who actively uses the platform. Team members who only view reports or dashboards do not count as seats." } },
          { "@type": "Question", "name": "Do you offer annual discounts?", "acceptedAnswer": { "@type": "Answer", "text": "Yes. Annual billing saves compared to monthly. Toggle between monthly and annual to see the difference." } },
          { "@type": "Question", "name": "What payment methods do you accept?", "acceptedAnswer": { "@type": "Answer", "text": "Credit card and UPI for Growth via Cashfree. Enterprise customers can pay by invoice. GST-compliant invoicing is available for India." } },
          { "@type": "Question", "name": "Is my data safe?", "acceptedAnswer": { "@type": "Answer", "text": "ealana enforces a three-tier privacy model. Your uploaded resumes and candidate data stay private to your organization. Only candidates who opt in are discoverable by other customers." } },
          { "@type": "Question", "name": "Can I cancel anytime?", "acceptedAnswer": { "@type": "Answer", "text": "Yes. Cancel from your account settings. No cancellation fees. Your data remains accessible for 30 days after cancellation." } },
        ] },
      ],
    },
    '/solutions': {
      title: 'Solutions — ealana | Built for how recruiters work',
      description: 'Whether you run an agency, staff at scale, or hire in-house — ealana adapts to how your team works. AI sourcing, shared hiring memory, and outreach in one platform.',
      canonical: 'https://ealana.com/solutions',
      keywords: 'startup hiring platform, ATS for startups, staffing agency ATS, recruiting agency platform, HR team recruiting, AI recruiting',
      jsonLd: [{ "@context": "https://schema.org", "@type": "BreadcrumbList", "itemListElement": [{ "@type": "ListItem", "position": 1, "name": "Home", "item": "https://ealana.com/" }, { "@type": "ListItem", "position": 2, "name": "Solutions", "item": "https://ealana.com/solutions" }] }],
    },
    '/jobs': {
      title: 'Browse Jobs | ealana — Find Your Next Role',
      description: 'Browse open positions across technology, consulting, and more. Apply directly through ealana with AI-powered matching and fit scoring.',
      canonical: 'https://ealana.com/jobs',
      keywords: 'jobs India, tech jobs Noida NCR, IT jobs APAC, apply online, ealana jobs',
      jsonLd: [{ "@context": "https://schema.org", "@type": "BreadcrumbList", "itemListElement": [{ "@type": "ListItem", "position": 1, "name": "Home", "item": "https://ealana.com/" }, { "@type": "ListItem", "position": 2, "name": "Jobs", "item": "https://ealana.com/jobs" }] }],
    },
    '/recruiters': {
      title: 'Recruiters Directory | ealana — Find Specialist Recruiters',
      description: 'Meet ealana\'s specialist recruiters. Industry experts in IT, telecom, automotive, fintech, and healthcare hiring across India and APAC.',
      canonical: 'https://ealana.com/recruiters',
      keywords: 'specialist recruiters India, IT recruiters, telecom recruiters, healthcare recruiters APAC',
      jsonLd: [{ "@context": "https://schema.org", "@type": "BreadcrumbList", "itemListElement": [{ "@type": "ListItem", "position": 1, "name": "Home", "item": "https://ealana.com/" }, { "@type": "ListItem", "position": 2, "name": "Recruiters", "item": "https://ealana.com/recruiters" }] }],
    },
    '/about': {
      title: 'About | ealana \u2014 Built by a recruiter who lived the problem',
      description: 'ealana is a decision intelligence platform for recruiting, built by founder Puneet Kumar \u2014 13+ years running recruitment before building the system recruiters actually need.',
      canonical: 'https://ealana.com/about',
      jsonLd: [
        { "@context": "https://schema.org", "@type": "BreadcrumbList", "itemListElement": [{ "@type": "ListItem", "position": 1, "name": "Home", "item": "https://ealana.com/" }, { "@type": "ListItem", "position": 2, "name": "About", "item": "https://ealana.com/about" }] },
        { "@context": "https://schema.org", "@type": "Person", "@id": "https://ealana.com/about#founder", "name": "Puneet Kumar", "jobTitle": "Founder & CEO", "sameAs": ["https://www.linkedin.com/in/puneet-gleuck/"], "worksFor": { "@id": "https://ealana.com/#organization" } },
      ],
    },
    '/what-is-decision-intelligence': {
      title: 'What is Decision Intelligence in Recruiting? | ealana',
      description: 'Decision intelligence in recruiting ranks, remembers, and recommends \u2014 so hiring decisions run on evidence, not instinct. A plain-language definition and guide.',
      canonical: 'https://ealana.com/what-is-decision-intelligence',
    },
    '/talent-intelligence-vs-ats': {
      title: 'ATS vs Talent Intelligence vs CRM: What Each One Does',
      description: 'An ATS tracks people who apply. A recruiting CRM nurtures people you already know. Talent intelligence finds everyone else. Here\u2019s what each does and when you need it.',
      canonical: 'https://ealana.com/talent-intelligence-vs-ats',
    },
    '/privacy-policy': {
      title: 'Privacy Policy | ealana',
      description: 'How ealana collects, uses, and protects your data. Read our privacy policy covering candidate data, recruiter data, and platform usage.',
      canonical: 'https://ealana.com/privacy-policy',
    },
    '/terms-of-service': {
      title: 'Terms of Service | ealana',
      description: 'Terms and conditions for using the ealana recruiting platform. Covers account usage, data ownership, and service agreements.',
      canonical: 'https://ealana.com/terms-of-service',
    },
    '/crawler': {
      title: 'EalanaJobsBot | ealana',
      description: 'What the EalanaJobsBot crawler reads, how it behaves, and how site owners can slow it down or stop it.',
      canonical: 'https://ealana.com/crawler',
    },
    '/cookie-policy': {
      title: 'Cookie Policy | ealana',
      description: 'How ealana uses cookies and similar technologies. Learn about the cookies we use and how to manage your preferences.',
      canonical: 'https://ealana.com/cookie-policy',
    },
  };

  // Routes that should receive SSR body rendering in dev mode
  const SSR_ROUTES = new Set(Object.keys(MARKETING_PAGES_DEV));

  app.use("*", async (req, res, next) => {
    const url = req.originalUrl;
    const routePath = normalizeRoutePath(url);

    try {
      const clientTemplate = path.resolve(
        __dirname,
        "..",
        "client",
        "index.html",
      );

      // always reload the index.html file from disk incase it changes
      let template = await fs.promises.readFile(clientTemplate, "utf-8");
      template = template.replace(
        `src="/src/main.tsx"`,
        `src="/src/main.tsx?v=${nanoid()}"`,
      );

      // Inject marketing page meta in dev mode
      const pageMeta = MARKETING_PAGES_DEV[routePath];
      if (pageMeta) {
        const baseUrl = (process.env.BASE_URL || 'https://ealana.com').replace(/\/$/, '');
        template = upsertTitle(template, pageMeta.title);
        template = upsertMetaTag(template, 'name', 'title', pageMeta.title);
        template = upsertMetaTag(template, 'name', 'description', pageMeta.description);
        if (pageMeta.keywords) {
          template = upsertMetaTag(template, 'name', 'keywords', pageMeta.keywords);
        }
        template = upsertLinkRel(template, 'canonical', pageMeta.canonical);
        template = upsertMetaTag(template, 'property', 'og:title', pageMeta.title);
        template = upsertMetaTag(template, 'property', 'og:description', pageMeta.description);
        template = upsertMetaTag(template, 'property', 'og:url', pageMeta.canonical);
        template = upsertMetaTag(template, 'property', 'og:type', 'website');
        template = upsertMetaTag(template, 'property', 'og:image', `${baseUrl}/og-image.jpg`);
        template = upsertMetaTag(template, 'name', 'twitter:card', 'summary_large_image');
        template = upsertMetaTag(template, 'name', 'twitter:url', pageMeta.canonical);
        template = upsertMetaTag(template, 'name', 'twitter:title', pageMeta.title);
        template = upsertMetaTag(template, 'name', 'twitter:description', pageMeta.description);
        template = upsertMetaTag(template, 'name', 'twitter:image', `${baseUrl}/twitter-image.jpg`);
        // Inject page-specific JSON-LD schemas (BreadcrumbList, FAQPage, etc.)
        if (pageMeta.jsonLd) {
          for (const schema of pageMeta.jsonLd) {
            template = injectJsonLd(template, schema);
          }
        }
      }

      // SSR body render only for public routes. Protected app routes must stay
      // client-rendered because the server intentionally has no auth context.
      if (isPublicSsrRoute(routePath, SSR_ROUTES)) {
        try {
          const ssrModule = await vite.ssrLoadModule('/src/entry-server.tsx');
          const { html: ssrHtml } = ssrModule.render(routePath);
          if (ssrHtml) {
            template = injectSSR(template, ssrHtml);
          }
        } catch (ssrError) {
          console.error('[SSR Dev] Render error:', ssrError);
          // Fall through to CSR — page still works, just without SSR content
        }
      }

      const page = await vite.transformIndexHtml(url, template);
      if (isProtectedAppRoute(routePath)) {
        res.setHeader('Cache-Control', 'no-store, private');
        res.setHeader('X-SSR-Status', 'client-shell');
      }
      res.status(200).set({ "Content-Type": "text/html" }).end(page);
    } catch (e) {
      vite.ssrFixStacktrace(e as Error);
      next(e);
    }
  });
}

/**
 * Inject JSON-LD structured data into HTML for SEO
 */
function injectJsonLd(html: string, jsonLd: object, schemaType?: string): string {
  const dataAttr = schemaType ? ` data-schema="${schemaType}"` : '';
  const script = `<script type="application/ld+json" data-rh="true"${dataAttr}>${serializeJobJsonLd(jsonLd)}</script>`;
  // Inject before </head> for early discovery by crawlers
  return html.replace('</head>', `${script}\n</head>`);
}

function escapeHtmlAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function escapeHtmlText(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function upsertMetaTag(html: string, attr: 'name' | 'property', key: string, content: string): string {
  const escapedKey = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const regex = new RegExp(`<meta\\s+[^>]*${attr}=["']${escapedKey}["'][^>]*>`, 'gi');
  const tag = `<meta data-rh="true" ${attr}="${key}" content="${escapeHtmlAttr(content)}" />`;
  html = html.replace(regex, '');
  return html.replace('</head>', `${tag}\n</head>`);
}

function upsertLinkRel(html: string, rel: string, href: string): string {
  const escapedRel = rel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const regex = new RegExp(`<link\\s+[^>]*rel=["']${escapedRel}["'][^>]*>`, 'i');
  const tag = `<link rel="${rel}" href="${escapeHtmlAttr(href)}" />`;
  if (regex.test(html)) {
    return html.replace(regex, tag);
  }
  return html.replace('</head>', `${tag}\n</head>`);
}

// The template carries the homepage's canonical. A page that is not the homepage and has no
// canonical of its own must not inherit it, or crawlers are told the homepage is the real page.
function removeLinkRel(html: string, rel: string): string {
  const escapedRel = rel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return html.replace(new RegExp(`\\s*<link\\s+[^>]*rel=["']${escapedRel}["'][^>]*>`, 'gi'), '');
}

function upsertTitle(html: string, title: string): string {
  const tag = `<title>${escapeHtmlText(title)}</title>`;
  if (/<title>.*<\/title>/i.test(html)) {
    return html.replace(/<title>.*<\/title>/i, tag);
  }
  return html.replace('</head>', `${tag}\n</head>`);
}

function truncateText(text: string, maxLength: number): string {
  if (text.length <= maxLength) return text;
  return `${text.substring(0, maxLength - 3)}...`;
}

/**
 * Parse job identifier from URL path (supports slug, id, or legacy id-slug format)
 */
function parseJobIdentifier(param: string): { type: 'id' | 'slug'; value: string | number } {
  // Pure numeric ID
  if (/^\d+$/.test(param)) {
    return { type: 'id', value: Number(param) };
  }
  // Legacy format: id-slug (e.g., "123-senior-engineer")
  const idSlugMatch = param.match(/^(\d+)-(.+)$/);
  if (idSlugMatch) {
    return { type: 'id', value: Number(idSlugMatch[1]) };
  }
  // Pure slug
  return { type: 'slug', value: param };
}

const RESERVED_JOB_PATHS = new Set([
  "post",
]);

export async function serveStatic(app: Express) {
  // Compute dirname in ESM
  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  const distPath = path.resolve(__dirname, "public");
  const clientPublicPath = path.resolve(__dirname, "..", "client", "public");

  // Strip trailing slashes with 301 redirect (prevents duplicate content)
  app.use((req, res, next) => {
    if (req.path !== '/' && req.path.endsWith('/') && !req.path.startsWith('/api/')) {
      const cleanPath = req.path.replace(/\/+$/, '') + (req.url.includes('?') ? '?' + req.url.split('?')[1] : '');
      res.redirect(301, cleanPath);
      return;
    }
    next();
  });

  if (!fs.existsSync(distPath)) {
    throw new Error(
      `Could not find the build directory: ${distPath}, make sure to build the client first`,
    );
  }

  // Load SSR render module (built by `vite build --ssr`)
  type SSRRender = (url: string, initialData?: Record<string, unknown>) => { html: string; helmetContext: any };
  let ssrRender: SSRRender | null = null;
  try {
    const ssrModulePath = path.resolve(__dirname, 'server', 'entry-server.js');
    if (fs.existsSync(ssrModulePath)) {
      const ssrModule = await import(pathToFileURL(ssrModulePath).href);
      ssrRender = ssrModule.render;
      log('SSR module loaded successfully', 'ssr');
    } else {
      log('SSR module not found at ' + ssrModulePath + ', falling back to CSR', 'ssr');
    }
  } catch (err) {
    console.warn('[SSR] Failed to load SSR module, falling back to CSR:', err);
  }

  // 301 redirects for killed pages
  app.get(['/product', '/compare'], (_req, res) => res.redirect(301, '/features'));
  app.get(['/brand', '/brand-assets'], (_req, res) => res.redirect(301, '/'));
  app.get(['/consultants', '/demo'], (_req, res) => res.redirect(301, '/recruiter-auth'));

  // SSR meta injection for marketing pages (registered before static middleware
  // to prevent express.static from intercepting routes that match directories)
  const MARKETING_PAGES: Record<string, { title: string; description: string; canonical: string; keywords?: string; jsonLd?: object[] }> = {
    '/': {
      title: 'ealana — The Neural OS for Talent',
      description: 'ealana remembers every candidate, every search — so your next hire starts smarter than your last. The Neural OS for Talent. Start free.',
      canonical: 'https://ealana.com/',
      keywords: 'Neural OS for Talent, AI candidate sourcing, applicant tracking system India, recruiting automation, ATS for startups, recruiting agencies APAC',
    },
    '/features': {
      title: 'Features | ealana — Decision Intelligence for Recruiting',
      description: 'ealana turns recruiting into decision intelligence: Discover ranks candidates by real fit, Memory compounds what your team learns, and Flow runs the outreach.',
      canonical: 'https://ealana.com/features',
      keywords: 'AI candidate discovery, hiring memory, recruiter outreach, email outreach with delivery tracking, AI-ranked shortlist, candidate fit scoring, client feedback portal',
      jsonLd: [{ "@context": "https://schema.org", "@type": "BreadcrumbList", "itemListElement": [{ "@type": "ListItem", "position": 1, "name": "Home", "item": "https://ealana.com/" }, { "@type": "ListItem", "position": 2, "name": "Features", "item": "https://ealana.com/features" }] }],
    },
    '/pricing': {
      title: 'Pricing | ealana — Start Free, Upgrade as You Grow',
      description: 'Start free, upgrade when your team grows. AI sourcing, email outreach with WhatsApp status updates, client portal, and pipeline management. No long contracts, no hidden fees.',
      canonical: 'https://ealana.com/pricing',
      keywords: 'ealana pricing, ATS pricing India, recruiting software cost, free ATS plan, Growth plan, enterprise recruiting',
      jsonLd: [
        { "@context": "https://schema.org", "@type": "BreadcrumbList", "itemListElement": [{ "@type": "ListItem", "position": 1, "name": "Home", "item": "https://ealana.com/" }, { "@type": "ListItem", "position": 2, "name": "Pricing", "item": "https://ealana.com/pricing" }] },
        { "@context": "https://schema.org", "@type": "FAQPage", "mainEntity": [
          { "@type": "Question", "name": "Is there really a free plan?", "acceptedAnswer": { "@type": "Answer", "text": "Yes. No credit card required. No time limit. Start using ealana today and upgrade when you need more capacity." } },
          { "@type": "Question", "name": "Can I switch plans anytime?", "acceptedAnswer": { "@type": "Answer", "text": "Yes. Upgrade or downgrade from billing at any time. Paid access is purchased for the selected monthly or annual term." } },
          { "@type": "Question", "name": "How does seat-based pricing work?", "acceptedAnswer": { "@type": "Answer", "text": "You pay per recruiter who actively uses the platform. Team members who only view reports or dashboards do not count as seats." } },
          { "@type": "Question", "name": "Do you offer annual discounts?", "acceptedAnswer": { "@type": "Answer", "text": "Yes. Annual billing saves compared to monthly. Toggle between monthly and annual to see the difference." } },
          { "@type": "Question", "name": "What payment methods do you accept?", "acceptedAnswer": { "@type": "Answer", "text": "Credit card and UPI for Growth via Cashfree. Enterprise customers can pay by invoice. GST-compliant invoicing is available for India." } },
          { "@type": "Question", "name": "Is my data safe?", "acceptedAnswer": { "@type": "Answer", "text": "ealana enforces a three-tier privacy model. Your uploaded resumes and candidate data stay private to your organization. Only candidates who opt in are discoverable by other customers." } },
          { "@type": "Question", "name": "Can I cancel anytime?", "acceptedAnswer": { "@type": "Answer", "text": "Yes. Cancel from your account settings. No cancellation fees. Your data remains accessible for 30 days after cancellation." } },
        ] },
      ],
    },
    '/solutions': {
      title: 'Solutions — ealana | Built for how recruiters work',
      description: 'Whether you run an agency, staff at scale, or hire in-house — ealana adapts to how your team works. AI sourcing, shared hiring memory, and outreach in one platform.',
      canonical: 'https://ealana.com/solutions',
      keywords: 'startup hiring platform, ATS for startups, staffing agency ATS, recruiting agency platform, HR team recruiting, AI recruiting',
      jsonLd: [{ "@context": "https://schema.org", "@type": "BreadcrumbList", "itemListElement": [{ "@type": "ListItem", "position": 1, "name": "Home", "item": "https://ealana.com/" }, { "@type": "ListItem", "position": 2, "name": "Solutions", "item": "https://ealana.com/solutions" }] }],
    },
    '/jobs': {
      title: 'Browse Jobs | ealana — Find Your Next Role',
      description: 'Browse open positions across technology, consulting, and more. Apply directly through ealana with AI-powered matching and fit scoring.',
      canonical: 'https://ealana.com/jobs',
      keywords: 'jobs India, tech jobs Noida NCR, IT jobs APAC, apply online, ealana jobs',
      jsonLd: [{ "@context": "https://schema.org", "@type": "BreadcrumbList", "itemListElement": [{ "@type": "ListItem", "position": 1, "name": "Home", "item": "https://ealana.com/" }, { "@type": "ListItem", "position": 2, "name": "Jobs", "item": "https://ealana.com/jobs" }] }],
    },
    '/recruiters': {
      title: 'Recruiters Directory | ealana — Find Specialist Recruiters',
      description: 'Meet ealana\'s specialist recruiters. Industry experts in IT, telecom, automotive, fintech, and healthcare hiring across India and APAC.',
      canonical: 'https://ealana.com/recruiters',
      keywords: 'specialist recruiters India, IT recruiters, telecom recruiters, healthcare recruiters APAC',
      jsonLd: [{ "@context": "https://schema.org", "@type": "BreadcrumbList", "itemListElement": [{ "@type": "ListItem", "position": 1, "name": "Home", "item": "https://ealana.com/" }, { "@type": "ListItem", "position": 2, "name": "Recruiters", "item": "https://ealana.com/recruiters" }] }],
    },
    '/about': {
      title: 'About | ealana \u2014 Built by a recruiter who lived the problem',
      description: 'ealana is a decision intelligence platform for recruiting, built by founder Puneet Kumar \u2014 13+ years running recruitment before building the system recruiters actually need.',
      canonical: 'https://ealana.com/about',
      jsonLd: [
        { "@context": "https://schema.org", "@type": "BreadcrumbList", "itemListElement": [{ "@type": "ListItem", "position": 1, "name": "Home", "item": "https://ealana.com/" }, { "@type": "ListItem", "position": 2, "name": "About", "item": "https://ealana.com/about" }] },
        { "@context": "https://schema.org", "@type": "Person", "@id": "https://ealana.com/about#founder", "name": "Puneet Kumar", "jobTitle": "Founder & CEO", "sameAs": ["https://www.linkedin.com/in/puneet-gleuck/"], "worksFor": { "@id": "https://ealana.com/#organization" } },
      ],
    },
    '/what-is-decision-intelligence': {
      title: 'What is Decision Intelligence in Recruiting? | ealana',
      description: 'Decision intelligence in recruiting ranks, remembers, and recommends \u2014 so hiring decisions run on evidence, not instinct. A plain-language definition and guide.',
      canonical: 'https://ealana.com/what-is-decision-intelligence',
    },
    '/talent-intelligence-vs-ats': {
      title: 'ATS vs Talent Intelligence vs CRM: What Each One Does',
      description: 'An ATS tracks people who apply. A recruiting CRM nurtures people you already know. Talent intelligence finds everyone else. Here\u2019s what each does and when you need it.',
      canonical: 'https://ealana.com/talent-intelligence-vs-ats',
    },
    '/privacy-policy': {
      title: 'Privacy Policy | ealana',
      description: 'How ealana collects, uses, and protects your data. Read our privacy policy covering candidate data, recruiter data, and platform usage.',
      canonical: 'https://ealana.com/privacy-policy',
    },
    '/terms-of-service': {
      title: 'Terms of Service | ealana',
      description: 'Terms and conditions for using the ealana recruiting platform. Covers account usage, data ownership, and service agreements.',
      canonical: 'https://ealana.com/terms-of-service',
    },
    '/crawler': {
      title: 'EalanaJobsBot | ealana',
      description: 'What the EalanaJobsBot crawler reads, how it behaves, and how site owners can slow it down or stop it.',
      canonical: 'https://ealana.com/crawler',
    },
    '/cookie-policy': {
      title: 'Cookie Policy | ealana',
      description: 'How ealana uses cookies and similar technologies. Learn about the cookies we use and how to manage your preferences.',
      canonical: 'https://ealana.com/cookie-policy',
    },
  };

  app.get(Object.keys(MARKETING_PAGES), async (req, res, next) => {
    try {
      const pageMeta = MARKETING_PAGES[req.path];
      if (!pageMeta) return next();

      const indexPath = path.resolve(distPath, "index.html");
      let html = await fs.promises.readFile(indexPath, "utf-8");

      const baseUrl = (process.env.BASE_URL || 'https://ealana.com').replace(/\/$/, '');

      html = upsertTitle(html, pageMeta.title);
      html = upsertMetaTag(html, 'name', 'title', pageMeta.title);
      html = upsertMetaTag(html, 'name', 'description', pageMeta.description);
      if (pageMeta.keywords) {
        html = upsertMetaTag(html, 'name', 'keywords', pageMeta.keywords);
      }
      html = upsertLinkRel(html, 'canonical', pageMeta.canonical);
      html = upsertMetaTag(html, 'property', 'og:title', pageMeta.title);
      html = upsertMetaTag(html, 'property', 'og:description', pageMeta.description);
      html = upsertMetaTag(html, 'property', 'og:url', pageMeta.canonical);
      html = upsertMetaTag(html, 'property', 'og:type', 'website');
      html = upsertMetaTag(html, 'property', 'og:image', `${baseUrl}/og-image.jpg`);
      html = upsertMetaTag(html, 'name', 'twitter:card', 'summary_large_image');
      html = upsertMetaTag(html, 'name', 'twitter:url', pageMeta.canonical);
      html = upsertMetaTag(html, 'name', 'twitter:title', pageMeta.title);
      html = upsertMetaTag(html, 'name', 'twitter:description', pageMeta.description);
      html = upsertMetaTag(html, 'name', 'twitter:image', `${baseUrl}/twitter-image.jpg`);

      // Inject page-specific JSON-LD schemas (BreadcrumbList, FAQPage, etc.)
      if (pageMeta.jsonLd) {
        for (const schema of pageMeta.jsonLd) {
          html = injectJsonLd(html, schema);
        }
      }

      // SSR body render — all users get pre-rendered content for fast FCP
      if (ssrRender) {
        try {
          const { html: ssrHtml } = ssrRender(req.path);
          if (ssrHtml) {
            html = injectSSR(html, ssrHtml);
          }
        } catch (ssrError) {
          console.error('[SSR] Marketing page render error:', ssrError);
        }
      }

      res.setHeader('Content-Type', 'text/html');
      res.setHeader('Cache-Control', 'public, s-maxage=600, stale-while-revalidate=86400, max-age=0');
      res.setHeader('X-SSR-Status', ssrRender ? 'active' : 'disabled');
      res.send(html);
    } catch (error) {
      console.error('[SSR Meta] Error injecting marketing page meta:', error);
      next();
    }
  });

  // Serve static landing pages from client/public (e.g., /landing/hiring-insights.html)
  // These bypass the SPA and are served directly as static HTML
  if (fs.existsSync(clientPublicPath)) {
    app.use(express.static(clientPublicPath, {
      extensions: ['html'],
      index: false,
      setHeaders: (res) => {
        res.setHeader('Cache-Control', 'public, max-age=3600');
      }
    }));
  }

  // Cache policy: cache-bust hashed assets aggressively, but keep index.html no-cache
  app.use(express.static(distPath, {
    setHeaders: (res, filePath) => {
      if (filePath.endsWith('index.html')) {
        res.setHeader('Cache-Control', 'no-cache, must-revalidate');
      } else if (filePath.includes('/assets/')) {
        // hashed assets
        res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      } else {
        res.setHeader('Cache-Control', 'public, max-age=3600');
      }
    }
  }));

  // Server-side JSON-LD + SSR body injection for job detail pages
  // This ensures Googlebot sees structured data AND rendered content without executing JavaScript
  app.get('/jobs/:param', async (req, res, next) => {
    try {
      const { param } = req.params;

      if (RESERVED_JOB_PATHS.has(param)) {
        next();
        return;
      }

      const identifier = parseJobIdentifier(param);

      // Fetch job data
      let job;
      if (identifier.type === 'id') {
        job = await storage.getJobWithRecruiter(identifier.value as number);
      } else {
        job = await storage.getJobBySlug(identifier.value as string);
      }

      // Gap 3: Return proper HTTP status codes for crawlers
      if (!job) {
        res.status(404).setHeader('Content-Type', 'text/html');
        res.send('<!DOCTYPE html><html><head><meta name="robots" content="noindex"><title>Job Not Found</title></head><body><h1>404 — Job not found</h1></body></html>');
        return;
      }
      if (!job.isActive || job.status !== 'approved') {
        const reason = (job as any).deactivationReason === 'filled'
          ? 'This position has been filled.'
          : 'This job listing is no longer active.';
        res.status(410).setHeader('Content-Type', 'text/html');
        res.send(`<!DOCTYPE html><html><head><meta name="robots" content="noindex"><title>Job No Longer Available</title></head><body><h1>410 — ${reason}</h1></body></html>`);
        return;
      }

      // Read the index.html template
      const indexPath = path.resolve(distPath, "index.html");
      let html = await fs.promises.readFile(indexPath, "utf-8");

      // Generate JSON-LD
      const baseUrl = process.env.BASE_URL || 'https://ealana.com';
      const jobUrl = job.slug ? `${baseUrl}/jobs/${job.slug}` : `${baseUrl}/jobs/${job.id}`;
      const pageTitle = `${job.title} | ealana`;
      const publicJob=toPublicJob(job,jobBriefEnabled()?'canonical':'legacy');
      const metaDescription = jobMetaDescription(job,jobBriefEnabled()?'canonical':'legacy');

      const jsonLd = generateJobPostingSchema({
        id: job.id,
        title: job.title,
        // Prose JD, never the parsed-requirements JSON (original_jd drift):
        // the raw blob leaked internal scoring config into public schema/metas.
        description: resolveJobDescription(job,jobBriefEnabled()?'canonical':'legacy').text,
        location: job.location,
        type: job.type,
        skills: job.skills as string[] | null,
        clientName: job.client?.name ?? null,
        clientDomain: job.client?.domain ?? null,
        createdAt: job.createdAt,
        deadline: job.deadline,
        expiresAt: job.expiresAt,
        slug: job.slug,
        salaryMin: (job as any).salaryMin ?? null,
        salaryMax: (job as any).salaryMax ?? null,
        salaryPeriod: (job as any).salaryPeriod ?? null,
        experienceYears: (job as any).experienceYears ?? null,
        educationRequirement: (job as any).educationRequirement ?? null,
      }, baseUrl);

      // Inject job-specific meta tags for crawlers that don't run JS
      html = upsertTitle(html, pageTitle);
      html = upsertMetaTag(html, 'name', 'title', pageTitle);
      html = upsertMetaTag(html, 'name', 'description', metaDescription);
      html = upsertLinkRel(html, 'canonical', jobUrl);
      html = upsertMetaTag(html, 'property', 'og:title', pageTitle);
      html = upsertMetaTag(html, 'property', 'og:description', metaDescription);
      html = upsertMetaTag(html, 'property', 'og:url', jobUrl);
      html = upsertMetaTag(html, 'property', 'og:type', 'website');
      html = upsertMetaTag(html, 'property', 'og:image', `${baseUrl}/og-image.jpg`);
      html = upsertMetaTag(html, 'name', 'twitter:card', 'summary_large_image');
      html = upsertMetaTag(html, 'name', 'twitter:title', pageTitle);
      html = upsertMetaTag(html, 'name', 'twitter:description', metaDescription);
      html = upsertMetaTag(html, 'name', 'twitter:image', `${baseUrl}/twitter-image.jpg`);

      // Only inject if JSON-LD generation succeeded
      if (jsonLd) {
        html = injectJsonLd(html, jsonLd, 'jobposting');
      }

      // SSR body render — only for crawlers (avoids hydration cost for real users)
      const bot = isCrawler(req);
      if (ssrRender && bot) {
        try {
          // Pre-populate query cache with the job data we already fetched
          const initialData: Record<string, unknown> = {
            [JSON.stringify(["/api/jobs", param])]: publicJob,
          };
          const { html: ssrHtml } = ssrRender(`/jobs/${param}`, initialData);
          if (ssrHtml) {
            html = injectSSR(html, ssrHtml);
          }
        } catch (ssrError) {
          console.error('[SSR] Job detail render error:', ssrError);
        }
      }

      // Serve the modified HTML
      res.setHeader('Content-Type', 'text/html');
      res.setHeader('Cache-Control', 'public, s-maxage=300, stale-while-revalidate=3600, max-age=0');
      res.setHeader('Vary', 'User-Agent');
      res.send(html);
    } catch (error) {
      console.error('[SSR JSON-LD] Error injecting job schema:', error);
      // Fall through to regular SPA serving on error
      next();
    }
  });

  // Known SPA routes that should return 200 (client-side routing handles them)
  const KNOWN_SPA_ROUTES = new Set([
    ...Object.keys(MARKETING_PAGES),
    '/candidate-auth', '/recruiter-auth', '/verify-email', '/reset-password',
    '/register-hiring-manager', '/accept-co-recruiter', '/register-co-recruiter',
    '/recruiter-dashboard', '/admin', '/admin-dashboard', '/admin-super-dashboard',
    '/unified-admin-dashboard', '/applications', '/candidates', '/my-jobs',
    '/jobs/post', '/clients', '/profile/settings', '/my-dashboard', '/candidate-setup',
    '/hiring-manager', '/application-management', '/analytics',
    '/org/settings', '/org/team', '/org/billing', '/org/domain', '/org/analytics', '/org/choice',
    '/blocked/seat-removed', '/admin/forms', '/admin/email-templates',
  ]);

  function isKnownRoute(path: string): boolean {
    if (KNOWN_SPA_ROUTES.has(path)) return true;
    // Dynamic routes: /jobs/:id, /jobs/:id/*, /recruiters/:id, /form/*, /client-shortlist/*
    if (/^\/jobs\/[^/]+/.test(path)) return true;
    if (/^\/recruiters\/[^/]+/.test(path)) return true;
    if (/^\/form\//.test(path)) return true;
    if (/^\/client-shortlist\//.test(path)) return true;
    // Emailed links: /verify-email/:token and /reset-password/:token.
    if (/^\/(verify-email|reset-password)\/[^/]+$/.test(path)) return true;
    if (/^\/admin\//.test(path)) return true;
    return false;
  }

  // Public pages that may reach the fallback: marketing pages (after a render error) and the
  // public job and recruiter pages. Everything else known here is a sign-in or application page.
  function isPublicContentRoute(path: string): boolean {
    return Object.prototype.hasOwnProperty.call(MARKETING_PAGES, path)
      || /^\/jobs\/[^/]+/.test(path) || /^\/recruiters\/[^/]+/.test(path);
  }

  // fall through to index.html if the file doesn't exist
  app.use("*", async (req, res) => {
    // Use originalUrl (not req.path which may be '/' in app.use('*') context)
    const routePath = normalizeRoutePath(req.originalUrl);
    const statusCode = isKnownRoute(routePath) ? 200 : 404;
    if (isProtectedAppRoute(routePath)) {
      res.setHeader('Cache-Control', 'no-store, private');
      res.setHeader('X-SSR-Status', 'client-shell');
    } else {
      res.setHeader('Cache-Control', 'no-cache, must-revalidate');
    }
    // Read file and send with explicit status (sendFile overrides status to 200)
    let html = await fs.promises.readFile(path.resolve(distPath, "index.html"), "utf-8");
    if (statusCode === 404) {
      html = upsertTitle(html, 'Page Not Found | ealana');
      html = upsertMetaTag(html, 'name', 'description', 'This page does not exist or has moved.');
      html = upsertMetaTag(html, 'name', 'robots', 'noindex, nofollow');
    } else if (!isPublicContentRoute(routePath)) {
      // Sign-in pages and the application shell are not search results.
      html = upsertMetaTag(html, 'name', 'robots', 'noindex, nofollow');
    }
    // Nothing served from this fallback is the homepage (it has its own handler above).
    html = removeLinkRel(html, 'canonical');
    res.status(statusCode).setHeader('Content-Type', 'text/html').send(html);
  });
}
