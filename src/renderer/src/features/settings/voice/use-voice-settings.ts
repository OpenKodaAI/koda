import { useQuery, type OutputOf } from '@/services';

export type VoiceSetup = OutputOf<'voice.setup'>;
type ModelId = NonNullable<VoiceSetup['speech']>;

/** How voice is set up, with the names of the models that it speaks of. */
export function useVoiceSettings() {
  const setup = useQuery('voice.setup', {});
  const hearing = useQuery('providers.models', { kind: 'transcription' });
  const speaking = useQuery('providers.models', { kind: 'speech' });
  const models = [...(hearing.data ?? []), ...(speaking.data ?? [])];
  const providers = useQuery('providers.list', {});
  const named = (row: OutputOf<'providers.models'>[number] | undefined) => {
    const provider = providers.data?.find((p) => p.id === row?.providerId)?.name;
    return row && { model: row.name, provider: provider ?? '' };
  };
  return {
    setup,
    nameOf: (id: ModelId) => named(models.find((m) => m.id === id)),
    /** The model that the microphone takes now, when it is one of a provider. */
    routeName: () => {
      const route = setup.data?.route;
      if (route?.kind !== 'provider') return undefined;
      return (
        named(models.find((m) => m.providerId === route.providerId && m.slug === route.model)) ?? {
          model: route.model,
          provider: '',
        }
      );
    },
  };
}
