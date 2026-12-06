import { createServer, type IncomingHttpHeaders } from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, test } from '@playwright/test';
import { newAnonymousRequestContext } from '../support/anonymous-request';

// The prelaunch access check proves that anonymous visitors are refused. The
// Playwright test runner copies every `use` option, including httpCredentials
// with send: 'always', into request contexts that do not set it themselves, so
// a plain playwright.request.newContext() is authenticated. Reproduce that
// configuration against a local echo server, independent of any deployment.
test.use({
  httpCredentials: { username: 'probe', password: 'probe', send: 'always' },
  extraHTTPHeaders: { Authorization: 'Basic cHJvYmU6cHJvYmU=' },
  storageState: {
    cookies: [
      {
        name: 'session',
        value: 'probe',
        domain: '127.0.0.1',
        path: '/',
        expires: -1,
        httpOnly: false,
        secure: false,
        sameSite: 'Lax',
      },
    ],
    origins: [],
  },
});

let origin: string;
const server = createServer((request, response) => {
  response.setHeader('content-type', 'application/json');
  response.end(JSON.stringify(request.headers));
});

test.beforeAll(async () => {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

test.afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
});

test('the configured request fixture sends credentials', async ({
  request,
}) => {
  const headers: IncomingHttpHeaders = await (
    await request.get(`${origin}/`)
  ).json();
  expect(headers.authorization).toBeDefined();
  expect(headers.cookie).toContain('session=probe');
});

test('anonymous request contexts send no credentials, headers or cookies', async ({
  playwright,
}) => {
  const anonymous = await newAnonymousRequestContext(playwright, origin);
  try {
    const response = await anonymous.get('/', { maxRedirects: 0 });
    const headers: IncomingHttpHeaders = await response.json();
    expect(headers.authorization).toBeUndefined();
    expect(headers.cookie).toBeUndefined();
  } finally {
    await anonymous.dispose();
  }
});
