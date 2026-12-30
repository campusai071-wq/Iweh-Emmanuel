import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import {
  initializeApp as sdkInitializeApp,
  getApps as sdkGetApps,
  getApp as sdkGetApp,
  cert as sdkCert,
  applicationDefault as sdkApplicationDefault,
  type App,
  type AppOptions,
  type ServiceAccount,
} from "firebase-admin/app";
import {
  getFirestore as sdkGetFirestore,
  Timestamp as AdminTimestamp,
  FieldValue as AdminFieldValue,
  type Firestore,
} from "firebase-admin/firestore";
import { getAuth as sdkGetAuth, type Auth } from "firebase-admin/auth";

export { AdminTimestamp, AdminFieldValue };

export const ID_TOKEN_VERIFIER_APP_NAME = "[ID_TOKEN_VERIFIER]";

export interface VerifiedCaller {
  uid: string;
  email: string | null;
  emailVerified: boolean;
  role: string | null;
  claims: Record<string, any>;
}

export type AdminInitReason =
  | "initialized"
  | "reused_existing_app"
  | "missing_credentials"
  | "missing_credentials_file"
  | "invalid_credentials"
  | "unconfigured_project"
  | "project_mismatch"
  | "initialization_error";

export type CredentialSource =
  | "service_account_json"
  | "service_account_env_fields"
  | "google_application_credentials_file"
  | "application_default_credentials"
  | "existing_app"
  | "none";

export interface FirebaseAdminConfig {
  projectId?: string;
  firestoreDatabaseId?: string;
}

export interface FirebaseAdminInitResult {
  available: boolean;
  app: App | null;
  db: Firestore | null;
  auth: Auth | null;
  projectId: string | null;
  databaseId: string;
  reason: AdminInitReason;
  credentialSource: CredentialSource;
  error?: string;
}

export interface FirebaseAdminStatus {
  available: boolean;
  projectId: string | null;
  databaseId: string;
  reason: AdminInitReason;
  credentialSource: CredentialSource;
  error?: string;
}

export interface FirebaseAdminSdkAdapter {
  initializeApp: (options?: AppOptions, name?: string) => App;
  getApps: () => App[];
  getApp: (name?: string) => App;
  cert: (serviceAccountPathOrObject: string | ServiceAccount) => any;
  applicationDefault: () => any;
  getFirestore: ((app: App, databaseId?: string) => Firestore) | ((app: App) => Firestore);
  getAuth: (app?: App) => Auth;
}

export interface FirebaseAdminManagerDeps {
  sdk?: FirebaseAdminSdkAdapter;
  env?: Record<string, string | undefined>;
  config?: FirebaseAdminConfig | (() => FirebaseAdminConfig);
  fsExists?: (filePath: string) => boolean;
  logger?: Pick<Console, "log" | "warn" | "error">;
}

export class AdminUnavailableError extends Error {
  readonly statusCode = 503;
  readonly code = "ADMIN_SDK_UNAVAILABLE";
  readonly reason: AdminInitReason;

  constructor(
    message = "Firebase Admin SDK is unavailable. Privileged backend operation aborted.",
    reason: AdminInitReason = "missing_credentials"
  ) {
    super(message);
    this.name = "AdminUnavailableError";
    this.reason = reason;
  }
}

export function isAdminUnavailableError(err: unknown): err is AdminUnavailableError {
  return (
    err instanceof AdminUnavailableError ||
    (typeof err === "object" &&
      err !== null &&
      (err as any).code === "ADMIN_SDK_UNAVAILABLE" &&
      (err as any).statusCode === 503)
  );
}

export function sendAdminUnavailable(
  res: any,
  message = "Server Firebase Admin SDK is unavailable. Privileged operation aborted."
) {
  return res.status(503).json({
    success: false,
    code: "ADMIN_SDK_UNAVAILABLE",
    error: message,
  });
}

export class InvalidIdTokenError extends Error {
  readonly statusCode = 401;
  readonly code = "INVALID_AUTH_TOKEN";

  constructor(message = "Unauthorized: invalid or expired Firebase ID token.") {
    super(message);
    this.name = "InvalidIdTokenError";
  }
}

export function isInvalidIdTokenError(err: unknown): err is InvalidIdTokenError {
  return (
    err instanceof InvalidIdTokenError ||
    (typeof err === "object" &&
      err !== null &&
      (err as any).code === "INVALID_AUTH_TOKEN" &&
      (err as any).statusCode === 401)
  );
}

export function extractBearerToken(req: any): string | null {
  const header = req?.headers?.authorization ?? req?.headers?.Authorization;
  if (typeof header !== "string") return null;
  const match = header.match(/^Bearer\s+(.+)$/i);
  if (!match) return null;
  const token = match[1].trim();
  return token.length > 0 ? token : null;
}

export function loadFirebaseAppletConfig(cwd?: string): FirebaseAdminConfig {
  try {
    const resolvedCwd = cwd ?? process.cwd();
    let configPath = path.resolve(resolvedCwd, "firebase-applet-config.json");
    if (!fs.existsSync(configPath) && cwd === undefined) {
      const moduleDir = path.dirname(fileURLToPath(import.meta.url));
      const relativeFallback = path.resolve(moduleDir, "../firebase-applet-config.json");
      if (fs.existsSync(relativeFallback)) {
        configPath = relativeFallback;
      }
    }
    if (!fs.existsSync(configPath)) return {};
    const parsed = JSON.parse(fs.readFileSync(configPath, "utf-8"));
    return {
      projectId: typeof parsed?.projectId === "string" ? parsed.projectId.trim() : undefined,
      firestoreDatabaseId:
        typeof parsed?.firestoreDatabaseId === "string"
          ? parsed.firestoreDatabaseId.trim()
          : undefined,
    };
  } catch (err: any) {
    console.warn("[Firebase Admin] Failed to read firebase-applet-config.json:", err?.message || err);
    return {};
  }
}

const DEFAULT_SDK: FirebaseAdminSdkAdapter = {
  initializeApp: sdkInitializeApp,
  getApps: sdkGetApps,
  getApp: sdkGetApp,
  cert: sdkCert,
  applicationDefault: sdkApplicationDefault,
  getFirestore: (app: App, databaseId?: string) =>
    databaseId ? sdkGetFirestore(app, databaseId) : sdkGetFirestore(app),
  getAuth: sdkGetAuth,
};

function stripMatchingOuterQuotes(value: string): string {
  const trimmed = value.trim();
  if (
    trimmed.length >= 2 &&
    ((trimmed.startsWith('"') && trimmed.endsWith('"')) ||
      (trimmed.startsWith("'") && trimmed.endsWith("'")))
  ) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

function normalizePrivateKey(raw: string): string {
  return stripMatchingOuterQuotes(raw).replace(/\\n/g, "\n");
}

function escapeRawNewlinesInJsonStrings(input: string): string {
  let out = "";
  let inString = false;
  let escaped = false;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (inString) {
      if (escaped) {
        if (ch === "\n") {
          out += "n";
        } else if (ch === "\r") {
          out += "r";
        } else {
          out += ch;
        }
        escaped = false;
      } else if (ch === "\\") {
        out += ch;
        escaped = true;
      } else if (ch === '"') {
        out += ch;
        inString = false;
      } else if (ch === "\n") {
        out += "\\n";
      } else if (ch === "\r") {
        out += "\\r";
      } else {
        out += ch;
      }
    } else {
      out += ch;
      if (ch === '"') {
        inString = true;
      }
    }
  }
  return out;
}

function parseServiceAccountJson(raw: string): Record<string, any> | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const unwrapped = stripMatchingOuterQuotes(trimmed);
  const baseCandidates: string[] = [trimmed];
  if (unwrapped !== trimmed && unwrapped) {
    baseCandidates.push(unwrapped);
  }

  const candidates: string[] = [...baseCandidates];
  for (const item of baseCandidates) {
    if (!item.startsWith("{")) {
      try {
        const decoded = Buffer.from(item, "base64").toString("utf-8").trim();
        if (decoded.startsWith("{")) {
          candidates.push(decoded);
        }
      } catch {
        // Ignore base64 decode failure and fall through to JSON parse check
      }
    }
  }

  for (const candidate of candidates) {
    const attempts = candidate.startsWith("{")
      ? [candidate, escapeRawNewlinesInJsonStrings(candidate)]
      : [candidate];
    for (const attempt of attempts) {
      try {
        let parsed = JSON.parse(attempt);
        if (typeof parsed === "string" && parsed.trim().startsWith("{")) {
          parsed = JSON.parse(escapeRawNewlinesInJsonStrings(parsed.trim()));
        }
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          return parsed;
        }
      } catch {
        // Try next candidate
      }
    }
  }
  return null;
}

export function createFirebaseAdminManager(deps: FirebaseAdminManagerDeps = {}) {
  const sdk = deps.sdk || DEFAULT_SDK;
  const getEnv = () => deps.env || process.env;
  const fsExists = deps.fsExists || ((filePath: string) => fs.existsSync(filePath));
  const logger = deps.logger || console;

  let cachedResult: FirebaseAdminInitResult | null = null;

  function resolveConfig(): { projectId: string | null; databaseId: string } {
    const rawConfig =
      typeof deps.config === "function"
        ? deps.config()
        : deps.config || loadFirebaseAppletConfig();
    const env = getEnv();

    const configProjectId = rawConfig?.projectId?.trim() || "";
    const envProjectId = env.FIREBASE_PROJECT_ID?.trim() || "";
    const projectId = configProjectId || envProjectId || null;
    const databaseId = rawConfig?.firestoreDatabaseId?.trim() || "(default)";

    return { projectId, databaseId };
  }

  function resolveFirestoreInstance(app: App, databaseId: string): Firestore {
    if (databaseId && databaseId !== "(default)") {
      return (sdk.getFirestore as (app: App, databaseId?: string) => Firestore)(app, databaseId);
    }
    return (sdk.getFirestore as (app: App) => Firestore)(app);
  }

  function resolveCredential(
    expectedProjectId: string,
    env: Record<string, string | undefined>
  ):
    | { ok: true; credential: any; source: CredentialSource }
    | { ok: false; reason: AdminInitReason; error: string } {
    const rawJson =
      env.FIREBASE_SERVICE_ACCOUNT_KEY || env.FIREBASE_SERVICE_ACCOUNT_JSON || "";

    let jsonFailure: { ok: false; reason: AdminInitReason; error: string } | null = null;

    if (rawJson.trim()) {
      const trimmedLower = rawJson.trim().toLowerCase();
      const isPlaceholder =
        trimmedLower === "{}" ||
        trimmedLower.includes("your-") ||
        trimmedLower.includes("placeholder") ||
        trimmedLower.includes("paste_") ||
        trimmedLower.includes("replace_") ||
        trimmedLower.includes("service-account-key");

      if (!isPlaceholder) {
        const parsed = parseServiceAccountJson(rawJson);
        if (!parsed) {
          jsonFailure = {
            ok: false,
            reason: "invalid_credentials",
            error: "Invalid JSON in FIREBASE_SERVICE_ACCOUNT_KEY/FIREBASE_SERVICE_ACCOUNT_JSON.",
          };
        } else {
          const clientEmail = typeof parsed.client_email === "string" ? parsed.client_email.trim() : "";
          const privateKeyRaw = typeof parsed.private_key === "string" ? parsed.private_key : "";
          const saProjectId = typeof parsed.project_id === "string" ? parsed.project_id.trim() : "";

          if (!clientEmail || !privateKeyRaw) {
            jsonFailure = {
              ok: false,
              reason: "invalid_credentials",
              error: "Service account JSON is missing required client_email or private_key.",
            };
          } else if (saProjectId && saProjectId !== expectedProjectId) {
            return {
              ok: false,
              reason: "project_mismatch",
              error: `Service account project_id (${saProjectId}) does not match configured projectId (${expectedProjectId}).`,
            };
          } else {
            const normalizedPrivateKey = normalizePrivateKey(privateKeyRaw);
            const normalizedServiceAccount: ServiceAccount & Record<string, any> = {
              ...parsed,
              projectId: expectedProjectId,
              clientEmail,
              privateKey: normalizedPrivateKey,
              project_id: expectedProjectId,
              client_email: clientEmail,
              private_key: normalizedPrivateKey,
            };

            return {
              ok: true,
              credential: sdk.cert(normalizedServiceAccount),
              source: "service_account_json",
            };
          }
        }
      }
    }

    const clientEmail = env.FIREBASE_CLIENT_EMAIL?.trim() || "";
    const privateKeyRaw = env.FIREBASE_PRIVATE_KEY || "";
    if (clientEmail && privateKeyRaw.trim()) {
      const envProjectId = env.FIREBASE_PROJECT_ID?.trim() || "";
      if (envProjectId && envProjectId !== expectedProjectId) {
        return {
          ok: false,
          reason: "project_mismatch",
          error: `FIREBASE_PROJECT_ID (${envProjectId}) does not match configured projectId (${expectedProjectId}).`,
        };
      }

      if (jsonFailure) {
        logger.warn(
          "[Firebase Admin] FIREBASE_SERVICE_ACCOUNT_KEY/JSON was invalid; falling back to FIREBASE_CLIENT_EMAIL + FIREBASE_PRIVATE_KEY."
        );
      }

      return {
        ok: true,
        credential: sdk.cert({
          projectId: expectedProjectId,
          clientEmail,
          privateKey: normalizePrivateKey(privateKeyRaw),
        }),
        source: "service_account_env_fields",
      };
    }

    if (jsonFailure) {
      return jsonFailure;
    }

    const gacPath = env.GOOGLE_APPLICATION_CREDENTIALS?.trim() || "";
    if (gacPath) {
      if (!fsExists(gacPath)) {
        return {
          ok: false,
          reason: "missing_credentials_file",
          error: "GOOGLE_APPLICATION_CREDENTIALS points to a missing file.",
        };
      }
      return {
        ok: true,
        credential: sdk.applicationDefault(),
        source: "google_application_credentials_file",
      };
    }

    if (env.FIREBASE_USE_ADC === "true") {
      return {
        ok: true,
        credential: sdk.applicationDefault(),
        source: "application_default_credentials",
      };
    }

    return {
      ok: false,
      reason: "missing_credentials",
      error: "No Firebase Admin credentials configured in environment.",
    };
  }

  function initialize(forceRevalidate = false): FirebaseAdminInitResult {
    if (cachedResult && !forceRevalidate) {
      return cachedResult;
    }

    const env = getEnv();
    const { projectId, databaseId } = resolveConfig();

    if (
      !projectId ||
      projectId === "remixed-project-id" ||
      databaseId === "remixed-firestore-database-id"
    ) {
      cachedResult = {
        available: false,
        app: null,
        db: null,
        auth: null,
        projectId,
        databaseId,
        reason: "unconfigured_project",
        credentialSource: "none",
        error: "Firebase projectId is missing or holds a placeholder value.",
      };
      return cachedResult;
    }

    const envProjectOverride = env.FIREBASE_PROJECT_ID?.trim() || "";
    if (envProjectOverride && envProjectOverride !== projectId) {
      cachedResult = {
        available: false,
        app: null,
        db: null,
        auth: null,
        projectId,
        databaseId,
        reason: "project_mismatch",
        credentialSource: "none",
        error: `FIREBASE_PROJECT_ID (${envProjectOverride}) does not match configured projectId (${projectId}).`,
      };
      return cachedResult;
    }

    try {
      const existingApps = sdk.getApps();

      // Prefer reusing an existing [DEFAULT] or named app that targets the intended projectId,
      // excluding the public-key-only ID token verifier app.
      const matchingApp = existingApps.find(
        (existing) =>
          existing.name !== ID_TOKEN_VERIFIER_APP_NAME &&
          (existing.options as any)?.projectId === projectId
      );

      if (matchingApp) {
        const db = resolveFirestoreInstance(matchingApp, databaseId);
        const auth = sdk.getAuth(matchingApp);
        cachedResult = {
          available: true,
          app: matchingApp,
          db,
          auth,
          projectId,
          databaseId,
          reason: "reused_existing_app",
          credentialSource: "existing_app",
        };
        return cachedResult;
      }

      // Guard against an existing [DEFAULT] app initialized for a different project.
      const defaultApp = existingApps.find((existing) => existing.name === "[DEFAULT]");
      if (defaultApp) {
        const defaultProjectId = (defaultApp.options as any)?.projectId;
        if (defaultProjectId && defaultProjectId !== projectId) {
          cachedResult = {
            available: false,
            app: null,
            db: null,
            auth: null,
            projectId,
            databaseId,
            reason: "project_mismatch",
            credentialSource: "none",
            error: `Existing default Firebase Admin app targets project (${defaultProjectId}) instead of (${projectId}).`,
          };
          logger.error(`[Firebase Admin] ${cachedResult.error}`);
          return cachedResult;
        }
      }

      const credResolution = resolveCredential(projectId, env);
      if (!credResolution.ok) {
        cachedResult = {
          available: false,
          app: null,
          db: null,
          auth: null,
          projectId,
          databaseId,
          reason: credResolution.reason,
          credentialSource: "none",
          error: credResolution.error,
        };
        if (credResolution.reason === "missing_credentials") {
          logger.warn("[Firebase Admin] Credentials unavailable; privileged server operations will fail closed.");
        } else {
          logger.error(`[Firebase Admin] Initialization blocked (${credResolution.reason}): ${credResolution.error}`);
        }
        return cachedResult;
      }

      // Initialize the default Admin app once (avoiding mixed named vs default app references).
      const app =
        sdk.getApps().some((existing) => existing.name === "[DEFAULT]")
          ? sdk.getApp()
          : sdk.initializeApp({
              credential: credResolution.credential,
              projectId,
            });

      const db = resolveFirestoreInstance(app, databaseId);
      const auth = sdk.getAuth(app);

      cachedResult = {
        available: true,
        app,
        db,
        auth,
        projectId,
        databaseId,
        reason: "initialized",
        credentialSource: credResolution.source,
      };
      logger.log(
        `[Firebase Admin] Initialized for project=${projectId}, database=${databaseId}, source=${credResolution.source}`
      );
      return cachedResult;
    } catch (err: any) {
      cachedResult = {
        available: false,
        app: null,
        db: null,
        auth: null,
        projectId,
        databaseId,
        reason: "initialization_error",
        credentialSource: "none",
        error: err?.message || "Unknown Firebase Admin initialization failure",
      };
      logger.error("[Firebase Admin] Initialization failed:", cachedResult.error);
      return cachedResult;
    }
  }

  function getApp(): App | null {
    return initialize().app;
  }

  function getDb(): Firestore | null {
    return initialize().db;
  }

  function getAuth(): Auth | null {
    return initialize().auth;
  }

  function requireDb(): Firestore {
    const state = initialize();
    if (!state.available || !state.db) {
      throw new AdminUnavailableError(
        `Firebase Admin Firestore unavailable (${state.reason}). Privileged operation aborted.`,
        state.reason
      );
    }
    return state.db;
  }

  function requireAuth(): Auth {
    const state = initialize();
    if (!state.available || !state.auth) {
      throw new AdminUnavailableError(
        `Firebase Admin Auth unavailable (${state.reason}). Operation aborted.`,
        state.reason
      );
    }
    return state.auth;
  }

  function getIdTokenVerifierAuth(): Auth | null {
    const state = initialize();
    if (state.available && state.auth) {
      return state.auth;
    }

    const env = getEnv();
    const { projectId } = resolveConfig();
    if (!projectId || projectId === "remixed-project-id") {
      return null;
    }

    const envProjectOverride = env.FIREBASE_PROJECT_ID?.trim() || "";
    if (envProjectOverride && envProjectOverride !== projectId) {
      return null;
    }

    try {
      const existingApps = sdk.getApps();
      let verifierApp = existingApps.find((existing) => existing.name === ID_TOKEN_VERIFIER_APP_NAME);
      if (verifierApp) {
        const existingProjectId = (verifierApp.options as any)?.projectId;
        if (existingProjectId && existingProjectId !== projectId) {
          return null;
        }
      } else {
        verifierApp = sdk.initializeApp({ projectId }, ID_TOKEN_VERIFIER_APP_NAME);
      }
      return sdk.getAuth(verifierApp);
    } catch (err: any) {
      logger.error("[Firebase Admin] Failed to create ID token verifier:", err?.message || err);
      return null;
    }
  }

  async function verifyIdToken(idToken: string): Promise<VerifiedCaller> {
    const trimmedToken = typeof idToken === "string" ? idToken.trim() : "";
    if (!trimmedToken) {
      throw new InvalidIdTokenError("Unauthorized: missing Firebase ID token.");
    }

    const authClient = getIdTokenVerifierAuth();
    if (!authClient) {
      throw new AdminUnavailableError(
        "Firebase project configuration unavailable for ID token verification.",
        "unconfigured_project"
      );
    }

    let decoded: Record<string, any>;
    try {
      decoded = (await authClient.verifyIdToken(trimmedToken)) as Record<string, any>;
    } catch (err: any) {
      throw new InvalidIdTokenError(
        err?.message ? `Unauthorized: ${err.message}` : "Unauthorized: invalid or expired Firebase ID token."
      );
    }

    const uid = typeof decoded?.uid === "string" ? decoded.uid.trim() : "";
    if (!uid) {
      throw new InvalidIdTokenError("Unauthorized: decoded Firebase ID token is missing uid.");
    }

    const rawEmail = typeof decoded?.email === "string" ? decoded.email.trim().toLowerCase() : "";
    const email = rawEmail.length > 0 ? rawEmail : null;
    const emailVerified = decoded?.email_verified === true;
    const role = typeof decoded?.role === "string" ? decoded.role : null;

    return {
      uid,
      email,
      emailVerified,
      role,
      claims: decoded,
    };
  }

  function isAvailable(): boolean {
    return initialize().available;
  }

  function getStatus(): FirebaseAdminStatus {
    const state = initialize();
    return {
      available: state.available,
      projectId: state.projectId,
      databaseId: state.databaseId,
      reason: state.reason,
      credentialSource: state.credentialSource,
      ...(state.error ? { error: state.error } : {}),
    };
  }

  function reset(): void {
    cachedResult = null;
  }

  return {
    initialize,
    getApp,
    getDb,
    getAuth,
    requireDb,
    requireAuth,
    verifyIdToken,
    isAvailable,
    getStatus,
    reset,
  };
}

const defaultManager = createFirebaseAdminManager();

export function initializeFirebaseAdmin(forceRevalidate = false): FirebaseAdminInitResult {
  return defaultManager.initialize(forceRevalidate);
}

export function getAdminApp(): App | null {
  return defaultManager.getApp();
}

export function getAdminDb(): Firestore | null {
  return defaultManager.getDb();
}

export function getAdminAuth(): Auth | null {
  return defaultManager.getAuth();
}

export function requireAdminDb(): Firestore {
  return defaultManager.requireDb();
}

export function requireAdminAuth(): Auth {
  return defaultManager.requireAuth();
}

export async function verifyFirebaseIdToken(idToken: string): Promise<VerifiedCaller> {
  return defaultManager.verifyIdToken(idToken);
}

export function isAdminSdkAvailable(): boolean {
  return defaultManager.isAvailable();
}

export function getAdminInitStatus(): FirebaseAdminStatus {
  return defaultManager.getStatus();
}

export function resetFirebaseAdminForTesting(): void {
  defaultManager.reset();
}
