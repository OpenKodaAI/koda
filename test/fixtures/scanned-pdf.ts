// Synthetic pages can independently omit the text layer, including all pages of a scan.
function headers(count: number) {
  return [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Count ' +
      count +
      ' /Kids [' +
      Array.from({ length: count }, (_, i) => 4 + i + ' 0 R').join(' ') +
      '] >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
}
export function pdf(count: number, blank = 0) {
  const objects = headers(count);
  for (let p = 0; p < count; p++)
    objects.push(
      '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 210 270] /Resources << /Font << /F1 3 0 R >> >> /Contents ' +
        (4 + count + p) +
        ' 0 R >>',
    );
  for (let p = 0; p < count; p++) {
    const stream =
      p < blank ? '0 0 10 10 re f' : 'BT /F1 12 Tf 20 120 Td (Postal page ' + (p + 1) + ') Tj ET';
    objects.push('<< /Length ' + stream.length + ' >>\nstream\n' + stream + '\nendstream');
  }
  return assemble(objects);
}
function assemble(objects: string[], bytes?: number) {
  let data = '%PDF-1.4\n',
    xref = 'xref\n0 ' + (objects.length + 1) + '\n0000000000 65535 f \n';
  for (const [i, s] of objects.entries()) {
    xref += String(data.length).padStart(10, '0') + ' 00000 n \n';
    data += i + 1 + ' 0 obj\n' + s + '\nendobj\n';
  }
  const trailer = (offset: number) =>
    xref +
    'trailer\n<< /Size ' +
    (objects.length + 1) +
    ' /Root 1 0 R >>\nstartxref\n' +
    offset +
    '\n%%EOF\n';
  if (bytes) data = data.padEnd(bytes - trailer(data.length).length, '\n');
  return Buffer.from(data + trailer(data.length), 'latin1');
}
// One text layer and one uncompressed chart per page. M8 reuses the same
// 20 MB input alongside streaming sessions and a report query (L27 B14).
export function reportPdf() {
  const pages = 100;
  const objects = headers(pages);
  for (let i = 0; i < pages; i++)
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> /XObject << /Plot ${4 + 2 * pages + i} 0 R >> >> /Contents ${4 + pages + i} 0 R >>`,
    );
  for (let i = 0; i < pages; i++) {
    const lines = Array.from(
      { length: 26 },
      (_, n) =>
        `(Postal region ${i + 1} day ${n + 1} called for ${113 + i * n} parcels. Recheck the total after sorting.) Tj T*`,
    );
    const stream = [
      'q 320 0 0 330 145 44 cm /Plot Do Q',
      'BT /F1 10 Tf 32 748 Td 13 TL',
      `(District${String(i + 1).padStart(3, '0')}) Tj T*`,
      ...lines,
      'ET',
    ].join('\n');
    objects.push(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
  }
  const width = 428,
    height = 460;
  for (let i = 0; i < pages; i++) {
    const pixels = Buffer.alloc(width * height);
    for (let k = 0; k < pixels.length; k++) {
      const bar = Math.floor((k % width) / 18);
      pixels[k] = k / width < ((bar + 1) * (i + 31)) % height ? 240 : 32 + bar * 7;
    }
    objects.push(
      `<< /Type /XObject /Subtype /Image /Width ${width} /Height ${height} /BitsPerComponent 8 /ColorSpace /DeviceGray /Length ${pixels.length} >>\nstream\n${pixels.toString('latin1')}\nendstream`,
    );
  }
  return assemble(objects, 20_000_000);
}
