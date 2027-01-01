import { useState } from 'react';
import type { HostJobProgress } from '@/services';

/** The job on a host that this window started, and what it said last (`hosts.job`). */
export function useHostJob() {
  const [jobId, setJobId] = useState<string>();
  const [said, setSaid] = useState<HostJobProgress>();
  return {
    jobId,
    said,
    hear: setSaid,
    working: jobId !== undefined && said?.done !== true,
    async follow(asked: Promise<{ jobId: string } | undefined>): Promise<void> {
      const job = await asked;
      if (!job || job.jobId === jobId) return;
      setSaid(undefined);
      setJobId(job.jobId);
    },
  };
}
