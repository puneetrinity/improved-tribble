// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { existsSync, symlinkSync, unlinkSync } from 'node:fs';
import { resolve } from 'node:path';

vi.mock('../storage', () => ({ storage: {
  getJobWithRecruiter: async () => undefined,
  getJobBySlug: async () => undefined,
} }));

describe('fallback pages do not inherit the homepage canonical', () => {
  const app = express();
  let ownedAssetLink = false;
  beforeAll(async () => {
    // Source-module invocation has a different dirname than the built server.
    if (!existsSync(resolve('server/public'))) {
      symlinkSync(resolve('dist/public'), resolve('server/public'), 'dir');
      ownedAssetLink = true;
    }
    const { serveStatic } = await import('../vite');
    await serveStatic(app);
  });
  afterAll(() => { if (ownedAssetLink) unlinkSync(resolve('server/public')); });

  it('a missing page has no canonical and stays noindex', async () => {
    const missing = await request(app).get('/this-page-does-not-exist');
    expect(missing.status).toBe(404);
    expect(missing.text).not.toContain('rel="canonical"');
    expect(missing.text).toContain('noindex, nofollow');
  });

  it('sign-in and application pages have no canonical and are noindex', async () => {
    for (const path of ['/recruiter-auth', '/candidate-auth', '/recruiter-dashboard', '/org/settings']) {
      const res = await request(app).get(path);
      expect(res.status).toBe(200);
      expect(res.text).not.toContain('rel="canonical"');
      expect(res.text).toContain('noindex, nofollow');
    }
  });

  it('the homepage keeps its canonical and a public recruiter page is not noindexed', async () => {
    const home = await request(app).get('/');
    expect(home.text).toContain('<link rel="canonical" href="https://ealana.com/" />');
    expect(home.text).not.toContain('noindex');
    const publicProfile = await request(app).get('/recruiters/some-recruiter');
    expect(publicProfile.text).not.toContain('rel="canonical"');
    expect(publicProfile.text).not.toContain('noindex');
  });
});
