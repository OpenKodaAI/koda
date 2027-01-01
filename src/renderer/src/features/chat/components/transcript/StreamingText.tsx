import { Caret } from '@/design-system/motion';

export interface StreamingTextProps {
  text: string;
}

/** Text arriving token by token, with a blinking caret after the last word. */
export function StreamingText({ text }: StreamingTextProps) {
  const paragraphs = text.split(/\n{2,}/);
  return (
    <div className="flex flex-col gap-3 text-base text-fg">
      {paragraphs.map((paragraph, index) => (
        <p key={index} className="whitespace-pre-wrap">
          {paragraph}
          {index === paragraphs.length - 1 ? <Caret /> : null}
        </p>
      ))}
    </div>
  );
}
