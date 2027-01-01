import {
  ChartColumn,
  FileCode2,
  FileText,
  FileType2,
  Globe,
  Image,
  Presentation,
  Sheet,
  type LucideIcon,
} from 'lucide-react';
import type { Artifact, ArtifactType } from '@/domain';
import { BrandIcon, type IntegrationBrand } from '@/design-system/brands';
import { cn } from '@/shared/lib/cn';

export const artifactTypeIcons: Record<ArtifactType, LucideIcon> = {
  document: FileText,
  pdf: FileType2,
  markdown: FileText,
  sheet: Sheet,
  slides: Presentation,
  image: Image,
  chart: ChartColumn,
  code: FileCode2,
  page: Globe,
};

/** Real product logos for office formats; other types fall back to a neutral glyph. */
const formatBrands: Partial<Record<`${Artifact['source']}:${ArtifactType}`, IntegrationBrand>> = {
  'google:sheet': 'google-sheets',
  'google:document': 'google-docs',
  'google:slides': 'google-slides',
  'microsoft:sheet': 'excel',
  'microsoft:document': 'word',
  'microsoft:slides': 'powerpoint',
};

export interface ArtifactTypeIconProps {
  artifact: Pick<Artifact, 'type' | 'source'>;
  size?: number;
  /** Draw product logos in their own colours. */
  color?: boolean;
  className?: string;
}

/** The file's format mark: the product logo for Google and Microsoft files, else a type glyph. */
export function ArtifactTypeIcon({
  artifact,
  size = 14,
  color = false,
  className,
}: ArtifactTypeIconProps) {
  const brand = formatBrands[`${artifact.source}:${artifact.type}`];
  if (brand)
    return <BrandIcon brand={brand} size={size} label={null} color={color} className={className} />;
  const Icon = artifactTypeIcons[artifact.type];
  return (
    <Icon
      strokeWidth={1.75}
      aria-hidden
      className={cn('shrink-0', className)}
      style={{ width: size, height: size }}
    />
  );
}
