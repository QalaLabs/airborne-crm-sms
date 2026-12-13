// READ-ONLY health check for the CPL 21-day WhatsApp nurture (workflow cpl-status-nurture-21d).
// Never writes. Usage (PowerShell):
//   $env:DATABASE_URL = "<prod url, host 34.100.212.80>"; node scripts/nurture-health.mjs
// Prints: run positions, overdue runs, orphaned runs, sends per template (all time + 24h),
// failure reasons, and whether D7+ have gone out yet.

import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { PrismaClient } = require("@prisma/client");

if (!process.env.DATABASE_URL) {
  console.error("DATABASE_URL must be set in the shell (refusing to fall back to .env).");
  process.exit(1);
}

const prisma = new PrismaClient();
const CODE = "cpl-status-nurture-21d";
const RUNS = `FROM workflow_runs r JOIN workflows w ON w.id=r."workflowId" WHERE w.code='${CODE}'`;
const DAYS = ["d1", "d3", "d5", "d7", "d10", "d14", "d18", "d21"];

async function main() {
  const now = (await prisma.$queryRawUnsafe(`SELECT now()::text AS n`))[0].n;
  console.log(`\n== CPL nurture health @ ${now} ==`);

  console.log("\nRuns by status:");
  console.table(await prisma.$queryRawUnsafe(
    `SELECT r.status, COUNT(*)::int n, COUNT(*) FILTER (WHERE r."nextRunAt" <= now())::int due_now ${RUNS} GROUP BY 1 ORDER BY 1`));

  console.log("Active runs by step (2=wait D3, 5=wait D5, 8=wait D7, 11=wait D10, 14=wait D14 ...):");
  console.table(await prisma.$queryRawUnsafe(
    `SELECT r."currentStep" step, COUNT(*)::int n, MIN(r."nextRunAt")::text next_min, MAX(r."nextRunAt")::text next_max ${RUNS} AND r.status IN ('RUNNING','PAUSED') GROUP BY 1 ORDER BY 1`));

  const overdue = await prisma.$queryRawUnsafe(
    `SELECT COUNT(*)::int n ${RUNS} AND r.status='RUNNING' AND r."nextRunAt" < now() - interval '30 minutes' AND (r."executionLeaseUntil" IS NULL OR r."executionLeaseUntil" < now())`);
  console.log(`Overdue >30 min and not leased (should be 0): ${overdue[0].n}`);

  const orphan = await prisma.$queryRawUnsafe(
    `SELECT COUNT(*)::int n ${RUNS} AND r.status IN ('RUNNING','PAUSED') AND NOT EXISTS (SELECT 1 FROM leads l WHERE l.id::text=r."entityId")`);
  console.log(`Active runs whose lead no longer exists (should be 0): ${orphan[0].n}`);

  const paused = await prisma.$queryRawUnsafe(
    `SELECT COUNT(*)::int n, MIN(r."pausedAt")::date oldest ${RUNS} AND r.status='PAUSED'`);
  console.log(`Paused (customer replied, needs a human): ${paused[0].n}, oldest ${paused[0].oldest ?? "-"}`);

  console.log("\nSends per template (OUT messages):");
  const rows = await prisma.$queryRawUnsafe(
    `SELECT "templateName" tpl,
            COUNT(DISTINCT "leadId") FILTER (WHERE status <> 'FAILED')::int leads_ok,
            COUNT(DISTINCT "leadId") FILTER (WHERE status = 'FAILED')::int leads_failed,
            COUNT(*) FILTER (WHERE "createdAt" > now() - interval '24 hours')::int msgs_24h,
            MAX("createdAt")::text last_send
     FROM whatsapp_messages WHERE "templateName" LIKE 'cpl_nurture_d%' AND direction='OUT' GROUP BY 1 ORDER BY 1`);
  console.table(rows);
  const sent = new Set(rows.map((r) => r.tpl.split("_")[2]));
  const missing = DAYS.filter((d) => !sent.has(d));
  console.log(`Days with NO send yet: ${missing.length ? missing.join(", ") : "none - D1..D21 all exercised"}`);

  console.log("\nCoverage: templates DELIVERED per active lead (of those already due by run age):");
  console.table(await prisma.$queryRawUnsafe(
    `WITH act AS (SELECT r."entityId" lead_id, r."startedAt" s ${RUNS} AND r.status='RUNNING'),
          ok AS (SELECT "leadId"::text lead_id, COUNT(DISTINCT "templateName")::int ok_n FROM whatsapp_messages
                 WHERE "templateName" LIKE 'cpl_nurture_d%' AND direction='OUT' AND status IN ('SENT','DELIVERED','READ') GROUP BY 1)
     SELECT coalesce(ok.ok_n,0) templates_delivered, COUNT(*)::int active_leads FROM act LEFT JOIN ok USING (lead_id) GROUP BY 1 ORDER BY 1`));

  console.log("Recovery: counselor tasks created for undelivered nurture messages:");
  console.table(await prisma.$queryRawUnsafe(
    `SELECT COUNT(*)::int tasks, COUNT(*) FILTER (WHERE "completedAt" IS NULL)::int open FROM lead_activities WHERE metadata->>'source'='nurture-recovery'`));

  console.log("\nFailure reasons, last 7 days:");
  console.table(await prisma.$queryRawUnsafe(
    `SELECT left(coalesce("errorMsg",'(none)'),90) reason, COUNT(*)::int n FROM whatsapp_messages
     WHERE "templateName" LIKE 'cpl_nurture_d%' AND status='FAILED' AND "createdAt" > now() - interval '7 days' GROUP BY 1 ORDER BY 2 DESC LIMIT 6`));
}

main()
  .catch((e) => {
    console.error(String(e.message ?? e).slice(0, 500));
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
