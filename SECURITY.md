# Security

## Reporting a vulnerability

Please do not open a public issue. Use GitHub's **Report a vulnerability** button on the
repository's Security tab, which opens a private advisory with the maintainers. You should get
a reply within a week.

## What the server exposes

`napkin open` and `napkin serve` start an HTTP server that can read and write files inside the
workspace folder you give it.

- It binds to `127.0.0.1` by default and rejects cross-origin browser requests.
- On any other host it refuses to start without `NAPKIN_TOKEN`, unless you set
  `NAPKIN_ALLOW_INSECURE_NO_AUTH=true`.
- Anyone who holds the token can read and write every file in the workspace. Treat it like an
  SSH key, and put the server behind TLS when it leaves your machine
  ([deploy/README.md](deploy/README.md)).

Reports we especially want: reading or writing outside the workspace, bypassing the token or
origin checks, and crashes from a crafted HTML, CSS, SVG, font or image file.

Artboards never run JavaScript, so script injection in an artboard is not in scope. Rendering
never fetches a remote URL: only local files and `data:` URIs load.

The program itself makes two kinds of requests, both through the system's `curl`:

- An explicit `font_install` downloads a Google Font into the workspace.
- The Mac app asks GitHub for the `SHA256SUMS` of the newest release once when it opens
  (`NAPKIN_NO_UPDATE_CHECK=1` turns that off). It downloads the release only when you press
  **Update** or run `napkin update`, and installs it only when its checksum, its signature and its
  version are right. The app is signed without a developer account, so the signature shows that it is
  whole, not who made it: that rests on HTTPS and on GitHub.
