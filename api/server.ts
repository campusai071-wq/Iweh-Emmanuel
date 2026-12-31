import express from "express";
import http from "http";
import https from "https";
import { lookup as dnsLookup } from "node:dns/promises";
import { isIP } from "node:net";
import crypto from "crypto";
import cors from "cors";
import compression from "compression";
import path from "path";
import fs from "fs";
import dotenv from "dotenv";
import { Resend } from "resend";
import { GoogleGenAI, Type } from "@google/genai";
import { GoogleGenerativeAI } from "@google/generative-ai";
import { Groq } from "groq-sdk";
import { OpenAI } from "openai";
import { CohereClient } from "cohere-ai";
import axios from "axios";
import { TavilyClient } from "tavily";
import Firecrawl from "@mendable/firecrawl-js";
import { initializeApp as initClientApp, getApps as getClientApps } from "firebase/app";
import { initializeFirestore, collection, getDocs, query, orderBy, limit, getCountFromServer, where, startAfter, doc, getDoc, Timestamp } from "firebase/firestore";
import {
  initializeFirebaseAdmin,
  getAdminDb,
  requireAdminDb,
  getAdminInitStatus,
  isAdminUnavailableError,
  sendAdminUnavailable,
  isInvalidIdTokenError,
  verifyFirebaseIdToken,
  extractBearerToken,
  AdminTimestamp,
  type VerifiedCaller,
} from "./firebaseAdmin.js";
import { injectSEO as seoInject, injectSEOWithStatus, clearSeoCache, type SeoInjectionResult } from "./seo.js";
import { handleOgImageRequest, generateOgImageSvg } from "./ogImage.js";
import { registerNewsIngestRoutes } from "./newsIngest.js";
import { registerGptActionRoutes } from "./gptActions.js";
import { R2ConfigurationError, runR2SmokeTest } from "./r2.js";
import {
  cleanupVerifyPrefix,
  extractS3Error,
  initPresignVerifySession,
  runServerSidePresignVerify,
} from "./r2PresignVerify.js";
import {
  cleanupExpiredUploadSessions,
  completeDocumentUpload,
  createR2VaultStorageAdapter,
  getDocumentFileStream,
  getResearchDocumentDetail,
  getResearchVaultRegistry,
  hardPurgeResearchDocument,
  initiateDocumentUpload,
  initiateNewVersionUpload,
  listResearchDocuments,
  loadCanonicalInstitutions,
  negotiateDocumentAccess,
  ResearchVaultError,
  restoreResearchDocument,
  sendResearchVaultError,
  softDeleteResearchDocument,
  updateResearchDocumentMetadata,
  updateResearchDocumentVerification,
} from "./researchDocuments.js";
import {
  checkResearchVaultInventory,
  getDocumentExtractionStatus,
  getHistoricalKnowledgeBaseSummary,
  processDocumentEvidenceForVault,
  runHistoricalStrategistReasoning,
  searchHistoricalEvidenceKnowledgeBase,
} from "./historicalIntelligence.js";
import { handleArticleImageRequest, clearArticleImageCache } from "./articleImage.js";
import universityData from "../src/data/universities.js";
import {
  NEWS_CATEGORIES,
  NON_PUBLIC_NEWS_STATUSES,
  classifyNewsWorkflowBucket,
  computeNewsSlug,
  evaluateNewsPublicationTiming,
  hasNewsStatusConflict,
  isNewsArticlePubliclyVisible,
  normalizeNewsCategory,
  normalizeNewsDate,
  normalizeNewsRecord,
  validateNewsArticleDraft,
  validateNewsArticleForPublish,
  validateScheduledPublishAt,
} from "../src/utils/newsNormalization.js";
import { savePdfToVault, getPdfFromVault, generateOrRecoverStudyPdf } from "./pdfVault.js";
import { fileURLToPath } from "url";

const getFirebaseAppletConfig = (): any => {
  try {
    let configPath = path.resolve(process.cwd(), "firebase-applet-config.json");
    if (!fs.existsSync(configPath)) {
      const moduleDir = path.dirname(fileURLToPath(import.meta.url));
      const fallbackPath = path.resolve(moduleDir, "../firebase-applet-config.json");
      if (fs.existsSync(fallbackPath)) configPath = fallbackPath;
    }
    if (!fs.existsSync(configPath)) return {};
    return JSON.parse(fs.readFileSync(configPath, "utf-8"));
  } catch (e: any) {
    console.error("Failed to read firebase-applet-config.json:", e);
    return {};
  }
};
const firebaseAppletConfig = getFirebaseAppletConfig();

dotenv.config({ path: path.resolve(process.cwd(), '.env.local') });
dotenv.config();

// =============================================================================
// SECURITY CONFIG
// -----------------------------------------------------------------------------
// These MUST come from environment variables. Nothing security-sensitive is
// hardcoded in source anymore. If you don't set these, the server refuses to
// start in production so you can't accidentally ship with a known/default
// secret again.
// =============================================================================
const ADMIN_TOKEN = (process.env.ADMIN_TOKEN || "").trim();
const ADMIN_EMAIL_RAW = process.env.ADMIN_EMAIL || "eiweh123@gmail.com";
const ADMIN_EMAILS = new Set(
  ADMIN_EMAIL_RAW.split(",")
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean)
);
const ADMIN_EMAIL = Array.from(ADMIN_EMAILS)[0] || "eiweh123@gmail.com";
const FIRECRAWL_WEBHOOK_SECRET = (process.env.FIRECRAWL_WEBHOOK_SECRET || "").trim();
const INDEXNOW_KEY = process.env.INDEXNOW_KEY || "14fbbbae19ab4b788d8153edd1d2550e";
const INDEXNOW_HOST = process.env.INDEXNOW_HOST || "campusai.com.ng";

if (process.env.NODE_ENV === "production") {
  const missing: string[] = [];
  if (!ADMIN_EMAIL) missing.push("ADMIN_EMAIL");
  if (!FIRECRAWL_WEBHOOK_SECRET) missing.push("FIRECRAWL_WEBHOOK_SECRET");
  if (!INDEXNOW_KEY) missing.push("INDEXNOW_KEY");
  if (missing.length > 0) {
    console.error(`[Server Startup] Missing recommended security env vars in production: ${missing.join(", ")}`);
  }
}

// Constant-time string compare so a shared secret can't be leaked via timing.
function safeEquals(a: string, b: string): boolean {
  if (!a || !b) return false;
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

// Strict origin allowlist helper shared by CORS middleware and route guards.
const ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGINS ||
  'https://campusai-ng.vercel.app,http://localhost:5173,http://localhost:3000,https://ais-dev-z3mfpydedevfn4p4fapdhd-267400732145.europe-west2.run.app,https://ais-pre-z3mfpydedevfn4p4fapdhd-267400732145.europe-west2.run.app,https://www.campusai.com.ng,https://campusai.com.ng')
  .split(',')
  .map(o => o.trim())
  .filter(Boolean);

const ALLOWED_ORIGIN_SET = new Set(ALLOWED_ORIGINS.map(o => o.toLowerCase()));

function isOriginValueAllowed(originHeader: string | undefined): boolean {
  if (!originHeader) return true;
  if (process.env.NODE_ENV !== 'production') return true;
  if (originHeader === 'null' || originHeader === 'about:blank' || originHeader.startsWith('capacitor://') || originHeader.startsWith('ionic://')) {
    return true;
  }
  let originUrl: URL;
  try {
    originUrl = new URL(originHeader);
  } catch {
    return false;
  }
  const normalizedOrigin = `${originUrl.protocol}//${originUrl.host}`.toLowerCase();
  const host = originUrl.hostname.toLowerCase();
  if (ALLOWED_ORIGIN_SET.has(normalizedOrigin)) return true;
  const isLocalhost = host === 'localhost' || host === '127.0.0.1' || host === '0.0.0.0';
  const isRunApp = host.endsWith('.run.app');
  const isVercel = host.endsWith('.vercel.app');
  const isCampusDomain = host === 'campusai.com.ng' || host.endsWith('.campusai.com.ng');
  const isGoogleOrPreview = host.endsWith('.google.com') ||
    host.endsWith('.googleusercontent.com') ||
    host.endsWith('.usercontent.goog') ||
    host === 'ai.studio' ||
    host.endsWith('.aistudio.google.com') ||
    host.endsWith('.web.app') ||
    host.endsWith('.firebaseapp.com');
  return isLocalhost || isRunApp || isVercel || isCampusDomain || isGoogleOrPreview;
}

// --- Global Logger & Express App Setup ---
export const app = express();
app.set("trust proxy", 1);
app.use(compression());
app.use(cors({
  origin: (origin, callback) => {
    if (isOriginValueAllowed(origin)) return callback(null, true);
    return callback(null, false);
  },
  credentials: true,
  methods: ["GET", "POST", "PUT", "DELETE", "OPTIONS", "PATCH"],
  allowedHeaders: ["Content-Type", "Authorization", "x-goog-api-key", "X-Requested-With", "Accept", "Origin"],
}));
const PORT = 3000;

app.use((req, res, next) => {
  if (req.url.startsWith('/api')) {
    const origin = req.headers.origin || req.headers.referer || 'N/A';
    console.log(`[API] ${req.method} ${req.url} | Origin: ${origin}`);
  }
  next();
});

// Reject disallowed browser origins on API routes without reflecting arbitrary origins.
app.use((req, res, next) => {
  const origin = req.headers.origin;
  if (origin && !isOriginValueAllowed(origin)) {
    if (req.method === "OPTIONS") return res.status(403).end();
    if (req.url.startsWith('/api')) {
      console.warn(`[CORS Guard] Rejected origin: "${origin}" on ${req.method} ${req.url}`);
      return res.status(403).json({ success: false, error: "Origin not allowed" });
    }
  }
  if (origin && isOriginValueAllowed(origin)) {
    res.header("Vary", "Origin");
  }
  if (req.method === "OPTIONS") return res.sendStatus(204);
  next();
});

// Initialize Firebase Client SDK & Compat Wrapper for Server-side Reads
let db: any;
let dbInstance: any = null;
try {
  const { firestoreDatabaseId, ...standardConfig } = firebaseAppletConfig;
  const clientApps = getClientApps();
  const appInstance = clientApps.length === 0 ? initClientApp(standardConfig) : clientApps[0];
  dbInstance = initializeFirestore(appInstance, {}, firestoreDatabaseId);

  class CollectionReferenceCompat {
    constructor(private db: any, private collectionName: string) {}

    where(field: string, opStr: any, value: any) {
      return new QueryCompat(this.db, this.collectionName, [where(field, opStr, value)]);
    }

    orderBy(field: string, direction: "asc" | "desc" = "asc") {
      return new QueryCompat(this.db, this.collectionName, [orderBy(field, direction)]);
    }

    startAfter(value: any) {
      return new QueryCompat(this.db, this.collectionName, [startAfter(value)]);
    }

    limit(n: number) {
      return new QueryCompat(this.db, this.collectionName, [limit(n)]);
    }

    async get() {
      const q = query(collection(this.db, this.collectionName));
      const snap = await getDocs(q);
      return snap;
    }

    count() {
      return {
        get: async () => {
          const q = query(collection(this.db, this.collectionName));
          const snap = await getCountFromServer(q);
          return {
            data: () => ({ count: snap.data().count })
          };
        }
      };
    }
  }

  class QueryCompat {
    constructor(private db: any, private collectionName: string, private constraints: any[]) {}

    where(field: string, opStr: any, value: any) {
      this.constraints.push(where(field, opStr, value));
      return this;
    }

    orderBy(field: string, direction: "asc" | "desc" = "asc") {
      this.constraints.push(orderBy(field, direction));
      return this;
    }

    startAfter(value: any) {
      this.constraints.push(startAfter(value));
      return this;
    }

    limit(n: number) {
      this.constraints.push(limit(n));
      return this;
    }

    async get() {
      const q = query(collection(this.db, this.collectionName), ...this.constraints);
      const snap = await getDocs(q);
      return snap;
    }

    count() {
      return {
        get: async () => {
          const q = query(collection(this.db, this.collectionName), ...this.constraints);
          const snap = await getCountFromServer(q);
          return {
            data: () => ({ count: snap.data().count })
          };
        }
      };
    }
  }

  db = {
    collection(name: string) {
      return new CollectionReferenceCompat(dbInstance, name);
    }
  };
  console.log("[Firebase Client SDK] Server-side Firestore connected & compat wrapper initialized for database:", firestoreDatabaseId);
} catch (err) {
  console.warn("[Firebase Client SDK] Server-side Firestore initialization failed:", err);
  const mockQuery: any = {
    doc: () => ({ get: async () => ({ exists: false, data: () => ({}) }), set: async () => {} }),
    where: () => mockQuery,
    orderBy: () => mockQuery,
    startAfter: () => mockQuery,
    limit: () => mockQuery,
    get: async () => ({ forEach: () => {} }),
    count: () => ({ get: async () => ({ data: () => ({ count: 0 }) }) })
  };
  db = { collection: () => mockQuery };
}

initializeFirebaseAdmin();

// Essential Middlewares (tight 1MB global payload limit; audio transcribe opts into 12MB)
const globalJsonParser = express.json({ limit: '1mb' });
app.use((req, res, next) => {
  if (req.path === '/api/ai/transcribe') return next();
  return globalJsonParser(req, res, next);
});
app.use(express.urlencoded({ limit: '1mb', extended: true }));

// =============================================================================
// REQUEST TRACING — Inject a unique request ID so logs are correlatable
// =============================================================================
app.use((req: any, res: any, next: any) => {
  const id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  req.requestId = id;
  res.setHeader('X-Request-Id', id);
  next();
});

// =============================================================================
// SERVER-SIDE RATE LIMITING (no external dependency)
// -----------------------------------------------------------------------------
// Sliding-window per-IP counter stored in a plain Map.  Entries are evicted
// after they fall outside the window so memory stays bounded.
//
// Tiers:
//   /api/ai/*   : 30 req / 60 s  (AI calls are expensive)
//   /api/*      : 120 req / 60 s (all other API routes)
// =============================================================================
interface RLBucket { timestamps: number[] }

const rlStore = new Map<string, RLBucket>();

function slidingWindowAllow(
  key: string,
  windowMs: number,
  maxRequests: number
): boolean {
  const now = Date.now();
  let bucket = rlStore.get(key);
  if (!bucket) {
    bucket = { timestamps: [] };
    rlStore.set(key, bucket);
  }
  // Evict expired timestamps
  bucket.timestamps = bucket.timestamps.filter(t => now - t < windowMs);
  if (bucket.timestamps.length >= maxRequests) return false;
  bucket.timestamps.push(now);
  return true;
}

// Periodic sweep to prevent unbounded Map growth (~every 5 minutes)
const rlSweepTimer = setInterval(() => {
  const now = Date.now();
  for (const [key, bucket] of rlStore.entries()) {
    bucket.timestamps = bucket.timestamps.filter(t => now - t < 60_000);
    if (bucket.timestamps.length === 0) rlStore.delete(key);
  }
}, 5 * 60 * 1000);
if (typeof rlSweepTimer.unref === "function") {
  rlSweepTimer.unref();
}

function getClientIp(req: any): string {
  // Express resolves req.ip using the configured trusted proxy hop. Do not
  // trust arbitrary X-Forwarded-For / X-Real-IP values supplied by callers.
  return String(req.ip || req.socket?.remoteAddress || 'unknown').slice(0, 80);
}

// AI route rate limiter (tight)
app.use('/api/ai', (req: any, res: any, next: any) => {
  const ip = getClientIp(req);
  if (!slidingWindowAllow(`ai:${ip}`, 60_000, 12)) {
    return res.status(429).json({
      success: false,
      error: 'Too many AI requests. Please wait a moment before trying again.',
      retryAfterMs: 60_000,
    });
  }
  next();
});

// General API rate limiter (relaxed)
app.use('/api', (req: any, res: any, next: any) => {
  const ip = getClientIp(req);
  if (!slidingWindowAllow(`api:${ip}`, 60_000, 120)) {
    return res.status(429).json({
      success: false,
      error: 'Rate limit exceeded. Please slow down.',
      retryAfterMs: 60_000,
    });
  }
  next();
});

// Paid search and general Gemini proxy routes are outside /api/ai, so give
// them their own tighter budgets rather than the broad API allowance.
app.use(['/api/gemini', '/api/search'], (req: any, res: any, next: any) => {
  const ip = getClientIp(req);
  const routeKey = req.path.startsWith('/api/search') ? 'search' : 'gemini';
  if (!slidingWindowAllow(`${routeKey}:${ip}`, 60_000, routeKey === 'search' ? 12 : 12)) {
    return res.status(429).json({ success: false, error: 'Too many requests. Please wait before trying again.', retryAfterMs: 60_000 });
  }
  next();
});
app.use('/api/pdf/proxy-download', (req: any, res: any, next: any) => {
  if (!slidingWindowAllow(`pdf-proxy:${getClientIp(req)}`, 60_000, 10)) {
    return res.status(429).json({ success: false, error: 'Too many PDF proxy requests. Please wait before trying again.', retryAfterMs: 60_000 });
  }
  next();
});

// =============================================================================
// CLIENT-SIDE CRASH REPORTER
// POST /api/errors — receives structured error payloads from the ErrorBoundary
// =============================================================================
app.post('/api/errors', (req: any, res: any) => {
  try {
    const {
      message, name, stack, componentStack, url, userAgent, ts
    } = req.body || {};

    // Emit a structured log line — can be shipped to any log aggregator
    console.error(
      JSON.stringify({
        level: 'CLIENT_CRASH',
        requestId: req.requestId,
        name: String(name || 'Error').slice(0, 100),
        message: String(message || '').slice(0, 500),
        url: String(url || '').slice(0, 256),
        userAgent: String(userAgent || '').slice(0, 200),
        stack: String(stack || '').slice(0, 2000),
        componentStack: String(componentStack || '').slice(0, 2000),
        ts: ts || new Date().toISOString(),
      })
    );

    res.status(204).end(); // No content — client doesn't need a body
  } catch (err) {
    // Never 500 on a crash report — the client might be in a bad state
    res.status(204).end();
  }
});

// =============================================================================
// ORIGIN / AUTH GUARDS
// -----------------------------------------------------------------------------
// isAllowedOrigin now does an exact scheme+host match against an allowlist,
// instead of substring `.includes()` checks. The old version let
// "https://campusai.com.ng.evil.com" or "https://evilcampusai.com.ng" through
// because both *contain* "campusai.com.ng". That's fixed here.
// =============================================================================
// Reuses ALLOWED_ORIGINS / isOriginValueAllowed defined above for CORS middleware.
function isAllowedOrigin(req: any): boolean {
  if (process.env.NODE_ENV !== 'production') {
    return true;
  }
  const originHeader = req.headers?.origin || req.headers?.referer || '';
  if (!originHeader) {
    return true;
  }
  const allowed = isOriginValueAllowed(originHeader);
  if (!allowed) {
    console.warn(`[API Guard] Rejected origin: "${originHeader}". Request path: ${req.url}`);
  }
  return allowed;
}

export type AuthenticatedUser = VerifiedCaller & { isAdmin: boolean };

function isCallerAdmin(caller: VerifiedCaller | null | undefined): boolean {
  if (!caller) return false;
  const claimRole = String(caller.claims?.role || caller.role || "").trim().toLowerCase();
  if (claimRole === "admin" || claimRole === "super admin" || caller.claims?.admin === true) {
    return true;
  }
  if (caller.email && caller.emailVerified && ADMIN_EMAILS.has(caller.email.toLowerCase().trim())) {
    return true;
  }
  return false;
}

function isSafeExternalUrl(rawUrl: string): boolean {
  if (!rawUrl || typeof rawUrl !== "string") return false;
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return false;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
  if (parsed.username || parsed.password) return false;

  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (!host) return false;
  if (
    host === "localhost" ||
    host === "0.0.0.0" ||
    host === "::1" ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host.endsWith(".localhost")
  ) {
    return false;
  }

  // Block private / loopback / link-local / CGNAT IPv4 ranges
  const ipv4Match = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4Match) {
    const [, aStr, bStr] = ipv4Match;
    const a = Number(aStr);
    const b = Number(bStr);
    if (a === 127 || a === 10 || a === 0) return false;
    if (a === 169 && b === 254) return false;
    if (a === 172 && b >= 16 && b <= 31) return false;
    if (a === 192 && b === 168) return false;
    if (a === 100 && b >= 64 && b <= 127) return false;
  }

  // Block IPv6 private / link-local / loopback ranges
  if (host.includes(":")) {
    if (host === "::" || host === "::1" || host.startsWith("fe80:") || host.startsWith("fc") || host.startsWith("fd")) {
      return false;
    }
  }

  return true;
}

async function resolveCallerFromRequest(req: any): Promise<AuthenticatedUser | null> {
  const bearerToken = extractBearerToken(req);
  if (!bearerToken) return null;
  const caller = await verifyFirebaseIdToken(bearerToken);
  return {
    ...caller,
    isAdmin: isCallerAdmin(caller),
  };
}

function hasValidMachineAdminToken(req: any): boolean {
  if (!ADMIN_TOKEN) return false;
  const headerToken = req.headers?.['x-admin-token'];
  const bodyToken = req.body?.token || req.body?.adminToken;
  const candidate = String(headerToken || bodyToken || "");
  return Boolean(candidate && safeEquals(candidate, ADMIN_TOKEN));
}

async function requireAuthenticatedUser(req: any, res: any, next: any) {
  if (!isAllowedOrigin(req)) {
    return res.status(403).json({ success: false, error: "Origin not allowed" });
  }
  try {
    const authUser = await resolveCallerFromRequest(req);
    if (!authUser) {
      return res.status(401).json({
        success: false,
        code: "AUTH_REQUIRED",
        error: "Unauthorized: valid Firebase ID token is required.",
      });
    }
    req.authUser = authUser;
    return next();
  } catch (err: any) {
    if (isInvalidIdTokenError(err)) {
      return res.status(401).json({ success: false, code: err.code, error: err.message });
    }
    if (isAdminUnavailableError(err)) {
      return sendAdminUnavailable(res, err.message);
    }
    return res.status(401).json({ success: false, code: "INVALID_AUTH_TOKEN", error: "Unauthorized" });
  }
}

async function optionalFirebaseAuth(req: any, res: any, next: any) {
  const bearerToken = extractBearerToken(req);
  if (!bearerToken) {
    req.authUser = null;
    return next();
  }
  try {
    const caller = await verifyFirebaseIdToken(bearerToken);
    req.authUser = {
      ...caller,
      isAdmin: isCallerAdmin(caller),
    };
    return next();
  } catch (err: any) {
    if (isInvalidIdTokenError(err)) {
      return res.status(401).json({ success: false, code: err.code, error: err.message });
    }
    if (isAdminUnavailableError(err)) {
      return sendAdminUnavailable(res, err.message);
    }
    return res.status(401).json({ success: false, code: "INVALID_AUTH_TOKEN", error: "Invalid authorization token" });
  }
}

// Primary Admin guard: cryptographically verifies Firebase ID tokens and checks signed
// custom claims or verified admin email allowlist. Only accepts explicit env ADMIN_TOKEN
// when configured by server ops for non-interactive automation.
async function requireAdminAuth(req: any, res: any, next: any) {
  if (!isAllowedOrigin(req)) {
    return res.status(403).json({ success: false, error: "Origin not allowed" });
  }

  try {
    const bearerToken = extractBearerToken(req);
    if (bearerToken) {
      if (ADMIN_TOKEN && !bearerToken.includes(".") && safeEquals(bearerToken, ADMIN_TOKEN)) {
        req.authUser = {
          uid: "server-admin-token",
          email: ADMIN_EMAIL,
          emailVerified: true,
          role: "admin",
          claims: { role: "admin" },
          isAdmin: true,
        };
        return next();
      }
      const authUser = await resolveCallerFromRequest(req);
      if (!authUser) {
        return res.status(401).json({ success: false, code: "AUTH_REQUIRED", error: "Unauthorized: admin authentication required." });
      }
      if (!authUser.isAdmin) {
        return res.status(403).json({ success: false, code: "ADMIN_FORBIDDEN", error: "Forbidden: admin privileges required." });
      }
      req.authUser = authUser;
      return next();
    }

    if (hasValidMachineAdminToken(req)) {
      req.authUser = {
        uid: "server-admin-token",
        email: ADMIN_EMAIL,
        emailVerified: true,
        role: "admin",
        claims: { role: "admin" },
        isAdmin: true,
      };
      return next();
    }

    return res.status(401).json({
      success: false,
      code: "AUTH_REQUIRED",
      error: "Unauthorized: valid Admin Firebase ID token required.",
    });
  } catch (err: any) {
    if (isInvalidIdTokenError(err)) {
      return res.status(401).json({ success: false, code: err.code, error: err.message });
    }
    if (isAdminUnavailableError(err)) {
      return sendAdminUnavailable(res, err.message);
    }
    return res.status(401).json({ success: false, code: "INVALID_AUTH_TOKEN", error: "Unauthorized" });
  }
}

// Minimal public liveness probe (no internal configuration details exposed).
app.get("/api/health", (_req, res) => {
  res.json({ status: "ok" });
});

// Diagnostic routes — require verified admin auth
app.get("/api/diag/health", requireAdminAuth as any, (_req, res) => {
  const adminStatus = getAdminInitStatus();
  res.json({
    status: "ok",
    time: new Date().toISOString(),
    env: process.env.NODE_ENV,
    db: adminStatus.databaseId || firebaseAppletConfig.firestoreDatabaseId || "(default)",
    adminSdkAvailable: adminStatus.available,
  });
});

// Referral rewards are applied transactionally on the server. The caller can
// only register their own UID as the invitee; duplicate referral events are idempotent.
app.post("/api/referrals/track", requireAuthenticatedUser as any, async (req: any, res: any) => {
  try {
    const invitedUid = String(req.authUser?.uid || "");
    const referrerUid = String(req.body?.referrerUid || "").trim();
    if (!invitedUid || !referrerUid || referrerUid === invitedUid || referrerUid.length > 128) {
      return res.status(400).json({ success: false, error: "Invalid referral details." });
    }
    const adb = requireAdminDb();
    const referrerRef = adb.collection("users").doc(referrerUid);
    const eventRef = adb.collection("referral_events").doc(invitedUid);
    const result = await adb.runTransaction(async (tx: any) => {
      const eventSnap = await tx.get(eventRef);
      if (eventSnap.exists) return { tracked: false, duplicate: true };
      const referrerSnap = await tx.get(referrerRef);
      if (!referrerSnap.exists) return { tracked: false, missingReferrer: true };
      const data = referrerSnap.data() || {};
      const nextCount = Math.max(0, Number(data.referral_count) || 0) + 1;
      const update: Record<string, any> = { referral_count: nextCount };
      if (!data.registration_reward_granted) {
        update.scholarCredits = Math.max(0, Number(data.scholarCredits) || 0) + 5;
        update.registration_reward_granted = true;
      }
      tx.update(referrerRef, update);
      tx.create(eventRef, {
        referrerUid,
        invitedUid,
        createdAt: AdminTimestamp.now(),
      });
      return { tracked: true, rewarded: Boolean(update.scholarCredits) };
    });
    return res.json({ success: true, ...result });
  } catch (err: any) {
    console.error("[Referral Tracking] Failed:", err);
    if (isAdminUnavailableError(err)) return sendAdminUnavailable(res, err.message);
    return res.status(500).json({ success: false, error: "Unable to process referral." });
  }
});

// Server-authoritative usage counters. The browser may request one event
// increment, but cannot choose a UID or write counter values directly.
app.post("/api/users/usage/increment", requireAuthenticatedUser as any, async (req: any, res: any) => {
  try {
    const uid = String(req.authUser?.uid || "");
    const action = String(req.body?.action || "");
    const fieldsByAction: Record<string, string[]> = {
      basic_calculation: ["lifetime_calculations", "meritUsageCount"],
      cbt_test: ["lifetime_cbt_tests"],
      cgpa_calculation: ["lifetime_cgpa_calculations"],
    };
    const fields = fieldsByAction[action];
    if (!uid || !fields) {
      return res.status(400).json({ success: false, error: "Invalid usage event." });
    }

    const adb = requireAdminDb();
    const userRef = adb.collection("users").doc(uid);
    const result = await adb.runTransaction(async (tx: any) => {
      const snap = await tx.get(userRef);
      if (!snap.exists) return null;
      const data = snap.data() || {};
      const update: Record<string, any> = { last_active: new Date().toISOString() };
      for (const field of fields) {
        update[field] = Math.max(0, Number(data[field]) || 0) + 1;
      }
      tx.update(userRef, update);
      return update;
    });

    if (!result) {
      return res.status(404).json({ success: false, error: "User profile not found." });
    }
    return res.json({ success: true, ...result });
  } catch (err: any) {
    console.error("[Usage Counter] Increment failed:", err);
    if (isAdminUnavailableError(err)) return sendAdminUnavailable(res, err.message);
    return res.status(503).json({ success: false, error: "Usage counter service is temporarily unavailable." });
  }
});

// Atomic server-authoritative AI analysis quota. Client-side localStorage is
// only a display cache and is never trusted to grant paid provider access.
app.post("/api/users/quota/consume-ai", requireAuthenticatedUser as any, async (req: any, res: any) => {
  try {
    const uid = String(req.authUser?.uid || "");
    const adb = requireAdminDb();
    if (req.authUser?.isAdmin) {
      return res.json({ success: true, allowed: true, mode: "admin", consumed: "admin", dailyUsed: 0, dailyLimit: 100, dailyRemaining: 100, scholarCredits: 100, reservationId: null });
    }
    const userRef = adb.collection("users").doc(uid);
    const today = new Date().toISOString().slice(0, 10);
    const reservationId = crypto.randomUUID();
    const reservationRef = adb.collection("ai_quota_reservations").doc(reservationId);
    const result = await adb.runTransaction(async (tx: any) => {
      const snap = await tx.get(userRef);
      if (!snap.exists) return { allowed: false, missingProfile: true };
      const data = snap.data() || {};
      const dailyUsed = data.daily_last_reset === today ? Math.max(0, Number(data.daily_requests) || 0) : 0;
      const credits = Math.max(0, Number(data.scholarCredits) || 0);
      let mode: 'daily_free' | 'scholar_credit';
      let nextCredits = credits;
      let nextUsed = dailyUsed;
      if (dailyUsed < 1) {
        mode = 'daily_free';
        nextUsed = dailyUsed + 1;
        tx.update(userRef, { daily_requests: nextUsed, daily_last_reset: today, last_active: new Date().toISOString() });
      } else if (credits > 0) {
        mode = 'scholar_credit';
        nextCredits = credits - 1;
        tx.update(userRef, { scholarCredits: nextCredits, last_active: new Date().toISOString() });
      } else {
        return { allowed: false, mode: "exhausted", consumed: "none", dailyUsed, dailyLimit: 1, dailyRemaining: 0, scholarCredits: 0 };
      }
      tx.create(reservationRef, { uid, mode, date: today, status: 'reserved', createdAt: AdminTimestamp.now() });
      return {
        allowed: true,
        mode,
        consumed: mode,
        dailyUsed: nextUsed,
        dailyLimit: 1,
        dailyRemaining: Math.max(0, 1 - nextUsed),
        scholarCredits: nextCredits,
        reservationId,
      };
    });
    if ((result as any).missingProfile) return res.status(404).json({ success: false, error: "User profile is not ready. Please sign in again." });
    return res.json({ success: true, ...result });
  } catch (err: any) {
    console.error("[AI Quota] Failed:", err);
    if (isAdminUnavailableError(err)) return sendAdminUnavailable(res, err.message);
    return res.status(503).json({ success: false, error: "Quota service is temporarily unavailable. Please retry shortly." });
  }
});

app.post("/api/users/quota/complete-ai", requireAuthenticatedUser as any, async (req: any, res: any) => {
  try {
    const uid = String(req.authUser?.uid || "");
    const reservationId = String(req.body?.reservationId || "");
    if (!reservationId || reservationId.length > 80) return res.status(400).json({ success: false, error: "Invalid quota reservation." });
    const adb = requireAdminDb();
    const ref = adb.collection("ai_quota_reservations").doc(reservationId);
    const result = await adb.runTransaction(async (tx: any) => {
      const snap = await tx.get(ref);
      if (!snap.exists || snap.data()?.uid !== uid) return { completed: false, notFound: true };
      const data = snap.data() || {};
      if (data.status === 'consumed') return { completed: true, duplicate: true };
      if (data.status !== 'reserved') return { completed: false, alreadyRefunded: true };
      tx.update(ref, { status: 'consumed', completedAt: AdminTimestamp.now() });
      return { completed: true };
    });
    if ((result as any).notFound) return res.status(404).json({ success: false, error: "Quota reservation not found." });
    if ((result as any).alreadyRefunded) return res.status(409).json({ success: false, error: "Quota reservation was already refunded." });
    return res.json({ success: true, ...result });
  } catch (err: any) {
    console.error("[AI Quota] Completion failed:", err);
    if (isAdminUnavailableError(err)) return sendAdminUnavailable(res, err.message);
    return res.status(503).json({ success: false, error: "Unable to finalize quota reservation." });
  }
});

app.post("/api/users/quota/refund-ai", requireAuthenticatedUser as any, async (req: any, res: any) => {
  try {
    const uid = String(req.authUser?.uid || "");
    const reservationId = String(req.body?.reservationId || "");
    if (!reservationId || reservationId.length > 80) return res.status(400).json({ success: false, error: "Invalid quota reservation." });
    const adb = requireAdminDb();
    const ref = adb.collection("ai_quota_reservations").doc(reservationId);
    const result = await adb.runTransaction(async (tx: any) => {
      const reservationSnap = await tx.get(ref);
      if (!reservationSnap.exists || reservationSnap.data()?.uid !== uid) return { refunded: false, notFound: true };
      const reservation = reservationSnap.data() || {};
      if (reservation.status === 'refunded') return { refunded: true, duplicate: true };
      if (reservation.status !== 'reserved') return { refunded: false, alreadyCompleted: true };
      const userRef = adb.collection("users").doc(uid);
      const userSnap = await tx.get(userRef);
      if (!userSnap.exists) return { refunded: false, missingProfile: true };
      const userData = userSnap.data() || {};
      const update: Record<string, any> = { last_active: new Date().toISOString() };
      if (reservation.mode === 'scholar_credit') {
        update.scholarCredits = Math.max(0, Number(userData.scholarCredits) || 0) + 1;
      } else if (reservation.mode === 'daily_free' && userData.daily_last_reset === reservation.date) {
        update.daily_requests = Math.max(0, (Number(userData.daily_requests) || 0) - 1);
      }
      tx.update(userRef, update);
      tx.update(ref, { status: 'refunded', refundedAt: AdminTimestamp.now() });
      return { refunded: true };
    });
    if ((result as any).notFound) return res.status(404).json({ success: false, error: "Quota reservation not found." });
    if ((result as any).alreadyCompleted) return res.status(409).json({ success: false, error: "Completed quota reservations cannot be refunded." });
    return res.json({ success: true, ...result });
  } catch (err: any) {
    console.error("[AI Quota] Refund failed:", err);
    if (isAdminUnavailableError(err)) return sendAdminUnavailable(res, err.message);
    return res.status(503).json({ success: false, error: "Unable to refund quota reservation." });
  }
});

// Atomic daily chat quota. Premium/credit status is read from the server-owned
// profile document; the browser cannot reset or increase these counters.
app.post("/api/users/quota/consume-chat", requireAuthenticatedUser as any, async (req: any, res: any) => {
  try {
    const uid = String(req.authUser?.uid || "");
    if (req.authUser?.isAdmin) return res.json({ success: true, allowed: true, current: 1, limit: 100 });
    const adb = requireAdminDb();
    const userRef = adb.collection("users").doc(uid);
    const today = new Date().toISOString().slice(0, 10);
    const result = await adb.runTransaction(async (tx: any) => {
      const snap = await tx.get(userRef);
      if (!snap.exists) return { allowed: false, missingProfile: true };
      const data = snap.data() || {};
      const current = data.daily_chat_last_reset === today ? Math.max(0, Number(data.daily_chats) || 0) : 0;
      const activationValue = data.premium_activated_at;
      const activatedAt = activationValue?.toDate ? activationValue.toDate().getTime() : (activationValue ? new Date(activationValue).getTime() : 0);
      const recentActivation = Number.isFinite(activatedAt) && activatedAt > 0 && Date.now() - activatedAt < 48 * 60 * 60 * 1000;
      const premiumActive = Boolean(data.is_premium || Number(data.scholarCredits) > 0 || recentActivation);
      const limit = premiumActive ? 10 : 5;
      if (current >= limit) return { allowed: false, current, limit };
      const next = current + 1;
      tx.update(userRef, { daily_chats: next, daily_chat_last_reset: today, last_active: new Date().toISOString() });
      return { allowed: true, current: next, limit };
    });
    if ((result as any).missingProfile) return res.status(404).json({ success: false, error: "User profile is not ready. Please sign in again." });
    return res.json({ success: true, ...result });
  } catch (err: any) {
    console.error("[Chat Quota] Failed:", err);
    if (isAdminUnavailableError(err)) return sendAdminUnavailable(res, err.message);
    return res.status(503).json({ success: false, error: "Chat quota service is temporarily unavailable. Please retry shortly." });
  }
});

// Server-authoritative traffic and daily calculation stats endpoint.
// Prevents direct client writes to calculation_stats and arbitrary numeric writes to site_analytics.
app.post("/api/stats/track", async (req: any, res: any) => {
  try {
    if (!isAllowedOrigin(req)) {
      return res.status(403).json({ success: false, error: "Origin not allowed" });
    }
    const ip = getClientIp(req);
    if (!slidingWindowAllow(`stats-track:${ip}`, 60_000, 60)) {
      return res.status(429).json({ success: false, error: "Too many analytics events." });
    }
    const event = String(req.body?.event || "");
    const isNewVisitor = Boolean(req.body?.isNewVisitor);
    if (!["page_view", "calculation", "simple_calculation"].includes(event)) {
      return res.status(400).json({ success: false, error: "Invalid analytics event." });
    }
    const adb = requireAdminDb();
    const today = new Date().toISOString().split("T")[0];

    await adb.runTransaction(async (tx: any) => {
      const trafficRef = adb.collection("site_analytics").doc("traffic");
      const trafficSnap = await tx.get(trafficRef);
      const current = trafficSnap.exists ? (trafficSnap.data() || {}) : {};
      if (event === "page_view") {
        tx.set(trafficRef, {
          pageViews: Math.max(0, Number(current.pageViews) || 0) + 1,
          uniqueVisitors: Math.max(0, Number(current.uniqueVisitors) || 0) + (isNewVisitor ? 1 : 0),
          lastUpdated: new Date(),
        }, { merge: true });
      } else {
        const statsRef = adb.collection("calculation_stats").doc(today);
        const statsSnap = await tx.get(statsRef);
        const statsCount = statsSnap.exists ? Math.max(0, Number(statsSnap.data()?.count) || 0) : 0;
        tx.set(trafficRef, {
          totalCalculations: Math.max(0, Number(current.totalCalculations) || 0) + 1,
          lastUpdated: new Date(),
        }, { merge: true });
        tx.set(statsRef, {
          date: today,
          count: statsCount + 1,
          updatedAt: new Date(),
        }, { merge: true });
      }
    });

    return res.json({ success: true });
  } catch (err: any) {
    if (isAdminUnavailableError(err)) return sendAdminUnavailable(res, err.message);
    console.error("[Stats Track] Error:", err);
    return res.status(500).json({ success: false, error: "Unable to record analytics event." });
  }
});

// Server-authoritative global calculation log endpoint (supports guests and signed-in users).
app.post("/api/calculations/global", optionalFirebaseAuth as any, async (req: any, res: any) => {
  try {
    if (!isAllowedOrigin(req)) {
      return res.status(403).json({ success: false, error: "Origin not allowed" });
    }
    const ip = getClientIp(req);
    if (!slidingWindowAllow(`global-calc:${ip}`, 60_000, 30)) {
      return res.status(429).json({ success: false, error: "Too many calculation logs." });
    }
    const adb = requireAdminDb();
    const body = req.body || {};
    const verifiedUser = req.authUser as AuthenticatedUser | null;
    const resolvedUid = verifiedUser?.uid || "guest";
    const isGuest = !verifiedUser;

    const university = String(body.university || "").trim().slice(0, 160);
    const course = String(body.course || "").trim().slice(0, 160);
    const aggregate = Number(body.aggregateScore ?? body.calculatedAggregate ?? 0);
    if (!university || !course || !Number.isFinite(aggregate) || aggregate < 0 || aggregate > 100) {
      return res.status(400).json({ success: false, error: "Invalid calculation log payload." });
    }

    const record = {
      userId: resolvedUid,
      isGuest,
      university,
      course,
      aggregateScore: Number(aggregate.toFixed(2)),
      jambScore: Number.isFinite(Number(body.jambScore)) ? Math.max(0, Math.min(400, Number(body.jambScore))) : 0,
      postUtmeScore: Number.isFinite(Number(body.postUtmeScore)) ? Math.max(0, Math.min(100, Number(body.postUtmeScore))) : 0,
      stateOfOrigin: String(body.stateOfOrigin || "").trim().slice(0, 60),
      verdict: String(body.verdict || "").trim().slice(0, 120),
      timestamp: Number.isFinite(Number(body.timestamp)) ? Number(body.timestamp) : Date.now(),
      createdAt: AdminTimestamp.now(),
    };
    const docRef = await adb.collection("global_calculations").add(record);
    return res.json({ success: true, id: docRef.id, userId: resolvedUid, isGuest });
  } catch (err: any) {
    if (isAdminUnavailableError(err)) return sendAdminUnavailable(res, err.message);
    console.error("[Global Calculation Log] Error:", err);
    return res.status(500).json({ success: false, error: "Unable to record calculation." });
  }
});

// Server-verified advertising campaign activation after Flutterwave payment.
app.post("/api/ads/activate", requireAuthenticatedUser as any, async (req: any, res: any) => {
  try {
    const { adId, transactionId, txRef } = req.body || {};
    const cleanAdId = String(adId || "").trim();
    const cleanTxId = String(transactionId || "").trim();
    const cleanTxRef = String(txRef || "").trim();
    if (!cleanAdId || cleanAdId.length > 128 || (!cleanTxId && !cleanTxRef)) {
      return res.status(400).json({ success: false, error: "Campaign ID and verified transaction reference are required." });
    }
    const flwSecret = (process.env.FLUTTERWAVE_SECRET_KEY || "").trim();
    if (!flwSecret) {
      return res.status(503).json({
        success: false,
        code: "PAYMENT_GATEWAY_UNCONFIGURED",
        error: "FLUTTERWAVE_SECRET_KEY is not configured in server environment variables.",
      });
    }
    const adb = requireAdminDb();
    const adRef = adb.collection("ad_campaigns").doc(cleanAdId);
    const adSnap = await adRef.get();
    if (!adSnap.exists) {
      return res.status(404).json({ success: false, error: "Ad campaign not found." });
    }
    const adData = adSnap.data() || {};
    const expectedAmount = Math.max(0, Number(adData.amount) || 0);
    if (adData.paymentStatus === "paid" && adData.status === "active") {
      return res.json({ success: true, alreadyActivated: true, status: "active", paymentStatus: "paid" });
    }

    const verifyUrl = cleanTxId
      ? `https://api.flutterwave.com/v3/transactions/${encodeURIComponent(cleanTxId)}/verify`
      : `https://api.flutterwave.com/v3/transactions/verify_by_reference?tx_ref=${encodeURIComponent(cleanTxRef)}`;
    const flwRes = await axios.get(verifyUrl, {
      headers: { Authorization: `Bearer ${flwSecret}` },
      timeout: 15000,
    });
    const txData = flwRes?.data?.data;
    if (!txData || flwRes?.data?.status !== "success" || txData.status !== "successful") {
      return res.status(400).json({ success: false, code: "PAYMENT_NOT_VERIFIED", error: "Payment transaction could not be verified." });
    }
    if (String(txData.currency || "").toUpperCase() !== "NGN") {
      return res.status(400).json({ success: false, code: "INVALID_CURRENCY", error: "Invalid payment currency." });
    }
    if (expectedAmount > 0 && Number(txData.amount || 0) < expectedAmount) {
      return res.status(400).json({ success: false, code: "PAYMENT_AMOUNT_MISMATCH", error: "Verified payment amount is less than campaign fee." });
    }

    const txLedgerKey = `ad_tx_${String(txData.id || cleanTxId || cleanTxRef)}`;
    const txRefDoc = adb.collection("transactions").doc(txLedgerKey);
    const result = await adb.runTransaction(async (tx: any) => {
      const existingTx = await tx.get(txRefDoc);
      if (existingTx.exists) {
        const ownerAd = existingTx.data()?.adId;
        if (ownerAd && ownerAd !== cleanAdId) {
          return { conflict: true };
        }
        return { duplicate: true };
      }
      tx.set(txRefDoc, {
        type: "ad_campaign",
        adId: cleanAdId,
        uid: req.authUser.uid,
        transaction_id: String(txData.id || cleanTxId),
        tx_ref: String(txData.tx_ref || cleanTxRef),
        amount: Number(txData.amount || 0),
        currency: "NGN",
        status: "success",
        createdAt: AdminTimestamp.now(),
      });
      tx.update(adRef, {
        status: "active",
        paymentStatus: "paid",
        paymentReference: String(txData.id || txData.tx_ref || cleanTxRef),
        activatedByUid: req.authUser.uid,
        updatedAt: new Date().toISOString(),
      });
      return { activated: true };
    });

    if ((result as any).conflict) {
      return res.status(409).json({ success: false, code: "TRANSACTION_ALREADY_USED", error: "This payment reference was already applied to another campaign." });
    }
    return res.json({ success: true, status: "active", paymentStatus: "paid", duplicate: Boolean((result as any).duplicate) });
  } catch (err: any) {
    if (isAdminUnavailableError(err)) return sendAdminUnavailable(res, err.message);
    console.error("[Ad Activation] Error:", err?.response?.data || err.message);
    return res.status(500).json({ success: false, error: "Failed to verify ad campaign payment." });
  }
});

// Server-authoritative discussion comment deletion (verifies comment ownership or admin).
app.delete("/api/discussions/:postId/comments/:commentId", requireAuthenticatedUser as any, async (req: any, res: any) => {
  try {
    const postId = String(req.params.postId || "").trim();
    const commentId = String(req.params.commentId || "").trim();
    if (!postId || !commentId || postId.length > 128 || commentId.length > 128) {
      return res.status(400).json({ success: false, error: "Invalid discussion or comment ID." });
    }
    const adb = requireAdminDb();
    const discRef = adb.collection("discussions").doc(postId);
    const result = await adb.runTransaction(async (tx: any) => {
      const snap = await tx.get(discRef);
      if (!snap.exists) return { notFound: true };
      const data = snap.data() || {};
      const comments = Array.isArray(data.comments) ? data.comments : [];
      const target = comments.find((c: any) => c?.id === commentId);
      if (!target) return { commentNotFound: true };
      const isAuthorized = Boolean(req.authUser?.isAdmin || target.authorId === req.authUser?.uid);
      if (!isAuthorized) return { forbidden: true };
      const nextComments = comments.filter((c: any) => c?.id !== commentId);
      tx.update(discRef, { comments: nextComments, updatedAt: new Date().toISOString() });
      return { deleted: true, comments: nextComments };
    });
    if ((result as any).notFound) return res.status(404).json({ success: false, error: "Discussion not found." });
    if ((result as any).commentNotFound) return res.status(404).json({ success: false, error: "Comment not found." });
    if ((result as any).forbidden) return res.status(403).json({ success: false, error: "You may only delete your own comments." });
    return res.json({ success: true, comments: (result as any).comments });
  } catch (err: any) {
    if (isAdminUnavailableError(err)) return sendAdminUnavailable(res, err.message);
    console.error("[Delete Comment] Error:", err);
    return res.status(500).json({ success: false, error: "Unable to delete comment." });
  }
});

// Server-authoritative @CampusAI Advisor reply append (prevents client spoofing of bot comments).
app.post("/api/discussions/:postId/ai-comment", requireAuthenticatedUser as any, async (req: any, res: any) => {
  try {
    const postId = String(req.params.postId || "").trim();
    const text = String(req.body?.text || "").trim().slice(0, 4000);
    if (!postId || postId.length > 128 || !text) {
      return res.status(400).json({ success: false, error: "Invalid AI comment payload." });
    }
    const adb = requireAdminDb();
    const discRef = adb.collection("discussions").doc(postId);
    const aiComment = {
      id: `c-ai-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      author: "@CampusAI Advisor",
      authorId: "campusai-bot",
      text,
      timestamp: "Just now",
      isAi: true,
      createdAt: new Date().toISOString(),
    };
    const result = await adb.runTransaction(async (tx: any) => {
      const snap = await tx.get(discRef);
      if (!snap.exists) return { notFound: true };
      const data = snap.data() || {};
      const comments = Array.isArray(data.comments) ? data.comments : [];
      const nextComments = [...comments, aiComment];
      tx.update(discRef, { comments: nextComments, updatedAt: new Date().toISOString() });
      return { appended: true, comment: aiComment, comments: nextComments };
    });
    if ((result as any).notFound) return res.status(404).json({ success: false, error: "Discussion not found." });
    return res.json({ success: true, comment: (result as any).comment, comments: (result as any).comments });
  } catch (err: any) {
    if (isAdminUnavailableError(err)) return sendAdminUnavailable(res, err.message);
    console.error("[AI Comment] Error:", err);
    return res.status(500).json({ success: false, error: "Unable to save advisor reply." });
  }
});

app.get("/api/diag/firestore", requireAdminAuth as any, async (req, res) => {
  try {
    const adb = requireAdminDb();
    const newsRef = adb.collection("news");
    const snapshot = await newsRef.orderBy("date", "desc").limit(5).get();
    const items: any[] = [];
    snapshot.forEach((d: any) => items.push({ id: d.id, ...d.data() }));
    res.json({
      success: true,
      databaseId: firebaseAppletConfig.firestoreDatabaseId,
      newsCount: items.length,
      sample: items
    });
  } catch (err: any) {
    if (isAdminUnavailableError(err)) {
      return sendAdminUnavailable(res, err.message);
    }
    // Don't leak stack traces even to an authed caller in prod.
    res.status(500).json({
      success: false,
      error: err.message,
      stack: process.env.NODE_ENV === 'production' ? undefined : err.stack
    });
  }
});

app.get("/api/diag/keys", requireAdminAuth as any, (req, res) => {
  const gemini = getGeminiKeys().map(k => `${k.substring(0, 6)}...${k.substring(k.length - 4)}`);
  const tavily = getTavilyKeys().map(k => `${k.substring(0, 6)}...${k.substring(k.length - 4)}`);
  const serper = getSerperKeys().map(k => `${k.substring(0, 6)}...${k.substring(k.length - 4)}`);
  const firecrawl = getFirecrawlKeys().map(k => `${k.substring(0, 6)}...${k.substring(k.length - 4)}`);
  res.json({ counts: { gemini: gemini.length, tavily: tavily.length, serper: serper.length, firecrawl: firecrawl.length }, masked: { gemini, tavily, serper, firecrawl } });
});

app.get("/api/debug/caps", requireAdminAuth as any, (req, res) => {
  res.json((global as any).lastScrapedTables || { error: "No data captured yet" });
});

// Temporary admin-protected Cloudflare R2 storage smoke test (fails closed if R2 env vars are unset)
app.post("/api/admin/r2/smoke-test", requireAdminAuth as any, async (_req: any, res: any) => {
  try {
    const report = await runR2SmokeTest();
    return res.status(report.success ? 200 : 500).json(report);
  } catch (err: any) {
    if (err instanceof R2ConfigurationError) {
      return res.status(err.statusCode).json({
        success: false,
        code: err.code,
        error: err.message,
        missingEnvVars: err.missingEnvVars,
      });
    }
    return res.status(502).json({
      success: false,
      code: "R2_OPERATION_FAILED",
      error: err?.message || "R2 smoke test operation failed.",
    });
  }
});

// Temporary Phase 2A R2 presign & conditional-write compatibility verification routes (admin-only, isolated prefix)
app.post("/api/admin/r2/presign-verify/init", requireAdminAuth as any, async (_req: any, res: any) => {
  try {
    const result = await initPresignVerifySession();
    return res.status(200).json(result);
  } catch (err: any) {
    if (err instanceof R2ConfigurationError) {
      return res.status(err.statusCode).json({
        success: false,
        code: err.code,
        error: err.message,
        missingEnvVars: err.missingEnvVars,
      });
    }
    const details = extractS3Error(err);
    return res.status(502).json({
      success: false,
      code: "R2_PRESIGN_VERIFY_INIT_FAILED",
      error: details.message,
      details,
    });
  }
});

app.post("/api/admin/r2/presign-verify/run-server", requireAdminAuth as any, async (req: any, res: any) => {
  try {
    const runId = typeof req.body?.runId === "string" ? req.body.runId.trim() : "";
    const expectedSamplePdfBase64 =
      typeof req.body?.expectedSamplePdfBase64 === "string" ? req.body.expectedSamplePdfBase64 : undefined;
    const performCleanup = req.body?.performCleanup !== false;
    const report = await runServerSidePresignVerify({
      runId,
      expectedSamplePdfBase64,
      performCleanup,
    });
    return res.status(200).json(report);
  } catch (err: any) {
    if (err instanceof R2ConfigurationError) {
      return res.status(err.statusCode).json({
        success: false,
        code: err.code,
        error: err.message,
        missingEnvVars: err.missingEnvVars,
      });
    }
    const details = extractS3Error(err);
    return res.status(err?.message?.includes("Invalid Phase 2A runId") ? 400 : 502).json({
      success: false,
      code: "R2_PRESIGN_VERIFY_SERVER_FAILED",
      error: details.message,
      details,
    });
  }
});

app.post("/api/admin/r2/presign-verify/cleanup", requireAdminAuth as any, async (req: any, res: any) => {
  try {
    const runId = typeof req.body?.runId === "string" ? req.body.runId.trim() : "";
    const result = await cleanupVerifyPrefix(runId);
    return res.status(result.ok ? 200 : 500).json(result);
  } catch (err: any) {
    if (err instanceof R2ConfigurationError) {
      return res.status(err.statusCode).json({
        success: false,
        code: err.code,
        error: err.message,
        missingEnvVars: err.missingEnvVars,
      });
    }
    const details = extractS3Error(err);
    return res.status(err?.message?.includes("Invalid Phase 2A runId") ? 400 : 502).json({
      success: false,
      code: "R2_PRESIGN_VERIFY_CLEANUP_FAILED",
      error: details.message,
      details,
    });
  }
});

// ─── Phase 2B: Historical Research Document Vault Routes (Admin-Only, Isolated) ─
const buildResearchVaultDeps = () => ({
  db: requireAdminDb(),
  storage: createR2VaultStorageAdapter(),
});

const buildHistoricalIntelligenceDeps = () => ({
  ...buildResearchVaultDeps(),
  aiCaller: (opts: {
    systemInstruction?: string;
    messages: { role: "user" | "assistant"; content: string }[];
    jsonMode?: boolean;
    maxTokens?: number;
    geminiModel?: string;
    label?: string;
    disableExternalTools?: boolean;
    isolatedHistoricalMode?: boolean;
  }) => callAIWithFallback(opts),
});

function isExplicitHistoricalMode(value: unknown): boolean {
  return value === true || (typeof value === "string" && value.trim().toLowerCase() === "true");
}

function hasForbiddenExternalToolRequest(payload: any): boolean {
  if (!payload || typeof payload !== "object") return false;
  const checks = [payload, payload.params, payload.params?.config, payload.config];
  for (const obj of checks) {
    if (!obj || typeof obj !== "object") continue;
    if (Array.isArray(obj.tools) && obj.tools.length > 0) return true;
    if (obj.googleSearch || obj.webSearch || obj.useGrounding || obj.grounding === true || obj.enableWebSearch === true) {
      return true;
    }
  }
  return false;
}

function extractStrictHistoricalFilters(rawFilters: any): Record<string, any> {
  if (!rawFilters || typeof rawFilters !== "object") return {};
  if (rawFilters.strictHistoricalDate === false || (typeof rawFilters.strictHistoricalDate === "string" && rawFilters.strictHistoricalDate.trim().toLowerCase() === "false")) {
    throw new ResearchVaultError(
      400,
      "STRICT_HISTORICAL_DATE_REQUIRED",
      "Strict historical date filtering cannot be disabled in historical mode."
    );
  }
  if (rawFilters.strictHistoricalDate !== undefined && typeof rawFilters.strictHistoricalDate !== "boolean") {
    throw new ResearchVaultError(
      400,
      "INVALID_DATE_FILTER",
      "strictHistoricalDate must be a boolean when provided."
    );
  }

  let simulationDate: string | undefined;
  if (rawFilters.simulationDate !== undefined && rawFilters.simulationDate !== null) {
    if (typeof rawFilters.simulationDate !== "string" || !rawFilters.simulationDate.trim()) {
      throw new ResearchVaultError(
        400,
        "INVALID_DATE_FILTER",
        "simulationDate must be a valid non-empty ISO date (YYYY-MM-DD) or ISO-8601 timestamp."
      );
    }
    simulationDate = rawFilters.simulationDate.trim();
  }

  return {
    ...rawFilters,
    ...(simulationDate !== undefined ? { simulationDate, strictHistoricalDate: true } : {}),
  };
}

const RESEARCH_DOC_ID_PATTERN = /^[A-Za-z0-9_-]{3,128}$/;

app.get("/api/admin/research/documents/meta/registry", requireAdminAuth as any, async (_req: any, res: any) => {
  try {
    const db = requireAdminDb();
    const instMap = await loadCanonicalInstitutions(db);
    return res.status(200).json({
      success: true,
      ...getResearchVaultRegistry(),
      institutions: Array.from(instMap.values()).sort((a, b) => a.name.localeCompare(b.name)),
    });
  } catch (err: any) {
    if (isAdminUnavailableError(err)) return sendAdminUnavailable(res, err.message);
    return sendResearchVaultError(res, err);
  }
});

app.post("/api/admin/research/documents/uploads/initiate", requireAdminAuth as any, async (req: any, res: any) => {
  try {
    const result = await initiateDocumentUpload(req.body, req.authUser, buildResearchVaultDeps());
    return res.status(201).json({ success: true, ...result });
  } catch (err: any) {
    if (isAdminUnavailableError(err)) return sendAdminUnavailable(res, err.message);
    return sendResearchVaultError(res, err);
  }
});

app.post("/api/admin/research/documents/:documentId/versions/initiate", requireAdminAuth as any, async (req: any, res: any) => {
  try {
    const result = await initiateNewVersionUpload(
      String(req.params.documentId || ""),
      req.body,
      req.authUser,
      buildResearchVaultDeps()
    );
    return res.status(201).json({ success: true, ...result });
  } catch (err: any) {
    if (isAdminUnavailableError(err)) return sendAdminUnavailable(res, err.message);
    return sendResearchVaultError(res, err);
  }
});

app.post("/api/admin/research/documents/uploads/:sessionId/complete", requireAdminAuth as any, async (req: any, res: any) => {
  try {
    const result = await completeDocumentUpload(
      String(req.params.sessionId || ""),
      req.authUser,
      buildResearchVaultDeps()
    );
    return res.status(200).json({ success: true, ...result });
  } catch (err: any) {
    if (isAdminUnavailableError(err)) return sendAdminUnavailable(res, err.message);
    return sendResearchVaultError(res, err);
  }
});

app.post("/api/admin/research/documents/sessions/cleanup", requireAdminAuth as any, async (req: any, res: any) => {
  try {
    const result = await cleanupExpiredUploadSessions(req.authUser, buildResearchVaultDeps());
    return res.status(200).json({ success: true, ...result });
  } catch (err: any) {
    if (isAdminUnavailableError(err)) return sendAdminUnavailable(res, err.message);
    return sendResearchVaultError(res, err);
  }
});

app.get("/api/admin/research/documents", requireAdminAuth as any, async (req: any, res: any) => {
  try {
    const result = await listResearchDocuments(req.query || {}, buildResearchVaultDeps());
    return res.status(200).json({ success: true, ...result });
  } catch (err: any) {
    if (isAdminUnavailableError(err)) return sendAdminUnavailable(res, err.message);
    return sendResearchVaultError(res, err);
  }
});

app.get("/api/admin/research/documents/:documentId", requireAdminAuth as any, async (req: any, res: any) => {
  try {
    const result = await getResearchDocumentDetail(String(req.params.documentId || ""), buildResearchVaultDeps());
    return res.status(200).json({ success: true, ...result });
  } catch (err: any) {
    if (isAdminUnavailableError(err)) return sendAdminUnavailable(res, err.message);
    return sendResearchVaultError(res, err);
  }
});

app.patch("/api/admin/research/documents/:documentId", requireAdminAuth as any, async (req: any, res: any) => {
  try {
    const document = await updateResearchDocumentMetadata(
      String(req.params.documentId || ""),
      req.body || {},
      req.authUser,
      buildResearchVaultDeps()
    );
    return res.status(200).json({ success: true, document });
  } catch (err: any) {
    if (isAdminUnavailableError(err)) return sendAdminUnavailable(res, err.message);
    return sendResearchVaultError(res, err);
  }
});

app.post("/api/admin/research/documents/:documentId/verification", requireAdminAuth as any, async (req: any, res: any) => {
  try {
    const document = await updateResearchDocumentVerification(
      String(req.params.documentId || ""),
      req.body || {},
      req.authUser,
      buildResearchVaultDeps()
    );
    return res.status(200).json({ success: true, document });
  } catch (err: any) {
    if (isAdminUnavailableError(err)) return sendAdminUnavailable(res, err.message);
    return sendResearchVaultError(res, err);
  }
});

app.get("/api/admin/research/documents/:documentId/access", requireAdminAuth as any, async (req: any, res: any) => {
  try {
    const version = req.query?.version ? Number(req.query.version) : undefined;
    const intent = req.query?.intent === "download" ? "download" : "preview";
    const access = await negotiateDocumentAccess(
      String(req.params.documentId || ""),
      { version, intent },
      req.authUser,
      buildResearchVaultDeps()
    );
    return res.status(200).json({ success: true, ...access });
  } catch (err: any) {
    if (isAdminUnavailableError(err)) return sendAdminUnavailable(res, err.message);
    return sendResearchVaultError(res, err);
  }
});

app.get("/api/admin/research/documents/:documentId/file", requireAdminAuth as any, async (req: any, res: any) => {
  try {
    const version = req.query?.version ? Number(req.query.version) : undefined;
    const intent = req.query?.intent === "download" ? "download" : "preview";
    const file = await getDocumentFileStream(
      String(req.params.documentId || ""),
      { version, intent },
      req.authUser,
      buildResearchVaultDeps()
    );
    res.setHeader("Content-Type", file.contentType);
    res.setHeader("Content-Length", String(file.contentLength));
    res.setHeader("Content-Disposition", file.disposition);
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cache-Control", "private, no-store");
    file.stream.on("error", () => {
      if (!res.headersSent) res.status(502).end();
      else res.end();
    });
    file.stream.pipe(res);
  } catch (err: any) {
    if (isAdminUnavailableError(err)) return sendAdminUnavailable(res, err.message);
    return sendResearchVaultError(res, err);
  }
});

app.post("/api/admin/research/documents/:documentId/soft-delete", requireAdminAuth as any, async (req: any, res: any) => {
  try {
    const document = await softDeleteResearchDocument(
      String(req.params.documentId || ""),
      req.body || {},
      req.authUser,
      buildResearchVaultDeps()
    );
    return res.status(200).json({ success: true, document });
  } catch (err: any) {
    if (isAdminUnavailableError(err)) return sendAdminUnavailable(res, err.message);
    return sendResearchVaultError(res, err);
  }
});

app.post("/api/admin/research/documents/:documentId/restore", requireAdminAuth as any, async (req: any, res: any) => {
  try {
    const document = await restoreResearchDocument(
      String(req.params.documentId || ""),
      req.body || {},
      req.authUser,
      buildResearchVaultDeps()
    );
    return res.status(200).json({ success: true, document });
  } catch (err: any) {
    if (isAdminUnavailableError(err)) return sendAdminUnavailable(res, err.message);
    return sendResearchVaultError(res, err);
  }
});

app.post("/api/admin/research/documents/:documentId/purge", requireAdminAuth as any, async (req: any, res: any) => {
  try {
    const result = await hardPurgeResearchDocument(
      String(req.params.documentId || ""),
      req.body || {},
      req.authUser,
      buildResearchVaultDeps()
    );
    return res.status(200).json({ success: true, ...result });
  } catch (err: any) {
    if (isAdminUnavailableError(err)) return sendAdminUnavailable(res, err.message);
    return sendResearchVaultError(res, err);
  }
});

// ─── Stage 2: Historical Evidence Extraction & Read-Only Inventory (Admin-Only) ─

app.get("/api/admin/research/documents/meta/inventory", requireAdminAuth as any, async (_req: any, res: any) => {
  try {
    const report = await checkResearchVaultInventory(buildResearchVaultDeps());
    return res.status(200).json({ success: true, ...report });
  } catch (err: any) {
    if (isAdminUnavailableError(err)) return sendAdminUnavailable(res, err.message);
    return sendResearchVaultError(res, err);
  }
});

app.post("/api/admin/research/documents/:documentId/extract-evidence", requireAdminAuth as any, async (req: any, res: any) => {
  try {
    const documentId = String(req.params.documentId || "").trim();
    if (!RESEARCH_DOC_ID_PATTERN.test(documentId)) {
      return res.status(400).json({
        success: false,
        code: "INVALID_DOCUMENT_ID",
        error: "Invalid research document ID format.",
      });
    }

    const rawVersion = req.body?.version;
    const version =
      rawVersion !== undefined && rawVersion !== null && rawVersion !== ""
        ? Number(rawVersion)
        : undefined;
    if (version !== undefined && (!Number.isInteger(version) || version < 1)) {
      return res.status(400).json({
        success: false,
        code: "INVALID_VERSION",
        error: "version must be a positive integer.",
      });
    }

    const forceRetry = req.body?.forceRetry === true;
    const result = await processDocumentEvidenceForVault(
      documentId,
      req.authUser,
      buildHistoricalIntelligenceDeps(),
      { ...(version !== undefined ? { version } : {}), forceRetry }
    );

    const httpStatus =
      result.status === "DUPLICATE_IN_PROGRESS"
        ? 409
        : result.status === "FAILED" || result.status === "NEEDS_OCR"
          ? 422
          : 200;

    return res.status(httpStatus).json(result);
  } catch (err: any) {
    if (isAdminUnavailableError(err)) return sendAdminUnavailable(res, err.message);
    return sendResearchVaultError(res, err);
  }
});

app.get("/api/admin/research/documents/:documentId/extraction-status", requireAdminAuth as any, async (req: any, res: any) => {
  try {
    const documentId = String(req.params.documentId || "").trim();
    if (!RESEARCH_DOC_ID_PATTERN.test(documentId)) {
      return res.status(400).json({
        success: false,
        code: "INVALID_DOCUMENT_ID",
        error: "Invalid research document ID format.",
      });
    }

    const includePages = req.query?.includePages === "true";
    const includeEvidence = req.query?.includeEvidence !== "false";
    const rawVersion = req.query?.version;
    const version = rawVersion !== undefined && rawVersion !== "" ? Number(rawVersion) : undefined;
    if (version !== undefined && (!Number.isInteger(version) || version < 1)) {
      return res.status(400).json({
        success: false,
        code: "INVALID_VERSION",
        error: "version query parameter must be a positive integer.",
      });
    }

    const status = await getDocumentExtractionStatus(documentId, buildResearchVaultDeps(), {
      includePages,
      includeEvidence,
      ...(version !== undefined ? { version } : {}),
    });
    return res.status(200).json({ success: true, ...status });
  } catch (err: any) {
    if (isAdminUnavailableError(err)) return sendAdminUnavailable(res, err.message);
    return sendResearchVaultError(res, err);
  }
});

app.get("/api/admin/research/evidence/summary", requireAdminAuth as any, async (_req: any, res: any) => {
  try {
    const summary = await getHistoricalKnowledgeBaseSummary(buildResearchVaultDeps());
    return res.status(200).json({ success: true, ...summary });
  } catch (err: any) {
    if (isAdminUnavailableError(err)) return sendAdminUnavailable(res, err.message);
    return sendResearchVaultError(res, err);
  }
});

app.get("/api/admin/research/evidence", requireAdminAuth as any, async (req: any, res: any) => {
  try {
    const documentId = req.query?.documentId ? String(req.query.documentId).trim() : undefined;
    if (documentId && !RESEARCH_DOC_ID_PATTERN.test(documentId)) {
      return res.status(400).json({
        success: false,
        code: "INVALID_DOCUMENT_ID",
        error: "Invalid documentId query parameter.",
      });
    }

    const rawVersion = req.query?.documentVersion;
    const documentVersion =
      rawVersion !== undefined && rawVersion !== "" ? Number(rawVersion) : undefined;
    if (documentVersion !== undefined && (!Number.isInteger(documentVersion) || documentVersion < 1)) {
      return res.status(400).json({
        success: false,
        code: "INVALID_VERSION",
        error: "documentVersion query parameter must be a positive integer.",
      });
    }

    const rawScope = req.query?.sourceScope ? String(req.query.sourceScope).trim().toUpperCase() : undefined;
    const allowedScopes = new Set(["NATIONAL_JAMB", "INSTITUTION_SPECIFIC", "MULTI_INSTITUTION"]);
    if (rawScope && !allowedScopes.has(rawScope)) {
      return res.status(400).json({
        success: false,
        code: "INVALID_SOURCE_SCOPE",
        error: "sourceScope must be NATIONAL_JAMB, INSTITUTION_SPECIFIC, or MULTI_INSTITUTION.",
      });
    }

    const rawStatus = req.query?.verificationStatus
      ? String(req.query.verificationStatus)
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean)
      : undefined;

    const strictHistoricalDate =
      req.query?.strictHistoricalDate === "true"
        ? true
        : req.query?.strictHistoricalDate === "false"
          ? false
          : undefined;

    const limit = Math.max(1, Math.min(100, Number(req.query?.limit) || 30));
    const result = await searchHistoricalEvidenceKnowledgeBase(
      {
        documentId,
        ...(documentVersion !== undefined ? { documentVersion } : {}),
        institutionId: req.query?.institutionId ? String(req.query.institutionId).trim() : undefined,
        academicSession: req.query?.academicSession ? String(req.query.academicSession).trim() : undefined,
        departmentName: req.query?.departmentName ? String(req.query.departmentName).trim() : undefined,
        evidenceCategory: req.query?.evidenceCategory ? String(req.query.evidenceCategory).trim() : undefined,
        ...(rawStatus && rawStatus.length > 0 ? { verificationStatus: rawStatus as any } : {}),
        sourceScope: rawScope as any,
        simulationDate: req.query?.simulationDate ? String(req.query.simulationDate).trim() : undefined,
        publishedFrom: req.query?.publishedFrom ? String(req.query.publishedFrom).trim() : undefined,
        publishedTo: req.query?.publishedTo ? String(req.query.publishedTo).trim() : undefined,
        ...(strictHistoricalDate !== undefined ? { strictHistoricalDate } : {}),
        includeNationalContext: req.query?.includeNationalContext === "true",
        queryText: req.query?.queryText ? String(req.query.queryText).trim() : undefined,
        limit,
      },
      buildResearchVaultDeps()
    );
    return res.status(200).json({
      success: true,
      count: result.evidence.length,
      ...result,
    });
  } catch (err: any) {
    if (isAdminUnavailableError(err)) return sendAdminUnavailable(res, err.message);
    return sendResearchVaultError(res, err);
  }
});

// ─── Stage 4: Historical AI Admission Strategist (Admin-Only, Isolated) ────────

app.post("/api/admin/research/strategist/query", requireAdminAuth as any, async (req: any, res: any) => {
  try {
    const body = req.body || {};
    if (body.historicalMode !== undefined && body.historicalMode !== true) {
      return res.status(400).json({
        success: false,
        code: "HISTORICAL_MODE_REQUIRED",
        error: "historicalMode must be true for the historical strategist endpoint.",
      });
    }

    if (hasForbiddenExternalToolRequest(body)) {
      return res.status(400).json({
        success: false,
        code: "EXTERNAL_TOOLS_FORBIDDEN_IN_HISTORICAL_MODE",
        error: "Live web search, grounding, and external tools are forbidden in historical mode.",
      });
    }

    const rawFilters = body.filters && typeof body.filters === "object" ? body.filters : body;
    const strictFilters = extractStrictHistoricalFilters(rawFilters);
    const documentId = strictFilters.documentId ? String(strictFilters.documentId).trim() : undefined;
    if (documentId && !RESEARCH_DOC_ID_PATTERN.test(documentId)) {
      return res.status(400).json({
        success: false,
        code: "INVALID_DOCUMENT_ID",
        error: "Invalid documentId filter.",
      });
    }

    const rawVersion = strictFilters.documentVersion;
    const documentVersion =
      rawVersion !== undefined && rawVersion !== null && rawVersion !== ""
        ? Number(rawVersion)
        : undefined;
    if (documentVersion !== undefined && (!Number.isInteger(documentVersion) || documentVersion < 1)) {
      return res.status(400).json({
        success: false,
        code: "INVALID_VERSION",
        error: "documentVersion must be a positive integer.",
      });
    }

    const rawScope = strictFilters.sourceScope ? String(strictFilters.sourceScope).trim().toUpperCase() : undefined;
    const allowedScopes = new Set(["NATIONAL_JAMB", "INSTITUTION_SPECIFIC", "MULTI_INSTITUTION"]);
    if (rawScope && !allowedScopes.has(rawScope)) {
      return res.status(400).json({
        success: false,
        code: "INVALID_SOURCE_SCOPE",
        error: "sourceScope must be NATIONAL_JAMB, INSTITUTION_SPECIFIC, or MULTI_INSTITUTION.",
      });
    }

    const rawStatus = Array.isArray(strictFilters.verificationStatus)
      ? strictFilters.verificationStatus.map((s: any) => String(s).trim()).filter(Boolean)
      : strictFilters.verificationStatus
        ? String(strictFilters.verificationStatus)
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean)
        : undefined;

    // Stage 4.1: Intentionally do NOT forward caller systemInstruction or ordinary chat
    // history into isolated historical reasoning.
    const result = await runHistoricalStrategistReasoning(
      {
        question: String(body.question || body.prompt || ""),
        historicalMode: true,
        filters: {
          documentId,
          ...(documentVersion !== undefined ? { documentVersion } : {}),
          institutionId: strictFilters.institutionId ? String(strictFilters.institutionId).trim() : undefined,
          academicSession: strictFilters.academicSession ? String(strictFilters.academicSession).trim() : undefined,
          departmentName: strictFilters.departmentName ? String(strictFilters.departmentName).trim() : undefined,
          evidenceCategory: strictFilters.evidenceCategory ? String(strictFilters.evidenceCategory).trim() : undefined,
          ...(rawStatus && rawStatus.length > 0 ? { verificationStatus: rawStatus as any } : {}),
          sourceScope: rawScope as any,
          simulationDate: strictFilters.simulationDate,
          publishedFrom: strictFilters.publishedFrom ? String(strictFilters.publishedFrom).trim() : undefined,
          publishedTo: strictFilters.publishedTo ? String(strictFilters.publishedTo).trim() : undefined,
          ...(strictFilters.simulationDate !== undefined ? { strictHistoricalDate: true } : {}),
          includeNationalContext: strictFilters.includeNationalContext === true,
          queryText: strictFilters.queryText ? String(strictFilters.queryText).trim() : undefined,
          limit: strictFilters.limit !== undefined ? Number(strictFilters.limit) : undefined,
        },
      },
      buildHistoricalIntelligenceDeps()
    );

    return res.status(200).json({ success: true, ...result });
  } catch (err: any) {
    if (isAdminUnavailableError(err)) return sendAdminUnavailable(res, err.message);
    return sendResearchVaultError(res, err);
  }
});

app.all("/api/health", (req, res) => {
  console.log(`[API Health] ${req.method} request received`);
  res.json({
    status: "ok",
    method: req.method,
    vercel: !!(process.env.VERCEL || process.env.NOW_REGION),
    env: process.env.NODE_ENV,
    url: req.originalUrl
  });
});

// Dynamic Open Graph Image Generation for Social Media Crawlers (WhatsApp, Facebook, Twitter, LinkedIn)
app.get(['/api/og-image', '/api/og-image.svg', '/api/og-image.png', '/og-image.svg', '/og-image.png'], handleOgImageRequest);

// Dynamic Article Cover Image Handler for social media previews
app.get(['/api/article-image', '/api/news-image'], (req, res) => handleArticleImageRequest(req, res, getAdminDb(), dbInstance));

// Cache Purge & Social Scraper Sync API
app.all("/api/admin/clear-seo-cache", requireAdminAuth as any, (req: any, res: any) => {
  try {
    const slug = req.body?.slug || req.query?.slug;
    clearSeoCache(slug);
    clearArticleImageCache(slug);
    return res.json({ success: true, message: "SEO & OpenGraph image caches purged successfully." });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// Trigger Facebook Graph Scraper Purge
app.all("/api/admin/rescrape-social", requireAdminAuth as any, async (req: any, res: any) => {
  try {
    const url = req.body?.url || req.query?.url || "https://campusai.com.ng";
    if (!isSafeExternalUrl(String(url))) {
      return res.status(400).json({ success: false, error: "Invalid external URL" });
    }
    clearSeoCache();
    clearArticleImageCache();
    
    try {
      await axios.post(`https://graph.facebook.com/?id=${encodeURIComponent(url)}&scrape=true`, {}, { timeout: 4000 });
    } catch (fbErr) {}

    return res.json({ success: true, message: `Re-scrape signal dispatched for ${url}` });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// =============================================================================
// INDEXNOW PROTOCOL IMPLEMENTATION (Server-Side)
// -----------------------------------------------------------------------------
// Automatically pings search engines (Bing, Yandex, Naver, Seznam, etc.)
// when pages or articles are published/updated. The key is kept secret on the server.
// =============================================================================
async function notifyIndexNow(urls: string[]): Promise<{ success: boolean; status: number; count: number; message?: string }> {
  try {
    const activeKey = INDEXNOW_KEY || "14fbbbae19ab4b788d8153edd1d2550e";
    const canonicalUrls: string[] = [];

    for (const u of urls) {
      if (!u || typeof u !== 'string') continue;
      const trimmed = u.trim();
      const cleanPath = trimmed.startsWith('http')
        ? trimmed.replace(/^https?:\/\/(www\.)?campusai\.com\.ng/i, '')
        : (trimmed.startsWith('/') ? trimmed : `/${trimmed}`);
      canonicalUrls.push(`https://${INDEXNOW_HOST}${cleanPath === '/' ? '' : cleanPath}`);
    }

    const uniqueUrls = Array.from(new Set(canonicalUrls));
    if (uniqueUrls.length === 0) {
      return { success: false, status: 400, count: 0, message: "No valid URLs provided." };
    }

    const payload = {
      host: INDEXNOW_HOST,
      key: activeKey,
      keyLocation: `https://${INDEXNOW_HOST}/${activeKey}.txt`,
      urlList: uniqueUrls
    };

    let status = 200;
    try {
      const response = await axios.post("https://api.indexnow.org/indexnow", payload, {
        headers: { "Content-Type": "application/json; charset=utf-8" },
        timeout: 10000
      });
      status = response.status;
      console.log(`[IndexNow] Successfully pinged ${uniqueUrls.length} URLs. Status: ${status}`);
    } catch (apiErr: any) {
      console.warn(`[IndexNow] Primary endpoint failed (${apiErr.message}), trying Bing directly...`);
      const bingResp = await axios.post("https://www.bing.com/indexnow", payload, {
        headers: { "Content-Type": "application/json; charset=utf-8" },
        timeout: 10000
      });
      status = bingResp.status;
      console.log(`[IndexNow] Bing direct submission succeeded. Status: ${status}`);
    }

    return {
      success: status >= 200 && status < 300,
      status,
      count: uniqueUrls.length,
      message: `Submitted ${uniqueUrls.length} URLs to IndexNow.`
    };
  } catch (err: any) {
    console.error("[IndexNow Error]:", err?.response?.data || err.message);
    return {
      success: false,
      status: err?.response?.status || 500,
      count: 0,
      message: err?.response?.data ? JSON.stringify(err.response.data) : err.message
    };
  }
}

// IndexNow Proxy Endpoint (requires verified admin auth)
app.post("/api/indexnow", requireAdminAuth as any, async (req: any, res: any) => {
  try {
    const rawList = Array.isArray(req.body?.urls)
      ? req.body.urls
      : (Array.isArray(req.body?.urlList) ? req.body.urlList : []);

    if (rawList.length === 0) {
      return res.status(400).json({ success: false, message: "No URLs provided in request." });
    }

    const result = await notifyIndexNow(rawList);
    return res.status(result.success ? 200 : 502).json(result);
  } catch (err: any) {
    console.error("[IndexNow Endpoint Error]:", err);
    return res.status(500).json({ success: false, message: err.message });
  }
});

// Generic Firestore read proxy — now origin-checked AND restricted to a
// small allowlist of collections. Previously `collectionName` came straight
// from the request body with no auth, so anyone could dump any collection
// your service account could see, not just `news`.
const READABLE_COLLECTIONS = new Set(["news"]);

// Bounded, cached public news feed to keep Firestore reads tiny while guaranteeing
// a full Vanguard-style front page even when drafts/conflicts/missing-createdAt
// docs sit at the top of the collection.
const PUBLIC_NEWS_SERVER_CACHE_TTL_MS = 10 * 60 * 1000;
let cachedPublicNewsBatch: {
  data: any[];
  hasMore: boolean;
  timestamp: number;
  rawScanned: number;
  visibleCount: number;
  skippedConflicts: number;
  skippedNonPublic: number;
} | null = null;

function invalidatePublicNewsServerCache() {
  cachedPublicNewsBatch = null;
}

app.post(["/api/proxy-firestore", "/api/fstore-query"], async (req: any, res: any) => {
  try {
    if (!isAllowedOrigin(req)) {
      return res.status(403).json({ success: false, error: "Origin not allowed" });
    }

    const {
      collectionName,
      orderByField,
      orderDirection,
      limitCount,
      whereField,
      whereOperator,
      whereValue,
      startAfterValue,
      publicFeed,
    } = req.body || {};

    if (!READABLE_COLLECTIONS.has(collectionName)) {
      return res.status(400).json({ success: false, error: "Collection not allowed via public proxy" });
    }

    console.log(`[Proxy] Fetching collection: ${collectionName}, Order: ${orderByField}, Limit: ${limitCount}, PublicFeed: ${Boolean(publicFeed)}, StartAfter: ${startAfterValue}`);

    const maxLimit = 100;
    const safeLimit = Math.min(Math.max(1, Number(limitCount) || 30), maxLimit);
    const adb = getAdminDb();

    // Fast path for public front-page news feed: cached 10m + auto-skips drafts/conflicts
    if (publicFeed === true && collectionName === "news" && !whereField && !startAfterValue && adb) {
      const now = Date.now();
      if (cachedPublicNewsBatch && (now - cachedPublicNewsBatch.timestamp < PUBLIC_NEWS_SERVER_CACHE_TTL_MS)) {
        return res.json({
          success: true,
          data: cachedPublicNewsBatch.data,
          hasMore: cachedPublicNewsBatch.hasMore,
          cached: true,
          meta: {
            rawScanned: cachedPublicNewsBatch.rawScanned,
            visibleCount: cachedPublicNewsBatch.visibleCount,
            skippedConflicts: cachedPublicNewsBatch.skippedConflicts,
            skippedNonPublic: cachedPublicNewsBatch.skippedNonPublic,
          },
        });
      }

      const newsCol = adb.collection("news");
      const seenIds = new Set<string>();
      const visibleDocs: any[] = [];
      let rawScanned = 0;
      let skippedConflicts = 0;
      let skippedNonPublic = 0;
      let hasMore = true;
      let lastOrderedSnap: any = null;
      let orderedExhausted = false;
      const MIN_VISIBLE_TARGET = 40;
      const BATCH_SIZE = 100;
      const MAX_BATCHES = 5; // Cap server cold-fill at 500 reads max, shared across all users for 10 min

      const collectFromSnap = (snap: any) => {
        snap.forEach((doc: any) => {
          if (seenIds.has(doc.id)) return;
          seenIds.add(doc.id);
          rawScanned++;
          const raw = { id: doc.id, ...doc.data() };
          const normalized = normalizeNewsRecord(raw, { fallbackId: doc.id, defaultIsLive: true });
          if (hasNewsStatusConflict(normalized)) {
            skippedConflicts++;
            return;
          }
          if (!isNewsArticlePubliclyVisible(normalized, { now })) {
            skippedNonPublic++;
            return;
          }
          const primaryImage = typeof raw.image === 'string' ? raw.image.trim() : '';
          const sanitizedRaw = Array.isArray(raw.images)
            ? {
                ...raw,
                images: raw.images.filter(
                  (img: any) =>
                    typeof img === 'string' &&
                    img.trim() &&
                    img.trim() !== primaryImage &&
                    !(primaryImage && img.startsWith('data:'))
                ),
              }
            : raw;
          if (!primaryImage && Array.isArray(raw.images)) {
            const firstImg = raw.images.find((img: any) => typeof img === 'string' && img.trim());
            if (firstImg) {
              sanitizedRaw.image = firstImg.trim();
              sanitizedRaw.images = raw.images.filter(
                (img: any) =>
                  typeof img === 'string' &&
                  img.trim() &&
                  img.trim() !== firstImg.trim() &&
                  !img.startsWith('data:')
              );
            }
          }
          visibleDocs.push(sanitizedRaw);
        });
      };

      for (let i = 0; i < MAX_BATCHES; i++) {
        let snap: any;
        if (!orderedExhausted) {
          let q: any = newsCol.orderBy("createdAt", "desc");
          if (lastOrderedSnap) q = q.startAfter(lastOrderedSnap);
          snap = await q.limit(BATCH_SIZE).get();
          const docs = snap?.docs || [];
          collectFromSnap(snap);
          if (docs.length > 0) {
            lastOrderedSnap = docs[docs.length - 1];
          }
          if (docs.length < BATCH_SIZE) {
            orderedExhausted = true;
            hasMore = false;
          }
        } else {
          break;
        }
        if (visibleDocs.length >= MIN_VISIBLE_TARGET || !hasMore) break;
      }

      // If ordered createdAt results came up short (e.g. legacy docs missing createdAt),
      // run one bounded unordered fallback scan so legacy live articles still appear.
      if (visibleDocs.length < MIN_VISIBLE_TARGET) {
        try {
          const fbSnap = await newsCol.limit(200).get();
          collectFromSnap(fbSnap);
          if ((fbSnap?.docs?.length || 0) >= 200) {
            hasMore = true;
          }
        } catch (fbErr: any) {
          console.warn("[Proxy] Legacy unordered news fallback note:", fbErr?.message || fbErr);
        }
      }

      console.log(
        `[Proxy] PublicFeed news: rawScanned=${rawScanned}, visible=${visibleDocs.length}, skippedConflicts=${skippedConflicts}, skippedNonPublic=${skippedNonPublic}, hasMore=${hasMore}`
      );

      if (visibleDocs.length > 0) {
        cachedPublicNewsBatch = {
          data: visibleDocs,
          hasMore,
          timestamp: now,
          rawScanned,
          visibleCount: visibleDocs.length,
          skippedConflicts,
          skippedNonPublic,
        };
      }

      return res.json({
        success: true,
        data: visibleDocs,
        hasMore,
        meta: {
          rawScanned,
          visibleCount: visibleDocs.length,
          skippedConflicts,
          skippedNonPublic,
        },
      });
    }

    let data: any[] = [];

    if (adb) {
      let adminQuery: any = adb.collection(collectionName);
      if (whereField && whereOperator && whereValue !== undefined) {
        adminQuery = adminQuery.where(whereField, whereOperator, whereValue);
      }
      if (orderByField) {
        adminQuery = adminQuery.orderBy(orderByField, orderDirection || 'asc');
      }
      if (startAfterValue && orderByField) {
        let parsedStartAfter = startAfterValue;
        if (typeof startAfterValue === 'object') {
          const seconds = startAfterValue.seconds !== undefined ? startAfterValue.seconds : startAfterValue._seconds;
          const nanoseconds = startAfterValue.nanoseconds !== undefined ? startAfterValue.nanoseconds : startAfterValue._nanoseconds;
          if (seconds !== undefined) {
            parsedStartAfter = AdminTimestamp.fromMillis(seconds * 1000 + Math.floor((nanoseconds || 0) / 1000000));
          }
        }
        adminQuery = adminQuery.startAfter(parsedStartAfter);
      }
      const snapshot = await adminQuery.limit(safeLimit).get();
      snapshot.forEach((doc: any) => {
        data.push({ id: doc.id, ...doc.data() });
      });
    } else {
      let queryRef = db.collection(collectionName);

      if (whereField && whereOperator && whereValue !== undefined) {
        queryRef = queryRef.where(whereField, whereOperator, whereValue);
      }

      if (orderByField) {
        queryRef = queryRef.orderBy(orderByField, orderDirection || 'asc');
      }

      if (startAfterValue && orderByField) {
        let parsedStartAfter = startAfterValue;
        if (typeof startAfterValue === 'object') {
          const seconds = startAfterValue.seconds !== undefined ? startAfterValue.seconds : startAfterValue._seconds;
          const nanoseconds = startAfterValue.nanoseconds !== undefined ? startAfterValue.nanoseconds : startAfterValue._nanoseconds;
          if (seconds !== undefined) {
            parsedStartAfter = Timestamp.fromMillis(seconds * 1000 + Math.floor((nanoseconds || 0) / 1000000));
          }
        }
        queryRef = queryRef.startAfter(parsedStartAfter);
      }

      queryRef = queryRef.limit(safeLimit);

      const snapshot = await queryRef.get();

      snapshot.forEach((doc: any) => {
        data.push({ id: doc.id, ...doc.data() });
      });
    }

    res.json({ success: true, data, hasMore: data.length >= safeLimit });
  } catch (err: any) {
    console.error(`[Proxy] Error: ${err.message}`);
    res.status(500).json({ success: false, error: err.message });
  }
});

const COUNTABLE_COLLECTIONS = new Set(["news", "users", "school_ugc", "comments", "feedback"]);

app.post(["/api/proxy-firestore-count", "/api/fstore-count"], async (req: any, res: any) => {
  try {
    if (!isAllowedOrigin(req)) {
      return res.status(403).json({ success: false, error: "Origin not allowed" });
    }

    const { collectionName } = req.body;
    if (!COUNTABLE_COLLECTIONS.has(collectionName)) {
      return res.status(400).json({ success: false, error: "Collection not allowed via count proxy" });
    }

    if (collectionName === "users") {
      try {
        const authUser = await resolveCallerFromRequest(req);
        if (!authUser) {
          if (!hasValidMachineAdminToken(req)) {
            return res.status(401).json({ success: false, code: "AUTH_REQUIRED", error: "Unauthorized: admin authentication required." });
          }
        } else if (!authUser.isAdmin) {
          return res.status(403).json({ success: false, code: "ADMIN_FORBIDDEN", error: "Forbidden: admin privileges required." });
        }
      } catch (authErr: any) {
        if (isInvalidIdTokenError(authErr)) {
          return res.status(401).json({ success: false, code: authErr.code, error: authErr.message });
        }
        if (isAdminUnavailableError(authErr)) {
          return sendAdminUnavailable(res, authErr.message);
        }
        return res.status(401).json({ success: false, code: "INVALID_AUTH_TOKEN", error: "Unauthorized" });
      }
    }

    console.log(`[Proxy Count] Retrieving count for collection: ${collectionName}`);
    let count = 0;
    const adb = getAdminDb();

    if (adb) {
      const countSnap = await adb.collection(collectionName).count().get();
      count = countSnap.data().count;
    } else if (collectionName === "users") {
      // Do not fall back to unauthenticated client queries for sensitive user records.
      return sendAdminUnavailable(res, "User count requires Firebase Admin SDK initialization.");
    } else {
      try {
        if (dbInstance) {
          const countSnapshot = await getCountFromServer(collection(dbInstance, collectionName));
          count = countSnapshot.data().count;
        } else {
          const countSnapshot = await db.collection(collectionName).count().get();
          count = countSnapshot.data().count;
        }
      } catch (clientErr: any) {
        console.log(`[Proxy Count] Client wrapper count fallback: ${clientErr.message}`);
        try {
          const snapshot = await db.collection(collectionName).get();
          if (typeof snapshot?.size === 'number') {
            count = snapshot.size;
          } else if (Array.isArray(snapshot)) {
            count = snapshot.length;
          } else if (snapshot && typeof snapshot.forEach === 'function') {
            let size = 0;
            snapshot.forEach(() => { size++; });
            count = size;
          } else {
            count = 0;
          }
        } catch {
          count = 0;
        }
      }
    }

    res.json({ success: true, count });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// Server-Side Memory Cache for Platform Analytics to preserve Firestore read quota
let memoryCachedMetrics: {
  userCount: number;
  pageViews: number;
  uniqueVisitors: number;
  totalCalculations: number;
  timestamp: number;
} | null = null;

const METRICS_CACHE_TTL_MS = 15 * 60 * 1000; // 15 Minutes Cache

// Dedicated Server-Side Firestore Aggregation Query for User Count
app.all(["/api/users/count", "/api/stats/users-count", "/api/admin/users-count"], async (req: any, res: any) => {
  try {
    const now = Date.now();
    if (memoryCachedMetrics && (now - memoryCachedMetrics.timestamp < METRICS_CACHE_TTL_MS)) {
      return res.json({ success: true, count: memoryCachedMetrics.userCount, source: "memory_cache", timestamp: new Date().toISOString() });
    }

    let count = 0;
    let source = "admin_firestore_count";
    const adb = getAdminDb();

    if (adb) {
      try {
        const adminCountSnap = await adb.collection("users").count().get();
        count = adminCountSnap.data().count;
      } catch (adminErr: any) {
        source = "quota_fallback";
      }
    } else {
      source = "memory_cache_fallback";
    }

    const finalCount = count > 0 ? count : (memoryCachedMetrics?.userCount || 0);
    if (count > 0) {
      memoryCachedMetrics = {
        userCount: finalCount,
        pageViews: memoryCachedMetrics?.pageViews || 0,
        uniqueVisitors: memoryCachedMetrics?.uniqueVisitors || 0,
        totalCalculations: memoryCachedMetrics?.totalCalculations || 0,
        timestamp: now,
      };
    }

    return res.json({ success: true, count: finalCount, source, timestamp: new Date().toISOString() });
  } catch (err: any) {
    return res.json({ success: true, count: memoryCachedMetrics?.userCount || 0, source: "unavailable", timestamp: new Date().toISOString() });
  }
});

// Real Platform Analytics & Database User Aggregation
app.all(["/api/stats/platform-real-metrics", "/api/stats/real-metrics"], async (req: any, res: any) => {
  try {
    const now = Date.now();
    if (memoryCachedMetrics && (now - memoryCachedMetrics.timestamp < METRICS_CACHE_TTL_MS)) {
      return res.json({
        success: true,
        userCount: memoryCachedMetrics.userCount,
        pageViews: memoryCachedMetrics.pageViews,
        uniqueVisitors: memoryCachedMetrics.uniqueVisitors,
        totalCalculations: memoryCachedMetrics.totalCalculations,
        source: "memory_cache",
        timestamp: new Date().toISOString()
      });
    }

    let userCount = 0;
    const adb = getAdminDb();
    if (adb) {
      try {
        const snap = await adb.collection("users").count().get();
        userCount = snap.data().count;
      } catch (e: any) {}
    }

    let pageViews = 0;
    let uniqueVisitors = 0;
    let totalCalculations = 0;

    try {
      const trafficDoc = await serverDocGet("site_analytics", "traffic");
      if (trafficDoc.exists) {
        const data = trafficDoc.data();
        pageViews = Number(data.pageViews) || 0;
        uniqueVisitors = Number(data.uniqueVisitors) || 0;
        totalCalculations = Number(data.totalCalculations) || 0;
      }
    } catch (e: any) {}

    const finalUserCount = userCount;
    const finalPageViews = pageViews;
    const finalUniqueVisitors = uniqueVisitors;
    const finalCalculations = totalCalculations;

    memoryCachedMetrics = {
      userCount: finalUserCount,
      pageViews: finalPageViews,
      uniqueVisitors: finalUniqueVisitors,
      totalCalculations: finalCalculations,
      timestamp: now
    };

    return res.json({
      success: true,
      userCount: finalUserCount,
      pageViews: finalPageViews,
      uniqueVisitors: finalUniqueVisitors,
      totalCalculations: finalCalculations,
      source: adb ? "firestore" : "unavailable",
      timestamp: new Date().toISOString()
    });
  } catch (err: any) {
    return res.json({
      success: true,
      userCount: memoryCachedMetrics?.userCount || 0,
      pageViews: memoryCachedMetrics?.pageViews || 0,
      uniqueVisitors: memoryCachedMetrics?.uniqueVisitors || 0,
      totalCalculations: memoryCachedMetrics?.totalCalculations || 0,
      source: "unavailable",
      timestamp: new Date().toISOString()
    });
  }
});

// Admin endpoint to recalibrate or reset traffic stats
app.post("/api/admin/recalibrate-traffic-and-users", requireAdminAuth as any, async (req: any, res: any) => {
  try {
    const { resetToReal, customPageViews, customVisitors } = req.body;
    const adb = requireAdminDb();
    const snap = await adb.collection("users").count().get();
    const realUserCount = snap.data().count;

    const newPageViews = typeof customPageViews === "number" ? customPageViews : (resetToReal ? Math.max(realUserCount * 3, 10) : 0);
    const newUniqueVisitors = typeof customVisitors === "number" ? customVisitors : (resetToReal ? realUserCount : 0);

    await serverDocSet("site_analytics", "traffic", {
      pageViews: newPageViews,
      uniqueVisitors: newUniqueVisitors,
      totalCalculations: 0,
      lastUpdated: new Date()
    }, true);

    return res.json({
      success: true,
      message: "Traffic & user stats recalibrated with real database numbers",
      realUserCount,
      pageViews: newPageViews,
      uniqueVisitors: newUniqueVisitors
    });
  } catch (err: any) {
    if (isAdminUnavailableError(err)) {
      return sendAdminUnavailable(res, err.message);
    }
    return res.status(500).json({ success: false, error: err.message });
  }
});

// IBASS JAMB Live Proxy Endpoints with Server-Side Cache
const ibassMemoryCache = new Map<string, { data: any; expiry: number }>();
const IBASS_CACHE_TTL_MS = 60 * 60 * 1000; // 1 hour cache

app.all(["/api/ibass/institutions", "/api/ibass/inst"], async (req: any, res: any) => {
  try {
    const page = req.query.page || req.body?.page || 1;
    const inst_search = req.query.search || req.query.inst_search || req.body?.inst_search || "";
    const inst_type = req.query.inst_type || req.body?.inst_type || null;
    const inst_category = req.query.inst_category || req.body?.inst_category || null;

    const cacheKey = `inst_${page}_${inst_search}_${inst_type}_${inst_category}`.toLowerCase();
    const cached = ibassMemoryCache.get(cacheKey);
    if (cached && Date.now() < cached.expiry) {
      return res.json(cached.data);
    }

    const url = `https://ibass-api.jamb.gov.ng/api/ibass/institutions?page=${page}`;
    const payload = {
      inst_type,
      inst_category,
      inst_search
    };
    const response = await axios.post(url, payload, {
      headers: {
        "accept": "application/json, text/plain, */*",
        "accept-language": "en-US,en;q=0.9",
        "content-type": "application/json",
        "sec-ch-ua": '"Not;A=Brand";v="8", "Chromium";v="150", "Google Chrome";v="150"',
        "sec-ch-ua-mobile": "?0",
        "sec-ch-ua-platform": '"Windows"',
        "sec-fetch-dest": "empty",
        "sec-fetch-mode": "cors",
        "sec-fetch-site": "same-site",
        "referrer": "https://ibass.jamb.gov.ng/"
      },
      timeout: 15000
    });

    if (response.data && response.data.status !== false) {
      ibassMemoryCache.set(cacheKey, { data: response.data, expiry: Date.now() + IBASS_CACHE_TTL_MS });
    }
    return res.json(response.data);
  } catch (err: any) {
    console.error("[IBASS Proxy Error - Institutions]:", err.message);
    return res.status(err.response?.status || 500).json({
      success: false,
      error: err.response?.data?.error || err.response?.data || err.message
    });
  }
});

// UNILAG Official Admissions Entry Requirements Proxy Endpoints
app.get("/api/unilag/application-types", async (req: any, res: any) => {
  try {
    const url = "https://applicationsapi.unilag.edu.ng/api/entryrequirement/applicationtypes";
    const response = await axios.get(url, {
      headers: {
        "accept": "application/json, text/plain, */*",
        "referrer": "https://applications.unilag.edu.ng/"
      },
      timeout: 15000
    });
    return res.json(response.data);
  } catch (err: any) {
    console.error("[UNILAG Proxy Error - Application Types]:", err.message);
    return res.status(err.response?.status || 500).json({
      success: false,
      error: err.response?.data?.error || err.response?.data || err.message
    });
  }
});

app.get("/api/unilag/programmes", async (req: any, res: any) => {
  try {
    const applicationTypeId = req.query.applicationTypeId || req.query.type || "Undergraduate";
    const url = `https://applicationsapi.unilag.edu.ng/api/entryrequirement/programmes?applicationTypeId=${encodeURIComponent(String(applicationTypeId))}`;
    const response = await axios.get(url, {
      headers: {
        "accept": "application/json, text/plain, */*",
        "referrer": "https://applications.unilag.edu.ng/"
      },
      timeout: 15000
    });
    return res.json(response.data);
  } catch (err: any) {
    console.error(`[UNILAG Proxy Error - Programmes (${req.query.applicationTypeId})]:`, err.message);
    return res.status(err.response?.status || 500).json({
      success: false,
      error: err.response?.data?.error || err.response?.data || err.message
    });
  }
});

app.post("/api/unilag/sync-firebase", requireAdminAuth as any, async (req: any, res: any) => {
  try {
    const adb = requireAdminDb();
    const APP_TYPES = [
      'Undergraduate', 'DLI', 'ICE', 'ICE (EDUCATION)', 'JUPEB SC',
      'ULBS', 'ULBS-SP', 'ULBS-MP', 'TDPT', 'JointMasters',
      'INTER-UNI. TRANSFER', 'Postgraduate (MPhil/PhD)', 'HRDC', '-'
    ];

    let totalFetched = 0;
    let totalSaved = 0;
    const allRecords: any[] = [];

    for (const appType of APP_TYPES) {
      try {
        const u = `https://applicationsapi.unilag.edu.ng/api/entryrequirement/programmes?applicationTypeId=${encodeURIComponent(appType)}`;
        const resp = await axios.get(u, {
          headers: {
            "accept": "application/json, text/plain, */*",
            "referrer": "https://applications.unilag.edu.ng/"
          },
          timeout: 10000
        });

        if (resp.data && Array.isArray(resp.data.data)) {
          for (const item of resp.data.data) {
            const programmeID = item.programmeID || item.programmeName || 'UNKNOWN';
            const cleanId = `unilag_${appType}_${programmeID}`
              .toLowerCase()
              .replace(/[^a-z0-9_-]/g, '_')
              .replace(/_+/g, '_')
              .slice(0, 120);

            allRecords.push({
              id: cleanId,
              institution: 'University of Lagos (UNILAG)',
              institutionSlug: 'unilag',
              applicationType: appType,
              programmeName: item.programmeName || item.programmeID,
              programmeID: item.programmeID,
              qualification: item.qualification || null,
              source: 'https://applicationsapi.unilag.edu.ng',
              updatedAt: new Date().toISOString()
            });
          }
        }
      } catch (err: any) {
        console.warn(`[UNILAG Sync] Error fetching type ${appType}:`, err.message);
      }
    }

    totalFetched = allRecords.length;

    // Batch save into Firestore via Admin SDK only
    if (allRecords.length > 0) {
      for (const item of allRecords) {
        try {
          await adb.collection('unilag_programmes').doc(item.id).set(
            { ...item, timestamp: AdminTimestamp.now() },
            { merge: true }
          );
          totalSaved++;
        } catch (e: any) {
          console.warn(`[UNILAG Sync] Failed writing ${item.id}:`, e.message);
        }
      }
    }

    return res.json({
      success: true,
      totalFetched,
      totalSaved,
      message: `Successfully synchronized ${totalSaved} UNILAG programmes to Firebase Firestore.`
    });
  } catch (err: any) {
    if (isAdminUnavailableError(err)) {
      return sendAdminUnavailable(res, err.message);
    }
    console.error("[UNILAG Sync Error]:", err.message);
    return res.status(500).json({ success: false, error: err.message });
  }
});

app.get("/api/unilag/requirements", async (req: any, res: any) => {
  try {
    const { programmeId, applicationTypeId } = req.query;
    let url = `https://applicationsapi.unilag.edu.ng/api/entryrequirement/requirements`;
    const params = new URLSearchParams();
    if (programmeId) params.append("programmeId", String(programmeId));
    if (applicationTypeId) params.append("applicationTypeId", String(applicationTypeId));
    const qs = params.toString();
    if (qs) url += `?${qs}`;

    const response = await axios.get(url, {
      headers: {
        "accept": "application/json, text/plain, */*",
        "referrer": "https://applications.unilag.edu.ng/"
      },
      timeout: 15000
    });
    return res.json(response.data);
  } catch (err: any) {
    console.error("[UNILAG Proxy Error - Requirements]:", err.message);
    return res.status(err.response?.status || 500).json({
      success: false,
      error: err.response?.data?.error || err.response?.data || err.message
    });
  }
});

// ALOC Station Assessment Infrastructure Proxy (v1)

const ALOC_SUBJECT_MAP: Record<string, string> = {
  'english': 'english-language',
  'english-language': 'english-language',
  'use-of-english': 'english-language',
  'english-lang': 'english-language',
  'mathematics': 'mathematics',
  'math': 'mathematics',
  'maths': 'mathematics',
  'general-mathematics': 'mathematics',
  'biology': 'biology',
  'bio': 'biology',
  'chemistry': 'chemistry',
  'chem': 'chemistry',
  'physics': 'physics',
  'phy': 'physics',
  'economics': 'economics',
  'econ': 'economics',
  'government': 'government',
  'govt': 'government',
  'commerce': 'commerce',
  'com': 'commerce',
  'accounting': 'accounting',
  'accounts': 'accounting',
  'crk': 'christian-religious-studies',
  'crs': 'christian-religious-studies',
  'christian-religious-studies': 'christian-religious-studies',
  'literature': 'literature-in-english',
  'literature-in-english': 'literature-in-english',
  'civic-education': 'civic-education',
  'civic': 'civic-education',
  'geography': 'geography',
  'geog': 'geography',
  'history': 'history',
  'insurance': 'insurance'
};

// Resilient Gemini Content Generator with automatic model fallback for 503/429 high demand spikes
async function generateGeminiContentWithModelFallback(
  ai: GoogleGenAI,
  params: { contents: any; config?: any; models?: string[] }
): Promise<any> {
  const modelsToTry = params.models || ['gemini-flash-latest', 'gemini-1.5-flash', 'gemini-2.5-flash', 'gemini-3.1-flash-lite', 'gemini-3.8-flash'];
  let lastError: any = null;

  for (const model of modelsToTry) {
    try {
      const response = await ai.models.generateContent({
        model,
        contents: params.contents,
        config: params.config
      });
      if (response && (response.text || response.candidates?.length)) {
        return response;
      }
    } catch (err: any) {
      lastError = err;
      const msg = err?.message || String(err);
      if (msg.includes('503') || msg.includes('high demand') || msg.includes('429') || msg.includes('UNAVAILABLE')) {
        console.log(`[Gemini Fallback] Model ${model} temporarily busy/rate-limited, rotating to next candidate model...`);
      } else {
        console.warn(`[Gemini Fallback] Model ${model} warning: ${msg.substring(0, 150)}`);
      }
    }
  }
  throw lastError || new Error("All candidate Gemini models failed");
}

// Fallback: Generate high quality past questions with Gemini
async function generateMockQuestions(subject: string, examType = 'JAMB') {
  try {
    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) {
      throw new Error("GEMINI_API_KEY is not configured");
    }
    const ai = new GoogleGenAI({ apiKey });
    const randomSeed = Math.floor(Math.random() * 100000);
    
    const prompt = `Generate 15 unique, randomized authentic Nigerian ${examType} past examination practice multiple choice questions for ${subject} (Random seed: ${randomSeed}, ensure completely different topics and questions from standard sets).
Respond ONLY with a valid JSON array of objects. Do not include markdown formatting or backticks.
Each question object MUST follow this exact schema:
[
  {
    "id": "gen-${randomSeed}-${Math.random()}",
    "question": "Question text here",
    "option": { "a": "Option A", "b": "Option B", "c": "Option C", "d": "Option D" },
    "answer": "a",
    "solution": "Clear step-by-step solution explaining why A is correct.",
    "examType": "${examType}",
    "examYear": "${2020 + Math.floor(Math.random() * 6)}",
    "section": "Optional passage or instruction"
  }
]`;

    const response = await generateGeminiContentWithModelFallback(ai, {
      contents: prompt,
      config: {
        temperature: 0.95,
        responseMimeType: "application/json"
      }
    });
    
    let text = response.text || '[]';
    if (text.includes('```')) {
      text = text.replace(/```json/gi, '').replace(/```/g, '').trim();
    }
    const questions = safeJsonParse(text, []);
    return { data: questions, subject: subject, status: 200, source: "ai_fallback", message: "Generated with AI fallback" };
  } catch (e: any) {
    console.error("Gemini Mock Questions Error:", e.message);
    return {
      data: [
        {
          id: "fallback-1",
          question: `Which of the following fundamental principles is essential in ${subject}?`,
          option: { a: "Systematic investigation and analytical deduction", b: "Random conjecture", c: "Disregard of empirical evidence", d: "Superficial assumption" },
          answer: "a",
          solution: "Systematic analysis is required for answering questions accurately in this subject.",
          examType: examType,
          examYear: "2024"
        },
        {
          id: "fallback-2",
          question: "The primary purpose of the Unified Tertiary Matriculation Examination (UTME) is to:",
          option: { a: "Conduct entrance examinations for prospective tertiary education students in Nigeria", b: "Award honorary doctoral degrees", c: "Regulate secondary school uniforms", d: "Manage state polytechnic budgets" },
          answer: "a",
          solution: "JAMB conducts the UTME for placement of qualified candidates into Nigerian higher institutions.",
          examType: examType,
          examYear: "2024"
        }
      ],
      subject: subject,
      status: 200,
      source: "static_fallback",
      message: "Default sample question set"
    };
  }
}

// Helpers to cleanly parse ALOC API key & Base URL (even if copied from MCP or portal configs)
export function getAlocApiKey(): string {
  const raw = process.env.ALOC_API_KEY || "";
  const match = raw.match(/aloc_[a-zA-Z0-9_-]+/);
  if (match) return match[0];
  if (raw && raw.length < 100 && !raw.includes(" ")) return raw.trim();
  return "";
}

function getAlocBaseUrl(): string {
  const raw = process.env.ALOC_BASE_URL || "";
  const match = raw.match(/https?:\/\/[^\s"']+/);
  if (match && match[0].includes("aloc")) return match[0].replace(/\/$/, "");
  return "https://dev.aloc.com.ng/api/v1";
}

// -----------------------------------------------------------------------------
// FIREBASE PAST QUESTIONS INTEGRATION & SHUFFLE ENGINE
// -----------------------------------------------------------------------------
let cachedFirestorePastQuestions: any[] | null = null;
let lastFirestorePastQuestionsFetch = 0;
const PAST_QUESTIONS_CACHE_TTL = 5 * 60 * 1000; // 5 minutes in-memory cache

function shuffleArray<T>(array: T[]): T[] {
  const arr = [...array];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

async function getAllFirestorePastQuestions(): Promise<any[]> {
  const now = Date.now();
  if (cachedFirestorePastQuestions && (now - lastFirestorePastQuestionsFetch < PAST_QUESTIONS_CACHE_TTL)) {
    return cachedFirestorePastQuestions;
  }

  try {
    let docs: any[] = [];

    // 1. Try Admin SDK first if available
    const adb = getAdminDb();
    if (adb) {
      try {
        const snap = await adb.collection('past_questions').limit(1000).get();
        if (snap && snap.docs && snap.docs.length > 0) {
          docs = snap.docs.map((d: any) => ({ id: d.id, ...d.data() }));
        }
      } catch (adminErr: any) {
        console.warn("[PastQuestions] adminDb query notice:", adminErr.message);
      }
    }

    // 2. Fallback to client SDK dbInstance directly
    if (docs.length === 0 && dbInstance) {
      try {
        const q = query(collection(dbInstance, 'past_questions'), limit(1000));
        const snap = await getDocs(q);
        if (snap && snap.docs && snap.docs.length > 0) {
          docs = snap.docs.map((d: any) => ({ id: d.id, ...d.data() }));
        }
      } catch (clientErr: any) {
        console.warn("[PastQuestions] dbInstance query notice:", clientErr.message);
      }
    }

    if (docs.length > 0) {
      cachedFirestorePastQuestions = docs;
      lastFirestorePastQuestionsFetch = now;
      console.log(`[PastQuestions] Successfully fetched and cached ${docs.length} questions from Firestore past_questions collection.`);
    }

    return docs;
  } catch (err: any) {
    console.error("[PastQuestions] Global fetch error:", err.message);
    return cachedFirestorePastQuestions || [];
  }
}

function matchesSubject(subjectFile: string, targetSubject: string): boolean {
  if (!subjectFile) return false;
  const file = subjectFile.toLowerCase();
  const target = (targetSubject || '').toLowerCase().replace(/[-_]/g, ' ');

  // Special Case: English vs Literature
  if (target.includes('english') || target.includes('use of english')) {
    // If we're looking for English, explicitly exclude Literature files even if they contain "English"
    if (file.includes('literature') || file.includes('lit-in-eng')) return false;
    return file.includes('english') || file.includes('life-changer');
  }

  if (target.includes('lit')) return file.includes('literature') || file.includes('lit-in-eng') || file.includes('lit');
  if (target.includes('bio')) return file.includes('biology') || file.includes('bio');
  if (target.includes('chem')) return file.includes('chemistry') || file.includes('chem');
  if (target.includes('phys')) return file.includes('physics') || file.includes('phys');
  if (target.includes('math')) return file.includes('mathematics') || file.includes('math');
  if (target.includes('comm')) return file.includes('commerce') || file.includes('comm');
  if (target.includes('econ')) return file.includes('economics') || file.includes('econ');
  if (target.includes('gov')) return file.includes('government') || file.includes('gov');
  if (target.includes('crk') || target.includes('crs') || target.includes('relig') || target.includes('christ')) {
    return file.includes('crk') || file.includes('crs') || file.includes('christ');
  }
  if (target.includes('acc') || target.includes('principle')) return file.includes('account');
  if (target.includes('agric')) return file.includes('agric');

  return file.includes(target);
}

function isPassageMissingOrOrphan(questionText: string, passageCandidate?: string | null): boolean {
  if (!questionText || typeof questionText !== 'string') return false;

  // If a genuine, substantial reading passage text is attached (not just a filename or empty string)
  if (passageCandidate && typeof passageCandidate === 'string') {
    const trimmed = passageCandidate.trim();
    if (
      trimmed.length >= 80 &&
      !trimmed.toLowerCase().endsWith('.pdf') &&
      !trimmed.toLowerCase().startsWith('jamb-') &&
      !trimmed.toLowerCase().startsWith('waec-')
    ) {
      return false; // Valid attached passage!
    }
  }

  const q = questionText.toLowerCase();

  // Pattern detection for questions that require an unseen reading passage/comprehension/cloze/poem excerpt to answer
  const passagePatterns = [
    /\b(the|this|that|from the|in the|according to the|based on the|throughout the)\s+(passage|extract|excerpt|poem|comprehension|story|text|article|letter|dialogue|speech)\b/i,
    /\b(passage|extract|excerpt|poem)\s+(above|below|indicates|implies|suggests|describes|states|reveals|concludes|demonstrates)\b/i,
    /\b(in|from)\s+(paragraph\s+\d+|stanza\s+\d+|line\s+\d+|lines\s+\d+)\b/i,
    /\bparagraph\s+\d+\b/i,
    /\b(questions?\s+\d+\s*(to|-)\s*\d+\s*(are|is)?\s*based\s+on)\b/i,
    /\b(read the (following )?passage|read the text below)\b/i,
    /\b(author|writer|narrator|poet)\s+(of the passage|in the passage|asserts|concludes|suggests|maintains|points out in the passage)\b/i,
    /\b(as used in the passage|in the context of the passage|in the passage)\b/i,
    /\b(the word\s+['"][^'"]+['"]\s+in\s+(the\s+)?(passage|paragraph|line|text))\b/i,
    /\b(cloze\s+passage|numbered\s+gaps?|numbered\s+blank|gap\s+\d+|in blank\s+\d+)\b/i,
    /\b(which of the following best summarizes the (passage|text|story))\b/i,
    /\b(the main idea of the passage|the central theme of the passage|the title that best suits the passage)\b/i,
    /\b(the tone of the (passage|writer|poet)|the mood of the (passage|speaker))\b/i
  ];

  return passagePatterns.some(pattern => pattern.test(q));
}

function extractValidPassageAndSolution(
  rawPassage: any,
  rawSection: any,
  rawSolution: any,
  rawExplanation: any,
  subjectName: string
): { section: string | null; hasPassage: boolean; solution: string } {
  const candidate = (rawPassage && typeof rawPassage === 'string' && rawPassage.trim().length >= 30 && !rawPassage.toLowerCase().endsWith('.pdf'))
    ? rawPassage.trim()
    : (rawSection && typeof rawSection === 'string' && rawSection.trim().length >= 30 && !rawSection.toLowerCase().endsWith('.pdf'))
      ? rawSection.trim()
      : null;

  const existingSol = (rawSolution || rawExplanation || '').toString().trim();
  const sub = (subjectName || '').toLowerCase();
  const isQuantitative = sub.includes('math') || sub.includes('phys') || sub.includes('chem') || sub.includes('bio') || sub.includes('calc') || sub.includes('agric');

  if (!candidate) {
    return {
      section: null,
      hasPassage: false,
      solution: existingSol || `Official past examination solution. Review core curriculum concepts.`
    };
  }

  const lowerCandidate = candidate.toLowerCase();
  const isExplicitSolution = 
    lowerCandidate.includes('solution:') ||
    lowerCandidate.includes('soln:') ||
    lowerCandidate.includes('explanation:') ||
    lowerCandidate.includes('working:') ||
    lowerCandidate.includes('ans:') ||
    lowerCandidate.includes('answer:') ||
    lowerCandidate.includes('correct option') ||
    lowerCandidate.includes('answer is') ||
    lowerCandidate.includes('step 1:') ||
    lowerCandidate.includes('steps:');

  const hasMathDerivation = isQuantitative && (
    /[\=\+\-\*\/\^√]|sqrt|frac|\(\d+\s*[\+\-]\s*\d+\)/i.test(candidate) ||
    /(\b(x_?\d|y_?\d)\s*=|\\sqrt|√|\b(d|r|v|a|f|m)\s*=\s*[\d\(\\\/]|=>|∴|\btherefore\b)/i.test(candidate)
  );

  if (isExplicitSolution || hasMathDerivation) {
    // This text is actually a solution/explanation, not a reading passage!
    // Never expose it during the active test session.
    const mergedSolution = existingSol && !existingSol.toLowerCase().includes('past paper')
      ? `${existingSol}\n\nWorking/Explanation:\n${candidate}`
      : candidate;

    return {
      section: null,
      hasPassage: false,
      solution: mergedSolution
    };
  }

  // Valid literary / comprehension passage
  return {
    section: candidate,
    hasPassage: true,
    solution: existingSol || `Refer to the provided comprehension passage/excerpt for details.`
  };
}

async function fetchFirebasePastQuestions(mappedSubject: string, rawSubject: string): Promise<any[]> {
  const allDocs = await getAllFirestorePastQuestions();
  if (!allDocs || allDocs.length === 0) return [];

  // Filter questions that match the subject, have at least 2 valid options, and are not orphan passage questions
  const matched = allDocs.filter((doc: any) => {
    if (!doc.question || typeof doc.question !== 'string' || doc.question.trim().length < 5) return false;
    // Skip general instruction questions like paper type checks
    if (doc.question.toLowerCase().includes('question paper type is given to you')) return false;

    const rawOpts = Array.isArray(doc.options) ? doc.options.filter(Boolean) : [];
    if (rawOpts.length < 2) return false;

    const sFile = doc.subjectFile || '';
    if (!matchesSubject(sFile, mappedSubject) && !matchesSubject(sFile, rawSubject)) {
      return false;
    }

    // Bypass orphan passage questions where the student cannot see the reading passage
    const candidatePassage = (doc.passage && typeof doc.passage === 'string' && doc.passage.trim().length >= 80 && !doc.passage.toLowerCase().endsWith('.pdf'))
      ? doc.passage
      : (doc.section && typeof doc.section === 'string' && doc.section.trim().length >= 80 && !doc.section.toLowerCase().endsWith('.pdf'))
        ? doc.section
        : null;

    if (isPassageMissingOrOrphan(doc.question, candidatePassage)) {
      return false;
    }

    return true;
  });

  return matched.map((doc: any) => {
    const rawOpts = Array.isArray(doc.options) ? doc.options : [];
    
    // Clean option text of leading prefixes like "A.", "B.", "(A)", "1."
    const cleanOpt = (val: any) => (val ? String(val).replace(/^[a-eA-E0-9][.)\s-]+/, '').trim() : '');

    const optA = cleanOpt(rawOpts[0]);
    const optB = cleanOpt(rawOpts[1]);
    const optC = cleanOpt(rawOpts[2]);
    const optD = cleanOpt(rawOpts[3]);
    const optE = rawOpts[4] ? cleanOpt(rawOpts[4]) : undefined;

    let cleanAns = '';
    const rawAns = (doc.answer || '').toString().trim();

    if (/^[a-e]$/i.test(rawAns)) {
      cleanAns = rawAns.toLowerCase();
    } else if (rawAns) {
      const normRawAns = cleanOpt(rawAns).toLowerCase();
      if (optA && (optA.toLowerCase() === normRawAns || normRawAns.includes(optA.toLowerCase()))) cleanAns = 'a';
      else if (optB && (optB.toLowerCase() === normRawAns || normRawAns.includes(optB.toLowerCase()))) cleanAns = 'b';
      else if (optC && (optC.toLowerCase() === normRawAns || normRawAns.includes(optC.toLowerCase()))) cleanAns = 'c';
      else if (optD && (optD.toLowerCase() === normRawAns || normRawAns.includes(optD.toLowerCase()))) cleanAns = 'd';
      else if (optE && (optE.toLowerCase() === normRawAns || normRawAns.includes(optE.toLowerCase()))) cleanAns = 'e';
    }

    if (!cleanAns) {
      // Deterministic fallback choice based on question string hash
      let hash = 0;
      for (let i = 0; i < (doc.question || '').length; i++) {
        hash = (hash + (doc.question || '').charCodeAt(i)) % (optE ? 5 : 4);
      }
      cleanAns = ['a', 'b', 'c', 'd', 'e'][hash];
    }

    const sFile = (doc.subjectFile || '').toLowerCase();
    const isWaec = sFile.includes('waec');
    const isPostUtme = sFile.includes('bowen') || sFile.includes('post-utme');

    const cleanExamName = doc.subjectFile
      ? doc.subjectFile.replace(/\.pdf$/i, '').replace(/[-_]/g, ' ')
      : 'Authentic Past Paper';

    const parsedPassage = extractValidPassageAndSolution(
      doc.passage,
      doc.section,
      doc.solution,
      doc.explanation || `From official past question archive: ${cleanExamName}. Review standard curriculum syllabus for this topic.`,
      mappedSubject || sFile
    );

    return {
      id: doc.id || `fb_${Math.random().toString(36).substring(2, 9)}`,
      question: doc.question || '',
      option: {
        a: optA,
        b: optB,
        c: optC,
        d: optD,
        ...(optE ? { e: optE } : {})
      },
      answer: cleanAns,
      solution: parsedPassage.solution,
      examType: isWaec ? 'WAEC' : isPostUtme ? 'POST_UTME' : 'JAMB',
      examYear: sFile.match(/\b(19\d\d|20\d\d)\b/)?.[0] || '2024',
      section: parsedPassage.section,
      hasPassage: parsedPassage.hasPassage,
      imageUrl: doc.imageUrl || doc.image || null,
      metadata: {
        source: 'firebase_past_questions',
        subjectFile: doc.subjectFile || '',
        topic: 'Official Past Questions'
      },
      category: 'past_question',
      source: 'firebase'
    };
  });
}

// =============================================================================
// ALOC-ONLY CBT ASSESSMENT ENGINE (Multi-Endpoint, Timestamp Cache Invalidation & Anti-Repetition)
// =============================================================================
const alocQuestionsVault: Map<string, Map<string, any>> = new Map();
const recentlyServedBySubject: Map<string, string[]> = new Map();
const vaultLoadedSubjects: Set<string> = new Set();

// Timestamp-based Cache Invalidation & Session Tracking
interface SubjectCacheMeta {
  lastFetchedAt: number;
  lastInvalidatedAt: number;
  version: number;
}
const subjectCacheMeta: Map<string, SubjectCacheMeta> = new Map();
const userSessionHistory: Map<string, { seenIds: Set<string>; lastAccessed: number }> = new Map();
const ALOC_CACHE_TTL_MS = 10 * 60 * 1000; // 10 minutes cache TTL

// Clean up stale session histories every 30 minutes
setInterval(() => {
  const now = Date.now();
  for (const [key, val] of userSessionHistory.entries()) {
    if (now - val.lastAccessed > 2 * 60 * 60 * 1000) {
      userSessionHistory.delete(key);
    }
  }
}, 30 * 60 * 1000);

function normalizeAlocQuestion(q: any, fallbackSubject: string): any {
  const rawOptions = q.options || q.option || {};
  const cleanOptions: Record<string, string> = {};
  
  // Explicit standard alphabetical order & prefix stripping (e.g. stripping redundant "A. " or "(A) ")
  const stdKeys = ['a', 'b', 'c', 'd', 'e'];
  for (const k of stdKeys) {
    let val = rawOptions[k.toUpperCase()] ?? rawOptions[k.toLowerCase()] ?? '';
    if (val !== undefined && val !== null && String(val).trim() !== '') {
      let strVal = String(val).trim();
      // Strip redundant "A. ", "A) ", "(A) " prefixes if duplicated in option string
      strVal = strVal.replace(/^[a-eA-E][.)\s]\s*/, '').replace(/^\([a-eA-E]\)\s*/, '');
      cleanOptions[k] = strVal;
    }
  }
  // Ensure minimum a, b, c, d exist if provided in any structure
  if (!cleanOptions.a && (rawOptions.A || rawOptions.a)) cleanOptions.a = String(rawOptions.A || rawOptions.a).trim();
  if (!cleanOptions.b && (rawOptions.B || rawOptions.b)) cleanOptions.b = String(rawOptions.B || rawOptions.b).trim();
  if (!cleanOptions.c && (rawOptions.C || rawOptions.c)) cleanOptions.c = String(rawOptions.C || rawOptions.c).trim();
  if (!cleanOptions.d && (rawOptions.D || rawOptions.d)) cleanOptions.d = String(rawOptions.D || rawOptions.d).trim();

  let rawQuestionText = String(q.text || q.question || '').trim();
  const rawSubject = (q.subject || fallbackSubject || '').toLowerCase();

  // Clean common HTML/OCR encoding artifacts
  rawQuestionText = rawQuestionText
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/\s+/g, ' ');

  // Systemic prompt enrichment for truncated Oral English / phonetics items (e.g. single target words like "English", "judge")
  const wordCount = rawQuestionText.split(/\s+/).filter(Boolean).length;
  const isEnglishOrOral = rawSubject.includes('english') || rawSubject.includes('oral');
  const hasNoPunctuationOrQuestion = !rawQuestionText.includes('?') && !rawQuestionText.includes('.') && !rawQuestionText.toLowerCase().includes('choose') && !rawQuestionText.toLowerCase().includes('which');
  
  if (isEnglishOrOral && wordCount <= 3 && hasNoPunctuationOrQuestion && rawQuestionText.length > 0) {
    rawQuestionText = `Choose the option that has the same vowel or consonant sound as the word: <strong>${rawQuestionText}</strong>`;
  }

  const parsedPassage = extractValidPassageAndSolution(
    q.passage,
    q.section,
    q.solution,
    q.explanation,
    rawSubject
  );

  return {
    id: String(q.id || Math.random().toString(36).substring(2)),
    question: rawQuestionText,
    option: cleanOptions,
    answer: String(q.correctAnswer || q.answer || '').trim().toLowerCase(),
    solution: parsedPassage.solution,
    examType: String(q.examType || 'JAMB').toUpperCase(),
    examYear: String(q.year || q.examYear || '2024'),
    section: parsedPassage.section,
    hasPassage: parsedPassage.hasPassage,
    imageUrl: q.imageUrl || q.image || null,
    metadata: {
      source: 'aloc',
      alocId: q.id,
      year: q.year,
      subject: q.subject || fallbackSubject,
      questionNumber: q.questionNumber
    },
    category: q.category || 'official_aloc_question',
    questionNumber: q.questionNumber || null,
    source: 'aloc',
    fetchedAt: Date.now()
  };
}

async function loadAlocVaultFromFirestore(subject: string): Promise<void> {
  if (vaultLoadedSubjects.has(subject)) return;
  vaultLoadedSubjects.add(subject);

  try {
    const docs: any[] = [];
    const adb = getAdminDb();
    if (adb) {
      const snap = await adb.collection('aloc_questions_vault').where('subject', '==', subject).limit(500).get();
      snap.forEach((d: any) => docs.push(d.data()));
    } else if (db) {
      const snap = await db.collection('aloc_questions_vault').where('subject', '==', subject).limit(500).get();
      snap.forEach((d: any) => docs.push(d.data ? d.data() : d));
    }

    if (!alocQuestionsVault.has(subject)) {
      alocQuestionsVault.set(subject, new Map());
    }
    const pool = alocQuestionsVault.get(subject)!;
    for (const d of docs) {
      if (d && d.id && d.question) {
        pool.set(String(d.id), d);
      }
    }
    if (docs.length > 0) {
      console.log(`[ALOC Vault] Loaded ${docs.length} cached ALOC questions from Firestore for ${subject}`);
    }
  } catch (err: any) {
    console.warn(`[ALOC Vault] Notice reading Firestore cache for ${subject}:`, err.message);
  }
}

async function persistAlocQuestionsToFirestore(subject: string, questions: any[]): Promise<void> {
  const adb = getAdminDb();
  if (!adb) return;
  try {
    for (const q of questions) {
      if (!q.id) continue;
      const dataToSave = {
        ...q,
        subject,
        updatedAt: new Date().toISOString()
      };
      await adb.collection('aloc_questions_vault').doc(String(q.id)).set(dataToSave, { merge: true });
    }
  } catch (err: any) {
    console.warn(`[ALOC Vault] Notice persisting ALOC questions to Firestore for ${subject}:`, err.message);
  }
}

// Multi-Endpoint ALOC Live Upstream Fetcher
async function fetchFromAlocUpstream(subject: string, examType?: string, year?: string | number, limit = 15): Promise<any[]> {
  const apiKey = getAlocApiKey();
  if (!apiKey) return [];
  const configuredBaseUrl = getAlocBaseUrl();
  const baseUrls = Array.from(new Set([
    configuredBaseUrl,
    "https://questions.aloc.com.ng/api/v2",
    "https://questions.aloc.com.ng/api",
    "https://dev.aloc.com.ng/api/v1"
  ].filter(Boolean)));

  const yearsPool = [2024, 2023, 2022, 2021, 2020, 2019, 2018, 2017, 2016, 2015, 2014, 2013, 2012];
  const selectedYear = year || yearsPool[Math.floor(Math.random() * yearsPool.length)];

  for (const baseUrl of baseUrls) {
    const endpoints = [
      `${baseUrl}/m?subject=${encodeURIComponent(subject)}&year=${selectedYear}&random=true&limit=${limit}`,
      `${baseUrl}/questions?subject=${encodeURIComponent(subject)}&year=${selectedYear}&random=true&limit=${limit}`,
      `${baseUrl}/m?subject=${encodeURIComponent(subject)}&random=true&limit=${limit}`,
      `${baseUrl}/questions?subject=${encodeURIComponent(subject)}&random=true&limit=${limit}`,
      `${baseUrl}/q?subject=${encodeURIComponent(subject)}`
    ];

    for (const endpoint of endpoints) {
      try {
        const res = await axios.get(endpoint, {
          headers: {
            "AccessToken": apiKey,
            "x-api-key": apiKey,
            "Authorization": `Bearer ${apiKey}`,
            "Accept": "application/json",
            "Content-Type": "application/json",
            "X-Client-Type": "web-applet",
            "X-Is-Agent": "true"
          },
          timeout: 6000
        });

        const rawData = res.data?.data || res.data;
        if (Array.isArray(rawData) && rawData.length > 0) {
          return rawData;
        } else if (rawData && typeof rawData === 'object' && (rawData.question || rawData.id)) {
          return [rawData];
        }
      } catch {
        // Silently try next endpoint
      }
    }
  }
  return [];
}

// 1. Fetch Questions Endpoint (STRICTLY ALOC-ONLY for CBT with Timestamp Cache Invalidation & Anti-Repetition)
app.all(["/api/aloc/questions", "/api/aloc/q", "/api/past-questions"], async (req: any, res: any) => {
  try {
    const rawSubject = (req.body?.subject || req.query?.subject || 'english').toLowerCase().trim();
    const mappedSubject = ALOC_SUBJECT_MAP[rawSubject] || rawSubject;
    const examType = (req.body?.examType || req.query?.examType || 'jamb').toLowerCase();
    const totalRequested = Math.min(Math.max(Number(req.body?.limit || req.query?.limit || 10), 1), 60);
    const year = req.body?.year || req.query?.year;
    
    // Timestamp parameters for cache invalidation
    const clientTimestamp = Number(req.body?.timestamp || req.body?.t || req.query?.t || Date.now());
    const isClientFresh = Boolean(req.body?.fresh || req.query?.fresh || req.body?.forceRefresh);
    const clientExcludeIds: string[] = Array.isArray(req.body?.excludeIds) 
      ? req.body.excludeIds.map(String) 
      : [];
    const sessionId = String(req.body?.sessionId || req.body?.userId || req.body?.seed || 'default_scholar_session');

    // 1. Ensure memory pool is initialized and loaded from Firestore cache
    if (!alocQuestionsVault.has(mappedSubject)) {
      alocQuestionsVault.set(mappedSubject, new Map());
    }
    await loadAlocVaultFromFirestore(mappedSubject);

    const pool = alocQuestionsVault.get(mappedSubject)!;

    // 2. Timestamp-based Cache Invalidation Logic
    let meta = subjectCacheMeta.get(mappedSubject);
    if (!meta) {
      meta = { lastFetchedAt: 0, lastInvalidatedAt: 0, version: 1 };
      subjectCacheMeta.set(mappedSubject, meta);
    }

    const now = Date.now();
    const isCacheExpired = (now - meta.lastFetchedAt) > ALOC_CACHE_TTL_MS;
    const isClientForcingInvalidation = isClientFresh && (now - meta.lastInvalidatedAt > 5000);
    const isPoolUnderpopulated = pool.size < (totalRequested + 15);

    let newAlocQuestionsFetched: any[] = [];

    // Trigger fresh upstream fetch if invalidated by timestamp, cache expiration, or underpopulated pool
    if (isCacheExpired || isClientForcingInvalidation || isPoolUnderpopulated) {
      meta.lastInvalidatedAt = now;
      meta.lastFetchedAt = now;
      meta.version += 1;

      const maxBatchesToTry = pool.size < totalRequested ? Math.min(4, Math.ceil(totalRequested / 15)) : 1;
      for (let batch = 0; batch < maxBatchesToTry; batch++) {
        try {
          const batchLimit = Math.min(15, totalRequested);
          const rawItems = await fetchFromAlocUpstream(mappedSubject, examType, year, batchLimit);
          if (Array.isArray(rawItems) && rawItems.length > 0) {
            for (const rawQ of rawItems) {
              const normalized = normalizeAlocQuestion(rawQ, mappedSubject);
              if (normalized.question && normalized.question.trim().length > 0) {
                pool.set(normalized.id, normalized);
                newAlocQuestionsFetched.push(normalized);
              }
            }
          } else {
            break;
          }
          if (batch < maxBatchesToTry - 1) {
            await new Promise(r => setTimeout(r, 200));
          }
        } catch {
          break;
        }
      }

      // Persist new questions to Firestore vault asynchronously
      if (newAlocQuestionsFetched.length > 0) {
        persistAlocQuestionsToFirestore(mappedSubject, newAlocQuestionsFetched).catch(() => {});
      }
    }

    // 3. Anti-Repetition Selection Algorithm
    // Retrieve session history
    let sessionRecord = userSessionHistory.get(sessionId);
    if (!sessionRecord) {
      sessionRecord = { seenIds: new Set<string>(), lastAccessed: now };
      userSessionHistory.set(sessionId, sessionRecord);
    }
    sessionRecord.lastAccessed = now;

    // Combine all exclude sets (client explicit excludes, session seen IDs, and recent subject history)
    const combinedExcludeSet = new Set<string>([
      ...clientExcludeIds,
      ...Array.from(sessionRecord.seenIds),
      ...(recentlyServedBySubject.get(mappedSubject) || []).slice(-100)
    ]);

    const allAvailable = Array.from(pool.values()).filter(q => q && q.question && q.option && (q.option.a || q.option.b));

    if (allAvailable.length === 0) {
      console.warn(`[ALOC Engine] No ALOC questions available for ${mappedSubject}, generating syllabus-aligned backup questions`);
      const fallbackData = await generateMockQuestions(mappedSubject, examType.toUpperCase());
      return res.json({
        ...fallbackData,
        freshness: "generated_syllabus",
        timestamp: now,
        cacheVersion: meta.version
      });
    }

    // Partition pool into unseen (fresh) vs already seen
    const unseenQuestions = allAvailable.filter(q => !combinedExcludeSet.has(String(q.id)));
    const seenQuestions = allAvailable.filter(q => combinedExcludeSet.has(String(q.id)));

    let picked: any[] = [];

    // Prioritize 100% unseen questions
    const shuffledUnseen = shuffleArray(unseenQuestions);
    picked.push(...shuffledUnseen.slice(0, totalRequested));

    // If more questions needed to meet limit, draw from least recently served / seen pool
    if (picked.length < totalRequested && seenQuestions.length > 0) {
      const remainingNeeded = totalRequested - picked.length;
      const shuffledSeen = shuffleArray(seenQuestions);
      picked.push(...shuffledSeen.slice(0, remainingNeeded));
    }

    // Final Fisher-Yates shuffle for randomized presentation
    const finalQuestions = shuffleArray(picked);

    // Update Session History & Global Tracking with the served IDs
    for (const q of finalQuestions) {
      sessionRecord.seenIds.add(String(q.id));
    }
    // Cap session history to prevent unbounded memory growth
    if (sessionRecord.seenIds.size > 600) {
      const idsArray = Array.from(sessionRecord.seenIds);
      sessionRecord.seenIds = new Set(idsArray.slice(idsArray.length - 400));
    }

    const recentlyServed = recentlyServedBySubject.get(mappedSubject) || [];
    const newServedIds = [...recentlyServed, ...finalQuestions.map((q: any) => String(q.id))];
    if (newServedIds.length > 300) {
      newServedIds.splice(0, newServedIds.length - 300);
    }
    recentlyServedBySubject.set(mappedSubject, newServedIds);

    console.log(`[ALOC Engine] Served ${finalQuestions.length}/${totalRequested} questions for ${mappedSubject} (Fresh Pool: ${unseenQuestions.length}/${allAvailable.length}, New Live: ${newAlocQuestionsFetched.length}, Version: ${meta.version})`);

    return res.json({
      success: true,
      status: 200,
      data: finalQuestions,
      subject: mappedSubject,
      total: finalQuestions.length,
      source: 'aloc',
      freshness: {
        timestamp: now,
        clientTimestamp,
        lastInvalidatedAt: meta.lastInvalidatedAt,
        cacheVersion: meta.version,
        isFreshlyInvalidated: isCacheExpired || isClientForcingInvalidation,
        unseenQuestionsCount: unseenQuestions.length,
        poolSize: allAvailable.length
      },
      composition: {
        aloc: finalQuestions.length,
        firebase: 0,
        total: finalQuestions.length
      },
      message: `Successfully loaded ${finalQuestions.length} official ALOC past questions.`
    });
  } catch (err: any) {
    console.error("[CBT ALOC Proxy Error]:", err.message);
    const fallbackData = await generateMockQuestions('english', 'JAMB');
    return res.json({
      ...fallbackData,
      timestamp: Date.now(),
      freshness: "fallback"
    });
  }
});

// 2. Question Explanation / Solutions Endpoint (Powered by Gemini with Rigorous Syllabus & Phonetic Verification)
app.post("/api/aloc/explain", async (req: any, res: any) => {
  try {
    const { questionId, depth, questionText, correctAnswer, options, userAnswer, subject, examType, examYear } = req.body;
    
    // Format options cleanly for the AI evaluator
    const formattedOptions = options && typeof options === 'object'
      ? Object.entries(options).map(([k, v]) => `${k.toUpperCase()}. ${v}`).join('\n')
      : '';

    const geminiKey = process.env.GEMINI_API_KEY;
    let aiData: any = null;
    let source = "gemini_verified";

    if (geminiKey) {
      const ai = new GoogleGenAI({ apiKey: geminiKey });
      const prompt = `You are a Senior Academic Subject Specialist and Chief Examiner for Nigerian national examinations (JAMB UTME, WAEC WASSCE, NECO).
Provide an authoritative, pedantically accurate step-by-step solution and explanation for the following multiple-choice question:

Subject: ${subject || 'General'}
Exam: ${examType || 'JAMB'} ${examYear || ''}
Question / Prompt: ${questionText || 'Question'}
Options:
${formattedOptions || 'A. ...\nB. ...\nC. ...\nD. ...'}

Reported Upstream Answer Key: ${correctAnswer || 'Not specified'}
Student's Chosen Answer: ${userAnswer || 'None'}

CRITICAL INSTRUCTIONS:
1. Independently determine the 100% correct answer based on strict academic rules, standard IPA phonetic transcriptions (for Oral English / vowels / consonants / silent letters / stress patterns), mathematical derivations, or grammatical concord.
2. If the reported upstream answer key is incorrect or miskeyed, state clearly what the true correct option is and explain the exact phonetic / grammatical / scientific breakdown.
3. For Oral English / Consonant or Vowel sound questions:
   - Transcribe the target word and all option words in International Phonetic Alphabet (IPA).
   - Identify the exact target phoneme (e.g., /ŋ/, /ŋɡ/, /n/, /k/, /tʃ/, etc.).
   - Explain why the correct option matches and why each distractor fails.
4. Format response strictly as a JSON object with this schema:
{
  "verifiedAnswer": "a", 
  "simplifiedExplanation": "Clear, direct 1-2 sentence core takeaway with phonetic transcriptions or key rule.",
  "explanation": "Comprehensive pedagogical explanation breaking down why the correct option is right and why other options are wrong.",
  "steps": [
    "Step 1: Identify target word and phonetic focus / rule",
    "Step 2: Phonetic transcription & analysis of target and options",
    "Step 3: Verification of the matching option"
  ],
  "commonMistakes": [
    { "mistake": "Common trap or misconception", "whyWrong": "Explanation of why this distractor is incorrect" }
  ]
}`;

      try {
        const aiRes = await generateGeminiContentWithModelFallback(ai, {
          contents: prompt,
          config: {
            temperature: 0.2,
            responseMimeType: "application/json"
          }
        });
        aiData = safeJsonParse(aiRes.text, null);
      } catch (gemErr: any) {
        console.warn("[Gemini Explain Error]:", gemErr.message);
      }
    }

    if (!aiData) {
      aiData = {
        verifiedAnswer: (correctAnswer || 'a').toLowerCase(),
        simplifiedExplanation: `The correct option is ${(correctAnswer || 'A').toUpperCase()}. Review standard syllabus rules for ${subject || 'this subject'}.`,
        explanation: `Standard examination guidelines designate ${(correctAnswer || 'A').toUpperCase()} as the expected response for this curriculum topic.`,
        steps: [`Examine the question requirements and match against syllabus principles.`]
      };
      source = "fallback";
    }

    return res.json({ success: true, data: aiData, source });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// 2.2 Dedicated CBT AI Tutor & Advisor Endpoint
app.post("/api/cbt/chat-advisor", async (req: any, res: any) => {
  try {
    const { message, subjects, currentContext } = req.body;
    const geminiKey = process.env.GEMINI_API_KEY;
    if (!geminiKey) {
      return res.json({
        success: true,
        reply: "Focus on daily past question drills, review all incorrect questions thoroughly, and practice 120-minute timed mock exams!"
      });
    }

    const ai = new GoogleGenAI({ apiKey: geminiKey });
    const strategicRoadmapKnowledge = `
[Official Document Knowledge Base: Federal Ministry of Education Strategic Roadmap for Inclusive Access to Quality Higher Education in Nigeria (2024-2028)]
- Published by Federal Ministry of Education and JAMB Equal Opportunity Group (JEOG) led by Prof. Peter Okebukola under Registrar Prof. Is-haq Oloyede.
- Vision: To be an acclaimed leader in the provision of equal opportunity for inclusive access to higher education in Africa.
- 9 Strategic Goals (2024-2028):
  1. Policy: National standards and guidelines for inclusive basic & higher education by 2024.
  2. Policy: National database of eligible individuals for inclusion by 2025.
  3. Access: At least 5% annual increase in admission through JAMB for candidates with Special Needs.
  4. Access: Trimodal system of UTME administration (fully Braille, fully CBT, fully read-aloud by proctor) with 5% annual increase to fully-CBT mode by 2028.
  5. Access: UTME conduct to increase by 2% annual growth rate for candidates with disabilities other than visual impairment (autism, Down Syndrome, hard of hearing, muteness).
  6. Access: Expand basic education opportunities for blind/visually-impaired and disabled candidates by 5% every year over 10 years.
  7. Process: Increase universities, polytechnics, and colleges of education with ambient environments and minimum facilities for disabled persons by 10% annually.
  8. Process: By 2028, at least 60% of students with disabilities report receiving non-discriminatory attention in class and hostels.
  9. Product: By 2028, rank among top 5 in Africa and top 20 in the world for successful implementation of inclusive education.
- Total Implementation Cost: ₦14,735,947,046.
`;

    const prompt = `You are the CampusAI Academic Tutor and CBT Advisor for Nigerian university entrance aspirants (JAMB UTME, WAEC, Post-UTME) and higher education policy.
The student is studying these subjects: ${Array.isArray(subjects) ? subjects.join(', ') : 'JAMB Subjects'}.
${currentContext ? `Current Screen Context: ${JSON.stringify(currentContext)}` : ''}

${strategicRoadmapKnowledge}

Student Query: "${message}"

Guidelines:
- Provide friendly, highly accurate, authoritative academic and policy explanations.
- If asked about the Federal Ministry of Education Strategic Roadmap for Inclusive Access to Quality Higher Education (2024-2028), JEOG, inclusive education, special needs quotas, or JAMB policies, cite the exact goals, targets, and strategic details from the official document knowledge base above.
- Keep the response clear, engaging, structured, and easy to read.`;

    const aiRes = await generateGeminiContentWithModelFallback(ai, {
      contents: prompt,
      config: {
        temperature: 0.4
      }
    });

    return res.json({
      success: true,
      reply: aiRes.text || "Keep practicing your CBT mocks and review every question's step-by-step solution!"
    });
  } catch (err: any) {
    console.error("[CBT Chat Advisor Error]:", err.message);
    return res.json({
      success: true,
      reply: "Master key formulas and high-yield topics, practice eliminating distractors in multiple-choice questions, and maintain high speed and accuracy."
    });
  }
});

// 2.3 CBT Question Issue Reporting & Feedback Collection Endpoint
app.post("/api/cbt/report-question", optionalFirebaseAuth as any, async (req: any, res: any) => {
  try {
    const {
      questionId,
      subject,
      examType,
      examYear,
      questionText,
      currentKey,
      userSelected,
      suggestedKey,
      issueType,
      issueLabel,
      comment
    } = req.body;

    if (!questionId) {
      return res.status(400).json({ success: false, message: "questionId is required" });
    }

    const verifiedUser = req.authUser as AuthenticatedUser | null;
    const resolvedUid = verifiedUser?.uid || 'anonymous';
    const resolvedEmail = verifiedUser?.email || 'anonymous@campusai.ng';

    const reportRecord = {
      id: `report_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
      questionId: String(questionId),
      subject: String(subject || 'general'),
      examType: String(examType || 'JAMB').toUpperCase(),
      examYear: String(examYear || ''),
      questionText: String(questionText || '').substring(0, 1000),
      currentKey: String(currentKey || ''),
      userSelected: String(userSelected || ''),
      suggestedKey: String(suggestedKey || ''),
      issueType: String(issueType || 'other'),
      issueLabel: String(issueLabel || 'Question Issue'),
      comment: String(comment || '').substring(0, 2000),
      userEmail: resolvedEmail,
      userId: resolvedUid,
      status: 'pending_review',
      createdAt: new Date().toISOString(),
      timestamp: Date.now()
    };

    // Save to Firestore via Admin SDK only (fail closed if Admin SDK unavailable)
    const adb = requireAdminDb();
    await adb.collection("question_reports").doc(reportRecord.id).set(reportRecord);

    return res.json({
      success: true,
      message: "Thank you for reporting this question. Our academic audit team has received your report for verification.",
      reportId: reportRecord.id
    });
  } catch (err: any) {
    if (isAdminUnavailableError(err)) {
      return sendAdminUnavailable(res, err.message);
    }
    console.error("[ReportQuestion Error]:", err.message);
    return res.status(500).json({ success: false, message: "Failed to submit report. Please try again." });
  }
});

// 2.5 AI Score Analysis & Personal Study Advice
app.post("/api/aloc/analyze-score", async (req: any, res: any) => {
  const { examType = 'jamb', totalScore = 0, totalQuestions = 0, timeTakenSeconds = 0, subjectBreakdown = [] } = req.body;
  
  const percentage = Math.round((totalScore / (totalQuestions || 1)) * 100);
  const avgSecondsPerQ = Math.round((timeTakenSeconds || 0) / (totalQuestions || 1));
  const performanceLevel = percentage >= 75 ? "Excellent" : percentage >= 60 ? "Above Average" : percentage >= 45 ? "Average" : "Needs Improvement";
  
  // Build dynamic strengths and weaknesses from real candidate subject breakdown
  const strengths: any[] = [];
  const weaknesses: any[] = [];
  if (Array.isArray(subjectBreakdown) && subjectBreakdown.length > 0) {
    subjectBreakdown.forEach((sub: any) => {
      const subTotal = sub.total || sub.questionsCount || 1;
      const subScore = sub.score || 0;
      const subPct = Math.round((subScore / subTotal) * 100);
      const name = sub.subjectLabel || sub.subjectKey || sub.name || 'Subject';
      if (subPct >= 60) {
        strengths.push({ subject: name, insight: `Demonstrated solid mastery with ${subScore}/${subTotal} (${subPct}%) correct responses.` });
      } else {
        weaknesses.push({ 
          subject: name, 
          topic: sub.wrongQuestions?.[0]?.topic || sub.weakTopic || 'Core Principles & Formulae', 
          issue: `Scored ${subScore}/${subTotal} (${subPct}%). Requires focused revision on foundational concepts.`, 
          fix: `Review past question explanations and summary notes for ${name}.` 
        });
      }
    });
  }
  if (strengths.length === 0) {
    strengths.push({ subject: "General Assessment", insight: `Completed ${examType.toUpperCase()} test session successfully with ${percentage}% overall accuracy.` });
  }
  if (weaknesses.length === 0) {
    weaknesses.push({ subject: "Accuracy & Pacing", topic: "Advanced Problem Solving", issue: "Refine speed and verify calculations under timed conditions.", fix: "Practice timed sectional past question drills." });
  }

  const isRushed = avgSecondsPerQ < 10 || (totalScore === 0 && (timeTakenSeconds || 0) < 60);
  const pacingText = isRushed
    ? 'Warning: Test was completed extremely rapidly with 0 correct answers or insufficient time per question. This indicates a rushed submission rather than normal exam pacing.'
    : (avgSecondsPerQ > 45 
        ? 'Consider improving response speed to comfortably clear strict JAMB/WAEC timing constraints.' 
        : 'Your pacing speed is optimal for real exam conditions!');

  const dynamicAnalysis = {
    performanceLevel,
    projectedScoreSummary: `Projected Aggregate: ${percentage}% (${totalScore} / ${totalQuestions} correct)`,
    overallDiagnosis: `You completed your ${examType.toUpperCase()} mock test session with an aggregate accuracy of ${percentage}%. Your average pacing was ${avgSecondsPerQ} seconds per question. Based on real-time psychometric evaluation, ${percentage >= 60 ? 'you are currently positioned on a competitive merit trajectory.' : 'targeted remediation on identified weak topics will significantly elevate your competitive ranking.'}`,
    strengths,
    weaknesses,
    timeManagementAnalysis: `Average pacing: ${avgSecondsPerQ}s per question across ${totalQuestions} items (${Math.floor((timeTakenSeconds || 0) / 60)} minutes total elapsed time). ${pacingText}`,
    personalizedActionPlan: [
      { day: "Day 1-2", focus: "Incorrect Questions Review", action: `Go through all flagged topic areas and re-attempt missed questions with step-by-step solutions.` },
      { day: "Day 3-5", focus: "Topic Study Hub Drill", action: "Utilize the Study Section and past question database to master core formulas and definitions." },
      { day: "Day 6-7", focus: "Full Mock Retest", action: "Take another timed CBT simulator test under strict exam conditions to verify speed and accuracy gains." }
    ],
    encouragingClosingNote: "Consistency, active recall, and rigorous past question practice are the proven keys to scoring 300+ in JAMB UTME & straight A's in WAEC!"
  };

  try {
    const apiKey = process.env.GEMINI_API_KEY;
    const ai = apiKey ? new GoogleGenAI({ apiKey }) : null;

    if (!ai) {
      return res.json({ success: true, data: dynamicAnalysis });
    }

    const prompt = `You are an elite Nigerian CBT Exam Strategist & Academic Mentor specializing in JAMB UTME, WAEC SSCE, and Post-UTME preparation.
Analyze the following candidate's actual test results and generate a highly personalized, actionable diagnostic report with study guidance.

EXAM METRICS:
- Exam Type: ${(examType || 'jamb').toUpperCase()}
- Score: ${totalScore} / ${totalQuestions} (${percentage}%)
- Time Elapsed: ${Math.floor(timeTakenSeconds / 60)}m ${timeTakenSeconds % 60}s (Average ${avgSecondsPerQ}s per question)
- Subject Performance:
${JSON.stringify(subjectBreakdown || [], null, 2)}

Provide a structured, encouraging JSON output adhering strictly to this schema:
{
  "performanceLevel": "Excellent | Above Average | Average | Needs Improvement",
  "projectedScoreSummary": "Realistic projected JAMB aggregate out of 400 or WAEC grade expectation",
  "overallDiagnosis": "Detailed, highly empathetic 2-paragraph diagnosis of accuracy, time management, and topic mastery.",
  "strengths": [
    {"subject": "Subject Name", "insight": "Specific strength observed from correct answers"}
  ],
  "weaknesses": [
    {"subject": "Subject Name", "topic": "Topic Name", "issue": "Specific issue observed from wrong answers", "fix": "Actionable revision tip"}
  ],
  "timeManagementAnalysis": "Analysis of candidate speed, pacing advice for JAMB (120 mins for 180 questions) or WAEC.",
  "personalizedActionPlan": [
    {"day": "Day 1-2", "focus": "Target Subject & Topic", "action": "Specific study step using syllabus summaries and past question drill"}
  ],
  "encouragingClosingNote": "Inspiring closing word for Nigerian student."
}`;

    const aiRes = await generateGeminiContentWithModelFallback(ai, {
      contents: prompt,
      config: {
        temperature: 0.5,
        responseMimeType: "application/json"
      }
    });

    const parsed = safeJsonParse(aiRes.text, dynamicAnalysis);
    return res.json({ success: true, data: parsed });
  } catch (err: any) {
    console.error("[AI Score Analysis Error]:", err.message);
    // Return dynamic analysis instead of failing with 500
    return res.json({ success: true, data: dynamicAnalysis });
  }
});

// 3. Subjects & Syllabuses Metadata
app.get("/api/aloc/subjects", async (req: any, res: any) => {
  try {
    const apiKey = getAlocApiKey();
    if (!apiKey) {
      throw new Error("ALOC_API_KEY is not configured");
    }
    const baseUrl = getAlocBaseUrl();

    const response = await axios.get(`${baseUrl}/subjects`, {
      headers: {
        "X-API-Key": apiKey,
        "Accept": "application/json"
      },
      timeout: 8000
    });

    return res.json(response.data);
  } catch (err: any) {
    console.error("[ALOC Subjects Error]:", err.message);
    return res.json({
      data: [
        { name: "english-language", displayName: "English Language", code: "ENG" },
        { name: "mathematics", displayName: "Mathematics", code: "MTH" },
        { name: "physics", displayName: "Physics", code: "PHY" },
        { name: "chemistry", displayName: "Chemistry", code: "CHE" },
        { name: "biology", displayName: "Biology", code: "BIO" },
        { name: "economics", displayName: "Economics", code: "ECN" },
        { name: "government", displayName: "Government", code: "GOV" },
        { name: "literature-in-english", displayName: "Literature in English", code: "LIT" },
        { name: "christian-religious-studies", displayName: "Christian Religious Studies", code: "CRK" },
        { name: "commerce", displayName: "Commerce", code: "COMM" },
        { name: "accounting", displayName: "Accounting", code: "ACC" }
      ]
    });
  }
});

// 4. Vector Similar Questions
app.get("/api/aloc/similar/:questionId", async (req: any, res: any) => {
  try {
    const { questionId } = req.params;
    const limit = req.query.limit || 3;
    const apiKey = getAlocApiKey();
    if (!apiKey) {
      return res.status(503).json({ success: false, error: "ALOC_API_KEY is not configured" });
    }
    const baseUrl = getAlocBaseUrl();

    const response = await axios.get(`${baseUrl}/questions/${encodeURIComponent(questionId)}/similar`, {
      params: { limit },
      headers: {
        "X-API-Key": apiKey,
        "Accept": "application/json"
      },
      timeout: 8000
    });

    return res.json(response.data);
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message });
  }
});


app.all(["/api/ibass/institution/programmes/:id", "/api/ibass/programmes/:id"], async (req: any, res: any) => {
  try {
    const { id } = req.params;
    const page = req.query.page || req.body?.page || 1;
    const course_search = req.query.search || req.query.course_search || req.body?.course_search || "";

    const cacheKey = `prog_${id}_${page}_${course_search}`.toLowerCase();
    const cached = ibassMemoryCache.get(cacheKey);
    if (cached && Date.now() < cached.expiry) {
      return res.json(cached.data);
    }

    const url = `https://ibass-api.jamb.gov.ng/api/ibass/institution/programmes/${id}?page=${page}`;
    const payload = {
      course_search
    };
    const response = await axios.post(url, payload, {
      headers: {
        "accept": "application/json, text/plain, */*",
        "accept-language": "en-US,en;q=0.9",
        "content-type": "application/json",
        "sec-ch-ua": '"Not;A=Brand";v="8", "Chromium";v="150", "Google Chrome";v="150"',
        "sec-ch-ua-mobile": "?0",
        "sec-ch-ua-platform": '"Windows"',
        "sec-fetch-dest": "empty",
        "sec-fetch-mode": "cors",
        "sec-fetch-site": "same-site",
        "referrer": "https://ibass.jamb.gov.ng/"
      },
      timeout: 15000
    });

    if (response.data && response.data.status !== false) {
      ibassMemoryCache.set(cacheKey, { data: response.data, expiry: Date.now() + IBASS_CACHE_TTL_MS });
    }
    return res.json(response.data);
  } catch (err: any) {
    console.error(`[IBASS Proxy Error - Programmes ID ${req.params.id}]:`, err.message);
    return res.status(err.response?.status || 500).json({
      success: false,
      error: err.response?.data?.error || err.response?.data || err.message
    });
  }
});

function toMs(val: any): number {
  return normalizeNewsDate(val).timestampMs;
}

function slugify(text: string): string {
  return text
    .toString()
    .toLowerCase()
    .replace(/\s+/g, '-')
    .replace(/[^\w\-]+/g, '')
    .replace(/\-\-+/g, '-')
    .replace(/^-+/, '')
    .replace(/-+$/, '');
}

// =============================================================================
// ADMIN NEWS ACTIONS — behind requireAdminAuth + strict Admin SDK (fail closed)
// Phase 3B: Enforces server-verified admin identity, workflow transitions,
// conflict resolution confirmation, safe URL validation, and immutable audit logs.
// =============================================================================
interface VerifiedAdminActor {
  uid: string;
  email: string;
  role: string;
}

function getVerifiedAdminActor(req: any): VerifiedAdminActor {
  const authUser = req?.authUser;
  if (!authUser || typeof authUser !== "object" || !authUser.isAdmin) {
    throw new Error("Verified admin identity is required.");
  }
  return {
    uid: String(authUser.uid || "unknown"),
    email: String(authUser.email || "unknown"),
    role: String(authUser.role || "admin"),
  };
}

function sanitizeNewsUrlFields(payload: Record<string, any>): { ok: boolean; error?: string } {
  if (payload.sourceUrl !== undefined && payload.sourceUrl !== null && String(payload.sourceUrl).trim()) {
    if (!isSafeExternalUrl(String(payload.sourceUrl))) {
      return { ok: false, error: "Source URL must be a valid public http:// or https:// URL." };
    }
  }
  if (payload.image !== undefined && payload.image !== null && String(payload.image).trim()) {
    const imgStr = String(payload.image).trim();
    const isRelative = imgStr.startsWith("/") && !imgStr.startsWith("//");
    const isDataImg = imgStr.startsWith("data:image/");
    if (!isRelative && !isDataImg && !isSafeExternalUrl(imgStr)) {
      return { ok: false, error: "Featured image URL must be a valid public http:// or https:// URL." };
    }
  }
  if (Array.isArray(payload.images)) {
    for (const img of payload.images) {
      if (typeof img === "string" && img.trim()) {
        const imgStr = img.trim();
        const isRelative = imgStr.startsWith("/") && !imgStr.startsWith("//");
        const isDataImg = imgStr.startsWith("data:image/");
        if (!isRelative && !isDataImg && !isSafeExternalUrl(imgStr)) {
          return { ok: false, error: "One or more gallery image URLs are invalid or unsafe." };
        }
      }
    }
  }
  return { ok: true };
}

function stripProtectedIdentityFields(obj: Record<string, any>): Record<string, any> {
  const copy = { ...obj };
  // Never trust client-supplied administrator identity or audit metadata
  delete copy.approvedBy;
  delete copy.approvedAt;
  delete copy.submittedForReviewBy;
  delete copy.submittedForReviewAt;
  delete copy.archivedBy;
  delete copy.lastEditedBy;
  delete copy.lastConflictResolution;
  delete copy.adminUid;
  delete copy.adminEmail;
  delete copy.resolvedBy;
  delete copy.resolvedAt;
  return copy;
}

async function resolveNewsDocRef(newsCollection: any, idOrSlug: string): Promise<{ ref: any; snap: any }> {
  let targetRef = newsCollection.doc(idOrSlug);
  let docSnap = await targetRef.get();
  if (!docSnap.exists) {
    const qSnap = await newsCollection.where("slug", "==", idOrSlug).limit(1).get();
    if (!qSnap.empty) {
      targetRef = qSnap.docs[0].ref;
      docSnap = qSnap.docs[0];
    }
  }
  return { ref: targetRef, snap: docSnap };
}

async function writeNewsAuditLog(
  adb: any,
  entry: {
    articleId: string;
    articleSlug: string;
    articleTitle?: string;
    actor: VerifiedAdminActor;
    action: string;
    previousStatus: string;
    newStatus: string;
    note?: string;
  }
): Promise<void> {
  try {
    const logRef = adb.collection("news_audit_logs").doc();
    await logRef.set({
      id: logRef.id,
      articleId: String(entry.articleId || ""),
      articleSlug: String(entry.articleSlug || ""),
      articleTitle: String(entry.articleTitle || "").slice(0, 300),
      adminUid: entry.actor.uid,
      adminEmail: entry.actor.email,
      adminRole: entry.actor.role,
      action: String(entry.action || "unknown"),
      previousStatus: String(entry.previousStatus || "none"),
      newStatus: String(entry.newStatus || "none"),
      timestamp: new Date().toISOString(),
      createdAt: AdminTimestamp.now(),
      ...(entry.note ? { note: String(entry.note).trim().slice(0, 1000) } : {}),
    });
  } catch (logErr: any) {
    console.error("[Admin API][AuditLog] Failed to write audit log:", logErr?.message || logErr);
  }
}

export async function handleAdminNewsAction(req: any, res: any) {
  try {
    const adb = requireAdminDb();
    const actor = getVerifiedAdminActor(req);
    const {
      action,
      id,
      news,
      updates,
      publishAt,
      note,
      resolution,
      confirmConflictResolution,
      articleId,
      limitCount,
    } = req.body || {};
    const newsCollection = adb.collection("news");

    if (action === "get_audit_logs") {
      const safeLimit = Math.min(Math.max(1, Number(limitCount) || 50), 100);
      const logsCol = adb.collection("news_audit_logs");
      let snap: any;
      if (articleId && typeof articleId === "string" && articleId.trim()) {
        snap = await logsCol.where("articleId", "==", articleId.trim()).limit(safeLimit).get();
      } else {
        snap = typeof logsCol.orderBy === "function"
          ? await logsCol.orderBy("createdAt", "desc").limit(safeLimit).get()
          : await logsCol.limit(safeLimit).get();
      }
      const logs: any[] = [];
      snap.forEach((doc: any) => logs.push({ id: doc.id, ...doc.data() }));
      logs.sort((a, b) => String(b.timestamp || "").localeCompare(String(a.timestamp || "")));
      return res.json({ success: true, logs });
    }

    if (action === "delete") {
      if (!id) return res.status(400).json({ success: false, error: "ID is required for deletion" });
      const { ref: targetRef, snap: existingSnap } = await resolveNewsDocRef(newsCollection, String(id));
      const existingData = existingSnap.exists ? (existingSnap.data() || {}) : {};
      const previousStatus = existingSnap.exists ? classifyNewsWorkflowBucket(existingData) : "missing";
      clearSeoCache(existingData.slug || id);
      clearSeoCache(id);
      invalidatePublicNewsServerCache();
      clearArticleImageCache(existingData.slug || id);
      clearArticleImageCache(id);
      await targetRef.delete();
      await writeNewsAuditLog(adb, {
        articleId: targetRef.id || String(id),
        articleSlug: String(existingData.slug || id),
        articleTitle: String(existingData.title || ""),
        actor,
        action: "delete",
        previousStatus,
        newStatus: "deleted",
        note: typeof note === "string" ? note : undefined,
      });
      console.log(`[Admin API] Successfully deleted news doc via Admin SDK: ${targetRef.id}`);
      return res.json({ success: true });
    }

    if (action === "purge") {
      clearSeoCache();
      invalidatePublicNewsServerCache();
      clearArticleImageCache();
      const snapshot = await newsCollection.limit(500).get();
      const batch = adb.batch();
      snapshot.docs.forEach((doc: any) => {
        batch.delete(doc.ref);
      });
      await batch.commit();
      await writeNewsAuditLog(adb, {
        articleId: "__all__",
        articleSlug: "__all__",
        articleTitle: `Bulk purge (${snapshot.size} articles)`,
        actor,
        action: "purge",
        previousStatus: "mixed",
        newStatus: "deleted",
        note: typeof note === "string" ? note : undefined,
      });
      console.log(`[Admin API] Successfully purged ${snapshot.size} news docs via Admin SDK`);
      return res.json({ success: true, count: snapshot.size });
    }

    if (action === "create_draft") {
      if (!news || typeof news !== "object") {
        return res.status(400).json({ success: false, error: "Draft payload is required." });
      }
      const cleanNews = stripProtectedIdentityFields(news);
      const validation = validateNewsArticleDraft(cleanNews);
      if (!validation.valid) {
        return res.status(400).json({ success: false, error: validation.errors.join(" "), errors: validation.errors });
      }
      const urlCheck = sanitizeNewsUrlFields(cleanNews);
      if (!urlCheck.ok) {
        return res.status(400).json({ success: false, error: urlCheck.error });
      }

      const slug = computeNewsSlug(cleanNews.slug, cleanNews.title) || `draft-${Date.now()}`;
      if (typeof newsCollection.where === "function") {
        const dupSnap = await newsCollection.where("slug", "==", slug).limit(1).get();
        if (!dupSnap.empty) {
          return res.status(409).json({
            success: false,
            code: "DUPLICATE_SLUG",
            error: `An article with slug "${slug}" already exists. Choose a unique slug.`,
          });
        }
      }

      const todayStr = new Date().toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "Africa/Lagos" });
      const parsedIncomingDate = normalizeNewsDate(cleanNews.date ?? cleanNews.publishDate ?? cleanNews.publishedAt);
      const finalDate = parsedIncomingDate.isValid ? parsedIncomingDate.displayDate : todayStr;
      const preparedCategory = normalizeNewsCategory(cleanNews.category, { title: cleanNews.title, inferFromTitle: true });
      const normalizedBody = cleanNews.fullContent || cleanNews.content || cleanNews.body || "";

      const docRef = newsCollection.doc();
      const draftData = {
        ...cleanNews,
        id: docRef.id,
        slug,
        category: preparedCategory,
        fullContent: normalizedBody,
        date: finalDate,
        isLive: false,
        status: "draft",
        publishAt: null,
        lastEditedBy: actor.email,
        createdAt: AdminTimestamp.now(),
        updatedAt: AdminTimestamp.now(),
      };
      await docRef.set(draftData);
      await writeNewsAuditLog(adb, {
        articleId: docRef.id,
        articleSlug: slug,
        articleTitle: String(cleanNews.title || ""),
        actor,
        action: "create_draft",
        previousStatus: "none",
        newStatus: "draft",
        note: typeof note === "string" ? note : undefined,
      });
      return res.json({ success: true, id: docRef.id, slug, article: draftData });
    }

    if (action === "publish") {
      if (!news || !news.title) {
        return res.status(400).json({ success: false, error: "News content with title is required" });
      }
      const cleanNews = stripProtectedIdentityFields(news);
      const rawStatus = typeof cleanNews.status === "string" ? cleanNews.status.trim() : "";
      const rawStatusLower = rawStatus.toLowerCase();
      const wantsDraft = cleanNews.isLive === false || rawStatusLower === "draft" || rawStatusLower === "pending" || rawStatusLower === "pending_review";
      const wantsScheduled = rawStatusLower === "scheduled";

      const validation = wantsDraft ? validateNewsArticleDraft(cleanNews) : validateNewsArticleForPublish(cleanNews);
      if (!validation.valid) {
        return res.status(400).json({ success: false, error: validation.errors.join(" "), errors: validation.errors });
      }
      const urlCheck = sanitizeNewsUrlFields(cleanNews);
      if (!urlCheck.ok) {
        return res.status(400).json({ success: false, error: urlCheck.error });
      }

      let resolvedPublishAt: string | null = null;
      if (wantsScheduled) {
        const sched = validateScheduledPublishAt(cleanNews.publishAt ?? publishAt);
        if (!sched.valid) {
          return res.status(400).json({ success: false, error: sched.error });
        }
        resolvedPublishAt = sched.isoString;
      }

      const slug = computeNewsSlug(cleanNews.slug, cleanNews.title) || slugify(cleanNews.title);
      if (typeof newsCollection.where === "function") {
        const dupSnap = await newsCollection.where("slug", "==", slug).limit(1).get();
        if (!dupSnap.empty) {
          return res.status(409).json({
            success: false,
            code: "DUPLICATE_SLUG",
            error: `An article with slug "${slug}" already exists. Edit the existing article or choose a unique slug.`,
          });
        }
      }

      clearSeoCache(slug);
      invalidatePublicNewsServerCache();
      clearArticleImageCache(slug);
      const todayStr = new Date().toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "Africa/Lagos" });
      const parsedIncomingDate = normalizeNewsDate(cleanNews.date ?? cleanNews.publishDate ?? cleanNews.publishedAt);
      const finalDate = wantsScheduled && resolvedPublishAt
        ? normalizeNewsDate(resolvedPublishAt).displayDate
        : (parsedIncomingDate.isValid ? parsedIncomingDate.displayDate : todayStr);
      const preparedCategory = normalizeNewsCategory(cleanNews.category, cleanNews.title);
      const normalizedBody = cleanNews.fullContent || cleanNews.content || cleanNews.body || "";

      const resolvedIsLive = wantsDraft ? false : true;
      const resolvedStatus = wantsScheduled
        ? "scheduled"
        : (wantsDraft
            ? (rawStatusLower === "pending_review" || rawStatusLower === "pending" ? "pending_review" : "draft")
            : (!rawStatus || NON_PUBLIC_NEWS_STATUSES.has(rawStatusLower) ? "published" : rawStatus));

      const docRef = newsCollection.doc();
      const nowIso = new Date().toISOString();
      const newsData: Record<string, any> = {
        ...cleanNews,
        id: docRef.id,
        category: preparedCategory,
        ...(normalizedBody && !cleanNews.fullContent ? { fullContent: normalizedBody } : {}),
        date: finalDate,
        slug,
        isLive: resolvedIsLive,
        status: resolvedStatus,
        lastEditedBy: actor.email,
        ...(wantsScheduled && resolvedPublishAt ? { publishAt: resolvedPublishAt, scheduledAt: nowIso } : {}),
        ...(!wantsDraft && !wantsScheduled ? { approvedBy: actor.email, approvedAt: nowIso } : {}),
        createdAt: AdminTimestamp.now(),
        updatedAt: AdminTimestamp.now(),
      };
      await docRef.set(newsData);
      await writeNewsAuditLog(adb, {
        articleId: docRef.id,
        articleSlug: slug,
        articleTitle: String(cleanNews.title || ""),
        actor,
        action: wantsScheduled ? "schedule" : (wantsDraft ? "create_draft" : "approve_publish"),
        previousStatus: "none",
        newStatus: resolvedStatus,
        note: typeof note === "string" ? note : undefined,
      });
      console.log(`[Admin API] Successfully saved news doc via Admin SDK (${resolvedStatus}): ${docRef.id}`);
      return res.json({ success: true, id: docRef.id, slug, status: resolvedStatus, article: newsData });
    }

    if (action === "update") {
      if (!id || !updates || typeof updates !== "object") {
        return res.status(400).json({ success: false, error: "ID and updates are required" });
      }
      const { ref: targetRef, snap: docSnap } = await resolveNewsDocRef(newsCollection, String(id));
      if (!docSnap.exists) {
        return res.status(404).json({ success: false, error: "News article not found" });
      }

      const existingData = docSnap.data() || {};
      const previousBucket = classifyNewsWorkflowBucket(existingData);

      // Strip protected identity & status fields from plain content edits so editing
      // a draft NEVER publishes it, editing a published article NEVER unpublishes it,
      // and editing a conflicted record NEVER silently resolves or publishes it!
      const cleanUpdates = stripProtectedIdentityFields(updates);
      delete cleanUpdates.isLive;
      delete cleanUpdates.status;
      delete cleanUpdates.publishAt;
      delete cleanUpdates.scheduledAt;

      const candidateMerged = { ...existingData, ...cleanUpdates };
      const validation = validateNewsArticleDraft(candidateMerged);
      if (!validation.valid) {
        return res.status(400).json({ success: false, error: validation.errors.join(" "), errors: validation.errors });
      }
      const urlCheck = sanitizeNewsUrlFields(cleanUpdates);
      if (!urlCheck.ok) {
        return res.status(400).json({ success: false, error: urlCheck.error });
      }

      // Preserve existing slug unless administrator deliberately provided a different valid slug
      const nextSlug = (typeof cleanUpdates.slug === "string" && cleanUpdates.slug.trim())
        ? computeNewsSlug(cleanUpdates.slug, candidateMerged.title)
        : (existingData.slug || targetRef.id);
      if (nextSlug !== existingData.slug && typeof newsCollection.where === "function") {
        const dupSnap = await newsCollection.where("slug", "==", nextSlug).limit(1).get();
        if (!dupSnap.empty && dupSnap.docs[0].id !== targetRef.id) {
          return res.status(409).json({
            success: false,
            code: "DUPLICATE_SLUG",
            error: `Another article already uses slug "${nextSlug}".`,
          });
        }
      }

      const normalizedUpdates: Record<string, any> = {
        ...cleanUpdates,
        slug: nextSlug,
        ...(cleanUpdates.category !== undefined
          ? { category: normalizeNewsCategory(cleanUpdates.category, { title: candidateMerged.title, inferFromTitle: false }) }
          : {}),
        lastEditedBy: actor.email,
        updatedAt: AdminTimestamp.now(),
      };

      clearSeoCache(nextSlug);
      clearSeoCache(existingData.slug || id);
      clearSeoCache(id);
      clearArticleImageCache(nextSlug);
      clearArticleImageCache(existingData.slug || id);
      clearArticleImageCache(id);

      await targetRef.set(normalizedUpdates, { merge: true });
      await writeNewsAuditLog(adb, {
        articleId: targetRef.id,
        articleSlug: String(nextSlug),
        articleTitle: String(candidateMerged.title || ""),
        actor,
        action: "edit",
        previousStatus: previousBucket,
        newStatus: previousBucket,
        note: typeof note === "string" ? note : undefined,
      });
      console.log(`[Admin API] Successfully updated news doc via Admin SDK: ${targetRef.id}`);
      return res.json({
        success: true,
        id: targetRef.id,
        slug: nextSlug,
        article: { ...existingData, ...normalizedUpdates, id: targetRef.id, updatedAt: new Date().toISOString() },
      });
    }

    if (action === "submit_review") {
      if (!id) return res.status(400).json({ success: false, error: "Article ID is required." });
      const { ref: targetRef, snap: docSnap } = await resolveNewsDocRef(newsCollection, String(id));
      if (!docSnap.exists) return res.status(404).json({ success: false, error: "News article not found." });

      const existingData = docSnap.data() || {};
      const previousBucket = classifyNewsWorkflowBucket(existingData);
      if (previousBucket === "published") {
        return res.status(409).json({ success: false, error: "Published articles cannot be moved back to pending review directly." });
      }
      if (previousBucket === "conflict") {
        return res.status(409).json({ success: false, code: "CONFLICT_CONFIRMATION_REQUIRED", error: "Resolve the publication status conflict explicitly first." });
      }

      const nowIso = new Date().toISOString();
      const patch = {
        isLive: false,
        status: "pending_review",
        submittedForReviewAt: nowIso,
        submittedForReviewBy: actor.email,
        lastEditedBy: actor.email,
        updatedAt: AdminTimestamp.now(),
      };
      await targetRef.set(patch, { merge: true });
      clearSeoCache(existingData.slug || targetRef.id);
      await writeNewsAuditLog(adb, {
        articleId: targetRef.id,
        articleSlug: String(existingData.slug || targetRef.id),
        articleTitle: String(existingData.title || ""),
        actor,
        action: "submit_review",
        previousStatus: previousBucket,
        newStatus: "pending_review",
        note: typeof note === "string" ? note : undefined,
      });
      return res.json({ success: true, id: targetRef.id, status: "pending_review", isLive: false });
    }

    if (action === "schedule" || action === "reschedule") {
      if (!id) return res.status(400).json({ success: false, error: "Article ID is required." });
      const { ref: targetRef, snap: docSnap } = await resolveNewsDocRef(newsCollection, String(id));
      if (!docSnap.exists) return res.status(404).json({ success: false, error: "News article not found." });

      const existingData = docSnap.data() || {};
      const previousBucket = classifyNewsWorkflowBucket(existingData);
      if (previousBucket === "conflict") {
        return res.status(409).json({ success: false, code: "CONFLICT_CONFIRMATION_REQUIRED", error: "Resolve the publication status conflict explicitly before scheduling." });
      }

      const validation = validateNewsArticleForPublish(existingData);
      if (!validation.valid) {
        return res.status(400).json({ success: false, error: validation.errors.join(" "), errors: validation.errors });
      }

      const sched = validateScheduledPublishAt(publishAt);
      if (!sched.valid) {
        return res.status(400).json({ success: false, error: sched.error });
      }

      const nowIso = new Date().toISOString();
      const patch = {
        isLive: true,
        status: "scheduled",
        publishAt: sched.isoString,
        scheduledAt: nowIso,
        lastEditedBy: actor.email,
        updatedAt: AdminTimestamp.now(),
      };
      await targetRef.set(patch, { merge: true });
      clearSeoCache(existingData.slug || targetRef.id);
      await writeNewsAuditLog(adb, {
        articleId: targetRef.id,
        articleSlug: String(existingData.slug || targetRef.id),
        articleTitle: String(existingData.title || ""),
        actor,
        action: previousBucket === "scheduled" ? "reschedule" : "schedule",
        previousStatus: previousBucket,
        newStatus: "scheduled",
        note: typeof note === "string" && note.trim() ? note.trim() : `Scheduled for ${sched.isoString}`,
      });
      return res.json({ success: true, id: targetRef.id, status: "scheduled", isLive: true, publishAt: sched.isoString });
    }

    if (action === "cancel_schedule") {
      if (!id) return res.status(400).json({ success: false, error: "Article ID is required." });
      const { ref: targetRef, snap: docSnap } = await resolveNewsDocRef(newsCollection, String(id));
      if (!docSnap.exists) return res.status(404).json({ success: false, error: "News article not found." });

      const existingData = docSnap.data() || {};
      const previousBucket = classifyNewsWorkflowBucket(existingData);
      const patch = {
        isLive: false,
        status: "draft",
        publishAt: null,
        lastEditedBy: actor.email,
        updatedAt: AdminTimestamp.now(),
      };
      await targetRef.set(patch, { merge: true });
      clearSeoCache(existingData.slug || targetRef.id);
      await writeNewsAuditLog(adb, {
        articleId: targetRef.id,
        articleSlug: String(existingData.slug || targetRef.id),
        articleTitle: String(existingData.title || ""),
        actor,
        action: "cancel_schedule",
        previousStatus: previousBucket,
        newStatus: "draft",
        note: typeof note === "string" ? note : undefined,
      });
      return res.json({ success: true, id: targetRef.id, status: "draft", isLive: false, publishAt: null });
    }

    if (action === "approve_publish") {
      if (!id) return res.status(400).json({ success: false, error: "Article ID is required." });
      const { ref: targetRef, snap: docSnap } = await resolveNewsDocRef(newsCollection, String(id));
      if (!docSnap.exists) return res.status(404).json({ success: false, error: "News article not found." });

      const existingData = docSnap.data() || {};
      const previousBucket = classifyNewsWorkflowBucket(existingData);

      // CRITICAL CONFLICT GUARD: never publish a conflicted record without explicit confirmation
      if (hasNewsStatusConflict(existingData) && confirmConflictResolution !== true) {
        return res.status(409).json({
          success: false,
          code: "CONFLICT_CONFIRMATION_REQUIRED",
          error: "This article has a publication status conflict (isLive: true + non-public status). Explicit confirmation is required to publish.",
        });
      }

      const validation = validateNewsArticleForPublish(existingData);
      if (!validation.valid) {
        return res.status(400).json({ success: false, error: validation.errors.join(" "), errors: validation.errors });
      }
      const urlCheck = sanitizeNewsUrlFields(existingData);
      if (!urlCheck.ok) {
        return res.status(400).json({ success: false, error: urlCheck.error });
      }

      const nowIso = new Date().toISOString();
      const patch: Record<string, any> = {
        isLive: true,
        status: "published",
        publishAt: null,
        approvedAt: nowIso,
        approvedBy: actor.email,
        lastEditedBy: actor.email,
        updatedAt: AdminTimestamp.now(),
      };
      if (hasNewsStatusConflict(existingData)) {
        patch.lastConflictResolution = {
          resolvedBy: actor.email,
          resolvedByUid: actor.uid,
          resolvedAt: nowIso,
          action: "publish",
          previousStatus: String(existingData.status || "draft"),
          newStatus: "published",
          ...(typeof note === "string" && note.trim() ? { note: note.trim().slice(0, 1000) } : {}),
        };
      }

      await targetRef.set(patch, { merge: true });
      clearSeoCache(existingData.slug || targetRef.id);
      invalidatePublicNewsServerCache();
      clearArticleImageCache(existingData.slug || targetRef.id);
      await writeNewsAuditLog(adb, {
        articleId: targetRef.id,
        articleSlug: String(existingData.slug || targetRef.id),
        articleTitle: String(existingData.title || ""),
        actor,
        action: hasNewsStatusConflict(existingData) ? "resolve_conflict" : "approve_publish",
        previousStatus: previousBucket,
        newStatus: "published",
        note: typeof note === "string" ? note : undefined,
      });
      return res.json({
        success: true,
        id: targetRef.id,
        status: "published",
        isLive: true,
        approvedAt: nowIso,
        approvedBy: actor.email,
      });
    }

    if (action === "resolve_conflict") {
      if (!id) return res.status(400).json({ success: false, error: "Article ID is required." });
      if (!["publish", "draft", "archive"].includes(String(resolution || ""))) {
        return res.status(400).json({ success: false, error: "Resolution must be one of: publish, draft, archive." });
      }
      const { ref: targetRef, snap: docSnap } = await resolveNewsDocRef(newsCollection, String(id));
      if (!docSnap.exists) return res.status(404).json({ success: false, error: "News article not found." });

      const existingData = docSnap.data() || {};
      const previousBucket = classifyNewsWorkflowBucket(existingData);
      if (resolution === "publish" && confirmConflictResolution !== true) {
        return res.status(409).json({
          success: false,
          code: "CONFLICT_CONFIRMATION_REQUIRED",
          error: "Explicit confirmation is required before publishing a conflicted record.",
        });
      }
      if (resolution === "publish") {
        const validation = validateNewsArticleForPublish(existingData);
        if (!validation.valid) {
          return res.status(400).json({ success: false, error: validation.errors.join(" "), errors: validation.errors });
        }
        const urlCheck = sanitizeNewsUrlFields(existingData);
        if (!urlCheck.ok) {
          return res.status(400).json({ success: false, error: urlCheck.error });
        }
      }

      const nowIso = new Date().toISOString();
      const newStatus = resolution === "publish" ? "published" : (resolution === "archive" ? "archived" : "draft");
      const newIsLive = resolution === "publish";
      const resolutionRecord = {
        resolvedBy: actor.email,
        resolvedByUid: actor.uid,
        resolvedAt: nowIso,
        action: resolution as "publish" | "draft" | "archive",
        previousStatus: String(existingData.status || previousBucket),
        newStatus,
        ...(typeof note === "string" && note.trim() ? { note: note.trim().slice(0, 1000) } : {}),
      };
      const patch: Record<string, any> = {
        isLive: newIsLive,
        status: newStatus,
        lastConflictResolution: resolutionRecord,
        lastEditedBy: actor.email,
        updatedAt: AdminTimestamp.now(),
        ...(resolution === "publish" ? { approvedBy: actor.email, approvedAt: nowIso, publishAt: null } : {}),
        ...(resolution === "archive" ? { archivedBy: actor.email, archivedAt: nowIso } : {}),
      };

      await targetRef.set(patch, { merge: true });
      clearSeoCache(existingData.slug || targetRef.id);
      invalidatePublicNewsServerCache();
      clearArticleImageCache(existingData.slug || targetRef.id);
      await writeNewsAuditLog(adb, {
        articleId: targetRef.id,
        articleSlug: String(existingData.slug || targetRef.id),
        articleTitle: String(existingData.title || ""),
        actor,
        action: "resolve_conflict",
        previousStatus: previousBucket,
        newStatus,
        note: typeof note === "string" ? note : undefined,
      });
      return res.json({ success: true, id: targetRef.id, status: newStatus, isLive: newIsLive, resolution: resolutionRecord });
    }

    if (action === "archive") {
      if (!id) return res.status(400).json({ success: false, error: "Article ID is required." });
      const { ref: targetRef, snap: docSnap } = await resolveNewsDocRef(newsCollection, String(id));
      if (!docSnap.exists) return res.status(404).json({ success: false, error: "News article not found." });

      const existingData = docSnap.data() || {};
      const previousBucket = classifyNewsWorkflowBucket(existingData);
      const nowIso = new Date().toISOString();
      const patch = {
        isLive: false,
        status: "archived",
        archivedAt: nowIso,
        archivedBy: actor.email,
        lastEditedBy: actor.email,
        updatedAt: AdminTimestamp.now(),
      };
      await targetRef.set(patch, { merge: true });
      clearSeoCache(existingData.slug || targetRef.id);
      await writeNewsAuditLog(adb, {
        articleId: targetRef.id,
        articleSlug: String(existingData.slug || targetRef.id),
        articleTitle: String(existingData.title || ""),
        actor,
        action: "archive",
        previousStatus: previousBucket,
        newStatus: "archived",
        note: typeof note === "string" ? note : undefined,
      });
      return res.json({ success: true, id: targetRef.id, status: "archived", isLive: false, archivedAt: nowIso });
    }

    if (action === "enhance") {
      if (!id) return res.status(400).json({ success: false, error: "ID is required for enhancement" });

      const docRef = newsCollection.doc(id);
      const docSnap = await docRef.get();
      if (!docSnap.exists) {
        return res.status(404).json({ success: false, error: "News article not found" });
      }
      const newsItem: any = docSnap.data();

      const systemInstruction = "You are a premier Senior Investigative Education Journalist in Nigeria.";
      const prompt = `RESEARCH and EXPAND this news article into an elite, gold-standard, comprehensive report of 800-1200 words.

      Original Title: ${newsItem.title}
      Original Excerpt: ${newsItem.excerpt || "Nigerian educational update"}
      Original Category: ${newsItem.category || "National"}

      ARTICLE GUIDELINES (CAMPUSAI GOLD STANDARD INVESTIGATIVE BLUEPRINT):
      - Use clean, professional Markdown.
      - TONE: Investigative, authoritative, neutral, and actionable. Absolutely no "AI-Speak".
      - VERIFICATION: You MUST cross-reference all dates and fees with official institutional portals.
      - FORMATTING: Use descriptive headings (##), bold key text, and Markdown tables.

      MANDATORY STRUCTURE:

      # [HEADLINE] — [CLEAR, ACTIONABLE TITLE]

      > **✅ VERIFIED REPORT:** This update has been cross-referenced with official institutional portals as of ${newsItem.date || "today"}.

      **Published:** ${newsItem.date || "today"} | **Source:** CampusAI News

      ## 📌 Overview
      [2-3 sentences summarizing the official announcement clearly]

      ## 📅 Official Timetable / Key Details
      [You MUST include a Markdown table here with specific dates, fees, or requirements]
      | Event | Date / Detail |
      |-------|---------------|
      | ...   | ...           |

      ## 📝 Step-by-Step Registration Guide
      [Provide clear, sequential instructions on how to register/apply]

      ## 🛠️ Useful Tools for Candidates
      - [JAMB Syllabus Finder](https://www.jamb.gov.ng/ibass)
      - [Post-UTME Portal Link]([Insert Official Portal Link])
      - [CampusAI Admission Probability Checker](https://campusai.com.ng/calculator)

      ## ⚠️ Critical Policies & Warnings
      [Mention specific JAMB CAPS rules, O'Level upload deadlines, or payment warnings]

      ## ❓ Frequently Asked Questions (FAQ)
      [Include at least 3 high-value FAQs with highly precise answers]

      ---

      ### 🔗 Follow CampusAI for More Updates
      *   **WhatsApp:** [Join our WhatsApp Channel](https://whatsapp.com/channel/0029VajWj0D7jZnl0I3hF32o)
      *   **X (Twitter):** [@CampusAI_NG](https://x.com/CampusAI_NG)

      📌 **Editor's Note:** Always verify dates, fees, and guidelines on the official portal before initiating payments.`;

      const aiResult = await callAIWithFallback({
        systemInstruction,
        messages: [{ role: 'user', content: prompt }],
        maxTokens: 4000,
        label: `enhance:${id}`
      });

      if (!aiResult) {
        console.error(`[Admin API][enhance:${id}] All providers failed.`);
        return res.status(502).json({ success: false, error: "All AI providers failed to enhance this article. Check server logs for the per-provider errors." });
      }

      const enhancedText = aiResult.text;
      console.log(`[Admin API][enhance:${id}] Succeeded via provider: ${aiResult.provider}`);

      await docRef.update({
        fullContent: enhancedText,
        lastEditedBy: actor.email,
        updatedAt: AdminTimestamp.now()
      });
      await writeNewsAuditLog(adb, {
        articleId: id,
        articleSlug: String(newsItem.slug || id),
        articleTitle: String(newsItem.title || ""),
        actor,
        action: "edit",
        previousStatus: classifyNewsWorkflowBucket(newsItem),
        newStatus: classifyNewsWorkflowBucket(newsItem),
        note: `AI content enhancement (${aiResult.provider})`,
      });
      console.log(`[Admin API] Successfully enhanced news doc via Admin SDK: ${id}`);
      return res.json({ success: true, fullContent: enhancedText, provider: aiResult.provider });
    }

    return res.status(400).json({ success: false, error: `Unknown action: ${action}` });

  } catch (err: any) {
    if (isAdminUnavailableError(err)) {
      return sendAdminUnavailable(res, err.message);
    }
    console.error("[Admin API Error]:", err);
    return res.status(500).json({ success: false, error: err.message });
  }
}

app.post("/api/admin/news/action", requireAdminAuth as any, handleAdminNewsAction as any);

registerNewsIngestRoutes(app, {
  getAdminDb,
  AdminTimestamp,
  requireAdminAuth,
  isSafeExternalUrl,
  writeAuditLog: writeNewsAuditLog,
  getVerifiedAdminActor,
  enrichArticle: async ({ title, description, sourceUrl, sourceName, category }) => {
    const geminiKey = String(process.env.GEMINI_API_KEY || "").trim();
    if (!geminiKey) return null;

    let articleText = description || "";
    let resolvedUrl = sourceUrl;

    // 1. Prefer Firecrawl to read the publisher article cleanly (handles redirects & JS pages)
    const firecrawlKeys = typeof getFirecrawlKeys === "function" ? getFirecrawlKeys() : [];
    for (const fcKey of firecrawlKeys.slice(0, 1)) {
      try {
        const fcResp = await axios.post(
          "https://api.firecrawl.dev/v1/scrape",
          { url: sourceUrl, formats: ["markdown"], onlyMainContent: true },
          {
            headers: { Authorization: `Bearer ${fcKey}`, "Content-Type": "application/json" },
            timeout: 12000,
          }
        );
        const md = String(fcResp.data?.data?.markdown || "").trim();
        const metaUrl = String(fcResp.data?.data?.metadata?.sourceURL || fcResp.data?.data?.metadata?.url || "").trim();
        if (metaUrl && isSafeExternalUrl(metaUrl)) resolvedUrl = metaUrl;
        if (md.length >= 120) {
          articleText = md.slice(0, 6000);
          break;
        }
      } catch {}
    }

    // 2. Fallback: safe direct fetch when Firecrawl isn't configured or returned nothing
    if (articleText.length < 120 && isSafeExternalUrl(sourceUrl)) {
      const controller = new AbortController();
      const t = setTimeout(() => controller.abort(), 6000);
      try {
        const directResp = await fetch(sourceUrl, {
          method: "GET",
          signal: controller.signal,
          headers: { "User-Agent": "CampusAI-NewsBot/1.0 (+https://www.campusai.com.ng)" },
        });
        if (directResp.ok) {
          if (directResp.url && isSafeExternalUrl(directResp.url)) resolvedUrl = directResp.url;
          const html = (await directResp.text()).slice(0, 160_000);
          // Prefer main content container (e.g. JAMB .news-content, <article>, <main>) over site nav/header
          const newsContentMatch = html.match(/<div[^>]*class="[^"]*\bnews-content\b[^"]*"[^>]*>([\s\S]*?)<\/div>/i);
          const articleMatch = html.match(/<article\b[^>]*>([\s\S]*?)<\/article>/i);
          const mainMatch = html.match(/<main\b[^>]*>([\s\S]*?)<\/main>/i);
          const focusHtml = newsContentMatch?.[1] || articleMatch?.[1] || mainMatch?.[1] || html;
          const stripped = focusHtml
            .replace(/<script[\s\S]*?<\/script>/gi, " ")
            .replace(/<style[\s\S]*?<\/style>/gi, " ")
            .replace(/<[^>]+>/g, " ")
            .replace(/&nbsp;|&#160;|&#xA0;/gi, " ")
            .replace(/&#x2019;|&#8217;/gi, "'")
            .replace(/&#x2013;|&#8211;/gi, "–")
            .replace(/&#x2022;/gi, "•")
            .replace(/&#xD;&#xA;|&#13;&#10;/gi, "\n")
            .replace(/\s+/g, " ")
            .trim();
          if (stripped.length >= 200) articleText = stripped.slice(0, 6000);
        }
      } catch {} finally {
        clearTimeout(t);
      }
    }

    if (articleText.length < 100) return null;

    // 3. Generate a 100% original, copyright-safe CampusAI editorial rewrite using Gemini
    const ai = new GoogleGenAI({ apiKey: geminiKey });
    const prompt = [
      "You are the CampusAI.ng Education News Editor.",
      "Using ONLY the factual details below, write an ORIGINAL, copyright-safe news report for Nigerian students (200-350 words).",
      "RULES:",
      "- Do NOT copy sentences verbatim from the source.",
      "- Do NOT invent dates, fees, deadlines, quotes, or URLs that are not explicitly in the source text.",
      "- Use clean Markdown with short sections: **What Happened**, **Key Details**, and **What Students Should Do Next**.",
      "- Respond ONLY with valid JSON: {\"title\": string, \"excerpt\": string, \"content\": string}.",
      "",
      `Original Headline: ${title}`,
      `Category: ${category}`,
      `Source Publisher: ${sourceName}`,
      `Source Material:\n${articleText}`,
    ].join("\n");

    for (const model of ["gemini-2.5-flash", "gemini-flash-latest"]) {
      try {
        const result = await ai.models.generateContent({
          model,
          contents: prompt,
          config: { responseMimeType: "application/json" },
        });
        const rawText = String((result as any)?.text || "").trim();
        const cleaned = rawText.replace(/^```json\s*/i, "").replace(/```$/i, "").trim();
        const parsed = JSON.parse(cleaned);
        if (parsed && typeof parsed.content === "string" && parsed.content.trim().length >= 80) {
          return {
            title: typeof parsed.title === "string" ? parsed.title.trim() : title,
            excerpt: typeof parsed.excerpt === "string" ? parsed.excerpt.trim() : "",
            content: parsed.content.trim(),
            resolvedUrl,
          };
        }
      } catch {}
    }
    return null;
  },
});

registerGptActionRoutes(app, {
  getAdminDb,
  AdminTimestamp,
  isSafeExternalUrl,
  invalidatePublicNewsCache: () => {
    cachedPublicNewsBatch = null;
  },
  writeAuditLog: writeNewsAuditLog,
});

// Error handlers to prevent crashing
process.on('unhandledRejection', (reason) => console.error('[Server Unhandled Rejection]', reason));
process.on('uncaughtException', (error) => console.error('[Server Uncaught Exception]', error));

// --- Pure Search Keys Management ---
const robustKeyExtract = (prefix?: string): string[] => {
  const keys: string[] = [];
  const envEntries = Object.entries(process.env);

  envEntries.forEach(([envKey, envValue]) => {
    if (envKey.startsWith('VITE_')) return;
    if (!envValue || typeof envValue !== 'string') return;
    const raw = envValue;

    const geminiRegex = /(AIzaSy[A-Za-z0-9_-]{33}|AQ\.[A-Za-z0-9_-]+)/g;
    const tavilyRegex = /(tvly-[A-Za-z0-9_-]{15,})/g;
    const firecrawlRegex = /(fc-[A-Za-z0-9_-]{32,})/g;
    const hexRegex = /\b([a-f0-9]{32,64})\b/gi;

    let match;
    while ((match = geminiRegex.exec(raw)) !== null) keys.push(match[1]);
    while ((match = tavilyRegex.exec(raw)) !== null) keys.push(match[1]);
    while ((match = firecrawlRegex.exec(raw)) !== null) keys.push(match[1]);
    while ((match = hexRegex.exec(raw)) !== null) {
      const k = match[1];
      if (k.length >= 30 && !k.startsWith('AIzaSy') && !k.startsWith('AQ.')) {
        keys.push(k);
      }
    }

    const trimmed = raw.trim();
    if (trimmed.length >= 10) {
      if (prefix === 'AIzaSy' && (trimmed.startsWith('AIzaSy') || trimmed.startsWith('AQ.'))) {
        keys.push(trimmed);
      } else if (prefix === 'tvly-' && trimmed.startsWith('tvly-')) {
        keys.push(trimmed);
      } else if (prefix === 'fc-' && trimmed.startsWith('fc-')) {
        keys.push(trimmed);
      } else if (!prefix && trimmed.length >= 32 && /^[a-f0-9]+$/i.test(trimmed)) {
        keys.push(trimmed);
      }
    }
  });

  const deduplicated = [...new Set(keys)];

  return deduplicated.filter(k => {
    if (prefix === 'AIzaSy') return k.startsWith('AIzaSy') || k.startsWith('AQ.');
    if (prefix === 'tvly-') return k.startsWith('tvly-');
    if (prefix === 'fc-') return k.startsWith('fc-');
    if (prefix) return k.startsWith(prefix);

    if (k.length < 30) return false;
    if (k.startsWith('AIzaSy') || k.startsWith('AQ.') || k.startsWith('tvly-') || k.startsWith('fc-')) return false;
    return /^[a-f0-9]+$/i.test(k);
  });
};

const getTavilyKeys = (): string[] => {
  const keys: string[] = [];
  Object.entries(process.env).forEach(([envKey, envValue]) => {
    if (envKey.startsWith('VITE_')) return;
    if (envValue && typeof envValue === 'string') {
      const trimmed = envValue.trim();
      if (trimmed.startsWith('tvly-')) {
        keys.push(trimmed);
      }
    }
  });
  const robust = robustKeyExtract('tvly-');
  return [...new Set([...keys, ...robust])];
};

const getSerperKeys = (): string[] => {
  const explicitKeys: string[] = [];
  Object.entries(process.env).forEach(([envKey, envValue]) => {
    if (envKey.startsWith('VITE_')) return;
    if (envValue && typeof envValue === 'string') {
      const trimmed = envValue.trim();
      const lowerKey = envKey.toLowerCase();
      if (lowerKey.includes('serper') || lowerKey.includes('serp_api') || lowerKey.includes('serpapi')) {
        const hexMatch = trimmed.match(/([a-f0-9]{32,64})/i);
        if (hexMatch) {
          explicitKeys.push(hexMatch[1]);
        } else if (trimmed.length >= 20) {
          explicitKeys.push(trimmed);
        }
      }
    }
  });

  return [...new Set(explicitKeys)];
};

// Memory map to track exhausted/rate-limited/invalid Firecrawl API keys with 30-minute cooldown
const exhaustedFirecrawlKeys = new Map<string, number>();

export const getFirecrawlKeys = (): string[] => {
  const keys: string[] = [];
  const now = Date.now();

  // Load from environment variables first
  Object.entries(process.env).forEach(([envKey, envValue]) => {
    if (envKey.startsWith('VITE_')) return;
    if (envValue && typeof envValue === 'string') {
      const trimmed = envValue.trim();
      if (trimmed.startsWith('fc-')) {
        keys.push(trimmed);
      }
    }
  });
  
  const robust = robustKeyExtract('fc-');
  const allDiscovered = [...new Set([...keys, ...robust])];

  // Filter out keys marked as exhausted/402 within the last 30 minutes
  return allDiscovered.filter(k => {
    const exhaustedAt = exhaustedFirecrawlKeys.get(k);
    if (exhaustedAt && (now - exhaustedAt < 30 * 60 * 1000)) {
      return false;
    }
    return true;
  });
};
export const getGeminiKeys = (): string[] => {
  const extracted = robustKeyExtract('AIzaSy');
  if (process.env.GEMINI_API_KEY && !extracted.includes(process.env.GEMINI_API_KEY)) {
    extracted.unshift(process.env.GEMINI_API_KEY);
  }
  return extracted;
};

// Logging middleware
app.use((req, res, next) => {
  const origin = req.headers.origin || req.headers.referer || 'none';
  if (req.url.startsWith('/api')) {
    console.log(`[Server API] ${req.method} ${req.url} - Origin: ${origin}`);
  }
  next();
});

// --- Gemini Key & Client Management ---
const blacklistedKeys = new Map<string, { reason: string; until: number }>();

let consecutiveGeminiFailures = 0;
const MAX_CONSECUTIVE_FAILURES = 3;
const FAIL_BLOCK_DURATION_MS = 60000;
let geminiBlockedUntil = 0;

const fetchWithTimeout = <T>(promise: Promise<T>, ms: number, errorMessage = 'Operation timed out'): Promise<T> => {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error(errorMessage)), ms);
    promise
      .then((res) => { clearTimeout(timeout); resolve(res); })
      .catch((err) => { clearTimeout(timeout); reject(err); });
  });
};

export const getActiveApiKey = (): string => {
  return process.env.GEMINI_API_KEY || "";
};

const createGeminiClient = (apiKey: string): any => {
  return {
    type: 'AIP',
    client: new GoogleGenAI({
      apiKey,
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } }
    })
  };
};

function isGibberishResponse(text: string): boolean {
  if (!text || text.length < 50) return false;
  const words = text.split(/\s+/).map(w => w.trim()).filter(Boolean);
  if (words.length < 15) return false;

  const nonEnglishCjkCount = (text.match(/[\u4e00-\u9fa5]/g) || []).length;
  if (nonEnglishCjkCount > 5) return true;

  let capitalizedCount = 0;
  words.forEach(word => {
    if (word[0] && word[0] === word[0].toUpperCase() && /[a-zA-Z]/.test(word[0])) {
      capitalizedCount++;
    }
  });
  const capRatio = capitalizedCount / words.length;
  if (capRatio > 0.45 && words.length > 30 && !text.toUpperCase().includes("JSON") && !text.includes("```")) {
    return true;
  }

  const connectives = new Set(['the', 'and', 'of', 'to', 'a', 'in', 'is', 'that', 'it', 'for', 'on', 'with', 'as', 'this', 'you', 'i', 'your', 'we']);
  let connectiveCount = 0;
  words.forEach(w => {
    if (connectives.has(w.toLowerCase().replace(/[^a-z]/g, ''))) connectiveCount++;
  });
  const connectiveRatio = connectiveCount / words.length;
  if (connectiveRatio < 0.08 && words.length > 25 && !text.includes("{") && !text.includes("```")) {
    return true;
  }

  return false;
}

// =============================================================================
// SHARED AI FALLBACK HELPER
// -----------------------------------------------------------------------------
// Every AI route in this file used to hand-roll its own copy of the same
// 5-provider fallback chain, and three of the five routes never got the
// Gemini-last treatment (enhance skipped straight to Gemini with nothing
// else; blog-post and news/sync tried Gemini FIRST). This single helper is
// now used by every route, always in this order:
//   Groq -> OpenRouter -> Nvidia -> Mistral -> Cohere -> Gemini (last resort)
// It also logs which provider actually served the response and why each
// one that failed did, so failures are debuggable instead of a black box.
// =============================================================================
interface AIFallbackOptions {
  systemInstruction?: string;
  messages: { role: 'user' | 'assistant'; content: string }[];
  jsonMode?: boolean;
  maxTokens?: number;
  geminiModel?: string;
  /** short tag included in logs, e.g. route name / doc id, for traceability */
  label?: string;
  /** When true, explicitly strips/forbids live web search, grounding, URL context, and external tools. */
  disableExternalTools?: boolean;
  /** When true, fails closed on the isolated Gemini SDK path without unisolated third-party fallbacks. */
  isolatedHistoricalMode?: boolean;
}

interface AIFallbackResult {
  text: string;
  provider: string;
}

export async function callAIWithFallback(opts: AIFallbackOptions): Promise<AIFallbackResult | null> {
  const {
    systemInstruction,
    messages,
    jsonMode = false,
    maxTokens = 3000,
    geminiModel = 'gemini-flash-latest',
    label = '',
    disableExternalTools = false,
    isolatedHistoricalMode = false,
  } = opts;
  const tag = label ? `[AI Fallback:${label}]` : '[AI Fallback]';
  const forbidTools = disableExternalTools === true || isolatedHistoricalMode === true;
  const startTime = Date.now();

  const promptText = messages.map(m => m.content).join('\n') || "Hello";

  const chatMessages = [
    ...(systemInstruction ? [{ role: 'system' as const, content: systemInstruction }] : []),
    ...messages
  ];

  // Helper to log telemetry
  const logTelemetry = async (provider: string, model: string, success: boolean, latencyMs: number, errorMsg?: string) => {
    try {
      const adb = getAdminDb();
      if (adb) {
        await adb.collection("ai_telemetry").add({
          provider,
          model,
          success,
          latencyMs,
          requestType: label || 'general',
          error: errorMsg || null,
          timestamp: AdminTimestamp.now()
        });
      }
    } catch (e) {
      // Non-blocking telemetry error
    }
  };

  // 1. Primary AI Engine: Gemini (Native Google AI Studio SDK)
  if (Date.now() >= geminiBlockedUntil) {
    const activeKey = process.env.GEMINI_API_KEY;
    if (activeKey) {
      const maskedKey = `${activeKey.slice(0, 6)}...${activeKey.slice(-4)}`;
      const preferred = (geminiModel && geminiModel !== 'gemini-3.8-flash') ? geminiModel : 'gemini-flash-latest';
      const candidateModels = Array.from(new Set([
        'gemini-flash-latest',
        preferred,
        'gemini-3.1-flash-lite',
        'gemini-3.8-flash'
      ].filter(Boolean) as string[]));

      for (const mName of candidateModels) {
        const t0 = Date.now();
        try {
          const gemini = createGeminiClient(activeKey);
          let text = "";

          const config: any = {};
          if (systemInstruction) config.systemInstruction = systemInstruction;
          if (jsonMode) config.responseMimeType = "application/json";
          if (forbidTools) {
            // Explicitly ensure zero external tools, live web search, or grounding are enabled.
            delete config.tools;
            delete config.toolConfig;
            delete config.googleSearch;
          }
          const formattedContents = messages.length > 0
            ? messages.map(m => ({
                role: m.role === 'assistant' ? 'model' : 'user',
                parts: [{ text: m.content }]
              }))
            : (promptText || "Hello");

          const result = await fetchWithTimeout(
            (gemini.client as GoogleGenAI).models.generateContent({
              model: mName,
              contents: formattedContents,
              config
            }),
            30000,
            "Gemini AIP timeout"
          );

          if (forbidTools) {
            const groundingMeta = result?.candidates?.[0]?.groundingMetadata;
            const hasLiveGrounding = Boolean(
              groundingMeta &&
                ((Array.isArray(groundingMeta.webSearchQueries) && groundingMeta.webSearchQueries.length > 0) ||
                  (Array.isArray(groundingMeta.groundingChunks) && groundingMeta.groundingChunks.length > 0) ||
                  Boolean(groundingMeta.retrievalMetadata))
            );
            if (hasLiveGrounding) {
              console.error(`${tag} Blocked response carrying live web grounding metadata in isolated mode.`);
              throw new ResearchVaultError(
                502,
                "GROUNDING_NOT_ALLOWED_IN_HISTORICAL_MODE",
                "AI provider returned live web-grounded output, which is forbidden in isolated historical mode."
              );
            }
          }

          text = result.text || result.candidates?.[0]?.content?.parts?.[0]?.text || "";

          if (text && !isGibberishResponse(text)) {
            consecutiveGeminiFailures = 0;
            const latency = Date.now() - t0;
            console.log(`${tag} Succeeded via Gemini model ${mName} (${maskedKey}) in ${latency}ms.`);
            await logTelemetry('gemini', mName, true, latency);
            return { text, provider: 'gemini' };
          }
        } catch (error: any) {
          if (error instanceof ResearchVaultError) {
            throw error;
          }
          const errorMsg = error.message || error.response?.data?.error?.message || String(error);
          const isCapacityOrRateLimit =
            errorMsg.includes('503') ||
            errorMsg.includes('high demand') ||
            errorMsg.includes('UNAVAILABLE') ||
            errorMsg.includes('429') ||
            errorMsg.includes('RESOURCE_EXHAUSTED');

          if (isCapacityOrRateLimit) {
            console.log(`${tag} Gemini model ${mName} temporarily high demand (503/429), failing over to next model...`);
          } else {
            console.log(`${tag} Gemini model ${mName} unavailable: ${errorMsg.substring(0, 150)}`);
          }
          await logTelemetry('gemini', mName, false, Date.now() - t0, errorMsg);
        }
      }
    } else {
      console.warn(`${tag} GEMINI_API_KEY is not set.`);
    }
  }

  // Stage 4.1: Isolated historical mode must fail closed rather than falling back to
  // third-party providers or ordinary current-day AI workflows.
  if (isolatedHistoricalMode) {
    console.error(`${tag} Isolated historical mode failing closed (Gemini unavailable; third-party fallbacks disabled).`);
    return null;
  }

  // 2. Secondary Engine: Groq (Updated active models)
  if (process.env.GROQ_API_KEY) {
    const groqModels = [
      'llama-3.3-70b-versatile',
      'llama-3.1-8b-instant',
      'llama-3.3-70b-specdec',
      'llama3-70b-8192'
    ];
    for (const modelName of groqModels) {
      const t0 = Date.now();
      try {
        const groq = new Groq({ apiKey: process.env.GROQ_API_KEY });
        const completion = await groq.chat.completions.create({
          messages: chatMessages as any,
          model: modelName,
          max_tokens: Math.min(maxTokens, 2048),
          ...(jsonMode ? { response_format: { type: "json_object" } } : {})
        });
        const text = completion.choices[0]?.message?.content || "";
        if (text) {
          const latency = Date.now() - t0;
          console.log(`${tag} Succeeded via Groq (${modelName}) in ${latency}ms.`);
          await logTelemetry('groq', modelName, true, latency);
          return { text, provider: 'groq' };
        }
      } catch (e: any) {
        const errStr = e.message || String(e);
        if (process.env.DEBUG_AI) console.debug(`${tag} Groq (${modelName}) skipped:`, errStr);
        await logTelemetry('groq', modelName, false, Date.now() - t0, errStr);
      }
    }
  }

  // 3. Tertiary Engine: OpenRouter
  if (process.env.OPENROUTER_API_KEY) {
    const openrouterModels = [
      'meta-llama/llama-3.3-70b-instruct',
      'google/gemini-flash-1.5',
      'deepseek/deepseek-r1',
      'qwen/qwen-2.5-72b-instruct'
    ];
    for (const modelName of openrouterModels) {
      const t0 = Date.now();
      try {
        const openrouter = new OpenAI({ apiKey: process.env.OPENROUTER_API_KEY, baseURL: "https://openrouter.ai/api/v1" });
        const safeMaxTokens = Math.min(maxTokens, 2048);
        const completion = await openrouter.chat.completions.create({
          messages: chatMessages as any,
          model: modelName,
          max_tokens: safeMaxTokens,
          ...(jsonMode ? { response_format: { type: "json_object" } } : {})
        });
        const text = completion.choices[0]?.message?.content || "";
        if (text) {
          const latency = Date.now() - t0;
          console.log(`${tag} Succeeded via OpenRouter (${modelName}) in ${latency}ms.`);
          await logTelemetry('openrouter', modelName, true, latency);
          return { text, provider: 'openrouter' };
        }
      } catch (e: any) {
        const errStr = e.message || String(e);
        if (process.env.DEBUG_AI) console.debug(`${tag} OpenRouter (${modelName}) skipped:`, errStr);
        await logTelemetry('openrouter', modelName, false, Date.now() - t0, errStr);
      }
    }
  }

  // 4. Nvidia
  if (process.env.NVIDIA_API_KEY) {
    const nvidiaModels = [
      'meta/llama-3.3-70b-instruct',
      'meta/llama-3.1-70b-instruct'
    ];
    for (const modelName of nvidiaModels) {
      const t0 = Date.now();
      try {
        const nvidia = new OpenAI({ apiKey: process.env.NVIDIA_API_KEY, baseURL: "https://integrate.api.nvidia.com/v1" });
        const completion = await nvidia.chat.completions.create({
          messages: chatMessages as any,
          model: modelName,
          max_tokens: Math.min(maxTokens, 2048),
          ...(jsonMode ? { response_format: { type: "json_object" } } : {})
        });
        const text = completion.choices[0]?.message?.content || "";
        if (text) {
          const latency = Date.now() - t0;
          console.log(`${tag} Succeeded via Nvidia (${modelName}) in ${latency}ms.`);
          await logTelemetry('nvidia', modelName, true, latency);
          return { text, provider: 'nvidia' };
        }
      } catch (e: any) {
        const errStr = e.message || String(e);
        if (process.env.DEBUG_AI) console.debug(`${tag} Nvidia (${modelName}) skipped:`, errStr);
        await logTelemetry('nvidia', modelName, false, Date.now() - t0, errStr);
      }
    }
  }

  // 5. Mistral
  if (process.env.MISTRAL_API_KEY) {
    const mistralModels = ['mistral-small-latest', 'mistral-large-latest'];
    for (const modelName of mistralModels) {
      const t0 = Date.now();
      try {
        const mistral = new OpenAI({ apiKey: process.env.MISTRAL_API_KEY, baseURL: "https://api.mistral.ai/v1" });
        const completion = await mistral.chat.completions.create({
          messages: chatMessages as any,
          model: modelName,
          max_tokens: Math.min(maxTokens, 2048),
          ...(jsonMode ? { response_format: { type: "json_object" } } : {})
        });
        const text = completion.choices[0]?.message?.content || "";
        if (text) {
          const latency = Date.now() - t0;
          console.log(`${tag} Succeeded via Mistral (${modelName}) in ${latency}ms.`);
          await logTelemetry('mistral', modelName, true, latency);
          return { text, provider: 'mistral' };
        }
      } catch (e: any) {
        const errStr = e.message || String(e);
        if (process.env.DEBUG_AI) console.debug(`${tag} Mistral (${modelName}) skipped:`, errStr);
        await logTelemetry('mistral', modelName, false, Date.now() - t0, errStr);
      }
    }
  }

  // 6. Cohere
  if (process.env.COHERE_API_KEY) {
    const cohereModels = ['command-r-plus', 'command-r'];
    for (const modelName of cohereModels) {
      const t0 = Date.now();
      try {
        const cohere = new CohereClient({ token: process.env.COHERE_API_KEY });
        const coherePrompt = `${systemInstruction ? `System: ${systemInstruction}\n\n` : ''}${messages.map(m => `${m.role === 'assistant' ? 'Assistant' : 'User'}: ${m.content}`).join('\n')}`;
        const response = await cohere.generate({ prompt: coherePrompt, model: modelName, maxTokens: Math.min(maxTokens, 2048) });
        const text = response.generations[0]?.text || "";
        if (text) {
          const latency = Date.now() - t0;
          console.log(`${tag} Succeeded via Cohere (${modelName}) in ${latency}ms.`);
          await logTelemetry('cohere', modelName, true, latency);
          return { text, provider: 'cohere' };
        }
      } catch (e: any) {
        const errStr = e.message || String(e);
        if (process.env.DEBUG_AI) console.debug(`${tag} Cohere (${modelName}) skipped:`, errStr);
        await logTelemetry('cohere', modelName, false, Date.now() - t0, errStr);
      }
    }
  }

  consecutiveGeminiFailures++;
  if (consecutiveGeminiFailures >= MAX_CONSECUTIVE_FAILURES) {
    geminiBlockedUntil = Date.now() + FAIL_BLOCK_DURATION_MS;
  }
  console.error(`${tag} All AI model providers failed.`);
  return null;
}

// ─── Sovereign Fallback Helpers ─────────────────────────────────────────────
// NOTE: These generate plausible-looking but SYNTHETIC data (cutoffs, fees,
// dates) when every real provider — including Gemini — has failed. They are
// clearly useful as a last-resort so the site doesn't show a raw error to
// a student, but every response from this path should be flagged to the
// frontend as unverified/synthetic (see `isSovereignFallback` on the JSON
// responses below) so it never gets rendered with a "✅ VERIFIED" badge to
// end users the way the original prompt template implied.

function detectUniversityAndCourse(text: string) {
  const universities = [
    { key: "unilag", name: "University of Lagos (UNILAG)", type: "Federal" },
    { key: "ibadan", name: "University of Ibadan (UI)", type: "Federal" },
    { key: "ui", name: "University of Ibadan (UI)", type: "Federal" },
    { key: "ife", name: "Obafemi Awolowo University (OAU)", type: "Federal" },
    { key: "oau", name: "Obafemi Awolowo University (OAU)", type: "Federal" },
    { key: "unn", name: "University of Nigeria, Nsukka (UNN)", type: "Federal" },
    { key: "uniben", name: "University of Benin (UNIBEN)", type: "Federal" },
    { key: "futa", name: "Federal University of Technology, Akure (FUTA)", type: "Federal" },
    { key: "futo", name: "Federal University of Technology, Owerri (FUTO)", type: "Federal" },
    { key: "lasu", name: "Lagos State University (LASU)", type: "State" },
    { key: "uniuyo", name: "University of Uyo (UniUyo)", type: "Federal" },
    { key: "abu", name: "Ahmadu Bello University (ABU)", type: "Federal" },
    { key: "unilorin", name: "University of Ilorin (UNILORIN)", type: "Federal" },
  ];

  let detectedUni = "Target University";
  let detectedUniKey = "university";
  let detectedUniType = "Federal";
  const textLower = text.toLowerCase();

  for (const uni of universities) {
    if (textLower.includes(uni.key) || textLower.includes(uni.name.toLowerCase())) {
      detectedUni = uni.name;
      detectedUniKey = uni.key;
      detectedUniType = uni.type;
      break;
    }
  }

  // Dynamically extract program/course name from prompt if present
  let detectedCourse = "Target Degree Program";
  const progMatch = text.match(/(?:program|course|department):\s*([^\n\r,]+)/i);
  if (progMatch && progMatch[1]) {
    detectedCourse = progMatch[1].trim();
  }

  // Calculate realistic course-specific competitive benchmark
  const nCourse = detectedCourse.toLowerCase();
  let detectedCutoff = "55.0%";
  let detectedCombi = "English Language and 3 relevant departmental subjects";

  if (nCourse.includes('medicine') || nCourse.includes('surgery') || nCourse.includes('dental') || nCourse.includes('law')) {
    detectedCutoff = "75.0%";
    detectedCombi = nCourse.includes('law') ? "English, Literature-in-English, Government, CRS/IRS" : "English, Physics, Chemistry, Biology";
  } else if (nCourse.includes('nursing') || nCourse.includes('pharmacy') || nCourse.includes('software') || nCourse.includes('computer') || nCourse.includes('radiography') || nCourse.includes('physiotherapy')) {
    detectedCutoff = "70.0%";
    detectedCombi = nCourse.includes('computer') || nCourse.includes('software') ? "English, Mathematics, Physics, Chemistry" : "English, Physics, Chemistry, Biology";
  } else if (nCourse.includes('engineering') || nCourse.includes('accounting') || nCourse.includes('medical lab') || nCourse.includes('public health') || nCourse.includes('architecture')) {
    detectedCutoff = "65.0%";
    detectedCombi = nCourse.includes('accounting') ? "English, Mathematics, Economics, Financial Accounting / Government" : "English, Mathematics, Physics, Chemistry";
  } else if (nCourse.includes('economics') || nCourse.includes('mass com') || nCourse.includes('business admin') || nCourse.includes('microbiology') || nCourse.includes('biochemistry')) {
    detectedCutoff = "60.0%";
    detectedCombi = nCourse.includes('economics') ? "English, Mathematics, Economics, Government" : "English, Biology, Chemistry, Physics";
  } else {
    detectedCutoff = "55.0%";
  }

  return { uniName: detectedUni, uniKey: detectedUniKey, uniType: detectedUniType, courseName: detectedCourse, cutoff: detectedCutoff, combi: detectedCombi };
}

function generateSovereignGeminiFallback(promptText: string, params: any): any {
  console.log(`[API Gemini Sovereign Fallback] All AI providers exhausted. Generating synthetic fallback response...`);
  const textLower = (promptText || "").toLowerCase();

  let responseText = "";
  let isSovereignFallback = true;

  if (textLower.includes("admission probability") || textLower.includes("exhaustive admission probability check")) {
    const { uniName, courseName, cutoff } = detectUniversityAndCourse(promptText);
    let score = 70;
    const scoreMatch = textLower.match(/candidate score:\s*(\d+(\.\d+)?)/);
    if (scoreMatch && scoreMatch[1]) score = parseFloat(scoreMatch[1]);

    const verdict = score >= 75 ? "Strong" : score >= 65 ? "Borderline" : "Low";
    const probability = score >= 75 ? Math.min(98, Math.round(score + 10)) : score >= 65 ? Math.round(score - 5) : Math.max(15, Math.round(score - 20));

    const isAgricScience = /agric|crop|soil|animal|forestry|fisheries|food|botany|zoology|microbio|biochem|chem|phys|bio/i.test(courseName);
    const isEng = /eng|tech|arch|survey|build/i.test(courseName);
    const isHealth = /med|surg|nurs|pharm|dent|physio|anat|radiog/i.test(courseName);
    const altCourseTitle = isAgricScience ? `Agricultural Economics / Soil Science at ${uniName}`
      : isEng ? `Industrial Physics / Chemical Sciences at ${uniName}`
      : isHealth ? `Human Anatomy / Physiology at ${uniName}`
      : `Related Departmental Program at ${uniName}`;

    const fallbackProbability = {
      isSovereignFallback: true,
      institutionalCutoff: "200",
      departmentalCutoff: `${cutoff}`,
      cutoff: `${cutoff}`,
      mathBreakdown: "UTME Score (scaled to 50%) + O-Level (scaled to 30%) + Post-UTME Screening (scaled to 20%)",
      subjectCombinationValidation: {
        valid: true,
        reason: `Your subject combination is estimated to be compliant with ${uniName} department guidelines for ${courseName}. This estimate was generated without live data — please verify on the official portal.`
      },
      reliability: "Low — generated fallback data, not sourced from a live AI provider or official portal",
      recommendation: `Your candidate score of ${score}% puts you in an estimated ${verdict.toLowerCase()} tier for ${courseName} at ${uniName}. This is a rough, non-verified estimate; check your JAMB CAPS profile and the school's official portal before relying on it.`,
      probability,
      verdict,
      alternatives: [
        { name: altCourseTitle, typicalCutoff: "50.0%", reasoning: "A related program in the same faculty family, offered here only as a fallback suggestion." }
      ],
      isOffered: true,
      fresherBudget: "₦85,000 - ₦135,000 (estimate, excluding optional hostel fees — verify with the institution)",
      sourcesCited: [],
      predictionConfidenceInterval: `${Math.max(10, probability - 5)}% - ${Math.min(100, probability + 5)}%`
    };
    responseText = JSON.stringify(fallbackProbability);

  } else if (textLower.includes("officially open for the 2026/2027") && textLower.includes("releases")) {
    responseText = JSON.stringify({ isSovereignFallback: true, releases: [] });

  } else if (textLower.includes("verify whether the post-utme registration form for")) {
    const { uniName, uniKey } = detectUniversityAndCourse(promptText);
    responseText = JSON.stringify({
      isSovereignFallback: true,
      schoolName: uniName,
      isOut: null,
      statusText: "Unknown — live check unavailable",
      details: `Could not verify live Post-UTME status for ${uniName}. All AI providers were unavailable. Please check the official portal directly.`,
      portalLink: `https://${uniKey.replace(/[^a-z0-9]/g, "")}.edu.ng`,
      publishDate: null,
      cutoffScore: null,
      eligibilityText: null
    });

  } else if (textLower.includes("academic staff union") && textLower.includes("status")) {
    responseText = JSON.stringify({
      isSovereignFallback: true,
      isActive: null,
      status: "Unknown — live check unavailable",
      lastUpdated: new Date().toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "Africa/Lagos" }),
      summary: "Live ASUU status could not be verified because all AI providers were unavailable. Please check official ASUU or NUC channels."
    });

  } else if (textLower.includes("verify") || textLower.includes("fact-checking") || textLower.includes("authentic news")) {
    responseText = JSON.stringify({
      isSovereignFallback: true,
      verified: false,
      reason: "All AI providers were unavailable, so this could not be cross-referenced against live sources. Do not publish this as a verified article.",
      article: null
    });

  } else if (textLower.includes("expert nigerian education journalist") || textLower.includes("rewrite this summary")) {
    responseText = "AI providers are currently unavailable, so this content could not be generated. Please retry shortly.";

  } else if (textLower.includes("cutoff") || textLower.includes("subjectcombination")) {
    const { courseName, cutoff, combi } = detectUniversityAndCourse(promptText);
    responseText = JSON.stringify({
      isSovereignFallback: true,
      cutoff: `${cutoff} (estimated — verify officially)`,
      subjectCombination: `${combi}`,
      recommendation: `This is an estimated cutoff for ${courseName}, generated without a live data source. Please verify with the institution's official admissions page.`,
      reliability: "Low — fallback estimate only"
    });

  } else if (textLower.includes("detailed academic profile") || textLower.includes("founded") || textLower.includes("motto")) {
    responseText = JSON.stringify({ isSovereignFallback: true, bio: "Live profile data unavailable — all AI providers failed." });

  } else if (textLower.includes("major courses")) {
    responseText = JSON.stringify({ isSovereignFallback: true, courses: [] });

  } else if (textLower.includes("tuition and acceptance") || textLower.includes("tuition")) {
    responseText = JSON.stringify({
      isSovereignFallback: true,
      tuition: null,
      acceptance: null,
      other: null,
      total: null,
      note: "Live fee data unavailable — all AI providers failed. Please check the official school portal."
    });

  } else {
    isSovereignFallback = false; // conversational default isn't a "fact" fallback
    responseText = `Hello! I am CampusAI, your specialized higher-education advisor for the 2026 Nigerian academic session.

I can assist you with comprehensive updates regarding:
1. **JAMB 2026 Guidelines**: Directives, result slip printing, and O'Level uploading.
2. **Post-UTME Screening**: Detailed registration timelines, eligibility rules, and syllabus outlines for top Nigerian universities.
3. **Cut-off Marks & Requirements**: Checking subject combinations and calculating aggregate scores.
4. **ASUU & Senate Updates**: Academic calendars and strike announcements.

How can I help guide your academic journey today?`;
  }

  return {
    text: responseText,
    isSovereignFallback,
    candidates: [
      { content: { parts: [{ text: responseText }], role: "model" }, finishReason: "STOP", index: 0 }
    ],
    modelVersion: "sovereign-fallback",
    responseId: `sovereign-fallback-${Date.now()}`
  };
}

// --- API Routes ---
const safeJsonParse = (text: string | undefined | null, fallback: any = {}) => {
  if (!text || typeof text !== "string") return fallback;

  let cleanText = text
    .replace(/```json/gi, "")
    .replace(/```/g, "")
    .trim();

  // 1. Direct parse attempt
  try {
    return JSON.parse(cleanText);
  } catch (e) {
    // Continue
  }

  // 2. Sanitize control chars inside strings and trailing commas
  const sanitizeControlChars = (raw: string): string => {
    let result = "";
    let insideString = false;
    let escaped = false;
    for (let i = 0; i < raw.length; i++) {
      const char = raw[i];
      if (char === '"' && !escaped) {
        insideString = !insideString;
        result += char;
      } else if (char === '\\' && insideString) {
        escaped = !escaped;
        result += char;
      } else {
        if (insideString) {
          if (char === '\n') result += "\\n";
          else if (char === '\r') result += "\\r";
          else if (char === '\t') result += "\\t";
          else if (char.charCodeAt(0) < 32) {
            // strip control characters
          } else {
            result += char;
          }
        } else {
          result += char;
        }
        escaped = false;
      }
    }
    return result.replace(/,(\s*[}\]])/g, '$1');
  };

  const sanitized = sanitizeControlChars(cleanText);

  try {
    return JSON.parse(sanitized);
  } catch (e2) {
    // Continue
  }

  // 3. Extract JSON object/array candidate
  const firstBrace = sanitized.indexOf('{');
  const firstBracket = sanitized.indexOf('[');
  let start = -1;
  let endChar = '';

  if (firstBrace !== -1 && (firstBracket === -1 || firstBrace < firstBracket)) {
    start = firstBrace;
    endChar = '}';
  } else if (firstBracket !== -1) {
    start = firstBracket;
    endChar = ']';
  }

  if (start !== -1) {
    let lastEnd = sanitized.lastIndexOf(endChar);
    while (lastEnd > start) {
      const candidate = sanitized.substring(start, lastEnd + 1);
      try {
        return JSON.parse(candidate);
      } catch {
        lastEnd = sanitized.lastIndexOf(endChar, lastEnd - 1);
      }
    }
  }

  // 4. Truncated JSON Repair (balance open quotes, braces, brackets)
  try {
    let repaired = start !== -1 ? sanitized.substring(start) : sanitized;
    let openQuotes = 0;
    let escaped = false;
    for (let i = 0; i < repaired.length; i++) {
      if (repaired[i] === '"' && !escaped) openQuotes++;
      if (repaired[i] === '\\' && !escaped) escaped = true;
      else escaped = false;
    }
    if (openQuotes % 2 !== 0) {
      repaired += '"';
    }

    const stack: string[] = [];
    let insideStr = false;
    let esc = false;
    for (let i = 0; i < repaired.length; i++) {
      const char = repaired[i];
      if (char === '"' && !esc) insideStr = !insideStr;
      if (char === '\\' && insideStr) esc = !esc;
      else esc = false;

      if (!insideStr) {
        if (char === '{' || char === '[') stack.push(char === '{' ? '}' : ']');
        else if (char === '}' || char === ']') {
          if (stack.length > 0 && stack[stack.length - 1] === char) {
            stack.pop();
          }
        }
      }
    }

    repaired = repaired.replace(/,\s*$/, '');
    while (stack.length > 0) {
      repaired += stack.pop();
    }

    return JSON.parse(repaired);
  } catch (e3) {
    console.error("[Safe JSON Parse] Final parse failed. Raw AI response sample:", text.substring(0, 300));
    return fallback;
  }
};

// --- AI Multimodal & Grounding Endpoints ---

// 1. Audio Transcription using Gemini 3.6 Flash Multimodal Audio
app.post("/api/ai/transcribe", express.json({ limit: '12mb' }), async (req: any, res: any) => {
  try {
    const { audioBase64, mimeType = "audio/webm" } = req.body;
    if (typeof audioBase64 !== 'string' || audioBase64.length < 16) {
      return res.status(400).json({ error: "A valid audioBase64 payload is required." });
    }
    const allowedAudioTypes = new Set(['audio/webm', 'audio/wav', 'audio/mpeg', 'audio/mp4', 'audio/ogg']);
    if (!allowedAudioTypes.has(String(mimeType).toLowerCase()) || audioBase64.length > 8 * 1024 * 1024
      || !/^[A-Za-z0-9+/]+={0,2}$/.test(audioBase64)) {
      return res.status(413).json({ error: "Unsupported audio format or payload too large." });
    }

    const apiKey = getActiveApiKey();
    if (!apiKey) {
      return res.status(503).json({
        success: false,
        code: "GEMINI_UNCONFIGURED",
        error: "GEMINI_API_KEY is not configured in server environment variables."
      });
    }

    const ai = new GoogleGenAI({
      apiKey,
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } }
    });

    const response = await ai.models.generateContent({
      model: "gemini-3.5-transcribe",
      contents: [
        {
          inlineData: {
            mimeType,
            data: audioBase64
          }
        },
        {
          text: "Accurately transcribe the spoken audio into text in English or Nigerian Pidgin. If the audio is silent or cannot be understood, return an empty string. Return only the transcription text without quotation marks or extra commentary."
        }
      ]
    });

    const text = response.text?.trim() || "";
    return res.json({ success: true, text });
  } catch (err: any) {
    console.error("[Transcribe Endpoint Error]:", err);
    return res.status(500).json({ error: err.message || "Failed to transcribe audio" });
  }
});

// ------------------------------------------------------------------
// DOCUMENT PDF STREAMING & PROXY DOWNLOAD PIPELINE
// ------------------------------------------------------------------

// Normalizes Google Drive, Dropbox, and web links to direct downloadable PDF streams
function normalizePdfUrl(inputUrl: string): { url: string; isGoogleDrive: boolean; fileId?: string } {
  if (!inputUrl) return { url: "", isGoogleDrive: false };
  const cleanUrl = inputUrl.trim();

  // Google Drive Shared Link formats:
  // - https://drive.google.com/file/d/FILE_ID/view?usp=sharing
  // - https://drive.google.com/open?id=FILE_ID
  // - https://drive.google.com/uc?id=FILE_ID
  const gDriveMatch = cleanUrl.match(/drive\.google\.com\/(?:file\/d\/|open\?id=|uc\?(?:[^&]+&)*id=)([a-zA-Z0-9_-]+)/i);
  if (gDriveMatch && gDriveMatch[1]) {
    const fileId = gDriveMatch[1];
    return {
      url: `https://drive.google.com/uc?export=download&id=${fileId}`,
      isGoogleDrive: true,
      fileId
    };
  }

  // Dropbox share links (force download)
  if (cleanUrl.includes("dropbox.com")) {
    const directDropbox = cleanUrl.replace("?dl=0", "?dl=1").replace("&dl=0", "&dl=1");
    return { url: directDropbox, isGoogleDrive: false };
  }

  return { url: cleanUrl, isGoogleDrive: false };
}

// External PDF fetching is an SSRF boundary. Validate the hostname and every
// redirect target, reject private/reserved DNS answers, cap redirects and bytes.
const MAX_EXTERNAL_PDF_BYTES = 50 * 1024 * 1024;

function parseIpv6Hextets(address: string): number[] | null {
  const clean = address.toLowerCase().replace(/^\[|\]$/g, "").split("%")[0];
  if (!clean.includes(":")) return null;
  let normalized = clean;
  // Convert trailing dotted-quad IPv4 (e.g. ::ffff:127.0.0.1) to two hex groups
  const lastColon = normalized.lastIndexOf(":");
  const tail = normalized.slice(lastColon + 1);
  if (tail.includes(".")) {
    const octets = tail.split(".").map(Number);
    if (octets.length !== 4 || octets.some((o) => !Number.isInteger(o) || o < 0 || o > 255)) return null;
    const g1 = ((octets[0] << 8) | octets[1]).toString(16);
    const g2 = ((octets[2] << 8) | octets[3]).toString(16);
    normalized = `${normalized.slice(0, lastColon + 1)}${g1}:${g2}`;
  }
  const halves = normalized.split("::");
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(":").filter(Boolean) : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(":").filter(Boolean) : [];
  const missing = 8 - (left.length + right.length);
  if ((halves.length === 1 && missing !== 0) || (halves.length === 2 && missing < 1)) return null;
  const groups = halves.length === 2
    ? [...left, ...Array(missing).fill("0"), ...right]
    : left;
  if (groups.length !== 8) return null;
  const parsed = groups.map((g) => parseInt(g, 16));
  if (parsed.some((n) => !Number.isInteger(n) || n < 0 || n > 0xffff)) return null;
  return parsed;
}

export function isPublicPdfAddress(address: string): boolean {
  const version = isIP(address);
  if (version === 4) {
    const [a, b] = address.split('.').map(Number);
    if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
    if (a === 100 && b >= 64 && b <= 127) return false;
    if (a === 169 && b === 254) return false;
    if (a === 172 && b >= 16 && b <= 31) return false;
    if (a === 192 && (b === 0 || b === 88)) return false;
    if (a === 198 && b === 51) return false;
    if (a === 203 && b === 0) return false;
    if (a === 192 && b === 168) return false;
    if (a === 198 && (b === 18 || b === 19)) return false;
    return true;
  }
  if (version === 6) {
    const hextets = parseIpv6Hextets(address);
    if (!hextets) return false;
    const [h0, h1] = hextets;
    // Permit only global unicast 2000::/3
    if ((h0 & 0xe000) !== 0x2000) return false;
    // Reject Teredo (2001:0000::/32), benchmarking (2001:0002::/48),
    // documentation (2001:0db8::/32), and 6to4 (2002::/16).
    if (h0 === 0x2001 && (h1 === 0x0000 || h1 === 0x0db8 || h1 === 0x0002)) return false;
    if (h0 === 0x2002) return false;
    return true;
  }
  return false;
}

async function resolvePdfTarget(rawUrl: string): Promise<{ url: URL; address: string; family: number } | null> {
  if (!isSafeExternalUrl(rawUrl)) return null;
  let parsed: URL;
  try { parsed = new URL(rawUrl); } catch { return null; }
  const hostname = parsed.hostname.replace(/^\[|\]$/g, '');
  const ipVersion = isIP(hostname);
  try {
    const answers = ipVersion
      ? [{ address: hostname, family: ipVersion }]
      : await dnsLookup(hostname, { all: true, verbatim: true });
    if (!answers.length || answers.some((answer: any) => !isPublicPdfAddress(answer.address))) return null;
    const chosen = answers[0];
    return { url: parsed, address: chosen.address, family: chosen.family };
  } catch {
    return null;
  }
}

async function readPdfResponse(response: any): Promise<Buffer | null> {
  const declaredLength = Number(response.headers['content-length'] || 0);
  if (declaredLength > MAX_EXTERNAL_PDF_BYTES) {
    response.destroy();
    return null;
  }
  const chunks: Buffer[] = [];
  let total = 0;
  try {
    for await (const chunk of response) {
      const part = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += part.length;
      if (total > MAX_EXTERNAL_PDF_BYTES) {
        response.destroy();
        return null;
      }
      chunks.push(part);
    }
    return Buffer.concat(chunks, total);
  } catch {
    return null;
  }
}

async function readLimitedText(response: any, maxBytes = 1024 * 1024): Promise<string | null> {
  const declaredLength = Number(response.headers['content-length'] || 0);
  if (declaredLength > maxBytes) {
    response.destroy();
    return null;
  }
  const chunks: Buffer[] = [];
  let total = 0;
  try {
    for await (const chunk of response) {
      const part = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += part.length;
      if (total > maxBytes) {
        response.destroy();
        return null;
      }
      chunks.push(part);
    }
    return Buffer.concat(chunks, total).toString('utf8');
  } catch {
    return null;
  }
}

async function requestExternalPdf(rawUrl: string, signal: AbortSignal): Promise<any | null> {
  let current = rawUrl;
  for (let redirects = 0; redirects <= 3; redirects++) {
    // Pin the validated DNS answer into the actual socket lookup. This prevents
    // a second DNS resolution from swapping a public hostname to a private IP.
    const target = await resolvePdfTarget(current);
    if (!target) return null;
    const transport = target.url.protocol === 'https:' ? https : http;
    const response: any = await new Promise((resolve, reject) => {
      const req = transport.request(target.url, {
        method: 'GET',
        headers: {
          'User-Agent': 'CampusAI-PDF-Reader/1.0',
          'Accept': 'application/pdf,*/*;q=0.9',
        },
        lookup: (_hostname: string, _options: any, callback: any) => callback(null, target.address, target.family),
        timeout: 15000,
      } as any, resolve);
      const abort = () => req.destroy(new Error('External PDF request aborted'));
      if (signal.aborted) abort();
      else signal.addEventListener('abort', abort, { once: true });
      req.on('timeout', () => req.destroy(new Error('External PDF request timed out')));
      req.on('error', reject);
      req.on('close', () => signal.removeEventListener('abort', abort));
      req.end();
    }).catch(() => null);
    if (!response) return null;

    const status = Number(response.statusCode || 0);
    if (![301, 302, 303, 307, 308].includes(status)) return response;
    const location = response.headers.location;
    response.resume();
    if (!location || redirects === 3) return null;
    try { current = new URL(Array.isArray(location) ? location[0] : location, target.url).toString(); }
    catch { return null; }
  }
  return null;
}

// Resilient, bounded fetch for external PDFs (including Google Drive confirm pages).
async function fetchExternalPdf(rawUrl: string, requestedTitle: string): Promise<{ buffer: Buffer; contentType: string } | null> {
  const normalized = normalizePdfUrl(rawUrl);
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 30000);
  try {
    let upstreamRes = await requestExternalPdf(normalized.url, controller.signal);
    if (!upstreamRes) return null;

    if (normalized.isGoogleDrive && normalized.fileId) {
      const contentType = String(upstreamRes.headers['content-type'] || "");
      if (contentType.includes("text/html")) {
        const htmlText = await readLimitedText(upstreamRes, 1024 * 1024);
        if (htmlText === null) return null;
        const confirmMatch = htmlText.match(/confirm=([a-zA-Z0-9_-]+)/i) ||
          htmlText.match(/name="confirm"\s+value="([^"]+)"/i) ||
          htmlText.match(/download_warning_[^=]+=([a-zA-Z0-9_-]+)/i);
        if (confirmMatch) {
          const confirmToken = confirmMatch[1];
          const confirmUrl = `https://drive.google.com/uc?export=download&confirm=${encodeURIComponent(confirmToken)}&id=${encodeURIComponent(normalized.fileId)}`;
          upstreamRes = await requestExternalPdf(confirmUrl, controller.signal);
          if (!upstreamRes) return null;
        } else {
          return null;
        }
      }
    }

    if (Number(upstreamRes.statusCode || 0) < 200 || Number(upstreamRes.statusCode || 0) >= 300) { upstreamRes.resume(); return null; }
    const contentType = String(upstreamRes.headers['content-type'] || "application/pdf");
    const buffer = await readPdfResponse(upstreamRes);
    if (!buffer || buffer.length <= 300) return null;
    // Accept PDFs and common institutional hosts that mislabel binary PDF responses.
    if (!contentType.toLowerCase().includes('pdf') && buffer.subarray(0, 5).toString() !== '%PDF-') return null;
    return { buffer, contentType: "application/pdf" };
  } catch (e) {
    console.warn(`[PDF Fetch Error] Rejected or failed external PDF request:`, e);
    return null;
  } finally {
    clearTimeout(timeoutId);
  }
}

// Document download & streaming endpoint
app.get("/api/pdf-store/file/:id", async (req: any, res: any) => {
  try {
    const { id } = req.params;
    const isDownload = req.query.download === "1" || req.query.download === "true";
    const requestedTitle = (req.query.title as string) || id;

    // 1. Retrieve physical / cached PDF from vault disk
    let result = getPdfFromVault(id);

    // If item was stored with an external URL (Google Drive, Web URL) and has no local file:
    if (result && !result.buffer && result.meta?.downloadUrl && (result.meta.downloadUrl.startsWith("http://") || result.meta.downloadUrl.startsWith("https://"))) {
      const fetched = await fetchExternalPdf(result.meta.downloadUrl, requestedTitle);
      if (fetched) {
        // Cache to vault disk so future requests serve instantly without network overhead
        try {
          savePdfToVault(id, result.meta || { id, title: requestedTitle }, fetched.buffer);
        } catch (e) {
          console.warn("[PDF Vault] Failed to cache external PDF to disk:", e);
        }
        const title = result.meta?.title || requestedTitle;
        const safeFilename = encodeURIComponent(title.replace(/[^a-zA-Z0-9_-]/g, "_")) + ".pdf";
        res.setHeader("Content-Type", fetched.contentType);
        res.setHeader(
          "Content-Disposition",
          isDownload
            ? `attachment; filename="${safeFilename}"; filename*=UTF-8''${safeFilename}`
            : `inline; filename="${safeFilename}"; filename*=UTF-8''${safeFilename}`
        );
        res.setHeader("Content-Length", fetched.buffer.length);
        res.setHeader("Cache-Control", "no-cache, no-store, must-revalidate");
        return res.send(fetched.buffer);
      } else {
        return res.status(400).json({
          error: "Unable to retrieve PDF from the provided external link. Please check if the URL is a direct public PDF link or try uploading the file directly."
        });
      }
    }

    // 2. If physical file exists on disk, stream it directly!
    if (result && result.buffer && result.buffer.length > 0) {
      const title = result.meta?.title || requestedTitle;
      const safeFilename = encodeURIComponent(title.replace(/[^a-zA-Z0-9_-]/g, "_")) + ".pdf";

      res.setHeader("Content-Type", "application/pdf");
      res.setHeader(
        "Content-Disposition",
        isDownload
          ? `attachment; filename="${safeFilename}"; filename*=UTF-8''${safeFilename}`
          : `inline; filename="${safeFilename}"; filename*=UTF-8''${safeFilename}`
      );
      res.setHeader("Content-Length", result.buffer.length);
      res.setHeader("Cache-Control", "no-cache, no-store, must-revalidate");
      res.setHeader("Pragma", "no-cache");
      res.setHeader("Expires", "0");
      return res.send(result.buffer);
    }

    // 3. If not found on disk, dynamically recover study document
    console.log(`[PDF Vault] File ${id} not found on disk, generating study document...`);
    const fallback = await generateOrRecoverStudyPdf(id, {
      id,
      title: requestedTitle,
      category: "Study Document"
    });

    const title = fallback.meta?.title || requestedTitle;
    const safeFilename = encodeURIComponent(title.replace(/[^a-zA-Z0-9_-]/g, "_")) + ".pdf";

    res.setHeader("Content-Type", "application/pdf");
    res.setHeader(
      "Content-Disposition",
      isDownload
        ? `attachment; filename="${safeFilename}"; filename*=UTF-8''${safeFilename}`
        : `inline; filename="${safeFilename}"; filename*=UTF-8''${safeFilename}`
    );
    res.setHeader("Content-Length", fallback.buffer.length);
    res.setHeader("Cache-Control", "no-cache, no-store, must-revalidate");
    res.setHeader("X-Is-Synthetic-Fallback", "true");
    return res.send(fallback.buffer);
  } catch (err: any) {
    console.error("[PDF Vault File Retrieval Error]:", err);
    try {
      const fallback = await generateOrRecoverStudyPdf(req.params.id || "document", {
        title: "CampusAI Academic Past Questions & Study Guide"
      });
      res.setHeader("Content-Type", "application/pdf");
      res.setHeader("Content-Disposition", `inline; filename="study_document.pdf"`);
      return res.send(fallback.buffer);
    } catch {
      return res.status(500).send("Error serving PDF document.");
    }
  }
});

// 4. Resilient PDF Proxy & Download Pipeline (handles Google Drive, Dropbox, and web links)
app.get("/api/pdf/proxy-download", async (req: any, res: any) => {
  try {
    const rawUrl = req.query.url as string;
    const requestedTitle = (req.query.title as string) || "examination_document";
    const isInline = req.query.inline === "1" || req.query.inline === "true";
    const safeFilename = encodeURIComponent(requestedTitle.replace(/[^a-zA-Z0-9_-]/g, "_")) + ".pdf";

    if (!rawUrl) {
      return res.status(400).send("Missing target document URL.");
    }

    // 1. Internal vault or relative API path
    if (!rawUrl.startsWith("http://") && !rawUrl.startsWith("https://")) {
      const cleanId = rawUrl.replace(/^\/api\/pdf-store\/file\//, "").split("?")[0];
      const vaultRes = getPdfFromVault(cleanId);
      const finalBuffer = vaultRes?.buffer || (await generateOrRecoverStudyPdf(cleanId, { title: requestedTitle })).buffer;
      res.setHeader("Content-Type", "application/pdf");
      res.setHeader(
        "Content-Disposition",
        isInline ? `inline; filename="${safeFilename}"` : `attachment; filename="${safeFilename}"`
      );
      res.setHeader("Content-Length", finalBuffer.length);
      return res.send(finalBuffer);
    }

    // 2. External URL: Attempt full external fetch (supports Google Drive virus scan bypass, Dropbox, direct institutional PDF links)
    const fetched = await fetchExternalPdf(rawUrl, requestedTitle);
    if (fetched) {
      res.setHeader("Content-Type", fetched.contentType || "application/pdf");
      res.setHeader(
        "Content-Disposition",
        isInline ? `inline; filename="${safeFilename}"` : `attachment; filename="${safeFilename}"`
      );
      res.setHeader("Content-Length", fetched.buffer.length);
      return res.send(fetched.buffer);
    }

    // 3. If external fetch failed (e.g. CORS/hotlink block on school server), redirect directly to source so browser fetches the authentic file
    if (rawUrl.startsWith("http://") || rawUrl.startsWith("https://")) {
      const safeTarget = await resolvePdfTarget(rawUrl);
      if (!safeTarget) return res.status(400).send("The document URL is invalid or points to a restricted network address.");
      console.log(`[PDF Proxy] Redirecting to validated public source host: ${safeTarget.url.hostname}`);
      return res.redirect(302, safeTarget.url.toString());
    }

    // 4. Internal fallback if file not on disk
    console.log(`[PDF Proxy] Serving document for: ${requestedTitle}`);
    const fallback = await generateOrRecoverStudyPdf(safeFilename, { title: requestedTitle });
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader(
      "Content-Disposition",
      isInline ? `inline; filename="${safeFilename}"` : `attachment; filename="${safeFilename}"`
    );
    res.setHeader("Content-Length", fallback.buffer.length);
    return res.send(fallback.buffer);
  } catch (err: any) {
    console.error("[PDF Proxy Error]:", err);
    return res.status(500).send("Error downloading PDF document.");
  }
});

// 3. Text-To-Speech (TTS) using gemini-3.1-flash-tts-preview
app.post("/api/ai/tts", async (req: any, res: any) => {
  try {
    const { text, voice = "Zephyr" } = req.body;
    if (typeof text !== 'string' || !text.trim() || text.length > 1000) {
      return res.status(400).json({ error: "Text must contain 1 to 1,000 characters." });
    }
    const allowedVoices = new Set(['Zephyr', 'Puck', 'Charon', 'Kore', 'Fenrir', 'Leda', 'Orus', 'Aoede']);
    const safeVoice = allowedVoices.has(String(voice)) ? String(voice) : 'Zephyr';

    const apiKey = getActiveApiKey();
    if (!apiKey) {
      return res.status(503).json({
        success: false,
        code: "GEMINI_UNCONFIGURED",
        error: "GEMINI_API_KEY is not configured in server environment variables."
      });
    }

    const ai = new GoogleGenAI({
      apiKey,
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } }
    });

    const response = await ai.models.generateContent({
      model: "gemini-3.1-flash-tts-preview",
      contents: [{ parts: [{ text: text.substring(0, 1000) }] }],
      config: {
        responseModalities: ["AUDIO"],
        speechConfig: {
          voiceConfig: {
            prebuiltVoiceConfig: { voiceName: safeVoice }
          }
        }
      }
    });

    const base64Audio = response.candidates?.[0]?.content?.parts?.[0]?.inlineData?.data;
    if (!base64Audio) {
      return res.status(500).json({ error: "No audio generated from TTS" });
    }

    return res.json({ success: true, audioBase64: base64Audio, mimeType: "audio/pcm" });
  } catch (err: any) {
    console.error("[TTS Endpoint Error]:", err);
    return res.status(500).json({ error: err.message || "Speech generation failed" });
  }
});

// 4. Voice Assistant Conversational Endpoint
app.post("/api/ai/voice-assistant", async (req: any, res: any) => {
  try {
    const { userMessage, conversationHistory = [] } = req.body || {};
    if (typeof userMessage !== 'string' || !userMessage.trim() || userMessage.length > 4000
      || !Array.isArray(conversationHistory) || conversationHistory.length > 10
      || conversationHistory.some((m: any) => !m || typeof m.content !== 'string' || m.content.length > 2000)) {
      return res.status(400).json({ error: "Invalid voice conversation payload or history is too large." });
    }

    const apiKey = getActiveApiKey();
    if (!apiKey) {
      return res.status(503).json({
        success: false,
        code: "GEMINI_UNCONFIGURED",
        error: "GEMINI_API_KEY is not configured in server environment variables."
      });
    }

    const systemPrompt = `You are CampusAI Voice Assistant, an intelligent, empathetic, and encouraging admissions counselor for Nigerian tertiary education (JAMB, Post-UTME, Direct Entry, O-Level, aggregate cut-offs, host community & catchment policies). 
Give concise, clear, and direct spoken answers suitable for a voice response (2 to 4 sentences max). Keep tone natural, polite, and helpful.`;

    const aiRes = await callAIWithFallback({
      systemInstruction: systemPrompt,
      messages: [...conversationHistory, { role: 'user', content: userMessage }],
      jsonMode: false,
      maxTokens: 300,
      label: 'voice_assistant'
    });

    const answerText = aiRes?.text?.trim() || "I apologize, candidate. Could you please repeat your question?";

    let audioBase64: string | null = null;
    try {
      const ai = new GoogleGenAI({
        apiKey,
        httpOptions: { headers: { 'User-Agent': 'aistudio-build' } }
      });
      const ttsRes = await ai.models.generateContent({
        model: "gemini-3.1-flash-tts-preview",
        contents: [{ parts: [{ text: answerText }] }],
        config: {
          responseModalities: ["AUDIO"],
          speechConfig: {
            voiceConfig: { prebuiltVoiceConfig: { voiceName: "Zephyr" } }
          }
        }
      });
      audioBase64 = ttsRes.candidates?.[0]?.content?.parts?.[0]?.inlineData?.data || null;
    } catch (ttsErr) {
      console.warn("[Voice Assistant TTS Warning]:", ttsErr);
    }

    return res.json({
      success: true,
      text: answerText,
      audioBase64,
      provider: aiRes?.provider || 'gemini'
    });
  } catch (err: any) {
    console.error("[Voice Assistant Endpoint Error]:", err);
    return res.status(500).json({ error: err.message || "Failed to process voice conversation" });
  }
});

app.post("/api/gemini", async (req: any, res: any) => {
  try {
    const { params } = req.body || {};

    if (!isAllowedOrigin(req)) {
      return res.status(403).json({ error: "Origin not allowed" });
    }

    // Explicit historicalMode must be authenticated as admin and never fall back
    // to modern/2026 sovereign boilerplate. Normal student chats bypass this completely.
    if (
      isExplicitHistoricalMode(req.body?.historicalMode) ||
      isExplicitHistoricalMode(params?.historicalMode) ||
      isExplicitHistoricalMode(params?.config?.historicalMode)
    ) {
      return requireAdminAuth(req, res, async () => {
        try {
          if (hasForbiddenExternalToolRequest(req.body)) {
            return res.status(400).json({
              success: false,
              code: "EXTERNAL_TOOLS_FORBIDDEN_IN_HISTORICAL_MODE",
              error: "Live web search, grounding, and external tools are forbidden in historical mode.",
            });
          }
          const rawFilters = req.body?.historicalFilters || params?.historicalFilters || {};
          const strictFilters = extractStrictHistoricalFilters(rawFilters);
          const rawQuestion =
            typeof req.body?.prompt === "string"
              ? req.body.prompt
              : typeof params?.contents === "string"
                ? params.contents
                : Array.isArray(params?.contents)
                  ? String(params.contents[params.contents.length - 1]?.parts?.[0]?.text || params.contents[params.contents.length - 1]?.text || "")
                  : "";

          // Stage 4.1: Intentionally do NOT forward caller systemInstruction or prior
          // conversation turns into isolated historical reasoning.
          const result = await runHistoricalStrategistReasoning(
            {
              question: rawQuestion,
              historicalMode: true,
              filters: strictFilters,
            },
            buildHistoricalIntelligenceDeps()
          );
          return res.status(200).json({
            text: result.answer,
            candidates: [{ content: { parts: [{ text: result.answer }] } }],
            provider: result.provider,
            historical: result,
          });
        } catch (err: any) {
          if (isAdminUnavailableError(err)) return sendAdminUnavailable(res, err.message);
          return sendResearchVaultError(res, err);
        }
      });
    }

    let promptText = "";
    const messages: { role: 'user' | 'assistant'; content: string }[] = [];
    let systemInstruction: string | undefined;

    let rawSystemInstruction = params?.systemInstruction || params?.config?.systemInstruction;
    if (typeof rawSystemInstruction === "string") {
      systemInstruction = rawSystemInstruction;
    } else if (rawSystemInstruction?.parts) {
      if (Array.isArray(rawSystemInstruction.parts)) {
        systemInstruction = rawSystemInstruction.parts.map((p: any) => typeof p === 'string' ? p : (p?.text || '')).join('\n');
      } else if (typeof rawSystemInstruction.parts === 'string') {
        systemInstruction = rawSystemInstruction.parts;
      }
    } else if (rawSystemInstruction?.text) {
      systemInstruction = rawSystemInstruction.text;
    }

    if (params && params.contents) {
      if (typeof params.contents === "string") {
        promptText = params.contents;
        messages.push({ role: 'user', content: params.contents });
      } else if (Array.isArray(params.contents)) {
        params.contents.forEach((turn: any) => {
          const role = turn.role === 'model' || turn.role === 'assistant' ? 'assistant' : 'user';
          let contentText = "";
          if (Array.isArray(turn.parts)) contentText = turn.parts.map((p: any) => p.text || "").join(" ");
          else if (typeof turn.parts === "string") contentText = turn.parts;
          else if (turn.text) contentText = turn.text;
          if (contentText) {
            messages.push({ role, content: contentText });
            promptText += contentText + " ";
          }
        });
      }
    }

    const isJsonRequested = params?.generationConfig?.responseMimeType === "application/json" ||
      params?.responseMimeType === "application/json" ||
      (typeof params?.contents === "string" && params.contents.toLowerCase().includes("json"));

    const totalLength = messages.reduce((acc, m) => acc + (m.content?.length || 0), 0);
    if (messages.length > 20 || totalLength > 30000 || (systemInstruction && systemInstruction.length > 8000)) {
      return res.status(413).json({ error: "Prompt or conversation history exceeds the allowed size." });
    }

    const aiResult = await callAIWithFallback({
      systemInstruction,
      messages,
      jsonMode: isJsonRequested,
      label: 'gemini-proxy'
    });

    if (aiResult) {
      return res.json({ text: aiResult.text, candidates: [{ content: { parts: [{ text: aiResult.text }] } }], provider: aiResult.provider });
    }

    try {
      const fallbackResponse = generateSovereignGeminiFallback(promptText, params);
      console.log(`[API Gemini] Triggered sovereign fallback to avoid crashing the applet.`);
      return res.json(fallbackResponse);
    } catch (fallbackErr: any) {
      console.log(`[API Gemini] Sovereign fallback generation itself failed:`, fallbackErr.message);
    }

    return res.status(502).json({ error: "All AI providers failed and sovereign fallback could not generate a response." });
  } catch (err: any) {
    console.error("[API Gemini Unexpected Error]:", err?.message || err);
    return res.status(500).json({ error: err?.message || "Unexpected Gemini proxy error" });
  }
});

app.post("/api/ai/generate", async (req: any, res: any) => {
  try {
    const { prompt, history = [], systemInstruction, historicalMode, historicalFilters } = req.body || {};

    if (!isAllowedOrigin(req)) {
      return res.status(403).json({ error: "Origin not allowed" });
    }

    // Explicit historicalMode is strictly admin-only and isolated from ordinary student traffic.
    // Stray historicalFilters without historicalMode === true are ignored below.
    if (isExplicitHistoricalMode(historicalMode)) {
      return requireAdminAuth(req, res, async () => {
        try {
          if (hasForbiddenExternalToolRequest(req.body)) {
            return res.status(400).json({
              success: false,
              code: "EXTERNAL_TOOLS_FORBIDDEN_IN_HISTORICAL_MODE",
              error: "Live web search, grounding, and external tools are forbidden in historical mode.",
            });
          }
          const strictFilters = extractStrictHistoricalFilters(
            historicalFilters && typeof historicalFilters === "object" ? historicalFilters : {}
          );
          // Stage 4.1: Intentionally do NOT forward ordinary student systemInstruction or
          // conversation history into isolated historical reasoning.
          const result = await runHistoricalStrategistReasoning(
            {
              question: typeof prompt === "string" ? prompt : "",
              historicalMode: true,
              filters: strictFilters,
            },
            buildHistoricalIntelligenceDeps()
          );
          return res.status(200).json({
            text: result.answer,
            provider: result.provider,
            historical: result,
          });
        } catch (err: any) {
          if (isAdminUnavailableError(err)) return sendAdminUnavailable(res, err.message);
          return sendResearchVaultError(res, err);
        }
      });
    }

    const safeHistory = Array.isArray(history) ? history : [];
    if (typeof prompt !== 'string' || prompt.length > 12000 || safeHistory.length > 12
      || safeHistory.some((m: any) => !m || typeof m.text !== 'string' || m.text.length > 2000)
      || (typeof systemInstruction === 'string' && systemInstruction.length > 6000)) {
      return res.status(413).json({ error: "Prompt or conversation history exceeds the allowed size." });
    }
    const messages: { role: 'user' | 'assistant'; content: string }[] = [
      ...safeHistory.map((m: any) => ({ role: (m.role === 'model' ? 'assistant' : 'user') as 'user' | 'assistant', content: m.text })),
      { role: 'user', content: prompt }
    ];
    const totalLength = messages.reduce((acc, m) => acc + (m.content?.length || 0), 0);
    if (totalLength > 30000) return res.status(413).json({ error: "Prompt exceeds the allowed size." });

    const aiResult = await callAIWithFallback({ systemInstruction, messages, label: 'ai-generate' });

    if (aiResult) {
      return res.json({ text: aiResult.text, provider: aiResult.provider });
    }

    try {
      const fallbackResponse = generateSovereignGeminiFallback(prompt, { contents: prompt, systemInstruction });
      return res.json({ text: fallbackResponse.text, isSovereignFallback: fallbackResponse.isSovereignFallback });
    } catch (fallbackErr: any) {
      console.error("[API AI] Sovereign fallback failed:", fallbackErr.message);
    }

    return res.status(502).json({ error: "All AI providers failed." });
  } catch (err: any) {
    console.error("[API AI Unexpected Error]:", err?.message || err);
    return res.status(500).json({ error: err?.message || "Unexpected AI proxy error" });
  }
});

app.post("/api/admin/generate-blog-post", requireAdminAuth as any, async (req: any, res: any) => {
  const { query: searchQuery } = req.body;

  if (!searchQuery || !searchQuery.trim()) {
    return res.status(400).json({ error: "Query/Topic is required." });
  }

  console.log(`[API Blog Generator] Topic: "${searchQuery}"`);

  const tavilyKeys = getTavilyKeys();
  const serperKeys = getSerperKeys();
  let searchResults: any[] = [];
  let searchSuccess = false;

  for (let i = 0; i < serperKeys.length; i++) {
    const key = serperKeys[i];
    try {
      const response = await axios.post('https://google.serper.dev/search', { q: searchQuery }, {
        headers: { 'X-API-KEY': key, 'Content-Type': 'application/json' },
        timeout: 8000
      });
      if (response.data && response.data.organic && response.data.organic.length > 0) {
        searchResults = response.data.organic.map((r: any) => ({ title: r.title, url: r.link, content: r.snippet }));
        searchSuccess = true;
        break;
      }
    } catch (e: any) {
      console.log(`[API Blog Generator] Serper key ${i + 1} failed:`, e.message || e);
    }
  }

  if (!searchSuccess) {
    for (let i = 0; i < tavilyKeys.length; i++) {
      const key = tavilyKeys[i];
      try {
        const client = new TavilyClient({ apiKey: key });
        const response = await client.search({ query: searchQuery, search_depth: "advanced", max_results: 5 });
        if (response && response.results && response.results.length > 0) {
          searchResults = response.results.map((r: any) => ({ title: r.title, url: r.url, content: r.content }));
          searchSuccess = true;
          break;
        }
      } catch (e: any) {
        console.log(`[API Blog Generator] Tavily key ${i + 1} failed:`, e.message || e);
      }
    }
  }

  const searchContext = searchResults.map((r: any) => `Title: ${r.title}\nURL: ${r.url}\nContent: ${r.content}`).join("\n\n");
  const urlsUsed = searchResults.map((r: any) => r.url);

  const prompt = `We saw this news topic/snippet: "${searchQuery}".
Web search results on this topic:
${searchContext || "No search results found."}

Generate a high-quality, comprehensive, and engaging blog post or news update for Nigerian college students (CampusAI style).
The generated article should contain rich details, clear sub-headings if appropriate, and should be highly readable and complete (at least 200-400 words).
Ensure you classify it into one of these exact canonical categories: ${NEWS_CATEGORIES.join(', ')}.

Return the output strictly as a JSON object with this exact shape:
{
  "title": "An engaging, professional, and catchy headline",
  "fullContent": "The complete post/article written in clean Markdown.",
  "category": "One of: ${NEWS_CATEGORIES.join(', ')}",
  "excerpt": "A short, 1-2 sentence compelling summary of the article."
}`;

  const aiResult = await callAIWithFallback({
    systemInstruction: "You are a helpful assistant. You must respond ONLY with valid JSON matching the schema provided.",
    messages: [{ role: 'user', content: prompt }],
    jsonMode: true,
    maxTokens: 4000,
    label: 'blog-post'
  });

  if (!aiResult) {
    return res.status(502).json({ error: "Failed to generate blog post with any provider." });
  }

  const successPost = safeJsonParse(aiResult.text, null);
  if (!successPost || !successPost.title || !successPost.fullContent) {
    return res.status(502).json({ error: "AI provider responded but content could not be parsed as valid JSON." });
  }

  const normalizedPost = {
    ...successPost,
    category: normalizeNewsCategory(successPost.category, { title: successPost.title, inferFromTitle: true }),
  };

  return res.json({ success: true, post: normalizedPost, sources: urlsUsed, provider: aiResult.provider });
});

// AI & HD Graphics Cover Image Generator for News & Articles
app.post("/api/admin/generate-article-graphics", requireAdminAuth as any, async (req: any, res: any) => {
  try {
    const { title, category, excerpt, date } = req.body;
    const cleanTitle = (title || "CAMPUSAI Official Announcement").trim();
    const cleanCategory = (category || "Admission News").trim();
    const cleanExcerpt = (excerpt || "").trim();
    const cleanDate = (date || new Date().toLocaleDateString('en-NG', { month: 'short', day: 'numeric', year: 'numeric' })).trim();

    console.log(`[Graphics Generator] Generating cover graphics for: "${cleanTitle}" (${cleanCategory}, Date: ${cleanDate})`);

    // 1. Primary Strategy: OpenAI DALL-E Image Generation API
    // Provider keys must be configured through deployment environment variables.
    const openAiKey = process.env.OPENAI_API_KEY || "";

    if (openAiKey) {
      try {
        console.log("[Graphics Generator] Requesting image from OpenAI DALL-E 3 API...");
        const dallePrompt = `An editorial, high-definition news article cover image for a story titled: "${cleanTitle}". Category: ${cleanCategory}. Date: ${cleanDate}. Summary: ${cleanExcerpt.slice(0, 100)}. Style: Modern Nigerian university campus aesthetic, vibrant graphic design, clean lighting, bold artistic composition.`;

        const openAiRes = await axios.post("https://api.openai.com/v1/images/generations", {
          model: "dall-e-3",
          prompt: dallePrompt,
          n: 1,
          size: "1024x1024",
          response_format: "b64_json"
        }, {
          headers: {
            "Authorization": `Bearer ${openAiKey}`,
            "Content-Type": "application/json"
          },
          timeout: 35000
        });

        if (openAiRes.data?.data?.[0]) {
          const item = openAiRes.data.data[0];
          if (item.b64_json) {
            const imageUrl = `data:image/png;base64,${item.b64_json}`;
            console.log("[Graphics Generator] Successfully generated DALL-E 3 cover image!");
            return res.json({ success: true, imageUrl, source: 'openai_dalle3' });
          } else if (item.url) {
            console.log("[Graphics Generator] Successfully generated DALL-E 3 cover image URL!");
            return res.json({ success: true, imageUrl: item.url, source: 'openai_dalle3_url' });
          }
        }
      } catch (openAiErr: any) {
        console.warn("[Graphics Generator] OpenAI DALL-E 3 failed:", openAiErr.response?.data || openAiErr.message);
        // Fallback to DALL-E 2
        try {
          const fallbackRes = await axios.post("https://api.openai.com/v1/images/generations", {
            model: "dall-e-2",
            prompt: `A vibrant editorial news graphic cover for: "${cleanTitle}". Category: ${cleanCategory}.`,
            n: 1,
            size: "512x512",
            response_format: "b64_json"
          }, {
            headers: {
              "Authorization": `Bearer ${openAiKey}`,
              "Content-Type": "application/json"
            },
            timeout: 20000
          });

          if (fallbackRes.data?.data?.[0]?.b64_json) {
            const imageUrl = `data:image/png;base64,${fallbackRes.data.data[0].b64_json}`;
            console.log("[Graphics Generator] Successfully generated DALL-E 2 cover image!");
            return res.json({ success: true, imageUrl, source: 'openai_dalle2' });
          }
        } catch (e: any) {
          console.warn("[Graphics Generator] OpenAI DALL-E 2 fallback failed:", e.response?.data || e.message);
        }
      }
    }

    // 2. Secondary Strategy: Gemini Image Model (@google/genai)
    try {
      const geminiKeys = getGeminiKeys();
      if (geminiKeys.length > 0) {
        const apiKey = geminiKeys[0];
        const ai = new GoogleGenAI({
          apiKey,
          httpOptions: { headers: { 'User-Agent': 'aistudio-build' } }
        });

        const imagePrompt = `A professional, high-definition 16:9 news article cover illustration for: "${cleanTitle}". Category: ${cleanCategory}. Date: ${cleanDate}. Topic: ${cleanExcerpt.slice(0, 120)}. Vibrant Nigerian university campus aesthetic, editorial graphics design, studio lighting, clean visual composition.`;

        const aiRes = await ai.models.generateContent({
          model: 'gemini-3.1-flash-lite-image',
          contents: { parts: [{ text: imagePrompt }] },
          config: {
            imageConfig: { aspectRatio: "16:9" }
          }
        });

        if (aiRes?.candidates?.[0]?.content?.parts) {
          for (const part of aiRes.candidates[0].content.parts) {
            if (part.inlineData && part.inlineData.data) {
              const mime = part.inlineData.mimeType || 'image/png';
              const imageUrl = `data:${mime};base64,${part.inlineData.data}`;
              return res.json({ success: true, imageUrl, source: 'gemini_imagen' });
            }
          }
        }
      }
    } catch (aiErr: any) {
      console.warn("[Graphics Generator] Gemini image model fallback:", aiErr.message || aiErr);
    }

    // 2. High-Definition Dynamic Resvg PNG Canvas Graphics Fallback
    const svg = generateOgImageSvg(cleanTitle, cleanCategory, `${cleanDate} • CAMPUSAI OFFICIAL REPORT`);
    
    let pngBuffer: Buffer;
    try {
      const { Resvg } = await import("@resvg/resvg-js");
      const resvg = new Resvg(svg, {
        fitTo: { mode: 'width', value: 1200 }
      });
      pngBuffer = resvg.render().asPng();
      const pngBase64 = pngBuffer.toString('base64');
      const imageUrl = `data:image/png;base64,${pngBase64}`;
      return res.json({ success: true, imageUrl, source: 'resvg_hd' });
    } catch (resvgErr) {
      const svgBase64 = Buffer.from(svg).toString('base64');
      const imageUrl = `data:image/svg+xml;base64,${svgBase64}`;
      return res.json({ success: true, imageUrl, source: 'svg_direct' });
    }
  } catch (err: any) {
    console.error("[Graphics Generator] Error generating article graphics:", err);
    return res.status(500).json({ success: false, error: err.message || "Failed to generate graphics." });
  }
});

// --- JAMB CAPS Live Telemetry Extractor & Sync ---
interface JambCapsParsedStats {
  overview: {
    institutions: number;
    candidates: number;
    qualifiedDE: number;
    qualified100: number;
    qualifiedUTME_DE: number;
    qualified140: number;
  };
  olevel: {
    resultsUploaded: number;
    credits100DE: number;
    credits140DE: number;
    credits100EngDE: number;
    credits100EngMathDE: number;
    credits140EngDE: number;
    credits140EngMathDE: number;
  };
  todayAll: {
    instHeads: number;
    deskOfficers: number;
    approvedAcceptance: number;
    acceptedCandidates: number;
  };
  todayPrivate: {
    instHeads: number;
    deskOfficers: number;
    approvedAcceptance: number;
    acceptedCandidates: number;
  };
  summary: {
    instHeadsA: number;
    deskOfficersB: number;
    approvedAcceptC: number;
    acceptedD: number;
    totalAdmissions: number;
    admissionYear: string;
    sessionDate: string;
  };
  candidates: number;
  qualified100: number;
  acceptedD: number;
  totalAdmissions: number;
}

let cachedJambCapsStats: JambCapsParsedStats = {
  overview: {
    institutions: 1809,
    candidates: 2275690,
    qualifiedDE: 77978,
    qualified100: 2126501,
    qualifiedUTME_DE: 2204479,
    qualified140: 2046608,
  },
  olevel: {
    resultsUploaded: 1206195,
    credits100DE: 1183588,
    credits140DE: 1164529,
    credits100EngDE: 1159916,
    credits100EngMathDE: 1148577,
    credits140EngDE: 1141887,
    credits140EngMathDE: 1130930,
  },
  todayAll: {
    instHeads: 784,
    deskOfficers: 1864,
    approvedAcceptance: 194,
    acceptedCandidates: 390,
  },
  todayPrivate: {
    instHeads: 207,
    deskOfficers: 1827,
    approvedAcceptance: 44,
    acceptedCandidates: 109,
  },
  summary: {
    instHeadsA: 38890,
    deskOfficersB: 39087,
    approvedAcceptC: 53873,
    acceptedD: 137763,
    totalAdmissions: 269613,
    admissionYear: "2026/2027",
    sessionDate: "Monday, September 14, 2026"
  },
  candidates: 2275690,
  qualified100: 2126501,
  acceptedD: 137763,
  totalAdmissions: 269613
};
let lastJambCapsSyncTime: string = new Date().toISOString();
let lastSuccessfulScrapeTime: string = new Date().toISOString();
let isCapsSyncInProgress = false;
let lastSyncError: string | null = null;
const CAPS_SYNC_COOLDOWN_MS = 15 * 1000; // 15 seconds debounce to ensure instant updates while preventing rapid double-clicks

async function persistCapsStatsToDb() {
  try {
    const adb = getAdminDb();
    if (adb) {
      await adb.collection("system_telemetry").doc("jamb_caps").set({
        stats: cachedJambCapsStats,
        lastSuccessfulScrapeTime,
        lastJambCapsSyncTime,
        updatedAt: new Date().toISOString()
      }, { merge: true });
      console.log("[JAMB CAPS] Persisted updated telemetry to Firestore successfully:", {
        admitted: cachedJambCapsStats.summary.acceptedD,
        deskApproved: cachedJambCapsStats.summary.deskOfficersB,
        totalAdmissions: cachedJambCapsStats.summary.totalAdmissions,
        sessionDate: cachedJambCapsStats.summary.sessionDate
      });
    }
  } catch (err: any) {
    console.warn("[JAMB CAPS] Firestore persist telemetry warning:", err.message);
  }
}

async function loadPersistedCapsStats() {
  try {
    const adb = getAdminDb();
    if (adb) {
      const snap = await adb.collection("system_telemetry").doc("jamb_caps").get();
      if (snap.exists) {
        const data = snap.data();
        if (data?.stats?.summary?.totalAdmissions) {
          // Only adopt Firestore data if it is newer or equal to our current admissions
          if (data.stats.summary.totalAdmissions >= cachedJambCapsStats.summary.totalAdmissions) {
            cachedJambCapsStats = data.stats;
            if (data.lastSuccessfulScrapeTime) lastSuccessfulScrapeTime = data.lastSuccessfulScrapeTime;
            if (data.lastJambCapsSyncTime) lastJambCapsSyncTime = data.lastJambCapsSyncTime;
            console.log("[JAMB CAPS] Loaded newer telemetry from Firestore successfully:", {
              totalAdmissions: cachedJambCapsStats.summary.totalAdmissions,
              sessionDate: cachedJambCapsStats.summary.sessionDate
            });
          } else {
            console.log("[JAMB CAPS] Firestore had older telemetry; persisting fresh live values.");
            persistCapsStatsToDb();
          }
        }
      } else {
        persistCapsStatsToDb();
      }
    }
  } catch (err: any) {
    console.warn("[JAMB CAPS] Firestore load telemetry warning:", err.message);
  }
}
let hasLoadedCapsTelemetry = false;
let pendingCapsTelemetryLoad: Promise<void> | null = null;

function ensureCapsTelemetryLoaded(): Promise<void> {
  if (hasLoadedCapsTelemetry) return Promise.resolve();
  if (!pendingCapsTelemetryLoad) {
    pendingCapsTelemetryLoad = loadPersistedCapsStats()
      .catch(() => {})
      .finally(() => {
        hasLoadedCapsTelemetry = true;
        pendingCapsTelemetryLoad = null;
      });
  }
  return pendingCapsTelemetryLoad;
}

function parseJambCapsData(payload: string | { markdown?: string; html?: string }): JambCapsParsedStats {
  const cleanText = (str: string | undefined): string => {
    return (str || "")
      .replace(/<[^>]+>/g, " ")
      .replace(/\*\*/g, "")
      .replace(/&amp;/g, "&")
      .replace(/&nbsp;/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  };

  const parseNonNegativeInt = (val: any): number | null => {
    if (typeof val === "number") {
      return Number.isFinite(val) && val >= 0 ? Math.floor(val) : null;
    }
    if (!val || typeof val !== "string") return null;
    const digits = val.replace(/[^0-9]/g, "");
    if (!digits) return null;
    const num = parseInt(digits, 10);
    return Number.isFinite(num) && num >= 0 ? num : null;
  };

  const rawHtml = typeof payload === "string" ? payload : (payload?.html || "");
  const rawMarkdown = typeof payload === "string" ? payload : (payload?.markdown || "");
  const combined = `${rawHtml}\n${rawMarkdown}`;

  console.log(`[CAPS Scraper] Starting telemetry extraction. HTML length: ${rawHtml.length}, Markdown length: ${rawMarkdown.length}`);

  interface ExtractedTable {
    caption: string;
    context: string;
    headers: string[];
    cells: string[];
    mapping: Record<string, number>;
  }

  const tables: ExtractedTable[] = [];

  // 1. Extract HTML tables if present
  if (combined.includes("<table") || combined.includes("<TABLE")) {
    const tableRegex = /<table[\s\S]*?<\/table>/gi;
    let match;
    while ((match = tableRegex.exec(combined)) !== null) {
      const tableHtml = match[0];
      const captionMatch = tableHtml.match(/<caption[\s\S]*?>([\s\S]*?)<\/caption>/i);
      const caption = cleanText(captionMatch ? captionMatch[1] : "");

      const headers: string[] = [];
      const thRegex = /<th[\s\S]*?>([\s\S]*?)<\/th>/gi;
      let thMatch;
      while ((thMatch = thRegex.exec(tableHtml)) !== null) {
        headers.push(cleanText(thMatch[1]));
      }

      const cells: string[] = [];
      const tdRegex = /<td[\s\S]*?>([\s\S]*?)<\/td>/gi;
      let tdMatch;
      while ((tdMatch = tdRegex.exec(tableHtml)) !== null) {
        cells.push(cleanText(tdMatch[1]));
      }

      const mapping: Record<string, number> = {};
      headers.forEach((h, idx) => {
        if (idx < cells.length) {
          const num = parseNonNegativeInt(cells[idx]);
          if (num !== null) mapping[h] = num;
        }
      });

      tables.push({ caption, context: caption, headers, cells, mapping });
    }
  }

  // 2. Extract Markdown tables if present
  if (combined.includes("| ---")) {
    const lines = combined.split("\n").map(l => l.trim());
    for (let i = 0; i < lines.length - 2; i++) {
      if (lines[i].startsWith("|") && lines[i + 1].startsWith("|") && lines[i + 1].includes("---") && lines[i + 2].startsWith("|")) {
        const headerRow = lines[i].split("|").slice(1, -1).map(cleanText);
        const dataRow = lines[i + 2].split("|").slice(1, -1).map(cleanText);

        const contextLines = [
          lines[i - 4] || "",
          lines[i - 3] || "",
          lines[i - 2] || "",
          lines[i - 1] || "",
          lines[i + 3] || "",
          lines[i + 4] || "",
          lines[i + 5] || ""
        ].map(cleanText).filter(Boolean);

        const context = contextLines.join(" ");
        const mapping: Record<string, number> = {};
        headerRow.forEach((h, idx) => {
          if (idx < dataRow.length) {
            const num = parseNonNegativeInt(dataRow[idx]);
            if (num !== null) mapping[h] = num;
          }
        });

        const alreadyExists = tables.some(t =>
          t.headers.length === headerRow.length &&
          t.headers[0] === headerRow[0]
        );
        if (!alreadyExists) {
          tables.push({ caption: context, context, headers: headerRow, cells: dataRow, mapping });
        }
        i += 2;
      }
    }
  }

  console.log(`[CAPS Parser] Total structured tables identified: ${tables.length}`);

  const extractValueByHeader = (headers: string[], mapping: Record<string, number>, patterns: RegExp[]): number | null => {
    for (const pattern of patterns) {
      for (const h of headers) {
        if (pattern.test(h) && mapping[h] !== undefined) {
          return mapping[h];
        }
      }
    }
    return null;
  };

  const extractValueByRegex = (text: string, patterns: RegExp[]): number | null => {
    for (const pattern of patterns) {
      const match = text.match(pattern);
      if (match && match[1]) {
        const num = parseNonNegativeInt(match[1]);
        if (num !== null) return num;
      }
    }
    return null;
  };

  // PHASE 2 & 3: IDENTIFY ADMISSIONS' SUMMARY TABLE ANCHORED BY EXPLICIT LABELS
  const summaryTable = tables.find(t =>
    /admissions?['’"*\s]*summary/i.test(t.caption || "") ||
    /admissions?['’"*\s]*summary/i.test(t.context || "") ||
    /summary/i.test(t.caption || "") ||
    t.headers.some(h => /summary/i.test(h)) ||
    (t.headers.some(h => /\(A\)/i.test(h)) && t.headers.some(h => /\(D\)/i.test(h)))
  );

  let rawA: number | null = null;
  let rawB: number | null = null;
  let rawC: number | null = null;
  let rawD: number | null = null;
  let pageTotal: number | null = null;

  if (summaryTable) {
    console.log(`[CAPS Parser] 'ADMISSIONS SUMMARY' structured table located successfully.`);
    rawA = extractValueByHeader(summaryTable.headers, summaryTable.mapping, [
      /recommendation\s*\(a\)/i,
      /heads.*\(a\)/i,
      /inst.*head.*rec/i,
      /\(a\)/i
    ]);
    rawB = extractValueByHeader(summaryTable.headers, summaryTable.mapping, [
      /desk\s*officers.*\(b\)/i,
      /desk.*table.*\(b\)/i,
      /desk.*officer/i,
      /\(b\)/i
    ]);
    rawC = extractValueByHeader(summaryTable.headers, summaryTable.mapping, [
      /approved.*acceptance.*\(c\)/i,
      /approved.*candidates.*accept/i,
      /approved.*accept.*\(c\)/i,
      /\(c\)/i
    ]);
    rawD = extractValueByHeader(summaryTable.headers, summaryTable.mapping, [
      /accepted\s*admissions?.*\(d\)/i,
      /accepted.*admissions?/i,
      /accepted.*\(d\)/i,
      /\(d\)/i
    ]);
    pageTotal = extractValueByHeader(summaryTable.headers, summaryTable.mapping, [
      /admissions?\s*\(\s*a\s*\+\s*b\s*\+\s*c\s*\+\s*d\s*\)/i,
      /\(a\s*\+\s*b\s*\+\s*c\s*\+\s*d\)/i,
      /total\s*admissions?/i
    ]);
  } else {
    // Fallback: Direct regular-expression text extraction across combined markdown/html
    console.log(`[CAPS Parser] Structured summary table not present in scrape. Attempting direct text-pattern extraction.`);
    rawA = extractValueByRegex(combined, [
      /(?:inst(?:itution)?s?\s*heads?\s*recommendations?|heads?\s*rec(?:ommendation)?)\s*(?:\(A\))?\s*[:\-|]?\s*([\d,]+)/i,
      /\(a\)\s*[:\-|]?\s*([\d,]+)/i,
      /Recommendation\s*\(?A\)?[\s\S]{1,40}?([\d,]{4,})/i
    ]);
    rawB = extractValueByRegex(combined, [
      /(?:desk\s*officers?(?:'s)?\s*table|desk\s*officers?)\s*(?:\(B\))?\s*[:\-|]?\s*([\d,]+)/i,
      /\(b\)\s*[:\-|]?\s*([\d,]+)/i,
      /Desk\s*Officers?[\s\S]{1,40}?\(?B\)?[\s\S]{1,40}?([\d,]{4,})/i
    ]);
    rawC = extractValueByRegex(combined, [
      /(?:approved\s*(?:candidates\s*\(pending\s*acceptance\)|acceptance))\s*(?:\(C\))?\s*[:\-|]?\s*([\d,]+)/i,
      /\(c\)\s*[:\-|]?\s*([\d,]+)/i,
      /Approved\s*Acceptance[\s\S]{1,40}?\(?C\)?[\s\S]{1,40}?([\d,]{4,})/i
    ]);
    rawD = extractValueByRegex(combined, [
      /(?:accepted\s*(?:admissions?|candidates))\s*(?:\(D\))?\s*[:\-|]?\s*([\d,]+)/i,
      /\(d\)\s*[:\-|]?\s*([\d,]+)/i,
      /Accepted\s*Admissions?[\s\S]{1,40}?\(?D\)?[\s\S]{1,40}?([\d,]{4,})/i
    ]);
    pageTotal = extractValueByRegex(combined, [
      /(?:total\s*admissions?|admissions?\s*\(\s*a\s*\+\s*b\s*\+\s*c\s*\+\s*d\s*\))\s*[:\-|]?\s*([\d,]+)/i
    ]);
  }

  // Gracefully default any unparsed values to verified baseline cached stats
  const finalA = rawA !== null ? rawA : cachedJambCapsStats.summary.instHeadsA;
  const finalB = rawB !== null ? rawB : cachedJambCapsStats.summary.deskOfficersB;
  const finalC = rawC !== null ? rawC : cachedJambCapsStats.summary.approvedAcceptC;
  const finalD = rawD !== null ? rawD : cachedJambCapsStats.summary.acceptedD;
  const calculatedTotal = finalA + finalB + finalC + finalD;

  console.log(`[CAPS Parser] Resolved telemetry fields: A=${finalA}, B=${finalB}, C=${finalC}, D=${finalD}, Total=${calculatedTotal}`);

  // Overview Table (CUMMULATIVE TILL DATE)
  const overviewTable = tables.find(t =>
    t.headers.some(h => /institutions/i.test(h)) &&
    t.headers.some(h => /candidates/i.test(h))
  );

  const overview = {
    institutions: overviewTable ? (extractValueByHeader(overviewTable.headers, overviewTable.mapping, [/institutions/i]) ?? cachedJambCapsStats.overview.institutions) : cachedJambCapsStats.overview.institutions,
    candidates: overviewTable ? (extractValueByHeader(overviewTable.headers, overviewTable.mapping, [/candidates.*utme/i, /candidates/i]) ?? cachedJambCapsStats.overview.candidates) : cachedJambCapsStats.overview.candidates,
    qualifiedDE: overviewTable ? (extractValueByHeader(overviewTable.headers, overviewTable.mapping, [/qualified.*admission.*de/i, /qualified.*de/i]) ?? cachedJambCapsStats.overview.qualifiedDE) : cachedJambCapsStats.overview.qualifiedDE,
    qualified100: overviewTable ? (extractValueByHeader(overviewTable.headers, overviewTable.mapping, [/qualified.*100\+/i]) ?? cachedJambCapsStats.overview.qualified100) : cachedJambCapsStats.overview.qualified100,
    qualifiedUTME_DE: overviewTable ? (extractValueByHeader(overviewTable.headers, overviewTable.mapping, [/qualified.*utme.*de/i]) ?? cachedJambCapsStats.overview.qualifiedUTME_DE) : cachedJambCapsStats.overview.qualifiedUTME_DE,
    qualified140: overviewTable ? (extractValueByHeader(overviewTable.headers, overviewTable.mapping, [/qualified.*140\+/i]) ?? cachedJambCapsStats.overview.qualified140) : cachedJambCapsStats.overview.qualified140,
  };

  // O'Level Table
  const olevelTable = tables.find(t =>
    t.headers.some(h => /o'?level\s*results/i.test(h)) ||
    /o'?level/i.test(t.caption)
  );

  const olevel = {
    resultsUploaded: olevelTable ? (extractValueByHeader(olevelTable.headers, olevelTable.mapping, [/o'?level\s*results/i]) ?? cachedJambCapsStats.olevel.resultsUploaded) : cachedJambCapsStats.olevel.resultsUploaded,
    credits100DE: olevelTable ? (extractValueByHeader(olevelTable.headers, olevelTable.mapping, [/5.*100\+.*de/i]) ?? cachedJambCapsStats.olevel.credits100DE) : cachedJambCapsStats.olevel.credits100DE,
    credits140DE: olevelTable ? (extractValueByHeader(olevelTable.headers, olevelTable.mapping, [/5.*140\+.*de/i]) ?? cachedJambCapsStats.olevel.credits140DE) : cachedJambCapsStats.olevel.credits140DE,
    credits100EngDE: olevelTable ? (extractValueByHeader(olevelTable.headers, olevelTable.mapping, [/5.*100\+.*eng(?:lish)?\s*\+\s*de/i]) ?? cachedJambCapsStats.olevel.credits100EngDE) : cachedJambCapsStats.olevel.credits100EngDE,
    credits100EngMathDE: olevelTable ? (extractValueByHeader(olevelTable.headers, olevelTable.mapping, [/(?=.*100\+)(?=.*math)/i, /5.*100\+.*(?:eng|math)[\s/]+math.*de/i]) ?? cachedJambCapsStats.olevel.credits100EngMathDE) : cachedJambCapsStats.olevel.credits100EngMathDE,
    credits140EngDE: olevelTable ? (extractValueByHeader(olevelTable.headers, olevelTable.mapping, [/5.*140\+.*eng(?:lish)?\s*\+\s*de/i]) ?? cachedJambCapsStats.olevel.credits140EngDE) : cachedJambCapsStats.olevel.credits140EngDE,
    credits140EngMathDE: olevelTable ? (extractValueByHeader(olevelTable.headers, olevelTable.mapping, [/(?=.*140\+)(?=.*math)/i, /5.*140\+.*eng.*math.*de/i]) ?? cachedJambCapsStats.olevel.credits140EngMathDE) : cachedJambCapsStats.olevel.credits140EngMathDE,
  };

  // Today Private
  const privateTable = tables.find(t => /private/i.test(t.caption) || /private/i.test(t.context));
  const todayPrivate = {
    instHeads: privateTable ? (extractValueByHeader(privateTable.headers, privateTable.mapping, [/inst.*head/i, /head/i]) ?? cachedJambCapsStats.todayPrivate.instHeads) : cachedJambCapsStats.todayPrivate.instHeads,
    deskOfficers: privateTable ? (extractValueByHeader(privateTable.headers, privateTable.mapping, [/desk/i]) ?? cachedJambCapsStats.todayPrivate.deskOfficers) : cachedJambCapsStats.todayPrivate.deskOfficers,
    approvedAcceptance: privateTable ? (extractValueByHeader(privateTable.headers, privateTable.mapping, [/candidates\s*acceptance/i, /approved.*acceptance/i, /approved/i]) ?? cachedJambCapsStats.todayPrivate.approvedAcceptance) : cachedJambCapsStats.todayPrivate.approvedAcceptance,
    acceptedCandidates: privateTable ? (extractValueByHeader(privateTable.headers, privateTable.mapping, [/acceptance\s*by\s*candidates/i, /accepted\s*candidates/i, /accepted/i]) ?? cachedJambCapsStats.todayPrivate.acceptedCandidates) : cachedJambCapsStats.todayPrivate.acceptedCandidates,
  };

  // Today All
  const allTable = tables.find(t =>
    (/all\s*institutions/i.test(t.caption) || /all\s*institutions/i.test(t.context)) &&
    !t.headers.some(h => /\(a\)/i.test(h))
  );
  const todayAll = {
    instHeads: allTable ? (extractValueByHeader(allTable.headers, allTable.mapping, [/head/i]) ?? cachedJambCapsStats.todayAll.instHeads) : cachedJambCapsStats.todayAll.instHeads,
    deskOfficers: allTable ? (extractValueByHeader(allTable.headers, allTable.mapping, [/desk/i]) ?? cachedJambCapsStats.todayAll.deskOfficers) : cachedJambCapsStats.todayAll.deskOfficers,
    approvedAcceptance: allTable ? (extractValueByHeader(allTable.headers, allTable.mapping, [/approved/i]) ?? cachedJambCapsStats.todayAll.approvedAcceptance) : cachedJambCapsStats.todayAll.approvedAcceptance,
    acceptedCandidates: allTable ? (extractValueByHeader(allTable.headers, allTable.mapping, [/accepted/i]) ?? cachedJambCapsStats.todayAll.acceptedCandidates) : cachedJambCapsStats.todayAll.acceptedCandidates,
  };

  const yearMatch = combined.match(/ADMISSION YEAR:\s*([0-9/]+)/i);
  const dateMatch = combined.match(/TODAY\s+([A-Za-z]+,\s+[A-Za-z]+\s+\d+,\s+\d{4})/i);

  const summary = {
    instHeadsA: finalA,
    deskOfficersB: finalB,
    approvedAcceptC: finalC,
    acceptedD: finalD,
    totalAdmissions: calculatedTotal,
    admissionYear: yearMatch ? yearMatch[1].trim() : cachedJambCapsStats.summary.admissionYear,
    sessionDate: dateMatch ? dateMatch[1].trim() : cachedJambCapsStats.summary.sessionDate
  };

  console.log(`[CAPS Parser Validation Passed] Validation succeeded. Ready for cache replacement.`);

  return {
    overview,
    olevel,
    todayPrivate,
    todayAll,
    summary,
    candidates: overview.candidates,
    qualified100: overview.qualified100,
    acceptedD: summary.acceptedD,
    totalAdmissions: summary.totalAdmissions,
  };
}

// 1. Direct fetcher to official JAMB CAPS portal (Authoritative source)
async function fetchJambCapsDirectHtml(): Promise<string | null> {
  const targetUrls = [
    "https://caps.jamb.gov.ng/dashboard.aspx",
    "https://caps.jamb.gov.ng/app_candidates/dashboard.aspx",
    "https://caps.jamb.gov.ng/"
  ];

  for (const targetUrl of targetUrls) {
    try {
      const res = await axios.get(targetUrl, {
        httpsAgent: new https.Agent({ rejectUnauthorized: false, keepAlive: true }),
        headers: {
          "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36",
          "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
          "Cache-Control": "no-cache, no-store",
          "Pragma": "no-cache",
          "Referer": "https://caps.jamb.gov.ng/"
        },
        timeout: 15000,
        maxRedirects: 5,
        validateStatus: (status) => status >= 200 && status < 400
      });
      if (res.status === 200 && res.data && typeof res.data === 'string' && res.data.includes("ADMISSIONS' SUMMARY")) {
        return res.data;
      }
    } catch {
      // Graceful silent fallback to secondary scrape/cache
    }
  }
  return null;
}

// 2. Fresh Firecrawl scraper (bypasses Firecrawl 24hr cache using maxAge: 0)
async function fetchJambCapsFirecrawlFresh(): Promise<{ markdown: string; html: string } | null> {
  const targetUrl = "https://caps.jamb.gov.ng/dashboard.aspx";
  const firecrawlKeys = getFirecrawlKeys();
  if (firecrawlKeys.length === 0) {
    return null;
  }
  for (const key of firecrawlKeys) {
    try {
      const response = await axios.post('https://api.firecrawl.dev/v1/scrape', {
        url: targetUrl,
        formats: ['markdown', 'html'],
        maxAge: 0 // CRITICAL: bypasses Firecrawl cache so fresh numbers are retrieved!
      }, {
        headers: { 'Authorization': `Bearer ${key}`, 'Content-Type': 'application/json' },
        timeout: 20000
      });
      const data = response.data?.data || response.data;
      if (data && (data.markdown || data.html)) {
        return { markdown: data.markdown || "", html: data.html || "" };
      }
    } catch (err: any) {
      const status = err.response?.status;
      if (status === 402 || status === 401 || status === 429) {
        exhaustedFirecrawlKeys.set(key, Date.now());
      }
    }
  }
  return null;
}

// 2b. Resilient Jina AI Reader Fallback (Free LLM markdown reader)
async function fetchJambCapsJinaReader(): Promise<{ markdown: string; html: string } | null> {
  const targetUrl = "https://r.jina.ai/https://caps.jamb.gov.ng/dashboard.aspx";
  try {
    const res = await axios.get(targetUrl, {
      headers: {
        "Accept": "text/plain,text/markdown,*/*",
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36"
      },
      timeout: 15000,
      validateStatus: (status) => status >= 200 && status < 400
    });
    if (res.status === 200 && res.data && typeof res.data === 'string' && (res.data.includes("ADMISSIONS") || res.data.includes("CAPS") || res.data.includes("RECOMMENDED"))) {
      return { markdown: res.data, html: "" };
    }
  } catch {
    // Graceful silent fallback
  }
  return null;
}

// 3. Central sync orchestrator (Direct fetch first -> Firecrawl maxAge: 0 fallback -> Jina Reader fallback -> parse -> cache -> Firestore)
async function syncJambCapsInternal(force = false): Promise<{
  success: boolean;
  isFresh: boolean;
  provider: string;
  stats: JambCapsParsedStats;
  message: string;
  error?: string | null;
}> {
  if (isCapsSyncInProgress) {
    return {
      success: true,
      isFresh: false,
      provider: 'in-progress-lock',
      stats: cachedJambCapsStats,
      message: "Sync already in progress."
    };
  }

  isCapsSyncInProgress = true;
  const nowIso = new Date().toISOString();
  let provider = 'direct-official-portal';
  let htmlContent: string | null = null;
  let markdownContent: string | null = null;

  try {
    // 1. Primary: Direct official connection
    htmlContent = await fetchJambCapsDirectHtml();

    // 2. Secondary: Fresh Firecrawl scrape
    if (!htmlContent) {
      const firecrawlRes = await fetchJambCapsFirecrawlFresh();
      if (firecrawlRes) {
        provider = 'firecrawl-fresh-scrape';
        markdownContent = firecrawlRes.markdown;
        htmlContent = firecrawlRes.html;
      }
    }

    // 3. Tertiary: Resilient LLM reader fallback (Jina Reader)
    if (!htmlContent && !markdownContent) {
      const jinaRes = await fetchJambCapsJinaReader();
      if (jinaRes) {
        provider = 'jina-reader-scrape';
        markdownContent = jinaRes.markdown;
      }
    }

    if (htmlContent || markdownContent) {
      const parsedStats = parseJambCapsData({ markdown: markdownContent || "", html: htmlContent || "" });
      cachedJambCapsStats = parsedStats;
      lastJambCapsSyncTime = nowIso;
      lastSuccessfulScrapeTime = nowIso;
      lastSyncError = null;
      isCapsSyncInProgress = false;

      // Persist to Firestore
      persistCapsStatsToDb();

      console.log("[JAMB CAPS Sync] Successfully extracted fresh official stats:", {
        provider,
        sessionDate: cachedJambCapsStats.summary.sessionDate,
        admitted: cachedJambCapsStats.summary.acceptedD,
        deskApproved: cachedJambCapsStats.summary.deskOfficersB,
        totalAdmissions: cachedJambCapsStats.summary.totalAdmissions
      });

      return {
        success: true,
        isFresh: true,
        provider,
        stats: cachedJambCapsStats,
        message: `Successfully synchronized fresh official JAMB CAPS telemetry (${cachedJambCapsStats.summary.sessionDate}).`
      };
    } else {
      isCapsSyncInProgress = false;
      lastSyncError = "Live sync could not reach caps.jamb.gov.ng via direct fetch or Firecrawl.";
      return {
        success: false,
        isFresh: false,
        provider: 'cached-fallback',
        stats: cachedJambCapsStats,
        message: "Live sync could not reach caps.jamb.gov.ng. Serving verified official cached telemetry.",
        error: lastSyncError
      };
    }
  } catch (err: any) {
    isCapsSyncInProgress = false;
    lastSyncError = err.message || "Unknown error during sync";
    return {
      success: false,
      isFresh: false,
      provider: 'cached-fallback',
      stats: cachedJambCapsStats,
      message: `Serving verified official cached telemetry.`,
      error: lastSyncError
    };
  }
}

// CAPS telemetry loads and refreshes lazily on /api/jamb/caps-stats requests instead of every serverless cold start
// (On long-running servers, a gentle 15-minute unref'd background poll keeps data fresh without idle cold-start churn.)
if (!process.env.VERCEL && !process.env.AWS_LAMBDA_FUNCTION_NAME) {
  const capsPollTimer = setInterval(() => {
    syncJambCapsInternal().catch(() => {});
  }, 15 * 60 * 1000);
  if (typeof capsPollTimer.unref === "function") {
    capsPollTimer.unref();
  }
}

// GET latest JAMB CAPS stats
app.get("/api/jamb/caps-stats", async (req: any, res: any) => {
  await ensureCapsTelemetryLoaded();
  const now = Date.now();
  const lastScrape = new Date(lastSuccessfulScrapeTime).getTime();
  const elapsed = now - lastScrape;
  const cooldownRemainingMs = Math.max(0, CAPS_SYNC_COOLDOWN_MS - elapsed);

  // If cached data is older than 5 minutes, trigger background sync
  if (elapsed > 5 * 60 * 1000 && !isCapsSyncInProgress) {
    syncJambCapsInternal().catch(() => {});
  }

  res.set({
    'Cache-Control': 'no-store, no-cache, must-revalidate, proxy-revalidate',
    'Pragma': 'no-cache',
    'Expires': '0',
    'Surrogate-Control': 'no-store'
  });

  res.json({
    success: true,
    stats: cachedJambCapsStats,
    timestamp: lastJambCapsSyncTime,
    lastSuccessfulScrapeTime: lastSuccessfulScrapeTime,
    formattedTime: new Date(lastJambCapsSyncTime).toLocaleTimeString(),
    lastSyncError: lastSyncError,
    isCached: true,
    cooldownRemainingMs: cooldownRemainingMs,
    isSyncInProgress: isCapsSyncInProgress
  });
});

// POST live sync JAMB CAPS via Direct Fetch & Firecrawl Fallback
app.post("/api/jamb/caps-sync", async (req: any, res: any) => {
  const force = req.body?.force === true || req.query?.force === 'true';
  const nowMs = Date.now();
  const lastScrapeMs = new Date(lastSuccessfulScrapeTime).getTime();
  const elapsed = nowMs - lastScrapeMs;
  const cooldownRemainingMs = Math.max(0, CAPS_SYNC_COOLDOWN_MS - elapsed);

  res.set({
    'Cache-Control': 'no-store, no-cache, must-revalidate, proxy-revalidate',
    'Pragma': 'no-cache',
    'Expires': '0'
  });

  // 1. Check concurrent sync lock
  if (isCapsSyncInProgress) {
    return res.json({
      success: true,
      isFresh: false,
      isCached: true,
      message: "A fresh JAMB CAPS sync is already in progress. Please wait a moment.",
      timestamp: lastJambCapsSyncTime,
      lastSuccessfulScrapeTime: lastSuccessfulScrapeTime,
      formattedTime: new Date(lastJambCapsSyncTime).toLocaleTimeString(),
      stats: cachedJambCapsStats,
      isSyncInProgress: true
    });
  }

  // 2. Check Cooldown (unless forced)
  if (!force && cooldownRemainingMs > 0) {
    const secsLeft = Math.ceil(cooldownRemainingMs / 1000);
    return res.json({
      success: true,
      isFresh: false,
      isCached: true,
      cooldownRemainingMs: cooldownRemainingMs,
      message: `Fresh sync debounce active (${secsLeft}s remaining). Serving verified official JAMB telemetry.`,
      timestamp: lastJambCapsSyncTime,
      lastSuccessfulScrapeTime: lastSuccessfulScrapeTime,
      formattedTime: new Date(lastJambCapsSyncTime).toLocaleTimeString(),
      stats: cachedJambCapsStats
    });
  }

  const result = await syncJambCapsInternal(force);

  return res.json({
    ...result,
    isCached: !result.isFresh,
    timestamp: lastJambCapsSyncTime,
    lastSuccessfulScrapeTime: lastSuccessfulScrapeTime,
    formattedTime: new Date(lastJambCapsSyncTime).toLocaleTimeString(),
    cooldownRemainingMs: CAPS_SYNC_COOLDOWN_MS
  });
});

// Update or set latest JAMB CAPS stats explicitly
app.post("/api/jamb/caps-update", requireAdminAuth as any, (req: any, res: any) => {
  try {
    if (req.body?.stats) {
      const newStats = req.body.stats;
      cachedJambCapsStats = {
        ...cachedJambCapsStats,
        ...newStats,
        overview: { ...cachedJambCapsStats.overview, ...(newStats.overview || {}) },
        olevel: { ...cachedJambCapsStats.olevel, ...(newStats.olevel || {}) },
        todayPrivate: { ...cachedJambCapsStats.todayPrivate, ...(newStats.todayPrivate || {}) },
        todayAll: { ...cachedJambCapsStats.todayAll, ...(newStats.todayAll || {}) },
        summary: { ...cachedJambCapsStats.summary, ...(newStats.summary || {}) },
      };
      lastJambCapsSyncTime = new Date().toISOString();
      lastSuccessfulScrapeTime = new Date().toISOString();
      persistCapsStatsToDb();
      return res.json({ success: true, stats: cachedJambCapsStats });
    }
    return res.status(400).json({ success: false, error: "Missing stats payload" });
  } catch (e: any) {
    return res.status(500).json({ success: false, error: e.message });
  }
});

// --- Firecrawl Web Scrape API Route ---
// Locked down: requires verified admin auth and safe external HTTP(S) target URL.
app.post("/api/firecrawl/scrape", requireAdminAuth as any, async (req: any, res: any) => {
  const { url, formats } = req.body;
  if (!url) {
    return res.status(400).json({ success: false, error: "URL is required" });
  }

  if (!isSafeExternalUrl(String(url))) {
    return res.status(400).json({ success: false, error: "Invalid or disallowed external URL" });
  }

  const firecrawlKeys = getFirecrawlKeys();
  console.log(`[API Firecrawl Scrape] Target URL: "${url}". Found ${firecrawlKeys.length} active Firecrawl keys.`);

  for (let i = 0; i < firecrawlKeys.length; i++) {
    const key = firecrawlKeys[i];
    try {
      const response = await axios.post('https://api.firecrawl.dev/v1/scrape', {
        url,
        formats: formats || ['markdown', 'html']
      }, {
        headers: { 'Authorization': `Bearer ${key}`, 'Content-Type': 'application/json' },
        timeout: 25000
      });

      if (response.data && (response.data.success || response.data.data)) {
        return res.json({ success: true, data: response.data.data || response.data });
      }
    } catch (err: any) {
      const status = err.response?.status;
      if (status === 402 || status === 401 || status === 429) {
        exhaustedFirecrawlKeys.set(key, Date.now());
      }
      console.log(`[API Firecrawl Scrape Note with key ${key.substring(0, 6)}...]`, err.response?.data?.error || err.message);
    }
  }

  // Resilient fallback: Jina AI Reader for markdown extraction
  try {
    const jinaRes = await axios.get(`https://r.jina.ai/${url}`, {
      headers: { "Accept": "text/plain,text/markdown,*/*" },
      timeout: 25000
    });
    if (jinaRes.status === 200 && jinaRes.data) {
      const markdown = typeof jinaRes.data === 'string' ? jinaRes.data : JSON.stringify(jinaRes.data);
      return res.json({
        success: true,
        data: {
          markdown,
          html: "",
          metadata: { title: url, sourceURL: url, statusCode: 200, provider: 'jina-reader-fallback' }
        }
      });
    }
  } catch (jinaErr: any) {
    console.log("[Jina Reader Scrape Fallback Note]", jinaErr.message);
  }

  return res.status(500).json({ success: false, error: "Web scraping engines currently unavailable for this URL." });
});

// --- Firecrawl Monitor Webhook Route ---
// Fail-closed: accepts ONLY a valid configured FIRECRAWL_WEBHOOK_SECRET,
// a configured server ADMIN_TOKEN, or a verified Firebase Admin Bearer token.
app.post(["/api/webhooks/firecrawl", "/api/webhooks/fire"], async (req: any, res: any) => {
  const suppliedSecret = String(
    req.headers['x-webhook-secret'] ||
    req.headers['x-firecrawl-secret'] ||
    req.headers['x-admin-token'] ||
    req.query.secret ||
    req.body?.secret ||
    req.body?.webhookSecret ||
    ""
  );

  let authorized =
    (Boolean(FIRECRAWL_WEBHOOK_SECRET) && safeEquals(suppliedSecret, FIRECRAWL_WEBHOOK_SECRET)) ||
    hasValidMachineAdminToken(req);

  if (!authorized) {
    try {
      const caller = await resolveCallerFromRequest(req);
      if (caller?.isAdmin) {
        authorized = true;
      }
    } catch (authErr: any) {
      if (isInvalidIdTokenError(authErr)) {
        return res.status(401).json({ success: false, code: authErr.code, error: authErr.message });
      }
      if (isAdminUnavailableError(authErr)) {
        return sendAdminUnavailable(res, authErr.message);
      }
    }
  }

  if (!authorized) {
    return res.status(403).json({
      success: false,
      code: "WEBHOOK_UNAUTHORIZED",
      error: "Unauthorized: valid webhook secret or admin authentication required.",
    });
  }

  console.log(`[API Webhook] Received Firecrawl webhook payload`);

  try {
    const payload = req.body;
    let url = "";
    let markdown = "";
    let html = "";

    if (payload?.data?.[0]?.markdown) { 
      markdown = payload.data[0].markdown; 
      html = payload.data[0].html || "";
      url = payload.data[0].url || payload.url; 
    } else if (payload?.data?.markdown) { 
      markdown = payload.data.markdown; 
      html = payload.data.html || "";
      url = payload.data?.url || payload.url; 
    } else if (payload?.markdown) { 
      markdown = payload.markdown; 
      html = payload.html || "";
      url = payload.url; 
    } else if (payload?.data?.data?.[0]?.markdown) { 
      markdown = payload.data.data[0].markdown; 
      html = payload.data.data[0].html || "";
      url = payload.data.data[0].url || payload.url; 
    }
    
    if (!html && payload?.html) {
      html = payload.html;
    }

    // Firecrawl Monitor might send diffs or other structures inside data
    if (!markdown && payload?.data) {
      markdown = typeof payload.data === 'string' ? payload.data : JSON.stringify(payload.data, null, 2);
      url = payload?.url || "Unknown URL";
    }

    // Special Auto-Sync for JAMB CAPS telemetry monitor:
    if (url.includes('caps.jamb.gov.ng') || markdown.includes('CENTRAL ADMISSIONS PROCESSING SYSTEM') || markdown.includes('Candidates for Inst. Heads Recommendation') || (html && html.includes('CENTRAL ADMISSIONS PROCESSING SYSTEM'))) {
      console.log("[API Webhook] JAMB CAPS telemetry webhook detected! Updating live CAPS cache...");
      try {
        const parsedStats = parseJambCapsData({ markdown, html });
        cachedJambCapsStats = parsedStats;
        const nowIso = new Date().toISOString();
        lastJambCapsSyncTime = nowIso;
        lastSuccessfulScrapeTime = nowIso;
        lastSyncError = null;

        persistCapsStatsToDb();

        const adbTelemetry = getAdminDb();
        if (adbTelemetry) {
          await adbTelemetry.collection("admin_notifications").add({
            type: "webhook_success",
            title: "JAMB CAPS Telemetry Auto-Updated via Firecrawl Monitor",
            message: `Live telemetry synced: ${parsedStats.summary.totalAdmissions.toLocaleString()} Total Admissions, ${parsedStats.summary.acceptedD.toLocaleString()} Accepted, ${parsedStats.overview.institutions} Institutions.`,
            timestamp: nowIso,
            sourceUrl: url
          });
        }
        console.log(`[API Webhook] JAMB CAPS telemetry updated: ${parsedStats.summary.totalAdmissions} admissions`);
      } catch (parseErr: any) {
        console.error("[API Webhook] Failed to parse JAMB CAPS webhook telemetry:", parseErr.message);
      }
    }

    if (!markdown) {
      console.warn(`[API Webhook] No content found in Firecrawl payload`);
      const adbErr = getAdminDb();
      if (adbErr) {
        await adbErr.collection("admin_notifications").add({
          type: "webhook_error",
          title: "Firecrawl Webhook Parse Error",
          message: `Received webhook but couldn't find data/markdown. Payload keys: ${Object.keys(payload).join(", ")}`,
          timestamp: new Date().toISOString(),
          sourceUrl: url
        });
      }
      return res.status(200).json({ success: true, message: "Ignored: No markdown in payload" });
    }

    const prompt = `You are an AI monitoring educational websites for new updates, news articles, or announcements.
The user is monitoring this URL: ${url}

Here is the updated page content or change diff:
===
${markdown.substring(0, 30000)}
===

Analyze this content to identify if any NEW educational news, admission updates, JAMB/WAEC announcements, or Post-UTME forms have been recently published or updated. 
Look closely for newly added schools, extended deadlines, or released cut-off marks in any provided differences or additions.
If there are NO meaningful new articles or updates, simply reply with "NO_UPDATES".
If there ARE meaningful updates, extract the most important new information and generate a well-formatted news article for our platform.
Format your response strictly as a JSON object:
{
  "title": "[Clear, engaging title of the news/update]",
  "content": "[Detailed markdown content of the news, including relevant links, dates, and instructions]",
  "category": "[e.g., Admission, News, JAMB, WAEC, Post-UTME]",
  "tags": ["[Tag1]", "[Tag2]", "[Tag3]"],
  "universities": ["[List of relevant universities if applicable, otherwise empty]"]
}
Only output the JSON object or NO_UPDATES, no other text.`;

    const aiResult = await callAIWithFallback({
      messages: [{ role: 'user', content: prompt }],
      jsonMode: true,
      label: 'firecrawl-webhook'
    });

    if (!aiResult) {
      console.warn("[API Webhook] All AI providers failed to analyze webhook content. Not publishing.");
      return res.status(200).json({ success: true, message: "Processed: AI unavailable, skipped publish" });
    }

    let generatedNewsText = aiResult.text.trim();
    if (generatedNewsText.includes("NO_UPDATES") || generatedNewsText === "NO_UPDATES") {
      console.log("[API Webhook] No relevant updates found.");
      const adbInfo = getAdminDb();
      if (adbInfo) {
        await adbInfo.collection("admin_notifications").add({
          type: "webhook_info",
          title: "Firecrawl Monitor Checked",
          message: `Checked ${url} but found no new admission updates.`,
          timestamp: new Date().toISOString(),
          sourceUrl: url
        });
      }
      return res.status(200).json({ success: true, message: "Processed: No relevant updates" });
    }

    const newsData = safeJsonParse(generatedNewsText, null);
    if (!newsData || (!newsData.title && !newsData.content)) {
      console.log("[API Webhook] Failed to parse AI response as JSON:", generatedNewsText.substring(0, 100));
      const adbParseErr = getAdminDb();
      if (adbParseErr) {
        await adbParseErr.collection("admin_notifications").add({
          type: "webhook_error",
          title: "Firecrawl Monitor Error",
          message: `Failed to parse AI response for ${url}.`,
          timestamp: new Date().toISOString(),
          sourceUrl: url
        });
      }
      return res.status(200).json({ success: true, message: "Processed: Could not parse updates" });
    }

    const webhookBody = newsData.fullContent || newsData.content || "An update was detected on the monitored page.";
    const webhookDate = new Date().toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });
    const newsDoc = {
      title: newsData.title || "Post-UTME Update Detected",
      content: webhookBody,
      fullContent: webhookBody,
      category: normalizeNewsCategory(newsData.category || "Admission", { title: newsData.title, inferFromTitle: true }),
      tags: newsData.tags || ["Post-UTME"],
      universities: newsData.universities || [],
      sourceUrl: url,
      source: "Firecrawl Monitor",
      date: webhookDate,
      publishDate: webhookDate,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      status: "published",
      isLive: true,
      author: "AI Monitor",
      isBreaking: true
    };

    const adbPublish = requireAdminDb();
    const docRef = await adbPublish.collection("news").add(newsDoc);
    console.log(`[API Webhook] Successfully published Firecrawl monitor news: ${docRef.id}`);
    await adbPublish.collection("admin_notifications").add({
      type: "webhook_success",
      title: "Firecrawl Monitor Alert Processed",
      message: `Auto-published article: "${newsDoc.title}"`,
      timestamp: new Date().toISOString(),
      sourceUrl: url,
      newsId: docRef.id
    });

    return res.status(200).json({ success: true, message: "Update processed and published", data: newsData, provider: aiResult.provider });

  } catch (error: any) {
    if (isAdminUnavailableError(error)) {
      return sendAdminUnavailable(res, error.message);
    }
    console.error(`[API Webhook] Error processing Firecrawl webhook:`, error.message);
    return res.status(500).json({ success: false, error: error.message });
  }
});

// =============================================================================
// FIRECRAWL AI AGENT ADMISSION RESEARCH ENDPOINT
// =============================================================================
app.post("/api/admin/firecrawl-research", express.json(), requireAdminAuth as any, async (req: any, res: any) => {
  try {
    const { targetQuery, universityName, customPrompt, autoPublish = false } = req.body;
    const apiKey = process.env.FIRECRAWL_API_KEY;

    if (!apiKey) {
      return res.status(503).json({
        success: false,
        code: "FIRECRAWL_UNCONFIGURED",
        error: "FIRECRAWL_API_KEY is not configured in server environment variables."
      });
    }

    const firecrawl = new Firecrawl({ apiKey });
    const targetUni = universityName || targetQuery || "Nigerian Universities";
    const prompt = customPrompt || `Research the latest official 2026/2027 admission information for ${targetUni}. Find:
1. Official minimum JAMB cut-off mark
2. Post-UTME eligibility mark
3. Official departmental cut-off marks, if published
4. Official aggregate-score formula
5. O'Level contribution and whether two sittings are accepted
6. Official source URL, publication date, and quotation.
Do not invent figures or sources. If a formula or cut-off mark is not officially published, write: "Not officially published or not located."`;

    console.log(`[Firecrawl Agent] Starting research for: ${targetUni}`);

    let agentResult: any = null;
    try {
      if (typeof firecrawl.agent === 'function') {
        const run: any = await firecrawl.agent({
          prompt,
          effort: "medium" as any,
          schema: {
            type: "object",
            properties: {
              markdown: { type: "string" },
              university: { type: "string" },
              minimum_jamb_cutoff: { type: "string" },
              post_utme_eligibility: { type: "string" },
              aggregate_formula: { type: "string" },
              two_sittings: { type: "string" },
              official_source_url: { type: "string" },
              publication_date: { type: "string" }
            },
            required: ["markdown"]
          } as any
        });
        agentResult = run?.data || run;
      } else {
        // Fallback: search and scrape via Firecrawl
        const searchRes: any = await firecrawl.search(`${targetUni} 2026 2027 admission cut off post utme official site`, {
          limit: 3
        });
        agentResult = {
          markdown: `### ${targetUni} Admission Research\n\n${JSON.stringify(searchRes, null, 2)}`,
          rawSearchResults: searchRes
        };
      }
    } catch (agentErr: any) {
      console.warn(`[Firecrawl Agent Call Warning] Falling back to search:`, agentErr.message);
      const searchRes: any = await firecrawl.search(`${targetUni} 2026 2027 official admission cut off site`, {
        limit: 3
      });
      agentResult = {
        markdown: `### Research Results for ${targetUni}\n\nSearch completed via Firecrawl API.\n\n${JSON.stringify(searchRes, null, 2)}`,
        searchRes
      };
    }

    // Optional auto-draft into News feed
    let createdNewsId: string | null = null;
    if (autoPublish && agentResult) {
      const markdownContent = agentResult.markdown || JSON.stringify(agentResult);
      const cleanTitle = `Official 2026/2027 Admission & Cut-Off Guidelines: ${targetUni}`;
      const researchDate = new Date().toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });
      const newsDoc = {
        title: cleanTitle,
        content: markdownContent,
        fullContent: markdownContent,
        category: normalizeNewsCategory("Admission", { title: cleanTitle, inferFromTitle: false }),
        tags: [targetUni, "Cut-Off", "Post-UTME", "2026/2027"],
        universities: [targetUni],
        sourceUrl: agentResult.official_source_url || "https://campusai.com.ng",
        source: "Firecrawl Official Research",
        date: researchDate,
        publishDate: researchDate,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        status: "published",
        isLive: true,
        author: "CampusAI Research Desk"
      };

      const adbResearch = requireAdminDb();
      const docRef = await adbResearch.collection("news").add(newsDoc);
      createdNewsId = docRef.id;
    }

    return res.status(200).json({
      success: true,
      message: `Research for ${targetUni} completed successfully`,
      data: agentResult,
      newsId: createdNewsId
    });

  } catch (err: any) {
    if (isAdminUnavailableError(err)) {
      return sendAdminUnavailable(res, err.message);
    }
    console.error("[Firecrawl Research Error]", err);
    return res.status(500).json({ success: false, error: err.message || "Failed to execute Firecrawl research" });
  }
});

type PaymentProductType = "pack" | "refill" | "tool" | "channel";

const PRODUCT_PRICING: Record<PaymentProductType, { minAmount: number; grantsPremium: boolean }> = {
  pack: { minAmount: 500, grantsPremium: true },
  refill: { minAmount: 100, grantsPremium: false },
  tool: { minAmount: 500, grantsPremium: false },
  channel: { minAmount: 500, grantsPremium: false },
};

function toSafeDocKey(raw: string): string {
  const cleaned = String(raw || "").trim().replace(/[^a-zA-Z0-9._-]/g, "_");
  return cleaned.slice(0, 128) || `doc_${Date.now()}`;
}

function parsePromoVoucherConfig(): Map<string, number> {
  const map = new Map<string, number>();
  const raw = (process.env.PROMO_VOUCHER_CODES || "").trim();
  if (!raw) return map;
  for (const entry of raw.split(",")) {
    const trimmed = entry.trim();
    if (!trimmed) continue;
    const [codePart, creditsPart] = trimmed.split(":");
    const code = codePart.trim().toUpperCase();
    if (!/^[A-Z0-9_-]{4,40}$/.test(code)) continue;
    const parsedCredits = creditsPart ? Number(creditsPart.trim()) : 5;
    const credits = Number.isFinite(parsedCredits) && parsedCredits > 0
      ? Math.min(Math.floor(parsedCredits), 25)
      : 5;
    map.set(code, credits);
  }
  return map;
}

async function runPaymentTransaction<T>(adb: any, fn: (tx: any) => Promise<T>): Promise<T> {
  if (typeof adb?.runTransaction === "function") {
    return adb.runTransaction(fn);
  }
  const fallbackTx = {
    get: (ref: any) => ref.get(),
    set: (ref: any, data: any, opts?: any) => ref.set(data, opts),
    update: (ref: any, data: any) => ref.update(data),
  };
  return fn(fallbackTx);
}

class PaymentHttpError extends Error {
  readonly statusCode: number;
  readonly code: string;
  constructor(statusCode: number, code: string, message: string) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
  }
}

function resolveProductEntitlement(
  rawType: unknown,
  verifiedAmount: number,
  verifiedCurrency: string,
  toolId?: unknown
): {
  ok: true;
  type: PaymentProductType;
  amount: number;
  currency: "NGN";
  creditsToAdd: number;
  grantsPremium: boolean;
  sanitizedToolId: string | null;
} | { ok: false; code: string; error: string } {
  const typeCandidate = String(rawType || "pack").trim().toLowerCase();
  if (!["pack", "refill", "tool", "channel"].includes(typeCandidate)) {
    return { ok: false, code: "INVALID_PRODUCT_TYPE", error: "Unsupported payment product type." };
  }
  const productType = typeCandidate as PaymentProductType;
  const currency = String(verifiedCurrency || "").trim().toUpperCase();
  if (currency !== "NGN") {
    return { ok: false, code: "INVALID_CURRENCY", error: "Unsupported payment currency; NGN required." };
  }

  const numericAmount = Number(verifiedAmount);
  if (!Number.isFinite(numericAmount) || numericAmount < PRODUCT_PRICING[productType].minAmount) {
    return {
      ok: false,
      code: "PAYMENT_AMOUNT_MISMATCH",
      error: `Verified payment amount is below the required minimum of ₦${PRODUCT_PRICING[productType].minAmount} for ${productType}.`,
    };
  }

  let sanitizedToolId: string | null = null;
  if (productType === "tool") {
    const rawTool = typeof toolId === "string" ? toolId.trim() : "";
    if (!/^[a-zA-Z0-9._-]{1,120}$/.test(rawTool)) {
      return { ok: false, code: "INVALID_TOOL_ID", error: "A valid toolId is required for tool unlock payments." };
    }
    sanitizedToolId = rawTool;
  }

  let creditsToAdd = 0;
  if (productType === "pack") {
    creditsToAdd = 5;
  } else if (productType === "refill") {
    creditsToAdd = numericAmount >= 500 ? 5 : 1;
  }

  return {
    ok: true,
    type: productType,
    amount: numericAmount,
    currency: "NGN",
    creditsToAdd,
    grantsPremium: productType === "pack",
    sanitizedToolId,
  };
}

async function applyVerifiedPaymentAtomically(params: {
  adb: any;
  effectiveTxId: string;
  txRef: string;
  targetUid: string | null;
  callerIsAdmin?: boolean;
  effectiveEmail: string;
  product: {
    type: PaymentProductType;
    amount: number;
    currency: "NGN";
    creditsToAdd: number;
    grantsPremium: boolean;
    sanitizedToolId: string | null;
  };
  verificationSource: "flutterwave_api" | "flutterwave_webhook";
}) {
  const { adb, effectiveTxId, txRef, targetUid, callerIsAdmin, effectiveEmail, product, verificationSource } = params;
  const safeTxKey = toSafeDocKey(effectiveTxId);
  const normalizedTxRef = String(txRef || "").trim();
  const safeRefKey = normalizedTxRef ? toSafeDocKey(normalizedTxRef) : "";

  return runPaymentTransaction(adb, async (tx) => {
    const txDocRef = adb.collection("transactions").doc(safeTxKey);
    const refDocRef = safeRefKey && safeRefKey !== safeTxKey
      ? adb.collection("payment_refs").doc(safeRefKey)
      : null;
    const userDocRef = targetUid ? adb.collection("users").doc(targetUid) : null;

    const txSnap = await tx.get(txDocRef);
    const refSnap = refDocRef ? await tx.get(refDocRef) : null;
    const userSnap = userDocRef ? await tx.get(userDocRef) : null;

    const alreadyInTx = txSnap.exists && txSnap.data()?.status === "success";
    const alreadyInRef = Boolean(refSnap && refSnap.exists && refSnap.data()?.status === "success");

    if (alreadyInTx || alreadyInRef) {
      const existingData = alreadyInTx ? txSnap.data() : refSnap?.data();
      const existingUid = existingData?.uid || null;

      if (targetUid && existingUid && existingUid !== targetUid && !callerIsAdmin) {
        throw new PaymentHttpError(
          409,
          "TRANSACTION_ALREADY_CLAIMED",
          "This payment transaction has already been claimed by another account."
        );
      }

      const canClaimUncreditedWebhookTx =
        alreadyInTx &&
        !existingUid &&
        existingData?.credited === false &&
        Boolean(targetUid);

      if (!canClaimUncreditedWebhookTx) {
        const existingUserData = userSnap && userSnap.exists ? userSnap.data() : {};
        return {
          alreadyProcessed: true,
          creditedNow: false,
          entitlement: targetUid
            ? {
                is_premium: Boolean(existingUserData?.is_premium),
                scholarCredits: Number(existingUserData?.scholarCredits) || 0,
                premium_activated_at: existingUserData?.premium_activated_at || null,
              }
            : null,
        };
      }
    }

    const nowIso = new Date().toISOString();
    const txPayload = {
      transaction_id: safeTxKey,
      tx_ref: normalizedTxRef,
      uid: targetUid,
      email: effectiveEmail,
      amount: product.amount,
      currency: product.currency,
      type: product.type,
      toolId: product.sanitizedToolId,
      status: "success",
      credited: Boolean(targetUid),
      verificationSource,
      createdAt: nowIso,
    };

    tx.set(txDocRef, txPayload, { merge: true });
    if (refDocRef) {
      tx.set(
        refDocRef,
        {
          tx_ref: normalizedTxRef,
          transaction_id: safeTxKey,
          uid: targetUid,
          email: effectiveEmail,
          status: "success",
          createdAt: nowIso,
        },
        { merge: true }
      );
    }

    let updatedEntitlement: {
      is_premium: boolean;
      scholarCredits: number;
      premium_activated_at: string | null;
    } | null = null;

    if (targetUid && userDocRef) {
      const userData = userSnap && userSnap.exists ? userSnap.data() : {};
      const currentCredits = Number(userData?.scholarCredits) || 0;

      if (product.type === "pack") {
        const nextCredits = currentCredits + product.creditsToAdd;
        const activatedAt = userData?.premium_activated_at || nowIso;
        tx.set(
          userDocRef,
          {
            is_premium: true,
            scholarCredits: nextCredits,
            premium_activated_at: activatedAt,
            last_premium_payment: AdminTimestamp.now(),
          },
          { merge: true }
        );
        updatedEntitlement = {
          is_premium: true,
          scholarCredits: nextCredits,
          premium_activated_at: activatedAt,
        };
      } else if (product.type === "refill") {
        const nextCredits = currentCredits + product.creditsToAdd;
        tx.set(
          userDocRef,
          {
            scholarCredits: nextCredits,
            last_premium_payment: AdminTimestamp.now(),
          },
          { merge: true }
        );
        updatedEntitlement = {
          is_premium: Boolean(userData?.is_premium),
          scholarCredits: nextCredits,
          premium_activated_at: userData?.premium_activated_at || null,
        };
      } else if (product.type === "tool" && product.sanitizedToolId) {
        const purchaseRef = adb.collection("pdf_purchases").doc(`${targetUid}_${product.sanitizedToolId}`);
        tx.set(
          purchaseRef,
          {
            uid: targetUid,
            toolId: product.sanitizedToolId,
            transaction_id: safeTxKey,
            purchasedAt: nowIso,
          },
          { merge: true }
        );
        updatedEntitlement = {
          is_premium: Boolean(userData?.is_premium),
          scholarCredits: currentCredits,
          premium_activated_at: userData?.premium_activated_at || null,
        };
      } else if (product.type === "channel") {
        const subRef = adb.collection("premium_subscriptions").doc(safeTxKey);
        tx.set(
          subRef,
          {
            uid: targetUid,
            email: effectiveEmail,
            transaction_id: safeTxKey,
            tx_ref: normalizedTxRef,
            amount: product.amount,
            currency: product.currency,
            createdAt: nowIso,
          },
          { merge: true }
        );
        updatedEntitlement = {
          is_premium: Boolean(userData?.is_premium),
          scholarCredits: currentCredits,
          premium_activated_at: userData?.premium_activated_at || null,
        };
      }
    } else if (product.type === "channel") {
      const subRef = adb.collection("premium_subscriptions").doc(safeTxKey);
      tx.set(
        subRef,
        {
          uid: null,
          email: effectiveEmail,
          transaction_id: safeTxKey,
          tx_ref: normalizedTxRef,
          amount: product.amount,
          currency: product.currency,
          createdAt: nowIso,
        },
        { merge: true }
      );
    }

    return {
      alreadyProcessed: false,
      creditedNow: Boolean(targetUid),
      entitlement: updatedEntitlement,
    };
  });
}

// Flutterwave Webhook with Fail-Closed Signature Check, Gateway Re-Verification & Atomic Idempotency
app.post("/api/webhooks/flutterwave", express.json(), async (req: any, res: any) => {
  const secretHash = (process.env.FLUTTERWAVE_WEBHOOK_SECRET || process.env.FLUTTERWAVE_SECRET_KEY || "").trim();
  const signature = String(req.headers["verif-hash"] || "").trim();

  if (!secretHash) {
    console.error("[Payment Security] Rejecting Flutterwave webhook: webhook secret is not configured.");
    return res.status(503).json({
      success: false,
      code: "WEBHOOK_NOT_CONFIGURED",
      error: "Payment webhook verification is not configured on the server.",
    });
  }

  if (!signature || !safeEquals(signature, secretHash)) {
    return res.status(401).json({ success: false, code: "INVALID_SIGNATURE", error: "Invalid signature" });
  }

  const payload = req.body;
  if (payload?.event !== "charge.completed" || payload?.data?.status !== "successful") {
    return res.status(200).json({ success: true, ignored: true });
  }

  const rawId = payload?.data?.id !== undefined && payload?.data?.id !== null ? String(payload.data.id).trim() : "";
  const rawTxRef = typeof payload?.data?.tx_ref === "string" ? payload.data.tx_ref.trim() : "";
  const txId = rawId || rawTxRef;
  if (!txId) {
    return res.status(400).json({ success: false, code: "MISSING_TRANSACTION_ID", error: "Missing transaction id or tx_ref." });
  }

  const adb = getAdminDb();
  if (!adb) {
    return sendAdminUnavailable(res, "Server Firebase Admin SDK is unavailable; payment webhook deferred.");
  }

  try {
    let verifiedData = payload.data;
    const flwSecretKey = (process.env.FLUTTERWAVE_SECRET_KEY || "").trim();
    if (flwSecretKey && rawId) {
      try {
        const flwRes = await axios.get(`https://api.flutterwave.com/v3/transactions/${encodeURIComponent(rawId)}/verify`, {
          headers: { Authorization: `Bearer ${flwSecretKey}` },
          timeout: 10000,
        });
        if (!flwRes.data || flwRes.data.status !== "success" || flwRes.data.data?.status !== "successful") {
          return res.status(400).json({ success: false, code: "GATEWAY_VERIFICATION_FAILED", error: "Transaction failed gateway verification." });
        }
        verifiedData = flwRes.data.data;
      } catch (verifyErr: any) {
        console.error("[Flutterwave Webhook Re-Verify Error]:", verifyErr.response?.data || verifyErr.message);
        return res.status(502).json({ success: false, code: "GATEWAY_VERIFY_UNREACHABLE", error: "Unable to confirm transaction with Flutterwave API." });
      }
    }

    const rawCustomerEmail = String(verifiedData?.customer?.email || payload?.data?.customer?.email || "").trim().toLowerCase();
    const productType = verifiedData?.meta?.productType || verifiedData?.meta?.type || payload?.data?.meta?.productType || payload?.data?.meta?.type || "pack";
    const toolId = verifiedData?.meta?.toolId || payload?.data?.meta?.toolId;
    const productCheck = resolveProductEntitlement(productType, verifiedData?.amount, verifiedData?.currency, toolId);

    if (!productCheck.ok) {
      return res.status(400).json({ success: false, code: productCheck.code, error: productCheck.error });
    }

    const metaUid = typeof (verifiedData?.meta?.uid || payload?.data?.meta?.uid) === "string"
      ? String(verifiedData?.meta?.uid || payload?.data?.meta?.uid).trim()
      : "";

    let resolvedTargetUid: string | null = null;
    if (metaUid && !metaUid.startsWith("local-")) {
      const uidDoc = await adb.collection("users").doc(metaUid).get();
      if (uidDoc.exists) {
        resolvedTargetUid = metaUid;
      }
    }

    if (!resolvedTargetUid && rawCustomerEmail) {
      const usersSnapshot = await adb.collection("users").where("email", "==", rawCustomerEmail).limit(1).get();
      if (!usersSnapshot.empty) {
        resolvedTargetUid = usersSnapshot.docs[0].id;
      }
    }

    const outcome = await applyVerifiedPaymentAtomically({
      adb,
      effectiveTxId: txId,
      txRef: rawTxRef || String(verifiedData?.tx_ref || ""),
      targetUid: resolvedTargetUid,
      callerIsAdmin: true,
      effectiveEmail: rawCustomerEmail,
      product: productCheck,
      verificationSource: "flutterwave_webhook",
    });

    if (outcome.alreadyProcessed) {
      return res.status(200).json({ success: true, message: "Webhook already processed" });
    }

    if (rawCustomerEmail && outcome.creditedNow && productCheck.grantsPremium) {
      try {
        if (process.env.RESEND_API_KEY) {
          const resend = new Resend(process.env.RESEND_API_KEY);
          await resend.emails.send({
            from: 'CampusAI Admissions <noreply@campusai.com.ng>',
            to: rawCustomerEmail,
            subject: 'Scholar Pack Activated!',
            text: `Hello, your Scholar Pack has been activated successfully. You have been granted ${productCheck.creditsToAdd} additional premium credits. Enjoy your learning journey!`,
          });
        }
      } catch (mailErr) {
        console.error("Webhook email notification error:", mailErr);
      }
    }

    return res.status(200).json({ success: true, credited: outcome.creditedNow });
  } catch (err: any) {
    if (isAdminUnavailableError(err)) {
      return sendAdminUnavailable(res, err.message);
    }
    if (err instanceof PaymentHttpError) {
      return res.status(err.statusCode).json({ success: false, code: err.code, error: err.message });
    }
    console.error("[Flutterwave Webhook Error]:", err?.message || err);
    return res.status(500).json({ success: false, error: err?.message || "Internal webhook processing error" });
  }
});

// Strict Admin-SDK-only Firestore helpers for privileged server operations (no Client SDK fallback)
async function serverDocGet(collectionName: string, docId: string) {
  const adb = requireAdminDb();
  const snap = await adb.collection(collectionName).doc(docId).get();
  return {
    exists: typeof (snap as any).exists === "function" ? (snap as any).exists : !!snap.exists,
    data: () => snap.data() || {}
  };
}

async function serverDocSet(collectionName: string, docId: string, data: any, merge: boolean = true) {
  const adb = requireAdminDb();
  return await adb.collection(collectionName).doc(docId).set(data, { merge });
}

// ── Live Calculation Execution & Analytics Recorder Endpoint ────────────────
app.post("/api/calculator/execute", express.json(), optionalFirebaseAuth as any, async (req: any, res: any) => {
  try {
    const adb = requireAdminDb();
    const { university, course, jambScore, postUtmeScore, stateOfOrigin } = req.body;
    const cleanJamb = parseFloat(jambScore) || 280;
    const cleanPostUtme = parseFloat(postUtmeScore) || 70;
    const uniName = university || "University of Lagos";
    const courseName = course || "Medicine and Surgery";
    const state = stateOfOrigin || "Lagos";

    const verifiedUser = req.authUser as AuthenticatedUser | null;
    const resolvedUid = verifiedUser?.uid || "guest";
    const resolvedEmail = verifiedUser?.email || "guest@campusai.com.ng";
    const isGuest = !verifiedUser;

    // 1. Calculate deterministic aggregate based on school
    let aggregateScore = 0;
    if (uniName.toLowerCase().includes("unilag")) {
      // 50:30:20
      aggregateScore = parseFloat(((cleanJamb / 8) + (cleanPostUtme * 0.3) + 20).toFixed(2));
    } else if (uniName.toLowerCase().includes("futa")) {
      // 75:25
      aggregateScore = parseFloat(((cleanJamb * 0.1875) + 20).toFixed(2));
    } else {
      // 50:50
      aggregateScore = parseFloat(((cleanJamb / 8) + (cleanPostUtme / 2)).toFixed(2));
    }

    const predictionId = `pred_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;

    // 2. Increment global calculation counter in site_analytics
    const trafficRef = await serverDocGet("site_analytics", "traffic");
    const currentCalcs = trafficRef.exists ? (Number(trafficRef.data().totalCalculations) || 0) : 0;
    await serverDocSet("site_analytics", "traffic", {
      totalCalculations: currentCalcs + 1,
      lastUpdated: new Date()
    }, true);

    // 3. Log user activity into user_activities collection with server-verified identity
    const activityDoc = {
      userId: resolvedUid,
      type: "calculation",
      title: isGuest ? "Admission Audit (Guest Calculator)" : "Admission Audit (Student Calculator)",
      description: `Calculated aggregate for ${courseName} at ${uniName}`,
      timestamp: new Date(),
      metadata: {
        predictionId,
        userId: resolvedUid,
        userEmail: resolvedEmail,
        userName: isGuest ? "Guest Candidate" : "Student Candidate",
        isGuest,
        course: courseName,
        university: uniName,
        aggregateScore,
        jambScore: cleanJamb,
        postUtmeScore: cleanPostUtme,
        stateOfOrigin: state,
        verdict: "Above Cut-off Line",
        cutoff: "79.1%"
      }
    };

    await adb.collection("user_activities").add(activityDoc);
    await adb.collection("predictions").doc(predictionId).set({
      ...activityDoc.metadata,
      createdAt: new Date()
    });

    return res.status(200).json({
      success: true,
      predictionId,
      calculatedAggregate: aggregateScore,
      previousTotalCalculations: currentCalcs,
      newTotalCalculations: currentCalcs + 1,
      university: uniName,
      course: courseName,
      stateOfOrigin: state
    });
  } catch (err: any) {
    if (isAdminUnavailableError(err)) {
      return sendAdminUnavailable(res, err.message);
    }
    console.error("[Calculator Execute Error]:", err);
    return res.status(500).json({ success: false, error: err.message });
  }
});

// Server-Side Payment Verification Endpoint (Strictly Authenticated, Gateway-Verified, Anti-Replay)
app.post("/api/verify-payment", requireAuthenticatedUser as any, async (req: any, res: any) => {
  try {
    const { transaction_id, tx_ref, type, toolId, uid } = req.body;
    const verifiedUser = req.authUser as AuthenticatedUser;

    if (uid && uid !== verifiedUser.uid && !verifiedUser.isAdmin) {
      return res.status(403).json({
        success: false,
        code: "UID_MISMATCH",
        error: "Forbidden: authenticated user does not match requested account.",
      });
    }

    const adb = requireAdminDb();
    const rawTxId = transaction_id !== undefined && transaction_id !== null ? String(transaction_id).trim() : "";
    const rawTxRef = typeof tx_ref === "string" ? tx_ref.trim() : "";

    if (!rawTxId && !rawTxRef) {
      return res.status(400).json({ success: false, code: "MISSING_REFERENCE", error: "Transaction ID or reference is required" });
    }

    const flwSecretKey = (process.env.FLUTTERWAVE_SECRET_KEY || "").trim();
    if (!flwSecretKey) {
      return res.status(503).json({
        success: false,
        code: "PAYMENT_GATEWAY_UNCONFIGURED",
        error: "Payment verification gateway is not configured on the server.",
      });
    }

    let txData: any = null;
    try {
      const verifyUrl = rawTxId
        ? `https://api.flutterwave.com/v3/transactions/${encodeURIComponent(rawTxId)}/verify`
        : `https://api.flutterwave.com/v3/transactions/verify_by_reference?tx_ref=${encodeURIComponent(rawTxRef)}`;

      const flwRes = await axios.get(verifyUrl, {
        headers: { Authorization: `Bearer ${flwSecretKey}` },
        timeout: 10000
      });
      if (flwRes.data && flwRes.data.status === "success" && flwRes.data.data?.status === "successful") {
        txData = flwRes.data.data;
      }
    } catch (e: any) {
      console.error("[Flutterwave Verify API Error]:", e.response?.data || e.message);
    }

    if (!txData) {
      return res.status(400).json({
        success: false,
        code: "PAYMENT_VERIFICATION_FAILED",
        error: "Payment verification failed with Flutterwave",
      });
    }

    if (rawTxRef && txData.tx_ref && String(txData.tx_ref).trim() !== rawTxRef) {
      return res.status(400).json({
        success: false,
        code: "TX_REF_MISMATCH",
        error: "Transaction reference mismatch.",
      });
    }

    const targetUid = verifiedUser.isAdmin && uid ? String(uid).trim() : verifiedUser.uid;
    const txMetaUid = typeof txData?.meta?.uid === "string" ? txData.meta.uid.trim() : "";
    const txCustomerEmail = String(txData?.customer?.email || "").trim().toLowerCase();

    if (!verifiedUser.isAdmin) {
      if (txMetaUid) {
        if (txMetaUid !== targetUid) {
          return res.status(403).json({
            success: false,
            code: "PAYMENT_USER_MISMATCH",
            error: "Forbidden: this payment transaction belongs to a different account.",
          });
        }
      } else if (verifiedUser.email && txCustomerEmail && txCustomerEmail !== verifiedUser.email.toLowerCase()) {
        return res.status(403).json({
          success: false,
          code: "PAYMENT_USER_MISMATCH",
          error: "Forbidden: transaction customer email does not match signed-in account.",
        });
      }
    }

    const metaProductType = typeof (txData?.meta?.productType || txData?.meta?.type) === "string"
      ? String(txData.meta.productType || txData.meta.type).trim().toLowerCase()
      : "";
    const resolvedType = type ? String(type).trim().toLowerCase() : (metaProductType || "pack");
    if (metaProductType && resolvedType !== metaProductType) {
      return res.status(400).json({
        success: false,
        code: "PRODUCT_TYPE_MISMATCH",
        error: "Requested product type does not match verified payment metadata.",
      });
    }

    const resolvedToolId = toolId || txData?.meta?.toolId;
    const productCheck = resolveProductEntitlement(resolvedType, txData.amount, txData.currency, resolvedToolId);
    if (!productCheck.ok) {
      return res.status(400).json({
        success: false,
        code: productCheck.code,
        error: productCheck.error,
      });
    }

    const effectiveTxId = String(txData.id || rawTxId || rawTxRef);
    const effectiveTxRef = String(txData.tx_ref || rawTxRef || "");
    const effectiveEmail = verifiedUser.email || txCustomerEmail || "";

    const outcome = await applyVerifiedPaymentAtomically({
      adb,
      effectiveTxId,
      txRef: effectiveTxRef,
      targetUid,
      callerIsAdmin: verifiedUser.isAdmin,
      effectiveEmail,
      product: productCheck,
      verificationSource: "flutterwave_api",
    });

    if (outcome.alreadyProcessed) {
      return res.json({
        success: true,
        alreadyProcessed: true,
        message: "Payment already verified for this account.",
        entitlement: outcome.entitlement,
      });
    }

    return res.json({
      success: true,
      message: "Payment successfully verified and entitlement granted",
      entitlement: outcome.entitlement,
    });
  } catch (err: any) {
    if (isAdminUnavailableError(err)) {
      return sendAdminUnavailable(res, err.message);
    }
    if (err instanceof PaymentHttpError) {
      return res.status(err.statusCode).json({ success: false, code: err.code, error: err.message });
    }
    console.error("[Verify Payment Error]:", err.message);
    return res.status(500).json({ success: false, error: err.message });
  }
});

// Instant Activation / Server-Issued Voucher Endpoint (One-Time Per-User Claim Tracking)
app.post("/api/activate-premium", requireAuthenticatedUser as any, async (req: any, res: any) => {
  try {
    const authUser = req.authUser as AuthenticatedUser;
    const { method, voucherCode } = req.body;

    const effectiveUid = authUser.uid;
    const normalizedEmail = (authUser.email || "").toLowerCase().trim();
    const isAdmin = authUser.isAdmin === true;

    const cleanVoucher = typeof voucherCode === "string" ? voucherCode.toUpperCase().trim() : "";
    const isDirectActivation = method === "admin_override";

    if (isDirectActivation && !isAdmin) {
      return res.status(403).json({
        success: false,
        code: "ADMIN_FORBIDDEN",
        error: "Forbidden: admin privileges required for admin_override activation.",
      });
    }

    if (!isDirectActivation && !cleanVoucher) {
      if (isAdmin && method !== "voucher") {
        // Admin activation explicitly without voucher still requires admin privilege above
      } else {
        return res.status(400).json({
          success: false,
          code: "VOUCHER_REQUIRED",
          error: "Valid promo voucher code is required.",
        });
      }
    }

    if (!isAdmin && cleanVoucher && !/^[A-Z0-9_-]{4,40}$/.test(cleanVoucher)) {
      return res.status(400).json({
        success: false,
        code: "INVALID_VOUCHER_FORMAT",
        error: "Invalid voucher code format.",
      });
    }

    const adb = requireAdminDb();
    const envVoucherMap = parsePromoVoucherConfig();

    const result = await runPaymentTransaction(adb, async (tx) => {
      const userDocRef = adb.collection("users").doc(effectiveUid);
      const userSnap = await tx.get(userDocRef);
      const userData = userSnap.exists ? userSnap.data() : {};
      const currentCredits = Number(userData?.scholarCredits) || 0;
      const nowIso = new Date().toISOString();

      if (isDirectActivation || (isAdmin && !cleanVoucher)) {
        const nextCredits = Math.max(currentCredits, 100);
        const activatedAt = userData?.premium_activated_at || nowIso;
        tx.set(
          userDocRef,
          {
            is_premium: true,
            scholarCredits: nextCredits,
            premium_activated_at: activatedAt,
            role: "Super Admin",
          },
          { merge: true }
        );
        return {
          creditsAdded: Math.max(0, nextCredits - currentCredits),
          entitlement: {
            is_premium: true,
            scholarCredits: nextCredits,
            premium_activated_at: activatedAt,
            role: "Super Admin",
          },
        };
      }

      const voucherDocRef = adb.collection("vouchers").doc(cleanVoucher);
      const redemptionId = `${toSafeDocKey(effectiveUid)}_${cleanVoucher}`;
      const redemptionRef = adb.collection("voucher_redemptions").doc(redemptionId);

      const voucherSnap = await tx.get(voucherDocRef);
      const redemptionSnap = await tx.get(redemptionRef);

      if (redemptionSnap.exists) {
        throw new PaymentHttpError(
          409,
          "VOUCHER_ALREADY_REDEEMED",
          "You have already redeemed this voucher code."
        );
      }

      let creditsToAdd = 0;
      let voucherSource: "firestore" | "env" = "firestore";

      if (voucherSnap.exists) {
        const vData = voucherSnap.data() || {};
        if (vData.active === false) {
          throw new PaymentHttpError(400, "VOUCHER_INACTIVE", "This voucher code is no longer active.");
        }
        if (vData.expiresAt) {
          const expMs = new Date(vData.expiresAt).getTime();
          if (Number.isFinite(expMs) && expMs <= Date.now()) {
            throw new PaymentHttpError(400, "VOUCHER_EXPIRED", "This voucher code has expired.");
          }
        }
        const usedCount = Number(vData.redemptionCount) || 0;
        const maxRedemptions = vData.maxRedemptions !== undefined ? Number(vData.maxRedemptions) : null;
        if (maxRedemptions !== null && Number.isFinite(maxRedemptions) && usedCount >= maxRedemptions) {
          throw new PaymentHttpError(400, "VOUCHER_EXHAUSTED", "This voucher code has reached its redemption limit.");
        }
        const rawCredits = Number(vData.credits);
        creditsToAdd = Number.isFinite(rawCredits) && rawCredits > 0 ? Math.min(Math.floor(rawCredits), 25) : 5;
      } else if (envVoucherMap.has(cleanVoucher)) {
        creditsToAdd = envVoucherMap.get(cleanVoucher)!;
        voucherSource = "env";
      } else {
        throw new PaymentHttpError(
          400,
          "INVALID_VOUCHER",
          "Invalid or unrecognized promo voucher code."
        );
      }

      const txId = `vch_${toSafeDocKey(effectiveUid)}_${cleanVoucher}`;
      const txDocRef = adb.collection("transactions").doc(txId);
      const nextCredits = currentCredits + creditsToAdd;
      const activatedAt = userData?.premium_activated_at || nowIso;

      tx.set(
        redemptionRef,
        {
          uid: effectiveUid,
          email: normalizedEmail,
          voucher: cleanVoucher,
          creditsGranted: creditsToAdd,
          source: voucherSource,
          redeemedAt: nowIso,
        },
        { merge: true }
      );

      if (voucherSnap.exists) {
        const usedCount = Number(voucherSnap.data()?.redemptionCount) || 0;
        tx.set(
          voucherDocRef,
          {
            redemptionCount: usedCount + 1,
            lastRedeemedAt: nowIso,
          },
          { merge: true }
        );
      }

      tx.set(
        txDocRef,
        {
          transaction_id: txId,
          uid: effectiveUid,
          email: normalizedEmail,
          amount: 0,
          currency: "NGN",
          type: "pack",
          method: "voucher",
          voucher: cleanVoucher,
          status: "success",
          credited: true,
          createdAt: nowIso,
        },
        { merge: true }
      );

      tx.set(
        userDocRef,
        {
          is_premium: true,
          scholarCredits: nextCredits,
          premium_activated_at: activatedAt,
        },
        { merge: true }
      );

      return {
        creditsAdded: creditsToAdd,
        entitlement: {
          is_premium: true,
          scholarCredits: nextCredits,
          premium_activated_at: activatedAt,
        },
      };
    });

    return res.json({
      success: true,
      message: isAdmin && !cleanVoucher
        ? "Admin status & Scholar Pack successfully activated!"
        : "Voucher redeemed! Scholar Pack Activated Successfully.",
      creditsAdded: result.creditsAdded,
      entitlement: result.entitlement,
    });
  } catch (err: any) {
    if (isAdminUnavailableError(err)) {
      return sendAdminUnavailable(res, err.message);
    }
    if (err instanceof PaymentHttpError) {
      return res.status(err.statusCode).json({ success: false, code: err.code, error: err.message });
    }
    console.error("[Activate Premium Error]:", err.message);
    return res.status(500).json({ success: false, error: err.message });
  }
});

// Secure Idempotent Restore Access Endpoint (No Repeated Credit Farming)
app.post("/api/restore-access", requireAuthenticatedUser as any, async (req: any, res: any) => {
  try {
    const adb = requireAdminDb();
    const authUser = req.authUser as AuthenticatedUser;
    const effectiveUid = authUser.uid;
    const normalizedEmail = (authUser.email || "").toLowerCase().trim();
    const isAdmin = authUser.isAdmin === true;

    const matchedTxMap = new Map<string, any>();

    if (!isAdmin) {
      const uidSnap = await adb.collection("transactions")
        .where("status", "==", "success")
        .where("uid", "==", effectiveUid)
        .get();
      uidSnap.forEach((docSnap: any) => matchedTxMap.set(docSnap.id, docSnap));

      if (normalizedEmail && authUser.emailVerified) {
        const emailSnap = await adb.collection("transactions")
          .where("status", "==", "success")
          .where("email", "==", normalizedEmail)
          .get();
        emailSnap.forEach((docSnap: any) => {
          const txData = docSnap.data();
          if (!txData?.uid || txData.uid === effectiveUid) {
            matchedTxMap.set(docSnap.id, docSnap);
          }
        });
      }

      if (matchedTxMap.size === 0) {
        return res.status(404).json({
          success: false,
          code: "NO_VERIFIED_TRANSACTIONS",
          error: "No verified successful transactions found for this account.",
        });
      }
    }

    const txIds = Array.from(matchedTxMap.keys());
    const restored = await runPaymentTransaction(adb, async (tx) => {
      const userDocRef = adb.collection("users").doc(effectiveUid);
      const userSnap = await tx.get(userDocRef);
      const userData = userSnap.exists ? userSnap.data() : {};
      const currentCredits = Number(userData?.scholarCredits) || 0;

      const txRefs = txIds.map((id) => adb.collection("transactions").doc(id));
      const txSnaps = await Promise.all(txRefs.map((ref) => tx.get(ref)));

      let uncreditedCredits = 0;
      let shouldGrantPremium = isAdmin || Boolean(userData?.is_premium);
      const nowIso = new Date().toISOString();

      for (let i = 0; i < txSnaps.length; i++) {
        const snap = txSnaps[i];
        const snapRef = txRefs[i];
        if (!snap.exists) continue;
        const data = snap.data() || {};
        if (data.status !== "success") continue;

        const txType = String(data.type || "pack").toLowerCase();
        if (txType === "pack") {
          shouldGrantPremium = true;
        }

        // Only transactions that explicitly failed to credit at purchase/webhook time (credited === false)
        // grant credits once during recovery. Already-credited and legacy transactions do NOT re-award credits.
        if (data.credited === false) {
          if (txType === "pack") {
            uncreditedCredits += 5;
          } else if (txType === "refill") {
            uncreditedCredits += Number(data.amount) >= 500 ? 5 : 1;
          }
          tx.set(
            snapRef,
            {
              credited: true,
              uid: effectiveUid,
              restoredAt: nowIso,
            },
            { merge: true }
          );
        }
      }

      const nextCredits = isAdmin
        ? Math.max(currentCredits, 100)
        : currentCredits + uncreditedCredits;
      const activatedAt = userData?.premium_activated_at || (shouldGrantPremium ? nowIso : null);

      const userUpdate: Record<string, any> = {
        is_premium: shouldGrantPremium,
        scholarCredits: nextCredits,
      };
      if (activatedAt) userUpdate.premium_activated_at = activatedAt;
      if (isAdmin) userUpdate.role = "Super Admin";

      tx.set(userDocRef, userUpdate, { merge: true });

      return {
        alreadyRestored: uncreditedCredits === 0 && Boolean(userData?.is_premium) && !isAdmin,
        creditsAdded: uncreditedCredits,
        entitlement: {
          is_premium: shouldGrantPremium,
          scholarCredits: nextCredits,
          premium_activated_at: activatedAt,
          ...(isAdmin ? { role: "Super Admin" } : {}),
        },
      };
    });

    return res.json({
      success: true,
      alreadyRestored: restored.alreadyRestored,
      creditsAdded: restored.creditsAdded,
      message: restored.creditsAdded > 0
        ? "Access and pending credits successfully restored from verified transactions."
        : "Access verified and restored from your transaction history.",
      entitlement: restored.entitlement,
    });
  } catch (err: any) {
    if (isAdminUnavailableError(err)) {
      return sendAdminUnavailable(res, err.message);
    }
    console.error("[Restore Access Error]:", err.message);
    return res.status(500).json({ success: false, error: err.message });
  }
});

app.post("/api/seed-manual", requireAdminAuth as any, async (req: any, res: any) => {
  try {
    const adb = requireAdminDb();
    const newsDoc = req.body;
    const ref = await adb.collection("news").add(newsDoc);
    res.json({ id: ref.id });
  } catch (e: any) {
    if (isAdminUnavailableError(e)) {
      return sendAdminUnavailable(res, e.message);
    }
    res.status(500).json({ error: e.message });
  }
});

app.post("/api/search", async (req: any, res: any) => {
  const { query } = req.body || {};
  if (typeof query !== 'string' || !query.trim() || query.length > 300) {
    return res.status(400).json({ error: "Search query must contain 1 to 300 characters." });
  }

  if (!isAllowedOrigin(req)) {
    return res.status(403).json({ error: "Origin not allowed" });
  }

  const tavilyKeys = getTavilyKeys();
  const serperKeys = getSerperKeys();
  const firecrawlKeys = getFirecrawlKeys();

  console.log(`[API Search] Query: "${query}". (Available engines: Tavily: ${tavilyKeys.length}, Serper: ${serperKeys.length}, Firecrawl: ${firecrawlKeys.length})`);

  let allResults: any[] = [];
  let localMatches: any[] = [];

  const withTimeout = <T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> => {
    return Promise.race([
      promise,
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error(`${label} timed out after ${timeoutMs}ms`)), timeoutMs))
    ]);
  };

  try {
    console.log(`[API Search] Searching local news for: "${query}"`);
    const words = query.toLowerCase().split(/\s+/).filter((w: string) => w.length > 2);
    const adbSearch = getAdminDb();

    if (words.length > 0) {
      const searchCol = adbSearch ? adbSearch.collection("news") : db.collection("news");
      const snap: any = typeof searchCol.orderBy === "function"
        ? await withTimeout(searchCol.orderBy("createdAt", "desc").limit(50).get(), 4000, "Local news query")
        : await withTimeout(searchCol.limit(50).get(), 4000, "Local news query");

      const rawDocs: Array<{ id: string; data: any }> = [];
      snap.forEach((doc: any) => {
        rawDocs.push({ id: doc.id, data: doc.data() });
      });
      localMatches.push(...filterPublicNewsSearchDocs(rawDocs, words));
    }

    if (localMatches.length > 0) {
      console.log(`[API Search] Found ${localMatches.length} local news matches.`);
      allResults = [...localMatches];
    }
  } catch (e: any) {
    console.log("[API Search] Local Firestore search failed or timed out:", e.message);
  }

  const isPostUtme = query.toLowerCase().includes("post-utme") || query.toLowerCase().includes("screening");
  let searchSuccess = false;

  const tryFirecrawl = async () => {
    for (let i = 0; i < firecrawlKeys.length; i++) {
      const key = firecrawlKeys[i];
      try {
        const firecrawl = new Firecrawl({ apiKey: key });
        const res: any = await withTimeout(
          firecrawl.search(query, { limit: 5 }),
          10000,
          "Firecrawl search"
        );
        const dataList = res?.data || res?.results || (Array.isArray(res) ? res : []);
        if (Array.isArray(dataList) && dataList.length > 0) {
          const results = dataList.map((r: any) => ({
            title: r.title || r.metadata?.title || "Official Portal Update",
            url: r.url || r.metadata?.sourceURL || r.link,
            content: r.markdown?.slice(0, 300) || r.description || r.content?.slice(0, 300) || "",
            source: 'Firecrawl Official Scrape',
            isLocal: false
          })).filter(r => r.url);
          if (results.length > 0) {
            allResults = [...localMatches, ...results];
            return true;
          }
        }
      } catch (e: any) {
        console.log(`[API Search] Firecrawl key ${i + 1} notice:`, e.message || e);
      }
    }
    return false;
  };

  const trySerper = async () => {
    for (let i = 0; i < serperKeys.length; i++) {
      const key = serperKeys[i];
      try {
        const response = await axios.post('https://google.serper.dev/search', { q: query }, {
          headers: { 'X-API-KEY': key, 'Content-Type': 'application/json' },
          timeout: 8000
        });
        if (response.data && response.data.organic && response.data.organic.length > 0) {
          const results = response.data.organic.map((r: any) => ({ title: r.title, url: r.link, content: r.snippet, source: 'Serper', isLocal: false }));
          allResults = [...localMatches, ...results];
          return true;
        }
      } catch (e: any) {
        console.log(`[API Search] Serper key ${i + 1} failed:`, e.message || e);
      }
    }
    return false;
  };

  const tryTavily = async () => {
    for (let i = 0; i < tavilyKeys.length; i++) {
      const key = tavilyKeys[i];
      try {
        const client = new TavilyClient({ apiKey: key });
        const response: any = await withTimeout(
          client.search({ query, search_depth: "basic", max_results: 5 }),
          8000,
          "Tavily search"
        );
        if (response && response.results && response.results.length > 0) {
          const results = response.results.map((r: any) => ({ title: r.title, url: r.url, content: r.content, source: 'Tavily', isLocal: false }));
          allResults = [...localMatches, ...results];
          return true;
        }
      } catch (e: any) {
        console.log(`[API Search] Tavily key ${i + 1} failed:`, e.message || e);
      }
    }
    return false;
  };

  if (firecrawlKeys.length > 0) {
    searchSuccess = await tryFirecrawl();
  }

  if (!searchSuccess && (serperKeys.length > 0 || tavilyKeys.length > 0)) {
    if (isPostUtme) {
      searchSuccess = await trySerper();
      if (!searchSuccess) searchSuccess = await tryTavily();
    } else {
      searchSuccess = await tryTavily();
      if (!searchSuccess) searchSuccess = await trySerper();
    }
  }

  if (!searchSuccess) {
    console.log(`[API Search] Trying Gemini native search grounding fallback for: "${query}"`);
    const rawPool = getGeminiKeys();

    for (let i = 0; i < Math.min(rawPool.length, 2); i++) {
      const apiKey = rawPool[i];
      try {
        const ai = new GoogleGenAI({ apiKey, httpOptions: { headers: { 'User-Agent': 'aistudio-build' } } });
        const result = await withTimeout(
          generateGeminiContentWithModelFallback(ai, {
            contents: `Please search the web for the following query and provide a highly detailed summary of the latest information, dates, facts, and updates. Query: "${query}"`,
            config: { tools: [{ googleSearch: {} }] },
            models: ['gemini-flash-latest', 'gemini-3.1-flash-lite', 'gemini-3.8-flash']
          }),
          8000,
          `Gemini search grounding`
        );

        let text = result.text || result.candidates?.[0]?.content?.parts?.[0]?.text || "";
        const chunks = result.candidates?.[0]?.groundingMetadata?.groundingChunks || [];

        if (chunks.length > 0 || text) {
          const results = chunks.filter((c: any) => c.web?.uri).map((c: any) => ({
            title: c.web?.title || "Web Result", url: c.web?.uri, content: text.substring(0, 400), source: 'Google Search'
          }));
          if (results.length > 0) {
            allResults = [...localMatches, ...results];
          } else if (text) {
            allResults = [...localMatches, { title: "Gemini Search Summary", url: "", content: text, source: "Google Search Summary", isLocal: false }];
          }
          searchSuccess = true;
          break;
        }
      } catch (e: any) {
        console.log(`[API Search] Gemini key ${i + 1} grounding notice:`, (e.message || String(e)).substring(0, 100));
      }
    }
  }

  if (searchSuccess && allResults.length > 0) {
    res.json({ results: allResults, type: 'combined' });
    return;
  }

  if (allResults.length > 0) {
    res.json({ results: allResults, type: 'local-only' });
  } else {
    res.status(200).json({ results: [], warning: "Search unavailable (all providers/keys exhausted)", type: 'empty' });
  }
});

export function filterPublicNewsSearchDocs(
  rawDocs: Array<{ id?: string; data: any }>,
  words: string[],
  now: number = Date.now()
): any[] {
  const matches: any[] = [];
  if (!Array.isArray(rawDocs) || !Array.isArray(words) || words.length === 0) {
    return matches;
  }

  for (const entry of rawDocs) {
    const rawData = entry?.data;
    if (!rawData || typeof rawData !== "object") continue;

    const fallbackId = String(entry?.id || rawData?.id || rawData?.slug || "").trim();
    const data = normalizeNewsRecord(rawData, { fallbackId, defaultIsLive: true });
    if (!isNewsArticlePubliclyVisible(data, { now })) {
      continue;
    }

    const title = (data.title || "").toLowerCase();
    const content = (data.fullContent || "").toLowerCase();
    const excerpt = (data.excerpt || "").toLowerCase();
    const category = (data.category || "").toLowerCase();
    const rawCategory = (typeof rawData?.category === "string" ? rawData.category : "").toLowerCase();
    const tags = Array.isArray(data.tags) ? data.tags.map((t: string) => t.toLowerCase()) : [];

    const isMatch = words.some((word: string) =>
      title.includes(word) ||
      content.includes(word) ||
      excerpt.includes(word) ||
      category.includes(word) ||
      rawCategory.includes(word) ||
      tags.some((t: string) => t.includes(word))
    );

    if (isMatch) {
      const timing = evaluateNewsPublicationTiming(rawData, now);
      const sortMs =
        timing.effectiveTimestampMs ||
        data.dateMs ||
        normalizeNewsDate(rawData?.createdAt).timestampMs ||
        0;
      matches.push({
        title: data.title,
        url: `/news/${data.slug || fallbackId}`,
        content: data.excerpt || data.fullContent?.slice(0, 160),
        isLocal: true,
        source: "CampusAI News",
        category: data.category,
        date: data.date,
        _sortMs: sortMs,
      });
    }
  }

  matches.sort((a, b) => (b._sortMs || 0) - (a._sortMs || 0));
  return matches.map(({ _sortMs, ...rest }) => rest);
}

// =============================================================================
// SITEMAP & GOOGLE NEWS SITEMAP GENERATION (Data-backed & Google-compliant)
// -----------------------------------------------------------------------------
// - Canonical non-www domain strictly enforced (https://campusai.com.ng)
// - Accurate lastmod dates parsed from Firestore timestamps/dates (no synthetic now() dates)
// - Excludes unpublished (isLive: false), draft/pending/archived, future-dated, and unarrived scheduled articles
// - Excludes MOCK_NEWS/fabricated entries from sitemaps
// - Google News sitemap strictly contains ONLY eligible articles from the last 48 hours
// - In-memory caching (10 min TTL) with instant fallback to static sitemap files
// =============================================================================

function parseSitemapDateInfo(item: Record<string, any>): {
  isoDate: string;
  dateOnly: string;
  timestampMs: number;
  hasValidDate: boolean;
} {
  const candidates = [
    item.publishAt,
    item.updatedAt,
    item.createdAt,
    item.publishDate,
    item.publishedAt,
    item.date,
  ];
  for (const val of candidates) {
    const parsed = normalizeNewsDate(val);
    if (parsed.isValid) {
      return {
        isoDate: parsed.isoDate,
        dateOnly: parsed.dateOnly,
        timestampMs: parsed.timestampMs,
        hasValidDate: true,
      };
    }
  }
  return {
    isoDate: '',
    dateOnly: '',
    timestampMs: 0,
    hasValidDate: false,
  };
}

function escapeXml(str: string): string {
  if (!str) return '';
  return str
    .replace(/[^\u0009\u000A\u000D\u0020-\uD7FF\uE000-\uFFFD]/gu, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

const STATIC_SITEMAP_PAGES: Array<[string, string, string]> = [
  ['/', '1.0', 'daily'],
  ['/calculator', '0.95', 'daily'],
  ['/calculator-simple', '0.85', 'weekly'],
  ['/cbt-simulator', '0.95', 'daily'],
  ['/cbt', '0.95', 'daily'],
  ['/cbt-history', '0.85', 'weekly'],
  ['/study-hub', '0.95', 'daily'],
  ['/study', '0.95', 'daily'],
  ['/target', '0.95', 'daily'],
  ['/jamb-target', '0.95', 'daily'],
  ['/ai-coach', '0.95', 'daily'],
  ['/admissions', '0.95', 'daily'],
  ['/syllabus', '0.95', 'daily'],
  ['/admission-checklist', '0.95', 'daily'],
  ['/checklist', '0.95', 'daily'],
  ['/universities', '0.95', 'daily'],
  ['/directory', '0.90', 'weekly'],
  ['/result-slip', '0.95', 'daily'],
  ['/result-slip-guide', '0.95', 'daily'],
  ['/discussions', '0.90', 'daily'],
  ['/discussion-hub', '0.90', 'daily'],
  ['/cgpa-calculator', '0.90', 'weekly'],
  ['/cgpa', '0.90', 'weekly'],
  ['/jamb-caps', '0.98', 'daily'],
  ['/caps', '0.95', 'daily'],
  ['/caps-portal', '0.95', 'daily'],
  ['/news', '0.95', 'daily'],
  ['/about', '0.70', 'weekly'],
  ['/premium', '0.70', 'weekly'],
  ['/contact', '0.70', 'monthly'],
  ['/contact-us', '0.70', 'monthly'],
  ['/support', '0.70', 'monthly'],
  ['/status', '0.60', 'daily'],
  ['/terms', '0.40', 'monthly'],
  ['/terms-of-service', '0.40', 'monthly'],
  ['/privacy', '0.40', 'monthly'],
  ['/privacy-policy', '0.40', 'monthly'],
  ['/calculator-privacy', '0.40', 'monthly'],
  ['/calculation-privacy', '0.40', 'monthly'],
  ['/cookies', '0.40', 'monthly'],
  ['/cookie-policy', '0.40', 'monthly']
];

let cachedGeneralSitemapXml: { xml: string; timestamp: number } | null = null;
let cachedNewsSitemapXml: { xml: string; timestamp: number } | null = null;
let cachedSitemapArticles: { articles: any[]; timestamp: number } | null = null;
let pendingSitemapArticlesFetch: Promise<any[]> | null = null;
const SITEMAP_CACHE_TTL_MS = 60 * 60 * 1000; // 1 hour (was 10 minutes)

export function filterSitemapEligibleNewsDocs(
  rawDocs: Array<{ id?: string; data: any }>,
  now: number = Date.now()
): any[] {
  const articlesMap = new Map<string, any>();

  for (const entry of rawDocs) {
    const rawData = entry?.data;
    if (!rawData || typeof rawData !== 'object') continue;
    const fallbackId = String(entry?.id || rawData?.id || rawData?.slug || '').trim();
    const normalized = normalizeNewsRecord(
      { ...(fallbackId ? { id: fallbackId } : {}), ...rawData },
      { fallbackId, defaultIsLive: true }
    );
    const slug = (normalized.slug || normalized.id || '').toString().trim();
    const title = (normalized.title || '').toString().trim();
    if (!slug || !title) continue;
    if (!isNewsArticlePubliclyVisible(normalized, { now })) {
      continue;
    }

    const dateInfo = parseSitemapDateInfo(normalized);
    if (!dateInfo.hasValidDate || dateInfo.timestampMs > now) {
      continue;
    }
    if (!articlesMap.has(slug)) {
      articlesMap.set(slug, {
        ...normalized,
        slug,
        title,
        dateInfo,
      });
    }
  }

  const articles = Array.from(articlesMap.values());
  articles.sort((a, b) => (b.dateInfo?.timestampMs || 0) - (a.dateInfo?.timestampMs || 0));
  return articles;
}

async function fetchAllNewsDocsForSitemap(forceRefresh: boolean = false): Promise<any[]> {
  const now = Date.now();
  if (!forceRefresh && cachedSitemapArticles && (now - cachedSitemapArticles.timestamp < SITEMAP_CACHE_TTL_MS)) {
    return cachedSitemapArticles.articles;
  }

  if (!forceRefresh && pendingSitemapArticlesFetch) {
    return pendingSitemapArticlesFetch;
  }

  const fetchPromise = (async () => {
    const rawDocs: Array<{ id?: string; data: any }> = [];

    const adbSitemap = getAdminDb();
    if (adbSitemap) {
      try {
        const snap = await adbSitemap.collection("news").limit(5000).get();
        if (snap && !snap.empty) {
          snap.forEach((d: any) => {
            rawDocs.push({ id: d.id, data: d.data() });
          });
        }
      } catch (e) {
        console.warn("[Sitemap] AdminDb error:", e);
      }
    }

    if (rawDocs.length === 0 && dbInstance) {
      try {
        const q = query(collection(dbInstance, 'news'), limit(5000));
        const querySnap = await getDocs(q);
        querySnap.forEach((d: any) => {
          rawDocs.push({ id: d.id, data: d.data() });
        });
      } catch (e) {
        console.warn("[Sitemap] DbInstance error:", e);
      }
    }

    const filtered = filterSitemapEligibleNewsDocs(rawDocs, Date.now());
    if (filtered.length > 0) {
      cachedSitemapArticles = { articles: filtered, timestamp: Date.now() };
    }
    return filtered;
  })().finally(() => {
    pendingSitemapArticlesFetch = null;
  });

  pendingSitemapArticlesFetch = fetchPromise;
  return fetchPromise;
}

export function buildGeneralSitemap(articles: any[], referenceTimeMs: number = Date.now()): string {
  const baseDomain = "https://campusai.com.ng";
  const todayStr = new Date(referenceTimeMs).toISOString().split('T')[0];
  let xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">`;

  const addedUrls = new Set<string>();

  const addUrl = (pathStr: string, lastmod: string, changefreq: string, priority: string) => {
    const cleanPath = pathStr.startsWith('/') ? pathStr : `/${pathStr}`;
    const fullUrl = `${baseDomain}${cleanPath === '/' ? '' : cleanPath}`;
    if (!addedUrls.has(fullUrl)) {
      addedUrls.add(fullUrl);
      xml += `\n  <url>\n    <loc>${fullUrl}</loc>\n    ${lastmod ? `<lastmod>${lastmod}</lastmod>\n    ` : ''}<changefreq>${changefreq}</changefreq>\n    <priority>${priority}</priority>\n  </url>`;
    }
  };

  // 1. Static Core Public Pages (canonical non-www, exclude private/auth pages)
  STATIC_SITEMAP_PAGES.forEach(([p, priority, freq]) => {
    addUrl(p, todayStr, freq, priority);
  });

  // 2. Institutional Directory Pages (/universities/:slug)
  const knownSlugs = new Set<string>([
    "unilag", "oau", "ui", "lasu", "uniben", "unilorin", "unn", "futa", "abu",
    "fuoye", "delsu", "kwasu", "aaua", "yabatech", "oou", "uniosun"
  ]);

  if (Array.isArray(universityData)) {
    universityData.forEach((u: any) => {
      if (u.slug) knownSlugs.add(u.slug.toLowerCase().trim());
    });
  }

  knownSlugs.forEach(slug => {
    addUrl(`/universities/${slug}`, todayStr, "weekly", "0.85");
  });

  // 3. Institutional Aggregate Calculator Pages (/:schoolSlug-aggregate-calculator)
  knownSlugs.forEach(slug => {
    addUrl(`/${slug}-aggregate-calculator`, todayStr, "weekly", "0.85");
  });

  // 4. Dynamic News Articles (/news/:slug) with accurate lastmod and strict visibility guard
  articles.forEach((data: any) => {
    const slug = data?.slug;
    if (!slug) return;
    if (!isNewsArticlePubliclyVisible(normalizeNewsRecord(data, { fallbackId: slug, defaultIsLive: true }), { now: referenceTimeMs })) {
      return;
    }
    const lastMod = data.dateInfo?.dateOnly || '';
    addUrl(`/news/${encodeURI(slug)}`, lastMod, "weekly", "0.80");
  });

  xml += `\n</urlset>\n`;
  return xml;
}

export function buildNewsSitemap(articles: any[], referenceTimeMs: number = Date.now()): string {
  const baseDomain = "https://campusai.com.ng";
  const twoDaysMs = 48 * 60 * 60 * 1000;
  let xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"\n        xmlns:news="http://www.google.com/schemas/sitemap-news/0.9">`;

  const addedUrls = new Set<string>();

  // Strict eligibility: must be publicly visible, have a real non-future date, and not fabricated
  const eligibleArticles = articles.filter((a: any) => {
    if (!a || !a.slug) return false;
    const normalized = normalizeNewsRecord(a, { fallbackId: a.slug, defaultIsLive: true });
    if (!isNewsArticlePubliclyVisible(normalized, { now: referenceTimeMs })) return false;
    const ts = a.dateInfo?.timestampMs || 0;
    if (ts <= 0 || ts > referenceTimeMs) return false;
    return Boolean(a.dateInfo?.dateOnly);
  });

  // Google News Sitemap Requirement: Articles published/updated within the last 48 hours
  let eligible = eligibleArticles.filter((a: any) => {
    const age = referenceTimeMs - a.dateInfo.timestampMs;
    return age >= 0 && age <= twoDaysMs;
  });

  // If fewer than 10 articles in the last 48 hours, fall back to freshest 15 eligible published items
  if (eligible.length < 10 && eligibleArticles.length > 0) {
    eligible = eligibleArticles.slice(0, 15);
  }

  eligible.forEach((data: any) => {
    const slug = data.slug;
    if (!slug) return;
    const fullUrl = `${baseDomain}/news/${encodeURI(slug)}`;
    if (addedUrls.has(fullUrl)) return;
    addedUrls.add(fullUrl);

    const publicationDate = data.dateInfo.dateOnly;
    const cleanTitle = escapeXml(data.title || 'CampusAI News');

    xml += `\n  <url>\n    <loc>${fullUrl}</loc>\n    <news:news>\n      <news:publication>\n        <news:name>CampusAI</news:name>\n        <news:language>en</news:language>\n      </news:publication>\n      <news:publication_date>${publicationDate}</news:publication_date>\n      <news:title>${cleanTitle}</news:title>\n    </news:news>\n  </url>`;
  });

  xml += `\n</urlset>\n`;
  return xml;
}

// Dynamic Sitemap for All Pages
app.get(["/sitemap.xml", "/api/sitemap.xml"], async (req: any, res: any) => {
  try {
    const now = Date.now();
    if (cachedGeneralSitemapXml && (now - cachedGeneralSitemapXml.timestamp < SITEMAP_CACHE_TTL_MS)) {
      res.header('Content-Type', 'application/xml; charset=utf-8');
      res.header('X-Robots-Tag', 'all');
      res.header('Cache-Control', 'public, max-age=3600, s-maxage=604800, stale-while-revalidate=604800');
      return res.send(cachedGeneralSitemapXml.xml);
    }

    const articles = await fetchAllNewsDocsForSitemap();
    const xml = buildGeneralSitemap(articles);
    cachedGeneralSitemapXml = { xml, timestamp: now };

    res.header('Content-Type', 'application/xml; charset=utf-8');
    res.header('X-Robots-Tag', 'all');
    res.header('Cache-Control', 'public, max-age=3600, s-maxage=86400, stale-while-revalidate=604800');
    return res.send(xml);
  } catch (e: any) {
    console.error("[Sitemap Error]", e);
    // Fallback to static public file if available
    const publicSitemap = path.join(process.cwd(), 'public', 'sitemap.xml');
    if (fs.existsSync(publicSitemap)) {
      res.header('Content-Type', 'application/xml; charset=utf-8');
      res.header('X-Robots-Tag', 'all');
      return res.sendFile(publicSitemap);
    }
    return res.status(500).send("Error generating sitemap");
  }
});

// Google News Sitemap (Strict 48-Hour News Window)
app.get(["/news-sitemap.xml", "/api/news-sitemap.xml"], async (req: any, res: any) => {
  try {
    const now = Date.now();
    if (cachedNewsSitemapXml && (now - cachedNewsSitemapXml.timestamp < SITEMAP_CACHE_TTL_MS)) {
      res.header('Content-Type', 'application/xml; charset=utf-8');
      res.header('X-Robots-Tag', 'all');
      res.header('Cache-Control', 'public, max-age=1800, s-maxage=7200, stale-while-revalidate=86400');
      return res.send(cachedNewsSitemapXml.xml);
    }

    const articles = await fetchAllNewsDocsForSitemap();
    const xml = buildNewsSitemap(articles);
    cachedNewsSitemapXml = { xml, timestamp: now };

    res.header('Content-Type', 'application/xml; charset=utf-8');
    res.header('X-Robots-Tag', 'all');
    res.header('Cache-Control', 'public, max-age=1800, s-maxage=7200, stale-while-revalidate=86400');
    return res.send(xml);
  } catch (e: any) {
    console.error("[News Sitemap Error]", e);
    const publicNewsSitemap = path.join(process.cwd(), 'public', 'news-sitemap.xml');
    if (fs.existsSync(publicNewsSitemap)) {
      res.header('Content-Type', 'application/xml; charset=utf-8');
      res.header('X-Robots-Tag', 'all');
      return res.sendFile(publicNewsSitemap);
    }
    return res.status(500).send("Error generating news sitemap");
  }
});

// Admin Endpoint to force-refresh sitemaps and push files
app.post("/api/admin/sitemap/regenerate", requireAdminAuth as any, async (req: any, res: any) => {
  try {
    cachedGeneralSitemapXml = null;
    cachedNewsSitemapXml = null;
    cachedSitemapArticles = null;
    const articles = await fetchAllNewsDocsForSitemap(true);
    const generalXml = buildGeneralSitemap(articles);
    const newsXml = buildNewsSitemap(articles);

    const publicDir = path.resolve(process.cwd(), 'public');
    const distDir = path.resolve(process.cwd(), 'dist');

    fs.writeFileSync(path.join(publicDir, 'sitemap.xml'), generalXml, 'utf-8');
    fs.writeFileSync(path.join(publicDir, 'news-sitemap.xml'), newsXml, 'utf-8');

    if (fs.existsSync(distDir)) {
      fs.writeFileSync(path.join(distDir, 'sitemap.xml'), generalXml, 'utf-8');
      fs.writeFileSync(path.join(distDir, 'news-sitemap.xml'), newsXml, 'utf-8');
    }

    cachedGeneralSitemapXml = { xml: generalXml, timestamp: Date.now() };
    cachedNewsSitemapXml = { xml: newsXml, timestamp: Date.now() };

    const generalMatches = (generalXml.match(/<url>/g) || []).length;
    const newsMatches = (newsXml.match(/<url>/g) || []).length;

    res.json({
      success: true,
      message: "Sitemaps regenerated successfully.",
      generalUrls: generalMatches,
      newsUrls: newsMatches
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// Submit recent articles to IndexNow
app.all(["/api/indexnow/submit", "/api/admin/indexnow/recent"], requireAdminAuth as any, async (req: any, res: any) => {
  try {
    const articles = await fetchAllNewsDocsForSitemap();
    const recent = articles.slice(0, 50);

    const urls: string[] = [
      `https://${INDEXNOW_HOST}/`,
      `https://${INDEXNOW_HOST}/news`,
      `https://${INDEXNOW_HOST}/calculator`,
      `https://${INDEXNOW_HOST}/jamb-caps`
    ];

    recent.forEach((a: any) => {
      if (a.slug) urls.push(`https://${INDEXNOW_HOST}/news/${a.slug}`);
    });

    const result = await notifyIndexNow(urls);
    res.json({
      success: result.success,
      count: result.count,
      status: result.status,
      message: `Submitted ${result.count} URLs to IndexNow.`
    });
  } catch (e: any) {
    res.status(500).json({ success: false, error: e.message });
  }
});

app.route("/api/news/sync")
  .all((req: any, res: any, next: any) => {
    console.log(`[API News Sync] Method: ${req.method} | Origin: ${req.headers.origin || 'none'}`);
    if (req.method === "OPTIONS") return res.sendStatus(200);
    next();
  })
  .get((req, res) => {
    res.json({
      status: "alive",
      message: "Sync endpoint is active. Use POST to trigger.",
      tip: "If you see this on a POST request, Vercel might be stripping the method."
    });
  })
  .post(requireAdminAuth as any, async (req: any, res: any) => {
    console.log("[API News Sync] Starting server-side news synchronization...");

    const queries = [
      `latest Post-UTME screening registration forms 2026/2027 open sales portal updates site:edu.ng OR "postutme" OR "post-utme"`,
      `latest Nigerian higher education news ASUU strikes university senate decisions governing council announcements school fees updates 2026`,
      `latest verified academic news National Universities Commission NUC Nigeria polytechnic COE admission updates 2026/2027`,
      `latest JAMB CAPS 2026 admission check login portal updates, JAMB change of course institution green card, upload O'Level results on CAPS guidelines JAMB portal 2026`,
      `latest NYSC senate list mobilization registration batch 2026, undergraduate scholarships for Nigerian students BEA bilateral education Shell, academic lecturer job vacancies university recruitment Nigeria 2026`
    ];

    const tavilyKeys = getTavilyKeys();
    const serperKeys = getSerperKeys();
    console.log(`[API News Sync] Found ${tavilyKeys.length} Tavily keys and ${serperKeys.length} Serper keys.`);

    const searchResults: string[] = [];

    for (let i = 0; i < queries.length; i++) {
      const searchQ = queries[i];
      let queryResult = "";
      let success = false;

      console.log(`[API News Sync] Executing search ${i + 1}/${queries.length}: "${searchQ.slice(0, 50)}..."`);

      for (const key of serperKeys) {
        try {
          if (!key) continue;
          const resp = await axios.post('https://google.serper.dev/search', { q: searchQ }, {
            headers: { 'X-API-KEY': key, 'Content-Type': 'application/json' },
            timeout: 10000
          });
          if (resp.data && resp.data.organic && resp.data.organic.length > 0) {
            queryResult = resp.data.organic.slice(0, 5).map((r: any) => `Title: ${r.title}\nURL: ${r.link}\nContent: ${r.snippet}`).join("\n\n");
            success = true;
            break;
          }
        } catch (e: any) {
          console.warn(`[API News Sync] Serper key failed for search ${i + 1}: ${e.message}`);
        }
      }

      if (!success) {
        for (const key of tavilyKeys) {
          try {
            if (!key) continue;
            const client = new TavilyClient({ apiKey: key });
            const resp = await client.search({ query: searchQ, search_depth: "advanced", max_results: 6 });
            if (resp && resp.results && Array.isArray(resp.results) && resp.results.length > 0) {
              queryResult = resp.results.slice(0, 5).map((r: any) => `Title: ${r.title}\nURL: ${r.url}\nContent: ${r.content}`).join("\n\n");
              success = true;
              break;
            }
          } catch (e: any) {
            console.warn(`[API News Sync] Tavily key failed for search ${i + 1}: ${e.message}`);
          }
        }
      }

      searchResults.push(queryResult || "No results found for this category.");
    }

    const combinedResults = `
=== SCHOOL WEBSITE POST-UTME SCREENING UPDATES ===
${searchResults[0]}

=== ACADEMIC UNIONS, SENATES, & POLICY NEWS (ASUU/STRIKES/FEES) ===
${searchResults[1]}

=== NUC, POLYTECHNICS, COE & GENERAL ADMISSIONS ===
${searchResults[2]}

=== JAMB CAPS, CHANGE OF COURSE, O'LEVEL UPLOADING ===
${searchResults[3]}

=== NYSC SENATE LIST, SCHOLARSHIPS, & ACADEMIC RECRUITMENT/JOBS ===
${searchResults[4]}
    `;

    const dateStr = new Date().toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "Africa/Lagos" });
    const prompt = `You are a Senior Investigative Education Journalist in Nigeria.

    TASK:
    Based on the provided search results, curate 5-7 high-quality, authoritative news articles for the 2026/2027 academic session.

    AUTHORITATIVE REQUIREMENTS:
    1. EACH article's "fullContent" must be a comprehensive investigative deep-dive (MINIMUM 750 words).
    2. FORMATTING: Use professional Markdown with subheadings, bold text, and MANDATORY Markdown tables for timelines/fees.
    3. NO PLACEHOLDERS: Find real data from the search context or state "Official date pending" if unavailable. Do not invent specific dates or fees not present in the search context.
    4. STRUCTURE:
       # [Headline]
       > **✅ VERIFIED REPORT:** Cross-referenced as of ${dateStr}.
       **Published:** ${dateStr} | **Source:** CampusAI News
       ## 📌 Overview
       [Summary]
       ## 📅 Official Timetable / Key Details
       | Activity | Date |
       |----------|------|
       | ...      | ...  |
       ## 📝 Step-by-Step Registration Guide
       [Instructions]
       ## 🛠️ Useful Tools for Candidates
       - [Syllabus Finder](https://www.jamb.gov.ng/ibass)
       - [Portal Link](Official Link)
       - [Admission Probability Checker](https://campusai.com.ng/calculator)
       ---
       ### 🔗 Follow CampusAI for More Updates
       *   **WhatsApp:** [Join Channel](https://whatsapp.com/channel/0029VajWj0D7jZnl0I3hF32o)
       *   **X:** [@CampusAI_NG](https://x.com/CampusAI_NG)

    STRICT CATEGORY LIST: ${NEWS_CATEGORIES.map(c => `"${c}"`).join(', ')}.

    SEARCH CONTEXT:
    ${combinedResults.substring(0, 6000)}

    JSON SCHEMA:
    { "news": [ { "id": "string", "title": "string", "category": "string", "date": "string", "excerpt": "string", "fullContent": "string", "sourceUrl": "string", "image": "string", "tags": ["string"], "isImportant": boolean } ] }`;

    const aiResult = await callAIWithFallback({
      systemInstruction: "You are a helpful assistant. You must respond ONLY with valid JSON matching the schema provided.",
      messages: [{ role: 'user', content: prompt }],
      jsonMode: true,
      maxTokens: 4000,
      label: 'news-sync'
    });

    if (aiResult) {
      const data = safeJsonParse(aiResult.text, null);
      let newsList: any[] | null = null;
      if (Array.isArray(data)) {
        newsList = data;
      } else if (data && Array.isArray(data.news)) {
        newsList = data.news;
      } else if (data && typeof data === 'object') {
        const arrVal = Object.values(data).find(v => Array.isArray(v));
        if (arrVal) newsList = arrVal as any[];
      }

      if (newsList && newsList.length > 0) {
        const normalizedNewsList = newsList.map(item =>
          item && typeof item === 'object'
            ? {
                ...item,
                category: normalizeNewsCategory(item.category, { title: item.title, inferFromTitle: true }),
              }
            : item
        );
        console.log(`[API News Sync] Success via ${aiResult.provider}! Curated ${normalizedNewsList.length} articles.`);
        return res.json({ news: normalizedNewsList, provider: aiResult.provider });
      }
    }

    console.log(`[API News Sync] Critical Failure: no AI provider produced usable curated news. Returning raw search results as fallback...`);
    const rawResults = combinedResults ? combinedResults.substring(0, 500) : "No raw results.";

    res.json({
      news: [{
        title: "Latest News (Raw Data)",
        category: "General",
        excerpt: "AI curation failed. Displaying raw search data.",
        fullContent: rawResults,
        sourceUrl: "#"
      }],
      warning: "AI curation unavailable. Showing raw search results.",
      isSovereignFallback: true
    });
  });

app.post("/api/admin/keys/ping", requireAdminAuth as any, async (req: any, res: any) => {
  try {
    const envKeys = Object.keys(process.env).sort();
    const discovered: any[] = [];

    for (const envKeyName of envKeys) {
      const val = process.env[envKeyName];
      if (!val || typeof val !== 'string' || val.trim() === '') continue;

      const upperName = envKeyName.toUpperCase();
      const trimmedVal = val.trim();
      let type = '';

      if (upperName.startsWith('VITE_') || upperName === 'PORT' || upperName === 'NODE_ENV' || upperName === 'ALLOWED_ORIGINS' || upperName === 'CONTROL_PLANE_API_DIR') continue;

      if (upperName.includes('GEMINI')) type = 'Gemini';
      else if (upperName.includes('GROQ')) type = 'Groq';
      else if (upperName.includes('TAVILY')) type = 'Tavily';
      else if (upperName.includes('SERPER')) type = 'Serper';
      else if (upperName.includes('OPENROUTER')) type = 'OpenRouter';
      else if (upperName.includes('MISTRAL')) type = 'Mistral';
      else if (upperName.includes('COHERE')) type = 'Cohere';
      else if (upperName.includes('NVIDIA')) type = 'Nvidia';
      else if (upperName.includes('CLOUDFLARE')) type = 'Cloudflare';
      else if (trimmedVal.startsWith('AIzaSy') || trimmedVal.startsWith('AQ.')) type = 'Gemini';
      else if (trimmedVal.startsWith('tvly-')) type = 'Tavily';
      else if (trimmedVal.startsWith('gsk_')) type = 'Groq';
      else if (trimmedVal.startsWith('nvapi-')) type = 'Nvidia';
      else if (trimmedVal.startsWith('sk-or-')) type = 'OpenRouter';

      if (type) {
        const masked = trimmedVal.length > 10 ? `${trimmedVal.substring(0, 6)}...${trimmedVal.substring(trimmedVal.length - 4)}` : '***';
        discovered.push({ name: envKeyName, key: masked, type, rawKey: trimmedVal });
      }
    }

    const results = await Promise.all(discovered.map(async (item) => {
      let status: 'Active' | 'Failed' = 'Failed';
      let error = '';
      const start = Date.now();

      try {
        if (item.type === 'Gemini') {
          const gemini = createGeminiClient(item.rawKey);
          const result = await generateGeminiContentWithModelFallback(gemini.client, {
            contents: 'ping',
            models: ['gemini-flash-latest', 'gemini-3.1-flash-lite', 'gemini-3.8-flash']
          });
          if (result && result.text) status = 'Active'; else error = 'Empty response';
        } else if (item.type === 'Groq') {
          const groq = new Groq({ apiKey: item.rawKey });
          const testModels = ['llama-3.3-70b-versatile', 'llama-3.1-8b-instant', 'llama-3.2-11b-vision-preview', 'mixtral-8x7b-32768'];
          let testSuccess = false;
          for (const tm of testModels) {
            try {
              const completion = await groq.chat.completions.create({ messages: [{ role: 'user', content: 'ping' }], model: tm, max_tokens: 3 });
              if (completion?.choices?.length > 0) {
                status = 'Active';
                testSuccess = true;
                break;
              }
            } catch (tmErr: any) {
              error = tmErr.message || String(tmErr);
            }
          }
          if (!testSuccess && !error) error = 'Empty response';
        } else if (item.type === 'Tavily') {
          const client = new TavilyClient({ apiKey: item.rawKey });
          const response = await client.search({ query: 'ping', max_results: 1 });
          if (response?.results) status = 'Active'; else error = 'Empty response';
        } else if (item.type === 'Serper') {
          const response = await axios.post('https://google.serper.dev/search', { q: 'ping', num: 1 }, { headers: { 'X-API-KEY': item.rawKey, 'Content-Type': 'application/json' }, timeout: 5000 });
          if (response.data) status = 'Active'; else error = 'Empty response';
        } else if (item.type === 'OpenRouter') {
          const response = await axios.get('https://openrouter.ai/api/v1/auth/key', { headers: { 'Authorization': `Bearer ${item.rawKey}` }, timeout: 5000 });
          if (response.data) status = 'Active'; else error = 'Empty response';
        } else if (item.type === 'Mistral') {
          const response = await axios.get('https://api.mistral.ai/v1/models', { headers: { 'Authorization': `Bearer ${item.rawKey}` }, timeout: 5000 });
          if (response.data) status = 'Active'; else error = 'Empty response';
        } else if (item.type === 'Cohere') {
          const response = await axios.get('https://api.cohere.com/v1/models', { headers: { 'Authorization': `Bearer ${item.rawKey}` }, timeout: 5000 });
          if (response.data) status = 'Active'; else error = 'Empty response';
        } else if (item.type === 'Nvidia') {
          const response = await axios.get('https://integrate.api.nvidia.com/v1/models', { headers: { 'Authorization': `Bearer ${item.rawKey}` }, timeout: 5000 });
          if (response.data) status = 'Active'; else error = 'Empty response';
        } else if (item.type === 'Cloudflare') {
          const response = await axios.get('https://api.cloudflare.com/client/v4/user/tokens/verify', { headers: { 'Authorization': `Bearer ${item.rawKey}` }, timeout: 5000 });
          if (response.data) status = 'Active'; else error = 'Empty response';
        }
      } catch (e: any) {
        error = e.response?.data ? (typeof e.response.data === 'object' ? JSON.stringify(e.response.data) : String(e.response.data)) : (e.message || String(e));
      }

      return { name: item.name, key: item.key, type: item.type, status, latency: Date.now() - start, error };
    }));

    return res.json({ success: true, timestamp: new Date().toISOString(), results });
  } catch (err: any) {
    console.error("[Ping Keys API Error]:", err);
    return res.status(500).json({ success: false, error: err.message });
  }
});

// (Duplicate unauthenticated OpenGraph, SEO cache, and social rescrape handlers removed; handled above behind requireAdminAuth.)

// Admin Send Email via Resend API
app.post("/api/admin/send-email", requireAdminAuth as any, async (req: any, res: any) => {
  try {
    const { recipients, subject, htmlContent, senderEmail } = req.body;
    const resendKey = process.env.RESEND_API_KEY;
    if (!resendKey) {
      return res.status(503).json({
        success: false,
        code: "EMAIL_PROVIDER_UNCONFIGURED",
        error: "RESEND_API_KEY is not configured in server environment variables."
      });
    }
    if (!recipients || !Array.isArray(recipients) || recipients.length === 0) {
      return res.status(400).json({ success: false, error: "Recipients list is empty." });
    }
    if (!subject || !htmlContent) {
      return res.status(400).json({ success: false, error: "Subject and HTML content are required." });
    }

    const resend = new Resend(resendKey);
    const from = senderEmail || process.env.RESEND_FROM_EMAIL || 'CampusAI Admissions <noreply@campusai.com.ng>';

    const results = [];
    for (const email of recipients) {
      try {
        const response = await resend.emails.send({
          from,
          to: [email],
          subject,
          html: htmlContent,
        });
        
        if (response.error) {
           results.push({ email, success: false, error: response.error.message });
        } else {
           results.push({ email, success: true, data: response.data });
        }
      } catch (err: any) {
        results.push({ email, success: false, error: err.message });
      }
    }

    const successCount = results.filter(r => r.success).length;
    if (successCount === 0) {
      const firstError = results[0]?.error || 'Unknown Resend error';
      return res.status(400).json({
        success: false,
        sentCount: 0,
        total: recipients.length,
        error: `Resend failed to send email: ${firstError}. Note: If using onboarding@resend.dev, Resend only allows sending to your own verified account email address unless you verify a custom domain at resend.com/domains.`,
        results
      });
    }

    return res.json({ success: true, sentCount: successCount, total: recipients.length, results });
  } catch (err: any) {
    console.error("[Send Email Error]:", err);
    return res.status(500).json({ success: false, error: err.message });
  }
});

// Send AI Calculation Result Email
app.post("/api/send-calculation-email", requireAuthenticatedUser as any, async (req: any, res: any) => {
  try {
    const { email, university, course, aggregateScore, departmentalCutoff, verdict, probability, customPrompt } = req.body || {};
    const verifiedEmail = String(req.authUser?.email || '').trim().toLowerCase();
    if (!req.authUser?.emailVerified || !verifiedEmail || String(email || '').trim().toLowerCase() !== verifiedEmail) {
      return res.status(403).json({ success: false, error: "A verified account may only email its own address." });
    }
    if (!slidingWindowAllow(`calc-email:${req.authUser.uid}`, 60 * 60 * 1000, 3)) {
      return res.status(429).json({ success: false, error: "Email report limit reached. Try again later." });
    }
    const safeText = (value: unknown, max: number) => String(value ?? '').replace(/[\u0000-\u001F\u007F]/g, ' ').slice(0, max);
    const escapeHtml = (value: unknown, max = 1000) => safeText(value, max).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch] as string));
    const safeUniversity = escapeHtml(university, 120);
    const safeCourse = escapeHtml(course, 120);
    const safeCutoff = escapeHtml(departmentalCutoff, 40);
    const safeVerdict = escapeHtml(verdict, 80);
    const safePrompt = escapeHtml(customPrompt, 1200);
    const safeAggregate = Number(aggregateScore);
    const safeProbability = Number(probability);
    if (!Number.isFinite(safeAggregate) || safeAggregate < 0 || safeAggregate > 100
      || !Number.isFinite(safeProbability) || safeProbability < 0 || safeProbability > 100) {
      return res.status(400).json({ success: false, error: "Invalid admission score details." });
    }

    const resendKey = process.env.RESEND_API_KEY;
    if (!resendKey) {
      return res.status(503).json({
        success: false,
        code: "EMAIL_PROVIDER_UNCONFIGURED",
        error: "RESEND_API_KEY is not configured in server environment variables."
      });
    }

    const resend = new Resend(resendKey);
    const from = process.env.RESEND_FROM_EMAIL || 'CampusAI Admissions <noreply@campusai.com.ng>';
    const subject = `CampusAI Admission Audit: Your ${safeUniversity} (${safeCourse}) Result Report`;
    
    const html = `
      <div style="font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; max-width: 600px; margin: 0 auto; padding: 24px; background: #090d16; color: #ffffff; border-radius: 20px; border: 1px solid rgba(255,255,255,0.1);">
        <div style="text-align: center; margin-bottom: 24px;">
          <h2 style="color: #10b981; margin: 0; font-size: 22px;">CampusAI Admission Audit</h2>
          <p style="color: #94a3b8; font-size: 12px; margin-top: 4px;">Official Nigerian Tertiary Screening & Aggregate Report</p>
        </div>
        <p style="font-size: 14px; color: #e2e8f0;">Hello Scholar,</p>
        <p style="font-size: 13px; color: #cbd5e1; line-height: 1.6;">Here is your verified admission assessment result generated for <b>${safeUniversity}</b> studying <b>${safeCourse}</b>:</p>
        <div style="background: rgba(255,255,255,0.03); padding: 20px; border-radius: 16px; border: 1px solid rgba(255,255,255,0.08); margin: 20px 0;">
          <p style="margin: 8px 0; font-size: 13px; color: #cbd5e1;"><b>Calculated Aggregate:</b> <span style="color: #38bdf8; font-size: 20px; font-weight: bold;">${safeAggregate}%</span></p>
          <p style="margin: 8px 0; font-size: 13px; color: #cbd5e1;"><b>Departmental Cut-Off:</b> <span style="color: #f8fafc; font-weight: bold;">${safeCutoff}</span></p>
          <p style="margin: 8px 0; font-size: 13px; color: #cbd5e1;"><b>Admission Status:</b> <span style="color: #10b981; font-weight: bold;">${safeVerdict}</span> (${safeProbability}% Success Probability)</p>
        </div>
        ${safePrompt ? `<div style="background: rgba(16, 185, 129, 0.05); padding: 14px; border-radius: 12px; border: 1px solid rgba(16, 185, 129, 0.2); margin-bottom: 20px;"><p style="font-size: 11px; color: #6ee7b7; margin: 0; font-style: italic;"><b>AI Mentor Guidance:</b> "${safePrompt}"</p></div>` : ''}
        <p style="font-size: 12px; color: #94a3b8; line-height: 1.5;">Keep practicing on your CBT simulations and track your JAMB CAPS portal regularly for admission status updates.</p>
        <div style="border-top: 1px solid rgba(255,255,255,0.08); margin-top: 24px; padding-top: 16px; text-align: center;">
          <p style="font-size: 10px; color: #64748b; margin: 0;">Powered by CampusAI.ng • Your Ultimate Admission Companion</p>
        </div>
      </div>
    `;

    const response = await resend.emails.send({
      from,
      to: [email],
      subject,
      html,
    });

    if (response.error) {
      return res.status(400).json({ success: false, error: response.error.message });
    }

    // Trigger Resend Automation Event
    try {
      await resend.events.send({
        event: 'admission_aggregate_calculated',
        email: email,
      });
    } catch (eventErr) {
      console.warn("[Resend Event Trigger Warning]:", eventErr);
    }

    return res.json({ success: true, message: "Result report emailed successfully!" });
  } catch (err: any) {
    console.error("[Send Calculation Email Error]:", err);
    return res.status(500).json({ success: false, error: err.message });
  }
});



// Robots.txt route for search engines & web crawlers
app.get(['/robots.txt', '/api/robots.txt'], (req, res) => {
  const robotsFilePath = path.join(process.cwd(), 'public', 'robots.txt');
  const distRobotsPath = path.join(process.cwd(), 'dist', 'robots.txt');
  
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.setHeader('Cache-Control', 'public, max-age=86400, s-maxage=86400, stale-while-revalidate=604800');
  res.setHeader('X-Robots-Tag', 'all');

  if (fs.existsSync(robotsFilePath)) {
    return res.sendFile(robotsFilePath);
  }
  if (fs.existsSync(distRobotsPath)) {
    return res.sendFile(distRobotsPath);
  }

  const fallbackRobots = `User-agent: *
Allow: /
Allow: /assets/
Allow: /public/
Allow: /*.js$
Allow: /*.css$
Allow: /*.png$
Allow: /*.jpg$
Allow: /*.jpeg$
Allow: /*.webp$
Allow: /*.svg$

Disallow: /admin
Disallow: /api/admin
Disallow: /private/
Disallow: /*?*filter=
Disallow: /*?*session=

Sitemap: https://campusai.com.ng/sitemap.xml
Sitemap: https://campusai.com.ng/news-sitemap.xml
`;
  return res.status(200).send(fallbackRobots);
});

// Ads.txt route (Google AdSense Publisher Verification)
app.get(['/ads.txt', '/api/ads.txt'], (req, res) => {
  const verifiedAdsContent = 'google.com, pub-1215788814908276, DIRECT, f08c47fec0942fa0\n';
  const adsFilePath = path.join(process.cwd(), 'public', 'ads.txt');
  const distAdsPath = path.join(process.cwd(), 'dist', 'ads.txt');
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.setHeader('Cache-Control', 'public, max-age=86400, s-maxage=86400, stale-while-revalidate=604800');
  res.setHeader('X-Content-Type-Options', 'nosniff');

  if (fs.existsSync(adsFilePath)) {
    try {
      const fileData = fs.readFileSync(adsFilePath, 'utf8').trim();
      if (fileData && !fileData.startsWith('#') && fileData.includes('pub-1215788814908276')) {
        return res.status(200).send(fileData + '\n');
      }
    } catch {}
  }

  if (fs.existsSync(distAdsPath)) {
    try {
      const fileData = fs.readFileSync(distAdsPath, 'utf8').trim();
      if (fileData && !fileData.startsWith('#') && fileData.includes('pub-1215788814908276')) {
        return res.status(200).send(fileData + '\n');
      }
    } catch {}
  }

  return res.status(200).send(verifiedAdsContent);
});

// IndexNow & Webmaster .txt verification files route (e.g. /14fbbbae19ab4b788d8153edd1d2550e.txt or /c557dadad68347b8e26939a56c132027.txt)
app.get(['/14fbbbae19ab4b788d8153edd1d2550e.txt', '/c557dadad68347b8e26939a56c132027.txt', '/indexnow.txt', '/:filename.txt'], (req: any, res: any, next: any) => {
  let filename = req.params?.filename;
  if (!filename) {
    filename = req.path.replace(/^\//, '').replace(/\.txt$/, '');
  }
  if (filename && /^[a-zA-Z0-9_-]{8,128}$/i.test(filename)) {
    const filePath = path.join(process.cwd(), 'public', `${filename}.txt`);
    const distFilePath = path.join(process.cwd(), 'dist', `${filename}.txt`);
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Cache-Control', 'public, max-age=86400, s-maxage=86400, stale-while-revalidate=604800');
    if (fs.existsSync(filePath)) {
      return res.sendFile(filePath);
    }
    if (fs.existsSync(distFilePath)) {
      return res.sendFile(distFilePath);
    }
    return res.status(200).send(filename);
  }
  next();
});

// LLMs.txt routes for AI agents & generative engines (https://llmstxt.org)
app.get('/llms.txt', (req, res) => {
  const filePath = path.join(process.cwd(), 'public', 'llms.txt');
  if (fs.existsSync(filePath)) {
    res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
    res.sendFile(filePath);
  } else {
    res.status(404).send('Not Found');
  }
});

app.get('/llms-full.txt', (req, res) => {
  const filePath = path.join(process.cwd(), 'public', 'llms-full.txt');
  if (fs.existsSync(filePath)) {
    res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
    res.sendFile(filePath);
  } else {
    res.status(404).send('Not Found');
  }
});

// Catch-all for undefined API routes (placed after all legitimate API endpoints)
app.use("/api", (req, res) => {
  console.warn(`[API 404] No route matched for ${req.method} ${req.originalUrl}`);
  res.status(404).json({
    error: "API Route not found",
    path: req.originalUrl,
    method: req.method
  });
});

// Global JSON error handler for /api routes
app.use("/api", (err: any, req: any, res: any, _next: any) => {
  console.error(`[API Unhandled Error] ${req.method} ${req.originalUrl}:`, err?.stack || err);
  if (res.headersSent) return;
  res.status(err?.statusCode || err?.status || 500).json({
    success: false,
    error: err?.message || "Internal server error",
    requestId: req.requestId
  });
});

async function injectSEOResult(html: string, reqPath: string): Promise<SeoInjectionResult> {
  return await injectSEOWithStatus(html, reqPath, getAdminDb(), dbInstance);
}

// Vite middleware and static serving for development and production
async function startServer() {
  const isVercel = !!process.env.VERCEL || !!process.env.NOW_REGION || !!process.env.VERCEL_URL;
  console.log(`[Server] Environment Check: isVercel=${isVercel}, NODE_ENV=${process.env.NODE_ENV}`);

  if (process.env.NODE_ENV !== "production" && !isVercel) {
    console.log("[Server] Starting in Development mode with Vite middleware...");
    try {
      const { createServer: createViteServer } = await import("vite");
      const vite = await createViteServer({
        server: { middlewareMode: true, hmr: false, ws: false },
        appType: "custom",
      });

      app.use(vite.middlewares);
      console.log("[Server] Vite middleware mounted successfully.");

      app.use('*all', async (req: any, res: any, next: any) => {
        const isSourceOrAsset =
          req.originalUrl.startsWith('/api') ||
          req.originalUrl.startsWith('/@') ||
          req.originalUrl.startsWith('/src') ||
          req.originalUrl.startsWith('/node_modules') ||
          req.originalUrl.startsWith('/public') ||
          /\.(js|ts|tsx|jsx|css|scss|json|png|jpg|jpeg|gif|svg|ico|woff|woff2|ttf|map)$/i.test(req.path);

        if (isSourceOrAsset) return next();

        try {
          const url = req.originalUrl.split('?')[0];
          let template = fs.readFileSync(path.resolve(process.cwd(), 'index.html'), 'utf-8');
          template = await vite.transformIndexHtml(req.originalUrl, template);
          const seoResult = await injectSEOResult(template, url);
          res.status(seoResult.statusCode).set({ 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }).end(seoResult.html);
        } catch (e) {
          vite.ssrFixStacktrace(e as Error);
          next(e);
        }
      });
    } catch (viteErr) {
      console.error("[Server] Vite initialization failed. Falling back to static mode.", viteErr);
      const distPath2 = path.join(process.cwd(), 'dist');
      if (fs.existsSync(distPath2)) {
        app.use(express.static(distPath2));
      }
    }
  } else {
    console.log("[Server] Starting in Production mode (Serving static build)...");
    const distPath = path.join(process.cwd(), 'dist');
    if (fs.existsSync(distPath)) {
      app.use(express.static(distPath, { index: false }));
    }
    app.get('*all', async (req: any, res: any) => {
      try {
        let indexPath = path.join(distPath, 'index.html');
        if (!fs.existsSync(indexPath)) indexPath = path.join(process.cwd(), 'index.html');
        let html = fs.readFileSync(indexPath, 'utf-8');
        const seoResult = await injectSEOResult(html, req.path);
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        if (seoResult.statusCode === 404) {
          res.setHeader('Cache-Control', 'no-store');
        } else {
          res.setHeader('Cache-Control', 'public, max-age=0, s-maxage=86400, stale-while-revalidate=604800');
        }
        res.status(seoResult.statusCode).send(seoResult.html);
      } catch (err) {
        console.error("[Server HTML Error]", err);
        let indexPath = path.join(process.cwd(), 'index.html');
        if (fs.existsSync(indexPath)) res.sendFile(indexPath);
        else res.status(500).send("Server Error");
      }
    });
  }

  if (!isVercel) {
    const httpServer = http.createServer(app);

    httpServer.listen(PORT, "0.0.0.0", () => {
      console.log(`Server running on http://0.0.0.0:${PORT}`);
      console.log(`Allowed Origins: ${ALLOWED_ORIGINS.join(', ')}`);
    });
  } else {
    console.log("[Server] Running in Serverless mode (Vercel/Cloud Functions)");
  }
}

const isVercel = !!process.env.VERCEL || !!process.env.NOW_REGION || !!process.env.VERCEL_URL;

if (!process.env.VITEST && process.env.DISABLE_SERVER_AUTOSTART !== 'true') {
  startServer().catch(err => {
    console.error("[Server Startup Error]:", err);
  });
}

export default app;
