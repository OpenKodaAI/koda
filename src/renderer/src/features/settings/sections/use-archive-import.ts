import { useEffect, useRef, useState } from 'react';
import {
  pickGrants,
  restartJobFailed,
  runCommand,
  storageJobSucceeded,
  useDataLayer,
  type OutputOf,
  type DataLayer,
  errorCode,
} from '@/services';
import { privatePages } from '../lib/read-all-pages';
import type { Review } from './AgentImportReviewProvider';
import type { Archive, Selection } from './ArchiveChoiceDialog';

type Reviews = OutputOf<'agents.importReviews'>;
type Failure =
  'invalid' | 'expired' | 'failed' | 'reviews' | 'notDiscarded' | 'notReplaced' | 'unavailable';
type Stage = 'picking' | 'staging' | 'loading' | 'replacing';
function refusal(err: unknown, defaultCode: Failure): Failure {
  const code = errorCode(err);
  if (code === 'path.grant_invalid' || code === 'import.expired') return 'expired';
  if (code === 'rpc.not_found' || code === 'core.no_host' || code === 'rpc.forbidden')
    return 'unavailable';
  return defaultCode;
}

// Each decision removes a review. Fetch from the start after it to avoid skipping
// entries with a shifted cursor or retaining expired private drafts in the cache.
async function firstReview(layer: DataLayer, jobId?: string) {
  const pages = privatePages<Review>(
    (cursor) =>
      layer.readAfterWrites(
        'agents.importReviews',
        { ...(jobId ? { jobId } : {}), cursor, limit: jobId ? 1 : 20 },
        'storage.importAgents',
      ) as Promise<Reviews>,
  );
  for await (const page of pages) {
    const first = page.find((item) => item.jobId && (!jobId || item.jobId === jobId));
    if (first) return first;
  }
}

export function useArchiveImport(enabled: boolean) {
  const layer = useDataLayer();
  const [source, setSource] = useState<Archive>();
  const [review, setReview] = useState<Review>();
  const [waiting, setWaiting] = useState(false);
  const [failure, setFailure] = useState<Failure>();
  const [stage, setStage] = useState<Stage>();
  const generation = useRef<symbol | undefined>(undefined);
  useEffect(() => {
    if (!enabled) return;
    const current = Symbol();
    generation.current = current;
    void firstReview(layer).then(
      (item) => {
        if (current === generation.current) setWaiting(!!item);
      },
      (err) => {
        if (current === generation.current) setFailure(refusal(err, 'reviews'));
      },
    );
    return () => {
      generation.current = undefined;
    };
  }, [layer, enabled]);

  async function choose() {
    if (stage || !enabled) return;
    const current = Symbol();
    generation.current = current;
    setFailure(undefined);
    setStage('picking');
    try {
      const [archive] = await pickGrants(layer, { kind: 'file' });
      if (!archive || current !== generation.current) return;
      const inspected = await runCommand('storage.inspectImport', { archive });
      if (current === generation.current) setSource(inspected);
    } catch (err) {
      setFailure(refusal(err, 'invalid'));
    } finally {
      setStage(undefined);
    }
  }

  async function next(jobId?: string, previous?: string) {
    const current = Symbol();
    generation.current = current;
    setStage('loading');
    setReview(undefined);
    setFailure(undefined);
    try {
      const item = await firstReview(layer, jobId);
      if (current !== generation.current) return;
      if (item && item.importId === previous) {
        setFailure('notDiscarded');
        setWaiting(true);
        return;
      }
      if (item) {
        setReview(item);
        setWaiting(false);
        return;
      }
      if (!previous) setFailure('expired');
      setWaiting(jobId ? !!(await firstReview(layer)) : false);
    } catch (err) {
      setFailure(refusal(err, 'reviews'));
      setWaiting(true);
    } finally {
      setStage(undefined);
    }
  }
  async function prepare(selection: Selection) {
    if (stage || !enabled || selection.archiveId !== source?.archiveId) return;
    const current = Symbol();
    generation.current = current;
    setStage('staging');
    setFailure(undefined);
    try {
      const { jobId } = await runCommand('storage.importAgents', selection);
      const done = await storageJobSucceeded(jobId);
      if (current !== generation.current) return;
      if (!done) {
        setFailure('failed');
        setWaiting(!!(await firstReview(layer)));
        return;
      }
      setSource(undefined);
      await next(jobId);
    } catch (err) {
      setFailure(refusal(err, 'failed'));
    } finally {
      setStage(undefined);
      setSource(undefined);
    }
  }
  /** Everything in Koda becomes what the archive holds. The Core restarts with it (L02 §5.10). */
  async function replace() {
    if (stage || !enabled || !source) return;
    setStage('replacing');
    setFailure(undefined);
    try {
      const { jobId } = await runCommand(
        'storage.import',
        { archiveId: source.archiveId, confirm: 'replace' },
        { cancelNotice: false },
      );
      if (!(await restartJobFailed(jobId))) return; // the window starts over with the new data
      setFailure('notReplaced');
      setSource(undefined);
    } catch (err) {
      if (errorCode(err) !== 'rpc.cancelled') {
        setFailure(refusal(err, 'notReplaced'));
        setSource(undefined);
      }
    }
    setStage(undefined);
  }
  function completed() {
    if (review) void next(review.jobId, review.importId);
  }
  return {
    source,
    review,
    stage,
    waiting,
    choose,
    prepare,
    replace,
    completed,
    close: () => setSource(undefined),
    resume: () => next(),
    failure: enabled ? failure : 'unavailable',
  };
}
