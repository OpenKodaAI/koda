import type { Reporter, TestModule } from 'vitest/node';
import { answered, coverageRows, unanswered, type ContractMeta, type RunCase } from './matrix';

function fixtures(modules: readonly TestModule[]) {
  const cases: RunCase[] = [];
  const paths = new Set<string>();
  for (const module of modules) {
    const file = module.relativeModuleId;
    const info: ContractMeta = module.meta();
    for (const path of info.rpcPaths ?? []) paths.add(path);
    if (info.rpcCalls) cases.push({ file, state: 'setup', calls: info.rpcCalls });
    for (const test of module.children.allTests()) {
      const metadata: ContractMeta = test.meta();
      cases.push({ file, state: test.result().state, calls: metadata.rpcCalls ?? [] });
    }
  }
  return { paths, cases };
}

function report(modules: readonly TestModule[]) {
  const { paths, cases } = fixtures(modules);
  const rows = coverageRows(paths, cases);
  for (const row of rows) process.stdout.write(`RPC ${JSON.stringify(row)}\n`);
  for (const row of cases.filter(({ state }) => state === 'failed')) {
    const last = row.calls.at(-1);
    if (last) process.stdout.write(`RPC failed ${row.file} ${JSON.stringify(last)}\n`);
  }
  const missing = unanswered(rows);
  function summaryFor(milestone: 'm4' | 'm5' | 'm6') {
    const scope = rows.filter(({ real }) => real[milestone]);
    const typedOnly = (leg: 'mock' | 'real') =>
      scope.filter((row) => !row[leg].validated && answered(row[leg])).map(({ path }) => path);
    return {
      active: scope.length,
      validatedBoth: scope.filter(({ real, mock }) => real.validated && mock.validated).length,
      typedOnly: { mock: typedOnly('mock'), real: typedOnly('real') },
    };
  }
  const summary = {
    m4: summaryFor('m4'),
    m5: summaryFor('m5'),
    m6: summaryFor('m6'),
    registered: rows.length,
    shipped: rows.length,
    deferred: [],
    mock: rows.filter(({ mock }) => answered(mock)).length,
    real: rows.filter(({ real }) => answered(real)).length,
    both: rows.filter(({ real, mock }) => answered(real) && answered(mock)).length,
    validatedBoth: rows.filter(({ real, mock }) => real.validated && mock.validated).length,
    skipped: cases.filter(({ state }) => state === 'skipped').length,
    skippedFiles: [
      ...new Set(cases.filter(({ state }) => state === 'skipped').map(({ file }) => file)),
    ].sort(),
    failed: cases.filter(({ state }) => state === 'failed').length,
    missing,
  };
  process.stdout.write(`RPC summary ${JSON.stringify(summary)}\n`);
  if (!rows.length || missing.length) process.exitCode = 1;
}

export class ContractMatrixReporter implements Reporter {
  onTestRunEnd(modules: readonly TestModule[]) {
    report(modules);
  }
}

// Vitest loads custom reporters by their default export.
export default ContractMatrixReporter;
