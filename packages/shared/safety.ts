import type { TargetVerifyResult } from './contracts.ts';

export function getSandboxBaseUrl(): string {
  const port = process.env.SANDBOX_PORT || '3001';
  return `http://127.0.0.1:${port}`;
}

export function isSandboxTarget(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    const sandbox = new URL(getSandboxBaseUrl());
    return parsed.origin === sandbox.origin;
  } catch {
    return false;
  }
}

export function isPrivateOrReservedHost(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    h === 'localhost' ||
    h === '0.0.0.0' ||
    h === '::1' ||
    h === '::' ||
    h.endsWith('.local') ||
    h.endsWith('.internal')
  ) {
    return true;
  }

  // IPv4 private / loopback / link-local / CGNAT
  const ipv4Match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  if (ipv4Match) {
    const a = Number(ipv4Match[1]);
    const b = Number(ipv4Match[2]);
    if (a === 127) return true; // 127.0.0.0/8
    if (a === 10) return true; // 10.0.0.0/8
    if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
    if (a === 192 && b === 168) return true; // 192.168.0.0/16
    if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local / metadata
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
    if (a === 0) return true;
  }

  // IPv6 private ranges
  if (h.startsWith('fc') || h.startsWith('fd') || h.startsWith('fe80:') || h.startsWith('::ffff:127.')) {
    return true;
  }

  return false;
}

export interface SafeFetchOptions {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  timeoutMs?: number;
}

/**
 * Fetches a target URL while refusing cross-host redirects and private network hosts
 * (except the pre-authorized local NovaMart sandbox).
 */
export async function safeTargetFetch(rawUrl: string, opts: SafeFetchOptions = {}): Promise<Response> {
  const parsed = new URL(rawUrl);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Unsupported target protocol: ${parsed.protocol}`);
  }
  const sandbox = isSandboxTarget(rawUrl);
  if (!sandbox && isPrivateOrReservedHost(parsed.hostname)) {
    throw new Error(`Refused private or reserved network host: ${parsed.hostname}`);
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? 8000);

  try {
    const res = await fetch(parsed.toString(), {
      method: opts.method ?? 'GET',
      headers: opts.headers,
      body: opts.body,
      redirect: 'manual',
      signal: controller.signal,
    });

    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get('location');
      if (location) {
        const nextUrl = new URL(location, parsed);
        if (nextUrl.host !== parsed.host) {
          throw new Error(`Refused cross-host redirect from ${parsed.host} to ${nextUrl.host}`);
        }
      }
    }
    return res;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Verifies target authorization before every attack:
 * - Bundled NovaMart sandbox is pre-authorized.
 * - External targets require /.well-known/faultline-verify.txt or <meta name="faultline-verify" content="...">.
 */
export async function verifyTargetOwnership(
  rawUrl: string,
  expectedToken?: string
): Promise<TargetVerifyResult> {
  const checkedAt = new Date().toISOString();
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return {
      targetUrl: rawUrl,
      authorized: false,
      isSandbox: false,
      method: 'rejected',
      reason: 'Invalid URL format.',
      checkedAt,
    };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return {
      targetUrl: rawUrl,
      authorized: false,
      isSandbox: false,
      method: 'rejected',
      reason: 'Only http and https URLs are permitted.',
      checkedAt,
    };
  }

  if (isSandboxTarget(rawUrl)) {
    return {
      targetUrl: parsed.origin,
      authorized: true,
      isSandbox: true,
      method: 'sandbox',
      reason: 'Bundled NovaMart sandbox is pre-authorized.',
      checkedAt,
    };
  }

  if (isPrivateOrReservedHost(parsed.hostname)) {
    return {
      targetUrl: parsed.origin,
      authorized: false,
      isSandbox: false,
      method: 'rejected',
      reason: `Refused private network address (${parsed.hostname}). Only the bundled sandbox is pre-authorized.`,
      checkedAt,
    };
  }

  // Check /.well-known/faultline-verify.txt
  try {
    const wellKnownUrl = new URL('/.well-known/faultline-verify.txt', parsed.origin).toString();
    const res = await safeTargetFetch(wellKnownUrl, { timeoutMs: 4000 });
    if (res.ok) {
      const text = (await res.text()).trim();
      const valid = expectedToken ? text.includes(expectedToken) : text.startsWith('faultline-verify=') || text.length >= 8;
      if (valid) {
        return {
          targetUrl: parsed.origin,
          authorized: true,
          isSandbox: false,
          method: 'well-known',
          reason: 'Verified via /.well-known/faultline-verify.txt token.',
          checkedAt,
        };
      }
    }
  } catch {
    // Fall through to meta tag check
  }

  // Check <meta name="faultline-verify" content="...">
  try {
    const htmlRes = await safeTargetFetch(parsed.origin, { timeoutMs: 4000 });
    if (htmlRes.ok) {
      const html = await htmlRes.text();
      const metaMatch = /<meta\s+[^>]*name=["']faultline-verify["'][^>]*content=["']([^"']+)["'][^>]*>/i.exec(html);
      if (metaMatch && (!expectedToken || metaMatch[1] === expectedToken)) {
        return {
          targetUrl: parsed.origin,
          authorized: true,
          isSandbox: false,
          method: 'meta-tag',
          reason: 'Verified via faultline-verify meta tag.',
          checkedAt,
        };
      }
    }
  } catch (err) {
    return {
      targetUrl: parsed.origin,
      authorized: false,
      isSandbox: false,
      method: 'rejected',
      reason: err instanceof Error ? err.message : 'Unable to reach external target for verification.',
      checkedAt,
    };
  }

  return {
    targetUrl: parsed.origin,
    authorized: false,
    isSandbox: false,
    method: 'rejected',
    reason: 'Missing .well-known/faultline-verify.txt token or faultline-verify meta tag.',
    checkedAt,
  };
}

export class SlidingWindowRateLimiter {
  private timestamps: number[] = [];
  private readonly maxRequests: number;
  private readonly windowMs: number;

  constructor(maxRequests = 40, windowMs = 1000) {
    this.maxRequests = maxRequests;
    this.windowMs = windowMs;
  }

  async acquire(): Promise<void> {
    while (true) {
      const now = Date.now();
      this.timestamps = this.timestamps.filter((t) => now - t < this.windowMs);
      if (this.timestamps.length < this.maxRequests) {
        this.timestamps.push(now);
        return;
      }
      const waitMs = Math.max(10, this.windowMs - (now - this.timestamps[0]));
      await new Promise((r) => setTimeout(r, waitMs));
    }
  }
}
