import { Folder } from 'lucide-react';
import { Timestamp } from '@/design-system/primitives';
import { cn } from '@/shared/lib/cn';
import { formatBytes } from '@/shared/lib/format';
import { FileMark } from '../../simple/FileMark';
import { fileKind } from '../../simple/file-kind';
import { useBlocksT } from '../../use-blocks-t';
import { namesOf, textOf } from '../item-facts';
import { Fact, Facts } from '../parts/Facts';
import { IconTile } from '../parts/IconTile';
import { ItemFrame } from '../parts/ItemFrame';
import { hasImage, ItemImage, ZoomImage } from '../parts/ItemImage';
import { ItemState } from '../parts/ItemState';
import { ItemText } from '../parts/ItemText';
import { ItemTitle } from '../parts/ItemTitle';
import type { ServiceItemProps } from '../service-card';

/** A file or a folder: its format, its size, when it changed and where it is. */
export function FileItem({ item, detail }: ServiceItemProps) {
  const { t, i18n } = useBlocksT();
  const { title, mime = '', sizeBytes, at, place, folder } = item;
  const pictured = hasImage(item);
  const text = textOf(item);
  const [owner] = namesOf(item, 'owner', 'author');
  const kind = fileKind(mime, title);

  return (
    <ItemFrame
      item={item}
      detail={detail}
      lead={
        folder ? (
          <IconTile icon={Folder} detail={detail} className={cn(!detail && 'size-9')} />
        ) : pictured && !detail ? (
          <ItemImage item={item} variant="thumb" className="size-9 shrink-0 rounded-md" />
        ) : (
          <FileMark name={title} mime={mime} size={detail ? 'lg' : 'md'} />
        )
      }
      cover={
        detail && pictured ? <ZoomImage item={item} className="aspect-[16/9] w-full" /> : undefined
      }
    >
      <ItemTitle item={item} detail={detail} />
      <Facts>
        {item.state ? <ItemState state={item.state} /> : null}
        {folder ? (
          <span>{t('service.folder')}</span>
        ) : kind !== 'other' ? (
          <span>{t(`file.kind.${kind}`)}</span>
        ) : null}
        {sizeBytes === undefined ? null : <span>{formatBytes(sizeBytes, i18n.language)}</span>}
        {at ? <Timestamp date={at} /> : null}
        {place ? <Fact icon={<Folder strokeWidth={1.75} aria-hidden />}>{place}</Fact> : null}
        {owner ? <Fact>{owner}</Fact> : null}
      </Facts>
      {detail && text ? <ItemText text={text} detail /> : null}
    </ItemFrame>
  );
}
