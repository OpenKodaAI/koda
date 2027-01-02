import { useState } from 'react';
import { EffortSlider, isMaximumEffort, ModelSelect } from '@/design-system/primitives';
import type { Model, Provider, ProviderBrand, ReasoningEffort } from '@/domain';
import { useEffortLabels, useEffortNotes, useModelSelectLabels } from '@/shared/models';
import { Specimen } from '../components/Specimen';
import type { GallerySection } from '../section';

/** One of each line, with the levels of the reference scenes of Nocthly (`DesignSamples.swift`). */
const five: ReasoningEffort[] = ['low', 'medium', 'high', 'xhigh', 'max'];
const six: ReasoningEffort[] = ['none', ...five];
const three: ReasoningEffort[] = ['low', 'medium', 'high'];
/** Through Codex. */
const withUltra: ReasoningEffort[] = [...five, 'ultra'];

interface Sample {
  brand: ProviderBrand;
  slug: string;
  name: string;
  levels: ReasoningEffort[];
}
const sample = (brand: ProviderBrand, levels: ReasoningEffort[]) => (line: [string, string]) => ({
  ...{ brand, levels },
  ...{ slug: line[0], name: line[1] },
});

const samples: Sample[] = [
  ...(
    [
      ['claude-fable-5-2', 'Fable 5.2'],
      ['claude-opus-5-6', 'Opus 5.6'],
      ['claude-sonnet-5-6', 'Sonnet 5.6'],
      ['claude-haiku-5-5', 'Haiku 5.5'],
    ] satisfies [string, string][]
  ).map(sample('anthropic', five)),
  ...(
    [
      ['gpt-6.3-astra', 'GPT-6.3 Astra'],
      ['gpt-6.2-sol', 'GPT-6.2 Sol'],
    ] satisfies [string, string][]
  ).map(sample('openai', five)),
  ...(
    [
      ['gpt-6.1-terra', 'GPT-6.1 Terra'],
      ['gpt-6-luna', 'GPT-6 Luna'],
    ] satisfies [string, string][]
  ).map(sample('openai', six)),
  ...(
    [
      ['gemini-4-carbon', 'Gemini Carbon'],
      ['gemini-4-neon', 'Gemini Neon'],
      ['gemini-helium', 'Gemini Helium'],
      ['gemini-4-hydrogen', 'Gemini Hydrogen'],
      ['gemini-3.8-flash', 'Gemini Flash'],
      ['gemini-3.5-flash-lite', 'Gemini Flash-Lite'],
      ['gemini-3.1-pro-preview', 'Gemini Pro'],
    ] satisfies [string, string][]
  ).map(sample('google', three)),
  { brand: 'mistral', slug: 'magistral-medium', name: 'Any other maker', levels: three },
];

const ultras: Sample[] = (
  [
    ['gpt-6.2-astra', 'GPT-6.2 Astra'],
    ['gpt-6.2-sol', 'GPT-6.2 Sol'],
    ['gpt-6.1-terra', 'GPT-6.1 Terra'],
  ] satisfies [string, string][]
).map(sample('openai', withUltra));

/** What `ModelSelect` needs to show one model in its button. */
function served({ brand, slug, name, levels }: Sample): Provider {
  const model: Model = {
    ...{ id: slug, providerId: brand, slug, name, efforts: levels, kind: 'chat', tier: 'flagship' },
    ...{ contextWindow: 200_000, inputPricePerMTok: null, outputPricePerMTok: null },
    ...{ capabilities: [], enabled: true, available: true, profileSource: 'catalogue' },
  };
  return {
    ...{ id: brand, brand, name: brand, description: '', status: 'connected', auth: 'api-key' },
    ...{ usage: [], credentials: [], usageState: 'not-applicable', enabled: true },
    ...{ removable: false, maxInFlight: 1, maxConcurrentRuns: 1, models: [model] },
  };
}

function One({ item }: { item: Sample }) {
  const top = item.levels.at(-1) ?? 'high';
  const [effort, setEffort] = useState<ReasoningEffort>(top);
  const labels = useEffortLabels();
  const notes = useEffortNotes();
  const modelLabels = useModelSelectLabels();
  return (
    <div className="flex min-w-0 flex-col gap-2" data-sample={item.slug}>
      <ModelSelect
        variant="ghost"
        aria-label={`Model, ${item.name}`}
        className="self-start"
        providers={[served(item)]}
        value={item.slug}
        onValueChange={() => undefined}
        labels={modelLabels}
        atMaximumEffort={isMaximumEffort(effort, item.levels)}
        atUltraEffort={effort === 'ultra'}
        triggerAddon={<span className="font-normal">{labels[effort]}</span>}
      />
      <EffortSlider
        aria-label={`Effort, ${item.name}`}
        levels={item.levels}
        model={{ slug: item.slug, provider: item.brand }}
        value={effort}
        onValueChange={setEffort}
        labels={labels}
        notes={notes}
      />
    </div>
  );
}

function Effort() {
  const [effort, setEffort] = useState<ReasoningEffort>('medium');
  const labels = useEffortLabels();
  return (
    <div className="flex flex-col gap-6">
      <Specimen
        title="EffortSlider"
        description="A plate with the name of the level over a line with a dot per level of the model. All of it is the slider: drag, click, arrows, Home/End."
        column
      >
        <div className="grid grid-cols-2 gap-6">
          <EffortSlider
            aria-label="Effort of a model with five levels"
            levels={five}
            model={{ slug: 'claude-opus-5-6', provider: 'anthropic' }}
            value={effort}
            onValueChange={setEffort}
            labels={labels}
          />
          <EffortSlider
            disabled
            aria-label="Effort (disabled)"
            levels={three}
            value="medium"
            onValueChange={() => undefined}
            labels={labels}
          />
        </div>
      </Specimen>
      <Specimen
        title="The last level of every model"
        description="The plate becomes a band with a drawing, one per maker and line of models. The same drawing goes on behind the name of the model, small and at half the pace. Below the last level it is gone; out of sight it stops; with reduced motion it stands still."
        column
      >
        <div className="grid grid-cols-3 gap-x-5 gap-y-6">
          {samples.map((item) => (
            <One key={item.slug} item={item} />
          ))}
        </div>
      </Specimen>
      <Specimen
        title="Ultra, above Max"
        description="Only through Codex. One light hands out work to others and gets it back, in the colours of the model. Max below it keeps the drawing of the maker. One line says what the level does."
        column
      >
        <div className="grid grid-cols-3 gap-x-5 gap-y-6">
          {ultras.map((item) => (
            <One key={item.slug} item={item} />
          ))}
        </div>
      </Specimen>
    </div>
  );
}

export const section: GallerySection = {
  id: 'effort',
  title: 'Effort',
  order: 24,
  Component: Effort,
};
