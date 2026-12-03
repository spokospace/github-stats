import { test, expect } from '@playwright/test';

// Only the documentation page may be indexed; images, API answers and errors
// carry X-Robots-Tag: noindex (Search Console listed /icon URLs as soft 404s).
test.describe('Search indexing headers', () => {
  const baseUrl = process.env.BASE_URL || 'http://localhost:8787';

  test('documentation page stays indexable', async ({ request }) => {
    const response = await request.get(`${baseUrl}/`);
    expect(response.status()).toBe(200);
    expect(response.headers()['x-robots-tag']).toBeUndefined();
  });

  for (const path of ['/icon?name=check&size=16', '/icon?name=no-such-icon', '/icons', '/stack?techs=Vue']) {
    test(`${path} is noindex`, async ({ request }) => {
      const response = await request.get(`${baseUrl}${path}`);
      expect(response.headers()['x-robots-tag']).toBe('noindex');
    });
  }

  test('unknown path answers 404, not a 200 endpoint list', async ({ request }) => {
    const response = await request.get(`${baseUrl}/no-such-endpoint`);
    expect(response.status()).toBe(404);
    expect((await response.json()).endpoints).toContain('/icon');
  });

  test('robots.txt is a real robots file', async ({ request }) => {
    const response = await request.get(`${baseUrl}/robots.txt`);
    expect(response.status()).toBe(200);
    expect(response.headers()['content-type']).toContain('text/plain');
    expect(await response.text()).toContain('User-agent: *');
  });
});
