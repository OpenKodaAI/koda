import { act, renderHook } from '@testing-library/react';
import { i18n, initI18n } from '@/shared/i18n';
import { useEffortLabels, useModelSelectLabels } from '.';

describe('@/shared/models', () => {
  beforeAll(() => initI18n({}, 'en'));
  afterEach(async () => {
    await act(() => i18n.changeLanguage('en'));
  });

  it('labels models in English', () => {
    const { result } = renderHook(() => useModelSelectLabels());
    expect(result.current.context(1_000_000)).toBe('1M context');
    expect(result.current.price(5, 25)).toBe('$5.00 / $25.00 per 1M');
    expect(result.current.price(0, 0)).toBe('free');
    expect(result.current.offline).toBe('Not connected');
    expect(result.current.tier.flagship).toBe('Flagship');
  });

  it('labels models in Brazilian Portuguese', async () => {
    await act(() => i18n.changeLanguage('pt-BR'));
    const { result } = renderHook(() => useModelSelectLabels());
    expect(result.current.context(1_000_000)).toBe('1M de contexto');
    expect(result.current.price(5, 25).replace(/\s/g, ' ')).toBe('US$ 5,00 / US$ 25,00 por 1M');
    expect(result.current.price(0, 0)).toBe('grátis');
    expect(result.current.offline).toBe('Não conectado');
  });

  it('names effort levels', async () => {
    await act(() => i18n.changeLanguage('pt-BR'));
    expect(renderHook(() => useEffortLabels()).result.current).toEqual({
      none: 'Nenhum',
      minimal: 'Mínimo',
      low: 'Baixo',
      medium: 'Médio',
      high: 'Alto',
      xhigh: 'Extra alto',
      max: 'Máximo',
      ultra: 'Ultra',
    });
  });
});
