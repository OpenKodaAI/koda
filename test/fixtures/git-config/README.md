# Git configuration reference

Keep this inventory independent of the production policy. The
[verification notes](../../../docs/research/git/verification.md) record
the exact source archive, refresh commands and classification criteria.

1. Capture `LC_ALL=C git help --config` with Git 2.56.1. Check the original
   digest and remove the final blank line and help sentence. The result is
   `git-2.56.1.txt` with 1,011 names and templates.
2. In the same release, inspect `Documentation/config/*.adoc`. For each
   configuration heading, record the filename, line and SHA-256 of the text
   from that heading up to the next matching heading or end of file.
   [sections.json](sections.json) is a review index of 754 names. Its match
   tags are search hints for program, transport and other sensitive settings.
   A missing tag does not imply a safe behavior. Some templates are documented
   in other manuals.
3. Check the manuals and command paths before updating the 261 decisions in
   [reference.json](reference.json). Include settings indirectly affecting
   helpers, URLs and submodules. Preserve subsection case. A classification
   as unreachable requires an exclusion in the supported operations.
4. Include a synthetic extra command in a copy of the reference and require
   the completeness test to report it. A second copy of the implementation's
   table cannot supply this independent comparison.
