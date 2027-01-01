#!/bin/sh
# Runs as root before the package goes (L29 §5.11). dpkg says "upgrade" when a newer Koda follows.
[ "$1" = remove ] || exit 0

app='/opt/Koda/koda'
entry='.config/autostart/dev.koda.app.desktop'

# Everything in a home folder happens as its person, with nothing of the environment of root.
as() {
  who=$1
  place=$2
  shift 2
  runuser -u "$who" -- env -i HOME="$place" USER="$who" LOGNAME="$who" PATH=/usr/bin:/bin "$@" \
    < /dev/null
}

getent passwd | while IFS=: read -r user _ id _ _ home _; do
  { [ "$id" -ge 1000 ] && [ "$id" -lt 65534 ]; } || continue
  as "$user" "$home" test -f "$home/$entry" || continue
  # Koda removes what it made. The data stays: a package does not ask, so it does not delete.
  as "$user" "$home" timeout -k 5 70 "$app" --ozone-platform=headless --prepare-removal || true
  as "$user" "$home" rm -f "$home/$entry" || true
done
# A person who removes the package gets it removed.
exit 0
