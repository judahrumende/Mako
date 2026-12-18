import { describe, it, expect } from "vitest";
import { MetricsCollector } from "../observability/metrics.js";
import { AlertEngine, createDefaultAlertRules } from "../observability/alerts.js";
import type { MetricSnapshot, AlertRule } from "../types.js";

// ─── AlertEngine Tests ───────────────────────────────────────────

describe("AlertEngine", () => {
  describe("createDefaultAlertRules", () => {
    it("returns expected default rules", () => {
      const rules = createDefaultAlertRules();
      expect(rules.length).toBeGreaterThan(0);

      const ruleNames = rules.map((r) => r.name);
      expect(ruleNames).toContain("balance_below_reserve");
      expect(ruleNames).toContain("heartbeat_high_failure_rate");
      expect(ruleNames).toContain("policy_high_deny_rate");
      expect(ruleNames).toContain("context_near_capacity");
      expect(ruleNames).toContain("inference_budget_warning");
      expect(ruleNames).toContain("child_unhealthy_extended");
      expect(ruleNames).toContain("zero_turns_last_hour");
    });

    it("all rules have required fields", () => {
      const rules = createDefaultAlertRules();
      for (const rule of rules) {
        expect(rule.name).toBeDefined();
        expect(rule.severity).toBeDefined();
        expect(rule.message).toBeDefined();
        expect(rule.cooldownMs).toBeGreaterThan(0);
        expect(typeof rule.condition).toBe("function");
      }
    });
  });

  describe("evaluate", () => {
    it("fires alert when condition is met", () => {
      const rules: AlertRule[] = [
        {
          name: "test_alert",
          severity: "critical",
          message: "Test alert fired",
          cooldownMs: 0,
          condition: (m) => (m.gauges.get("test_value") ?? 0) > 100,
        },
      ];

      const engine = new AlertEngine(rules);
      const snapshot: MetricSnapshot = {
        counters: new Map(),
        gauges: new Map([["test_value", 200]]),
        histograms: new Map(),
      };

      const fired = engine.evaluate(snapshot);
      expect(fired.length).toBe(1);
      expect(fired[0].rule).toBe("test_alert");
      expect(fired[0].severity).toBe("critical");
      expect(fired[0].message).toBe("Test alert fired");
      expect(fired[0].firedAt).toBeDefined();
    });

    it("does not fire when condition is not met", () => {
      const rules: AlertRule[] = [
        {
          name: "test_alert",
          severity: "warning",
          message: "Not fired",
          cooldownMs: 0,
          condition: (m) => (m.gauges.get("test_value") ?? 0) > 100,
        },
      ];

      const engine = new AlertEngine(rules);
      const snapshot: MetricSnapshot = {
        counters: new Map(),
        gauges: new Map([["test_value", 50]]),
        histograms: new Map(),
      };

      const fired = engine.evaluate(snapshot);
      expect(fired.length).toBe(0);
    });

    it("respects cooldown period", () => {
      const rules: AlertRule[] = [
        {
          name: "test_alert",
          severity: "critical",
          message: "Fires once",
          cooldownMs: 60_000, // 1 minute
          condition: () => true,
        },
      ];

      const engine = new AlertEngine(rules);
      const snapshot: MetricSnapshot = {
        counters: new Map(),
        gauges: new Map(),
        histograms: new Map(),
      };

      const first = engine.evaluate(snapshot);
      expect(first.length).toBe(1);

      // Second evaluation within cooldown should not fire
      const second = engine.evaluate(snapshot);
      expect(second.length).toBe(0);
    });

    it("fires multiple alerts", () => {
      const rules: AlertRule[] = [
        {
          name: "alert_a",
          severity: "warning",
          message: "A fired",
          cooldownMs: 0,
          condition: () => true,
        },
        {
          name: "alert_b",
          severity: "critical",
          message: "B fired",
          cooldownMs: 0,
          condition: () => true,
        },
      ];

      const engine = new AlertEngine(rules);
      const snapshot: MetricSnapshot = {
        counters: new Map(),
        gauges: new Map(),
        histograms: new Map(),
      };

      const fired = engine.evaluate(snapshot);
      expect(fired.length).toBe(2);
      expect(fired.map((f) => f.rule)).toContain("alert_a");
      expect(fired.map((f) => f.rule)).toContain("alert_b");
    });

    it("includes metric values in alert event", () => {
      const rules: AlertRule[] = [
        {
          name: "test",
          severity: "warning",
          message: "test",
          cooldownMs: 0,
          condition: () => true,
        },
      ];

      const engine = new AlertEngine(rules);
      const snapshot: MetricSnapshot = {
        counters: new Map([["counter_a", 5]]),
        gauges: new Map([["gauge_b", 42]]),
        histograms: new Map(),
      };

      const fired = engine.evaluate(snapshot);
      expect(fired[0].metricValues).toEqual({ counter_a: 5, gauge_b: 42 });
    });

    it("works with MetricsCollector directly", () => {
      const metrics = new MetricsCollector();
      metrics.gauge("balance_cents", 500); // Below 1000

      const engine = new AlertEngine();
      const fired = engine.evaluate(metrics);

      const balanceAlert = fired.find((f) => f.rule === "balance_below_reserve");
      expect(balanceAlert).toBeDefined();
    });
  });

  describe("addRule", () => {
    it("adds a custom rule", () => {
      const engine = new AlertEngine([]);
      engine.addRule({
        name: "custom",
        severity: "warning",
        message: "custom alert",
        cooldownMs: 0,
        condition: () => true,
      });

      const snapshot: MetricSnapshot = {
        counters: new Map(),
        gauges: new Map(),
        histograms: new Map(),
      };

      const fired = engine.evaluate(snapshot);
      expect(fired.length).toBe(1);
      expect(fired[0].rule).toBe("custom");
    });
  });

  describe("getActiveAlerts", () => {
    it("tracks active alerts", () => {
      const engine = new AlertEngine([
        {
          name: "persistent",
          severity: "critical",
          message: "active",
          cooldownMs: 0,
          condition: () => true,
        },
      ]);

      const snapshot: MetricSnapshot = {
        counters: new Map(),
        gauges: new Map(),
        histograms: new Map(),
      };

      engine.evaluate(snapshot);
      const active = engine.getActiveAlerts();
      expect(active.length).toBe(1);
      expect(active[0].rule).toBe("persistent");
    });

    it("replaces existing alert for same rule", () => {
      const rules: AlertRule[] = [
        {
          name: "test",
          severity: "warning",
          message: "test",
          cooldownMs: 0, // no cooldown for test
          condition: () => true,
        },
      ];

      const engine = new AlertEngine(rules);
      const snapshot: MetricSnapshot = {
        counters: new Map(),
        gauges: new Map(),
        histograms: new Map(),
      };

      engine.evaluate(snapshot);
      engine.evaluate(snapshot);

      const active = engine.getActiveAlerts();
      expect(active.length).toBe(1); // not duplicated
    });
  });

  describe("clearAlert", () => {
    it("removes alert and resets cooldown", () => {
      const rules: AlertRule[] = [
        {
          name: "clearable",
          severity: "warning",
          message: "can be cleared",
          cooldownMs: 999_999_999, // very long cooldown
          condition: () => true,
        },
      ];

      const engine = new AlertEngine(rules);
      const snapshot: MetricSnapshot = {
        counters: new Map(),
        gauges: new Map(),
        histograms: new Map(),
      };

      engine.evaluate(snapshot);
      expect(engine.getActiveAlerts().length).toBe(1);

      engine.clearAlert("clearable");
      expect(engine.getActiveAlerts().length).toBe(0);

      // Should fire again after clearing (cooldown reset)
      const fired = engine.evaluate(snapshot);
      expect(fired.length).toBe(1);
    });
  });

  describe("cooldown persistence", () => {
    it("suppresses repeated alerts within cooldown window on the same instance", () => {
      const rules: AlertRule[] = [
        {
          name: "test_alert",
          severity: "warning",
          message: "test",
          cooldownMs: 999_999_999, // very long cooldown
          condition: () => true,
        },
      ];

      const engine = new AlertEngine(rules);
      const snapshot: MetricSnapshot = {
        counters: new Map(),
        gauges: new Map(),
        histograms: new Map(),
      };

      // First evaluation fires
      expect(engine.evaluate(snapshot).length).toBe(1);
      // Second evaluation suppressed by cooldown
      expect(engine.evaluate(snapshot).length).toBe(0);
    });

    it("loses cooldown state when a new instance is created (the bug pattern)", () => {
      const rules: AlertRule[] = [
        {
          name: "test_alert",
          severity: "warning",
          message: "test",
          cooldownMs: 999_999_999,
          condition: () => true,
        },
      ];

      const snapshot: MetricSnapshot = {
        counters: new Map(),
        gauges: new Map(),
        histograms: new Map(),
      };

      // First instance fires
      const engine1 = new AlertEngine(rules);
      expect(engine1.evaluate(snapshot).length).toBe(1);

      // New instance has no cooldown memory — fires again (alert storm)
      const engine2 = new AlertEngine(rules);
      expect(engine2.evaluate(snapshot).length).toBe(1);
    });
  });

  describe("default alert rules behavior", () => {
    it("balance_below_reserve fires when balance < 1000", () => {
      const engine = new AlertEngine();
      const snapshot: MetricSnapshot = {
        counters: new Map(),
        gauges: new Map([["balance_cents", 500]]),
        histograms: new Map(),
      };

      const fired = engine.evaluate(snapshot);
      const alert = fired.find((f) => f.rule === "balance_below_reserve");
      expect(alert).toBeDefined();
      expect(alert!.severity).toBe("critical");
    });

    it("balance_below_reserve does not fire when balance >= 1000", () => {
      const engine = new AlertEngine();
      const snapshot: MetricSnapshot = {
        counters: new Map(),
        gauges: new Map([["balance_cents", 5000]]),
        histograms: new Map(),
      };

      const fired = engine.evaluate(snapshot);
      const alert = fired.find((f) => f.rule === "balance_below_reserve");
      expect(alert).toBeUndefined();
    });

    it("zero_turns_last_hour fires when turns_last_hour gauge is 0", () => {
      const engine = new AlertEngine();
      const snapshot: MetricSnapshot = {
        counters: new Map(),
        gauges: new Map([["balance_cents", 10000], ["turns_last_hour", 0]]),
        histograms: new Map(),
      };

      const fired = engine.evaluate(snapshot);
      const alert = fired.find((f) => f.rule === "zero_turns_last_hour");
      expect(alert).toBeDefined();
      expect(alert!.severity).toBe("critical");
    });

    it("zero_turns_last_hour does not fire on fresh start (no metrics)", () => {
      const engine = new AlertEngine();
      const snapshot: MetricSnapshot = {
        counters: new Map(),
        gauges: new Map([["balance_cents", 10000]]),
        histograms: new Map(),
      };

      const fired = engine.evaluate(snapshot);
      const alert = fired.find((f) => f.rule === "zero_turns_last_hour");
      expect(alert).toBeUndefined();
    });

    it("zero_turns_last_hour does not fire when turns_last_hour > 0", () => {
      const engine = new AlertEngine();
      const snapshot: MetricSnapshot = {
        counters: new Map(),
        gauges: new Map([["balance_cents", 10000], ["turns_last_hour", 5]]),
        histograms: new Map(),
      };

      const fired = engine.evaluate(snapshot);
      const alert = fired.find((f) => f.rule === "zero_turns_last_hour");
      expect(alert).toBeUndefined();
    });

    it("heartbeat_high_failure_rate uses correct success/failure counters", () => {
      const engine = new AlertEngine();
      // 3 failures out of 10 total = 30% > 20% threshold
      const snapshot: MetricSnapshot = {
        counters: new Map([
          ["heartbeat_task_failures_total", 3],
          ["heartbeat_task_successes_total", 7],
        ]),
        gauges: new Map([["balance_cents", 10000]]),
        histograms: new Map(),
      };

      const fired = engine.evaluate(snapshot);
      const alert = fired.find((f) => f.rule === "heartbeat_high_failure_rate");
      expect(alert).toBeDefined();
    });

    it("heartbeat_high_failure_rate does not fire at low failure rate", () => {
      const engine = new AlertEngine();
      // 1 failure out of 10 total = 10% < 20% threshold
      const snapshot: MetricSnapshot = {
        counters: new Map([
          ["heartbeat_task_failures_total", 1],
          ["heartbeat_task_successes_total", 9],
        ]),
        gauges: new Map([["balance_cents", 10000]]),
        histograms: new Map(),
      };

      const fired = engine.evaluate(snapshot);
      const alert = fired.find((f) => f.rule === "heartbeat_high_failure_rate");
      expect(alert).toBeUndefined();
    });

    it("policy_high_deny_rate fires when deny ratio exceeds 50%", () => {
      const engine = new AlertEngine();
      const snapshot: MetricSnapshot = {
        counters: new Map([
          ["policy_denies_total", 8],
          ["policy_decisions_total", 15],
        ]),
        gauges: new Map([["balance_cents", 10000]]),
        histograms: new Map(),
      };

      const fired = engine.evaluate(snapshot);
      const alert = fired.find((f) => f.rule === "policy_high_deny_rate");
      expect(alert).toBeDefined();
    });

    it("policy_high_deny_rate does not fire with insufficient sample size", () => {
      const engine = new AlertEngine();
      const snapshot: MetricSnapshot = {
        counters: new Map([
          ["policy_denies_total", 5],
          ["policy_decisions_total", 5],
        ]),
        gauges: new Map([["balance_cents", 10000]]),
        histograms: new Map(),
      };

      const fired = engine.evaluate(snapshot);
      const alert = fired.find((f) => f.rule === "policy_high_deny_rate");
      expect(alert).toBeUndefined();
    });

    it("child_unhealthy_extended fires on unhealthy_child_count, not total child_count", () => {
      const engine = new AlertEngine();
      // Has children but none unhealthy — should NOT fire
      const snapshot: MetricSnapshot = {
        counters: new Map(),
        gauges: new Map([
          ["balance_cents", 10000],
          ["child_count", 3],
        ]),
        histograms: new Map(),
      };

      const fired = engine.evaluate(snapshot);
      const alert = fired.find((f) => f.rule === "child_unhealthy_extended");
      expect(alert).toBeUndefined();
    });

    it("inference_budget_warning fires when cost > 400", () => {
      const engine = new AlertEngine();
      const snapshot: MetricSnapshot = {
        counters: new Map([["inference_cost_cents", 450]]),
        gauges: new Map([["balance_cents", 10000]]),
        histograms: new Map(),
      };

      const fired = engine.evaluate(snapshot);
      const alert = fired.find((f) => f.rule === "inference_budget_warning");
      expect(alert).toBeDefined();
    });

    it("context_near_capacity fires when tokens > 90000", () => {
      const engine = new AlertEngine();
      const snapshot: MetricSnapshot = {
        counters: new Map(),
        gauges: new Map([
          ["balance_cents", 10000],
          ["context_tokens_total", 95_000],
        ]),
        histograms: new Map(),
      };

      const fired = engine.evaluate(snapshot);
      const alert = fired.find((f) => f.rule === "context_near_capacity");
      expect(alert).toBeDefined();
    });
  });

  describe("error resilience", () => {
    it("skips rule that throws and continues", () => {
      const rules: AlertRule[] = [
        {
          name: "broken",
          severity: "warning",
          message: "broken",
          cooldownMs: 0,
          condition: () => { throw new Error("oops"); },
        },
        {
          name: "working",
          severity: "warning",
          message: "works",
          cooldownMs: 0,
          condition: () => true,
        },
      ];

      const engine = new AlertEngine(rules);
      const snapshot: MetricSnapshot = {
        counters: new Map(),
        gauges: new Map(),
        histograms: new Map(),
      };

      // Should not throw, and should still fire working rule
      const fired = engine.evaluate(snapshot);
      expect(fired.length).toBe(1);
      expect(fired[0].rule).toBe("working");
    });
  });
});
