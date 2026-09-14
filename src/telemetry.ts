import {
  metrics,
  trace,
  SpanStatusCode,
  type Attributes,
  type Counter,
  type Histogram,
  type Span,
} from "@opentelemetry/api";
import { resourceFromAttributes } from "@opentelemetry/resources";
import { BatchSpanProcessor, NodeTracerProvider } from "@opentelemetry/sdk-trace-node";
import { MeterProvider, PeriodicExportingMetricReader } from "@opentelemetry/sdk-metrics";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http";
import { OTLPMetricExporter } from "@opentelemetry/exporter-metrics-otlp-http";
import { ATTR_SERVICE_NAME } from "@opentelemetry/semantic-conventions";

export interface TelemetryConfig {
  endpoint: string;
  headers: Record<string, string>;
  serviceName: string;
  environment?: string;
}

export interface SpanHandle {
  set(attributes: Attributes): void;
}

const INSTRUMENTATION = "qm";
const PREFIX = "qm/";

let tracerProvider: NodeTracerProvider | undefined;
let meterProvider: MeterProvider | undefined;
const counters = new Map<string, Counter>();
const histograms = new Map<string, Histogram>();

const prefixed = (name: string): string => PREFIX + name;

function prefixKeys(attributes: Attributes): Attributes {
  const out: Attributes = {};
  for (const [key, value] of Object.entries(attributes)) out[prefixed(key)] = value;
  return out;
}

export function initTelemetry(config: TelemetryConfig | undefined): void {
  if (!config || tracerProvider) return;
  const resource = resourceFromAttributes({
    [ATTR_SERVICE_NAME]: config.serviceName,
    ...(config.environment ? { "deployment.environment": config.environment } : {}),
  });
  const base = config.endpoint.replace(/\/+$/, "");
  tracerProvider = new NodeTracerProvider({
    resource,
    spanProcessors: [
      new BatchSpanProcessor(new OTLPTraceExporter({ url: `${base}/v1/traces`, headers: config.headers })),
    ],
  });
  tracerProvider.register();
  meterProvider = new MeterProvider({
    resource,
    readers: [
      new PeriodicExportingMetricReader({
        exporter: new OTLPMetricExporter({ url: `${base}/v1/metrics`, headers: config.headers }),
      }),
    ],
  });
  metrics.setGlobalMeterProvider(meterProvider);
}

export async function shutdownTelemetry(): Promise<void> {
  const t = tracerProvider;
  const m = meterProvider;
  tracerProvider = undefined;
  meterProvider = undefined;
  await Promise.all([t?.shutdown(), m?.shutdown()]);
}

function fail(span: Span, err: unknown): void {
  span.recordException(err as Error);
  span.setStatus({ code: SpanStatusCode.ERROR, ...(err instanceof Error ? { message: err.message } : {}) });
}

function isThenable(value: unknown): value is PromiseLike<unknown> {
  return !!value && typeof (value as { then?: unknown }).then === "function";
}

export function withSpan<T>(name: string, attributes: Attributes, fn: (span: SpanHandle) => T): T {
  const tracer = trace.getTracer(INSTRUMENTATION);
  return tracer.startActiveSpan(prefixed(name), { attributes: prefixKeys(attributes) }, (span): T => {
    const handle: SpanHandle = { set: (attrs) => void span.setAttributes(prefixKeys(attrs)) };
    let out: T;
    try {
      out = fn(handle);
    } catch (err) {
      fail(span, err);
      span.end();
      throw err;
    }
    if (!isThenable(out)) {
      span.end();
      return out;
    }
    return Promise.resolve(out).then(
      (value) => {
        span.end();
        return value;
      },
      (err: unknown) => {
        fail(span, err);
        span.end();
        throw err;
      },
    ) as T;
  });
}

export function counter(name: string): Counter {
  const key = prefixed(name);
  let instrument = counters.get(key);
  if (!instrument) {
    const created = metrics.getMeter(INSTRUMENTATION).createCounter(key);
    instrument = {
      add: (value, attributes, context) => created.add(value, attributes && prefixKeys(attributes), context),
    };
    counters.set(key, instrument);
  }
  return instrument;
}

export function histogram(name: string): Histogram {
  const key = prefixed(name);
  let instrument = histograms.get(key);
  if (!instrument) {
    const created = metrics.getMeter(INSTRUMENTATION).createHistogram(key);
    instrument = {
      record: (value, attributes, context) => created.record(value, attributes && prefixKeys(attributes), context),
    };
    histograms.set(key, instrument);
  }
  return instrument;
}
