import { TestRunner } from 'vitest';
import { meta } from '@koda/contracts/rpc';
import type { ContractMeta, Leg, Observation } from './matrix';

// Vitest isolates files and workers. Only paths, outcomes and catalogue codes cross that boundary.
const file: ContractMeta = TestRunner.getCurrentSuite().file.meta;
file.rpcPaths = Object.keys(meta);

export function observe(leg: Leg, path: string) {
  const info: ContractMeta = TestRunner.getCurrentTest()?.meta ?? file;
  const calls = (info.rpcCalls ??= []);
  const call: Observation = { leg, path, result: 'pending' };
  calls.push(call);
  return call;
}
