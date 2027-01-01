import { useTranslation } from 'react-i18next';
import { artifactTypeIcons } from './ArtifactTypeIcon';
import { creatableTypes, type CreatableType } from './NewArtifactMenu';
import { artifactInk, artifactTint } from './thumbnail';

/** The empty state of the artifacts: one sheet per kind of file, and a click asks the agent for it. */
export function NewArtifactTiles({ onCreate }: { onCreate: (type: CreatableType) => void }) {
  const { t } = useTranslation('agents');
  return (
    <ul className="flex flex-wrap justify-center gap-3 max-sm:max-w-72">
      {creatableTypes.map((type) => {
        const Icon = artifactTypeIcons[type];
        return (
          <li key={type}>
            <button
              type="button"
              onClick={() => onCreate(type)}
              className="group flex w-20 flex-col items-center gap-2 rounded-lg p-1 text-xs font-medium text-fg-secondary outline-none hover:text-fg focus-visible:outline-2 focus-visible:outline-ring sm:w-24"
            >
              <span
                className="flex h-24 w-full items-center justify-center rounded-lg transition-transform duration-(--duration-base) ease-out group-hover:-translate-y-0.5 sm:h-28"
                style={{ background: artifactTint(type), color: artifactInk(type) }}
              >
                <Icon aria-hidden strokeWidth={1.75} className="size-6" />
              </span>
              {t(`artifacts.create.kinds.${type}`)}
            </button>
          </li>
        );
      })}
    </ul>
  );
}
