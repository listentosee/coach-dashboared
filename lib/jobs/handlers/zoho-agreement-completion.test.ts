import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { handleClaimedZohoAgreementCompletion } from './zoho-agreement-completion';

const mocks = vi.hoisted(() => ({ rpc: vi.fn(), upload: vi.fn(), getZohoAccessToken: vi.fn() }));
vi.mock('server-only', () => ({}));
vi.mock('@/lib/integrations/zoho/token', () => ({ getZohoAccessToken: mocks.getZohoAccessToken }));

const requestId = '123456789012345678';
const job = { id: 'fixture-job', attempts: 2 };
const claim = { p_job_id: job.id, p_attempt: job.attempts };
const client = { rpc: mocks.rpc, storage: { from: vi.fn(() => ({ upload: mocks.upload })) } };
const failure = { status: 'failed', error: 'Zoho agreement completion failed', retryInMs: 60_000 };
const run = () => handleClaimedZohoAgreementCompletion(job, client as unknown as Parameters<typeof handleClaimedZohoAgreementCompletion>[1]);

beforeEach(() => {
  vi.resetAllMocks();
  client.storage.from.mockReturnValue({ upload: mocks.upload });
  mocks.getZohoAccessToken.mockResolvedValue('fixture-oauth');
  mocks.rpc.mockImplementation(async (routine: string) => ({
    data: routine === 'begin_zoho_agreement_completion' ? { outcome: 'ready', requestId } : true,
    error: null,
  }));
  mocks.upload.mockResolvedValue({ error: null });
});

afterEach(() => vi.restoreAllMocks());

describe('claimed Zoho agreement completion', () => {
  it('uploads only the admitted signed PDF and completes by the current claim', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('%PDF-1.7 fixture'));
    expect(await run()).toEqual({ status: 'succeeded', output: { completed: 1, skipped: 0 } });
    expect(client.storage.from).toHaveBeenCalledExactlyOnceWith('signatures');
    expect(mocks.upload).toHaveBeenCalledExactlyOnceWith(`signed/${requestId}.pdf`, Buffer.from('%PDF-1.7 fixture'),
      { contentType: 'application/pdf', upsert: false });
    expect(mocks.rpc.mock.calls).toEqual([
      ['begin_zoho_agreement_completion', claim],
      ['complete_zoho_agreement_job', claim],
    ]);
  });

  it.each(['already_completed', 'print_mode'])('treats %s as a no-op without provider or Storage work', async (outcome) => {
    mocks.rpc.mockResolvedValueOnce({ data: { outcome }, error: null });
    expect(await run()).toEqual({ status: 'succeeded', output: { completed: 0, skipped: 1 } });
    expect(mocks.getZohoAccessToken).not.toHaveBeenCalled();
    expect(mocks.upload).not.toHaveBeenCalled();
  });

  it.each([
    () => new Response(''),
    () => new Response('invalid PDF'),
    () => new Response('%PDF-', { headers: { 'content-length': '5242881' } }),
    () => new Response(Buffer.concat([Buffer.from('%PDF-'), Buffer.alloc(5242880)])),
  ])('rejects invalid or oversized provider bytes and returns a fixed retry', async (response) => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(response());
    expect(await run()).toEqual(failure);
    expect(mocks.upload).not.toHaveBeenCalled();
    expect(mocks.rpc).toHaveBeenCalledOnce();
  });

  it('never calls Zoho or Storage for a denied claim', async () => {
    mocks.rpc.mockResolvedValueOnce({ data: null, error: { message: 'private fixture detail' } });
    expect(await run()).toEqual(failure);
    expect(mocks.getZohoAccessToken).not.toHaveBeenCalled();
    expect(mocks.upload).not.toHaveBeenCalled();
  });

  it('accepts the documented duplicate but leaves the job retryable if completion fails', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('%PDF-1.7 fixture'));
    mocks.upload.mockResolvedValueOnce({ error: { statusCode: '409', error: 'Duplicate' } });
    mocks.rpc.mockResolvedValueOnce({ data: { outcome: 'ready', requestId }, error: null })
      .mockResolvedValueOnce({ data: false, error: null });
    expect(await run()).toEqual(failure);
    expect(mocks.rpc.mock.calls[1]).toEqual(['complete_zoho_agreement_job', claim]);
  });
});
