import { describe, expect, it, vi } from 'vitest';
import { AgentforceTransport, rateLimitWaitSeconds } from '../lib/agentforce-transport.js';
import type { ResolvedOrg } from '../lib/types.js';
const org = { instanceUrl: 'https://test.my.salesforce.com', accessToken: 'SECRET' } as ResolvedOrg;
const path = '/einstein/ai-agent/v1.1/preview/sessions';
const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
describe('Agentforce bounded transport', () => {
  it('bootstraps only on a Salesforce HTTPS origin, blocks redirects and keeps tokens out of returned data', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(reply({ access_token: 'JWT' }));
    const transport = new AgentforceTransport(fetcher);
    expect(await transport.bootstrap(org)).toBe('JWT');
    expect(fetcher).toHaveBeenCalledWith('https://test.my.salesforce.com/agentforce/bootstrap/nameduser', expect.objectContaining({ redirect: 'error', headers: { Cookie: 'sid=SECRET', Accept: 'application/json' }, signal: expect.any(AbortSignal) }));
    for (const instanceUrl of ['http://test.my.salesforce.com', 'https://salesforce.com.evil.example', 'https://salesforce.com:444', 'https://me@my.salesforce.com']) await expect(transport.bootstrap({ ...org, instanceUrl })).rejects.toThrow('HTTPS Salesforce');
    fetcher.mockResolvedValueOnce(reply({}, 401));
    await expect(transport.bootstrap(org)).rejects.toThrow('authentication');
  });
  it('walks known hosts only on 404; pinned sends and failed POSTs never replay', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(reply({}, 404)).mockResolvedValueOnce(reply({ sessionId: '1' }));
    const transport = new AgentforceTransport(fetcher);
    expect((await transport.request('JWT', path, { test: true })).host).toBe('test.api.salesforce.com');
    expect(fetcher.mock.calls.map(c => c[0])).toEqual([`https://api.salesforce.com${path}`, `https://test.api.salesforce.com${path}`]);
    fetcher.mockClear().mockResolvedValue(reply({}, 404));
    await expect(transport.request('JWT', path, {}, 'test.api.salesforce.com')).rejects.toThrow('404');
    expect(fetcher).toHaveBeenCalledTimes(1);
    fetcher.mockClear().mockResolvedValue(reply({}, 500));
    await expect(transport.request('JWT', path, {})).rejects.toThrow('not retried');
    expect(fetcher).toHaveBeenCalledTimes(1);
    fetcher.mockResolvedValue(reply({}, 403));
    await expect(transport.request('JWT', '/einstein/platform/v1/models/example/chat-generations', {})).rejects.toThrow('Models API');
    fetcher.mockClear().mockResolvedValue(reply({}, 404));
    await expect(transport.request('JWT', path)).rejects.toThrow('404');
    expect(fetcher).toHaveBeenCalledTimes(3);
  });
  it('sends x-client-feature-id only on Models API calls, never on preview session calls', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply({}));
    const transport = new AgentforceTransport(fetcher);
    const models = '/einstein/platform/v1/models/example/chat-generations';
    await transport.request('JWT', path, { test: true });
    await transport.request('JWT', `${path}/abc/messages`, { message: {} });
    await transport.request('JWT', models, {});
    const headers = fetcher.mock.calls.map(c => (c[1] as RequestInit).headers as Record<string, string>);
    expect(headers[0]).not.toHaveProperty('x-client-feature-id');
    expect(headers[1]).not.toHaveProperty('x-client-feature-id');
    expect(headers[2]['x-client-feature-id']).toBe('ai-platform-models-connected-app');
    for (const h of headers) expect(h).toEqual(expect.objectContaining({ 'x-client-name': 'zana', 'x-attributed-client': 'no-builder', 'x-sfdc-app-context': 'EinsteinGPT' }));
  });
  it('bounds both declared and streaming bodies; tolerates empty/non-JSON errors', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response('x', { headers: { 'content-length': '3000000' } })).mockResolvedValueOnce(new Response('x'.repeat(2097153))).mockResolvedValueOnce(new Response('<html>', { status: 500 })).mockResolvedValueOnce(new Response(null, { status: 500 }));
    const transport = new AgentforceTransport(fetcher);
    await expect(transport.request('JWT', path)).rejects.toThrow('2 MiB');
    await expect(transport.request('JWT', path)).rejects.toThrow('2 MiB');
    await expect(transport.request('JWT', path)).rejects.toThrow('500');
    await expect(transport.request('JWT', path)).rejects.toThrow('500');
    await expect(transport.request('JWT', '/arbitrary')).rejects.toThrow('Unsupported');
    await expect(transport.request('JWT', path + '?redirect=evil')).rejects.toThrow('Unsupported');
    await expect(transport.request('JWT', path, undefined, 'evil.example' as never)).rejects.toThrow('Unsupported');
  });
  it("includes Salesforce's own bounded reason for a rejected call", async () => {
    const models = '/einstein/platform/v1/models/sfdc_ai__DefaultOpenAIGPT4OmniMini/chat-generations';
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(reply({ errorCode: 'BAD_REQUEST', message: 'The requested provider is disabled for this org: OpenAI' }, 400))
      .mockResolvedValueOnce(reply([{ message: 'Session  expired.\n' }], 400))
      .mockResolvedValueOnce(reply({ error: { message: 'x'.repeat(400) } }, 400))
      .mockResolvedValueOnce(reply({ error: 'invalid_token' }, 401))
      .mockResolvedValueOnce(reply({ message: 42 }, 400));
    const transport = new AgentforceTransport(fetcher);
    await expect(transport.request('JWT', models, {})).rejects.toThrow('Models API returned HTTP 400. Salesforce said: The requested provider is disabled for this org: OpenAI. The request was not retried');
    await expect(transport.request('JWT', path, {})).rejects.toThrow('HTTP 400. Salesforce said: Session expired. The request');
    await expect(transport.request('JWT', path, {})).rejects.toThrow(`Salesforce said: ${'x'.repeat(300)}. The request`);
    await expect(transport.request('JWT', path, {})).rejects.toThrow('HTTP 401. Salesforce said: invalid_token. Check org authentication');
    await expect(transport.request('JWT', path, {})).rejects.toThrow(/^Salesforce Preview API returned HTTP 400\. The request/);
  });
  it('passes cancellation through and does not leak credential-bearing network errors as API content', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async (_url, init) => { init?.signal?.throwIfAborted(); return reply(null); });
    const transport = new AgentforceTransport(fetcher);
    const c = new AbortController(); c.abort();
    await expect(transport.request('JWT', path, {}, undefined, c.signal)).rejects.toThrow();
    expect((await transport.request('JWT', path)).body).toEqual({});
  });
  describe('429 rate limit', () => {
    const models = '/einstein/platform/v1/models/m/chat-generations';
    const limited = (init: ResponseInit = {}, message = 'You have exceeded your rate limit. {limit=100, remaining=0, reset=7, key=tokens;minute;100}') => new Response(JSON.stringify({ message }), { status: 429, ...init });
    it('waits for reset (or Retry-After) and replays at most twice, announcing each wait', async () => {
      const sleep = vi.fn(async () => undefined);
      const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(limited()).mockResolvedValueOnce(limited({ headers: { 'retry-after': '3' } })).mockResolvedValueOnce(reply({ ok: 1 }));
      const waits: number[] = [];
      const result = await new AgentforceTransport(fetcher, sleep).request('JWT', models, {}, undefined, undefined, s => waits.push(s));
      expect(result.body).toEqual({ ok: 1 });
      expect(sleep.mock.calls.map(c => c[0])).toEqual([7000, 3000]);
      expect(waits).toEqual([7, 3]);
      expect(fetcher).toHaveBeenCalledTimes(3);
    });
    it('gives up after two retries with a message that says so', async () => {
      const sleep = vi.fn(async () => undefined);
      const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => limited());
      await expect(new AgentforceTransport(fetcher, sleep).request('JWT', models, {})).rejects.toThrow('HTTP 429. Salesforce said: You have exceeded your rate limit. {limit=100, remaining=0, reset=7, key=tokens;minute;100}. Retried 2 times');
      expect(fetcher).toHaveBeenCalledTimes(3);
    });
    it('never replays other failures', async () => {
      const sleep = vi.fn(async () => undefined);
      for (const status of [400, 500, 503]) {
        const fetcher = vi.fn<typeof fetch>().mockResolvedValue(reply({}, status));
        await expect(new AgentforceTransport(fetcher, sleep).request('JWT', models, {})).rejects.toThrow('not retried');
        expect(fetcher).toHaveBeenCalledTimes(1);
      }
      expect(sleep).not.toHaveBeenCalled();
    });
    it('stops waiting when the run is cancelled', async () => {
      const controller = new AbortController();
      const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => limited());
      const pending = new AgentforceTransport(fetcher).request('JWT', models, {}, undefined, controller.signal);
      await vi.waitFor(() => expect(fetcher).toHaveBeenCalledTimes(1));
      controller.abort(new Error('stopped'));
      await expect(pending).rejects.toThrow('stopped');
      expect(fetcher).toHaveBeenCalledTimes(1);
    });
    it('parses the wait defensively and caps it at 65 seconds', () => {
      expect(rateLimitWaitSeconds('12', {})).toBe(12);
      expect(rateLimitWaitSeconds(null, { message: 'x {reset=30, y}' })).toBe(30);
      expect(rateLimitWaitSeconds('Wed, 21 Oct 2026 07:28:00 GMT', {})).toBe(60);
      expect(rateLimitWaitSeconds(null, {})).toBe(60);
      expect(rateLimitWaitSeconds('9999', {})).toBe(65);
      expect(rateLimitWaitSeconds('0', {})).toBe(1);
    });
  });
});
