import { expect, test } from '@playwright/test';

test.use({ javaScriptEnabled: false });

const canonical = 'https://chispaconcalma.com/';
const title = 'Organización digital y diseño web | Chispa con Calma';
const description =
  'Organizo la parte digital de tu negocio: sistemas, proyectos y web, para que tus ideas avancen sin agobios.';

test('homepage delivers one complete metadata set without JavaScript', async ({
  page,
}) => {
  await page.goto('/');
  const head = page.locator('head');
  await expect(head.locator('title')).toHaveCount(1);
  await expect(page).toHaveTitle(title);
  await expect(page.locator('html')).toHaveAttribute('lang', 'es');
  for (const [name, content] of [
    ['description', description],
    ['robots', 'noindex, nofollow'],
    ['twitter:card', 'summary'],
    ['twitter:title', title],
    ['twitter:description', description],
  ]) {
    const meta = head.locator(`meta[name="${name}"]`);
    await expect(meta).toHaveCount(1);
    await expect(meta).toHaveAttribute('content', content);
  }
  for (const [property, content] of [
    ['og:title', title],
    ['og:description', description],
    ['og:type', 'website'],
    ['og:site_name', 'Chispa con Calma'],
    ['og:url', canonical],
  ]) {
    const meta = head.locator(`meta[property="${property}"]`);
    await expect(meta).toHaveCount(1);
    await expect(meta).toHaveAttribute('content', content);
  }
  const link = head.locator('link[rel="canonical"]');
  await expect(link).toHaveCount(1);
  await expect(link).toHaveAttribute('href', canonical);
  // No image is advertised before publication rights are confirmed.
  await expect(
    head.locator('meta[property="og:image"], meta[name="twitter:image"]'),
  ).toHaveCount(0);
});

test('canonical identities never inherit review hosts, tracking queries or fragments', async ({
  page,
}) => {
  await page.goto('/?utm_source=seo-audit#inicio');
  await expect(page.locator('head link[rel="canonical"]')).toHaveAttribute(
    'href',
    canonical,
  );
  await expect(page.locator('head meta[property="og:url"]')).toHaveAttribute(
    'content',
    canonical,
  );
  const graph = JSON.parse(
    (await page
      .locator('head script[type="application/ld+json"]')
      .textContent())!,
  );
  for (const node of graph['@graph']) {
    expect(node['@id']).toMatch(
      /^https:\/\/chispaconcalma\.com\/#(?:website|webpage|yolanda)$/,
    );
    if (node.url) expect(node.url).toBe(canonical);
  }
  await expect(page.locator('head meta[name="robots"]')).toHaveAttribute(
    'content',
    'noindex, nofollow',
  );
});

test('initial structured data describes only the visible website and person', async ({
  page,
}) => {
  await page.goto('/');
  const script = page.locator('head script[type="application/ld+json"]');
  await expect(script).toHaveCount(1);
  const graph = JSON.parse((await script.textContent())!);
  expect(graph['@context']).toBe('https://schema.org');
  expect(graph['@graph']).toHaveLength(3);
  const [website, webpage, person] = graph['@graph'];
  expect(website).toEqual({
    '@type': 'WebSite',
    '@id': `${canonical}#website`,
    url: canonical,
    name: 'Chispa con Calma',
    inLanguage: 'es',
    publisher: { '@id': `${canonical}#yolanda` },
  });
  expect(webpage).toEqual({
    '@type': 'WebPage',
    '@id': `${canonical}#webpage`,
    url: canonical,
    name: title,
    description,
    inLanguage: 'es',
    isPartOf: { '@id': website['@id'] },
    about: { '@id': person['@id'] },
  });
  expect(person).toEqual({
    '@type': 'Person',
    '@id': `${canonical}#yolanda`,
    name: 'Yolanda Muñoz',
  });
  await expect(page.locator('#sobre-mi')).toContainText(person.name);
});

test('prelaunch does not publish an XML sitemap', async ({ request }) => {
  for (const path of ['/sitemap.xml', '/sitemap-index.xml']) {
    const response = await request.get(path);
    expect(response.headers()['content-type'] || '').not.toMatch(/xml/i);
    expect(await response.text()).not.toMatch(/<(?:urlset|sitemapindex)\b/i);
  }
});
