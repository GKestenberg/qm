import { trace } from "@opentelemetry/api";
import {
  InMemorySpanExporter,
  NodeTracerProvider,
  SimpleSpanProcessor,
  type ReadableSpan,
} from "@opentelemetry/sdk-trace-node";

export interface RecordingTelemetry {
  spans(): ReadableSpan[];
  named(name: string): ReadableSpan[];
  reset(): void;
  shutdown(): Promise<void>;
}

export function installRecordingTelemetry(): RecordingTelemetry {
  trace.disable();
  const exporter = new InMemorySpanExporter();
  const provider = new NodeTracerProvider({ spanProcessors: [new SimpleSpanProcessor(exporter)] });
  provider.register();
  return {
    spans: () => exporter.getFinishedSpans(),
    named: (name) => exporter.getFinishedSpans().filter((s) => s.name === name),
    reset: () => exporter.reset(),
    shutdown: async () => {
      trace.disable();
      await provider.shutdown();
    },
  };
}
