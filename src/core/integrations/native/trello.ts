import * as z from 'zod';
import { identifier, label } from './identity';
import { operation, created, message, slug } from './operation';
import { post } from './request';
const named = z.object({ id: identifier, name: label });
const card = '/1/cards/';
const comment = z.object({ id: identifier, data: z.object({ text: z.string().max(32768) }) });
const issue = { issueId: slug };
export const boards = {
  list_lists: operation(
    z.strictObject({ board: slug }),
    z.array(named),
    async (c, a) => (await c.json('/1/boards/' + a.board + '/lists')).data,
  ),
  list_cards: operation(
    z.strictObject({ idList: slug }),
    z.array(named),
    async (c, a) => (await c.json('/1/lists/' + a.idList + '/cards')).data,
  ),
  list_comments: operation(
    z.strictObject({ ...issue, before: slug.optional() }),
    z.array(comment),
    async (c, a) =>
      (
        await c.json(
          card +
            a.issueId +
            '/actions?filter=commentCard' +
            (a.before ? '&before=' + a.before : ''),
        )
      ).data,
  ),
  search: operation(
    z.strictObject({ query: label, page: z.int().nonnegative().default(0) }),
    z.object({ cards: z.array(named) }),
    async (c, a) =>
      (
        await c.json(
          '/1/search?' +
            new URLSearchParams({
              query: a.query,
              modelTypes: 'cards',
              cards_page: String(a.page),
            }),
        )
      ).data,
  ),
  move_card: operation(
    z.strictObject({ ...issue, idList: slug }),
    named,
    async (c, a) => (await c.json(card + a.issueId, post({ idList: a.idList }, 'PUT'))).data,
  ),
  update_card: operation(
    z.strictObject({ ...issue, name: label }),
    named,
    async (c, a) => (await c.json(card + a.issueId, post({ name: a.name }, 'PUT'))).data,
  ),
  comment: operation(
    z.strictObject({ ...issue, text: message }),
    created,
    async (c, a) =>
      (await c.json(card + a.issueId + '/actions/comments', post({ text: a.text }))).data,
    (d) => d.id,
  ),
  archive_card: operation(
    z.strictObject(issue),
    named.extend({ closed: z.literal(true) }),
    async (c, a) => (await c.json(card + a.issueId, post({ closed: true }, 'PUT'))).data,
  ),
};
