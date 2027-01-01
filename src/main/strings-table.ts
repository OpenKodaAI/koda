const RESTORE_EN =
  'Koda restarts and replaces your current data with the backup. You lose changes made since the backup. You will need to grant permissions again for trusted folders, always-allow rules and security acknowledgements.';
const RESTORE_PT_BR =
  'O Koda reinicia e substitui seus dados atuais pelo backup. Você perderá as alterações feitas desde o backup. Será preciso conceder as permissões novamente para pastas confiáveis, regras de permissão permanente e confirmações de segurança.';

/**
 * The strings main shows itself: its own windows and dialogs (L01 §4.1, §5.1, §5.5) and the native
 * dialogs the Core asks for over the host bridge (`os.confirm`, `os.pick*`), whose keys arrive as
 * `titleKey`/`detailKey`. Main cannot rely on the renderer for them. Keys and wording equal the
 * renderer locales (`{{x}}` there is `{x}` here); `test/i18n/message-keys.test.ts` checks both.
 */
export const MAIN_STRINGS_EN = {
  // Supervisor windows and dialogs (L01 §4.1, §5.1, §5.5)
  'shell.quit.title': 'Agents are still working',
  'shell.quit.detail': 'Quitting stops them. You can keep Koda running in the background instead.',
  'shell.quit.stop': 'Stop agents and quit',
  'shell.quit.keepRunning': 'Keep running in background',
  'shell.quit.cancel': 'Cancel',
  'shell.quit.answersUnconfirmed': 'Koda could not confirm delivery. Pending answers may be lost.',
  'shell.quit.leaveAnyway': 'Leave anyway',
  'shell.confirm.yes': 'Continue',
  'shell.confirm.no': 'Cancel',
  'shell.tray.idle': 'No agent is working',
  'shell.tray.running_one': '{count} run in progress',
  'shell.tray.running_other': '{count} runs in progress',
  'shell.tray.waiting_one': '{count} run waits for you',
  'shell.tray.waiting_other': '{count} runs wait for you',
  'shell.tray.paused': 'Kill switch on: every agent is paused',
  'shell.tray.controlling': 'An agent controls this computer',
  'shell.tray.open': 'Open Koda',
  'shell.tray.pause': 'Pause every agent',
  'shell.tray.quit': 'Quit Koda',
  'shell.updating': 'Updating your data…',
  'shell.windowFailed.title': 'The window of Koda keeps closing by itself',
  'shell.windowFailed.detail':
    'Your agents and your data are not affected. If this happens again, restart the computer or install the newest version of Koda.',
  'shell.windowFailed.open': 'Open again',
  'shell.windowFailed.quit': 'Quit',
  'shell.noSandbox.title': 'Koda cannot start safely here',
  'shell.noSandbox.detail':
    'This system does not let the AppImage of Koda make user namespaces. Without them the pages in Koda would run without a sandbox. Install the .deb package, or add an AppArmor profile for this file.',
  'shell.noSandbox.open': 'Open the instructions',
  'shell.coreFailed.title': 'Koda could not start',
  'shell.coreFailed.detail': 'Koda’s engine stopped working ({code}). You can try again.',
  'shell.coreFailed.detailNoRetry':
    'Koda’s engine could not start ({code}). Trying again will not help; the logs have the details.',
  'shell.coreFailed.restart': 'Restart',
  'shell.coreFailed.restore': 'Restore backup',
  'shell.coreFailed.openLogs': 'Open logs',
  'shell.coreFailed.quit': 'Quit',
  'shell.coreFailed.goBack': 'Go back to Koda {version}',
  'shell.goBack.title': 'Go back to Koda {version}?',
  'shell.goBack.detail':
    'You lose everything that was written since {date}: messages, runs, tasks and settings. Koda takes the copy that it made before the update ({size}) and keeps the current data as a backup. After that you install Koda {version} again.',
  'shell.goBack.confirm': 'Go back',
  'shell.goBack.failed': 'Koda could not go back',
  'shell.goBack.failedDetail': 'Your data is as it was. The logs have the details.',
  'shell.goBack.stepsTitle': 'Install the earlier version to continue',
  'shell.goBack.stepsDarwin':
    'Your data is as it was before the update. Download Koda {version}, drag it to Applications in place of this version, and open it.',
  'shell.goBack.stepsWin32':
    'Your data is as it was before the update. Download the installer of Koda {version} and run it. It replaces this version.',
  'shell.goBack.stepsAppImage':
    'Your data is as it was before the update. Download the AppImage of Koda {version}, make it executable and start it in place of this one.',
  'shell.goBack.stepsDeb':
    'Your data is as it was before the update. Download the package of Koda {version} and install it with “sudo apt install --allow-downgrades ./<file>”.',
  'shell.goBack.open': 'Open download page',
  'shell.goBack.stay': 'Keep this version',
  'shell.blocked.title': 'This data folder is in use',
  'shell.blocked.detail': 'This data folder is in use by koda-core (pid {pid}).',
  'shell.blocked.retry': 'Retry',
  'shell.blocked.stop': 'Stop koda-core',
  'shell.blocked.quit': 'Quit',
  'shell.blocked.stopConfirm': 'Stop koda-core (pid {pid})? Its clients will be disconnected.',
  // Native confirmations the Core asks for through `os.confirm` (L02 §3, L03 §3)
  'artifact.confirm.workbook.title': 'Open this workbook in another app?',
  'artifact.confirm.workbook.detail':
    'This file can contain macros. Only open it if you trust the source.',
  'storage.confirm.restore.title': 'Restore this backup?',
  'storage.confirm.restore.detail': RESTORE_EN,
  // The same, when the permissions of the backup come back (L03 §5.14, AC 39)
  'storage.confirm.restore_kept.detail':
    'Koda restarts and replaces your current data with the backup. You lose changes made since the backup. Your permissions go back to what they were then. None of them allows more than now. Devices to pair again: {devices}.',
  'storage.confirm.restore_wider.detail':
    'Koda restarts and replaces your current data with the backup. You lose changes made since the backup. Your permissions go back to what they were then, and these allow more than now.\nAlways-allow rules: {rules}\nTrusted folders: {folders}\nOther settings: {other}\nDevices to pair again: {devices}',
  // The same, when the restore takes devices away (L02 §4.4 step 7, L24 §5.13)
  'remote.restore_revokes_one': `${RESTORE_EN} {count} device will have to be paired again.`,
  'remote.restore_revokes_other': `${RESTORE_EN} {count} devices will have to be paired again.`,
  'storage.confirm.delete_backup.title': 'Delete this backup?',
  'storage.confirm.delete_backup.detail':
    "The backup file is removed from this computer. This can't be undone.",
  'storage.confirm.export.title': 'Export all your data?',
  'storage.confirm.export.detail':
    'The archive holds your conversations, which may contain secrets you pasted. Keep it somewhere safe.',
  'storage.confirm.import.title': 'Import this archive?',
  'storage.confirm.import.detail':
    "Koda restarts and replaces your current data with the archive's contents.",
  'privacy.export_folder_title': 'Choose a folder for the diagnostics',
  'privacy.export_dumps_title': 'Include the crash dumps?',
  'privacy.export_dumps_risk':
    'Crash dumps can contain passwords, API keys and conversation text and are not redacted. Give this file only to people you trust.',
  'privacy.remove_title': 'Prepare the removal of Koda?',
  'privacy.remove_and_wipe':
    'Koda cancels its wake-ups, leaves the login items, ends its access to your services and deletes all of its data on this computer. You cannot undo this.',
  'privacy.remove_keep_data':
    'Koda cancels its wake-ups and leaves the login items. Your data stays on this computer.',
  'storage.confirm.wipe.title': 'Delete all Koda data?',
  'storage.confirm.wipe.detail':
    "Every agent, conversation, setting and secret is deleted from this computer and Koda starts over. This can't be undone.",
  // L03 §5.14 "Anchor unreadable": "Confirm these permissions" (guardrails.reviewIntegrity)
  'guardrails.anchor_unconfirmed.title': 'Confirm these permissions',
  'guardrails.anchor_unconfirmed.stricter_removed':
    'Settings that were stricter than the defaults (an engaged kill switch, ask rules, lower modes and budgets, extra denied paths) may have been removed; check them.',
  'vault.reset.confirm_title': 'Reset the vault?',
  'vault.reset.confirm_detail':
    "Every saved secret becomes unusable and must be entered again. This can't be undone.",
  'artifact.confirm.page.title': 'Open {path} in your browser?',
  'artifact.confirm.page.detail': 'This page runs outside Koda, with network access.',
  'artifact.save.title': 'Save a copy',
  'secrets.reveal.confirm_title': 'Show this secret?',
  'secrets.reveal.confirm_detail': 'The value appears on screen. Make sure nobody is looking.',
  'secrets.copy.confirm_title': 'Copy this secret?',
  'secrets.copy.confirm_detail':
    'The value is copied to the clipboard and cleared from it shortly after.',
  // The opt-in to `uinput` (L23 §5.4)
  'computer.desktop.uinput_title':
    'Let Koda control this computer without the desktop’s permission dialog?',
  'computer.desktop.uinput_warning':
    'Koda creates a virtual mouse and keyboard. Their input reaches every window, including password prompts and the lock screen. Koda needs access to /dev/uinput and does not change your permissions.',
  // "Allow on hosts" for a sign-in (L03 §5.3)
  'computer.vault_on_host_title': 'Let your hosts use the sign-in “{label}”?',
  'computer.vault_on_host_risk':
    'A host that is compromised can keep this password. Turn this on only for hosts you control.',
  // Folder pickers (`os.pickFolder`, L26 §3); renderer namespace `settings`
  'settings.chooseFolder.workspace': 'Choose the workspace folder',
  'settings.chooseFolder.worktrees': 'Choose the folder for worktrees',
  'settings.chooseFolder.projects': 'Choose the projects folder',
  // Notifications (`notify.show`, L25 §5.9); other inbox keys come from the renderer's files
  'inbox.deferred_needs_user': 'A change from {host} waits for you',
  'inbox.deferred_worker': '{host} asked for a worker while it was offline. Run it now?',
  'inbox.task_push_pending': 'Changes to {key} wait for you before Koda sends them to {source}',
  'inbox.task_push_dropped': 'Koda dropped changes to {key} that waited 30 days for {source}',
  'inbox.task_sync_conflict': '{key} changed in Koda and in {source}',
  'inbox.task_handoff': '{agent} was given {key} and waits for you to start it',
  'inbox.task_assigned_on_import': '{key} from {source} was assigned to {agent}',
  'inbox.routing_failed': 'Koda could not choose an agent for {key}. Open the task and assign one.',
  'inbox.task_source_stopped': 'Task sync with {source} stopped for {scope}',
  'inbox.mention': '{agent} mentioned you in {place}',
  'inbox.task_mention': '{agent} mentioned you in a comment on {key}',
  'inbox.rule_pending': 'Confirm the rule for {agent} that a device asked for',
  'inbox.run_finished': '{agent} finished',
  'inbox.detached_worker_finished': 'A background worker of {agent} finished',
  'inbox.events_failing': 'Koda cannot receive events of {resource} from {integration}',
  'inbox.subscription_failing': 'The event subscription of {resource} on {integration} is failing',
  'notify.many': 'More updates in your inbox: {count}',
  'notify.test.needs_you': 'Test: an agent needs you',
  'notify.test.finished': 'Test: work finished',
  'notify.test.failed': 'Test: something failed',
  'notify.test.mentions': 'Test: you were mentioned',
} as const;

export type MainStringKey = keyof typeof MAIN_STRINGS_EN;

export const MAIN_STRINGS_PT_BR: Record<MainStringKey, string> = {
  // Supervisor windows and dialogs (L01 §4.1, §5.1, §5.5)
  'shell.quit.title': 'Os agentes ainda estão trabalhando',
  'shell.quit.detail': 'Sair vai interrompê-los. Você pode manter o Koda rodando em segundo plano.',
  'shell.quit.stop': 'Parar agentes e sair',
  'shell.quit.keepRunning': 'Manter em segundo plano',
  'shell.quit.cancel': 'Cancelar',
  'shell.quit.answersUnconfirmed':
    'O Koda não conseguiu confirmar o envio. As respostas pendentes podem ser perdidas.',
  'shell.quit.leaveAnyway': 'Sair mesmo assim',
  'shell.confirm.yes': 'Continuar',
  'shell.confirm.no': 'Cancelar',
  'shell.tray.idle': 'Nenhum agente está trabalhando',
  'shell.tray.running_one': '{count} execução em andamento',
  'shell.tray.running_other': '{count} execuções em andamento',
  'shell.tray.waiting_one': '{count} execução espera por você',
  'shell.tray.waiting_other': '{count} execuções esperam por você',
  'shell.tray.paused': 'Interruptor ligado: todos os agentes estão pausados',
  'shell.tray.controlling': 'Um agente controla este computador',
  'shell.tray.open': 'Abrir o Koda',
  'shell.tray.pause': 'Pausar todos os agentes',
  'shell.tray.quit': 'Sair do Koda',
  'shell.updating': 'Atualizando seus dados…',
  'shell.windowFailed.title': 'A janela do Koda fecha sozinha',
  'shell.windowFailed.detail':
    'Seus agentes e seus dados não foram afetados. Se acontecer de novo, reinicie o computador ou instale a versão mais nova do Koda.',
  'shell.windowFailed.open': 'Abrir de novo',
  'shell.windowFailed.quit': 'Sair',
  'shell.noSandbox.title': 'O Koda não consegue iniciar com segurança aqui',
  'shell.noSandbox.detail':
    'Este sistema não deixa o AppImage do Koda criar namespaces de usuário. Sem eles, as páginas do Koda rodariam sem sandbox. Instale o pacote .deb ou adicione um perfil do AppArmor para este arquivo.',
  'shell.noSandbox.open': 'Abrir as instruções',
  'shell.coreFailed.title': 'O Koda não conseguiu iniciar',
  'shell.coreFailed.detail':
    'O motor do Koda parou de funcionar ({code}). Você pode tentar de novo.',
  'shell.coreFailed.detailNoRetry':
    'O motor do Koda não conseguiu iniciar ({code}). Tentar de novo não vai resolver; os registros têm os detalhes.',
  'shell.coreFailed.restart': 'Reiniciar',
  'shell.coreFailed.restore': 'Restaurar backup',
  'shell.coreFailed.openLogs': 'Abrir registros',
  'shell.coreFailed.quit': 'Sair',
  'shell.coreFailed.goBack': 'Voltar ao Koda {version}',
  'shell.goBack.title': 'Voltar ao Koda {version}?',
  'shell.goBack.detail':
    'Você perde tudo o que foi escrito desde {date}: mensagens, execuções, tarefas e configurações. O Koda usa a cópia que fez antes da atualização ({size}) e guarda os dados atuais como backup. Depois disso, você instala o Koda {version} de novo.',
  'shell.goBack.confirm': 'Voltar',
  'shell.goBack.failed': 'O Koda não conseguiu voltar',
  'shell.goBack.failedDetail': 'Seus dados estão como antes. Os registros têm os detalhes.',
  'shell.goBack.stepsTitle': 'Instale a versão anterior para continuar',
  'shell.goBack.stepsDarwin':
    'Seus dados estão como antes da atualização. Baixe o Koda {version}, arraste-o para Aplicativos no lugar desta versão e abra-o.',
  'shell.goBack.stepsWin32':
    'Seus dados estão como antes da atualização. Baixe o instalador do Koda {version} e execute-o. Ele substitui esta versão.',
  'shell.goBack.stepsAppImage':
    'Seus dados estão como antes da atualização. Baixe o AppImage do Koda {version}, torne-o executável e inicie-o no lugar deste.',
  'shell.goBack.stepsDeb':
    'Seus dados estão como antes da atualização. Baixe o pacote do Koda {version} e instale-o com “sudo apt install --allow-downgrades ./<arquivo>”.',
  'shell.goBack.open': 'Abrir página de download',
  'shell.goBack.stay': 'Manter esta versão',
  'shell.blocked.title': 'Esta pasta de dados está em uso',
  'shell.blocked.detail': 'Esta pasta de dados está em uso pelo koda-core (pid {pid}).',
  'shell.blocked.retry': 'Tentar de novo',
  'shell.blocked.stop': 'Parar koda-core',
  'shell.blocked.quit': 'Sair',
  'shell.blocked.stopConfirm':
    'Parar o koda-core (pid {pid})? Os clientes dele serão desconectados.',
  // Native confirmations the Core asks for through `os.confirm` (L02 §3, L03 §3)
  'artifact.confirm.workbook.title': 'Abrir esta planilha em outro aplicativo?',
  'artifact.confirm.workbook.detail':
    'Este arquivo pode conter macros. Abra apenas se você confia na origem.',
  'storage.confirm.restore.title': 'Restaurar este backup?',
  'storage.confirm.restore.detail': RESTORE_PT_BR,
  // The same, when the permissions of the backup come back (L03 §5.14, AC 39)
  'storage.confirm.restore_kept.detail':
    'O Koda reinicia e substitui seus dados atuais pelo backup. Você perderá as alterações feitas desde o backup. Suas permissões voltam a ser as do momento do backup. Nenhuma delas permite mais do que agora. Dispositivos para parear novamente: {devices}.',
  'storage.confirm.restore_wider.detail':
    'O Koda reinicia e substitui seus dados atuais pelo backup. Você perderá as alterações feitas desde o backup. Suas permissões voltam a ser as do momento do backup, e estas permitem mais do que agora.\nRegras de permissão permanente: {rules}\nPastas confiáveis: {folders}\nOutras configurações: {other}\nDispositivos para parear novamente: {devices}',
  // The same, when the restore takes devices away (L02 §4.4 step 7, L24 §5.13)
  'remote.restore_revokes_one': `${RESTORE_PT_BR} {count} dispositivo precisará ser pareado novamente.`,
  'remote.restore_revokes_other': `${RESTORE_PT_BR} {count} dispositivos precisarão ser pareados novamente.`,
  'storage.confirm.delete_backup.title': 'Excluir este backup?',
  'storage.confirm.delete_backup.detail':
    'O arquivo de backup é removido deste computador. Não é possível desfazer.',
  'storage.confirm.export.title': 'Exportar todos os seus dados?',
  'storage.confirm.export.detail':
    'O arquivo contém suas conversas, que podem incluir segredos que você colou. Guarde-o em um lugar seguro.',
  'storage.confirm.import.title': 'Importar este arquivo?',
  'storage.confirm.import.detail':
    'O Koda reinicia e substitui seus dados atuais pelo conteúdo do arquivo.',
  'privacy.export_folder_title': 'Escolha uma pasta para o diagnóstico',
  'privacy.export_dumps_title': 'Incluir os despejos de memória?',
  'privacy.export_dumps_risk':
    'Os despejos de memória podem conter senhas, chaves de API e textos de conversas, e nada é removido deles. Entregue este arquivo só a quem você confia.',
  'privacy.remove_title': 'Preparar a remoção do Koda?',
  'privacy.remove_and_wipe':
    'O Koda cancela seus despertares, sai dos itens de início de sessão, encerra o acesso aos seus serviços e exclui todos os seus dados deste computador. Não é possível desfazer.',
  'privacy.remove_keep_data':
    'O Koda cancela seus despertares e sai dos itens de início de sessão. Seus dados continuam neste computador.',
  'storage.confirm.wipe.title': 'Excluir todos os dados do Koda?',
  'storage.confirm.wipe.detail':
    'Todos os agentes, conversas, configurações e segredos são excluídos deste computador e o Koda recomeça do zero. Não é possível desfazer.',
  // L03 §5.14 "Anchor unreadable": "Confirm these permissions" (guardrails.reviewIntegrity)
  'guardrails.anchor_unconfirmed.title': 'Confirme estas permissões',
  'guardrails.anchor_unconfirmed.stricter_removed':
    'Configurações mais rígidas que o padrão (um interruptor de emergência ligado, regras de perguntar, modos e orçamentos menores, caminhos extras bloqueados) podem ter sido removidas; confira.',
  'vault.reset.confirm_title': 'Redefinir o cofre?',
  'vault.reset.confirm_detail':
    'Todos os segredos salvos ficam inutilizáveis e precisam ser informados de novo. Não é possível desfazer.',
  'artifact.confirm.page.title': 'Abrir {path} no navegador?',
  'artifact.confirm.page.detail': 'Esta página será executada fora do Koda, com acesso à rede.',
  'artifact.save.title': 'Salvar uma cópia',
  'secrets.reveal.confirm_title': 'Mostrar este segredo?',
  'secrets.reveal.confirm_detail': 'O valor aparece na tela. Confira se ninguém está olhando.',
  'secrets.copy.confirm_title': 'Copiar este segredo?',
  'secrets.copy.confirm_detail':
    'O valor é copiado para a área de transferência e apagado dela pouco depois.',
  // The opt-in to `uinput` (L23 §5.4)
  'computer.desktop.uinput_title':
    'Permitir que o Koda controle este computador sem a janela de permissão do ambiente gráfico?',
  'computer.desktop.uinput_warning':
    'O Koda cria um mouse e um teclado virtuais. O que eles enviam chega a todas as janelas, inclusive pedidos de senha e a tela de bloqueio. O Koda precisa de acesso a /dev/uinput e não altera suas permissões.',
  // "Allow on hosts" for a sign-in (L03 §5.3)
  'computer.vault_on_host_title': 'Permitir que seus hosts usem o acesso “{label}”?',
  'computer.vault_on_host_risk':
    'Um host comprometido pode ficar com esta senha. Ative apenas para hosts que você controla.',
  // Folder pickers (`os.pickFolder`, L26 §3); renderer namespace `settings`
  'settings.chooseFolder.workspace': 'Escolha a pasta do espaço de trabalho',
  'settings.chooseFolder.worktrees': 'Escolha a pasta dos worktrees',
  'settings.chooseFolder.projects': 'Escolha a pasta dos projetos',
  // Notifications (`notify.show`, L25 §5.9); other inbox keys come from the renderer's files
  'inbox.deferred_needs_user': 'Uma alteração de {host} espera por você',
  'inbox.deferred_worker': '{host} pediu um worker enquanto estava sem conexão. Executar agora?',
  'inbox.task_push_pending':
    'Alterações em {key} esperam por você antes de o Koda enviá-las para {source}',
  'inbox.task_push_dropped':
    'O Koda descartou alterações em {key} que esperaram 30 dias por {source}',
  'inbox.task_sync_conflict': '{key} mudou no Koda e em {source}',
  'inbox.task_handoff': '{agent} recebeu {key} e espera que você inicie',
  'inbox.task_assigned_on_import': '{key} de {source} foi atribuída a {agent}',
  'inbox.routing_failed':
    'O Koda não conseguiu escolher um agente para {key}. Abra a tarefa e atribua um.',
  'inbox.task_source_stopped': 'A sincronização de tarefas com {source} parou para {scope}',
  'inbox.mention': '{agent} mencionou você em {place}',
  'inbox.task_mention': '{agent} mencionou você em um comentário em {key}',
  'inbox.rule_pending': 'Confirme a regra para {agent} que um dispositivo pediu',
  'inbox.run_finished': '{agent} terminou',
  'inbox.detached_worker_finished': 'Um worker em segundo plano de {agent} terminou',
  'inbox.events_failing': 'O Koda não consegue receber eventos de {resource} de {integration}',
  'inbox.subscription_failing':
    'A assinatura de eventos de {resource} em {integration} está falhando',
  'notify.many': 'Mais atualizações na sua caixa de entrada: {count}',
  'notify.test.needs_you': 'Teste: um agente precisa de você',
  'notify.test.finished': 'Teste: trabalho concluído',
  'notify.test.failed': 'Teste: algo falhou',
  'notify.test.mentions': 'Teste: você foi mencionado',
};
