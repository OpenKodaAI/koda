/** Conditional requests need the wire shape, but most vendor fields (including
 * pipeline variables, tokens, avatars and email addresses) have no consumer. */
const allowed = new Set(
  `
data status link next values workflow_runs jobs check_runs
id iid key uuid number node_id title name login nickname username display_name type bot
head base ref sha hash commit message head_sha source destination branch repository repo
full_name path_with_namespace default_branch mainbranch repository_object_format
source_project_id target_project_id target_branch source_branch diff_refs base_sha start_sha
merge_strategies merge_method squash_option allow_merge_commit allow_squash_merge allow_rebase_merge
allow_auto_merge merge_when_pipeline_succeeds detailed_merge_status mergeable_state
draft merged_at merged body description state additions deletions changed_files commits
labels color author user reviewers requested_reviewers participants role approved_by approved
head_pipeline created_at updated_at created_on updated_on submitted_at
comments notes content raw line side inline from to path old_line new_line position old_path new_path
resolved resolution replies in_reply_to_id parent deleted system pull_request
filename previous_filename patch diff renamed_file new_file deleted_file too_large collapsed
blocking reviewDecision started_at started_on completed_at completed_on finished_at duration
duration_in_seconds run_started_at run_attempt event trigger target ref_name head_branch head_commit
stage context result conclusion run_id check_run_url details_url encoding
task_status version object links clone href auto_merge app slug actor creator
`
    .trim()
    .split(/\s+/),
);

export function representation(data: unknown) {
  const payload = JSON.stringify(data, (key, v: unknown) =>
    !key || allowed.has(key) || /^\d+$/.test(key) ? v : undefined,
  );
  if (
    /(?:[?&](?:access_token|token|authorization|signature|sig|x-amz-signature)=|https?:\/\/[^/"\s]*@)/i.test(
      payload,
    )
  )
    return null;
  return payload;
}
