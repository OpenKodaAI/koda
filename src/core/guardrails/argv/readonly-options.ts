/**
 * The options of each program of the read-only table (L09 §5.7.3), GNU and BSD together. An option
 * that is not here is not known, and its line is not read-only: that covers what writes, runs
 * another program or takes the names of its files from a file (`sort -o`, `rg --pre`, `wc
 * --files0-from`), and every option that a later version brings.
 */

export interface OptionRow {
  /** Letters without a value. */
  flags?: string;
  /** Letters with a value: attached, or the next word. */
  values?: string;
  /** Letters whose value is a file that is read. */
  files?: string;
  /** Long options without a value of their own word (`--color=auto` counts as one). */
  long?: string;
  longValues?: string;
  longFiles?: string;
  /** Options that take a name and a value (`jq --arg name value`), and with a file as the value. */
  pairs?: string;
  pairFiles?: string;
  /** `head -5`. */
  numeric?: true;
  /** The program takes no beginning of a long option for the whole one. */
  exact?: true;
}

/** Programs that open no file by name: their words are not read. */
export const NO_FILES: ReadonlySet<string> = new Set([
  'pwd',
  'which',
  'basename',
  'dirname',
  'echo',
  'printf',
  'uname',
  'whoami',
]);

const SUMS: OptionRow = {
  flags: 'bctwzqr',
  long: 'binary check tag text zero ignore-missing quiet status strict warn version help',
};

export const OPTIONS: Readonly<Record<string, OptionRow>> = {
  ls: {
    flags: 'aAbBcCdDfFgGhHiklLmnNoOpqQrRsStTuUvWxXZ1@%',
    values: 'Iw',
    long: 'all almost-all author escape ignore-backups color classify directory dired file-type full-time group-directories-first no-group human-readable si dereference dereference-command-line dereference-command-line-symlink-to-dir hyperlink inode kibibytes literal numeric-uid-gid hide-control-chars show-control-chars quote-name reverse recursive size context zero version help',
    longValues:
      'block-size format hide indicator-style ignore quoting-style sort time time-style tabsize width',
  },
  cat: {
    flags: 'AbeEnstTuv',
    long: 'show-all number-nonblank show-ends number squeeze-blank show-tabs show-nonprinting version help',
  },
  head: {
    flags: 'qvz',
    values: 'cn',
    numeric: true,
    long: 'quiet silent verbose zero-terminated version help',
    longValues: 'bytes lines',
  },
  tail: {
    flags: 'qrvz',
    values: 'bcns',
    numeric: true,
    long: 'quiet silent verbose zero-terminated retry version help',
    longValues: 'bytes lines pid sleep-interval max-unchanged-stats',
  },
  wc: {
    flags: 'clLmw',
    long: 'bytes chars lines max-line-length words debug version help',
    longValues: 'total',
  },
  stat: {
    flags: 'fFlLnqrstx',
    values: 'c',
    long: 'dereference file-system terse version help',
    longValues: 'cached format printf',
  },
  du: {
    flags: '0abcDghHkIlLmPrsSx',
    values: 'Bdt',
    files: 'X',
    long: 'all apparent-size bytes count-links dereference dereference-args human-readable inodes no-dereference null one-file-system separate-dirs si summarize time total version help',
    longValues: 'block-size exclude max-depth threshold time-style',
    longFiles: 'exclude-from',
  },
  df: {
    flags: 'agchHiIklmnPTY',
    values: 'Btx',
    long: 'all human-readable inodes local no-sync output portability print-type si sync total version help',
    longValues: 'block-size exclude-type type',
  },
  realpath: {
    flags: 'eELmPqsz',
    long: 'canonicalize canonicalize-existing canonicalize-missing logical no-symlinks physical quiet strip zero version help',
    longValues: 'relative-base relative-to',
  },
  sha256sum: SUMS,
  md5sum: SUMS,
  cmp: {
    flags: 'blshxz',
    values: 'in',
    long: 'print-bytes quiet silent verbose version help',
    longValues: 'bytes ignore-initial',
  },
  diff: {
    flags: 'abBcdeEHinNpPqrstTuwyZ',
    values: 'CDFILSUWx',
    files: 'X',
    numeric: true,
    long: 'brief color context ed expand-tabs ignore-all-space ignore-blank-lines ignore-case ignore-file-name-case ignore-space-change ignore-tab-expansion ignore-trailing-space initial-tab left-column minimal new-file no-dereference no-ignore-file-name-case normal rcs recursive report-identical-files show-c-function side-by-side speed-large-files strip-trailing-cr suppress-blank-empty suppress-common-lines text unidirectional-new-file unified version help',
    longValues:
      'exclude horizon-lines ifdef ignore-matching-lines label palette show-function-line starting-file tabsize width',
    longFiles: 'exclude-from from-file to-file',
  },
  sort: {
    flags: 'bcCdfghiMmnrRsuVz',
    values: 'kSt',
    long: 'check debug dictionary-order general-numeric-sort human-numeric-sort ignore-case ignore-leading-blanks ignore-nonprinting merge month-sort numeric-sort random-sort reverse stable unique version-sort zero-terminated version help',
    longValues: 'batch-size buffer-size field-separator key parallel sort',
  },
  uniq: {
    flags: 'cdDiuz',
    values: 'fsw',
    numeric: true,
    long: 'all-repeated count group ignore-case repeated unique zero-terminated version help',
    longValues: 'check-chars skip-chars skip-fields',
  },
  tree: {
    flags: 'aAcCdDfFghiJnNpqQrsStuUvxX',
    values: 'HILPT',
    exact: true,
    long: 'device dirsfirst du filesfirst gitignore ignore-case info inodes matchdirs metafirst nolinks noreport prune si help version',
    longValues: 'charset filelimit sort timefmt',
    longFiles: 'gitfile infofile',
  },
  date: {
    flags: 'IjnRu',
    values: 'drv',
    long: 'debug iso-8601 rfc-email universal utc uct version help',
    longValues: 'date reference resolution rfc-3339',
  },
  file: {
    flags: '0bEhiIkLlnNprsSv',
    values: 'eFP',
    long: 'apple brief dereference extension keep-going list mime mime-encoding mime-type no-buffer no-dereference no-pad preserve-date print0 raw special-files version help',
    longValues: 'exclude exclude-quiet parameter separator',
  },
  grep: {
    flags: 'abcEFGhHiIlLnopPqrRsTuUvVwxyzZ',
    values: 'ABCdDem',
    files: 'f',
    numeric: true,
    long: 'basic-regexp binary byte-offset color colour count dereference-recursive extended-regexp files-with-matches files-without-match fixed-strings ignore-case initial-tab invert-match line-buffered line-number line-regexp no-filename no-ignore-case no-messages null null-data only-matching perl-regexp quiet recursive silent text with-filename word-regexp version help',
    longValues:
      'after-context before-context binary-files context devices directories exclude exclude-dir include include-dir label max-count regexp',
    longFiles: 'exclude-from file',
  },
  rg: {
    flags: '.0abcFHhIilNnopPqSsuUVvwx',
    values: 'ABCdEegjMmrTt',
    files: 'f',
    exact: true,
    long: 'auto-hybrid-regex binary block-buffered byte-offset case-sensitive column count count-matches crlf debug files files-with-matches files-without-match fixed-strings glob-case-insensitive heading help hidden ignore-case ignore-file-case-insensitive include-zero invert-match json line-buffered line-number line-regexp max-columns-preview mmap multiline multiline-dotall no-binary no-block-buffered no-byte-offset no-column no-config no-crlf no-encoding no-filename no-fixed-strings no-heading no-hidden no-ignore no-ignore-dot no-ignore-exclude no-ignore-files no-ignore-global no-ignore-messages no-ignore-parent no-ignore-vcs no-invert-match no-json no-line-buffered no-line-number no-max-columns-preview no-messages no-mmap no-multiline no-one-file-system no-pcre2 no-require-git no-stats no-text no-trim no-unicode null null-data one-file-system only-matching passthrough passthru pcre2 pcre2-version pretty quiet smart-case sort-files stats stop-on-nonmatch text trace trim type-list unrestricted version vimgrep with-filename word-regexp',
    longValues:
      'after-context before-context color colors context context-separator dfa-size-limit encoding engine field-context-separator field-match-separator generate glob hyperlink-format iglob max-columns max-count max-depth max-filesize maxdepth path-separator regex-size-limit regexp replace sort sortr threads type type-add type-clear type-not',
    longFiles: 'file ignore-file',
  },
  jq: {
    flags: 'abcCefhjMnrRsSV',
    exact: true,
    long: 'args ascii-output binary color-output compact-output exit-status from-file help join-output jsonargs monochrome-output null-input raw-input raw-output raw-output0 seq slurp sort-keys stream stream-errors tab unbuffered version',
    longValues: 'indent',
    pairs: 'arg argjson',
    pairFiles: 'rawfile slurpfile',
  },
};

/** Tests of `find` that take no word after them, and those that take one. None opens a file. */
export const FIND_TESTS: ReadonlySet<string> = new Set(
  '( ) ! , -a -and -d -daystart -depth -empty -executable -false -ignore_readdir_race -ls -mount -nogroup -noignore_readdir_race -noleaf -not -nouser -nowarn -o -or -print -print0 -prune -quit -readable -true -warn -writable -x -xdev -help -version --help --version'.split(
    ' ',
  ),
);
export const FIND_VALUES: ReadonlySet<string> = new Set(
  '-Bmin -Btime -amin -anewer -atime -cmin -cnewer -context -ctime -flags -fstype -gid -group -ilname -iname -inum -ipath -iregex -iwholename -links -lname -maxdepth -mindepth -mmin -mtime -name -newer -path -perm -printf -regex -regextype -samefile -size -type -uid -used -user -wholename -xtype'.split(
    ' ',
  ),
);
