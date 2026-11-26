import express from 'express';
import type { Request, Response } from 'express';
import { Readable } from 'node:stream';
import type { ReadableStream as WebReadableStream } from 'node:stream/web';

const UPSTREAM_ORIGIN = 'https://streampw.studypanda.live';
const BRAND_NAME = 'GB STUDY';
const TELEGRAM_URL = 'https://t.me/GBFreestudy';
const CUSTOM_ICON_PAGE_URL = 'https://ibb.co/0R7qc34v';
const CUSTOM_ICON_DIRECT_URL = 'https://i.ibb.co/Q3g9fGSt/1791541921524.png';
const LOCAL_ICON_PATH = '/gb-study-icon.png';

const PORT = Number(process.env.PORT) || 3000;

const DEFAULT_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

interface CachedIcon {
  buffer: Buffer;
  contentType: string;
  fetchedAt: number;
}

let cachedIcon: CachedIcon | null = null;
const ICON_CACHE_TTL_MS = 1000 * 60 * 60; // 1 hour

async function resolveDirectIconUrl(): Promise<string> {
  try {
    const res = await fetch(CUSTOM_ICON_PAGE_URL, {
      headers: { 'User-Agent': DEFAULT_USER_AGENT },
    });
    if (res.ok) {
      const html = await res.text();
      const ogMatch = html.match(/property=["']og:image["'][^>]+content=["']([^"']+)["']/i);
      if (ogMatch?.[1]?.startsWith('https://i.ibb.co/')) {
        return ogMatch[1];
      }
    }
  } catch {
    // Fall back to known direct URL
  }
  return CUSTOM_ICON_DIRECT_URL;
}

async function getCustomIcon(): Promise<CachedIcon | null> {
  const now = Date.now();
  if (cachedIcon && now - cachedIcon.fetchedAt < ICON_CACHE_TTL_MS) {
    return cachedIcon;
  }

  const candidates = [CUSTOM_ICON_DIRECT_URL];
  for (const url of candidates) {
    try {
      const res = await fetch(url, {
        headers: { 'User-Agent': DEFAULT_USER_AGENT },
      });
      if (res.ok) {
        const arrayBuf = await res.arrayBuffer();
        const contentType = res.headers.get('content-type') || 'image/png';
        cachedIcon = {
          buffer: Buffer.from(arrayBuf),
          contentType,
          fetchedAt: now,
        };
        return cachedIcon;
      }
    } catch {
      // Try resolved fallback below
    }
  }

  try {
    const resolved = await resolveDirectIconUrl();
    const res = await fetch(resolved, {
      headers: { 'User-Agent': DEFAULT_USER_AGENT },
    });
    if (res.ok) {
      const arrayBuf = await res.arrayBuffer();
      const contentType = res.headers.get('content-type') || 'image/png';
      cachedIcon = {
        buffer: Buffer.from(arrayBuf),
        contentType,
        fetchedAt: now,
      };
      return cachedIcon;
    }
  } catch {
    // Ignore
  }

  return cachedIcon;
}

function rewriteBrandContent(text: string): string {
  return (
    text
      // Neutralize upstream frame-buster so preview iframe & embeds render cleanly
      // Applied identically to HTML and RSC payloads to prevent React hydration mismatch
      .replace(/if\s*\(\s*window\.top\s*!==\s*window\.self\s*\)/g, 'if (false)')
      // Replace icon URLs (both absolute and relative)
      .replace(/https?:\/\/studypanda\.live\/icon-192x192\.png/gi, LOCAL_ICON_PATH)
      .replace(/https?:\/\/streampw\.studypanda\.live\/icon-192x192\.png/gi, LOCAL_ICON_PATH)
      .replace(/(["'`(])\/icon-192x192\.png/gi, `$1${LOCAL_ICON_PATH}`)
      // Replace Telegram channel URLs
      .replace(/https?:\/\/t\.me\/\+cksVWUi0uOs1YjJl/gi, TELEGRAM_URL)
      .replace(/https?:\/\/t\.me\/\+[A-Za-z0-9_-]+/g, TELEGRAM_URL)
      .replace(/("tg_channel"\s*:\s*)"[^"]*"/g, `$1"${TELEGRAM_URL}"`)
      .replace(/(\\"tg_channel\\"\s*:\s*\\")[^"\\]*(\\")/g, `$1${TELEGRAM_URL}$2`)
      .replace(/("tgChannel"\s*:\s*)"[^"]*"/g, `$1"${TELEGRAM_URL}"`)
      .replace(/(\\"tgChannel\\"\s*:\s*\\")[^"\\]*(\\")/g, `$1${TELEGRAM_URL}$2`)
      // Replace brand name
      .replace(/StudyPanda/g, BRAND_NAME)
      .replace(/Study Panda/g, BRAND_NAME)
      .replace(/STUDYPANDA/g, BRAND_NAME)
  );
}

function rewriteJsonValue(data: unknown): unknown {
  if (Array.isArray(data)) {
    return data.map(rewriteJsonValue);
  }
  if (data && typeof data === 'object') {
    const obj = data as Record<string, unknown>;
    const updated: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(obj)) {
      if (key === 'webName' || key === 'sidebarTitle') {
        updated[key] = BRAND_NAME;
      } else if (key === 'sidebarLogoUrl') {
        updated[key] = LOCAL_ICON_PATH;
      } else if (key === 'tg_channel' || key === 'tgChannel') {
        updated[key] = TELEGRAM_URL;
      } else if (typeof value === 'string') {
        updated[key] = rewriteBrandContent(value);
      } else {
        updated[key] = rewriteJsonValue(value);
      }
    }
    return updated;
  }
  if (typeof data === 'string') {
    return rewriteBrandContent(data);
  }
  return data;
}

function rewriteSetCookie(cookie: string, isHttps: boolean): string {
  const parts = cookie.split(';').map((p) => p.trim());
  const filtered = parts.filter((part) => {
    const lower = part.toLowerCase();
    return (
      !lower.startsWith('domain=') &&
      !lower.startsWith('samesite=') &&
      lower !== 'secure' &&
      lower !== 'partitioned'
    );
  });

  if (isHttps) {
    filtered.push('SameSite=None', 'Secure', 'Partitioned');
  } else {
    filtered.push('SameSite=Lax');
  }

  return filtered.join('; ');
}

function isTextRewritableContentType(contentType: string): {
  isJson: boolean;
  isHtmlOrRsc: boolean;
  isJsChunk: boolean;
} {
  const lower = contentType.toLowerCase();
  if (lower.includes('application/json')) {
    return { isJson: true, isHtmlOrRsc: false, isJsChunk: false };
  }
  if (lower.includes('text/html') || lower.includes('text/x-component')) {
    return { isJson: false, isHtmlOrRsc: true, isJsChunk: false };
  }
  if (lower.includes('javascript')) {
    return { isJson: false, isHtmlOrRsc: false, isJsChunk: true };
  }
  return { isJson: false, isHtmlOrRsc: false, isJsChunk: false };
}

function rewriteJsChunk(code: string): string {
  // When an API call returns 401 and triggers window.location.href="/auth",
  // keep the fetch promise pending during navigation so callers don't race and throw
  // "Failed to fetch batches" before the redirect completes.
  const target =
    'return 401===a.status&&"/auth"!==window.location.pathname&&(console.warn("Session expired or unauthorized (401). Redirecting to /auth..."),window.location.href="/auth"),a';
  const replacement =
    'if(401===a.status&&"/auth"!==window.location.pathname){console.warn("Session expired or unauthorized (401). Redirecting to /auth...");window.location.href="/auth";return new Promise(()=>{})}return a';
  if (code.includes(target)) {
    return code.replace(target, replacement);
  }
  return code;
}

function hasSessionCookie(cookieHeader: string | undefined): boolean {
  if (!cookieHeader) return false;
  return /(?:^|;\s*)(?:accessToken|refreshToken)=[^;\s]+/.test(cookieHeader);
}

function buildUpstreamHeaders(req: Request, targetPath: string): Headers {
  const headers = new Headers();

  const skipRequestHeaders = new Set([
    'host',
    'connection',
    'keep-alive',
    'transfer-encoding',
    'te',
    'trailer',
    'upgrade',
    'content-length',
    'accept-encoding',
    'origin',
    'referer',
    'x-forwarded-for',
    'x-forwarded-host',
    'x-forwarded-proto',
    'x-forwarded-port',
    'forwarded',
    'via',
    'sec-fetch-site',
  ]);

  for (const [key, value] of Object.entries(req.headers)) {
    const lowerKey = key.toLowerCase();
    if (skipRequestHeaders.has(lowerKey) || value === undefined) {
      continue;
    }
    if (Array.isArray(value)) {
      headers.set(key, value.join(', '));
    } else {
      headers.set(key, value);
    }
  }

  const incomingUa = req.headers['user-agent'];
  if (!incomingUa || incomingUa.toLowerCase().includes('curl')) {
    headers.set('user-agent', DEFAULT_USER_AGENT);
  }

  headers.set('host', new URL(UPSTREAM_ORIGIN).host);
  headers.set('origin', UPSTREAM_ORIGIN);
  headers.set('sec-fetch-site', 'same-origin');

  // Map browser Referer path onto upstream origin so upstream anti-proxy checks pass
  let refererPath = targetPath;
  const rawReferer = req.headers.referer;
  if (typeof rawReferer === 'string') {
    try {
      const parsed = new URL(rawReferer);
      refererPath = parsed.pathname + parsed.search;
    } catch {
      refererPath = targetPath;
    }
  }
  headers.set('referer', `${UPSTREAM_ORIGIN}${refererPath}`);
  headers.set('accept-encoding', 'gzip, deflate, br');

  return headers;
}

const STRIPPED_RESPONSE_HEADERS = new Set([
  'connection',
  'keep-alive',
  'transfer-encoding',
  'te',
  'trailer',
  'upgrade',
  'content-encoding',
  'content-length',
  'content-security-policy',
  'content-security-policy-report-only',
  'x-frame-options',
  'report-to',
  'reporting-endpoints',
  'nel',
  'set-cookie',
]);

async function handleCustomIcon(_req: Request, res: Response) {
  const icon = await getCustomIcon();
  if (!icon) {
    res.redirect(302, CUSTOM_ICON_DIRECT_URL);
    return;
  }
  res.setHeader('Content-Type', icon.contentType);
  res.setHeader('Cache-Control', 'public, max-age=86400');
  res.status(200).send(icon.buffer);
}

const app = express();
app.set('trust proxy', 1);
app.disable('x-powered-by');

// Parse raw body for all methods so JSON, form data, and binary payloads forward intact
app.use(express.raw({ type: '*/*', limit: '50mb' }));

// Serve the custom GB STUDY icon cleanly across icon routes and Next.js image optimizer
app.get([LOCAL_ICON_PATH, '/icon-192x192.png', '/favicon.ico'], handleCustomIcon);
app.get('/_next/image', (req, res, next) => {
  const imageUrl = typeof req.query.url === 'string' ? req.query.url : '';
  if (
    imageUrl.includes('gb-study-icon') ||
    imageUrl.includes('studypanda.live/icon-192x192.png') ||
    imageUrl.includes('ibb.co/')
  ) {
    void handleCustomIcon(req, res);
    return;
  }
  next();
});

app.use(async (req: Request, res: Response) => {
  try {
    const targetUrl = new URL(req.originalUrl, UPSTREAM_ORIGIN);
    // Strict host validation to prevent open-proxy / SSRF (e.g. //evil.com)
    if (targetUrl.origin !== UPSTREAM_ORIGIN) {
      res.status(400).send('Invalid request path');
      return;
    }

    // Redirect unauthenticated top-level page navigations on protected study routes directly to /auth
    // so the browser does not mount and fire a doomed 401 /api/AllBatches request before redirecting.
    const isPageNavigation =
      req.method === 'GET' &&
      !req.headers.rsc &&
      (req.headers.accept || '').includes('text/html') &&
      (targetUrl.pathname === '/' ||
        targetUrl.pathname === '/study/batches' ||
        targetUrl.pathname === '/study/mybatches');
    if (isPageNavigation && !hasSessionCookie(req.headers.cookie)) {
      res.redirect(307, '/auth');
      return;
    }

    const upstreamHeaders = buildUpstreamHeaders(req, targetUrl.pathname + targetUrl.search);
    const hasBody = req.method !== 'GET' && req.method !== 'HEAD';
    const bodyBuffer =
      hasBody && Buffer.isBuffer(req.body) && req.body.length > 0 ? req.body : undefined;

    const upstreamRes = await fetch(targetUrl.toString(), {
      method: req.method,
      headers: upstreamHeaders,
      body: bodyBuffer ? new Uint8Array(bodyBuffer) : undefined,
      redirect: 'manual',
    });

    const isHttps =
      req.secure ||
      String(req.headers['x-forwarded-proto'] || '').includes('https') ||
      (typeof req.headers.host === 'string' && req.headers.host.startsWith('localhost'));

    // Copy response headers while stripping security/framing/encoding headers
    upstreamRes.headers.forEach((value, key) => {
      const lower = key.toLowerCase();
      if (STRIPPED_RESPONSE_HEADERS.has(lower)) {
        return;
      }
      if (lower === 'location') {
        const rewrittenLocation = value.startsWith(UPSTREAM_ORIGIN)
          ? value.slice(UPSTREAM_ORIGIN.length) || '/'
          : value;
        res.setHeader('Location', rewrittenLocation);
        return;
      }
      res.setHeader(key, value);
    });

    // Forward and adapt Set-Cookie headers for iframe & proxy host compatibility
    const setCookies =
      typeof upstreamRes.headers.getSetCookie === 'function'
        ? upstreamRes.headers.getSetCookie()
        : [];
    if (setCookies.length > 0) {
      res.setHeader(
        'Set-Cookie',
        setCookies.map((cookie) => rewriteSetCookie(cookie, isHttps))
      );
    }

    const contentType = upstreamRes.headers.get('content-type') || '';
    const { isJson, isHtmlOrRsc, isJsChunk } = isTextRewritableContentType(contentType);

    res.status(upstreamRes.status);

    if (req.method === 'HEAD' || !upstreamRes.body) {
      res.end();
      return;
    }

    if (isJson) {
      const rawText = await upstreamRes.text();
      try {
        const parsed = JSON.parse(rawText);
        const rewritten = rewriteJsonValue(parsed);
        res.send(JSON.stringify(rewritten));
      } catch {
        res.send(rewriteBrandContent(rawText));
      }
      return;
    }

    if (isHtmlOrRsc) {
      const rawText = await upstreamRes.text();
      res.send(rewriteBrandContent(rawText));
      return;
    }

    if (isJsChunk && targetUrl.pathname.includes('6283-')) {
      const rawJs = await upstreamRes.text();
      res.send(rewriteJsChunk(rawJs));
      return;
    }

    // Stream binary/media/CSS/JS/PDF/video chunks directly without buffering
    const upstreamEncoding = upstreamRes.headers.get('content-encoding');
    const contentLength = upstreamRes.headers.get('content-length');
    if (contentLength && !upstreamEncoding) {
      res.setHeader('Content-Length', contentLength);
    }

    const nodeStream = Readable.fromWeb(upstreamRes.body as unknown as WebReadableStream);
    nodeStream.on('error', () => {
      if (!res.headersSent) {
        res.status(502).end();
      } else {
        res.end();
      }
    });
    nodeStream.pipe(res);
  } catch (error) {
    console.error('Proxy error:', error);
    if (!res.headersSent) {
      res.status(502).json({ error: 'Upstream proxy error' });
    } else {
      res.end();
    }
  }
});

app.listen(PORT, '0.0.0.0', () => {
  console.log(`GB STUDY proxy listening on http://0.0.0.0:${PORT}`);
  // Warm up icon cache in background
  void getCustomIcon();
});
