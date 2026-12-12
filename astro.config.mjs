import { defineConfig } from 'astro/config';
import react from '@astrojs/react';
import { SITE_URL } from './src/lib/seo.mjs';

export default defineConfig({
  site: SITE_URL,
  output: 'static',
  integrations: [react()],
  devToolbar: { enabled: false },
});
