import { Webhook } from 'lucide-react';
import {
  siDiscord,
  siFigma,
  siGmail,
  siGooglecalendar,
  siGoogledrive,
  siJira,
  siLinear,
  siModelcontextprotocol,
  siNotion,
  siPostgresql,
  siSentry,
  siStripe,
  siTelegram,
  siVercel,
  siSupabase,
  siCloudflare,
  siDatadog,
  siHuggingface,
  siAsana,
  siBlender,
  siTrello,
  siDropbox,
  siConfluence,
  siAirtable,
  siDocker,
  siMongodb,
  siRedis,
  siTodoist,
  siClickup,
  siPagerduty,
  siIntercom,
  siZoom,
  siGooglesheets,
  siGoogledocs,
  siGoogleslides,
  siWhatsapp,
  siYoutube,
  siHubspot,
  siZapier,
  siShopify,
  siObsidian,
  type SimpleIcon,
} from 'simple-icons';
import { fromPath, type LogoArt } from './art/parse';
import {
  blenderColor,
  higgsfield,
  higgsfieldColor,
  magnific,
  magnificColor,
  vidiq,
  vidiqColor,
} from './art/creative';
import { microsoft, microsoftColor } from './art/microsoft';
import { excel, onedrive, powerpoint, sharepoint, word } from './art/office';
import { originals } from './art/originals';
import { slack, slackColor, slackHex } from './art/slack';
import type { IntegrationBrand } from './labels';
import { gitMarks, logo, type BrandMark } from './shell-marks';

/** A simple-icons (CC0) logo: single path, coloured with the package's hex. */
const simple = (icon: SimpleIcon): BrandMark => ({
  kind: 'logo',
  mono: fromPath(icon.path),
  hex: `#${icon.hex}`,
});

const monoIntegrationMarks: Partial<Record<IntegrationBrand, BrandMark>> = {
  ...gitMarks,
  linear: simple(siLinear),
  jira: simple(siJira),
  slack: logo(slack, slackColor, slackHex),
  discord: simple(siDiscord),
  gmail: simple(siGmail),
  'google-calendar': simple(siGooglecalendar),
  'google-drive': simple(siGoogledrive),
  notion: simple(siNotion),
  figma: simple(siFigma),
  sentry: simple(siSentry),
  vercel: simple(siVercel),
  postgres: simple(siPostgresql),
  stripe: simple(siStripe),
  telegram: simple(siTelegram),
  supabase: simple(siSupabase),
  cloudflare: simple(siCloudflare),
  datadog: simple(siDatadog),
  'hugging-face': simple(siHuggingface),
  asana: simple(siAsana),
  trello: simple(siTrello),
  dropbox: simple(siDropbox),
  confluence: simple(siConfluence),
  airtable: simple(siAirtable),
  docker: simple(siDocker),
  mongodb: simple(siMongodb),
  redis: simple(siRedis),
  todoist: simple(siTodoist),
  clickup: simple(siClickup),
  pagerduty: simple(siPagerduty),
  intercom: simple(siIntercom),
  zoom: simple(siZoom),
  'google-sheets': simple(siGooglesheets),
  'google-docs': simple(siGoogledocs),
  'google-slides': simple(siGoogleslides),
  whatsapp: simple(siWhatsapp),
  youtube: simple(siYoutube),
  magnific: logo(magnific, magnificColor),
  higgsfield: logo(higgsfield, higgsfieldColor),
  vidiq: logo(vidiq, vidiqColor),
  blender: logo(fromPath(siBlender.path), blenderColor),
  hubspot: simple(siHubspot),
  zapier: simple(siZapier),
  shopify: simple(siShopify),
  obsidian: simple(siObsidian),
  microsoft: logo(microsoft, microsoftColor),
  excel: logo(excel.art, undefined, excel.hex),
  word: logo(word.art, undefined, word.hex),
  powerpoint: logo(powerpoint.art, undefined, powerpoint.hex),
  onedrive: logo(onedrive.art, undefined, onedrive.hex),
  sharepoint: logo(sharepoint.art, undefined, sharepoint.hex),
  mcp: simple(siModelcontextprotocol),
  webhook: { kind: 'interface', Icon: Webhook },
};

/**
 * Integrations. The single-path mark is the monochrome form; where `art/originals` has the
 * vendor's own multicolour logo, that is what `color` draws. Slack is vendored in `art/slack`.
 */
export const integrationMarks: Partial<Record<IntegrationBrand, BrandMark>> = Object.fromEntries(
  Object.entries(monoIntegrationMarks).map(([key, mark]) => {
    const original = (originals as Record<string, LogoArt>)[key];
    return [key, original && mark.kind === 'logo' ? { ...mark, color: original } : mark];
  }),
);
