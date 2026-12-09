import test from "node:test";
import assert from "node:assert/strict";
import {
  handleRepeatEnquiry,
  isReopenableStatus,
  NON_REOPENABLE_STATUSES,
  REPEAT_ENQUIRY_DEBOUNCE_MS,
  REPEAT_ENQUIRY_NOTE_TITLE,
  REPEAT_ENQUIRY_REOPEN_TITLE,
  REPEAT_ENQUIRY_SCORE_BOOST,
  type RepeatEnquiryDb,
  type RepeatEnquiryDeps,
  type RepeatEnquiryInput,
} from "./repeat-enquiry";
import { ALL_LEAD_STATUSES, LEGACY_LEAD_STATUSES, LOST_STATUSES } from "./lead-status";

const ORG = "org-1";
const LEAD = "lead-1";
const T0 = new Date("2026-12-09T10:00:00.000Z");

interface Row {
  id: string;
  orgId: string;
  name: string;
  status: string;
  score: number;
  lostReason: string | null;
  courseInterest: string | null;
  nextFollowUp: Date | null;
  lastActivityAt: Date | null;
  assignedTo: string | null;
}
interface Act {
  id: string;
  leadId: string;
  orgId: string;
  activityType: string;
  title: string;
  notes?: string;
  createdAt: Date;
  metadata: Record<string, unknown>;
}

function makeWorld(
  initial: Partial<Row> = {},
  priorActivities: Act[] = [],
  opts: { failStatusUpdateCount?: boolean } = {},
) {
  const lead: Row = {
    id: LEAD,
    orgId: ORG,
    name: "Asha",
    status: "PRICE_HIGH",
    score: 40,
    lostReason: "Price / budget mismatch",
    courseInterest: "CPL",
    nextFollowUp: null,
    lastActivityAt: null,
    assignedTo: "counselor-1",
    ...initial,
  };
  const activities: Act[] = [...priorActivities];
  const scoreHistory: Array<Record<string, unknown>> = [];
  let clock = T0;
  let seq = 0;

  const getAt = (obj: unknown, path: string[]) =>
    path.reduce<unknown>((o, k) => (o && typeof o === "object" ? (o as Record<string, unknown>)[k] : undefined), obj);

  const tx = {
    lead: {
      findFirst: async (args: { where: { id: string; orgId: string } }) =>
        lead.id === args.where.id && lead.orgId === args.where.orgId ? { ...lead } : null,
      updateMany: async (args: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
        if (args.where.id !== lead.id || args.where.orgId !== lead.orgId) return { count: 0 };
        if (args.where.status !== undefined) {
          if (opts.failStatusUpdateCount) return { count: 0 };
          if (lead.status !== args.where.status) return { count: 0 };
        }
        Object.assign(lead, args.data);
        return { count: 1 };
      },
    },
    leadActivity: {
      findFirst: async (args: { where: Record<string, unknown> }) => {
        const w = args.where;
        const found = activities.find((a) => {
          if (a.leadId !== w.leadId || a.orgId !== w.orgId) return false;
          if (w.activityType && a.activityType !== w.activityType) return false;
          if (w.title && a.title !== w.title) return false;
          const md = w.metadata as { path: string[]; equals: unknown } | undefined;
          if (md && getAt(a.metadata, md.path) !== md.equals) return false;
          const ca = w.createdAt as { gte: Date } | undefined;
          if (ca && a.createdAt < ca.gte) return false;
          return true;
        });
        return found ? { id: found.id } : null;
      },
      create: async (args: { data: Record<string, unknown> }) => {
        seq += 1;
        const d = args.data;
        const row: Act = {
          id: `act-${seq}`,
          leadId: d.leadId as string,
          orgId: d.orgId as string,
          activityType: d.activityType as string,
          title: d.title as string,
          notes: d.notes as string | undefined,
          createdAt: clock,
          metadata: (d.metadata ?? {}) as Record<string, unknown>,
        };
        activities.push(row);
        return { id: row.id };
      },
    },
    leadScoreHistory: {
      create: async (args: { data: Record<string, unknown> }) => {
        scoreHistory.push(args.data);
        return args.data;
      },
    },
  };
  const db: RepeatEnquiryDb = { ...tx, $transaction: async (fn) => fn(tx) };

  const emitted: Array<Record<string, unknown>> = [];
  const calls: Array<[string, string]> = [];
  const deps: RepeatEnquiryDeps = {
    db,
    now: () => clock,
    emitStatusChanged: async (e) => {
      emitted.push(e);
    },
    triggerAutoCall: async (orgId, leadId) => {
      calls.push([orgId, leadId]);
      return { status: "dispatched" };
    },
    log: () => undefined,
  };

  return {
    lead,
    activities,
    scoreHistory,
    emitted,
    calls,
    deps,
    advance: (ms: number) => {
      clock = new Date(clock.getTime() + ms);
    },
  };
}

const input = (over: Partial<RepeatEnquiryInput> = {}): RepeatEnquiryInput => ({
  orgId: ORG,
  leadId: LEAD,
  source: "HOMEPAGE_CTA",
  channel: "website",
  courseInterest: "CPL",
  submissionId: "sub-2",
  ...over,
});

// ── Status rules ─────────────────────────────────────────────────────────────

test("reopenable: every lost status except INVALID_NUMBER / TEST_LEAD", () => {
  for (const s of LOST_STATUSES) {
    assert.equal(isReopenableStatus(s), !NON_REOPENABLE_STATUSES.includes(s), s);
  }
});

test("reopenable: no active, legacy-active, WON or CONVERTED status is ever reopened", () => {
  const nonLost = [...ALL_LEAD_STATUSES, ...LEGACY_LEAD_STATUSES].filter((s) => !LOST_STATUSES.includes(s));
  for (const s of nonLost) assert.equal(isReopenableStatus(s), false, s);
  assert.equal(isReopenableStatus("WON"), false);
  assert.equal(isReopenableStatus("CONVERTED"), false);
});

// ── Reopen scenarios ─────────────────────────────────────────────────────────

test("lost lead reopens to NEW, keeps lostReason, adds NOTE + STATUS_CHANGE", async () => {
  const w = makeWorld();
  const r = await handleRepeatEnquiry(input(), w.deps);

  assert.equal(r.kind, "recorded");
  assert.equal(w.lead.status, "NEW");
  assert.equal(w.lead.lostReason, "Price / budget mismatch", "lost reason must stay visible");
  assert.equal(w.lead.assignedTo, "counselor-1", "owner is never reassigned");
  assert.deepEqual(w.lead.nextFollowUp, T0);

  const titles = w.activities.map((a) => a.title);
  assert.deepEqual(titles, [REPEAT_ENQUIRY_NOTE_TITLE, REPEAT_ENQUIRY_REOPEN_TITLE]);
  const change = w.activities.find((a) => a.activityType === "STATUS_CHANGE")!;
  assert.equal(change.metadata.oldStatus, "PRICE_HIGH");
  assert.equal(change.metadata.newStatus, "NEW");
  assert.equal(change.metadata.previousLostReason, "Price / budget mismatch");
  assert.equal(change.metadata.reopenedBy, "repeat_enquiry");
});

test("reopen fires status.changed once and auto-call once", async () => {
  const w = makeWorld();
  await handleRepeatEnquiry(input(), w.deps);
  assert.equal(w.emitted.length, 1);
  assert.equal(w.emitted[0]!.oldStatus, "PRICE_HIGH");
  assert.equal(w.emitted[0]!.newStatus, "NEW");
  assert.match(String(w.emitted[0]!.requestId), /^lead:lead-1:reopen:\d+$/);
  assert.deepEqual(w.calls, [[ORG, LEAD]]);
});

test("score goes up on every repeat enquiry and is recorded in score history", async () => {
  const w = makeWorld({ score: 40 });
  const r = await handleRepeatEnquiry(input(), w.deps);
  assert.equal(w.lead.score, 40 + REPEAT_ENQUIRY_SCORE_BOOST);
  assert.equal(r.kind === "recorded" && r.scoreAfter, 50);
  assert.equal(w.scoreHistory.length, 1);
  assert.equal(w.scoreHistory[0]!.score, 50);
  assert.match(String(w.scoreHistory[0]!.reason), /Repeat enquiry/);
});

test("score is capped at 100 and writes no history when already maxed", async () => {
  const w = makeWorld({ score: 95 });
  await handleRepeatEnquiry(input(), w.deps);
  assert.equal(w.lead.score, 100);
  assert.equal(w.scoreHistory.length, 1);

  const maxed = makeWorld({ score: 100 });
  await handleRepeatEnquiry(input(), maxed.deps);
  assert.equal(maxed.lead.score, 100);
  assert.equal(maxed.scoreHistory.length, 0);
});

// ── Non-reopen scenarios ─────────────────────────────────────────────────────

test("active lead keeps its status and progress: note + score only, no call, no event", async () => {
  const w = makeWorld({ status: "INTERESTED", lostReason: null, score: 30 });
  const r = await handleRepeatEnquiry(input(), w.deps);
  assert.equal(r.kind === "recorded" && r.reopened, false);
  assert.equal(w.lead.status, "INTERESTED");
  assert.equal(w.lead.score, 40);
  assert.deepEqual(w.activities.map((a) => a.title), [REPEAT_ENQUIRY_NOTE_TITLE]);
  assert.equal(w.emitted.length, 0);
  assert.equal(w.calls.length, 0);
});

test("WON and CONVERTED leads are never reopened", async () => {
  for (const status of ["WON", "CONVERTED"]) {
    const w = makeWorld({ status, lostReason: null });
    const r = await handleRepeatEnquiry(input(), w.deps);
    assert.equal(r.kind === "recorded" && r.reopened, false, status);
    assert.equal(w.lead.status, status);
    assert.equal(w.calls.length, 0);
    assert.equal(w.emitted.length, 0);
  }
});

test("INVALID_NUMBER and TEST_LEAD stay lost (no reopen, no call)", async () => {
  for (const status of ["INVALID_NUMBER", "TEST_LEAD"]) {
    const w = makeWorld({ status });
    const r = await handleRepeatEnquiry(input(), w.deps);
    assert.equal(r.kind === "recorded" && r.reopened, false, status);
    assert.equal(w.lead.status, status);
    assert.equal(w.calls.length, 0);
  }
});

test("unknown lead returns not_found without side effects", async () => {
  const w = makeWorld();
  const r = await handleRepeatEnquiry(input({ leadId: "nope" }), w.deps);
  assert.deepEqual(r, { kind: "not_found" });
  assert.equal(w.activities.length, 0);
  assert.equal(w.calls.length, 0);
});

// ── Idempotency (lead / submission id system) ────────────────────────────────

test("replay of the same submission id is a no-op (no second reopen, call or score bump)", async () => {
  const w = makeWorld();
  await handleRepeatEnquiry(input({ submissionId: "sub-2" }), w.deps);
  const scoreAfterFirst = w.lead.score;
  const activityCount = w.activities.length;

  const again = await handleRepeatEnquiry(input({ submissionId: "sub-2" }), w.deps);
  assert.deepEqual(again, { kind: "replay" });
  assert.equal(w.lead.score, scoreAfterFirst);
  assert.equal(w.activities.length, activityCount);
  assert.equal(w.calls.length, 1);
  assert.equal(w.emitted.length, 1);
});

test("a different submission id on an already-reopened lead is a new repeat: score up, no second reopen", async () => {
  const w = makeWorld();
  await handleRepeatEnquiry(input({ submissionId: "sub-2" }), w.deps);
  const r = await handleRepeatEnquiry(input({ submissionId: "sub-3" }), w.deps);
  assert.equal(r.kind === "recorded" && r.reopened, false);
  assert.equal(w.lead.score, 40 + 2 * REPEAT_ENQUIRY_SCORE_BOOST);
  assert.equal(w.activities.filter((a) => a.title === REPEAT_ENQUIRY_REOPEN_TITLE).length, 1);
  assert.equal(w.calls.length, 1, "call fires only on the reopen");
});

test("no submission id: a double click inside the de-bounce window is one repeat", async () => {
  const w = makeWorld();
  await handleRepeatEnquiry(input({ submissionId: null }), w.deps);
  w.advance(10_000);
  const second = await handleRepeatEnquiry(input({ submissionId: null }), w.deps);
  assert.deepEqual(second, { kind: "replay" });
  assert.equal(w.calls.length, 1);

  w.advance(REPEAT_ENQUIRY_DEBOUNCE_MS + 1);
  const later = await handleRepeatEnquiry(input({ submissionId: null }), w.deps);
  assert.equal(later.kind, "recorded");
});

test("lost race: another writer already changed the status — note + score only, no call", async () => {
  const w = makeWorld({}, [], { failStatusUpdateCount: true });
  const r = await handleRepeatEnquiry(input(), w.deps);
  assert.equal(r.kind === "recorded" && r.reopened, false);
  assert.equal(w.calls.length, 0);
  assert.equal(w.emitted.length, 0);
  assert.equal(w.activities.some((a) => a.activityType === "STATUS_CHANGE"), false);
});

// ── Timeline / history safety ────────────────────────────────────────────────

test("unified timeline is append-only: earlier activities (incl. the LOST change) are untouched", async () => {
  const prior: Act[] = [
    {
      id: "old-1",
      leadId: LEAD,
      orgId: ORG,
      activityType: "STATUS_CHANGE",
      title: "Status → PRICE_HIGH",
      notes: "Price / budget mismatch",
      createdAt: new Date("2026-10-01T09:00:00.000Z"),
      metadata: { oldStatus: "CONNECTED", newStatus: "PRICE_HIGH" },
    },
    {
      id: "old-2",
      leadId: LEAD,
      orgId: ORG,
      activityType: "CALL",
      title: "AI Voice Agent Call In Progress",
      createdAt: new Date("2026-09-20T09:00:00.000Z"),
      metadata: {},
    },
  ];
  const snapshot = JSON.stringify(prior);
  const w = makeWorld({}, prior);

  await handleRepeatEnquiry(input(), w.deps);

  assert.equal(JSON.stringify(w.activities.slice(0, 2)), snapshot, "existing rows must be byte-identical");
  assert.equal(w.activities.length, 4, "exactly two rows appended: NOTE + STATUS_CHANGE");
  assert.ok(w.activities.slice(2).every((a) => a.createdAt >= T0));
});

test("repeat note carries submission id, source and score delta for audit", async () => {
  const w = makeWorld();
  await handleRepeatEnquiry(input({ submissionId: "sub-9", utmCampaign: "cpl-dec" }), w.deps);
  const note = w.activities.find((a) => a.title === REPEAT_ENQUIRY_NOTE_TITLE)!;
  assert.equal(note.metadata.submissionId, "sub-9");
  assert.equal(note.metadata.repeatEnquiry, true);
  assert.equal(note.metadata.utmCampaign, "cpl-dec");
  assert.equal(note.metadata.scoreBefore, 40);
  assert.equal(note.metadata.scoreAfter, 50);
});

// ── Resilience ───────────────────────────────────────────────────────────────

test("a failing auto-call or event emit never fails the enquiry", async () => {
  const w = makeWorld();
  const origError = console.error;
  console.error = () => undefined;
  try {
    const r = await handleRepeatEnquiry(input(), {
      ...w.deps,
      emitStatusChanged: async () => {
        throw new Error("emit down");
      },
      triggerAutoCall: async () => {
        throw new Error("voice down");
      },
    });
    assert.equal(r.kind === "recorded" && r.reopened, true);
    assert.equal(w.lead.status, "NEW");
  } finally {
    console.error = origError;
  }
});
