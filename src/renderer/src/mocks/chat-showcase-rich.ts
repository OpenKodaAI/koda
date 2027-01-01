import type { LinkPreview, Message, MessageBlock } from '@/domain';
import { cardCover, favicon, ogImage, videoPoster } from './chat-media';
import { ago } from './time';

/**
 * The second half of the `dm-rune` showcase: soft-launch numbers and assets. Exercises the data
 * blocks (stats, stacked charts, donut, cards grid and carousel, lists) and the link previews
 * (large, compact, video, stack) plus a mixed image and video gallery.
 */

const conversationId = 'dm-rune';
const rune = { kind: 'agent', agentId: 'rune' } as const;
const maya = { kind: 'user' } as const;

/* ---------------------------------------------------------------- links */

export const walkthroughVideo: MessageBlock = {
  type: 'link',
  url: 'https://acme.com/videos/checkout-v2',
  site: 'Acme',
  title: 'Checkout v2 in 90 seconds',
  description:
    'A quick tour of the new pricing page and the one-tap checkout, recorded on staging.',
  image: videoPoster({ hue: 265, pattern: 'stack', kicker: 'Product tour', title: 'Checkout v2' }),
  imageAlt: 'Poster of the checkout v2 tour',
  favicon: favicon('A', 265),
  video: { durationSeconds: 92 },
};

const pricingStudy: MessageBlock = {
  type: 'link',
  url: 'https://www.priceintelligently.com/blog/saas-pricing-page-best-practices',
  site: 'Price Intelligently',
  title: 'Pricing page best practices: what 300 SaaS companies teach us',
  description:
    'Highlight one plan, default to annual billing, and put the most common question right under the price. A data study of conversion across 300 pricing pages.',
  image: ogImage({
    hue: 160,
    pattern: 'bars',
    kicker: 'Research',
    title: 'What 300 pricing pages teach us',
  }),
  imageAlt: 'Bar chart illustration for the pricing study',
  favicon: favicon('P', 160),
  author: 'Dana Whitfield',
  publishedAt: ago(60 * 24 * 9),
};

const vatGuide: MessageBlock = {
  type: 'link',
  layout: 'compact',
  url: 'https://docs.stripe.com/tax/supported-countries/european-union',
  site: 'Stripe Docs',
  brand: 'stripe',
  title: 'Collecting VAT in the European Union',
  description: 'Registration thresholds, reverse charge for B2B and how prices should show tax.',
  image: ogImage({ hue: 275, pattern: 'grid' }),
};

export const competitorLinks: LinkPreview[] = [
  {
    url: 'https://linear.app/pricing',
    site: 'linear.app',
    brand: 'linear',
    title: 'Pricing — plans for teams of all sizes',
    description: 'Free, Basic, Business and Enterprise.',
  },
  {
    url: 'https://www.notion.com/pricing',
    site: 'notion.com',
    brand: 'notion',
    title: 'Notion pricing plans',
  },
  {
    url: 'https://www.figma.com/pricing',
    site: 'figma.com',
    brand: 'figma',
    title: 'Figma plans and pricing',
    image: ogImage({ hue: 20, pattern: 'orbs' }),
  },
  {
    url: 'https://vercel.com/pricing',
    site: 'vercel.com',
    brand: 'vercel',
    title: 'Vercel pricing',
  },
  {
    url: 'https://acme.com/videos/pricing-teardown',
    site: 'Acme',
    favicon: favicon('A', 265),
    title: 'Pricing page teardown, recorded with Echo',
    image: videoPoster({ hue: 300, pattern: 'waves' }),
    video: { durationSeconds: 754 },
  },
];

/* ---------------------------------------------------------------- data */

const softLaunchStats: MessageBlock = {
  type: 'stats',
  title: 'Soft launch, first 48 hours',
  items: [
    {
      label: 'Trial starts',
      value: '1,284',
      delta: { value: '+12%', direction: 'up' },
      trend: [62, 70, 66, 81, 90, 88, 104, 118],
    },
    {
      label: 'Trial → paid',
      value: '17.3%',
      delta: { value: '+1.4 pt', direction: 'up' },
      trend: [14.1, 14.6, 15.2, 15.0, 15.9, 16.4, 16.8, 17.3],
    },
    {
      label: 'Revenue per seat',
      value: '$21.40',
      delta: { value: '−3%', direction: 'down' },
      trend: [22.4, 22.1, 22.3, 21.9, 21.7, 21.8, 21.5, 21.4],
    },
    {
      label: 'Checkout errors',
      value: '0.21%',
      delta: { value: '−0.3 pt', direction: 'down', good: true },
      trend: [0.6, 0.55, 0.5, 0.42, 0.38, 0.3, 0.26, 0.21],
    },
  ],
};

const signupsByPlan: MessageBlock = {
  type: 'chart',
  title: 'Trial starts by plan',
  description: 'Last 8 days, all regions',
  chart: 'area',
  stacked: true,
  labels: ['Dec 3', 'Dec 4', 'Dec 5', 'Dec 6', 'Dec 7', 'Dec 8', 'Dec 9', 'Dec 10'],
  series: [
    { name: 'Starter', values: [30, 34, 31, 38, 41, 40, 47, 52] },
    { name: 'Team', values: [22, 25, 24, 30, 35, 34, 40, 46] },
    { name: 'Business', values: [10, 11, 11, 13, 14, 14, 17, 20] },
  ],
};

const agentSpend: MessageBlock = {
  type: 'chart',
  title: 'Agent spend on the launch',
  description: 'Per provider, this week',
  chart: 'bar',
  stacked: true,
  format: 'currency',
  labels: ['Thu', 'Fri', 'Sat', 'Sun', 'Mon', 'Tue', 'Wed'],
  series: [
    { name: 'Anthropic', brand: 'anthropic', values: [1.82, 2.4, 0.6, 0.4, 2.9, 3.1, 2.2] },
    { name: 'OpenAI', brand: 'openai', values: [0.9, 1.1, 0.3, 0.2, 1.4, 1.2, 1.0] },
    { name: 'Google', brand: 'google', values: [0.4, 0.6, 0.1, 0.1, 0.7, 0.8, 0.5] },
    { name: 'xAI', brand: 'xai', values: [0.2, 0.3, 0.1, 0, 0.4, 0.3, 0.3] },
  ],
};

const trafficMix: MessageBlock = {
  type: 'chart',
  title: 'Where trials came from',
  chart: 'donut',
  format: 'number',
  labels: ['Organic search', 'Launch email', 'Partners', 'Paid social'],
  series: [{ name: 'Trials', values: [512, 401, 226, 145] }],
};

const launchAssets: MessageBlock = {
  type: 'cards',
  title: 'Launch assets from Pixel',
  layout: 'grid',
  cards: [
    {
      id: 'asset-hero',
      title: 'Hero banner',
      description: 'Annual toggle on by default, Team highlighted.',
      meta: '2400 × 1260 · PNG',
      image: cardCover({ hue: 265, pattern: 'stack', title: 'Simple pricing' }),
    },
    {
      id: 'asset-social',
      title: 'Social card',
      description: 'For the launch post on Friday at 10:00.',
      meta: '1200 × 630 · PNG',
      image: cardCover({ hue: 200, pattern: 'orbs', title: 'Checkout v2' }),
    },
    {
      id: 'asset-email',
      title: 'Email header',
      description: 'Matches the subject line Sage picked.',
      meta: '1200 × 400 · PNG',
      image: cardCover({ hue: 25, pattern: 'waves', title: 'Faster checkout' }),
    },
  ],
};

const variants: MessageBlock = {
  type: 'cards',
  title: 'Pricing page variants',
  layout: 'carousel',
  cards: [
    {
      id: 'var-a',
      title: 'A · Annual first',
      meta: '4.1% to trial',
      image: cardCover({ hue: 150, pattern: 'bars' }),
    },
    {
      id: 'var-b',
      title: 'B · Monthly first',
      meta: '3.2% to trial',
      image: cardCover({ hue: 220, pattern: 'bars' }),
    },
    {
      id: 'var-c',
      title: 'C · Calculator',
      meta: '3.8% to trial',
      image: cardCover({ hue: 300, pattern: 'grid' }),
    },
    {
      id: 'var-d',
      title: 'D · Two plans',
      meta: '2.9% to trial',
      image: cardCover({ hue: 40, pattern: 'stack' }),
    },
    {
      id: 'var-e',
      title: 'E · FAQ under price',
      meta: '4.4% to trial',
      image: cardCover({ hue: 180, pattern: 'waves' }),
    },
  ],
};

const followUps: MessageBlock = {
  type: 'list',
  title: 'Follow-ups',
  items: [
    {
      id: 'fu-1',
      title: 'Fix the Safari pay button',
      secondary: 'Merged in #418, regression test added',
      meta: 'Rune',
      visual: { kind: 'agent', agentId: 'rune' },
      checked: true,
    },
    {
      id: 'fu-2',
      title: 'Move the FAQ under the price',
      secondary: 'Variant E converts best so far',
      meta: 'Pixel',
      visual: { kind: 'agent', agentId: 'pixel' },
      checked: false,
    },
    {
      id: 'fu-3',
      title: 'Reverse charge copy for EU B2B',
      secondary: 'Needs a line under the Business price',
      meta: 'Sage',
      checked: false,
    },
  ],
};

const owners: MessageBlock = {
  type: 'list',
  items: [
    {
      id: 'o-1',
      title: 'pricing-config.ts',
      secondary: 'Plans, discounts and regional multipliers',
      meta: '4.1 KB',
      visual: { kind: 'icon', icon: 'code' },
      action: { label: 'Open', href: '/code/acme-web/changes/wt-checkout' },
    },
    {
      id: 'o-2',
      title: 'Launch board',
      secondary: '12 tasks, 3 need you',
      meta: 'Linear',
      visual: { kind: 'brand', brand: 'linear' },
      action: { label: 'Open', href: '/tasks' },
    },
    {
      id: 'o-3',
      title: 'Friday 10:00 CET',
      secondary: 'Launch call with marketing',
      meta: 'Calendar',
      visual: { kind: 'icon', icon: 'calendar' },
    },
    {
      id: 'o-4',
      title: 'Maya Costa',
      secondary: 'Approves the launch email',
      meta: 'Owner',
      visual: { kind: 'person', name: 'Maya Costa' },
    },
  ],
};

/* ---------------------------------------------------------------- gallery */

const gallery: MessageBlock = {
  type: 'images',
  images: [
    {
      id: 'g-video',
      src: videoPoster({
        hue: 265,
        pattern: 'stack',
        kicker: 'Screen recording',
        title: 'Checkout',
      }),
      alt: 'Screen recording of a full checkout on staging',
      width: 1280,
      height: 720,
      video: { durationSeconds: 38 },
    },
    {
      id: 'g-mobile',
      src: cardCover({ hue: 200, pattern: 'stack' }),
      alt: 'Mobile pricing page, Team plan selected',
      width: 640,
      height: 400,
    },
    {
      id: 'g-receipt',
      src: cardCover({ hue: 150, pattern: 'grid' }),
      alt: 'Receipt email with VAT line',
      width: 640,
      height: 400,
    },
    {
      id: 'g-error',
      src: cardCover({ hue: 25, pattern: 'waves' }),
      alt: 'Declined card state',
      width: 640,
      height: 400,
    },
    {
      id: 'g-annual',
      src: cardCover({ hue: 300, pattern: 'bars' }),
      alt: 'Annual billing toggle',
      width: 640,
      height: 400,
    },
  ],
};

/* ---------------------------------------------------------------- messages */

export const richShowcaseMessages: Message[] = [
  {
    id: 'rune-r1',
    conversationId,
    author: maya,
    createdAt: ago(34),
    blocks: [
      {
        type: 'text',
        markdown: 'How is the soft launch doing? And can I see the assets and the walkthrough?',
      },
    ],
  },
  {
    id: 'rune-r2',
    conversationId,
    author: rune,
    createdAt: ago(33),
    blocks: [
      {
        type: 'text',
        markdown:
          'Better than the forecast. Trials are up and conversion keeps climbing; revenue per seat dipped because more teams pick annual.',
      },
      softLaunchStats,
      signupsByPlan,
      trafficMix,
      agentSpend,
    ],
  },
  {
    id: 'rune-r3',
    conversationId,
    author: rune,
    createdAt: ago(32),
    blocks: [
      walkthroughVideo,
      launchAssets,
      variants,
      gallery,
      { type: 'links', links: competitorLinks },
      pricingStudy,
      vatGuide,
      followUps,
      owners,
    ],
  },
];
