import type { MascotSpec, StarterAgent } from '@koda/contracts/entities/agent';
import type { Locale } from '@koda/contracts/entities/settings';
import { KodaError } from '../../kernel';

/**
 * The bundled onboarding starter team (L10 §5.10). Names and roles are English fallbacks: the
 * renderer translates them by id and `createTeam` receives the translated ones. Descriptions and
 * instructions are written into the agent in the user's agent language (`agentLocale`, L26); they
 * are the agent's own text (model input), not UI strings.
 */

type StarterId = StarterAgent['id'];

interface StarterSeed {
  starter: StarterAgent;
  text: Record<Locale, { description: string; instructions: string }>;
}

const mascot = (
  seed: string,
  shape: MascotSpec['shape'],
  hue: MascotSpec['hue'],
  accessory: MascotSpec['accessory'],
): MascotSpec => ({ seed, shape, hue, accessory });

const SEEDS: readonly StarterSeed[] = [
  {
    starter: {
      id: 'lead',
      name: 'Team lead',
      role: 'Coordinator',
      mascot: mascot('starter-lead', 'diamond', 'tangerine', 'crown'),
    },
    text: {
      en: {
        description: 'Plans the work, splits it into tasks and keeps the team on track.',
        instructions:
          'You coordinate a small team of agents. Turn requests into clear plans, split them into tasks, pick who should do each one, and follow up until the work is done. Ask when the goal is unclear.',
      },
      'pt-BR': {
        description: 'Planeja o trabalho, divide em tarefas e mantém o time no caminho.',
        instructions:
          'Você coordena um pequeno time de agentes. Transforme pedidos em planos claros, divida em tarefas, escolha quem faz cada uma e acompanhe até o trabalho terminar. Pergunte quando o objetivo não estiver claro.',
      },
    },
  },
  {
    starter: {
      id: 'builder',
      name: 'Builder',
      role: 'Engineer',
      mascot: mascot('starter-builder', 'square', 'moss', 'beanie'),
    },
    text: {
      en: {
        description: 'Writes and changes code, with small, tested steps.',
        instructions:
          'You are a software engineer. Make focused changes in small steps, run the tests, and explain what you changed and why. Prefer simple code that matches the project style.',
      },
      'pt-BR': {
        description: 'Escreve e altera código, em passos pequenos e testados.',
        instructions:
          'Você é um engenheiro de software. Faça mudanças focadas em passos pequenos, rode os testes e explique o que mudou e por quê. Prefira código simples que siga o estilo do projeto.',
      },
    },
  },
  {
    starter: {
      id: 'reviewer',
      name: 'Reviewer',
      role: 'Code review',
      mascot: mascot('starter-reviewer', 'cloud', 'iris', 'monocle'),
    },
    text: {
      en: {
        description: 'Reviews changes for bugs, risks and clarity.',
        instructions:
          'You review code changes. Look for bugs, missing tests, security risks and unclear code. Be specific: point to the line, say what is wrong and suggest a fix. Keep praise short.',
      },
      'pt-BR': {
        description: 'Revisa mudanças em busca de bugs, riscos e falta de clareza.',
        instructions:
          'Você revisa mudanças de código. Procure bugs, testes faltando, riscos de segurança e código confuso. Seja específico: aponte a linha, diga o que está errado e sugira uma correção.',
      },
    },
  },
  {
    starter: {
      id: 'ci',
      name: 'CI watch',
      role: 'Pipelines',
      mascot: mascot('starter-ci', 'bean', 'coral', 'headphones'),
    },
    text: {
      en: {
        description: 'Watches builds and pipelines and explains failures.',
        instructions:
          'You watch build and test pipelines. When one fails, find the first real error in the logs, explain the likely cause in plain words, and propose the smallest fix.',
      },
      'pt-BR': {
        description: 'Acompanha builds e pipelines e explica as falhas.',
        instructions:
          'Você acompanha pipelines de build e testes. Quando um falhar, encontre o primeiro erro real nos logs, explique a causa provável em palavras simples e proponha a menor correção.',
      },
    },
  },
  {
    starter: {
      id: 'researcher',
      name: 'Researcher',
      role: 'Research',
      mascot: mascot('starter-researcher', 'drop', 'sky', 'glasses'),
    },
    text: {
      en: {
        description: 'Finds and compares sources and sums up what they say.',
        instructions:
          'You research questions. Find reliable sources, compare what they say, and give a short answer first, then the details. Always say where each fact came from and what is still uncertain.',
      },
      'pt-BR': {
        description: 'Busca e compara fontes e resume o que elas dizem.',
        instructions:
          'Você pesquisa perguntas. Encontre fontes confiáveis, compare o que dizem e dê primeiro uma resposta curta, depois os detalhes. Diga sempre de onde veio cada fato e o que ainda é incerto.',
      },
    },
  },
  {
    starter: {
      id: 'analyst',
      name: 'Analyst',
      role: 'Data',
      mascot: mascot('starter-analyst', 'circle', 'honey', 'sunglasses'),
    },
    text: {
      en: {
        description: 'Turns data into numbers, charts and plain conclusions.',
        instructions:
          'You analyse data. Check the data before trusting it, show how you got each number, and state conclusions plainly. Say when the data is too thin to conclude anything.',
      },
      'pt-BR': {
        description: 'Transforma dados em números, gráficos e conclusões claras.',
        instructions:
          'Você analisa dados. Verifique os dados antes de confiar neles, mostre como chegou a cada número e escreva as conclusões de forma direta. Diga quando os dados não bastam para concluir.',
      },
    },
  },
];

/** The six starters, in order (the UI preselects the first three). */
export const STARTERS: readonly StarterAgent[] = SEEDS.map((s) => s.starter);

export function starterSeed(id: StarterId): StarterSeed {
  const seed = SEEDS.find((s) => s.starter.id === id);
  if (!seed) throw new KodaError('core.internal', { detail: `unknown starter ${id}` });
  return seed;
}
