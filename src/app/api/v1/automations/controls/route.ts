import { type NextRequest } from "next/server";
import { z } from "zod";
import {
  isKnownAutomationKey,
  listAutomationControls,
  setAutomationControl,
} from "@/lib/automation/automation-controls";
import { guard } from "@/lib/middleware/permissions";
import { getRequestContext } from "@/lib/middleware/context";
import { ok, handleError } from "@/lib/utils/response";

const patchSchema = z.object({
  key: z.string().refine(isKnownAutomationKey, "Unknown automation"),
  enabled: z.boolean(),
});

export async function GET() {
  try {
    const ctx = await getRequestContext();
    guard(ctx.user, "read", "settings");
    return ok(await listAutomationControls(ctx.orgId));
  } catch (err) {
    return handleError(err);
  }
}

export async function PATCH(req: NextRequest) {
  try {
    const ctx = await getRequestContext();
    guard(ctx.user, "write", "settings");
    const { key, enabled } = patchSchema.parse(await req.json());
    return ok(await setAutomationControl(ctx, key, enabled));
  } catch (err) {
    return handleError(err);
  }
}
