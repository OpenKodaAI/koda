export function pdf(pageCount: number) {
  let body = '%PDF-1.4\n';
  const table = ['0000000000 65535 f '];
  function object(text: string) {
    const offset = String(body.length).padStart(10, '0');
    body += `${table.length} 0 obj\n${text}\nendobj\n`;
    table.push(`${offset} 00000 n `);
  }
  object('<< /Type /Catalog /Pages 2 0 R >>');
  const kids = Array.from({ length: pageCount }, (_, i) => `${4 + 2 * i} 0 R`).join(' ');
  object(`<< /Type /Pages /Count ${pageCount} /Kids [${kids}] >>`);
  object('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  for (let page = 1; page <= pageCount; page++) {
    object(
      `<< /Type /Page /Parent 2 0 R /Resources << /Font << /F1 3 0 R >> >> /MediaBox [0 0 600 800] /Contents ${5 + 2 * (page - 1)} 0 R >>`,
    );
    const content = `BT /F1 12 Tf 10 790 Td (Example page ${page}) Tj ET\n`;
    object(`<< /Length ${content.length} >>\nstream\n${content}endstream`);
  }
  const xref = body.length;
  return Buffer.from(
    body +
      `xref\n0 ${table.length}\n${table.join('\n')}\ntrailer << /Size ${table.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`,
  );
}
