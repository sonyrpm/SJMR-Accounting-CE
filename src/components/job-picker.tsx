import { useEffect, useState } from "react";
import { Select } from "@/components/ui";
import { useApp } from "@/lib/use-app";
import { jobWorkOn } from "@/lib/module-flags";
import { listJobs } from "@/lib/server/jobs";
import { jobStatusLocks } from "@/lib/job-settings";

export type JobChoice = {
  id: string;
  jobNo: string;
  name: string;
  customerId: string;
  customerName: string;
  status: string;
  incomeAccount?: string;
};

export function useJobChoices() {
  const { settings } = useApp();
  const enabled = jobWorkOn(settings);
  const [jobs, setJobs] = useState<JobChoice[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    if (!enabled) {
      setJobs([]);
      setLoaded(false);
      setError("");
      return;
    }
    let live = true;
    setLoaded(false);
    setError("");
    listJobs()
      .then((r) => {
        if (!live) return;
        setJobs(r.jobs);
        setLoaded(true);
      })
      .catch((err: unknown) => {
        if (!live) return;
        setJobs([]);
        setLoaded(false);
        setError(err instanceof Error ? err.message : "Could not load jobs");
      });
    return () => {
      live = false;
    };
  }, [enabled]);
  return { enabled, jobs, loaded, error };
}

export function JobSelect({
  jobs,
  value,
  onChange,
  className,
  emptyLabel = "No job",
  disabled = false,
}: {
  jobs: JobChoice[];
  value: string;
  onChange: (id: string) => void;
  className?: string;
  emptyLabel?: string;
  disabled?: boolean;
}) {
  return (
    <Select className={className} value={value || ""} disabled={disabled} onChange={(e) => onChange(e.target.value)}>
      <option value="">{emptyLabel}</option>
      {jobs.map((j) => (
        <option key={j.id} value={j.id} disabled={jobStatusLocks(j.status) && j.id !== value}>
          {j.jobNo} · {j.name}
          {jobStatusLocks(j.status) ? " (closed)" : ""}
        </option>
      ))}
    </Select>
  );
}
