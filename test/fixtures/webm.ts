/** Minimal EBML segment with an Opus track and optional VP8 track, one second long. */
export function webm(video = false) {
  const elem = (id: string, ...content: Buffer[]) => {
    const bytes = Buffer.concat(content);
    if (bytes.length > 126) throw new Error('short EBML lengths only');
    return Buffer.concat([Buffer.from(id, 'hex'), Buffer.from([128 + bytes.length]), bytes]);
  };
  const duration = Buffer.alloc(8);
  duration.writeDoubleBE(1000);
  const info = elem('1549a966', elem('4489', duration));
  const track = (kind: number, codec: string) =>
    elem(
      'ae',
      elem('d7', Buffer.from([kind])),
      elem('73c5', Buffer.from([kind])),
      elem('83', Buffer.from([kind])),
      elem('86', Buffer.from(codec)),
    );
  const tracks = elem('1654ae6b', track(2, 'A_OPUS'), ...(video ? [track(1, 'V_VP8')] : []));
  return Buffer.concat([
    elem('1a45dfa3', elem('4282', Buffer.from('webm'))),
    elem('18538067', info, tracks),
  ]);
}
