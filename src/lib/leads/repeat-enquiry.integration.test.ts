/**
 * Repeat-enquiry reopen against a disposable PostgreSQL database.
 * Gated by REPEAT_ENQUIRY_INTEGRATION=1 (set by `npm run test:local`, which
 * refuses to run unless DATABASE_URL is a loopback `airbone_test` database).
 */
import test from "node:test";
import assert from "node:assert/strict";
import { prisma } from "@/lib/db/client";
import { handleRepeatEnquiry, type RepeatEnquiryDeps } from "./repeat-enquiry";
import { buildLeadWhere } from "@/lib/repositories/lead.repository";
import { TimelineService } from "@/lib/services/timeline.service";
import { AutoCallingService } from "@/lib/services/auto-calling.service";

const ENABLED = process.env.REPEAT_ENQUIRY_INTEGRATION === "1";

let SEQ = 0;
const next = () => `${Date.now()}-${(SEQ++).toString(36)}`;

async function seed(over: { status?: string; lostReason?: string | null; score?: number } = {}) {
  const suffix = next();
  const org = await prisma.organization.create({ data: { name: `RE-INT-${suffix}`, slug: `re-int-${suffix}` } });
  const lead = await prisma.lead.create({
    data: {
      orgId: org.id,
      name: `Repeat Lead ${suffix}`,
      phone: `92${Date.now().toString().slice(-10)}`,
      status: (over.status ?? "PRICE_HIGH") as never,
      lostReason: over.lostReason === undefined ? "Price / budget mismatch" : over.lostReason,
      score: over.score ?? 40,
      courseInterest: "CPL",
    },
  });
  const lostAt = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
  await prisma.leadActivity.create({
    data: {
      orgId: org.id,
      leadId: lead.id,
      activityType: "STATUS_CHANGE",
      title: "Status → PRICE_HIGH",
      notes: "Price / budget mismatch",
      completedAt: lostAt,
      createdAt: lostAt,
      metadata: { oldStatus: "CONNECTED", newStatus: "PRICE_HIGH" },
    },
  });
  await prisma.leadActivity.create({
    data: {
      orgId: org.id,
      leadId: lead.id,
      activityType: "CALL",
      title: "AI Voice Agent Call In Progress",
      outcome: "NO_ANSWER",
      completedAt: lostAt,
      createdAt: lostAt,
      metadata: { autoCall: true },
    },
  });
  return { org, lead };
}

function stubs() {
  const emitted: Array<Record<string, unknown>> = [];
  const calls: Array<[string, string]> = [];
  const deps: RepeatEnquiryDeps = {
    emitStatusChanged: async (e) => {
      emitted.push(e);
    },
    triggerAutoCall: async (orgId, leadId) => {
      calls.push([orgId, leadId]);
      return { status: "stub" };
    },
    log: () => undefined,
  };
  return { emitted, calls, deps };
}

const enquiry = (orgId: string, leadId: string, submissionId: string | null) => ({
  orgId,
  leadId,
  source: "HOMEPAGE_CTA",
  channel: "website",
  courseInterest: "CPL",
  submissionId,
});

test("db: lost lead reopens to NEW, keeps lostReason, adds NOTE + STATUS_CHANGE + score history", { skip: !ENABLED }, async () => {
  const { org, lead } = await seed();
  const s = stubs();
  const r = await handleRepeatEnquiry(enquiry(org.id, lead.id, "sub-A"), s.deps);
  assert.equal(r.kind, "recorded");

  const after = await prisma.lead.findUniqueOrThrow({ where: { id: lead.id } });
  assert.equal(after.status, "NEW");
  assert.equal(after.lostReason, "Price / budget mismatch");
  assert.equal(after.score, 50);
  assert.ok(after.nextFollowUp, "follow-up is scheduled");
  assert.ok(after.lastActivityAt);

  const acts = await prisma.leadActivity.findMany({ where: { leadId: lead.id }, orderBy: { createdAt: "asc" } });
  assert.deepEqual(
    acts.map((a) => a.title),
    ["AI Voice Agent Call In Progress", "Status → PRICE_HIGH", "Repeat enquiry received", "Reopened — repeat enquiry"].sort(
      (a, b) => acts.map((x) => x.title).indexOf(a) - acts.map((x) => x.title).indexOf(b),
    ),
  );
  const change = acts.find((a) => a.title === "Reopened — repeat enquiry")!;
  assert.equal((change.metadata as Record<string, unknown>).oldStatus, "PRICE_HIGH");
  assert.equal((change.metadata as Record<string, unknown>).previousLostReason, "Price / budget mismatch");

  const history = await prisma.leadScoreHistory.findMany({ where: { leadId: lead.id } });
  assert.equal(history.length, 1);
  assert.equal(history[0]!.score, 50);
  assert.equal(s.emitted.length, 1);
  assert.equal(s.calls.length, 1);
});

test("db: reopened lead appears in Active Leads (and was absent before)", { skip: !ENABLED }, async () => {
  const { org, lead } = await seed();
  const where = buildLeadWhere(org.id, { isActive: true } as never);
  assert.equal(await prisma.lead.count({ where: { ...where, id: lead.id } }), 0, "lost lead is not active");
  await handleRepeatEnquiry(enquiry(org.id, lead.id, "sub-B"), stubs().deps);
  assert.equal(await prisma.lead.count({ where: { ...where, id: lead.id } }), 1, "reopened lead is active");
});

test("db: earlier timeline rows are untouched and the unified timeline only grows", { skip: !ENABLED }, async () => {
  const { org, lead } = await seed();
  const before = await prisma.leadActivity.findMany({ where: { leadId: lead.id }, orderBy: { id: "asc" } });
  const tlBefore = await TimelineService.getTimeline(org.id, { entityType: "LEAD", entityId: lead.id, page: 1, limit: 50 } as never);

  await handleRepeatEnquiry(enquiry(org.id, lead.id, "sub-C"), stubs().deps);

  const afterRows = await prisma.leadActivity.findMany({ where: { id: { in: before.map((b) => b.id) } }, orderBy: { id: "asc" } });
  assert.equal(JSON.stringify(afterRows), JSON.stringify(before), "existing rows are byte-identical");
  const tlAfter = await TimelineService.getTimeline(org.id, { entityType: "LEAD", entityId: lead.id, page: 1, limit: 50 } as never);
  assert.equal(tlAfter.total, tlBefore.total + 2);
  const ids = new Set(tlAfter.items.map((i) => i.id));
  for (const b of before) assert.ok(ids.has(`activity:${b.id}`), "old entry still in timeline");
  assert.ok(tlAfter.items.some((i) => i.title === "Reopened — repeat enquiry"));
});

test("db: replay of the same submission id changes nothing", { skip: !ENABLED }, async () => {
  const { org, lead } = await seed();
  const s = stubs();
  await handleRepeatEnquiry(enquiry(org.id, lead.id, "sub-D"), s.deps);
  const again = await handleRepeatEnquiry(enquiry(org.id, lead.id, "sub-D"), s.deps);
  assert.deepEqual(again, { kind: "replay" });
  const after = await prisma.lead.findUniqueOrThrow({ where: { id: lead.id } });
  assert.equal(after.score, 50);
  assert.equal(await prisma.leadActivity.count({ where: { leadId: lead.id, title: "Repeat enquiry received" } }), 1);
  assert.equal(s.calls.length, 1);
});

test("db: concurrent DIFFERENT submissions reopen exactly once", { skip: !ENABLED }, async () => {
  const { org, lead } = await seed();
  const s = stubs();
  await Promise.all(["x1", "x2", "x3", "x4", "x5"].map((id) => handleRepeatEnquiry(enquiry(org.id, lead.id, id), s.deps)));
  const after = await prisma.lead.findUniqueOrThrow({ where: { id: lead.id } });
  assert.equal(after.status, "NEW");
  assert.equal(await prisma.leadActivity.count({ where: { leadId: lead.id, title: "Reopened — repeat enquiry" } }), 1);
  assert.equal(s.calls.length, 1, "exactly one auto-call");
  assert.equal(s.emitted.length, 1, "exactly one status.changed");
  assert.equal(await prisma.leadActivity.count({ where: { leadId: lead.id, title: "Repeat enquiry received" } }), 5);
  assert.equal(after.score, 90, "5 repeats x +10 on top of 40, none lost to a race");
});

test("db: concurrent SAME submission id is recorded once", { skip: !ENABLED }, async () => {
  const { org, lead } = await seed();
  const s = stubs();
  await Promise.all([1, 2, 3, 4].map(() => handleRepeatEnquiry(enquiry(org.id, lead.id, "same"), s.deps)));
  assert.equal(await prisma.leadActivity.count({ where: { leadId: lead.id, title: "Repeat enquiry received" } }), 1);
  assert.equal(s.calls.length, 1);
  const after = await prisma.lead.findUniqueOrThrow({ where: { id: lead.id } });
  assert.equal(after.score, 50);
});

test("db: active, WON, CONVERTED, INVALID_NUMBER keep their status", { skip: !ENABLED }, async () => {
  for (const status of ["INTERESTED", "WON", "CONVERTED", "INVALID_NUMBER"]) {
    const { org, lead } = await seed({ status, lostReason: null });
    const s = stubs();
    await handleRepeatEnquiry(enquiry(org.id, lead.id, `sub-${status}`), s.deps);
    const after = await prisma.lead.findUniqueOrThrow({ where: { id: lead.id } });
    assert.equal(after.status, status, status);
    assert.equal(s.calls.length, 0, `${status}: no call`);
    assert.equal(await prisma.leadActivity.count({ where: { leadId: lead.id, title: "Reopened — repeat enquiry" } }), 0);
  }
});

test("db: auto-call dedupe — repeat enquiry bypasses an old call, a normal new-lead call does not", { skip: !ENABLED }, async () => {
  const { org, lead } = await seed();
  await prisma.lead.update({ where: { id: lead.id }, data: { status: "NEW" } });
  const prevKey = process.env.VOICE_ASSISTANT_API_KEY;
  const prevShared = process.env.API_SHARED_SECRET;
  const prevUrl = process.env.VOICE_ASSISTANT_URL;
  delete process.env.VOICE_ASSISTANT_API_KEY;
  delete process.env.API_SHARED_SECRET;
  process.env.VOICE_ASSISTANT_URL = "http://127.0.0.1:1";
  try {
    const plain = await AutoCallingService.handleNewLead(org.id, lead.id);
    assert.equal(plain.status, "skipped");
    assert.equal((plain as { reason?: string }).reason, "already_called_or_queued");

    const repeat = await AutoCallingService.handleNewLead(org.id, lead.id, { repeatEnquiry: true });
    assert.notEqual(repeat.status, "skipped", `repeat enquiry must reach dispatch/queue, got ${JSON.stringify(repeat)}`);

    const again = await AutoCallingService.handleNewLead(org.id, lead.id, { repeatEnquiry: true });
    assert.equal(again.status, "skipped", "a second repeat inside 24h is blocked");
  } finally {
    if (prevKey !== undefined) process.env.VOICE_ASSISTANT_API_KEY = prevKey;
    if (prevShared !== undefined) process.env.API_SHARED_SECRET = prevShared;
    if (prevUrl !== undefined) process.env.VOICE_ASSISTANT_URL = prevUrl;
    else delete process.env.VOICE_ASSISTANT_URL;
  }
});

test.after(async () => {
  await prisma.$disconnect();
});
