import { prisma } from "@/lib/db/client";
import { NotificationService } from "@/lib/services/notification.service";
import { CPL_NURTURE_EXIT_STATUSES, CPL_NURTURE_MESSAGES } from "@/lib/workflow/cpl-status-nurture";
import { isNurtureTemplate, isWithinNurtureWindow, nurtureDay } from "@/lib/workflow/nurture-send-window";

// Recovery for CPL nurture messages that Meta refused to deliver (throttling).
// The failure arrives later via webhook, so the workflow cannot see it. This runs from
// the 5-minute automation cron and:
//   1. retries a failed template ONCE, 24h+ after it failed, inside the send window;
//   2. if that retry also failed, creates a counselor task so a human follows up.
// It never retries a template the lead already received, never goes backwards
// (skips if a later day already delivered), and never touches opted-out / exit-status leads.

const THROTTLE_RE = /healthy ecosystem|undeliverable|part of an experiment/i;
const LOOKBACK_DAYS = 7;
const RETRY_AFTER_MS = 24 * 3_600_000;
const TASK_AFTER_MS = 2 * 3_600_000;
const MAX_RETRIES_PER_RUN = 20;
const EXIT = new Set<string>(CPL_NURTURE_EXIT_STATUSES);

export interface NurtureRecoveryResult {
  retried: number;
  tasks: number;
  skipped: number;
}

export class NurtureRecoveryService {
  static async run(now: Date = new Date()): Promise<NurtureRecoveryResult> {
    const result: NurtureRecoveryResult = { retried: 0, tasks: 0, skipped: 0 };
    if (process.env.NURTURE_RECOVERY_ENABLED === "false") return result;

    const failed = await prisma.whatsAppMessage.findMany({
      where: {
        direction: "OUT",
        status: "FAILED",
        templateName: { startsWith: "cpl_nurture_d" },
        leadId: { not: null },
        errorMsg: { not: null },
        createdAt: { gte: new Date(now.getTime() - LOOKBACK_DAYS * 86_400_000) },
      },
      select: { orgId: true, leadId: true, templateName: true, errorMsg: true },
      take: 500,
    });

    const groups = new Map<string, { orgId: string; leadId: string; templateName: string }>();
    for (const m of failed) {
      if (!m.leadId || !m.templateName || !isNurtureTemplate(m.templateName)) continue;
      if (!THROTTLE_RE.test(m.errorMsg ?? "")) continue;
      groups.set(`${m.leadId}|${m.templateName}`, { orgId: m.orgId, leadId: m.leadId, templateName: m.templateName });
    }

    const inWindow = isWithinNurtureWindow(now);

    for (const g of groups.values()) {
      const day = nurtureDay(g.templateName);
      if (day === null) continue;

      const history = await prisma.whatsAppMessage.findMany({
        where: { leadId: g.leadId, direction: "OUT", templateName: { startsWith: "cpl_nurture_d" } },
        select: { templateName: true, status: true, createdAt: true },
      });
      const same = history.filter((h) => h.templateName === g.templateName);
      // Delivered or still in flight: nothing to recover.
      if (same.some((h) => h.status !== "FAILED")) { result.skipped += 1; continue; }
      // The journey has already moved on past this day.
      if (history.some((h) => (nurtureDay(h.templateName) ?? 0) > day && h.status !== "FAILED")) {
        result.skipped += 1;
        continue;
      }

      const lead = await prisma.lead.findFirst({
        where: { id: g.leadId, orgId: g.orgId },
        select: { id: true, name: true, phone: true, status: true, whatsappOptOut: true },
      });
      if (!lead || lead.whatsappOptOut || EXIT.has(String(lead.status)) || !lead.phone) {
        result.skipped += 1;
        continue;
      }

      const lastFailureAt = Math.max(...same.map((h) => h.createdAt.getTime()));
      const age = now.getTime() - lastFailureAt;

      if (same.length === 1) {
        if (age < RETRY_AFTER_MS || !inWindow || result.retried >= MAX_RETRIES_PER_RUN) continue;
        const def = CPL_NURTURE_MESSAGES.find((d) => d.templateName === g.templateName);
        if (!def) continue;
        const status = await NotificationService.dispatch({
          orgId: g.orgId,
          event: "WORKFLOW_TRIGGERED",
          channel: "WHATSAPP",
          recipient: lead.phone,
          entityType: "lead",
          entityId: lead.id,
          templateName: def.templateName,
          bodyValues: [lead.name],
          headerValues: def.headerValues,
          providerCampaignId: def.providerCampaignId,
          idempotencyKey: `nurture-retry:${lead.id}:${def.templateName}`,
          metadata: { leadId: lead.id, workflowStepKey: `retry-D${day}` },
        });
        if (status === "SENT" || status === "PENDING") result.retried += 1;
        else result.skipped += 1;
        continue;
      }

      // Original send and the retry both failed -> hand to a human (once).
      if (age < TASK_AFTER_MS) continue;
      const titlePrefix = `WhatsApp D${day} not delivered`;
      const existing = await prisma.leadActivity.findFirst({
        where: { leadId: lead.id, activityType: "TASK", title: { startsWith: titlePrefix } },
        select: { id: true },
      });
      if (existing) continue;
      await prisma.leadActivity.create({
        data: {
          leadId: lead.id,
          orgId: g.orgId,
          activityType: "TASK",
          title: `${titlePrefix} to ${lead.name} - contact manually`,
          notes:
            `Meta did not deliver the Day ${day} nurture WhatsApp (template ${g.templateName}) after one retry ` +
            `(throttling / undeliverable). Call or message the lead directly.`,
          dueAt: new Date(now.getTime() + 86_400_000),
          metadata: { source: "nurture-recovery", template: g.templateName, day },
        },
      });
      result.tasks += 1;
    }

    return result;
  }
}
