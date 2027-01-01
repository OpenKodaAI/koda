import type { Db } from '../db';
import { ACTION_TOOLS } from './tool-images';

/**
 * Lets go the pictures that calls in the browser and on the screen gave to the model before a time
 * (L23 §5.10). The row of the call keeps the id, because the log is not written again, and a reader
 * is refused. A trigger removes the reference of the step, and the GC the bytes.
 */
export function releaseActionPictures(db: Db, before: number): number {
  return db.write(
    ({ conn }) =>
      conn
        .prepare(
          `delete from tool_result_images where exists (
             select 1 from tool_calls c join blob_refs r on r.owner_id = c.step_id
              where c.step_id = tool_result_images.step_id and c.tool_name in ${ACTION_TOOLS}
                and r.owner_kind = 'tool_result' and r.blob_id = tool_result_images.blob_id
                and r.created_at < ?)`,
        )
        .run(before).changes,
  );
}
