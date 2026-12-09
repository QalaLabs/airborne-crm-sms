import type { LeadStatus } from "@prisma/client";
import { isLostStatus } from "./lead-status";

/**
 * Repeat enquiry handling — one canonical lead per (orgId, phone).
 *
 * When the same person enquires again (new submission id, same phone) we must
 * NOT create another lead, and we must NOT lose the signal:
 *   - a LOST lead is reopened to NEW so it re-enters Active Leads;
 *   - the score goes up (second enquiry = demonstrated interest);
 *   - the AI voice call is triggered again for reopened leads;
 *   - the history is append-only: the old lostReason stays on the lead and a
 *     STATUS_CHANGE + NOTE activity is added to the unified timeline.
 *
 * Replays of the SAME submission (same leadUuid / leadgenId / Google lead_id)
 * are idempotent no-ops — they are retries, not repeat enquiries.
 */

export const REPEAT_ENQUIRY_SCORE_BOOST = 10;
export const REPEAT_ENQUIRY_NOTE_TITLE = "Repeat enquiry received";
export const REPEAT_ENQUIRY_REOPEN_TITLE = "Reopened — repeat enquiry";
/** Submissions without an id (plain website form) are de-bounced over this window. */
export const REPEAT_ENQUIRY_DEBOUNCE_MS = 2 * 60 * 1000;

/** Lost statuses that stay lost even when the number enquires again. */
export const NON_REOPENABLE_STATUSES: readonly string[] = ["INVALID_NUMBER", "TEST_LEAD"];

export function isReopenableStatus(status: string): boolean {
  return isLostStatus(status as LeadStatus) && !NON_REOPENABLE_STATUSES.includes(status);
}

export interface RepeatEnquiryInput {
  orgId: string;
  leadId: string;
  /** LeadSource enum value of the new enquiry. */
  source: string;
  /** Channel label, e.g. "website", "facebook_lead_form". */
  channel?: string | null;
  courseInterest?: string | null;
  /** leadUuid / leadgenId / Google lead_id of THIS submission. */
  submissionId?: string | null;
  utmCampaign?: string | null;
  utmSource?: string | null;
}

export type RepeatEnquiryResult =
  | { kind: "not_found" }
  | { kind: "replay" }
  | {
      kind: "recorded";
      leadName: string;
      reopened: boolean;
      previousStatus: string;
      previousLostReason: string | null;
      scoreBefore: number;
      scoreAfter: number;
    };

interface LeadRow {
  id: string;
  name: string;
  status: string;
  score: number;
  lostReason: string | null;
}

export interface RepeatEnquiryTx {
  /**
   * Row-lock the lead for the rest of the transaction so concurrent repeat
   * enquiries on one lead run one after another (no duplicate notes, no lost
   * score updates). Optional so simple fakes can omit it.
   */
  lockLead?(leadId: string): Promise<void>;
  lead: {
    findFirst(args: {
      where: { id: string; orgId: string };
      select: Record<string, boolean>;
    }): Promise<LeadRow | null>;
    updateMany(args: {
      where: Record<string, unknown>;
      data: Record<string, unknown>;
    }): Promise<{ count: number }>;
  };
  leadActivity: {
    findFirst(args: { where: Record<string, unknown>; select: Record<string, boolean> }): Promise<{ id: string } | null>;
    create(args: { data: Record<string, unknown> }): Promise<{ id: string }>;
  };
  leadScoreHistory: {
    create(args: { data: Record<string, unknown> }): Promise<unknown>;
  };
}

export interface RepeatEnquiryDb {
  $transaction<T>(fn: (tx: RepeatEnquiryTx) => Promise<T>): Promise<T>;
}

/** Adapt the real Prisma client: interactive transaction + `SELECT … FOR UPDATE`. */
async function defaultRepeatEnquiryDb(): Promise<RepeatEnquiryDb> {
  const { prisma } = await import("@/lib/db/client");
  return {
    $transaction: (fn) =>
      prisma.$transaction(async (tx) => {
        const adapted = tx as unknown as RepeatEnquiryTx;
        adapted.lockLead = async (leadId: string) => {
          await tx.$queryRaw`SELECT id FROM leads WHERE id = ${leadId}::uuid FOR UPDATE`;
        };
        return fn(adapted);
      }),
  };
}

export interface RepeatEnquiryDeps {
  db?: RepeatEnquiryDb;
  now?: () => Date;
  emitStatusChanged?: (event: {
    orgId: string;
    leadId: string;
    leadName: string;
    oldStatus: string;
    newStatus: string;
    requestId: string;
  }) => Promise<void>;
  triggerAutoCall?: (orgId: string, leadId: string) => Promise<unknown>;
  log?: (line: Record<string, unknown>) => void;
}

/**
 * Record a repeat enquiry on an existing lead. Safe to call from every intake
 * path (public form, Meta, Google Ads, fallback sync). Never throws for the
 * side effects — the enquiry itself is already stored when they run.
 */
export async function handleRepeatEnquiry(
  input: RepeatEnquiryInput,
  deps: RepeatEnquiryDeps = {},
): Promise<RepeatEnquiryResult> {
  const now = deps.now ?? (() => new Date());
  const log = deps.log ?? ((line) => console.log(JSON.stringify(line)));
  const db = deps.db ?? (await defaultRepeatEnquiryDb());

  const at = now();
  const submissionId = input.submissionId?.trim() || null;

  const result = await db.$transaction<RepeatEnquiryResult>(async (tx) => {
    await tx.lockLead?.(input.leadId);
    const lead = await tx.lead.findFirst({
      where: { id: input.leadId, orgId: input.orgId },
      select: { id: true, name: true, status: true, score: true, lostReason: true },
    });
    if (!lead) return { kind: "not_found" };

    // Replay guard: same submission id already recorded, or (no id) a repeat
    // note within the de-bounce window.
    const replay = submissionId
      ? await tx.leadActivity.findFirst({
          where: {
            leadId: lead.id,
            orgId: input.orgId,
            metadata: { path: ["submissionId"], equals: submissionId },
          },
          select: { id: true },
        })
      : await tx.leadActivity.findFirst({
          where: {
            leadId: lead.id,
            orgId: input.orgId,
            activityType: "NOTE",
            title: REPEAT_ENQUIRY_NOTE_TITLE,
            createdAt: { gte: new Date(at.getTime() - REPEAT_ENQUIRY_DEBOUNCE_MS) },
          },
          select: { id: true },
        });
    if (replay) return { kind: "replay" };

    const previousStatus = lead.status;
    const previousLostReason = lead.lostReason;

    // Reopen only when still in the lost status we read (guards double submit
    // races: the second writer sees count 0 and just records the note).
    let reopened = false;
    if (isReopenableStatus(previousStatus)) {
      const upd = await tx.lead.updateMany({
        where: { id: lead.id, orgId: input.orgId, status: previousStatus },
        data: {
          status: "NEW",
          nextFollowUp: at,
          lastActivityAt: at,
          ...(input.courseInterest ? { courseInterest: input.courseInterest } : {}),
        },
      });
      reopened = upd.count === 1;
    }
    if (!reopened) {
      await tx.lead.updateMany({
        where: { id: lead.id, orgId: input.orgId },
        data: {
          lastActivityAt: at,
          ...(input.courseInterest ? { courseInterest: input.courseInterest } : {}),
        },
      });
    }

    const scoreBefore = lead.score;
    const scoreAfter = Math.min(100, scoreBefore + REPEAT_ENQUIRY_SCORE_BOOST);
    if (scoreAfter !== scoreBefore) {
      await tx.lead.updateMany({
        where: { id: lead.id, orgId: input.orgId },
        data: { score: scoreAfter },
      });
      await tx.leadScoreHistory.create({
        data: {
          leadId: lead.id,
          orgId: input.orgId,
          score: scoreAfter,
          reason: `Repeat enquiry (+${scoreAfter - scoreBefore})`,
        },
      });
    }

    const channelLabel = (input.source ?? "").replace(/_/g, " ");
    await tx.leadActivity.create({
      data: {
        leadId: lead.id,
        orgId: input.orgId,
        activityType: "NOTE",
        title: REPEAT_ENQUIRY_NOTE_TITLE,
        notes: `Repeat enquiry received via ${channelLabel}${input.courseInterest ? ` for ${input.courseInterest}` : ""}.`,
        completedAt: at,
        metadata: {
          source: input.source,
          webSource: input.channel ?? null,
          repeatEnquiry: true,
          submissionId,
          utmCampaign: input.utmCampaign ?? null,
          utmSource: input.utmSource ?? null,
          scoreBefore,
          scoreAfter,
        },
      },
    });

    if (reopened) {
      await tx.leadActivity.create({
        data: {
          leadId: lead.id,
          orgId: input.orgId,
          activityType: "STATUS_CHANGE",
          title: REPEAT_ENQUIRY_REOPEN_TITLE,
          notes: `Moved from ${previousStatus} to NEW after a new enquiry via ${channelLabel}.${
            previousLostReason ? ` Earlier reason: ${previousLostReason}` : ""
          }`,
          completedAt: at,
          metadata: {
            oldStatus: previousStatus,
            newStatus: "NEW",
            reopenedBy: "repeat_enquiry",
            previousLostReason,
            source: input.source,
            submissionId,
          },
        },
      });
    }

    return {
      kind: "recorded",
      leadName: lead.name,
      reopened,
      previousStatus,
      previousLostReason,
      scoreBefore,
      scoreAfter,
    };
  });

  if (result.kind !== "recorded" || !result.reopened) return result;

  // ── Post-commit side effects (reopened leads only) ─────────────────────────
  const emitStatusChanged =
    deps.emitStatusChanged ??
    (async (e) => {
      const { emitEvent } = await import("@/lib/events/inngest");
      await emitEvent({
        name: "lead/status.changed",
        orgId: e.orgId,
        actorId: "system",
        actorName: "Repeat enquiry",
        requestId: e.requestId,
        timestamp: new Date().toISOString(),
        data: {
          leadId: e.leadId,
          leadName: e.leadName,
          oldStatus: e.oldStatus,
          newStatus: e.newStatus,
        },
      });
    });
  const triggerAutoCall =
    deps.triggerAutoCall ??
    (async (orgId: string, leadId: string) => {
      const { AutoCallingService } = await import("@/lib/services/auto-calling.service");
      return AutoCallingService.handleNewLead(orgId, leadId, { repeatEnquiry: true });
    });

  try {
    await emitStatusChanged({
      orgId: input.orgId,
      leadId: input.leadId,
      leadName: result.leadName,
      oldStatus: result.previousStatus,
      newStatus: "NEW",
      requestId: `lead:${input.leadId}:reopen:${at.getTime()}`,
    });
  } catch (err) {
    console.error("[RepeatEnquiry] status.changed emit failed", input.leadId, err);
  }

  try {
    const call = await triggerAutoCall(input.orgId, input.leadId);
    log({ event: "repeat_enquiry_autocall", leadId: input.leadId, result: call as unknown });
  } catch (err) {
    console.error("[RepeatEnquiry] auto-call failed", input.leadId, err);
  }

  log({
    event: "repeat_enquiry_reopened",
    leadId: input.leadId,
    from: result.previousStatus,
    timestamp: at.toISOString(),
  });

  return result;
}
