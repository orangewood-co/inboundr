import { notifyExpiredVerifications } from "../services/wiki-verification.service";

export function startWikiVerificationCron(): void {
  Bun.cron("15 * * * *", async () => {
    try {
      await notifyExpiredVerifications();
    } catch (err) {
      console.error("Wiki verification cron failed:", err);
    }
  });

  console.log("Wiki verification cron scheduled (runs hourly)");
}
