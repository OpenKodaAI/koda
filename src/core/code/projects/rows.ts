import type { RepoView, WorktreeView } from '@koda/contracts/entities/code';
import { hash } from './shared';

export type Repo = {
  id: RepoView['id'];
  path: string;
  host_id: string | null;
  name: string;
  owner: string;
  forge: RepoView['host'];
  forge_base_url: string | null;
  default_branch: string;
  remote_name: string;
  object_format: RepoView['objectFormat'];
  /** 0 for a folder without a repository, as it was at the last look (ADR 0212). */
  git: number;
  git_profile_id: string | null;
  reviewer_agent_id: string | null;
  ci_agent_id: string | null;
  trust: RepoView['trust'];
  git_config_hash: string | null;
  git_review: string | null;
  setup_script_hash_ok: string | null;
  archive_script_hash_ok: string | null;
};
export type Tree = {
  id: WorktreeView['id'];
  name: string;
  path: string;
  branch: string;
  repo_id: RepoView['id'];
  base_branch: string;
  is_primary: number;
  keep_after_merge: number;
  cleanup_resumed_at: number | null;
  added: number;
  removed: number;
  state: WorktreeView['state'];
  setup_state: WorktreeView['setupState'];
  origin_pull_number: number | null;
  origin_pull_head: WorktreeView['originPullHead'] | null;
  status_cache: WorktreeView['status'];
  created_at: number;
  updated_at: number;
};
export function grant(r: Repo) {
  return hash([
    'project',
    ...(r.host_id === null ? [] : ['host', r.host_id]),
    r.id,
    r.path,
    r.git_config_hash,
    r.setup_script_hash_ok,
    r.archive_script_hash_ok,
    ...(r.git_review === null ? [] : [r.git_review]),
  ]);
}
