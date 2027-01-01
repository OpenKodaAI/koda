import { ArrowUpRight } from 'lucide-react';
import { Button } from '@/design-system/primitives';

export interface ExternalLinkProps {
  href: string;
  label: string;
}

/** A small ghost button that opens a web page in the browser. */
export function ExternalLink({ href, label }: ExternalLinkProps) {
  return (
    <Button
      asChild
      size="sm"
      variant="ghost"
      iconRight={<ArrowUpRight strokeWidth={1.75} className="size-3.5" />}
    >
      <a href={href} target="_blank" rel="noreferrer">
        {label}
      </a>
    </Button>
  );
}
