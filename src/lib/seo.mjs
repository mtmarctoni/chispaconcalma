// Intended launch origin, not an indexing switch or proof of domain ownership.
export const SITE_URL = 'https://chispaconcalma.com/';

export const homeMetadata = {
  title: 'Organización digital y diseño web | Chispa con Calma',
  description:
    'Organizo la parte digital de tu negocio: sistemas, proyectos y web, para que tus ideas avancen sin agobios.',
  canonical: SITE_URL,
  siteName: 'Chispa con Calma',
  language: 'es',
};

export const homeStructuredData = {
  '@context': 'https://schema.org',
  '@graph': [
    {
      '@type': 'WebSite',
      '@id': `${SITE_URL}#website`,
      url: SITE_URL,
      name: homeMetadata.siteName,
      inLanguage: homeMetadata.language,
      publisher: { '@id': `${SITE_URL}#yolanda` },
    },
    {
      '@type': 'WebPage',
      '@id': `${SITE_URL}#webpage`,
      url: homeMetadata.canonical,
      name: homeMetadata.title,
      description: homeMetadata.description,
      inLanguage: homeMetadata.language,
      isPartOf: { '@id': `${SITE_URL}#website` },
      about: { '@id': `${SITE_URL}#yolanda` },
    },
    {
      '@type': 'Person',
      '@id': `${SITE_URL}#yolanda`,
      name: 'Yolanda Muñoz',
    },
  ],
};

/** Serialize JSON for an HTML script element without permitting HTML injection. */
export function serializeJsonLd(value) {
  const escapes = {
    '<': '\\u003c',
    '>': '\\u003e',
    '&': '\\u0026',
    '\u2028': '\\u2028',
    '\u2029': '\\u2029',
  };
  return JSON.stringify(value).replace(
    /[<>&\u2028\u2029]/gu,
    (character) => escapes[character],
  );
}
