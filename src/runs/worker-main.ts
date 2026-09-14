import { loadConfig } from "../config.ts";
import { buildApp, stopWithBackstop } from "../wiring.ts";
import { migrateRegisteredPgSchemas } from "../persistence/pg-pool.ts";
import { initTelemetry, shutdownTelemetry } from "../telemetry.ts";
import { swallowAs } from "../util/errors.ts";

const config = loadConfig();
initTelemetry(config.telemetry);
const built = buildApp(config);
await migrateRegisteredPgSchemas(config.databaseUrl);
await built.sandboxResources.initialize();
await built.config.hydrate?.();
await built.identity.hydrate();
const { runtime } = built;
runtime.start();
console.log(`[qm:worker] draining runs (org=${config.orgId}, runStore=${config.runStore}, workers=${config.workers})`);

let shuttingDown = false;
function shutdown(signal: string): void {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[qm:worker] ${signal} received, stopping`);
  stopWithBackstop(runtime, config.shutdownDrainMs, "qm:worker");
  void shutdownTelemetry().catch(swallowAs("telemetry: shutdown", undefined));
}
process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
