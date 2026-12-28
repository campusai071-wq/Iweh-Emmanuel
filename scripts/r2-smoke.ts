import dotenv from "dotenv";
import { R2ConfigurationError, runR2SmokeTest } from "../api/r2";

dotenv.config();

async function main() {
  try {
    const report = await runR2SmokeTest();
    console.log(JSON.stringify(report, null, 2));
    if (!report.success) {
      process.exitCode = 1;
    }
  } catch (err: any) {
    if (err instanceof R2ConfigurationError) {
      console.error(
        JSON.stringify(
          {
            success: false,
            code: err.code,
            error: err.message,
            missingEnvVars: err.missingEnvVars,
          },
          null,
          2
        )
      );
      process.exitCode = 2;
      return;
    }
    console.error("[R2 Smoke Error]:", err?.message || err);
    process.exitCode = 1;
  }
}

main();
