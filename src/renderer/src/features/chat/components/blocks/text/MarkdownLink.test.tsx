import { render, screen } from '@testing-library/react';
import { expect, it } from 'vitest';
import { ExternalMarkdownLink } from './MarkdownLink';

const reviewed = (label: string, href: string) => {
  const { unmount } = render(<ExternalMarkdownLink href={href}>{label}</ExternalMarkdownLink>);
  const link = screen.queryByRole('link');
  unmount();
  return link === null;
};
const EVIL = 'https://evil.example/login';

it.each([
  'https://github.com/acme',
  'www.github.com',
  'github.com/acme/repo',
  'github.com',
  'GitHub.com',
  'GITHUB.COM',
  'github.com.',
  '(github.com)',
  'github.com:443/acme',
  'github.com?tab=login',
  'login.bank.de',
  'paypal.info/login',
  'bank.pt/entrar',
  '10.0.0.1/admin',
  'gіthub.com',
  'git\u200bhub.com',
  'Sign in at github.com/login',
  'Sign in at https://github.com/login now',
])('R4743: the label %s names another host, so the link is reviewed', (label) => {
  expect(reviewed(label, EVIL)).toBe(true);
});

it.each([
  'v1.2',
  'v1.2/notes',
  '1.2.3.4',
  'README.md',
  'README.md#usage',
  'src/app.ts',
  'docs/setup.md',
  './run.sh',
  '.github/workflows',
  'node.js',
  'install.sh/README',
  'lib.rs/tests',
  'console.info',
  'Object.is',
  'Array.prototype.at',
  'ASP.NET',
  'System.IO',
  'e.g. this',
  'and/or',
  'Amazon.com opens a shop',
  'someone@github.com',
  'Read more',
])('R4743: the label %s names no host, so the link opens', (label) => {
  expect(reviewed(label, EVIL)).toBe(false);
});

it.each([
  ['github.com/acme', 'https://github.com/acme/repo'],
  ['github.com', 'https://www.github.com/'],
  ['www.github.com', 'https://github.com/'],
  ['GitHub.com', 'https://github.com/'],

  ['example.com:8443/x', 'https://example.com:8443/x'],
])('R4743: the label %s names the host of %s, so the link opens', (label, href) => {
  expect(reviewed(label, href)).toBe(false);
});
