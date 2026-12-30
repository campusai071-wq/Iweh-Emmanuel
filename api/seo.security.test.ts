import { describe, it, expect, beforeEach } from 'vitest';
import { EventEmitter } from 'node:events';
import http from 'node:http';
import type https from 'node:https';
import type { Request, Response } from 'express';
import {
  escapeHtml,
  safeDecodeSlug,
  safeUrl,
  safeJsonForScript,
  replaceSafe,
  renderMarkdownToHtml,
  generateFastSEOFallback,
  injectSEO,
  clearSeoCache,
  MAX_SEO_CACHE_ENTRIES,
  getSeoCacheSize,
} from './seo.js';
import {
  ALLOWED_RASTER_MIME_TYPES,
  MAX_IMAGE_BYTES,
  SUPPORTED_REDIRECT_STATUS_CODES,
  normalizeMimeType,
  verifyRasterMagicBytes,
  isPrivateOrReservedIp,
  isBlockedHostname,
  resolveAndValidatePublicHost,
  createPinnedLookup,
  fetchSingleHop,
  fetchSafeRemoteImage,
  handleArticleImageRequest,
  clearArticleImageCache,
} from './articleImage.js';

const BASE_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Default Title</title>
  <meta name="description" content="Default description" />
  <link rel="canonical" href="https://campusai.com.ng/" />
  <script type="application/ld+json">{"@context":"https://schema.org"}</script>
</head>
<body>
  <noscript>Enable JavaScript</noscript>
  <div id="root"><div class="preloader">Loading...</div></div>
  <script type="module" src="/src/main.tsx"></script>
</body>
</html>`;

// Minimal valid raster headers for magic-byte verification
const VALID_PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
]);
const VALID_JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]);
const VALID_GIF = Buffer.concat([Buffer.from('GIF89a', 'ascii'), Buffer.from([0x01, 0x00, 0x01, 0x00])]);
const VALID_WEBP = Buffer.concat([
  Buffer.from('RIFF', 'ascii'),
  Buffer.from([0x10, 0x00, 0x00, 0x00]),
  Buffer.from('WEBP', 'ascii'),
  Buffer.from('VP8 ', 'ascii'),
]);

function createMockAdminDb(articleMap: Record<string, any> | (() => Promise<any>)) {
  const getDoc = async (slug: string) => {
    if (typeof articleMap === 'function') {
      const res = await articleMap();
      return { exists: Boolean(res), data: () => res };
    }
    const found = articleMap[slug];
    return { exists: Boolean(found), data: () => found };
  };
  return {
    collection: (name: string) => {
      if (name !== 'news') throw new Error(`Unexpected collection: ${name}`);
      return {
        doc: (slug: string) => ({ get: () => getDoc(slug) }),
        where: () => ({
          limit: () => ({
            get: async () => ({ empty: true, docs: [] }),
          }),
        }),
        orderBy: () => ({
          limit: () => ({
            get: async () => {
              if (typeof articleMap === 'function') {
                const res = await articleMap();
                const items = Array.isArray(res) ? res : [];
                return {
                  forEach: (cb: (d: any) => void) => items.forEach(item => cb({ data: () => item })),
                };
              }
              const items = Object.values(articleMap);
              return {
                forEach: (cb: (d: any) => void) => items.forEach(item => cb({ data: () => item })),
              };
            },
          }),
        }),
      };
    },
  };
}

function createMockRes() {
  const headers: Record<string, string> = {};
  let statusCode = 200;
  let body: any = null;
  const res = {
    setHeader(key: string, val: any) {
      headers[key.toLowerCase()] = String(val);
      return res;
    },
    getHeader(key: string) {
      return headers[key.toLowerCase()];
    },
    status(code: number) {
      statusCode = code;
      return res;
    },
    send(payload: any) {
      body = payload;
      return res;
    },
    end(payload?: any) {
      body = payload;
      return res;
    },
  };
  return {
    res: res as unknown as Response,
    getHeaders: () => headers,
    getStatus: () => statusCode,
    getBody: () => body,
  };
}

function createFakeRequest(
  responses: Array<{
    statusCode: number;
    headers?: http.IncomingHttpHeaders;
    chunks?: Buffer[];
    delayMs?: number;
    hang?: boolean;
  }>,
  capture?: Array<{ url: URL; options: https.RequestOptions }>
) {
  let callIndex = 0;
  return (
    url: URL,
    options: https.RequestOptions,
    callback: (res: http.IncomingMessage) => void
  ): http.ClientRequest => {
    if (capture) capture.push({ url, options });
    const spec = responses[Math.min(callIndex, responses.length - 1)];
    callIndex++;

    const req = new EventEmitter() as any;
    let timeoutMs = 0;
    let timeoutCb: (() => void) | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let destroyed = false;

    req.setTimeout = (ms: number, cb: () => void) => {
      timeoutMs = ms;
      timeoutCb = cb;
      return req;
    };
    req.destroy = (err?: Error) => {
      if (destroyed) return req;
      destroyed = true;
      if (timer) clearTimeout(timer);
      if (err) process.nextTick(() => req.emit('error', err));
      return req;
    };
    req.end = () => {
      if (spec.hang) {
        if (timeoutMs > 0 && timeoutCb) {
          timer = setTimeout(() => {
            if (!destroyed) timeoutCb!();
          }, timeoutMs);
        }
        return req;
      }

      const incoming = new EventEmitter() as any;
      incoming.statusCode = spec.statusCode;
      incoming.headers = spec.headers || {};
      incoming.resume = () => {};
      incoming.destroy = () => {
        destroyed = true;
      };

      const dispatch = () => {
        if (destroyed) return;
        callback(incoming as http.IncomingMessage);
        for (const chunk of spec.chunks || []) {
          if (destroyed) break;
          incoming.emit('data', chunk);
        }
        if (!destroyed) incoming.emit('end');
      };

      if (spec.delayMs) {
        timer = setTimeout(dispatch, spec.delayMs);
      } else {
        process.nextTick(dispatch);
      }
      return req;
    };

    return req as http.ClientRequest;
  };
}

describe('Phase 1 Security: api/seo.ts helpers', () => {
  beforeEach(() => {
    clearSeoCache();
  });

  it('escapes HTML special characters and strips lone surrogates', () => {
    const dirty = `<script>alert("x" & 'y')</script>\uD800`;
    expect(escapeHtml(dirty)).toBe('&lt;script&gt;alert(&quot;x&quot; &amp; &#39;y&#39;)&lt;/script&gt;');
  });

  it('safely decodes malformed percent-encoded slugs without throwing', () => {
    expect(safeDecodeSlug('%E0%A4%A')).toBe('%E0%A4%A');
    expect(safeDecodeSlug('%ZZ')).toBe('%ZZ');
    expect(safeDecodeSlug('jamb-2027-guide%00')).toBe('jamb-2027-guide');
    expect(safeDecodeSlug('hello%20world')).toBe('hello world');
  });

  it('validates URLs and rejects unsafe schemes, credentials, and protocol-relative URLs', () => {
    expect(safeUrl('javascript:alert(1)')).toBe('');
    expect(safeUrl('JAVASCRIPT:alert(1)')).toBe('');
    expect(safeUrl('java\tscript:alert(1)')).toBe('');
    expect(safeUrl('data:text/html,<script>alert(1)</script>')).toBe('');
    expect(safeUrl('vbscript:msgbox(1)')).toBe('');
    expect(safeUrl('//evil.com/path')).toBe('');
    expect(safeUrl('https://user:pass@example.com/page')).toBe('');
    expect(safeUrl('https://campusai.com.ng/news')).toBe('https://campusai.com.ng/news');
    expect(safeUrl('/calculator', { allowRelative: true })).toBe('/calculator');
    expect(safeUrl('/calculator', { allowRelative: false })).toBe('');
    expect(safeUrl('#cutoff-table', { allowRelative: true })).toBe('#cutoff-table');
    expect(safeUrl('/bad"onclick=alert(1)', { allowRelative: true })).toBe('');
  });

  it('rejects backslash URL variants while preserving valid relative and https URLs', () => {
    expect(safeUrl('/\\evil.com', { allowRelative: true })).toBe('');
    expect(safeUrl('\\evil.com', { allowRelative: true })).toBe('');
    expect(safeUrl('/path\\to\\file', { allowRelative: true })).toBe('');
    expect(safeUrl('#frag\\bad', { allowRelative: true })).toBe('');
    expect(safeUrl('/news/valid-slug', { allowRelative: true })).toBe('/news/valid-slug');
    expect(safeUrl('/calculator', { allowRelative: true })).toBe('/calculator');
    expect(safeUrl('#cutoff-table', { allowRelative: true })).toBe('#cutoff-table');
    expect(safeUrl('https://campusai.com.ng/news')).toBe('https://campusai.com.ng/news');
    expect(safeUrl('http://campusai.com.ng/news')).toBe('http://campusai.com.ng/news');
  });

  it('escapes script-breaking sequences in JSON-LD serialization', () => {
    const json = safeJsonForScript({
      headline: '</script><script>alert("xss")</script>&test',
    });
    expect(json).not.toContain('</script>');
    expect(json).not.toContain('<script>');
    expect(json).toContain('\\u003c/script\\u003e');
    const parsed = JSON.parse(json);
    expect(parsed.headline).toBe('</script><script>alert("xss")</script>&test');
  });

  it('replaces without interpreting $&, $\', $`, $$, or $100 patterns', () => {
    const out = replaceSafe('<head></head>', '</head>', "TITLE $& $' $` $$ $100</head>");
    expect(out).toBe("<head>TITLE $& $' $` $$ $100</head>");
  });
});

describe('Phase 1 Security: renderMarkdownToHtml', () => {
  it('renders legitimate headings, paragraphs, bold, italic, code, lists, tables, and safe links', () => {
    const md = [
      '# Main Heading',
      '## Sub Heading',
      '### Minor Heading',
      '',
      'Paragraph with **bold**, *italic*, `code`, [CampusAI](https://campusai.com.ng/news), [Calc](/calculator), and [Jump](#top).',
      '',
      '- Bullet one',
      '- Bullet two',
      '',
      '1. First step',
      '2. Second step',
      '',
      '| School | Cutoff |',
      '| --- | --- |',
      '| UNILAG | 75.5 |',
    ].join('\n');

    const html = renderMarkdownToHtml(md);
    expect(html).toContain('<h1');
    expect(html).toContain('Main Heading</h1>');
    expect(html).toContain('<h2');
    expect(html).toContain('Sub Heading</h2>');
    expect(html).toContain('<h3');
    expect(html).toContain('Minor Heading</h3>');
    expect(html).toContain('<strong>bold</strong>');
    expect(html).toContain('<em>italic</em>');
    expect(html).toContain('<code ');
    expect(html).toContain('code</code>');
    expect(html).toContain('<a href="https://campusai.com.ng/news"');
    expect(html).toContain('target="_blank" rel="noopener noreferrer"');
    expect(html).toContain('<a href="/calculator"');
    expect(html).toContain('<a href="#top"');
    expect(html).toContain('<ul ');
    expect(html).toContain('<li ');
    expect(html).toContain('<ol ');
    expect(html).toContain('<table ');
    expect(html).toContain('<th ');
    expect(html).toContain('UNILAG</td>');
    expect(html).toContain('75.5</td>');
  });

  it('neutralizes raw HTML injection and dangerous link/image schemes in Markdown', () => {
    const md = [
      '<script>alert(1)</script>',
      '<iframe src="https://evil.test"></iframe>',
      '<svg onload="alert(2)">',
      '[Click JS](javascript:alert(3))',
      '[Click Caps](JAVASCRIPT:alert(4))',
      '[Click Data](data:text/html,<script>alert(5)</script>)',
      '[Click VB](vbscript:msgbox(6))',
      '[Click ProtoRel](//evil.com/steal)',
      '![SafeAlt](javascript:alert(7))',
    ].join('\n\n');

    const html = renderMarkdownToHtml(md);
    expect(html).not.toContain('<script>');
    expect(html).not.toContain('<iframe');
    expect(html).not.toContain('<svg');
    expect(html).not.toContain('<img');
    expect(html).not.toMatch(/href=["']\s*javascript:/i);
    expect(html).not.toMatch(/href=["']\s*data:/i);
    expect(html).not.toMatch(/href=["']\s*vbscript:/i);
    expect(html).not.toContain('href="//evil.com');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).toContain('Click JS');
    expect(html).toContain('Click Data');
    expect(html).toContain('SafeAlt');
  });

  it('preserves inline code spans without mutating asterisks, underscores, or escaped tags', () => {
    const md = [
      'Expression: `a * b * c`',
      'Dunder: `__init__`',
      'Literal stars: `**not bold**`',
      'Escaped tag: `<b>tag</b>`',
      'Mixed: Use `a * b` and `__init__` with **bold** and *italic*.',
    ].join('\n\n');

    const html = renderMarkdownToHtml(md);
    expect(html).toContain('>a * b * c</code>');
    expect(html).toContain('>__init__</code>');
    expect(html).toContain('>**not bold**</code>');
    expect(html).toContain('>&lt;b&gt;tag&lt;/b&gt;</code>');
    expect(html).not.toContain('<em> b </em>');
    expect(html).not.toContain('<strong>init</strong>');
    expect(html).not.toContain('<strong>not bold</strong>');
    expect(html).toContain('<strong>bold</strong>');
    expect(html).toContain('<em>italic</em>');
  });
});

describe('Phase 1 Security: generateFastSEOFallback & injectSEO', () => {
  beforeEach(() => {
    clearSeoCache();
  });

  it('escapes malicious article titles, excerpts, authors, categories, and JSON-LD', async () => {
    const payload = {
      title: `JAMB Update <img src=x onerror=alert(1)> $& $'`,
      excerpt: `" onload="alert(2)" /> $$ $100 breaking news`,
      author: `<script>alert("author")</script>`,
      category: `Alerts" onmouseover="alert(3)`,
      fullContent: `## Details\n\n<script>alert(4)</script>\n\n[Bad](javascript:alert(5)) [Good](https://campusai.com.ng/admissions)\n\n</script><script>alert(6)</script>`,
      sourceUrl: 'javascript:alert(7)',
      date: '2026-10-15T10:00:00Z',
    };
    const adminDb = createMockAdminDb({ 'xss-test': payload });
    const html = await injectSEO(BASE_HTML, '/news/xss-test', adminDb);

    expect(html).not.toContain('<img src=x onerror=');
    expect(html).not.toContain('onload="alert(2)"');
    expect(html).not.toContain('onmouseover="alert(3)"');
    expect(html).not.toContain('<script>alert("author")</script>');
    expect(html).not.toContain('<script>alert(4)</script>');
    expect(html).not.toContain('<script>alert(6)</script>');
    expect(html).not.toContain('href="javascript:');
    expect(html).not.toContain('Official Source Reference:');

    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
    expect(html).toContain('$&amp;');
    expect(html).toContain('$$ $100');
    expect(html).toContain('<a href="https://campusai.com.ng/admissions"');
    expect(html).toContain('rel="canonical" href="https://campusai.com.ng/news/xss-test"');

    const ldMatch = html.match(/<script[^>]*type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/i);
    expect(ldMatch).toBeTruthy();
    const ldRaw = ldMatch![1];
    expect(ldRaw).not.toContain('</script>');
    const ldObj = JSON.parse(ldRaw);
    expect(ldObj.headline).toBe(payload.title);
  });

  it('preserves safe https sourceUrl on article pages', async () => {
    const adminDb = createMockAdminDb({
      'safe-src': {
        title: 'Safe Source Article',
        excerpt: 'Official JAMB update verified for all 2027 candidates.',
        fullContent: 'Body text.',
        sourceUrl: 'https://jamb.gov.ng/news',
        date: '2026-10-15T10:00:00Z',
      },
    });
    const html = await injectSEO(BASE_HTML, '/news/safe-src', adminDb);
    expect(html).toContain('Official Source Reference:');
    expect(html).toContain('href="https://jamb.gov.ng/news"');
  });

  it('escapes /news list items and encodes slugs', async () => {
    const adminDb = createMockAdminDb({
      'evil-item': {
        slug: 'bad"slug<script>',
        title: '<script>alert(1)</script>',
        excerpt: 'Summary " onclick="x"',
        category: '<b>Cat</b>',
      },
    });
    const html = await injectSEO(BASE_HTML, '/news', adminDb);
    expect(html).not.toContain('<script>alert(1)</script>');
    expect(html).not.toContain('onclick="x"');
    expect(html).toContain('/news/bad%22slug%3Cscript%3E');
    expect(html).toContain('&lt;b&gt;Cat&lt;/b&gt;');
  });

  it('handles malformed percent-encoded slugs gracefully in fallback and injectSEO', async () => {
    const fb = generateFastSEOFallback(BASE_HTML, '/news/%E0%A4%A');
    expect(fb).toContain('rel="canonical"');
    const fb2 = generateFastSEOFallback(BASE_HTML, '/news/%ZZ');
    expect(fb2).toContain('rel="canonical"');

    const adminDb = createMockAdminDb({});
    const injected = await injectSEO(BASE_HTML, '/news/%E0%A4%A', adminDb);
    expect(injected).toContain('rel="canonical"');
  });

  it('does NOT cache timeout fallback HTML and retries on next request', async () => {
    let calls = 0;
    const adminDb = createMockAdminDb(async () => {
      calls++;
      if (calls === 1) {
        await new Promise(resolve => setTimeout(resolve, 120));
        return null;
      }
      return {
        title: 'Recovered Real Article',
        excerpt: 'Fetched cleanly after the transient timeout cleared for testing.',
        fullContent: 'Recovered content body.',
        date: '2026-10-16T00:00:00Z',
      };
    });

    const first = await injectSEO(BASE_HTML, '/news/timeout-check', adminDb, undefined, 25);
    expect(first).toContain('Timeout Check | CampusAI News');
    expect(first).not.toContain('Recovered Real Article');

    const second = await injectSEO(BASE_HTML, '/news/timeout-check', adminDb, undefined, 500);
    expect(second).toContain('Recovered Real Article');
    expect(calls).toBeGreaterThanOrEqual(2);
  });

  it('does NOT cache DB error fallback HTML', async () => {
    let fail = true;
    const adminDb = createMockAdminDb(async () => {
      if (fail) throw new Error('Simulated Firestore failure');
      return {
        title: 'Post-Error Article',
        excerpt: 'Recovered after Firestore came back online.',
        fullContent: 'All good now.',
        date: '2026-10-16T00:00:00Z',
      };
    });

    const first = await injectSEO(BASE_HTML, '/news/db-err-check', adminDb);
    expect(first).not.toContain('Post-Error Article');

    fail = false;
    const second = await injectSEO(BASE_HTML, '/news/db-err-check', adminDb);
    expect(second).toContain('Post-Error Article');
  });

  it('preserves canonical URLs and escapes dynamic schoolSlug on non-News routes', async () => {
    const adminDb = createMockAdminDb({});
    const routes = [
      '/',
      '/calculator',
      '/unilag-aggregate-calculator',
      '/cbt-simulator',
      '/jamb-caps',
      '/universities',
      '/privacy',
    ];
    for (const r of routes) {
      const html = await injectSEO(BASE_HTML, r, adminDb);
      expect(html).toContain(`rel="canonical" href="https://campusai.com.ng${r}"`);
    }

    const evilSchool = generateFastSEOFallback(BASE_HTML, '/%3Cscript%3Ealert(1)%3C/script%3E-aggregate-calculator');
    expect(evilSchool).not.toContain('<script>alert(1)</script>');
    expect(evilSchool).toContain('&lt;SCRIPT&gt;ALERT(1)&lt;/SCRIPT&gt;');
  });

  it('bounds seoCache size with FIFO eviction and excludes error/timeout fallbacks', async () => {
    const failingDb = createMockAdminDb(async () => {
      throw new Error('DB down');
    });
    await injectSEO(BASE_HTML, '/news/err-not-cached', failingDb);
    expect(getSeoCacheSize()).toBe(0);

    const slowDb = createMockAdminDb(async () => {
      await new Promise(resolve => setTimeout(resolve, 100));
      return null;
    });
    await injectSEO(BASE_HTML, '/news/timeout-not-cached', slowDb, undefined, 20);
    expect(getSeoCacheSize()).toBe(0);

    const fastDb = createMockAdminDb({});
    for (let i = 0; i < MAX_SEO_CACHE_ENTRIES + 15; i++) {
      await injectSEO(BASE_HTML, `/news/synth-${i}`, fastDb);
    }
    expect(getSeoCacheSize()).toBe(MAX_SEO_CACHE_ENTRIES);
  });
});

describe('Phase 1 Security: api/articleImage.ts SSRF & MIME hardening', () => {
  beforeEach(() => {
    clearArticleImageCache();
  });

  it('blocks private, loopback, link-local, CGNAT, multicast, reserved IPv4 and IPv6 addresses', () => {
    const blocked = [
      '127.0.0.1',
      '10.0.0.1',
      '172.16.0.1',
      '192.168.1.1',
      '169.254.169.254',
      '100.64.0.1',
      '0.0.0.0',
      '224.0.0.1',
      '240.0.0.1',
      '::',
      '::1',
      '::ffff:127.0.0.1',
      '::ffff:169.254.169.254',
      'fc00::1',
      'fd12::1',
      'fe80::1',
      'ff02::1',
      '64:ff9b::127.0.0.1',
      '2001:db8::1',
    ];
    for (const ip of blocked) {
      expect(isPrivateOrReservedIp(ip), `Expected ${ip} to be blocked`).toBe(true);
    }

    expect(isPrivateOrReservedIp('93.184.216.34')).toBe(false);
    expect(isPrivateOrReservedIp('2606:2800:220:1:248:1893:25c8:1946')).toBe(false);
  });

  it('blocks localhost and cloud metadata hostnames', () => {
    expect(isBlockedHostname('localhost')).toBe(true);
    expect(isBlockedHostname('app.localhost')).toBe(true);
    expect(isBlockedHostname('metadata.google.internal')).toBe(true);
    expect(isBlockedHostname('service.internal')).toBe(true);
    expect(isBlockedHostname('printer.local')).toBe(true);
    expect(isBlockedHostname('cdn.campusai.com.ng')).toBe(false);
  });

  it('rejects disallowed schemes, URL credentials, and mixed public/private DNS results', async () => {
    await expect(resolveAndValidatePublicHost('file:///etc/passwd')).rejects.toThrow();
    await expect(resolveAndValidatePublicHost('ftp://example.com/a.png')).rejects.toThrow();
    await expect(resolveAndValidatePublicHost('javascript:alert(1)')).rejects.toThrow();
    await expect(resolveAndValidatePublicHost('https://user:pass@example.com/a.png')).rejects.toThrow();
    await expect(resolveAndValidatePublicHost('http://localhost/a.png')).rejects.toThrow();
    await expect(resolveAndValidatePublicHost('http://metadata.google.internal/computeMetadata')).rejects.toThrow();

    await expect(
      resolveAndValidatePublicHost('https://mixed.example.com/a.png', async () => [
        { address: '93.184.216.34', family: 4 },
        { address: '10.0.0.5', family: 4 },
      ])
    ).rejects.toThrow(/non-public/);
  });

  it('validates normalized MIME allowlist and raster magic bytes', () => {
    expect(normalizeMimeType('Image/PNG; charset=utf-8')).toBe('image/png');
    expect(ALLOWED_RASTER_MIME_TYPES.has('image/svg+xml')).toBe(false);
    expect(verifyRasterMagicBytes(VALID_PNG, 'image/png')).toBe(true);
    expect(verifyRasterMagicBytes(VALID_JPEG, 'image/jpeg')).toBe(true);
    expect(verifyRasterMagicBytes(VALID_GIF, 'image/gif')).toBe(true);
    expect(verifyRasterMagicBytes(VALID_WEBP, 'image/webp')).toBe(true);
    expect(verifyRasterMagicBytes(Buffer.from('<html>evil</html>'), 'image/png')).toBe(false);
    expect(verifyRasterMagicBytes(Buffer.from('<svg></svg>'), 'image/png')).toBe(false);
  });

  it('pins the validated IP for DNS rebinding protection', async () => {
    let lookupCalls = 0;
    const capture: Array<{ url: URL; options: https.RequestOptions }> = [];
    const lookupAll = async () => {
      lookupCalls++;
      return lookupCalls === 1
        ? [{ address: '93.184.216.34', family: 4 }]
        : [{ address: '127.0.0.1', family: 4 }];
    };

    const reqImpl = createFakeRequest(
      [{ statusCode: 200, headers: { 'content-type': 'image/png' }, chunks: [VALID_PNG] }],
      capture
    );

    const res = await fetchSafeRemoteImage('https://rebind.example.com/pic.png', {
      lookupAll,
      requestImpl: reqImpl,
    });
    expect(res.contentType).toBe('image/png');
    expect(capture.length).toBe(1);

    const pinnedLookup = capture[0].options.lookup as any;
    const pinnedAddress = await new Promise<string>((resolve, reject) => {
      pinnedLookup('rebind.example.com', { family: 0 }, (err: any, addr: string) => {
        if (err) reject(err);
        else resolve(addr);
      });
    });
    expect(pinnedAddress).toBe('93.184.216.34');
  });

  it('rejects redirects to private/internal addresses and excessive redirects', async () => {
    const publicLookup = async () => [{ address: '93.184.216.34', family: 4 }];

    await expect(
      fetchSafeRemoteImage('https://cdn.example.com/start.png', {
        lookupAll: publicLookup,
        requestImpl: createFakeRequest([
          { statusCode: 302, headers: { location: 'https://127.0.0.1/secret.png' } },
        ]),
      })
    ).rejects.toThrow(/non-public/);

    await expect(
      fetchSafeRemoteImage('https://cdn.example.com/loop.png', {
        lookupAll: publicLookup,
        maxRedirects: 3,
        requestImpl: createFakeRequest([
          { statusCode: 302, headers: { location: 'https://cdn.example.com/1.png' } },
          { statusCode: 302, headers: { location: 'https://cdn.example.com/2.png' } },
          { statusCode: 302, headers: { location: 'https://cdn.example.com/3.png' } },
          { statusCode: 302, headers: { location: 'https://cdn.example.com/4.png' } },
        ]),
      })
    ).rejects.toThrow(/redirect limit/);
  });

  it('rejects bad content-type, magic-byte mismatch, oversized responses, and timeouts', async () => {
    const publicLookup = async () => [{ address: '93.184.216.34', family: 4 }];

    await expect(
      fetchSafeRemoteImage('https://cdn.example.com/xss.svg', {
        lookupAll: publicLookup,
        requestImpl: createFakeRequest([
          { statusCode: 200, headers: { 'content-type': 'image/svg+xml' }, chunks: [Buffer.from('<svg/>')] },
        ]),
      })
    ).rejects.toThrow(/Unsupported upstream content-type/);

    await expect(
      fetchSafeRemoteImage('https://cdn.example.com/fake.png', {
        lookupAll: publicLookup,
        requestImpl: createFakeRequest([
          { statusCode: 200, headers: { 'content-type': 'image/png' }, chunks: [Buffer.from('<html>no</html>')] },
        ]),
      })
    ).rejects.toThrow(/magic bytes/);

    await expect(
      fetchSafeRemoteImage('https://cdn.example.com/huge-header.png', {
        lookupAll: publicLookup,
        maxBytes: 1024,
        requestImpl: createFakeRequest([
          { statusCode: 200, headers: { 'content-type': 'image/png', 'content-length': '2048' }, chunks: [VALID_PNG] },
        ]),
      })
    ).rejects.toThrow(/maximum allowed size/);

    await expect(
      fetchSafeRemoteImage('https://cdn.example.com/huge-stream.png', {
        lookupAll: publicLookup,
        maxBytes: 10,
        requestImpl: createFakeRequest([
          { statusCode: 200, headers: { 'content-type': 'image/png' }, chunks: [VALID_PNG] },
        ]),
      })
    ).rejects.toThrow(/stream exceeded/);

    await expect(
      fetchSafeRemoteImage('https://cdn.example.com/slow.png', {
        lookupAll: publicLookup,
        timeoutMs: 30,
        totalTimeoutMs: 200,
        requestImpl: createFakeRequest([{ statusCode: 200, hang: true }]),
      })
    ).rejects.toThrow(/timed out/);
  });

  it('serves valid raster data URLs with nosniff, sandbox CSP, CORS, and Cache-Control (and caches hits)', async () => {
    const validDataUrl = `data:image/png;base64,${VALID_PNG.toString('base64')}`;
    const adminDb = createMockAdminDb({
      'valid-png': { title: 'Valid PNG', image: validDataUrl },
    });
    const req = { query: { slug: 'valid-png' } } as unknown as Request;

    const first = createMockRes();
    await handleArticleImageRequest(req, first.res, adminDb);
    expect(first.getStatus()).toBe(200);
    expect(first.getHeaders()['content-type']).toBe('image/png');
    expect(first.getHeaders()['x-content-type-options']).toBe('nosniff');
    expect(first.getHeaders()['content-security-policy']).toBe("default-src 'none'; sandbox");
    expect(first.getHeaders()['access-control-allow-origin']).toBe('*');
    expect(first.getHeaders()['cache-control']).toContain('public');
    expect(Buffer.isBuffer(first.getBody())).toBe(true);

    const second = createMockRes();
    await handleArticleImageRequest(req, second.res);
    expect(second.getStatus()).toBe(200);
    expect(second.getHeaders()['x-content-type-options']).toBe('nosniff');
    expect(second.getHeaders()['content-security-policy']).toBe("default-src 'none'; sandbox");
  });

  it('rejects SVG, HTML, and oversized data URLs and returns safe PNG fallback with security headers', async () => {
    const svgData = `data:image/svg+xml;base64,${Buffer.from('<svg onload="alert(1)"></svg>').toString('base64')}`;
    const htmlData = `data:text/html;base64,${Buffer.from('<script>alert(1)</script>').toString('base64')}`;
    const bmpData = `data:image/bmp;base64,${Buffer.from('BM123456').toString('base64')}`;
    const hugePng = `data:image/png;base64,${Buffer.concat([VALID_PNG, Buffer.alloc(MAX_IMAGE_BYTES + 16)]).toString('base64')}`;

    const cases = [
      { slug: 'svg-doc', image: svgData },
      { slug: 'html-doc', image: htmlData },
      { slug: 'bmp-doc', image: bmpData },
      { slug: 'huge-doc', image: hugePng },
    ];

    for (const c of cases) {
      const adminDb = createMockAdminDb({ [c.slug]: { title: c.slug, image: c.image } });
      const mock = createMockRes();
      await handleArticleImageRequest({ query: { slug: c.slug } } as unknown as Request, mock.res, adminDb);
      expect(mock.getStatus()).toBe(200);
      expect(mock.getHeaders()['content-type']).toBe('image/png');
      expect(mock.getHeaders()['x-content-type-options']).toBe('nosniff');
      expect(mock.getHeaders()['content-security-policy']).toBe("default-src 'none'; sandbox");
      expect(verifyRasterMagicBytes(mock.getBody() as Buffer, 'image/png')).toBe(true);
    }
  });

  it('falls back safely on private remote URLs in handleArticleImageRequest', async () => {
    const adminDb = createMockAdminDb({
      'ssrf-doc': { title: 'SSRF Attempt', image: 'http://127.0.0.1:3000/admin' },
    });
    const mock = createMockRes();
    await handleArticleImageRequest({ query: { slug: 'ssrf-doc' } } as unknown as Request, mock.res, adminDb);
    expect(mock.getStatus()).toBe(200);
    expect(mock.getHeaders()['content-type']).toBe('image/png');
    expect(mock.getHeaders()['x-content-type-options']).toBe('nosniff');
    expect(mock.getHeaders()['content-security-policy']).toBe("default-src 'none'; sandbox");
    expect(verifyRasterMagicBytes(mock.getBody() as Buffer, 'image/png')).toBe(true);
  });

  it('blocks remaining IPv6 special-purpose and transition ranges while permitting public IPv6', () => {
    const blockedIpv6 = [
      '2002:7f00:0001::1', // 6to4 embedding 127.0.0.1
      '2002:a9fe:a9fe::1', // 6to4 embedding 169.254.169.254
      '2002:5db8:d822::1', // 6to4 deprecated RFC 7526
      '2001:0000:4136:e378:8000:63bf:3fff:fdd2', // Teredo
      '2001:0000:7f00:0001:8000:63bf:80ff:fffe', // Teredo with private server/client IPv4
      '64:ff9b:1::1', // RFC 8215 local-use NAT64
      '::ffff:0:127.0.0.1', // RFC 2765 IPv4-translated private
      '::ffff:0:93.184.216.34', // RFC 2765 IPv4-translated non-global
      '100::1', // RFC 6666 discard-only
      'fec0::1', // RFC 3879 deprecated site-local
      '2001:2::1', // 2001::/23 IETF protocol assignments
      '2001:20::1', // 2001::/23 ORCHIDv2
      '3fff::1', // RFC 9637 documentation
      '5f00::1', // RFC 9602 SRv6
    ];
    for (const ip of blockedIpv6) {
      expect(isPrivateOrReservedIp(ip), `Expected ${ip} to be blocked`).toBe(true);
    }

    expect(isPrivateOrReservedIp('2606:2800:220:1:248:1893:25c8:1946')).toBe(false);
    expect(isPrivateOrReservedIp('::ffff:93.184.216.34')).toBe(false);
  });

  it('sets TLS SNI servername for DNS hosts, omits it for IP literals, and never disables cert verification', async () => {
    const capture: Array<{ url: URL; options: https.RequestOptions }> = [];
    const reqImpl = createFakeRequest(
      [{ statusCode: 200, headers: { 'content-type': 'image/png' }, chunks: [VALID_PNG] }],
      capture
    );

    await fetchSingleHop(new URL('https://cdn.example.com/a.png'), '93.184.216.34', 4, 1000, MAX_IMAGE_BYTES, reqImpl);
    await fetchSingleHop(new URL('https://93.184.216.34/a.png'), '93.184.216.34', 4, 1000, MAX_IMAGE_BYTES, reqImpl);
    await fetchSingleHop(
      new URL('https://[2606:2800:220:1:248:1893:25c8:1946]/a.png'),
      '2606:2800:220:1:248:1893:25c8:1946',
      6,
      1000,
      MAX_IMAGE_BYTES,
      reqImpl
    );

    expect(capture).toHaveLength(3);
    expect(capture[0].options.servername).toBe('cdn.example.com');
    expect(capture[0].options.hostname).toBe('cdn.example.com');
    expect('servername' in capture[1].options).toBe(false);
    expect(capture[1].options.hostname).toBe('93.184.216.34');
    expect('servername' in capture[2].options).toBe(false);
    expect(capture[2].options.hostname).toBe('2606:2800:220:1:248:1893:25c8:1946');
    for (const c of capture) {
      expect(c.options.rejectUnauthorized).not.toBe(false);
    }
  });

  it('supports both Node 22 { all: true } and single-address modes in createPinnedLookup', async () => {
    const pinned = createPinnedLookup('93.184.216.34', 4);

    const allResult = await new Promise<Array<{ address: string; family: number }>>((resolve, reject) => {
      pinned('ignored.example.com', { all: true }, (err: any, records: any) => {
        if (err) reject(err);
        else resolve(records);
      });
    });
    expect(allResult).toEqual([{ address: '93.184.216.34', family: 4 }]);

    const singleResult = await new Promise<{ address: string; family: number }>((resolve, reject) => {
      pinned('ignored.example.com', { family: 0 }, (err: any, address: string, family: number) => {
        if (err) reject(err);
        else resolve({ address, family });
      });
    });
    expect(singleResult).toEqual({ address: '93.184.216.34', family: 4 });
  });

  it('pins real local HTTP sockets via fetchSingleHop and preserves Host header (no requestImpl mock)', async () => {
    let observedHost = '';
    const server = http.createServer((req, res) => {
      observedHost = req.headers.host || '';
      res.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': String(VALID_PNG.length) });
      res.end(VALID_PNG);
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const addr = server.address();
      if (!addr || typeof addr === 'string') throw new Error('Expected TCP address');
      const port = addr.port;
      const result = await fetchSingleHop(
        new URL(`http://pinned.local.test:${port}/img.png`),
        '127.0.0.1',
        4,
        2000,
        MAX_IMAGE_BYTES
      );
      expect(result.statusCode).toBe(200);
      expect(verifyRasterMagicBytes(result.body, 'image/png')).toBe(true);
      expect(observedHost).toBe(`pinned.local.test:${port}`);
    } finally {
      await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
    }
  });

  it('hardens redirects against IPv6 loopback, mapped IPv6, HTTPS downgrade, credentials, and unsupported 3xx', async () => {
    const publicLookup = async () => [{ address: '93.184.216.34', family: 4 }];

    expect(SUPPORTED_REDIRECT_STATUS_CODES.has(300)).toBe(false);
    expect(SUPPORTED_REDIRECT_STATUS_CODES.has(304)).toBe(false);

    await expect(
      fetchSafeRemoteImage('https://cdn.example.com/a.png', {
        lookupAll: publicLookup,
        requestImpl: createFakeRequest([{ statusCode: 302, headers: { location: 'https://[::1]/secret.png' } }]),
      })
    ).rejects.toThrow(/non-public/);

    await expect(
      fetchSafeRemoteImage('https://cdn.example.com/a.png', {
        lookupAll: publicLookup,
        requestImpl: createFakeRequest([
          { statusCode: 302, headers: { location: 'https://[::ffff:127.0.0.1]/secret.png' } },
        ]),
      })
    ).rejects.toThrow(/non-public/);

    await expect(
      fetchSafeRemoteImage('https://cdn.example.com/a.png', {
        lookupAll: publicLookup,
        requestImpl: createFakeRequest([
          { statusCode: 302, headers: { location: 'http://cdn.example.com/b.png' } },
        ]),
      })
    ).rejects.toThrow(/HTTPS-to-HTTP/);

    await expect(
      fetchSafeRemoteImage('https://cdn.example.com/a.png', {
        lookupAll: publicLookup,
        requestImpl: createFakeRequest([
          { statusCode: 302, headers: { location: 'https://user:pass@cdn.example.com/b.png' } },
        ]),
      })
    ).rejects.toThrow(/credentials/);

    for (const code of [300, 304]) {
      await expect(
        fetchSafeRemoteImage('https://cdn.example.com/a.png', {
          lookupAll: publicLookup,
          requestImpl: createFakeRequest([
            { statusCode: code, headers: { location: 'https://cdn.example.com/b.png' } },
          ]),
        })
      ).rejects.toThrow(new RegExp(`Upstream returned HTTP ${code}`));
    }

    const capture: Array<{ url: URL; options: https.RequestOptions }> = [];
    const relativeOk = await fetchSafeRemoteImage('https://cdn.example.com/a.png', {
      lookupAll: publicLookup,
      requestImpl: createFakeRequest(
        [
          { statusCode: 302, headers: { location: '/next.png' } },
          { statusCode: 200, headers: { 'content-type': 'image/png' }, chunks: [VALID_PNG] },
        ],
        capture
      ),
    });
    expect(relativeOk.contentType).toBe('image/png');
    expect(capture).toHaveLength(2);
    expect(capture[1].url.toString()).toBe('https://cdn.example.com/next.png');
  });

  it('enforces overall deadline on slow-drip responses and destroys streams on every early exit', async () => {
    const publicLookup = async () => [{ address: '93.184.216.34', family: 4 }];

    // Slow-drip mock emitting 1 byte every 25ms (resets socket idle timeout but exceeds totalTimeoutMs: 60)
    let dripReqDestroyed = false;
    let dripResDestroyed = false;
    let dripInterval: ReturnType<typeof setInterval> | null = null;
    const slowDripImpl: NonNullable<Parameters<typeof fetchSafeRemoteImage>[1]>['requestImpl'] = (
      _url,
      _options,
      callback
    ) => {
      const req = new EventEmitter() as any;
      req.setTimeout = () => req;
      req.destroy = () => {
        dripReqDestroyed = true;
        if (dripInterval) clearInterval(dripInterval);
        return req;
      };
      req.end = () => {
        const res = new EventEmitter() as any;
        res.statusCode = 200;
        res.headers = { 'content-type': 'image/png' };
        res.destroy = () => {
          dripResDestroyed = true;
          if (dripInterval) clearInterval(dripInterval);
        };
        process.nextTick(() => {
          callback(res as http.IncomingMessage);
          dripInterval = setInterval(() => {
            if (!dripResDestroyed && !dripReqDestroyed) {
              res.emit('data', Buffer.from([0x89]));
            }
          }, 25);
        });
        return req;
      };
      return req as http.ClientRequest;
    };

    try {
      await expect(
        fetchSafeRemoteImage('https://cdn.example.com/drip.png', {
          lookupAll: publicLookup,
          timeoutMs: 200,
          totalTimeoutMs: 60,
          requestImpl: slowDripImpl,
        })
      ).rejects.toThrow(/overall deadline/);
    } finally {
      if (dripInterval) clearInterval(dripInterval);
    }
    expect(dripResDestroyed).toBe(true);
    expect(dripReqDestroyed).toBe(true);

    // Verify destroy() on redirect, non-200, invalid MIME, and Content-Length > maxBytes
    const rejectedCases = [
      { statusCode: 302, headers: { location: 'https://cdn.example.com/b.png' }, isRedirect: true },
      { statusCode: 404, headers: {} },
      { statusCode: 200, headers: { 'content-type': 'text/html' } },
      { statusCode: 200, headers: { 'content-type': 'image/png', 'content-length': String(MAX_IMAGE_BYTES + 100) } },
    ];
    for (const c of rejectedCases) {
      let reqDestroyed = false;
      let resDestroyed = false;
      const spyImpl: NonNullable<Parameters<typeof fetchSafeRemoteImage>[1]>['requestImpl'] = (
        _url,
        _options,
        callback
      ) => {
        const req = new EventEmitter() as any;
        req.setTimeout = () => req;
        req.destroy = () => {
          reqDestroyed = true;
          return req;
        };
        req.end = () => {
          const res = new EventEmitter() as any;
          res.statusCode = c.statusCode;
          res.headers = c.headers;
          res.destroy = () => {
            resDestroyed = true;
          };
          process.nextTick(() => callback(res as http.IncomingMessage));
          return req;
        };
        return req as http.ClientRequest;
      };

      if (c.isRedirect) {
        const hopRes = await fetchSingleHop(
          new URL('https://cdn.example.com/a.png'),
          '93.184.216.34',
          4,
          1000,
          MAX_IMAGE_BYTES,
          spyImpl
        );
        expect(hopRes.statusCode).toBe(302);
      } else {
        await expect(
          fetchSingleHop(
            new URL('https://cdn.example.com/a.png'),
            '93.184.216.34',
            4,
            1000,
            MAX_IMAGE_BYTES,
            spyImpl
          )
        ).rejects.toThrow();
      }
      expect(resDestroyed, `Expected res.destroy() for status ${c.statusCode}`).toBe(true);
      expect(reqDestroyed, `Expected req.destroy() for status ${c.statusCode}`).toBe(true);
    }

    // DNS resolution exceeding totalTimeoutMs
    await expect(
      fetchSafeRemoteImage('https://slow-dns.example.com/a.png', {
        totalTimeoutMs: 40,
        timeoutMs: 200,
        lookupAll: async () => {
          await new Promise(resolve => setTimeout(resolve, 150));
          return [{ address: '93.184.216.34', family: 4 }];
        },
        requestImpl: createFakeRequest([
          { statusCode: 200, headers: { 'content-type': 'image/png' }, chunks: [VALID_PNG] },
        ]),
      })
    ).rejects.toThrow(/DNS resolution exceeded overall deadline/);
  });
});
