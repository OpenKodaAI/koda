import { Download } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { Artifact, MascotSpec } from '@/domain';
import { Button, EmptyState } from '@/design-system/primitives';
import { Mascot, MascotLoader } from '@/design-system/mascots';
import { Retry } from '../../common/Retry';
import { useQuery } from '@/services';
import { Markdown } from '../../common/Markdown';
import { ChartView } from './ChartView';
import { CodeView } from './CodeView';
import { DocumentView } from './DocumentView';
import { ImageView } from './ImageView';
import { PdfView } from './PdfView';
import { SheetView } from './SheetView';
import { SlidesView } from './SlidesView';
import { WebPageView } from './WebPageView';

export interface ArtifactPreviewBodyProps {
  artifact: Artifact;
  /** The producing agent's mascot, for the loading and error states. */
  mascot?: MascotSpec;
  onDownload?: (artifact: Artifact) => void;
}

/** Loads the artifact's content and shows the viewer for its type. */
export function ArtifactPreviewBody({ artifact, mascot, onDownload }: ArtifactPreviewBodyProps) {
  const { t } = useTranslation('agents');
  const content = useQuery('artifacts.content', {
    id: artifact.id,
    version: artifact.currentVersion,
    purpose: 'viewer',
  });

  if (content.status === 'loading') {
    return (
      <MascotLoader
        variant="page"
        spec={mascot}
        label={t('viewer.loading', { name: artifact.title })}
      />
    );
  }
  if (content.status !== 'ready') return <Retry retry={content.refetch} />;
  const data = content.status === 'ready' ? content.data : undefined;
  if (!data) {
    return (
      <div className="flex flex-1 items-center justify-center p-8">
        <EmptyState
          icon={
            <Mascot
              spec={mascot ?? { seed: artifact.id, shape: 'bean', hue: 'fog', accessory: 'none' }}
              mood="error"
              size="xl"
            />
          }
          title={t('viewer.unsupportedTitle')}
          description={t('viewer.unsupportedHint', { format: artifact.extension.toUpperCase() })}
          action={
            onDownload ? (
              <Button
                variant="primary"
                icon={<Download strokeWidth={1.75} />}
                onClick={() => onDownload(artifact)}
              >
                {t('common:actions.download')}
              </Button>
            ) : undefined
          }
        />
      </div>
    );
  }

  switch (data.type) {
    case 'sheet':
      return <SheetView sheets={data.sheets} />;
    case 'pdf':
      return <PdfView pages={data.pages} />;
    case 'document':
      return <DocumentView pages={data.pages} />;
    case 'markdown':
      return (
        <div className="min-h-0 flex-1 overflow-auto bg-inset p-6">
          <article className="mx-auto max-w-3xl rounded-lg border border-line bg-raised px-10 py-8 [&_h1]:text-2xl">
            <Markdown>{data.markdown}</Markdown>
          </article>
        </div>
      );
    case 'image':
      return (
        <ImageView
          src={data.src}
          width={data.width}
          height={data.height}
          transparent={data.transparent}
          hue={data.hue}
          name={artifact.title}
        />
      );
    case 'slides':
      return <SlidesView slides={data.slides} />;
    case 'code':
      return <CodeView code={data.code} />;
    case 'page':
      return (
        <WebPageView
          id={artifact.id}
          version={artifact.currentVersion}
          blobId={data.blobId}
          omitted={data.omitted}
          url={data.url}
          blocks={data.blocks}
        />
      );
    case 'chart':
      return <ChartView name={artifact.title} labels={data.labels} series={data.series} />;
    default:
      return null;
  }
}
