#!/bin/sh
# What macOS says about a signed package, before anybody downloads it (L29 §5.4). Every program inside
# needs the Developer ID, the hardened runtime and a time stamp, or notarisation refuses the app.
set -eu
app=$(echo release/mac*/Koda.app)
codesign --verify --deep --strict --verbose=2 "$app"
spctl --assess --type execute --verbose=2 "$app"
xcrun stapler validate "$app"
for file in "$app" "$app"/Contents/Resources/resources/helpers/koda-hook \
  "$app"/Contents/Resources/resources/host-helpers/darwin-*/koda-hook; do
  about=$(codesign --display --verbose=4 "$file" 2>&1)
  for word in 'Authority=Developer ID Application' '(runtime)' 'Timestamp='; do
    case $about in *"$word"*) ;; *) echo "$file has no $word" >&2 && exit 1 ;; esac
  done
done
