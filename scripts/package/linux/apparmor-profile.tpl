# Lets Koda and the sandbox of its commands make user namespaces (L29 §5.1). Nothing is confined.
abi <abi/4.0>,
include <tunables/global>

profile dev.koda.app "/opt/${sanitizedProductName}/${executable}" flags=(unconfined) {
  userns,

  # Site-specific additions and overrides. See local/README for details.
  include if exists <local/dev.koda.app>
}
