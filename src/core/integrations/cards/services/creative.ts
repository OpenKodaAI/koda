import type { CardRule, ServiceCards } from '../ports';

/** Video, design and the services that make pictures, video, sound and models. */

const watch = (id: string) => `https://www.youtube.com/watch?v=${encodeURIComponent(id)}`;

const video: CardRule = {
  kind: 'video',
  paths: {
    ref: ['id.videoId', 'snippet.resourceId.videoId', 'id'],
    title: ['snippet.title'],
    text: ['snippet.description'],
    author: ['snippet.channelTitle'],
    at: ['snippet.publishedAt'],
    image: ['snippet.thumbnails.medium.url', 'snippet.thumbnails.high.url'],
    durationSeconds: ['contentDetails.duration'],
    views: ['statistics.viewCount'],
    likes: ['statistics.likeCount'],
  },
  page: ({ ref }) => watch(ref),
};

/** vidIQ describes a video in its own words, and its tools do not say them all in its documents. */
const ranked: CardRule = {
  kind: 'video',
  list: ['videos', 'outliers'],
  paths: {
    ref: ['videoId', 'video_id', 'youtubeVideoId', 'id'],
    title: ['videoTitle', 'video_title', 'title'],
    author: ['channelTitle', 'channel_title', 'channelName', 'channel.title', 'channel.name'],
    at: ['publishedAt', 'published_at', 'videoPublishedAt'],
  },
  page: ({ ref }) => (/^[\w-]{11}$/.test(ref) ? watch(ref) : undefined),
};
const channel: CardRule = {
  kind: 'resource',
  list: ['channels'],
  paths: { ref: ['channelId', 'channel_id', 'id'], title: ['channelTitle', 'title', 'name'] },
  page: ({ ref }) =>
    /^UC[\w-]{22}$/.test(ref) ? `https://www.youtube.com/channel/${ref}` : undefined,
};

const made = (media: string): CardRule => ({
  kind: 'media',
  outcome: 'created',
  list: ['creations', 'images', 'videos', 'results', 'outputs', 'jobs'],
  paths: { ref: ['identifier', 'id', 'job_id', 'jobId'], media: [media] },
  args: { title: ['prompt', 'text', 'name', 'params.prompt'] },
});
const library = { ...made(''), outcome: 'found' } as const;

const figmaPage = (args: Readonly<Record<string, unknown>>) => {
  const { fileKey, nodeId } = args;
  if (typeof fileKey !== 'string' || !/^[\w-]{1,128}$/.test(fileKey)) return undefined;
  const node =
    typeof nodeId === 'string' ? `?node-id=${encodeURIComponent(nodeId.replace(':', '-'))}` : '';
  return `https://www.figma.com/design/${fileKey}${node}`;
};
const design: CardRule = {
  kind: 'design',
  prose: true,
  paths: { text: [], image: [] },
  args: { title: ['name', 'nodeId', 'fileKey'], ref: ['nodeId', 'fileKey'] },
  page: ({ args }) => figmaPage(args),
};

export const creative: Readonly<Record<string, ServiceCards>> = {
  youtube: {
    pictures: ['.ytimg.com', '.ggpht.com'],
    tools: {
      search: video,
      get_video: video,
      list_playlist_items: video,
      update_video: { ...video, outcome: 'changed' },
      get_channel: {
        kind: 'resource',
        paths: {
          title: ['snippet.title'],
          text: ['snippet.description'],
          image: ['snippet.thumbnails.medium.url'],
          at: ['snippet.publishedAt'],
          views: ['statistics.viewCount'],
        },
        page: ({ ref }) => `https://www.youtube.com/channel/${encodeURIComponent(ref)}`,
      },
    },
  },
  vidiq: {
    pictures: ['.ytimg.com', '.ggpht.com', '.vidiq.com'],
    pages: ['youtube.com', 'www.youtube.com', 'youtu.be', '.vidiq.com'],
    tools: {
      vidiq_outliers: ranked,
      vidiq_trending_videos: ranked,
      vidiq_youtube_search: ranked,
      vidiq_similar_videos: ranked,
      vidiq_user_videos: ranked,
      vidiq_video_stats: ranked,
      vidiq_channel_videos: ranked,
      vidiq_update_video: { ...ranked, outcome: 'changed' },
      vidiq_channel_search: channel,
      vidiq_similar_channels: channel,
      vidiq_user_channels: channel,
      vidiq_channel_stats: channel,
      vidiq_generate_thumbnail: made('image'),
    },
  },
  magnific: {
    pictures: ['.magnific.com', '.freepik.com'],
    pages: ['.magnific.com'],
    tools: {
      creations_search: library,
      creations_list: library,
      creations_get: library,
      creations_wait: library,
      creation_status: library,
      stock_search: { ...library, paths: { ref: ['id'], media: ['image'] } },
      images_generate: made('image'),
      images_generate_svg: made('image'),
      images_upscale: made('image'),
      images_expand: made('image'),
      images_remove_background: made('image'),
      video_generate: made('video'),
      video_upscale: made('video'),
      audio_tts: made('audio'),
      audio_music_generate: made('audio'),
      models3d_generate: made('model'),
    },
  },
  higgsfield: {
    pictures: ['.higgsfield.ai'],
    pages: ['.higgsfield.ai'],
    tools: {
      job_status: library,
      jobs_wait: library,
      generate_image: made('image'),
      upscale_image: made('image'),
      outpaint_image: made('image'),
      remove_background: made('image'),
      generate_video: made('video'),
      upscale_video: made('video'),
      reframe: made('video'),
      motion_control: made('video'),
      generate_audio: made('audio'),
      generate_3d: made('model'),
    },
  },
  figma: {
    pictures: ['.figma.com'],
    tools: { get_screenshot: design, get_design_context: design, get_metadata: design },
  },
  blender: {
    tools: {
      look: {
        ...made('image'),
        outcome: 'found',
        prose: true,
        named: 'Blender',
        args: { title: ['name', 'object'] },
      },
      generate_3d: made('model'),
      generate_image: made('image'),
      generate_video: made('video'),
      render_cloud: made('image'),
      import_asset: { kind: 'resource', outcome: 'changed', args: { title: ['name', 'asset_id'] } },
      search_assets: { kind: 'resource', list: ['assets'] },
    },
  },
};
