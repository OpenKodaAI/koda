import type { Migration } from './types';

export const codeReview: Migration = {
  id: '20261224000800_code_review',
  sql: `
ALTER TABLE repos ADD COLUMN git_review TEXT CHECK (
 git_review IS NULL OR (
 json_valid(git_review) AND json_type(git_review)='array' AND json_array_length(git_review)<=5000
 )
);
`,
};
