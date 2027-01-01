import { Markdown } from '../../common/Markdown';

export interface MarkdownThumbProps {
  markdown: string;
}

/** A markdown file, rendered, on a plain sheet in the app's own theme. */
export function MarkdownThumb({ markdown }: MarkdownThumbProps) {
  return (
    <div
      className="absolute overflow-hidden rounded-md bg-surface px-9 py-7 shadow-md"
      style={{ left: 72, top: 40, width: 368, height: 440 }}
    >
      <Markdown className="text-base [&_h1]:text-2xl [&_h1]:font-semibold [&_h2]:text-lg [&_table]:my-2 [&_table]:w-full [&_td]:border-t [&_td]:border-line [&_td]:py-1 [&_td]:pr-3 [&_th]:pr-3 [&_th]:pb-1 [&_th]:text-left [&_th]:font-medium [&_th]:text-fg">
        {markdown}
      </Markdown>
    </div>
  );
}
