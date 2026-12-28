-- Keep the immediate AFTER INSERT trigger on public.likes. Only stop repeat alerts.
SELECT cron.alter_job(jobid, active := false)
FROM cron.job
WHERE jobname = 'datevra-pending-like-reminders'
  AND command ILIKE '%refresh_pending_like_reminders%'
  AND active;
