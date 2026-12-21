import { readFile, readdir, access } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';

const root = process.cwd();
const output = join(root, 'site-dist');
const errors = [];
const warnings = [];
const exists = async (path) => access(path).then(() => true).catch(() => false);
const routeFiles = new Map([
  ['/', 'index.html'], ['/web-design', 'web-design.html'],
  ['/seo-services', 'seo-services.html'], ['/digital-marketing', 'digital-marketing.html'],
  ['/graphic-design', 'graphic-design.html'], ['/rental-management', 'rental-management.html'],
  ['/pricing', 'pricing.html'], ['/blog/', 'blog/index.html'],
  ['/admin', 'admin/index.html'], ['/admin/', 'admin/index.html'],
  ['/request', 'admin/index.html'], ['/request/', 'admin/index.html'],
  ['/webazi-admin.html', 'admin/index.html'],
]);

async function htmlFiles(dir, prefix = '') {
  const found = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    const rel = join(prefix, entry.name);
    if (entry.isDirectory()) found.push(...await htmlFiles(path, rel));
    else if (entry.isFile() && entry.name.endsWith('.html')) found.push(rel.split(sep).join('/'));
  }
  return found;
}

function attrs(tag) {
  return Object.fromEntries([...tag.matchAll(/([\w:-]+)\s*=\s*(["'])(.*?)\2/gs)].map((m) => [m[1].toLowerCase(), m[3]]));
}

function targetFor(href) {
  const url = new URL(href, 'https://www.webazi.co.ke');
  if (url.origin !== 'https://www.webazi.co.ke') return null;
  const pathname = decodeURIComponent(url.pathname);
  if (routeFiles.has(pathname)) return join(output, routeFiles.get(pathname));
  if (pathname.endsWith('/')) return join(output, pathname.slice(1), 'index.html');
  if (pathname.endsWith('.html')) return join(output, pathname.slice(1));
  const clean = pathname.slice(1);
  const routeHtml = join(output, `${clean}.html`);
  return routeHtml;
}

const files = await htmlFiles(output);
if (!files.length) errors.push('No HTML files were generated in site-dist.');
let checkedPages = 0;
let checkedLinks = 0;

for (const file of files) {
  if (file.startsWith('admin/')) continue;
  const fullPath = join(output, file);
  const html = await readFile(fullPath, 'utf8');
  const titles = [...html.matchAll(/<title\b[^>]*>([\s\S]*?)<\/title>/gi)];
  const h1s = [...html.matchAll(/<h1\b[^>]*>/gi)];
  const canonicals = [...html.matchAll(/<link\b[^>]*>/gi)].map((m) => attrs(m[0])).filter((a) => (a.rel || '').toLowerCase() === 'canonical');
  const descriptions = [...html.matchAll(/<meta\b[^>]*>/gi)].map((m) => attrs(m[0])).filter((a) => (a.name || '').toLowerCase() === 'description');
  const viewports = [...html.matchAll(/<meta\b[^>]*>/gi)].map((m) => attrs(m[0])).filter((a) => (a.name || '').toLowerCase() === 'viewport');

  if (titles.length !== 1 || !titles[0][1].trim()) errors.push(`${file}: expected exactly one non-empty title.`);
  if (h1s.length !== 1) errors.push(`${file}: expected exactly one H1; found ${h1s.length}.`);
  if (canonicals.length !== 1 || !canonicals[0].href) errors.push(`${file}: expected exactly one canonical URL.`);
  if (descriptions.length !== 1 || !descriptions[0].content?.trim()) errors.push(`${file}: expected exactly one meta description.`);
  if (viewports.length !== 1) errors.push(`${file}: expected exactly one viewport meta tag.`);

  for (const match of html.matchAll(/<script\b[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    try { JSON.parse(match[1]); }
    catch { errors.push(`${file}: invalid JSON-LD structured data.`); }
  }

  for (const match of html.matchAll(/<img\b[^>]*>/gi)) {
    const image = attrs(match[0]);
    if (!Object.hasOwn(image, 'alt')) errors.push(`${file}: image missing alt text (${image.src || 'unknown source'}).`);
    if (image.src && !/^(https?:|data:|blob:)/i.test(image.src)) {
      const target = image.src.startsWith('/') ? join(output, image.src.slice(1)) : resolve(output, file, '..', image.src);
      if (!await exists(target)) errors.push(`${file}: missing image asset ${image.src}.`);
    }
  }

  for (const match of html.matchAll(/<a\b[^>]*>/gi)) {
    const href = attrs(match[0]).href;
    if (!href || /^(#|mailto:|tel:|javascript:|data:|blob:|https?:|\/\/)/i.test(href)) continue;
    const target = targetFor(href);
    if (!target) continue;
    checkedLinks++;
    if (!await exists(target)) errors.push(`${file}: broken internal link ${href}.`);
  }
  checkedPages++;
}

const sitemap = await readFile(join(output, 'sitemap.xml'), 'utf8').catch(() => '');
if (!sitemap) errors.push('sitemap.xml is missing from the production output.');
const sitemapUrls = [...sitemap.matchAll(/<loc>(.*?)<\/loc>/g)].map((m) => m[1].trim());
if (!sitemapUrls.length) errors.push('sitemap.xml contains no URLs.');
for (const url of sitemapUrls) {
  try {
    const parsed = new URL(url);
    if (parsed.origin !== 'https://www.webazi.co.ke') errors.push(`Sitemap URL uses an unexpected host: ${url}`);
    const path = parsed.pathname;
    const target = routeFiles.has(path) ? join(output, routeFiles.get(path)) : path.endsWith('/') ? join(output, path.slice(1), 'index.html') : path.endsWith('.html') ? join(output, path.slice(1)) : join(output, `${path.slice(1)}.html`);
    if (!await exists(target)) errors.push(`Sitemap URL has no generated page: ${url}`);
  } catch { errors.push(`Invalid sitemap URL: ${url}`); }
}

const vercel = JSON.parse(await readFile(join(root, 'vercel.json'), 'utf8'));
const adminNoindex = vercel.headers?.some((rule) => rule.source === '/admin' && rule.headers?.some((header) => header.key.toLowerCase() === 'x-robots-tag' && /noindex/i.test(header.value)));
if (!adminNoindex) errors.push('The /admin route must send X-Robots-Tag: noindex.');

const requestRewrite = vercel.rewrites?.some((rule) => ['/request', '/request/'].includes(rule.source) && rule.destination === '/admin/index.html');
if (!requestRewrite) errors.push('The public /request route must resolve to the request-form application.');
const requestNoindex = vercel.headers?.some((rule) => rule.source === '/request' && rule.headers?.some((header) => header.key.toLowerCase() === 'x-robots-tag' && /noindex/i.test(header.value)));
if (!requestNoindex) errors.push('The /request route must send X-Robots-Tag: noindex.');

const allPublicHtml = (await htmlFiles(output)).filter((file) => !file.startsWith('admin/'));
for (const file of allPublicHtml) {
  const html = await readFile(join(output, file), 'utf8');
  for (const match of html.matchAll(/<a\b[^>]*>/gi)) {
    const href = attrs(match[0]).href || '';
    if (/https?:\/\/(?:api\.)?whatsapp\.com\/send|https?:\/\/wa\.me\/|whatsapp:\/\/send/i.test(href)) {
      errors.push(`${file}: public CTA still points directly to WhatsApp instead of /request.`);
    }
  }
}

const homepage = await readFile(join(output, 'index.html'), 'utf8').catch(() => '');
for (const staleLabel of ['Open WhatsApp Chat', 'Request Call Back via WhatsApp', 'Confirm Booking via WhatsApp', 'Chat with us on WhatsApp', 'Chat on WhatsApp']) {
  if (homepage.includes(staleLabel)) errors.push(`index.html: outdated contact CTA label remains: ${staleLabel}.`);
}
if (!homepage.includes('sendContactRequest()')) errors.push('index.html: the contact request panel is not connected to the request form.');
if (/from\(['"]projects['"]\)\.select\(['"]\*['"]\)/.test(homepage)) errors.push('index.html: public project tracking must not query the projects table directly.');
if (!homepage.includes("rpc('track_project'")) errors.push('index.html: public project tracking must use the allowlisted track_project RPC.');
if (!homepage.includes('class="floating-side-nav"')) errors.push('index.html: floating side navigation is missing.');
if ((homepage.match(/class="floating-side-nav"/g) || []).length !== 1) errors.push('index.html: expected exactly one floating side navigation.');
for (const page of ['home', 'services', 'portfolio', 'pricing', 'about']) {
  if (!homepage.includes(`data-page="${page}"`)) errors.push(`index.html: floating side navigation is missing the ${page} link.`);
}
if (!homepage.includes("document.querySelectorAll('.floating-side-nav a[data-page]'")) errors.push('index.html: floating side navigation active state is not synchronized with page navigation.');

for (const privatePath of ['SECURITY.md', 'webazi-admin.html', 'supabase', 'admin-dashboard']) {
  if (await exists(join(output, privatePath))) errors.push(`Private/source-only path leaked into production output: ${privatePath}`);
}

console.log(`Site validation: ${checkedPages} public HTML pages, ${checkedLinks} internal links, ${sitemapUrls.length} sitemap URLs checked.`);
if (warnings.length) console.warn(warnings.join('\n'));
if (errors.length) {
  console.error(`\n${errors.length} validation error(s):\n- ${errors.join('\n- ')}`);
  process.exitCode = 1;
} else {
  console.log('All production-site checks passed.');
}
