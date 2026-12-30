// @vitest-environment node
import fs from "fs";
import path from "path";
import { describe, it, expect, vi } from "vitest";
import {
  createFirebaseAdminManager,
  AdminUnavailableError,
  InvalidIdTokenError,
  ID_TOKEN_VERIFIER_APP_NAME,
  extractBearerToken,
  isAdminUnavailableError,
  isInvalidIdTokenError,
  type FirebaseAdminSdkAdapter,
} from "./firebaseAdmin";

function createMockSdk(initialApps: any[] = []) {
  const apps: any[] = [...initialApps];
  const fakeDbInstances = new Map<string, any>();
  const verifyIdToken = vi.fn(async (token: string) => ({
    uid: `decoded-${token}`,
    email: "scholar@example.com",
    email_verified: true,
    role: "student",
  }));
  const fakeAuth = { __kind: "mock-admin-auth", verifyIdToken } as any;

  const cert = vi.fn((sa: any) => ({ __kind: "cert", sa }));
  const applicationDefault = vi.fn(() => ({ __kind: "adc" }));
  const getApps = vi.fn(() => apps);
  const getApp = vi.fn((name = "[DEFAULT]") => {
    const found = apps.find((a) => a.name === name);
    if (!found) throw new Error(`App ${name} does not exist`);
    return found;
  });
  const initializeApp = vi.fn((options: any = {}, name = "[DEFAULT]") => {
    if (apps.some((a) => a.name === name)) {
      throw new Error(`Firebase app named "${name}" already exists`);
    }
    const created = { name, options };
    apps.push(created);
    return created;
  });
  const getFirestore = vi.fn((app: any, databaseId?: string) => {
    const key = `${app.name}::${databaseId || "(default)"}`;
    if (!fakeDbInstances.has(key)) {
      fakeDbInstances.set(key, {
        __kind: "mock-admin-firestore",
        appName: app.name,
        databaseId: databaseId || "(default)",
      });
    }
    return fakeDbInstances.get(key);
  });
  const getAuth = vi.fn(() => fakeAuth);

  const sdk: FirebaseAdminSdkAdapter = {
    initializeApp,
    getApps,
    getApp,
    cert,
    applicationDefault,
    getFirestore,
    getAuth,
  };

  return { sdk, apps, cert, applicationDefault, getApps, getApp, initializeApp, getFirestore, getAuth, verifyIdToken };
}

const VALID_SA_OBJECT = {
  type: "service_account",
  project_id: "planning-with-ai-e00fb",
  client_email: "firebase-adminsdk-test@planning-with-ai-e00fb.iam.gserviceaccount.com",
  private_key: "mock-private-key-line-1\\nline-2",
};

const silentLogger = {
  log: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
};

describe("Firebase Admin Initialization Foundation (api/firebaseAdmin.ts)", () => {
  it("initializes reliably from raw FIREBASE_SERVICE_ACCOUNT_KEY JSON for intended project", () => {
    const mock = createMockSdk();
    const manager = createFirebaseAdminManager({
      sdk: mock.sdk,
      config: { projectId: "planning-with-ai-e00fb", firestoreDatabaseId: "(default)" },
      env: { FIREBASE_SERVICE_ACCOUNT_KEY: JSON.stringify(VALID_SA_OBJECT) },
      logger: silentLogger,
    });

    const result = manager.initialize();

    expect(result.available).toBe(true);
    expect(result.reason).toBe("initialized");
    expect(result.credentialSource).toBe("service_account_json");
    expect(result.projectId).toBe("planning-with-ai-e00fb");
    expect(result.databaseId).toBe("(default)");
    expect(result.app?.name).toBe("[DEFAULT]");
    expect(mock.initializeApp).toHaveBeenCalledTimes(1);
    expect(mock.cert).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: "planning-with-ai-e00fb",
        clientEmail: VALID_SA_OBJECT.client_email,
        privateKey: "mock-private-key-line-1\nline-2",
      })
    );
    // Default database uses 1-arg getFirestore(app)
    expect(mock.getFirestore).toHaveBeenCalledTimes(1);
    expect(mock.getFirestore).toHaveBeenCalledWith(result.app);
  });

  it("initializes reliably from base64-encoded FIREBASE_SERVICE_ACCOUNT_JSON", () => {
    const mock = createMockSdk();
    const encoded = Buffer.from(JSON.stringify(VALID_SA_OBJECT), "utf-8").toString("base64");
    const manager = createFirebaseAdminManager({
      sdk: mock.sdk,
      config: { projectId: "planning-with-ai-e00fb", firestoreDatabaseId: "(default)" },
      env: { FIREBASE_SERVICE_ACCOUNT_JSON: encoded },
      logger: silentLogger,
    });

    const result = manager.initialize();

    expect(result.available).toBe(true);
    expect(result.reason).toBe("initialized");
    expect(result.credentialSource).toBe("service_account_json");
  });

  it("initializes reliably from split FIREBASE_CLIENT_EMAIL and FIREBASE_PRIVATE_KEY env fields", () => {
    const mock = createMockSdk();
    const manager = createFirebaseAdminManager({
      sdk: mock.sdk,
      config: { projectId: "planning-with-ai-e00fb", firestoreDatabaseId: "(default)" },
      env: {
        FIREBASE_PROJECT_ID: "planning-with-ai-e00fb",
        FIREBASE_CLIENT_EMAIL: VALID_SA_OBJECT.client_email,
        FIREBASE_PRIVATE_KEY: "mock-key-a\\nmock-key-b",
      },
      logger: silentLogger,
    });

    const result = manager.initialize();

    expect(result.available).toBe(true);
    expect(result.credentialSource).toBe("service_account_env_fields");
    expect(mock.cert).toHaveBeenCalledWith({
      projectId: "planning-with-ai-e00fb",
      clientEmail: VALID_SA_OBJECT.client_email,
      privateKey: "mock-key-a\nmock-key-b",
    });
  });

  it("initializes from GOOGLE_APPLICATION_CREDENTIALS when the file exists and fails safely if missing", () => {
    const mockExisting = createMockSdk();
    const managerOk = createFirebaseAdminManager({
      sdk: mockExisting.sdk,
      config: { projectId: "planning-with-ai-e00fb", firestoreDatabaseId: "(default)" },
      env: { GOOGLE_APPLICATION_CREDENTIALS: "/tmp/mock-service-account.json" },
      fsExists: () => true,
      logger: silentLogger,
    });
    const okRes = managerOk.initialize();
    expect(okRes.available).toBe(true);
    expect(okRes.credentialSource).toBe("google_application_credentials_file");
    expect(mockExisting.applicationDefault).toHaveBeenCalledTimes(1);

    const mockMissing = createMockSdk();
    const managerMissing = createFirebaseAdminManager({
      sdk: mockMissing.sdk,
      config: { projectId: "planning-with-ai-e00fb", firestoreDatabaseId: "(default)" },
      env: { GOOGLE_APPLICATION_CREDENTIALS: "/tmp/does-not-exist.json" },
      fsExists: () => false,
      logger: silentLogger,
    });
    const missingRes = managerMissing.initialize();
    expect(missingRes.available).toBe(false);
    expect(missingRes.reason).toBe("missing_credentials_file");
    expect(mockMissing.initializeApp).not.toHaveBeenCalled();
  });

  it("prevents duplicate initialization across repeated calls", () => {
    const mock = createMockSdk();
    const manager = createFirebaseAdminManager({
      sdk: mock.sdk,
      config: { projectId: "planning-with-ai-e00fb", firestoreDatabaseId: "(default)" },
      env: { FIREBASE_SERVICE_ACCOUNT_KEY: JSON.stringify(VALID_SA_OBJECT) },
      logger: silentLogger,
    });

    const first = manager.initialize();
    const second = manager.initialize();
    const db1 = manager.getDb();
    const db2 = manager.requireDb();

    expect(first).toBe(second);
    expect(db1).toBe(db2);
    expect(mock.initializeApp).toHaveBeenCalledTimes(1);
  });

  it("reuses an existing initialized app targeting the same project without re-initializing", () => {
    const preInitializedApp = {
      name: "[DEFAULT]",
      options: { projectId: "planning-with-ai-e00fb" },
    };
    const mock = createMockSdk([preInitializedApp]);
    const manager = createFirebaseAdminManager({
      sdk: mock.sdk,
      config: { projectId: "planning-with-ai-e00fb", firestoreDatabaseId: "(default)" },
      env: {}, // even without env creds, reuses already initialized SDK app
      logger: silentLogger,
    });

    const result = manager.initialize();

    expect(result.available).toBe(true);
    expect(result.reason).toBe("reused_existing_app");
    expect(result.credentialSource).toBe("existing_app");
    expect(result.app).toBe(preInitializedApp);
    expect(mock.initializeApp).not.toHaveBeenCalled();
  });

  it("passes non-default firestoreDatabaseId to getFirestore when configured", () => {
    const mock = createMockSdk();
    const manager = createFirebaseAdminManager({
      sdk: mock.sdk,
      config: { projectId: "planning-with-ai-e00fb", firestoreDatabaseId: "staging-db" },
      env: { FIREBASE_SERVICE_ACCOUNT_KEY: JSON.stringify(VALID_SA_OBJECT) },
      logger: silentLogger,
    });

    const result = manager.initialize();
    expect(result.available).toBe(true);
    expect(result.databaseId).toBe("staging-db");
    expect(mock.getFirestore).toHaveBeenCalledWith(result.app, "staging-db");
  });

  it("rejects project_id mismatches in service account JSON, env override, or existing [DEFAULT] app", () => {
    const mockMismatchSa = createMockSdk();
    const saManager = createFirebaseAdminManager({
      sdk: mockMismatchSa.sdk,
      config: { projectId: "planning-with-ai-e00fb", firestoreDatabaseId: "(default)" },
      env: {
        FIREBASE_SERVICE_ACCOUNT_KEY: JSON.stringify({
          ...VALID_SA_OBJECT,
          project_id: "wrong-project-999",
        }),
      },
      logger: silentLogger,
    });
    const saRes = saManager.initialize();
    expect(saRes.available).toBe(false);
    expect(saRes.reason).toBe("project_mismatch");
    expect(mockMismatchSa.initializeApp).not.toHaveBeenCalled();

    const mockMismatchEnv = createMockSdk();
    const envManager = createFirebaseAdminManager({
      sdk: mockMismatchEnv.sdk,
      config: { projectId: "planning-with-ai-e00fb", firestoreDatabaseId: "(default)" },
      env: {
        FIREBASE_PROJECT_ID: "other-project-123",
        FIREBASE_SERVICE_ACCOUNT_KEY: JSON.stringify(VALID_SA_OBJECT),
      },
      logger: silentLogger,
    });
    expect(envManager.initialize().reason).toBe("project_mismatch");
    expect(mockMismatchEnv.initializeApp).not.toHaveBeenCalled();

    const wrongExistingApp = { name: "[DEFAULT]", options: { projectId: "stale-other-project" } };
    const mockWrongExisting = createMockSdk([wrongExistingApp]);
    const existingManager = createFirebaseAdminManager({
      sdk: mockWrongExisting.sdk,
      config: { projectId: "planning-with-ai-e00fb", firestoreDatabaseId: "(default)" },
      env: { FIREBASE_SERVICE_ACCOUNT_KEY: JSON.stringify(VALID_SA_OBJECT) },
      logger: silentLogger,
    });
    expect(existingManager.initialize().reason).toBe("project_mismatch");
    expect(mockWrongExisting.initializeApp).not.toHaveBeenCalled();
  });

  it("rejects missing or placeholder project configuration safely", () => {
    const mock = createMockSdk();
    const manager = createFirebaseAdminManager({
      sdk: mock.sdk,
      config: { projectId: "remixed-project-id", firestoreDatabaseId: "(default)" },
      env: { FIREBASE_SERVICE_ACCOUNT_KEY: JSON.stringify(VALID_SA_OBJECT) },
      logger: silentLogger,
    });

    const result = manager.initialize();
    expect(result.available).toBe(false);
    expect(result.reason).toBe("unconfigured_project");
    expect(mock.initializeApp).not.toHaveBeenCalled();
  });

  it("fails safely on missing or malformed credentials and throws typed 503 AdminUnavailableError on requireDb/requireAuth", () => {
    const mockMissing = createMockSdk();
    const missingManager = createFirebaseAdminManager({
      sdk: mockMissing.sdk,
      config: { projectId: "planning-with-ai-e00fb", firestoreDatabaseId: "(default)" },
      env: {},
      logger: silentLogger,
    });

    const missingResult = missingManager.initialize();
    expect(missingResult.available).toBe(false);
    expect(missingResult.reason).toBe("missing_credentials");
    expect(missingManager.getDb()).toBeNull();
    expect(missingManager.getAuth()).toBeNull();

    let caughtDbErr: unknown;
    try {
      missingManager.requireDb();
    } catch (err) {
      caughtDbErr = err;
    }
    expect(caughtDbErr).toBeInstanceOf(AdminUnavailableError);
    expect(isAdminUnavailableError(caughtDbErr)).toBe(true);
    expect((caughtDbErr as AdminUnavailableError).statusCode).toBe(503);
    expect((caughtDbErr as AdminUnavailableError).code).toBe("ADMIN_SDK_UNAVAILABLE");

    expect(() => missingManager.requireAuth()).toThrowError(AdminUnavailableError);

    const mockMalformed = createMockSdk();
    const malformedManager = createFirebaseAdminManager({
      sdk: mockMalformed.sdk,
      config: { projectId: "planning-with-ai-e00fb", firestoreDatabaseId: "(default)" },
      env: { FIREBASE_SERVICE_ACCOUNT_KEY: "{not-valid-json" },
      logger: silentLogger,
    });
    const malformedResult = malformedManager.initialize();
    expect(malformedResult.available).toBe(false);
    expect(malformedResult.reason).toBe("invalid_credentials");
  });

  it("handles quoted/multiline service account JSON and falls back to valid split fields when JSON is malformed", () => {
    const mockQuoted = createMockSdk();
    const quotedJson = `'${JSON.stringify(VALID_SA_OBJECT)}'`;
    const quotedManager = createFirebaseAdminManager({
      sdk: mockQuoted.sdk,
      config: { projectId: "planning-with-ai-e00fb", firestoreDatabaseId: "(default)" },
      env: { FIREBASE_SERVICE_ACCOUNT_KEY: quotedJson },
      logger: silentLogger,
    });
    const quotedResult = quotedManager.initialize();
    expect(quotedResult.available).toBe(true);
    expect(quotedResult.credentialSource).toBe("service_account_json");

    const mockMultiline = createMockSdk();
    const multilineRawJson = JSON.stringify(VALID_SA_OBJECT).replace(/\\n/g, "\n");
    const multilineManager = createFirebaseAdminManager({
      sdk: mockMultiline.sdk,
      config: { projectId: "planning-with-ai-e00fb", firestoreDatabaseId: "(default)" },
      env: { FIREBASE_SERVICE_ACCOUNT_KEY: multilineRawJson },
      logger: silentLogger,
    });
    const multilineResult = multilineManager.initialize();
    expect(multilineResult.available).toBe(true);
    expect(multilineResult.credentialSource).toBe("service_account_json");

    const mockFallback = createMockSdk();
    const fallbackManager = createFirebaseAdminManager({
      sdk: mockFallback.sdk,
      config: { projectId: "planning-with-ai-e00fb", firestoreDatabaseId: "(default)" },
      env: {
        FIREBASE_SERVICE_ACCOUNT_KEY: "{not-valid-json",
        FIREBASE_CLIENT_EMAIL: VALID_SA_OBJECT.client_email,
        FIREBASE_PRIVATE_KEY: `"${VALID_SA_OBJECT.private_key}"`,
      },
      logger: silentLogger,
    });
    const fallbackResult = fallbackManager.initialize();
    expect(fallbackResult.available).toBe(true);
    expect(fallbackResult.credentialSource).toBe("service_account_env_fields");
    expect(mockFallback.cert).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: "planning-with-ai-e00fb",
        clientEmail: VALID_SA_OBJECT.client_email,
        privateKey: VALID_SA_OBJECT.private_key.replace(/\\n/g, "\n"),
      })
    );

    const mockMismatch = createMockSdk();
    const mismatchManager = createFirebaseAdminManager({
      sdk: mockMismatch.sdk,
      config: { projectId: "planning-with-ai-e00fb", firestoreDatabaseId: "(default)" },
      env: {
        FIREBASE_SERVICE_ACCOUNT_KEY: JSON.stringify({
          ...VALID_SA_OBJECT,
          project_id: "wrong-project-id",
        }),
        FIREBASE_CLIENT_EMAIL: VALID_SA_OBJECT.client_email,
        FIREBASE_PRIVATE_KEY: VALID_SA_OBJECT.private_key,
      },
      logger: silentLogger,
    });
    const mismatchResult = mismatchManager.initialize();
    expect(mismatchResult.available).toBe(false);
    expect(mismatchResult.reason).toBe("project_mismatch");
  });

  it("extracts Bearer tokens cleanly from Authorization headers", () => {
    expect(extractBearerToken({ headers: { authorization: "Bearer token-123" } })).toBe("token-123");
    expect(extractBearerToken({ headers: { Authorization: "bearer   token-xyz  " } })).toBe("token-xyz");
    expect(extractBearerToken({ headers: { authorization: "Basic abc" } })).toBeNull();
    expect(extractBearerToken({ headers: { authorization: "Bearer   " } })).toBeNull();
    expect(extractBearerToken({ headers: {} })).toBeNull();
  });

  it("verifies Firebase ID tokens via isolated verifier app without exposing privileged Admin DB access when credentials are missing", async () => {
    const mock = createMockSdk();
    const manager = createFirebaseAdminManager({
      sdk: mock.sdk,
      config: { projectId: "planning-with-ai-e00fb", firestoreDatabaseId: "(default)" },
      env: {},
      logger: silentLogger,
    });

    const caller = await manager.verifyIdToken("jwt-id-token-1");
    expect(caller).toEqual(
      expect.objectContaining({
        uid: "decoded-jwt-id-token-1",
        email: "scholar@example.com",
        emailVerified: true,
        role: "student",
      })
    );
    expect(mock.initializeApp).toHaveBeenCalledWith(
      { projectId: "planning-with-ai-e00fb" },
      ID_TOKEN_VERIFIER_APP_NAME
    );

    // Repeating verifyIdToken reuses the verifier app rather than calling initializeApp again
    await manager.verifyIdToken("jwt-id-token-2");
    expect(mock.initializeApp).toHaveBeenCalledTimes(1);

    // Crucially, Admin DB / full Admin Auth remain unavailable (fail closed 503) even after verifier app creation
    expect(manager.isAvailable()).toBe(false);
    expect(manager.initialize(true).available).toBe(false);
    expect(() => manager.requireDb()).toThrowError(AdminUnavailableError);
    expect(() => manager.requireAuth()).toThrowError(AdminUnavailableError);
  });

  it("reuses existing [DEFAULT] Admin Auth for verifyIdToken when Admin SDK credentials are configured", async () => {
    const mock = createMockSdk();
    const manager = createFirebaseAdminManager({
      sdk: mock.sdk,
      config: { projectId: "planning-with-ai-e00fb", firestoreDatabaseId: "(default)" },
      env: { FIREBASE_SERVICE_ACCOUNT_KEY: JSON.stringify(VALID_SA_OBJECT) },
      logger: silentLogger,
    });

    const caller = await manager.verifyIdToken("admin-jwt");
    expect(caller.uid).toBe("decoded-admin-jwt");
    expect(mock.initializeApp).toHaveBeenCalledTimes(1);
    expect(mock.apps.some((a) => a.name === ID_TOKEN_VERIFIER_APP_NAME)).toBe(false);
  });

  it("throws 401 InvalidIdTokenError on missing, rejected, or uid-less ID tokens", async () => {
    const mock = createMockSdk();
    mock.verifyIdToken.mockImplementation(async (token: string) => {
      if (token === "no-uid") return { email: "nouid@example.com" } as any;
      throw new Error("Signature check failed");
    });

    const manager = createFirebaseAdminManager({
      sdk: mock.sdk,
      config: { projectId: "planning-with-ai-e00fb", firestoreDatabaseId: "(default)" },
      env: {},
      logger: silentLogger,
    });

    await expect(manager.verifyIdToken("   ")).rejects.toThrowError(InvalidIdTokenError);

    let rejectedErr: unknown;
    try {
      await manager.verifyIdToken("tampered-token");
    } catch (err) {
      rejectedErr = err;
    }
    expect(isInvalidIdTokenError(rejectedErr)).toBe(true);
    expect((rejectedErr as InvalidIdTokenError).statusCode).toBe(401);

    await expect(manager.verifyIdToken("no-uid")).rejects.toThrowError(InvalidIdTokenError);
  });

  it("does not expose sensitive credential fields in getStatus()", () => {
    const mock = createMockSdk();
    const manager = createFirebaseAdminManager({
      sdk: mock.sdk,
      config: { projectId: "planning-with-ai-e00fb", firestoreDatabaseId: "(default)" },
      env: { FIREBASE_SERVICE_ACCOUNT_KEY: JSON.stringify(VALID_SA_OBJECT) },
      logger: silentLogger,
    });

    const status = manager.getStatus();
    const serialized = JSON.stringify(status);
    expect(status.available).toBe(true);
    expect(serialized).not.toContain("mock-private-key");
    expect(serialized).not.toContain(VALID_SA_OBJECT.client_email);
  });

  it("never imports firebase-admin or backend Admin modules inside frontend src/", () => {
    const srcDir = path.resolve(process.cwd(), "src");
    const collectedFiles: string[] = [];

    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const fullPath = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          walk(fullPath);
        } else if (/\.(ts|tsx|js|jsx|mjs|cjs)$/.test(entry.name)) {
          collectedFiles.push(fullPath);
        }
      }
    };

    walk(srcDir);
    expect(collectedFiles.length).toBeGreaterThan(0);

    for (const filePath of collectedFiles) {
      const content = fs.readFileSync(filePath, "utf-8");
      expect(content).not.toMatch(/from\s+["']firebase-admin/);
      expect(content).not.toMatch(/require\(["']firebase-admin/);
      expect(content).not.toMatch(/firebaseAdmin/);
    }
  });
});
