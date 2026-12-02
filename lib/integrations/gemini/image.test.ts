import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { generateImage } from './image';

const fetchMock = vi.fn();

beforeEach(() => {
  vi.stubGlobal('fetch', fetchMock);
  fetchMock.mockReset();
});

afterEach(() => vi.unstubAllGlobals());

describe('Gemini image transport', () => {
  it('puts the API key in the documented header and keeps it out of the URL', async () => {
    fetchMock.mockResolvedValueOnce(Response.json({
      candidates: [{ content: { parts: [{ inlineData: { mimeType: 'image/png', data: 'AQID' } }] } }],
    }));

    await expect(generateImage({ prompt: 'Fixture', model: 'fixture-model' }, 'fixture-key')).resolves.toMatchObject({
      bytes: Buffer.from([1, 2, 3]),
      mimeType: 'image/png',
    });
    expect(fetchMock).toHaveBeenCalledExactlyOnceWith(
      'https://generativelanguage.googleapis.com/v1beta/models/fixture-model:generateContent',
      expect.objectContaining({ headers: expect.objectContaining({ 'x-goog-api-key': 'fixture-key' }), redirect: 'error' }),
    );
  });

  it('does not surface the provider response body on HTTP failure', async () => {
    fetchMock.mockResolvedValueOnce(new Response('fixture-provider-detail', { status: 502 }));

    await expect(generateImage({ prompt: 'Fixture' }, 'fixture-key'))
      .rejects.toThrow(/^Gemini API returned HTTP 502$/);
  });
});
