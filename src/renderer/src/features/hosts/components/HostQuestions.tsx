import { useEffect } from 'react';
import { HostKeyDialog } from '../dialogs/HostKeyDialog';
import { ProxyCommandDialog } from '../dialogs/ProxyCommandDialog';
import { SignInPrompt } from '../dialogs/SignInPrompt';
import { closeQuestion, goOn, useHostQuestions } from '../lib/questions';

/**
 * The one place of this window that answers the questions of hosts (L24b §9, R5565). The shell
 * mounts it once, so a connection can be asked for from any screen.
 */
export function HostQuestions() {
  const { connecting, asked, open } = useHostQuestions();
  // Without the window nobody is there to answer.
  useEffect(() => () => useHostQuestions.setState(useHostQuestions.getInitialState(), true), []);
  const dialog = asked && {
    id: asked.at,
    target: asked.target,
    open,
    onClose: closeQuestion,
    onYes: () => goOn(asked.target),
  };
  return (
    <>
      {[...new Set(connecting)].map((id) => (
        <SignInPrompt key={id} id={id} />
      ))}
      {dialog && asked.question === 'proxy' ? (
        <ProxyCommandDialog key={asked.at} {...dialog} />
      ) : null}
      {dialog && asked.question !== 'proxy' ? <HostKeyDialog key={asked.at} {...dialog} /> : null}
    </>
  );
}
