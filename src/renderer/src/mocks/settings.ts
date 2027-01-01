import type { Shortcut } from '@/domain';

/** Owned by features/settings. Keys in mac notation; <Kbd> renders them per platform. */
export const shortcuts: Shortcut[] = [
  // General
  { id: 'quick-search', group: 'general', label: 'Quick search', keys: ['mod', 'K'] },
  { id: 'toggle-sidebar', group: 'general', label: 'Toggle sidebar', keys: ['mod', 'B'] },
  { id: 'toggle-right-panel', group: 'general', label: 'Toggle right panel', keys: ['mod', '.'] },
  { id: 'open-settings', group: 'general', label: 'Open settings', keys: ['mod', ','] },
  { id: 'new-chat', group: 'general', label: 'New conversation', keys: ['mod', 'N'] },
  { id: 'new-tab', group: 'general', label: 'New tab', keys: ['mod', 'T'] },
  { id: 'close-tab', group: 'general', label: 'Close tab', keys: ['mod', 'W'] },
  { id: 'reopen-tab', group: 'general', label: 'Reopen closed tab', keys: ['mod', 'shift', 'T'] },
  { id: 'toggle-theme', group: 'general', label: 'Toggle theme', keys: ['mod', 'shift', 'L'] },
  { id: 'shortcut-help', group: 'general', label: 'Show shortcuts', keys: ['mod', '/'] },
  // Navigation
  { id: 'go-back', group: 'navigation', label: 'Back', keys: ['mod', '['] },
  { id: 'go-forward', group: 'navigation', label: 'Forward', keys: ['mod', ']'] },
  { id: 'tab-1', group: 'navigation', label: 'Go to first tab', keys: ['mod', '1'] },
  { id: 'tab-last', group: 'navigation', label: 'Go to last tab', keys: ['mod', '9'] },
  { id: 'next-tab', group: 'navigation', label: 'Next tab', keys: ['ctrl', 'tab'] },
  { id: 'prev-tab', group: 'navigation', label: 'Previous tab', keys: ['ctrl', 'shift', 'tab'] },
  { id: 'go-inbox', group: 'navigation', label: 'Go to Inbox', keys: ['mod', 'shift', 'I'] },
  { id: 'go-tasks', group: 'navigation', label: 'Go to Tasks', keys: ['mod', 'shift', 'K'] },
  { id: 'go-agents', group: 'navigation', label: 'Go to Agents', keys: ['mod', 'shift', 'A'] },
  // Chat
  { id: 'send', group: 'chat', label: 'Send message', keys: ['enter'] },
  { id: 'newline', group: 'chat', label: 'New line', keys: ['shift', 'enter'] },
  { id: 'stop', group: 'chat', label: 'Stop the agent', keys: ['esc'] },
  { id: 'mention', group: 'chat', label: 'Mention an agent', keys: ['@'] },
  { id: 'slash', group: 'chat', label: 'Slash commands', keys: ['/'] },
  { id: 'attach', group: 'chat', label: 'Attach a file', keys: ['mod', 'U'] },
  { id: 'edit-last', group: 'chat', label: 'Edit last message', keys: ['up'] },
  { id: 'copy-last', group: 'chat', label: 'Copy last reply', keys: ['mod', 'shift', 'C'] },
  // Code
  { id: 'open-terminal', group: 'code', label: 'Toggle terminal', keys: ['ctrl', '`'] },
  { id: 'commit', group: 'code', label: 'Commit staged changes', keys: ['mod', 'enter'] },
  { id: 'next-change', group: 'code', label: 'Next change', keys: ['alt', 'down'] },
  { id: 'prev-change', group: 'code', label: 'Previous change', keys: ['alt', 'up'] },
  { id: 'open-pr', group: 'code', label: 'Open pull request', keys: ['mod', 'shift', 'P'] },
  { id: 'stage-file', group: 'code', label: 'Stage file', keys: ['mod', 'shift', 'S'] },
];
