import { expireOverdueNdas, sendDueNdaReminders } from "../services/nda-signing.service";

export function startNdaCron(): void {
  Bun.cron("15 * * * *", async () => {
    try {
      // Expire first so a lapsed NDA never gets one last reminder.
      await expireOverdueNdas();
      await sendDueNdaReminders();
    } catch (err) {
      console.error("NDA cron failed:", err);
    }
  });

  console.log("NDA expiry and reminder cron scheduled (runs hourly at :15)");
}
