import type { PlaywrightWorkerArgs } from '@playwright/test';

/**
 * A request context that sends no Basic Auth, extra headers or cookies.
 *
 * Playwright Test fills every option that newContext() leaves out with the
 * project's `use` options, so `playwright.request.newContext({ baseURL })`
 * inherits httpCredentials (send: 'always') from playwright.config.ts and is
 * authenticated. Setting these keys explicitly, even to empty values, stops
 * that inheritance. tests/e2e/anonymous-request.spec.ts guards this.
 */
export function newAnonymousRequestContext(
  playwright: PlaywrightWorkerArgs['playwright'],
  baseURL: string | undefined,
) {
  return playwright.request.newContext({
    baseURL,
    httpCredentials: undefined,
    extraHTTPHeaders: {},
    storageState: { cookies: [], origins: [] },
  });
}
