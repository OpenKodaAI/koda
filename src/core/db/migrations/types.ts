/**
 * A forward-only migration (L02 §5.4), embedded as a TS module so bundling keeps it. The checksum
 * is the sha256 of `id` and `sql`; changing an applied migration's text is refused at boot.
 * Data migrations (`up(tx)`) are not needed yet and are not supported in M0.
 */
export interface Migration {
  /** `YYYYMMDDHHmmss_<module>_<slug>`. */
  id: string;
  sql: string;
}
