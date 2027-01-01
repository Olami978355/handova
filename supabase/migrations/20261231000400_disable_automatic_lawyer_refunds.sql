DO $$
DECLARE
  v_job RECORD;
BEGIN
  IF to_regclass('cron.job') IS NOT NULL THEN
    FOR v_job IN EXECUTE
      'SELECT jobid FROM cron.job
       WHERE command ILIKE ''%refund-expired-lawyer-bookings%'''
    LOOP
      PERFORM cron.unschedule(v_job.jobid);
    END LOOP;
  END IF;
END;
$$;
