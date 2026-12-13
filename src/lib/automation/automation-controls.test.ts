import test from "node:test";
import assert from "node:assert/strict";
import { AUTOMATION_CONTROLS, isKnownAutomationKey, resolveAutomationEnabled } from "./automation-controls";

test("automations default to enabled when no override is stored", () => {
  assert.equal(resolveAutomationEnabled(null, "email.payment_receipt"), true);
  assert.equal(resolveAutomationEnabled({}, "email.payment_receipt"), true);
  assert.equal(resolveAutomationEnabled({ automationControls: {} }, "email.payment_receipt"), true);
});

test("only an explicit false switches an automation off", () => {
  const flags = { automationControls: { "email.payment_receipt": false, "email.cpl_drip": "no" } };
  assert.equal(resolveAutomationEnabled(flags, "email.payment_receipt"), false);
  assert.equal(resolveAutomationEnabled(flags, "email.cpl_drip"), true);
  assert.equal(resolveAutomationEnabled(flags, "whatsapp.cpl_drip"), true);
});

test("catalog keys are unique and recognised", () => {
  const keys = AUTOMATION_CONTROLS.map((c) => c.key);
  assert.equal(new Set(keys).size, keys.length);
  for (const k of keys) assert.ok(isKnownAutomationKey(k));
  assert.equal(isKnownAutomationKey("email.unknown"), false);
});
