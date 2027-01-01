/**
 * What the Core itself says in a chat. A person there has no Koda whose locale files could turn a
 * key into a sentence, so the text is here, in the language of the owner's app (R4302). A test keeps
 * it equal to the locale files.
 */

const NOTICES = {
  en: {
    slow_down: 'You are sending messages too fast. Wait some time, then send your message again.',
    paused_notice:
      'All agents are stopped now. Nobody will answer this message. Send it again later.',
    voice_not_transcribed: '{{name}} was not transcribed. The agent received only the audio file.',
    file_too_large: '{{name}} is too large, so the agent did not receive it.',
    file_no_space: 'There is no space left for {{name}}, so the agent did not receive it.',
    file_unavailable: '{{name}} could not be downloaded, so the agent did not receive it.',
    paired: 'You can now talk to {{agent}} here.',
    code_exposed:
      'This code no longer works, because everybody here can read it. Make a new code in Koda and send it to me in a private chat.',
  },
  'pt-BR': {
    slow_down:
      'Você está enviando mensagens rápido demais. Espere um pouco e envie sua mensagem de novo.',
    paused_notice:
      'Todos os agentes estão parados agora. Ninguém vai responder a esta mensagem. Envie de novo mais tarde.',
    voice_not_transcribed:
      '{{name}} não foi transcrito. O agente recebeu apenas o arquivo de áudio.',
    file_too_large: '{{name}} é grande demais, por isso o agente não recebeu o arquivo.',
    file_no_space: 'Não há espaço para {{name}}, por isso o agente não recebeu o arquivo.',
    file_unavailable: 'Não foi possível baixar {{name}}, por isso o agente não recebeu o arquivo.',
    paired: 'Agora você pode falar com {{agent}} por aqui.',
    code_exposed:
      'Este código não funciona mais, porque todos aqui podem ler. Crie outro código no Koda e envie para mim em uma conversa privada.',
  },
} as const;

export type NoticeKey = keyof (typeof NOTICES)['en'];
export type NoticeLocale = keyof typeof NOTICES;
export const NOTICE_KEYS = Object.keys(NOTICES.en) as NoticeKey[];

/** One pass over the text, so a value that looks like a placeholder stays what it is. */
export function noticeText(
  locale: NoticeLocale,
  key: NoticeKey,
  params: Readonly<Record<string, string>> = {},
): string {
  return NOTICES[locale][key].replace(/\{\{(\w+)\}\}/g, (all, name: string) => params[name] ?? all);
}
