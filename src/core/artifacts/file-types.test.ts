import { expect, it } from 'vitest';
import { classify, openAction, safeName } from './file-types';

it('L14 AC 19: classifies only supported extensions with matching bytes', () => {
  expect(classify('budget.chart.json', 'application/json')).toMatchObject({
    type: 'chart',
    kind: 'image',
    source: 'plain',
  });
  expect(classify('report.xlsx', 'application/zip')).toMatchObject({
    type: 'sheet',
    source: 'microsoft',
  });
  expect(classify('dataset.gsheet', 'text/plain')).toMatchObject({
    type: 'sheet',
    source: 'google',
  });
  expect(classify('page.HTML', 'text/html')).toMatchObject({ type: 'page', extension: 'html' });
  expect(classify('runner.sh', 'text/x-shellscript')).toMatchObject({ type: 'code' });
  expect(classify('untrusted.md', 'application/pdf')).toBeNull();
  expect(classify('photo.png', 'image/svg+xml')).toBeNull();
  expect(classify('photo.png', 'application/octet-stream')).toBeNull();
  expect(classify('malware.exe', 'application/x-msdownload')).toBeNull();
  expect(classify('x.unknown', 'text/plain')).toBeNull();
});
it('L14 AC 31: never opens script extensions, SVG, shebangs or executable magic by file association', () => {
  for (const name of ['a.js', 'a.py', 'a.rb', 'a.sh', 'a.ps1', 'a.svg'])
    expect(openAction(name, name.endsWith('.svg') ? 'image/svg+xml' : 'text/plain', false)).toBe(
      'reveal',
    );
  expect(openAction('a.txt', 'text/plain', true)).toBe('reveal');
  expect(openAction('a.txt', 'application/x-msdownload', false)).toBe('reveal');
  expect(openAction('a.pdf', 'application/pdf', false)).toBe('open');
  expect(openAction('a.json', 'application/json', false)).toBe('open');
  expect(openAction('index.html', 'text/html', false)).toBe('confirm');
  expect(openAction('a.gdoc', 'text/plain', false)).toBe('url');
});
it('rejects cross-platform invalid artifact basenames and overlong UTF-8', () => {
  for (const name of [
    '',
    './foo.md',
    'x\\y.md',
    'a\u0000.txt',
    'out ',
    'a.',
    'con.txt',
    'COM2.js',
    'lpt9.log',
    'CONIN$.x',
    'stream:child',
    '™'.repeat(86),
  ])
    expect(safeName(name)).toBe(false);
  expect(safeName('Plan 1.md')).toBe(true);
});
