-- Fix 862: "Enable Job Work" (Settings > Job Work) now really hides and shows the job screens and fields.
-- Until now it had no effect, so a company that already has jobs gets it ticked once here and keeps everything it uses.
update settings set job_work_enabled = true
 where coalesce(job_work_enabled, false) = false and exists (select 1 from jobs);
