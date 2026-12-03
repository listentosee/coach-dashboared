import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { POST } from './route';

const mocks = vi.hoisted(() => ({ getUser: vi.fn(), rpc: vi.fn() }));
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({ auth: { getUser: mocks.getUser }, rpc: mocks.rpc }),
}));

const peerId = 'dd4ac573-3a4d-438b-90ad-68651c014ca0';
const request = (body: unknown) => new NextRequest('https://dashboard.invalid/api/messaging/conversations/dm', {
  method: 'POST',
  body: JSON.stringify(body),
});

describe('direct conversation request', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.getUser.mockResolvedValue({ data: { user: { id: 'fixture-user' } }, error: null });
    mocks.rpc.mockResolvedValue({ data: 'fixture-conversation', error: null });
  });

  it('returns the created conversation in the data envelope', async () => {
    const response = await POST(request({ userId: peerId }), {});
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      data: { conversationId: 'fixture-conversation' },
      error: null,
    });
  });

  it('returns only a validation code when the submitted user ID has the wrong type', async () => {
    const response = await POST(request({ userId: { email: 'fixture-private@example.invalid' } }), {});
    expect(response.status).toBe(422);
    expect(await response.json()).toEqual({
      data: null,
      error: { code: 'VALIDATION_ERROR', message: 'Invalid request data', details: ['invalid_type'] },
    });
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
});
