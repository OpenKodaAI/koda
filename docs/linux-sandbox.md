# Linux: the sandbox on Ubuntu 23.10 and later

Koda needs a Linux feature called user namespaces twice: the pages of the app run in the sandbox of
Chromium, and the commands of agents run in a sandbox made by `bubblewrap`. Ubuntu 23.10 and later give
user namespaces only to programs that have an AppArmor profile. Pick one of these three ways.

## 1. Install the `deb` (recommended)

```bash
sudo apt install ./Koda-<version>-<arch>.deb
```

It installs the profile `/etc/apparmor.d/dev.koda.app`, and nothing else is needed. Ubuntu 26.04 also has a
profile for `/usr/bin/bwrap` that stops the sandbox of commands. Koda sees that and uses a copy of the program
in its own folder, which has the rights of Koda.

## 2. Give the AppImage a profile

An AppImage cannot install a profile, so it says "Koda cannot start safely here" and ends. Keep the file
in one place, for example `~/Applications`, and write this to `/etc/apparmor.d/dev.koda.appimage`, with
your own path:

```text
abi <abi/4.0>,
include <tunables/global>

profile dev.koda.appimage "/home/you/Applications/Koda*.AppImage" flags=(unconfined) {
  userns,

  include if exists <local/dev.koda.appimage>
}
```

Then load it, and start Koda again:

```bash
sudo apparmor_parser -r /etc/apparmor.d/dev.koda.appimage
```

Every file that matches the path gets this right. Do not use a folder that other programs write to, such
as `~/Downloads`.

## 3. Turn the restriction off for the whole computer

```bash
echo 'kernel.apparmor_restrict_unprivileged_userns=0' | sudo tee /etc/sysctl.d/60-koda-userns.conf
sudo sysctl --system
```

This gives user namespaces to **every** program of this computer again. Ubuntu restricts them because they
open parts of the kernel in which attackers have found errors. Koda never changes this setting by itself.

## The sandbox of commands still does not start

Settings → Permissions & safety shows the reason and has the same answer for each host. Install the two
programs that it uses first. `apt` does it with the `deb`; the AppImage needs it by hand:

```bash
sudo apt install bubblewrap socat
```

A host that Koda works on over SSH has its own rules. There, a profile for the installed Koda does not
help, because commands start from your login: use way 3 on that host, or let commands run there without a
sandbox in Koda's settings.

## Start without the sandbox of Chromium

`./Koda-<version>.AppImage --no-sandbox` starts Koda without it. A page with a mistake in it can then do
everything that your account can do. Use it only to look for the cause of a problem.
