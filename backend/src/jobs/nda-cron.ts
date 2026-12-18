import {
  completeStalledNdas,
  expireOverdueNdas,
  sendDueNdaReminders,
} from "../services/nda-signing.service";

export function startNdaCron(): void {
  Bun.cron("15 * * * *", async () => {
    try {
      // Finish NDAs everyone has signed before anything can expire them, and
      // expire before reminding so a lapsed NDA never gets one last reminder.
      await completeStalledNdas();
      await expireOverdueNdas();
      await sendDueNdaReminders();
    } catch (err) {
      console.error("NDA cron failed:", err);
    }
  });

  console.log("NDA expiry and reminder cron scheduled (runs hourly at :15)");
}
