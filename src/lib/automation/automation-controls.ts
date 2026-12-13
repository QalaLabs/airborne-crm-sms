import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db/client";
import { AuditService } from "@/lib/services/audit.service";
import type { RequestContext } from "@/types";

export type AutomationChannel = "EMAIL" | "WHATSAPP";

export interface AutomationControlDef {
  key: string;
  channel: AutomationChannel;
  label: string;
  description: string;
  /** Who receives the message — helps staff judge the blast radius of a toggle. */
  audience: "candidate" | "staff";
}

/**
 * Every automated email / WhatsApp send that Airborne itself triggers.
 * Each key is stored in `Organization.featureFlags.automationControls` and
 * defaults to ON, so behaviour is unchanged until someone switches one off.
 *
 * Deliberately NOT listed:
 *  - Team invite emails (account access, user-initiated).
 *  - Manual sends (inbox replies, campaigns) — those are deliberate actions.
 *  - Interakt's own workflow steps — they execute inside Interakt; the CRM can
 *    only stop the `lead_created` trigger (see per-course toggles in the UI).
 */
export const AUTOMATION_CONTROLS: readonly AutomationControlDef[] = [
  {
    key: "email.stage_transition",
    channel: "EMAIL",
    label: "Stage-change emails to candidates",
    description: "Brochure, syllabus, offer letter, payment and enrolment emails sent when a lead or deal moves stage.",
    audience: "candidate",
  },
  {
    key: "email.enrollment_confirmation",
    channel: "EMAIL",
    label: "Enrolment confirmation letter",
    description: "Official confirmation emailed when an admission reaches ENROLLED.",
    audience: "candidate",
  },
  {
    key: "email.payment_receipt",
    channel: "EMAIL",
    label: "Payment receipt",
    description: "Receipt emailed to the candidate when a payment is recorded.",
    audience: "candidate",
  },
  {
    key: "email.cpl_drip",
    channel: "EMAIL",
    label: "CPL inactivity drip (48h / 7d / 14d)",
    description: "Scheduled follow-up emails to CPL leads with no recent activity.",
    audience: "candidate",
  },
  {
    key: "email.workflow_steps",
    channel: "EMAIL",
    label: "Workflow email steps",
    description: "Email steps inside custom workflows. Individual workflows can still be paused on the Workflows page.",
    audience: "candidate",
  },
  {
    key: "email.lead_assigned",
    channel: "EMAIL",
    label: "Lead assigned (to counsellor)",
    description: "Notifies a counsellor by email when a lead is assigned to them.",
    audience: "staff",
  },
  {
    key: "email.admission_created",
    channel: "EMAIL",
    label: "Admission created (to counsellor)",
    description: "Notifies the lead owner by email when an admission is opened.",
    audience: "staff",
  },
  {
    key: "email.payment_received_notification",
    channel: "EMAIL",
    label: "Payment received notification",
    description: "Template-based payment-received email sent from the payment event.",
    audience: "candidate",
  },
  {
    key: "whatsapp.cpl_drip",
    channel: "WHATSAPP",
    label: "CPL inactivity drip (48h / 7d / 14d)",
    description: "Scheduled follow-up WhatsApp templates to CPL leads with no recent activity.",
    audience: "candidate",
  },
] as const;

const KEYS = new Set(AUTOMATION_CONTROLS.map((c) => c.key));

export function isKnownAutomationKey(key: string): boolean {
  return KEYS.has(key);
}

function readOverrides(featureFlags: unknown): Record<string, boolean> {
  if (!featureFlags || typeof featureFlags !== "object") return {};
  const raw = (featureFlags as Record<string, unknown>).automationControls;
  if (!raw || typeof raw !== "object") return {};
  const out: Record<string, boolean> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof v === "boolean") out[k] = v;
  }
  return out;
}

/** Pure resolver, exported for tests. Missing keys default to enabled. */
export function resolveAutomationEnabled(featureFlags: unknown, key: string): boolean {
  const overrides = readOverrides(featureFlags);
  return overrides[key] !== false;
}

/**
 * True unless the org has switched this automation off. Fails open on read
 * errors so a settings lookup problem never silently stops transactional mail.
 */
export async function isAutomationEnabled(orgId: string, key: string): Promise<boolean> {
  try {
    const org = await prisma.organization.findUnique({
      where: { id: orgId },
      select: { featureFlags: true },
    });
    return resolveAutomationEnabled(org?.featureFlags, key);
  } catch (err) {
    console.error("[automation-controls] lookup failed; defaulting to enabled", key, err);
    return true;
  }
}

export interface AutomationControlView extends AutomationControlDef {
  enabled: boolean;
}

export async function listAutomationControls(orgId: string): Promise<{
  controls: AutomationControlView[];
  whatsappNotifications: boolean;
}> {
  const org = await prisma.organization.findUnique({
    where: { id: orgId },
    select: { featureFlags: true },
  });
  const flags = org?.featureFlags;
  return {
    controls: AUTOMATION_CONTROLS.map((def) => ({
      ...def,
      enabled: resolveAutomationEnabled(flags, def.key),
    })),
    whatsappNotifications:
      !!flags && typeof flags === "object" && (flags as Record<string, unknown>).whatsappNotifications === true,
  };
}

export async function setAutomationControl(ctx: RequestContext, key: string, enabled: boolean) {
  const org = await prisma.organization.findUnique({
    where: { id: ctx.orgId },
    select: { featureFlags: true },
  });
  const flags = (org?.featureFlags && typeof org.featureFlags === "object" ? org.featureFlags : {}) as Record<
    string,
    unknown
  >;
  const overrides = { ...readOverrides(flags), [key]: enabled };

  await prisma.organization.update({
    where: { id: ctx.orgId },
    data: { featureFlags: { ...flags, automationControls: overrides } as Prisma.InputJsonValue },
  });

  await AuditService.write({
    orgId: ctx.orgId,
    userId: ctx.user.id,
    requestId: ctx.requestId,
    action: "automation.control_updated",
    entityType: "organization",
    entityId: ctx.orgId,
    newValue: { key, enabled },
  });

  return listAutomationControls(ctx.orgId);
}
