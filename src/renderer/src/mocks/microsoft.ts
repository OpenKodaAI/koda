import type { Integration } from '@/domain';

/** Microsoft is in the catalogue and in nobody's accounts, so a person can walk through its sign-in. */
export const microsoft: Integration = {
  id: 'microsoft',
  brand: 'microsoft',
  name: 'Microsoft',
  category: 'productivity',
  description: 'Outlook mail and calendar, Teams chats, OneDrive files and SharePoint sites',
  accounts: [],
  status: 'available',
  agentIds: [],
  scopes: [
    {
      id: 'read',
      label: 'Read files',
      description: 'Search and read the OneDrive and SharePoint files that you can open.',
      granted: true,
    },
    {
      id: 'sites.read',
      label: 'List SharePoint sites',
      description: 'The document libraries of the sites that you can open.',
      granted: true,
    },
    {
      id: 'write',
      label: 'Change files',
      description: 'Upload, share and delete files on your behalf.',
      granted: false,
      risky: true,
    },
    {
      id: 'mail.read',
      label: 'Read email',
      description: 'Messages, attachments and folders in your Outlook mailbox.',
      granted: true,
    },
    {
      id: 'mail.write',
      label: 'Draft and file email',
      description: 'Create drafts, and archive or move messages.',
      granted: false,
      risky: true,
    },
    {
      id: 'mail.send',
      label: 'Send email',
      description: 'Send drafts and replies on your behalf.',
      granted: false,
      risky: true,
    },
    {
      id: 'calendar.read',
      label: 'Read calendar',
      description: 'Events, guests and meeting links in your Outlook calendar.',
      granted: true,
    },
    {
      id: 'calendar.write',
      label: 'Change calendar',
      description: 'Create and change events, and answer invitations. Guests get an email.',
      granted: false,
      risky: true,
    },
    {
      id: 'teams.read',
      label: 'Read Teams chats',
      description: 'Your chats in Teams. Needs a work or school account.',
      granted: false,
    },
    {
      id: 'teams.send',
      label: 'Send Teams messages',
      description: 'Write in your Teams chats on your behalf. Needs a work or school account.',
      granted: false,
      risky: true,
    },
  ],
};
