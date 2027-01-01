/** One word for a POSIX shell, whatever is in it. */
export const quoted = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`;
