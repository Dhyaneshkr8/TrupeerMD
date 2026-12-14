import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../apps/server/src/app.ts';
import { makeCtx, type TestCtx } from '../helpers.ts';

let t: TestCtx;
let app: FastifyInstance;
beforeEach(async () => {
  t = makeCtx();
  app = await buildApp(t.ctx, {});
});
afterEach(async () => {
  await app.close();
  t.cleanup();
});

const create = async (markdown: string) => JSON.parse((await app.inject({ method: 'POST', url: '/api/documents', payload: { markdown } })).body) as { id: string };
const search = async (q: string) => app.inject(`/api/search?q=${encodeURIComponent(q)}`);

describe('search', () => {
  test('finds substrings case-insensitively, with line numbers and bounded snippets', async () => {
    const a = await create('# Alpha\n\nThe Annotation tool\nmore\nan ANNOTATED shot and annotations again and annotate\n');
    await create('# Beta\n\nnothing relevant\n');
    const r = JSON.parse((await search('annot')).body);
    expect(r.results).toHaveLength(1);
    const hit = r.results[0];
    expect(hit.documentId).toBe(a.id);
    expect(hit.count).toBe(4);
    expect(hit.snippets).toHaveLength(3); // capped
    expect(hit.snippets[0]).toMatchObject({ line: 3, match: 'Annot' });
    expect(hit.snippets[0].before + hit.snippets[0].match + hit.snippets[0].after).toContain('The Annotation tool');
  });

  test('ranks title matches first, then by count; escapes regex characters; unicode folds', async () => {
    const body = await create('# Notes\n\nplan plan plan\n');
    const title = await create('# Plan\n\nonce plan\n');
    const r = JSON.parse((await search('PLAN')).body);
    expect(r.results.map((x: { documentId: string }) => x.documentId)).toEqual([title.id, body.id]);
    expect(r.results[0].titleMatch).toBe(true);
    await create('# Math\n\nuse a.*b (c) [d] here\n');
    expect(JSON.parse((await search('a.*b (c) [d]')).body).results).toHaveLength(1);
    await create('# Café\n\nCAFÉ au lait\n');
    expect(JSON.parse((await search('café')).body).results.length).toBe(1);
  });

  test('ignores image URLs, deleted documents; validates the query', async () => {
    const d = await create('# Pics\n\n![shot](/api/images/11111111-2222-4333-8444-555555555555)\n');
    expect(JSON.parse((await search('images')).body).results).toHaveLength(0);
    expect(JSON.parse((await search('11111111')).body).results).toHaveLength(0);
    await create('# Gone\n\nzebra\n').then(async (g) => app.inject({ method: 'DELETE', url: `/api/documents/${g.id}` }));
    expect(JSON.parse((await search('zebra')).body).results).toHaveLength(0);
    expect((await search('   ')).statusCode).toBe(400);
    expect((await search('x'.repeat(201))).statusCode).toBe(400);
    expect(d.id).toBeTruthy();
  });
});
