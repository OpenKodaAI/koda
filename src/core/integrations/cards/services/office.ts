import type { ServiceCards } from '../ports';

/** Calendars, calls and files. */

const event = {
  kind: 'event',
  paths: {
    at: ['start.dateTime', 'start.date'],
    until: ['end.dateTime', 'end.date'],
    joinUrl: ['hangoutLink'],
    url: ['htmlLink'],
  },
  data: { calendar: ['args.calendar'] },
} as const;

const driveUrl = { kind: 'file', page: ({ ref }: { ref: string }) => driveOpen(ref) } as const;
const driveOpen = (ref: string) => `https://drive.google.com/open?id=${ref.replace(/^file:/, '')}`;
const link = (answer: unknown) => {
  const url = (answer as { url?: unknown } | null)?.url;
  return typeof url === 'string' ? { url } : {};
};

const meeting = {
  kind: 'event',
  paths: { at: ['start_time'] },
  page: ({ ref }: { ref: string }) => `https://zoom.us/meeting/${ref}`,
} as const;

export const office: Readonly<Record<string, ServiceCards>> = {
  'google-calendar': {
    tools: {
      list_events: event,
      create_event: { ...event, outcome: 'created' },
      update_event: { ...event, outcome: 'changed' },
    },
    actions: {
      event: [
        {
          action: 'delete',
          tool: 'delete_event',
          args: ({ ref, data }) =>
            data['calendar'] ? { calendar: data['calendar'], eventId: ref } : null,
        },
      ],
    },
  },
  'google-drive': {
    pictures: ['.googleusercontent.com'],
    tools: {
      search: { ...driveUrl, list: ['files'] },
      list_folder: { ...driveUrl, paths: { ref: ['externalId'] } },
      upload_file: { ...driveUrl, outcome: 'created' },
      update_file: { ...driveUrl, outcome: 'changed' },
    },
  },
  dropbox: {
    tools: {
      search: {
        kind: 'file',
        list: ['files'],
        paths: { at: ['server_modified'], place: ['path_display'] },
      },
      list_folder: { kind: 'file', paths: { ref: ['externalId'] } },
      upload: { kind: 'file', outcome: 'created' },
      create_shared_link: {
        kind: 'file',
        outcome: 'changed',
        args: { ref: ['path'], title: ['path'] },
      },
      delete: { kind: 'file', outcome: 'deleted', paths: { title: ['metadata.name'] } },
    },
    actions: {
      file: [
        {
          action: 'share',
          tool: 'create_shared_link',
          args: ({ ref }) => ({ path: ref }),
          after: link,
        },
        { action: 'delete', tool: 'delete', args: ({ ref }) => ({ path: ref }) },
      ],
    },
  },
  zoom: {
    tools: {
      list_meetings: { ...meeting, list: ['meetings'] },
      list_recordings: {
        kind: 'video',
        list: ['meetings'],
        paths: { at: ['start_time'], url: ['share_url'] },
      },
      get_meeting: meeting,
      create_meeting: { ...meeting, outcome: 'created' },
    },
  },
};
