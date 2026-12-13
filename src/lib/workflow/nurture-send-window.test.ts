import assert from "node:assert/strict";
import { test } from "node:test";
import {
  isNurtureTemplate,
  isWithinNurtureWindow,
  nextNurtureWindowStart,
  nurtureDay,
} from "./nurture-send-window";

// IST = UTC+5:30. 04:30Z = 10:00 IST, 14:30Z = 20:00 IST.
const utc = (iso: string) => new Date(iso);

test("window is 10:00 inclusive to 20:00 exclusive IST", () => {
  assert.equal(isWithinNurtureWindow(utc("2026-12-13T04:29:59Z")), false); // 09:59 IST
  assert.equal(isWithinNurtureWindow(utc("2026-12-13T04:30:00Z")), true); // 10:00 IST
  assert.equal(isWithinNurtureWindow(utc("2026-12-13T14:29:59Z")), true); // 19:59 IST
  assert.equal(isWithinNurtureWindow(utc("2026-12-13T14:30:00Z")), false); // 20:00 IST
});

test("outside the window the next start is 10:00 IST", () => {
  // 01:00Z = 06:30 IST same day -> 04:30Z same day
  assert.equal(nextNurtureWindowStart(utc("2026-12-13T01:00:00Z")).toISOString(), "2026-12-13T04:30:00.000Z");
  // 15:00Z = 20:30 IST -> next day 04:30Z
  assert.equal(nextNurtureWindowStart(utc("2026-12-13T15:00:00Z")).toISOString(), "2026-12-14T04:30:00.000Z");
  // 19:00Z = 00:30 IST next calendar day -> that day 04:30Z
  assert.equal(nextNurtureWindowStart(utc("2026-12-13T19:00:00Z")).toISOString(), "2026-12-14T04:30:00.000Z");
});

test("inside the window the next start is now", () => {
  const now = utc("2026-12-13T08:00:00Z");
  assert.equal(nextNurtureWindowStart(now).getTime(), now.getTime());
});

test("template helpers", () => {
  assert.equal(isNurtureTemplate("cpl_nurture_d7_fees_scholarship"), true);
  assert.equal(isNurtureTemplate("welcome_brochure"), false);
  assert.equal(isNurtureTemplate(undefined), false);
  assert.equal(nurtureDay("cpl_nurture_d21_lastchance_altcourse"), 21);
  assert.equal(nurtureDay("other"), null);
});
