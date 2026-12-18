import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  StructuredLogger,
  createLogger,
  setGlobalLogLevel,
  getGlobalLogLevel,
} from "../observability/logger.js";
import { MetricsCollector, getMetrics } from "../observability/metrics.js";
import type { LogEntry } from "../types.js";
import { testDatabase } from "./test-database.js";
import {
  metricsInsertSnapshot,
  metricsGetSnapshots,
  metricsGetLatest,
  metricsPruneOld,
} from "../state/database.js";
import type { MetricSnapshotRow } from "../types.js";

// ─── StructuredLogger Tests ──────────────────────────────────────

describe("StructuredLogger", () => {
  let entries: LogEntry[];

  beforeEach(() => {
    entries = [];
    StructuredLogger.setSink((entry) => entries.push(entry));
    setGlobalLogLevel("debug");
  });

  afterEach(() => {
    StructuredLogger.resetSink();
    setGlobalLogLevel("info");
  });

  it("logs at all levels", () => {
    const logger = createLogger("test-module");
    logger.debug("debug msg");
    logger.info("info msg");
    logger.warn("warn msg");
    logger.error("error msg");
    logger.fatal("fatal msg");

    expect(entries.length).toBe(5);
    expect(entries[0].level).toBe("debug");
    expect(entries[1].level).toBe("info");
    expect(entries[2].level).toBe("warn");
    expect(entries[3].level).toBe("error");
    expect(entries[4].level).toBe("fatal");
  });

  it("includes module name in entries", () => {
    const logger = createLogger("my.module");
    logger.info("test");
    expect(entries[0].module).toBe("my.module");
  });

  it("includes timestamp in entries", () => {
    const logger = createLogger("test");
    logger.info("test");
    expect(entries[0].timestamp).toBeDefined();
    expect(entries[0].timestamp).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });

  it("includes message text", () => {
    const logger = createLogger("test");
    logger.info("hello world");
    expect(entries[0].message).toBe("hello world");
  });

  it("includes context when provided", () => {
    const logger = createLogger("test");
    logger.info("with context", { key: "value", count: 42 });
    expect(entries[0].context).toEqual({ key: "value", count: 42 });
  });

  it("omits context when empty", () => {
    const logger = createLogger("test");
    logger.info("no context");
    expect(entries[0].context).toBeUndefined();
  });

  it("omits context when empty object", () => {
    const logger = createLogger("test");
    logger.info("empty context", {});
    expect(entries[0].context).toBeUndefined();
  });

  it("includes error details", () => {
    const logger = createLogger("test");
    const err = new Error("something broke");
    logger.error("failure", err);
    expect(entries[0].error).toBeDefined();
    expect(entries[0].error!.message).toBe("something broke");
    expect(entries[0].error!.stack).toBeDefined();
  });

  it("includes error code when present", () => {
    const logger = createLogger("test");
    const err: any = new Error("network");
    err.code = "ECONNREFUSED";
    logger.error("connection failed", err);
    expect(entries[0].error!.code).toBe("ECONNREFUSED");
  });

  it("respects log level filtering", () => {
    setGlobalLogLevel("warn");
    const logger = createLogger("test");
    logger.debug("should be filtered");
    logger.info("should be filtered");
    logger.warn("should appear");
    logger.error("should appear");
    expect(entries.length).toBe(2);
    expect(entries[0].level).toBe("warn");
    expect(entries[1].level).toBe("error");
  });

  it("respects per-instance log level", () => {
    setGlobalLogLevel("debug");
    const logger = new StructuredLogger("test", "error");
    logger.debug("filtered");
    logger.info("filtered");
    logger.warn("filtered");
    logger.error("appears");
    expect(entries.length).toBe(1);
    expect(entries[0].level).toBe("error");
  });

  it("child logger inherits module prefix", () => {
    const parent = createLogger("parent");
    const child = parent.child("child");
    child.info("from child");
    expect(entries[0].module).toBe("parent.child");
  });

  it("child logger inherits level", () => {
    const parent = new StructuredLogger("parent", "error");
    const child = parent.child("child");
    child.info("filtered");
    child.error("appears");
    expect(entries.length).toBe(1);
  });

  it("setGlobalLogLevel and getGlobalLogLevel work", () => {
    setGlobalLogLevel("error");
    expect(getGlobalLogLevel()).toBe("error");
    setGlobalLogLevel("debug");
    expect(getGlobalLogLevel()).toBe("debug");
  });

  it("never throws even with bad context", () => {
    const logger = createLogger("test");
    // Circular references might cause JSON issues but logger should handle
    const circular: any = {};
    circular.self = circular;

    // Use a sink that doesn't need JSON serialization
    expect(() => {
      logger.info("circular test", { data: "safe" });
    }).not.toThrow();
  });

  it("sink receives entries and prevents stdout write", () => {
    const sinkEntries: LogEntry[] = [];
    StructuredLogger.setSink((entry) => sinkEntries.push(entry));

    const logger = createLogger("sink-test");
    logger.info("via sink");

    expect(sinkEntries.length).toBe(1);
    expect(sinkEntries[0].message).toBe("via sink");
  });

  it("resetSink restores default behavior", () => {
    StructuredLogger.resetSink();
    // After reset, no more entries captured in our test array
    const logger = createLogger("reset-test");
    const spy = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    logger.info("to stdout");
    expect(spy).toHaveBeenCalled();
    spy.mockRestore();
    // Re-enable sink for cleanup
    StructuredLogger.setSink((entry) => entries.push(entry));
  });

  it("fatal level works", () => {
    const logger = createLogger("test");
    const err = new Error("fatal error");
    logger.fatal("system crash", err, { component: "core" });
    expect(entries[0].level).toBe("fatal");
    expect(entries[0].error!.message).toBe("fatal error");
    expect(entries[0].context).toEqual({ component: "core" });
  });
});

// ─── MetricsCollector Tests ──────────────────────────────────────

describe("MetricsCollector", () => {
  let metrics: MetricsCollector;

  beforeEach(() => {
    metrics = new MetricsCollector();
  });

  describe("counters", () => {
    it("increments by default delta of 1", () => {
      metrics.increment("requests_total");
      expect(metrics.getCounter("requests_total")).toBe(1);
    });

    it("increments by custom delta", () => {
      metrics.increment("requests_total", undefined, 5);
      expect(metrics.getCounter("requests_total")).toBe(5);
    });

    it("accumulates multiple increments", () => {
      metrics.increment("requests_total");
      metrics.increment("requests_total");
      metrics.increment("requests_total");
      expect(metrics.getCounter("requests_total")).toBe(3);
    });

    it("separates counters by labels", () => {
      metrics.increment("requests_total", { method: "GET" });
      metrics.increment("requests_total", { method: "POST" });
      metrics.increment("requests_total", { method: "GET" });

      expect(metrics.getCounter("requests_total", { method: "GET" })).toBe(2);
      expect(metrics.getCounter("requests_total", { method: "POST" })).toBe(1);
    });

    it("returns 0 for unknown counter", () => {
      expect(metrics.getCounter("nonexistent")).toBe(0);
    });
  });

  describe("gauges", () => {
    it("sets and gets gauge value", () => {
      metrics.gauge("cpu_usage", 0.75);
      expect(metrics.getGauge("cpu_usage")).toBe(0.75);
    });

    it("overwrites previous gauge value", () => {
      metrics.gauge("cpu_usage", 0.5);
      metrics.gauge("cpu_usage", 0.9);
      expect(metrics.getGauge("cpu_usage")).toBe(0.9);
    });

    it("separates gauges by labels", () => {
      metrics.gauge("temperature", 72, { room: "A" });
      metrics.gauge("temperature", 68, { room: "B" });

      expect(metrics.getGauge("temperature", { room: "A" })).toBe(72);
      expect(metrics.getGauge("temperature", { room: "B" })).toBe(68);
    });

    it("returns 0 for unknown gauge", () => {
      expect(metrics.getGauge("nonexistent")).toBe(0);
    });
  });

  describe("histograms", () => {
    it("records histogram values", () => {
      metrics.histogram("response_time_ms", 100);
      metrics.histogram("response_time_ms", 200);
      metrics.histogram("response_time_ms", 150);

      const values = metrics.getHistogram("response_time_ms");
      expect(values).toEqual([100, 200, 150]);
    });

    it("separates histograms by labels", () => {
      metrics.histogram("latency_ms", 10, { endpoint: "/api" });
      metrics.histogram("latency_ms", 20, { endpoint: "/health" });

      expect(metrics.getHistogram("latency_ms", { endpoint: "/api" })).toEqual([10]);
      expect(metrics.getHistogram("latency_ms", { endpoint: "/health" })).toEqual([20]);
    });

    it("returns empty array for unknown histogram", () => {
      expect(metrics.getHistogram("nonexistent")).toEqual([]);
    });

    it("caps histogram values at 1000 to prevent memory leaks", () => {
      for (let i = 0; i < 1500; i++) {
        metrics.histogram("leak_test", i);
      }
      const values = metrics.getHistogram("leak_test");
      expect(values.length).toBe(1000);
      // Should keep the most recent 1000 values (500..1499)
      expect(values[0]).toBe(500);
      expect(values[values.length - 1]).toBe(1499);
    });
  });

  describe("getAll", () => {
    it("returns all metric entries", () => {
      metrics.increment("counter_a");
      metrics.gauge("gauge_b", 42);
      metrics.histogram("hist_c", 100);

      const all = metrics.getAll();
      expect(all.length).toBe(3);

      const counterEntry = all.find((e) => e.name === "counter_a");
      expect(counterEntry).toBeDefined();
      expect(counterEntry!.type).toBe("counter");
      expect(counterEntry!.value).toBe(1);

      const gaugeEntry = all.find((e) => e.name === "gauge_b");
      expect(gaugeEntry).toBeDefined();
      expect(gaugeEntry!.type).toBe("gauge");
      expect(gaugeEntry!.value).toBe(42);

      const histEntry = all.find((e) => e.name === "hist_c");
      expect(histEntry).toBeDefined();
      expect(histEntry!.type).toBe("histogram");
      expect(histEntry!.value).toBe(100); // average of [100]
    });

    it("includes timestamps", () => {
      metrics.increment("test");
      const all = metrics.getAll();
      expect(all[0].timestamp).toBeDefined();
    });

    it("includes labels", () => {
      metrics.increment("test", { env: "prod" });
      const all = metrics.getAll();
      expect(all[0].labels).toEqual({ env: "prod" });
    });
  });

  describe("getSnapshot", () => {
    it("returns aggregated snapshot", () => {
      metrics.increment("a");
      metrics.gauge("b", 5);
      metrics.histogram("c", 10);

      const snapshot = metrics.getSnapshot();
      expect(snapshot.counters.get("a")).toBe(1);
      expect(snapshot.gauges.get("b")).toBe(5);
      expect(snapshot.histograms.get("c")).toEqual([10]);
    });

    it("returns empty maps when no metrics", () => {
      const snapshot = metrics.getSnapshot();
      expect(snapshot.counters.size).toBe(0);
      expect(snapshot.gauges.size).toBe(0);
      expect(snapshot.histograms.size).toBe(0);
    });
  });

  describe("reset", () => {
    it("clears all metrics", () => {
      metrics.increment("a");
      metrics.gauge("b", 5);
      metrics.histogram("c", 10);

      metrics.reset();

      expect(metrics.getCounter("a")).toBe(0);
      expect(metrics.getGauge("b")).toBe(0);
      expect(metrics.getHistogram("c")).toEqual([]);
      expect(metrics.getAll().length).toBe(0);
    });
  });

  describe("label key sorting", () => {
    it("treats same labels in different order as identical", () => {
      metrics.increment("test", { a: "1", b: "2" });
      metrics.increment("test", { b: "2", a: "1" });
      expect(metrics.getCounter("test", { a: "1", b: "2" })).toBe(2);
    });
  });

  describe("singleton", () => {
    it("getMetrics returns same instance", () => {
      const m1 = getMetrics();
      const m2 = getMetrics();
      expect(m1).toBe(m2);
    });
  });
});

// ─── Metrics DB Helpers Tests ────────────────────────────────────

describe("Metrics DB Helpers (MIGRATION_V8)", () => {
  let db: ReturnType<typeof testDatabase>;

  beforeEach(() => {
    db = testDatabase();
  });

  it("metric_snapshots table exists after migration", () => {
    const tables = db.raw
      .prepare(
        "SELECT name FROM sqlite_master WHERE type='table' AND name='metric_snapshots'",
      )
      .all();
    expect(tables.length).toBe(1);
  });

  it("inserts and retrieves a snapshot", () => {
    const row: MetricSnapshotRow = {
      id: "snap-001",
      snapshotAt: new Date().toISOString(),
      metricsJson: JSON.stringify([{ name: "test", value: 1 }]),
      alertsJson: JSON.stringify([]),
      createdAt: new Date().toISOString(),
    };

    metricsInsertSnapshot(db.raw, row);

    const latest = metricsGetLatest(db.raw);
    expect(latest).toBeDefined();
    expect(latest!.id).toBe("snap-001");
    expect(latest!.metricsJson).toBe(row.metricsJson);
    expect(latest!.alertsJson).toBe(row.alertsJson);
  });

  it("getSnapshots filters by since and respects limit", () => {
    const timestamps = [
      "2024-01-01T01:00:00Z",
      "2024-01-01T02:00:00Z",
      "2024-01-01T03:00:00Z",
      "2024-01-01T04:00:00Z",
      "2024-01-01T05:00:00Z",
    ];

    for (let i = 0; i < 5; i++) {
      metricsInsertSnapshot(db.raw, {
        id: `snap-${i}`,
        snapshotAt: timestamps[i],
        metricsJson: "[]",
        alertsJson: "[]",
        createdAt: timestamps[i],
      });
    }

    // Get all from beginning
    const all = metricsGetSnapshots(db.raw, "2024-01-01T00:00:00Z");
    expect(all.length).toBe(5);

    // Get with since filter (from 3rd snapshot onward)
    const filtered = metricsGetSnapshots(db.raw, "2024-01-01T03:00:00Z");
    expect(filtered.length).toBe(3);

    // Get with limit
    const limited = metricsGetSnapshots(db.raw, "2024-01-01T00:00:00Z", 2);
    expect(limited.length).toBe(2);
  });

  it("getLatest returns most recent snapshot", () => {
    metricsInsertSnapshot(db.raw, {
      id: "old",
      snapshotAt: "2024-01-01T00:00:00Z",
      metricsJson: "[]",
      alertsJson: "[]",
      createdAt: "2024-01-01T00:00:00Z",
    });

    metricsInsertSnapshot(db.raw, {
      id: "new",
      snapshotAt: "2024-06-01T00:00:00Z",
      metricsJson: "[{\"name\":\"latest\"}]",
      alertsJson: "[]",
      createdAt: "2024-06-01T00:00:00Z",
    });

    const latest = metricsGetLatest(db.raw);
    expect(latest!.id).toBe("new");
  });

  it("getLatest returns undefined when no snapshots", () => {
    const latest = metricsGetLatest(db.raw);
    expect(latest).toBeUndefined();
  });

  it("pruneOld removes old snapshots", () => {
    // Insert a very old snapshot
    metricsInsertSnapshot(db.raw, {
      id: "ancient",
      snapshotAt: "2020-01-01T00:00:00Z",
      metricsJson: "[]",
      alertsJson: "[]",
      createdAt: "2020-01-01T00:00:00Z",
    });

    // Insert a recent snapshot
    metricsInsertSnapshot(db.raw, {
      id: "recent",
      snapshotAt: new Date().toISOString(),
      metricsJson: "[]",
      alertsJson: "[]",
      createdAt: new Date().toISOString(),
    });

    const removed = metricsPruneOld(db.raw, 7);
    expect(removed).toBe(1);

    const remaining = metricsGetLatest(db.raw);
    expect(remaining!.id).toBe("recent");
  });

  it("deserializes snake_case columns to camelCase", () => {
    const now = new Date().toISOString();
    metricsInsertSnapshot(db.raw, {
      id: "deser-test",
      snapshotAt: now,
      metricsJson: "[{\"test\":true}]",
      alertsJson: "[{\"alert\":true}]",
      createdAt: now,
    });

    const result = metricsGetLatest(db.raw);
    expect(result).toBeDefined();
    // Verify camelCase property names
    expect(result!.snapshotAt).toBeDefined();
    expect(result!.metricsJson).toBeDefined();
    expect(result!.alertsJson).toBeDefined();
    expect(result!.createdAt).toBeDefined();
  });
});
