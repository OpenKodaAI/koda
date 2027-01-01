const { process } = globalThis;
process.stdin.resume();
process.stdout.write(
  JSON.stringify({ argv: process.argv.slice(2), keys: Object.keys(process.env) }) + '\n',
);
process.stderr.write(JSON.stringify(process.argv.slice(2)) + '\n');
