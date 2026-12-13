import type { ResolvedOrg } from './types.js';

const HOSTS = ['api.salesforce.com', 'test.api.salesforce.com', 'dev.api.salesforce.com'] as const;
export type SfapHost = typeof HOSTS[number];
const MAX_BYTES = 2 * 1024 * 1024;
/** A 429 is rejected before processing, so it is the one failure that is safe to replay. */
export const RATE_LIMIT_RETRIES = 2;
export const RATE_LIMIT_DEFAULT_SECONDS = 60;
export const RATE_LIMIT_MAX_SECONDS = 65;

/** Seconds to wait after a 429: `Retry-After` (seconds) if present, else `reset=N` in Salesforce's message, else 60; capped at 65. */
export function rateLimitWaitSeconds(retryAfter: string | null, body: unknown): number {
  const header = retryAfter?.trim();
  const fromHeader = header && /^\d{1,6}$/.test(header) ? Number(header) : undefined;
  const text = JSON.stringify(body ?? '');
  const fromBody = /\breset=(\d{1,6})\b/.exec(text)?.[1];
  const seconds = fromHeader ?? (fromBody === undefined ? RATE_LIMIT_DEFAULT_SECONDS : Number(fromBody));
  return Math.min(RATE_LIMIT_MAX_SECONDS, Math.max(1, seconds));
}

function pause(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(signal.reason); return; }
    const done = () => { clearTimeout(timer); signal?.removeEventListener('abort', abort); };
    const abort = () => { done(); reject(signal!.reason); };
    const timer = setTimeout(() => { done(); resolve(); }, ms);
    signal?.addEventListener('abort', abort, { once: true });
  });
}

/** Salesforce's own reason for a failed call, bounded: `{message}`, `[{message}]`, `{error:{message}}` or `{error}`. */
function failureReason(body: unknown): string {
  const row = (Array.isArray(body) ? body[0] : body) as Record<string, unknown> | undefined;
  const nested = row?.error && typeof row.error === 'object' ? row.error as Record<string, unknown> : undefined;
  const text = [row?.message, nested?.message, row?.errorMessage, row?.error_description, row?.error].find(value => typeof value === 'string' && value.trim());
  if (typeof text !== 'string') return '';
  const said = text.replace(/\s+/g, ' ').trim().slice(0, 300);
  return ` Salesforce said: ${said}${/[.!?]$/.test(said) ? '' : '.'}`;
}

/** No caller-supplied URL, redirects, unbounded bodies, or replay after an ambiguous POST failure. */
export class AgentforceTransport {
  constructor(private readonly fetcher: typeof fetch = fetch, private readonly sleep: (ms: number, signal?: AbortSignal) => Promise<void> = pause) {}

  private async json(url: string, init: RequestInit, signal?: AbortSignal): Promise<{ status: number; body: Record<string, unknown>; retryAfter: string | null }> {
    const response = await this.fetcher(url, { ...init, redirect: 'error', signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(60_000)]) : AbortSignal.timeout(60_000) });
    if (Number(response.headers.get('content-length')) > MAX_BYTES) {
      await response.body?.cancel();
      throw new Error('Salesforce response exceeds the 2 MiB limit.');
    }
    const reader = response.body?.getReader();
    let bytes = 0;
    const chunks: Uint8Array[] = [];
    try {
      while (reader) {
        const { done, value } = await reader.read();
        if (done) break;
        bytes += value.length;
        if (bytes > MAX_BYTES) { await reader.cancel(); throw new Error('Salesforce response exceeds the 2 MiB limit.'); }
        chunks.push(value);
      }
    } finally { reader?.releaseLock(); }
    let body: Record<string, unknown> = {};
    try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { /* HTTP status is sufficient for failures. */ }
    return { status: response.status, retryAfter: response.headers.get('retry-after'), body: body && typeof body === 'object' ? body : {} };
  }

  async bootstrap(org: ResolvedOrg, signal?: AbortSignal): Promise<string> {
    const url = new URL(org.instanceUrl);
    if (url.protocol !== 'https:' || !/(^|\.)(salesforce\.com|force\.com|salesforce\.mil)$/.test(url.hostname) || url.port || url.username || url.password) throw new Error('Agentforce requires an HTTPS Salesforce org.');
    const result = await this.json(`${url.origin}/agentforce/bootstrap/nameduser`, { headers: { Cookie: `sid=${org.accessToken}`, Accept: 'application/json' } }, signal);
    if (result.status !== 200 || typeof result.body.access_token !== 'string' || !result.body.access_token) throw new Error(`Agentforce authentication failed (HTTP ${result.status}). Reconnect the org and check Agentforce access.`);
    return result.body.access_token;
  }

  async request(token: string, path: string, body?: unknown, host?: SfapHost, signal?: AbortSignal, onRateLimit?: (seconds: number) => void): Promise<{ host: SfapHost; body: Record<string, unknown> }> {
    if (!/^\/einstein\/(ai-agent\/v1\.1\/|platform\/v1\/models\/)/.test(path) || /[?#]/.test(path)) throw new Error('Unsupported Agentforce endpoint.');
    if (host && !HOSTS.includes(host)) throw new Error('Unsupported Agentforce host.');
    for (const candidate of host ? [host] : HOSTS) {
      const send = () => this.json(`https://${candidate}${path}`, {
        method: body === undefined ? 'GET' : 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json', 'x-client-name': 'zana', 'x-attributed-client': 'no-builder', 'x-sfdc-app-context': 'EinsteinGPT', ...(path.includes('/models/') ? { 'x-client-feature-id': 'ai-platform-models-connected-app' } : {}) },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {})
      }, signal);
      let result = await send();
      let retries = 0;
      // Only a 429 is replayed (bounded, waiting for the limit window); every other failure stays "not retried".
      while (result.status === 429 && retries < RATE_LIMIT_RETRIES) {
        const seconds = rateLimitWaitSeconds(result.retryAfter, result.body);
        onRateLimit?.(seconds);
        await this.sleep(seconds * 1000, signal);
        retries++;
        result = await send();
      }
      if (result.status === 404 && !host && candidate !== HOSTS.at(-1)) continue;
      if (result.status < 200 || result.status >= 300) throw new Error(`Salesforce ${path.includes('/models/') ? 'Models' : 'Preview'} API returned HTTP ${result.status}.${failureReason(result.body)} ${result.status === 401 || result.status === 403 ? 'Check org authentication, API scopes, and feature permissions.' : result.status === 404 ? 'This org or model does not support the requested API.' : result.status === 429 ? `Retried ${retries} time${retries === 1 ? '' : 's'} after waiting for the limit to reset; start a fresh run later.` : 'The request was not retried; start a fresh run before continuing.'}`);
      return { host: candidate, body: result.body };
    }
    throw new Error('Agentforce endpoint unavailable.');
  }
}
