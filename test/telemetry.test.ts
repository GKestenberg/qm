import { test, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { SpanStatusCode, trace } from "@opentelemetry/api";
import { counter, histogram, initTelemetry, shutdownTelemetry, withSpan } from "../src/telemetry.ts";
import { installRecordingTelemetry, type RecordingTelemetry } from "./support/recording-telemetry.ts";

let recording: RecordingTelemetry;

beforeEach(() => {
  recording?.shutdown();
  recording = installRecordingTelemetry();
});
after(() => recording?.shutdown());

test("withSpan ends the span, prefixes the name and every attribute key with qm/, and returns the callback value", () => {
  const result = withSpan("deploy", { "deployment.name": "web" }, (span) => {
    span.set({ result: "ok" });
    return 42;
  });
  assert.equal(result, 42);
  const [span] = recording.spans();
  assert.ok(span);
  assert.equal(span.name, "qm/deploy");
  assert.equal(span.attributes["qm/deployment.name"], "web");
  assert.equal(span.attributes["qm/result"], "ok");
  assert.equal(span.ended, true);
});

test("withSpan nests child spans under the active parent across awaits", async () => {
  await withSpan("parent", {}, async () => {
    await Promise.resolve();
    await withSpan("child", {}, async () => {});
  });
  const [parent] = recording.named("qm/parent");
  const [child] = recording.named("qm/child");
  assert.ok(parent && child);
  assert.equal(child.parentSpanContext?.spanId, parent.spanContext().spanId);
});

test("withSpan marks the span errored and rethrows for both sync throws and rejections", async () => {
  await assert.rejects(
    withSpan("boom", {}, async () => {
      throw new Error("nope");
    }),
    /nope/,
  );
  assert.throws(
    () =>
      withSpan("bang", {}, () => {
        throw new Error("sync");
      }),
    /sync/,
  );
  for (const name of ["qm/boom", "qm/bang"]) {
    const [span] = recording.named(name);
    assert.ok(span);
    assert.equal(span.status.code, SpanStatusCode.ERROR);
    assert.equal(span.ended, true);
  }
});

test("counters and histograms are memoized per name and never throw without a meter provider", () => {
  const a = counter("hits");
  assert.equal(counter("hits"), a);
  assert.notEqual(counter("misses"), a);
  assert.doesNotThrow(() => a.add(1, { outcome: "ok" }));
  assert.doesNotThrow(() => histogram("latency").record(12));
});

test("initTelemetry with no config leaves tracing disabled and shutdown is a no-op", async () => {
  await recording.shutdown();
  initTelemetry(undefined);
  assert.equal(
    withSpan("noop", {}, () => trace.getActiveSpan()?.isRecording() ?? false),
    false,
  );
  await assert.doesNotReject(shutdownTelemetry());
});
