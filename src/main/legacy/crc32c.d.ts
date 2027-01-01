declare module 'crc-32/crc32c.js' {
  import type { buf } from 'crc-32';
  const crc32c: { buf: typeof buf };
  export default crc32c;
}
