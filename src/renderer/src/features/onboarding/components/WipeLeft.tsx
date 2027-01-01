import { useTranslation } from 'react-i18next';
import { Link } from '@/design-system/primitives';
import { useQuery } from '@/services';
import { leftAfterWipe, type Left } from '../lib/wipe-left';

/** After "Delete everything": what the person still has to end by hand (L02 §5.11 step 9). */
export function WipeLeft() {
  const left = leftAfterWipe(useQuery('audit.list', {}).data?.items ?? []);
  return left.length === 0 ? null : <LeftList left={left} />;
}

function LeftList({ left }: { left: Left[] }) {
  const { t } = useTranslation('onboarding');
  const brands = useQuery('integrations.list', {}).data ?? [];
  const nameOf = ({ name, integrationId, url }: Left) =>
    brands.find(({ id }) => id === integrationId)?.name ??
    integrationId ??
    (url === undefined ? name : new URL(url).hostname);
  return (
    <section
      aria-label={t('left.title')}
      className="w-full max-w-md rounded-lg border border-line bg-surface p-4 text-left"
    >
      <h2 className="text-sm font-medium text-fg">{t('left.title')}</h2>
      <ul className="mt-2 flex max-h-40 list-disc flex-col gap-1 overflow-y-auto pl-4 text-sm text-fg-secondary">
        {left.map((item) => (
          <li key={item.key}>
            {t(`left.${item.text}`, { name: nameOf(item) })}
            {item.url === undefined ? null : (
              <>
                {' '}
                <Link external href={item.url}>
                  {t('left.open')}
                </Link>
              </>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
