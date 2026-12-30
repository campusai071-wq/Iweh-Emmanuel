import { Request, Response } from 'express';
import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { handleOgImageRequest, generateOgImageSvg } from './ogImage.js';

// Memory cache for validated raster or generated article images (max 100 items)
const imageCache = new Map<string, { buffer: Buffer; contentType: string; timestamp: number }>();
const IMAGE_CACHE_TTL = 30 * 60 * 1000; // 30 minutes
const MAX_CACHE_ENTRIES = 100;

export const ALLOWED_RASTER_MIME_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
]);

export const MAX_IMAGE_BYTES = 5 * 1024 * 1024; // 5 MB
export const MAX_REDIRECTS = 3;
export const FETCH_TIMEOUT_MS = 3000;
export const SUPPORTED_REDIRECT_STATUS_CODES = new Set([301, 302, 303, 307, 308]);

const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'metadata',
  'metadata.google.internal',
  'metadata.goog',
  'metadata.azure.com',
  'instance-data',
  '169.254.169.254',
  '100.100.100.200',
]);

export type DnsAddressRecord = { address: string; family: number };
export type DnsLookupAllFn = (hostname: string) => Promise<DnsAddressRecord[]>;

export interface RemoteFetchDeps {
  lookupAll?: DnsLookupAllFn;
  timeoutMs?: number;
  totalTimeoutMs?: number;
  maxBytes?: number;
  maxRedirects?: number;
  requestImpl?: (
    url: URL,
    options: https.RequestOptions,
    callback: (res: http.IncomingMessage) => void
  ) => http.ClientRequest;
}

export function clearArticleImageCache(slug?: string) {
  if (slug) {
    imageCache.delete(slug.toLowerCase());
  } else {
    imageCache.clear();
  }
}

function setCacheEntry(key: string, entry: { buffer: Buffer; contentType: string; timestamp: number }) {
  if (imageCache.size >= MAX_CACHE_ENTRIES && !imageCache.has(key)) {
    const oldestKey = imageCache.keys().next().value;
    if (oldestKey !== undefined) imageCache.delete(oldestKey);
  }
  imageCache.set(key, entry);
}

function applySecurityImageHeaders(res: Response, contentType: string, byteLength: number) {
  res.setHeader('Content-Type', contentType);
  res.setHeader('Content-Length', String(byteLength));
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
  res.setHeader('Cache-Control', 'public, max-age=86400, s-maxage=604800, stale-while-revalidate=86400');
  res.setHeader('Access-Control-Allow-Origin', '*');
}

export function normalizeMimeType(raw?: string | string[] | null): string {
  const first = Array.isArray(raw) ? raw[0] : raw;
  if (typeof first !== 'string') return '';
  return first.split(';')[0].trim().toLowerCase();
}

export function verifyRasterMagicBytes(buffer: Buffer, declaredMime: string): boolean {
  if (!buffer || buffer.length < 4) return false;
  switch (declaredMime) {
    case 'image/png':
      return (
        buffer.length >= 8 &&
        buffer[0] === 0x89 &&
        buffer[1] === 0x50 &&
        buffer[2] === 0x4e &&
        buffer[3] === 0x47 &&
        buffer[4] === 0x0d &&
        buffer[5] === 0x0a &&
        buffer[6] === 0x1a &&
        buffer[7] === 0x0a
      );
    case 'image/jpeg':
      return buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
    case 'image/gif': {
      if (buffer.length < 6) return false;
      const sig = buffer.subarray(0, 6).toString('ascii');
      return sig === 'GIF87a' || sig === 'GIF89a';
    }
    case 'image/webp':
      return (
        buffer.length >= 12 &&
        buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
        buffer.subarray(8, 12).toString('ascii') === 'WEBP'
      );
    default:
      return false;
  }
}

function parseIpv4Octets(ip: string): number[] | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  const nums = parts.map(p => (/^\d{1,3}$/.test(p) ? Number(p) : -1));
  if (nums.some(n => n < 0 || n > 255)) return null;
  return nums;
}

function isPrivateOrReservedIpv4(ip: string): boolean {
  const octets = parseIpv4Octets(ip);
  if (!octets) return true;
  const [a, b, c] = octets;
  if (a === 0) return true; // 0.0.0.0/8 unspecified
  if (a === 10) return true; // 10.0.0.0/8 RFC1918
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT / Alibaba metadata
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local & cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 RFC1918
  if (a === 192 && b === 0 && c === 0) return true; // 192.0.0.0/24 IETF protocol assignments
  if (a === 192 && b === 0 && c === 2) return true; // 192.0.2.0/24 TEST-NET-1
  if (a === 192 && b === 168) return true; // 192.168.0.0/16 RFC1918
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 benchmarking
  if (a === 198 && b === 51 && c === 100) return true; // 198.51.100.0/24 TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return true; // 203.0.113.0/24 TEST-NET-3
  if (a >= 224) return true; // 224.0.0.0/4 multicast + 240.0.0.0/4 reserved/broadcast
  return false;
}

function expandIpv6Hextets(ip: string): number[] | null {
  const withoutZone = ip.split('%')[0].toLowerCase();
  let normalized = withoutZone;

  // Handle trailing dotted IPv4 inside IPv6 (e.g. ::ffff:127.0.0.1)
  const lastColon = normalized.lastIndexOf(':');
  if (lastColon !== -1 && normalized.includes('.')) {
    const ipv4Part = normalized.slice(lastColon + 1);
    const octets = parseIpv4Octets(ipv4Part);
    if (!octets) return null;
    const hi = ((octets[0] << 8) | octets[1]).toString(16);
    const lo = ((octets[2] << 8) | octets[3]).toString(16);
    normalized = `${normalized.slice(0, lastColon + 1)}${hi}:${lo}`;
  }

  const sides = normalized.split('::');
  if (sides.length > 2) return null;
  const left = sides[0] ? sides[0].split(':').filter(Boolean) : [];
  const right = sides.length === 2 && sides[1] ? sides[1].split(':').filter(Boolean) : [];

  if (sides.length === 1 && left.length !== 8) return null;
  const missing = 8 - left.length - right.length;
  if (missing < 0) return null;

  const full = [...left, ...Array(missing).fill('0'), ...right];
  if (full.length !== 8) return null;
  const hextets = full.map(h => (/^[0-9a-f]{1,4}$/.test(h) ? parseInt(h, 16) : -1));
  if (hextets.some(n => n < 0 || n > 0xffff)) return null;
  return hextets;
}

function hextetsToIpv4(hi: number, lo: number): string {
  return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
}

export function isPrivateOrReservedIp(ip: string): boolean {
  if (!ip || typeof ip !== 'string') return true;
  const cleaned = ip.trim().replace(/^\[|\]$/g, '').split('%')[0];
  if (net.isIPv4(cleaned)) {
    return isPrivateOrReservedIpv4(cleaned);
  }
  if (net.isIPv6(cleaned)) {
    const h = expandIpv6Hextets(cleaned);
    if (!h) return true;
    const allZeroPrefix = h[0] === 0 && h[1] === 0 && h[2] === 0 && h[3] === 0 && h[4] === 0;
    // :: unspecified
    if (allZeroPrefix && h[5] === 0 && h[6] === 0 && h[7] === 0) return true;
    // ::1 loopback
    if (allZeroPrefix && h[5] === 0 && h[6] === 0 && h[7] === 1) return true;
    // ::/96 deprecated IPv4-compatible (inspect embedded IPv4)
    if (allZeroPrefix && h[5] === 0) return isPrivateOrReservedIpv4(hextetsToIpv4(h[6], h[7]));
    // ::ffff:0:0/96 IPv4-mapped IPv6 (inspect embedded IPv4)
    if (allZeroPrefix && h[5] === 0xffff) return isPrivateOrReservedIpv4(hextetsToIpv4(h[6], h[7]));
    // ::ffff:0:0:0/96 IPv4-translated IPv6 (RFC 2765, non-globally-reachable; also inspect embedded IPv4)
    if (h[0] === 0 && h[1] === 0 && h[2] === 0 && h[3] === 0 && h[4] === 0xffff && h[5] === 0) {
      if (isPrivateOrReservedIpv4(hextetsToIpv4(h[6], h[7]))) return true;
      return true;
    }
    // 64:ff9b::/96 NAT64 well-known prefix (RFC 6052; inspect embedded IPv4)
    if (h[0] === 0x0064 && h[1] === 0xff9b && h[2] === 0 && h[3] === 0 && h[4] === 0 && h[5] === 0) {
      return isPrivateOrReservedIpv4(hextetsToIpv4(h[6], h[7]));
    }
    // 64:ff9b:1::/48 local-use IPv4/IPv6 translation (RFC 8215; never globally reachable)
    if (h[0] === 0x0064 && h[1] === 0xff9b && h[2] === 0x0001) return true;
    // 100::/64 discard-only prefix (RFC 6666)
    if (h[0] === 0x0100 && h[1] === 0 && h[2] === 0 && h[3] === 0) return true;
    // 2001:0000::/32 Teredo tunneling (RFC 4380; inspect server + inverted client IPv4, block non-global tunneling)
    if (h[0] === 0x2001 && h[1] === 0x0000) {
      const serverIpv4 = hextetsToIpv4(h[2], h[3]);
      const clientIpv4 = hextetsToIpv4(h[6] ^ 0xffff, h[7] ^ 0xffff);
      if (isPrivateOrReservedIpv4(serverIpv4) || isPrivateOrReservedIpv4(clientIpv4)) return true;
      return true;
    }
    // 2001::/23 IETF protocol assignments (covers benchmarking, ORCHID/ORCHIDv2, etc.)
    if (h[0] === 0x2001 && (h[1] & 0xfe00) === 0x0000) return true;
    // 2001:db8::/32 documentation
    if (h[0] === 0x2001 && h[1] === 0x0db8) return true;
    // 2002::/16 6to4 (deprecated RFC 7526; inspect embedded IPv4 and block transition relay range)
    if (h[0] === 0x2002) {
      if (isPrivateOrReservedIpv4(hextetsToIpv4(h[1], h[2]))) return true;
      return true;
    }
    // 3fff::/20 documentation (RFC 9637)
    if (h[0] === 0x3fff && (h[1] & 0xf000) === 0x0000) return true;
    // 5f00::/16 SRv6 SIDs (RFC 9602)
    if (h[0] === 0x5f00) return true;
    // fc00::/7 unique local addresses
    if ((h[0] & 0xfe00) === 0xfc00) return true;
    // fe80::/10 link-local
    if ((h[0] & 0xffc0) === 0xfe80) return true;
    // fec0::/10 deprecated site-local (RFC 3879)
    if ((h[0] & 0xffc0) === 0xfec0) return true;
    // ff00::/8 multicast
    if ((h[0] & 0xff00) === 0xff00) return true;
    return false;
  }
  return true;
}

export function isBlockedHostname(hostname: string): boolean {
  const clean = hostname.trim().toLowerCase().replace(/\.+$/, '');
  if (!clean) return true;
  if (BLOCKED_HOSTNAMES.has(clean)) return true;
  if (clean.endsWith('.localhost') || clean.endsWith('.local') || clean.endsWith('.internal')) return true;
  return false;
}

const defaultLookupAll: DnsLookupAllFn = async (hostname: string) => {
  const results = await dns.promises.lookup(hostname, { all: true, verbatim: true });
  return results.map(r => ({ address: r.address, family: r.family }));
};

export async function resolveAndValidatePublicHost(
  urlStr: string,
  lookupAll: DnsLookupAllFn = defaultLookupAll
): Promise<{ url: URL; address: string; family: number }> {
  if (!urlStr || typeof urlStr !== 'string') {
    throw new Error('Invalid image URL');
  }
  const parsed = new URL(urlStr);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Disallowed URL scheme: ${parsed.protocol}`);
  }
  if (parsed.username || parsed.password) {
    throw new Error('URL credentials are not allowed');
  }
  const cleanHost = parsed.hostname.replace(/^\[|\]$/g, '');
  if (isBlockedHostname(cleanHost)) {
    throw new Error(`Blocked hostname: ${cleanHost}`);
  }

  const ipFamily = net.isIP(cleanHost);
  if (ipFamily !== 0) {
    if (isPrivateOrReservedIp(cleanHost)) {
      throw new Error(`Blocked non-public IP address: ${cleanHost}`);
    }
    return { url: parsed, address: cleanHost, family: ipFamily };
  }

  const resolved = await lookupAll(cleanHost);
  if (!Array.isArray(resolved) || resolved.length === 0) {
    throw new Error(`DNS resolution returned no addresses for: ${cleanHost}`);
  }
  for (const record of resolved) {
    if (!record || !record.address || isPrivateOrReservedIp(record.address)) {
      throw new Error(`Hostname ${cleanHost} resolved to non-public address: ${record?.address || 'unknown'}`);
    }
  }
  return { url: parsed, address: resolved[0].address, family: resolved[0].family };
}

export function createPinnedLookup(pinnedAddress: string, pinnedFamily: number) {
  return (_hostname: string, options: any, callback: any) => {
    const cb = typeof options === 'function' ? options : callback;
    const wantAll = typeof options === 'object' && options !== null && options.all === true;
    if (wantAll) {
      process.nextTick(() => cb(null, [{ address: pinnedAddress, family: pinnedFamily }]));
    } else {
      process.nextTick(() => cb(null, pinnedAddress, pinnedFamily));
    }
  };
}

function withDeadline<T>(promise: Promise<T>, remainingMs: number, message: string): Promise<T> {
  if (remainingMs <= 0) {
    return Promise.reject(new Error(message));
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    promise.finally(() => {
      if (timer) clearTimeout(timer);
    }),
    new Promise<T>((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error(message)), remainingMs);
    }),
  ]);
}

export function fetchSingleHop(
  targetUrl: URL,
  pinnedAddress: string,
  pinnedFamily: number,
  perHopTimeoutMs: number,
  maxBytes: number,
  requestImpl?: RemoteFetchDeps['requestImpl'],
  overallRemainingMs: number = perHopTimeoutMs
): Promise<{ statusCode: number; headers: http.IncomingHttpHeaders; body: Buffer }> {
  return new Promise((resolve, reject) => {
    const isHttps = targetUrl.protocol === 'https:';
    const cleanHost = targetUrl.hostname.replace(/^\[|\]$/g, '');
    const isIpLiteral = net.isIP(cleanHost) !== 0;
    const effectiveIdleTimeoutMs = Math.max(1, Math.min(perHopTimeoutMs, overallRemainingMs));
    const effectiveDeadlineMs = Math.max(1, overallRemainingMs);

    const pinnedLookup = createPinnedLookup(pinnedAddress, pinnedFamily);
    const agent = isHttps
      ? new https.Agent({ keepAlive: false, lookup: pinnedLookup as any })
      : new http.Agent({ keepAlive: false, lookup: pinnedLookup as any });

    const reqOptions: https.RequestOptions = {
      protocol: targetUrl.protocol,
      hostname: cleanHost,
      port: targetUrl.port || (isHttps ? 443 : 80),
      path: `${targetUrl.pathname}${targetUrl.search}`,
      method: 'GET',
      agent,
      lookup: pinnedLookup as any,
      headers: {
        'User-Agent': 'CampusAI-ImageProxy/1.0',
        'Accept': 'image/png,image/jpeg,image/webp,image/gif',
      },
      timeout: effectiveIdleTimeoutMs,
      // Omit TLS SNI servername for IP literals (RFC 6066); keep original hostname for DNS names
      ...(isHttps && !isIpLiteral ? { servername: cleanHost } : {}),
    };

    const doRequest = requestImpl || (isHttps ? https.request : http.request);
    let settled = false;
    let activeRes: http.IncomingMessage | null = null;
    let req: http.ClientRequest | null = null;
    let deadlineTimer: ReturnType<typeof setTimeout> | null = null;

    const cleanup = () => {
      if (deadlineTimer) {
        clearTimeout(deadlineTimer);
        deadlineTimer = null;
      }
      if (typeof agent.destroy === 'function') {
        agent.destroy();
      }
    };

    const abortStreams = () => {
      if (activeRes && typeof activeRes.destroy === 'function') {
        activeRes.destroy();
      }
      if (req && typeof req.destroy === 'function') {
        req.destroy();
      }
    };

    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      abortStreams();
      cleanup();
      reject(err);
    };

    const succeed = (value: { statusCode: number; headers: http.IncomingHttpHeaders; body: Buffer }) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(value);
    };

    req = doRequest(targetUrl, reqOptions, (res) => {
      activeRes = res;
      const statusCode = res.statusCode || 0;
      const headers = res.headers || {};

      if (settled) {
        abortStreams();
        return;
      }

      // Explicitly supported redirect statuses only; immediately terminate response body
      if (SUPPORTED_REDIRECT_STATUS_CODES.has(statusCode) && headers.location) {
        abortStreams();
        succeed({ statusCode, headers, body: Buffer.alloc(0) });
        return;
      }

      if (statusCode !== 200) {
        fail(new Error(`Upstream returned HTTP ${statusCode}`));
        return;
      }

      const contentType = normalizeMimeType(headers['content-type']);
      if (!ALLOWED_RASTER_MIME_TYPES.has(contentType)) {
        fail(new Error(`Unsupported upstream content-type: ${contentType || 'missing'}`));
        return;
      }

      const contentLengthHeader = headers['content-length'];
      if (contentLengthHeader) {
        const declaredLen = parseInt(String(contentLengthHeader), 10);
        if (Number.isFinite(declaredLen) && declaredLen > maxBytes) {
          fail(new Error(`Image exceeds maximum allowed size (${declaredLen} bytes)`));
          return;
        }
      }

      const chunks: Buffer[] = [];
      let totalBytes = 0;

      res.on('data', (chunk: Buffer | string) => {
        if (settled) return;
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        totalBytes += buf.length;
        if (totalBytes > maxBytes) {
          fail(new Error(`Image stream exceeded maximum allowed size (${maxBytes} bytes)`));
          return;
        }
        chunks.push(buf);
      });

      res.on('end', () => {
        if (settled) return;
        const body = Buffer.concat(chunks);
        if (!verifyRasterMagicBytes(body, contentType)) {
          fail(new Error(`Image payload magic bytes do not match declared MIME type ${contentType}`));
          return;
        }
        succeed({ statusCode, headers, body });
      });

      res.on('error', (err) => fail(err));
    });

    // Overall wall-clock deadline covering connection, headers, and full response streaming
    deadlineTimer = setTimeout(() => {
      fail(new Error(`Remote image fetch exceeded overall deadline (${effectiveDeadlineMs}ms)`));
    }, effectiveDeadlineMs);

    // Additional per-socket idle timeout safeguard
    req.setTimeout(effectiveIdleTimeoutMs, () => {
      fail(new Error(`Remote image fetch timed out after ${effectiveIdleTimeoutMs}ms`));
    });
    req.on('error', (err) => fail(err));
    req.end();
  });
}

export async function fetchSafeRemoteImage(
  initialUrl: string,
  deps: RemoteFetchDeps = {}
): Promise<{ buffer: Buffer; contentType: string }> {
  const lookupAll = deps.lookupAll || defaultLookupAll;
  const perHopTimeoutMs = deps.timeoutMs ?? FETCH_TIMEOUT_MS;
  const totalTimeoutMs = deps.totalTimeoutMs ?? perHopTimeoutMs;
  const maxBytes = deps.maxBytes ?? MAX_IMAGE_BYTES;
  const maxRedirects = deps.maxRedirects ?? MAX_REDIRECTS;
  const deadlineAt = Date.now() + totalTimeoutMs;

  let currentUrl = initialUrl;
  for (let hop = 0; hop <= maxRedirects; hop++) {
    const dnsRemainingMs = deadlineAt - Date.now();
    if (dnsRemainingMs <= 0) {
      throw new Error(`Remote image fetch exceeded overall deadline (${totalTimeoutMs}ms)`);
    }

    const { url, address, family } = await withDeadline(
      resolveAndValidatePublicHost(currentUrl, lookupAll),
      dnsRemainingMs,
      `Remote image DNS resolution exceeded overall deadline (${totalTimeoutMs}ms)`
    );

    const hopRemainingMs = deadlineAt - Date.now();
    if (hopRemainingMs <= 0) {
      throw new Error(`Remote image fetch exceeded overall deadline (${totalTimeoutMs}ms)`);
    }

    const hopRes = await fetchSingleHop(
      url,
      address,
      family,
      perHopTimeoutMs,
      maxBytes,
      deps.requestImpl,
      hopRemainingMs
    );

    if (SUPPORTED_REDIRECT_STATUS_CODES.has(hopRes.statusCode) && hopRes.headers.location) {
      if (hop === maxRedirects) {
        throw new Error(`Exceeded maximum redirect limit (${maxRedirects})`);
      }
      const nextLocation = Array.isArray(hopRes.headers.location)
        ? hopRes.headers.location[0]
        : hopRes.headers.location;
      const nextUrl = new URL(nextLocation, url);
      if (url.protocol === 'https:' && nextUrl.protocol === 'http:') {
        throw new Error('Blocked HTTPS-to-HTTP redirect downgrade');
      }
      currentUrl = nextUrl.toString();
      continue;
    }

    const contentType = normalizeMimeType(hopRes.headers['content-type']);
    return { buffer: hopRes.body, contentType };
  }

  throw new Error('Failed to fetch remote image');
}

function safeDecodeParam(raw: string): string {
  try {
    return decodeURIComponent(raw).trim();
  } catch {
    return raw.trim();
  }
}

export async function handleArticleImageRequest(req: Request, res: Response, adminDb?: any, dbInstance?: any) {
  try {
    const rawSlug = typeof req.query.slug === 'string' ? req.query.slug.trim() : '';
    const rawId = typeof req.query.id === 'string' ? req.query.id.trim() : '';
    const targetSlug = safeDecodeParam(rawSlug || rawId || '');

    if (!targetSlug) {
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
      return handleOgImageRequest(req, res);
    }

    const cacheKey = targetSlug.toLowerCase();
    const cached = imageCache.get(cacheKey);
    if (cached && (Date.now() - cached.timestamp < IMAGE_CACHE_TTL)) {
      applySecurityImageHeaders(res, cached.contentType, cached.buffer.length);
      return res.status(200).send(cached.buffer);
    }

    let docData: any = null;

    // 1. Check Admin SDK (Primary for server environment)
    if (adminDb) {
      try {
        const docRef = adminDb.collection('news').doc(targetSlug);
        const docSnap = await docRef.get();
        if (docSnap.exists) {
          docData = docSnap.data();
        } else {
          const qSnap = await adminDb.collection('news').where('slug', '==', targetSlug).limit(1).get();
          if (!qSnap.empty) {
            docData = qSnap.docs[0].data();
          } else {
            const idSnap = await adminDb.collection('news').where('id', '==', targetSlug).limit(1).get();
            if (!idSnap.empty) {
              docData = idSnap.docs[0].data();
            }
          }
        }
      } catch (adminErr) {
        console.warn("[Article Image Handler] AdminDb lookup failed:", adminErr);
      }
    }

    // 2. Check Client SDK (Secondary Fallback)
    if (!docData && dbInstance) {
      try {
        const { doc, getDoc, collection, query, where, limit, getDocs } = await import('firebase/firestore');
        const docRef = doc(dbInstance, 'news', targetSlug);
        const docSnap = await getDoc(docRef);
        if (docSnap.exists()) {
          docData = docSnap.data();
        } else {
          const q = query(collection(dbInstance, 'news'), where('slug', '==', targetSlug), limit(1));
          const querySnap = await getDocs(q);
          if (!querySnap.empty) {
            docData = querySnap.docs[0].data();
          } else {
            const qId = query(collection(dbInstance, 'news'), where('id', '==', targetSlug), limit(1));
            const idSnap = await getDocs(qId);
            if (!idSnap.empty) {
              docData = idSnap.docs[0].data();
            }
          }
        }
      } catch (clientErr) {
        console.warn("[Article Image Handler] ClientDb lookup failed:", clientErr);
      }
    }

    const title = docData?.title || targetSlug.replace(/[-_]+/g, ' ').replace(/\b\w/g, (c: string) => c.toUpperCase());
    const category = docData?.category || 'JAMB News';
    const date = docData?.date || '2026/2027 Admission Season';

    if (docData) {
      const rawImg = docData.image || docData.featuredImage || (Array.isArray(docData.images) && docData.images.length > 0 ? docData.images[0] : null) || docData.imageUrl || docData.coverImage;

      if (typeof rawImg === 'string' && rawImg.trim()) {
        const imgStr = rawImg.trim();

        // Data URI: allow strictly raster formats (reject SVG and non-raster types)
        if (imgStr.toLowerCase().startsWith('data:')) {
          const matches = imgStr.match(/^data:(image\/[a-zA-Z0-9+.-]+);base64,([A-Za-z0-9+/=\s]+)$/i);
          if (matches && matches.length === 3) {
            const mimeType = normalizeMimeType(matches[1]);
            if (ALLOWED_RASTER_MIME_TYPES.has(mimeType)) {
              const base64Data = matches[2].replace(/\s+/g, '');
              // Fast bound before decoding
              if (Math.ceil(base64Data.length * 0.75) <= MAX_IMAGE_BYTES) {
                const imgBuffer = Buffer.from(base64Data, 'base64');
                if (imgBuffer.length <= MAX_IMAGE_BYTES && verifyRasterMagicBytes(imgBuffer, mimeType)) {
                  setCacheEntry(cacheKey, { buffer: imgBuffer, contentType: mimeType, timestamp: Date.now() });
                  applySecurityImageHeaders(res, mimeType, imgBuffer.length);
                  return res.status(200).send(imgBuffer);
                }
              }
            }
          }
          // Rejected data URL (e.g., SVG/HTML/oversized/corrupt) falls through to safe PNG fallback
        } else if (imgStr.toLowerCase().startsWith('http://') || imgStr.toLowerCase().startsWith('https://')) {
          try {
            const { buffer: imgBuffer, contentType } = await fetchSafeRemoteImage(imgStr);
            setCacheEntry(cacheKey, { buffer: imgBuffer, contentType, timestamp: Date.now() });
            applySecurityImageHeaders(res, contentType, imgBuffer.length);
            return res.status(200).send(imgBuffer);
          } catch (fetchErr: any) {
            console.warn("[Article Image Handler] Remote image rejected or failed, generating safe PNG fallback:", fetchErr?.message || fetchErr);
          }
        }
      }
    }

    // 4. Generate dynamic branded OpenGraph PNG card for this article
    try {
      const { Resvg } = await import('@resvg/resvg-js');
      const svgContent = generateOgImageSvg(title, category, date);
      const resvg = new Resvg(svgContent, {
        fitTo: { mode: 'width', value: 1200 },
      });
      const pngData = resvg.render();
      const pngBuffer = pngData.asPng();

      setCacheEntry(cacheKey, { buffer: pngBuffer, contentType: 'image/png', timestamp: Date.now() });
      applySecurityImageHeaders(res, 'image/png', pngBuffer.length);
      return res.status(200).send(pngBuffer);
    } catch (renderErr) {
      console.error("[Article Image Handler] Dynamic OG image render error:", renderErr);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
      return handleOgImageRequest(req, res);
    }
  } catch (err) {
    console.error("[Article Image Request Error]:", err);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
    return handleOgImageRequest(req, res);
  }
}
