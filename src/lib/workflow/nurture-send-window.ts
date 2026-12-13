// Send window for the CPL WhatsApp nurture. Meta throttles marketing templates more
// often on night-time sends (about 27% for 00:00-10:00 IST vs about 10% for 10:00-23:00 IST
// in our data), so nurture templates are only sent between 10:00 and 20:00 IST.
// India has no DST, so a fixed +05:30 offset is correct.

const IST_OFFSET_MS = 330 * 60_000;
const HOUR_MS = 3_600_000;

export const NURTURE_WINDOW_START_HOUR = 10;
export const NURTURE_WINDOW_END_HOUR = 20;

/** True for provider template names such as `cpl_nurture_d7_fees_scholarship`. */
export function isNurtureTemplate(name?: string | null): boolean {
  return !!name && /^cpl_nurture_d\d+_/.test(name);
}

/** Day number encoded in a nurture template name (`cpl_nurture_d7_...` gives 7), or null. */
export function nurtureDay(name?: string | null): number | null {
  const m = name ? /^cpl_nurture_d(\d+)_/.exec(name) : null;
  return m ? Number(m[1]) : null;
}

function istHour(at: Date): number {
  return new Date(at.getTime() + IST_OFFSET_MS).getUTCHours();
}

export function isWithinNurtureWindow(now: Date = new Date()): boolean {
  const h = istHour(now);
  return h >= NURTURE_WINDOW_START_HOUR && h < NURTURE_WINDOW_END_HOUR;
}

/** `now` when already inside the window, otherwise the next 10:00 IST. */
export function nextNurtureWindowStart(now: Date = new Date()): Date {
  if (isWithinNurtureWindow(now)) return now;
  const ist = new Date(now.getTime() + IST_OFFSET_MS);
  const istMidnightUtc = Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate()) - IST_OFFSET_MS;
  const today = istMidnightUtc + NURTURE_WINDOW_START_HOUR * HOUR_MS;
  return new Date(istHour(now) < NURTURE_WINDOW_START_HOUR ? today : today + 24 * HOUR_MS);
}
