// Only structured media slots are owners. The file of a `render_block` names its bytes by their id
// and belongs to its message as a picture does (R5580). A digest in text, a URL or action has no authority.
const imageFields = [
  ['images', 'images', 'src'],
  ['cards', 'cards', 'image'],
  ['links', 'links', 'image'],
  ['links', 'links', 'favicon'],
  ['link', '', 'image'],
  ['link', '', 'favicon'],
  ['file', '', 'blobId'],
  ['service', 'items', 'image'],
] as const;

function slots(filter: string) {
  return imageFields
    .map(([type, array, field]) => {
      const item = array ? 'i' : 'b';
      const nested = array ? `, json_each(b.value, '$.${array}') i` : '';
      const value = `${item}.value->>'${field}'`;
      const src = field === 'blobId' ? `'koda-blob://'||(${value})` : value;
      return `select m.id,m.conversation_id,m.session_id,m.run_id,b.key idx,${src} src
      from messages m,json_each(m.blocks) b${nested}
      where ${filter} m.status<>'deleted' and b.type='object'
        and b.value->>'type'='${type}' and ${item}.type='object'`;
    })
    .join(' union all ');
}

const suffixes = [
  '',
  '?d=thumbnail',
  '?d=display-image',
  '?derivative=thumbnail',
  '?derivative=display-image',
]
  .flatMap((value) => [`'${value}'`, `'/${value}'`])
  .join(',');

// The live lookup and the read-only reconciliation worker share this projection. Use a bound
// message in the writer, since rebuilding every conversation for each appended block is costly.
export function imageQuery(single = false) {
  return `select id||':'||idx owner_id,substr(src,13,68) blob_id,conversation_id scope,
    1 visible,session_id,run_id,idx from (${slots(single ? 'm.id=@message and ' : '')})
    where substr(src,1,16)='koda-blob://blb_' and length(src)>=80
      and substr(src,17,64) not glob '*[^0-9a-f]*'
      and substr(src,81) in (${suffixes})`;
}
