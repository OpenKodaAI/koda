import process from 'node:process';
import { build } from 'vite';

/** `pnpm build:pwa` (L30 §5.12): the app of the phone in `out/pwa`, or in the folder it is given. Not every shell has `A=1 cmd`. */
process.env.KODA_PWA = '1';
const [outDir] = process.argv.slice(2);
await build({ configFile: 'vite.web.config.ts', ...(outDir ? { build: { outDir } } : {}) });
