import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  SITE_URL,
  homeMetadata,
  homeStructuredData,
  serializeJsonLd,
} from '../../src/lib/seo.mjs';

test('homepage metadata uses the intended canonical domain and approved service title', () => {
  assert.equal(SITE_URL, 'https://chispaconcalma.com/');
  assert.deepEqual(homeMetadata, {
    title: 'Organización digital y diseño web | Chispa con Calma',
    description:
      'Organizo la parte digital de tu negocio: sistemas, proyectos y web, para que tus ideas avancen sin agobios.',
    canonical: 'https://chispaconcalma.com/',
    siteName: 'Chispa con Calma',
    language: 'es',
  });
});

test('structured data links only known website, page and person facts', () => {
  assert.deepEqual(homeStructuredData, {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'WebSite',
        '@id': 'https://chispaconcalma.com/#website',
        url: 'https://chispaconcalma.com/',
        name: 'Chispa con Calma',
        inLanguage: 'es',
        publisher: { '@id': 'https://chispaconcalma.com/#yolanda' },
      },
      {
        '@type': 'WebPage',
        '@id': 'https://chispaconcalma.com/#webpage',
        url: 'https://chispaconcalma.com/',
        name: 'Organización digital y diseño web | Chispa con Calma',
        description:
          'Organizo la parte digital de tu negocio: sistemas, proyectos y web, para que tus ideas avancen sin agobios.',
        inLanguage: 'es',
        isPartOf: { '@id': 'https://chispaconcalma.com/#website' },
        about: { '@id': 'https://chispaconcalma.com/#yolanda' },
      },
      {
        '@type': 'Person',
        '@id': 'https://chispaconcalma.com/#yolanda',
        name: 'Yolanda Muñoz',
      },
    ],
  });
});

test('JSON-LD serialization cannot end its HTML script and preserves Spanish text', () => {
  const value = {
    name: 'Yolanda Muñoz',
    text: '</script><script>alert("chispa & calma")</script>\u2028\u2029',
    nested: { quotes: '"', apostrophe: "'", empty: null },
  };
  const output = serializeJsonLd(value);
  assert.doesNotMatch(output, /[<>&\u2028\u2029]/u);
  assert.deepEqual(JSON.parse(output), value);
  assert.match(output, /Yolanda Muñoz/);
});
