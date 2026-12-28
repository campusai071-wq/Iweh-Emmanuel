// @vitest-environment node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { build as viteBuild } from "vite";
import { describe, it, expect } from "vitest";

const PRIVATE_SERVER_ENV_NAMES = [
  "GEMINI_API_KEY",
  "GROQ_API_KEY",
  "OPENROUTER_API_KEY",
  "NVIDIA_API_KEY",
  "MISTRAL_API_KEY",
  "COHERE_API_KEY",
  "TAVILY_API_KEY",
  "SERPER_API_KEY",
  "FIRECRAWL_API_KEY",
  "RESEND_API_KEY",
  "ALOC_API_KEY",
  "FLUTTERWAVE_SECRET_KEY",
  "FLUTTERWAVE_WEBHOOK_SECRET",
  "FIREBASE_PRIVATE_KEY",
  "FIREBASE_SERVICE_ACCOUNT_KEY",
  "FIREBASE_SERVICE_ACCOUNT_JSON",
  "R2_ACCOUNT_ID",
  "R2_ENDPOINT",
  "R2_BUCKET",
  "R2_ACCESS_KEY_ID",
  "R2_SECRET_ACCESS_KEY",
];

const FORBIDDEN_VITE_PRIVATE_ENV_NAMES = [
  "VITE_GEMINI_API_KEY",
  "VITE_GROQ_API_KEY",
  "VITE_OPENROUTER_API_KEY",
  "VITE_NVIDIA_API_KEY",
  "VITE_MISTRAL_API_KEY",
  "VITE_COHERE_API_KEY",
  "VITE_TAVILY_API_KEY",
  "VITE_SERPER_API_KEY",
  "VITE_FIRECRAWL_API_KEY",
  "VITE_RESEND_API_KEY",
  "VITE_ALOC_API_KEY",
  "VITE_FLUTTERWAVE_SECRET_KEY",
  "VITE_FLUTTERWAVE_WEBHOOK_SECRET",
  "VITE_R2_ACCOUNT_ID",
  "VITE_R2_ENDPOINT",
  "VITE_R2_BUCKET",
  "VITE_R2_ACCESS_KEY_ID",
  "VITE_R2_SECRET_ACCESS_KEY",
];

function collectFilesRecursive(dir: string, exts: Set<string>): string[] {
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectFilesRecursive(fullPath, exts));
    } else if (entry.isFile() && exts.has(path.extname(entry.name))) {
      results.push(fullPath);
    }
  }
  return results;
}

describe("Browser Bundle & Client Secret Isolation", () => {
  it("never defines private server credentials in vite.config.ts or reads private secrets in src/", () => {
    const rootDir = process.cwd();
    const viteConfigText = fs.readFileSync(path.join(rootDir, "vite.config.ts"), "utf8");

    for (const secretName of [...PRIVATE_SERVER_ENV_NAMES, ...FORBIDDEN_VITE_PRIVATE_ENV_NAMES]) {
      expect(
        viteConfigText.includes(secretName),
        `vite.config.ts must not reference ${secretName}`
      ).toBe(false);
    }

    const srcFiles = collectFilesRecursive(path.join(rootDir, "src"), new Set([".ts", ".tsx", ".js", ".jsx"]));
    expect(srcFiles.length).toBeGreaterThan(0);

    for (const filePath of srcFiles) {
      const content = fs.readFileSync(filePath, "utf8");

      // Only localStorage.removeItem('campusai_resend_api_key') cleanup is allowed; never read or write it
      expect(
        /localStorage\.(getItem|setItem)\(\s*['"]campusai_resend_api_key['"]/.test(content),
        `${filePath} must not store or read Resend keys in localStorage`
      ).toBe(false);

      for (const viteSecret of FORBIDDEN_VITE_PRIVATE_ENV_NAMES) {
        expect(
          content.includes(viteSecret),
          `${filePath} must not reference private VITE_ credential ${viteSecret}`
        ).toBe(false);
      }

      for (const serverSecret of PRIVATE_SERVER_ENV_NAMES) {
        expect(
          content.includes(`process.env.${serverSecret}`) || content.includes(`import.meta.env.${serverSecret}`),
          `${filePath} must not read ${serverSecret} from client env`
        ).toBe(false);
      }
    }
  });

  it(
    "excludes private env canary secrets and VITE_-prefixed private keys from the built browser bundle",
    async () => {
      const rootDir = process.cwd();
      const tempOutDir = fs.mkdtempSync(path.join(os.tmpdir(), "campusai-bundle-check-"));

      const canaryMap: Record<string, string> = {
        GEMINI_API_KEY: "CANARY_SECRET_GEMINI_99118822",
        VITE_GEMINI_API_KEY: "CANARY_SECRET_VITE_GEMINI_99118822",
        RESEND_API_KEY: "CANARY_SECRET_RESEND_99118822",
        VITE_RESEND_API_KEY: "CANARY_SECRET_VITE_RESEND_99118822",
        FIRECRAWL_API_KEY: "CANARY_SECRET_FIRECRAWL_99118822",
        VITE_FIRECRAWL_API_KEY: "CANARY_SECRET_VITE_FIRECRAWL_99118822",
        ALOC_API_KEY: "CANARY_SECRET_ALOC_99118822",
        VITE_ALOC_API_KEY: "CANARY_SECRET_VITE_ALOC_99118822",
        FLUTTERWAVE_SECRET_KEY: "CANARY_SECRET_FLW_SECRET_99118822",
        VITE_FLUTTERWAVE_SECRET_KEY: "CANARY_SECRET_VITE_FLW_SECRET_99118822",
        GROQ_API_KEY: "CANARY_SECRET_GROQ_99118822",
        TAVILY_API_KEY: "CANARY_SECRET_TAVILY_99118822",
        SERPER_API_KEY: "CANARY_SECRET_SERPER_99118822",
        FIREBASE_PRIVATE_KEY: "CANARY_SECRET_FIREBASE_PRIV_99118822",
        R2_ACCESS_KEY_ID: "CANARY_SECRET_R2_ACCESS_99118822",
        R2_SECRET_ACCESS_KEY: "CANARY_SECRET_R2_SECRET_99118822",
        VITE_R2_ACCESS_KEY_ID: "CANARY_SECRET_VITE_R2_ACCESS_99118822",
        VITE_R2_SECRET_ACCESS_KEY: "CANARY_SECRET_VITE_R2_SECRET_99118822",
      };

      const previousEnv: Record<string, string | undefined> = {};
      for (const [k, v] of Object.entries(canaryMap)) {
        previousEnv[k] = process.env[k];
        process.env[k] = v;
      }

      try {
        await viteBuild({
          configFile: path.join(rootDir, "vite.config.ts"),
          logLevel: "silent",
          build: {
            outDir: tempOutDir,
            emptyOutDir: true,
          },
        });

        const builtFiles = collectFilesRecursive(
          tempOutDir,
          new Set([".js", ".mjs", ".html", ".css", ".json"])
        );
        expect(builtFiles.length).toBeGreaterThan(0);

        for (const builtFile of builtFiles) {
          const bundleContent = fs.readFileSync(builtFile, "utf8");
          for (const [envName, canaryValue] of Object.entries(canaryMap)) {
            expect(
              bundleContent.includes(canaryValue),
              `Built client asset ${path.basename(builtFile)} leaked canary value for ${envName}`
            ).toBe(false);
          }
          for (const viteSecret of FORBIDDEN_VITE_PRIVATE_ENV_NAMES) {
            expect(
              bundleContent.includes(viteSecret),
              `Built client asset ${path.basename(builtFile)} leaked env identifier ${viteSecret}`
            ).toBe(false);
          }
        }
      } finally {
        for (const [k, prev] of Object.entries(previousEnv)) {
          if (prev === undefined) delete process.env[k];
          else process.env[k] = prev;
        }
        fs.rmSync(tempOutDir, { recursive: true, force: true });
      }
    },
    60000
  );
});
