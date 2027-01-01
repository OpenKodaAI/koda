interface Pin {
  url: string;
  size: number;
  sha256: string;
}
export declare function fetchPinned(
  pin: Pin,
  get?: (url: string) => Promise<Response>,
): Promise<Buffer>;
export declare function zigFolder(): Promise<string>;
export declare function zigEnv(): NodeJS.ProcessEnv;
