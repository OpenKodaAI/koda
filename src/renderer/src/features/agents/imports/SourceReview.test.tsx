import { render, screen, waitFor } from '@testing-library/react';
import { it, expect, vi } from 'vitest';
import type * as Services from '@/services';
import { installCrypto } from '@/services/data/test-harness';
import { initI18n } from '@/shared/i18n';
import en from '../i18n/en.json';
import ptBR from '../i18n/pt-BR.json';
import { SkillApprovalReview, SourceReview } from './SourceReview';

const proposals = vi.hoisted(() => ({ read: vi.fn(), query: vi.fn(), layer: vi.fn() }));
vi.mock('@/services', async (importOriginal) => ({
  ...(await importOriginal<typeof Services>()),
  readQuery: proposals.read,
  useQuery: proposals.query,
  useDataLayer: proposals.layer,
}));

installCrypto();
initI18n({ agents: { en, 'pt-BR': ptBR } }, 'en');
const skill = {
  name: 'run',
  title: 'Run',
  description: 'Use for tests',
  instructions: '<!-- hidden -->',
  tools: [],
  secretDetected: false,
  files: [
    {
      name: 'helper.txt',
      script: true,
      text: '<b>not HTML</b>',
      sizeBytes: 15,
      sha256: '0'.repeat(64),
    },
    { name: 'icon.png', script: false, sizeBytes: 381, sha256: '9'.repeat(64) },
  ],
};
it('L12 AC 26: requires a complete plain source review before script trust', async () => {
  const { container } = render(<SourceReview skill={skill} trusted={false} trust={vi.fn()} />);
  const checkbox = screen.getByRole('checkbox');
  expect(checkbox).toBeDisabled();
  await waitFor(() => expect(checkbox).toBeEnabled());
  expect(screen.getByText('<!-- hidden -->')).toBeVisible();
  expect(screen.getByText('<b>not HTML</b>')).toBeVisible();
  expect(container.querySelector('b')).toBeNull();
  expect(screen.getByText('381 B · SHA-256 ' + '9'.repeat(64))).toBeVisible();
});
it('keeps a sanitized source untrusted', async () => {
  render(
    <SourceReview skill={{ ...skill, secretDetected: true }} trusted={false} trust={vi.fn()} />,
  );
  await screen.findByText('<b>not HTML</b>');
  expect(screen.getByRole('checkbox')).toBeDisabled();
});

it('L12 AC 18: a decision displays the exact proposed source and never enables script trust', async () => {
  const id = 'skl_01JM0CK0000000000000000001',
    approvalId = 'apr_01JM0CK0000000000000000001';
  const text = '<b>revise</b>';
  proposals.layer.mockReturnValue({ target: 'desktop' });
  proposals.query.mockReturnValue({
    status: 'ready',
    data: {
      ...skill,
      id,
      version: 2,
      files: [{ name: 'helper.txt', script: true, sizeBytes: text.length }],
    },
  });
  proposals.read.mockResolvedValue({ text });
  const { container } = render(<SkillApprovalReview id={id} approvalId={approvalId} />);
  expect(await screen.findByText(text)).toBeVisible();
  expect(container.querySelector('b')).toBeNull();
  expect(screen.queryByRole('checkbox')).toBeNull();
  expect(proposals.query).toHaveBeenCalledWith('skills.get', { id, approvalId }, { enabled: true });
  expect(proposals.read).toHaveBeenCalledWith('skills.file', {
    id,
    approvalId,
    path: 'helper.txt',
  });
  expect(screen.getByText(/13 B · SHA-256 [a-f0-9]{64}/)).toBeVisible();
});
