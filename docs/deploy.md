# Deploy

`deploy` lands the worktree branch on `master` and pushes to every configured
remote: `origin` (`forgejo@localhost:mase/singlepagers.git`) and `github`
(public mirror, github.com/myaiexp/singlepagers). Only origin's push
publishes anything.

## Pages

Origin's post-receive hook runs `forgejo-deploy singlepagers <branch>`
(`/usr/local/bin/forgejo-deploy`). It checks the pushed ref out to a temp dir
and copies each top-level `*.html` into `/var/www/html/`, chowned to
`www-data`, mode 644. Nothing below the top level is copied, so `test/smoke.html`
and `relay/` are never published.

## Relay

`deploy` also restarts `singlepagers-relay`, which runs `relay/` from the main
checkout. Its pre-start check refuses a dirty main checkout; unit, logs and
nginx are in [`agent-link.md`](agent-link.md) § Operations.

## Confirming a deploy

Fetch https://mase.fi/yatzy.html, https://mase.fi/chess.html and
https://mase.fi/palaute.html (200 each); https://mase.fi/test/smoke.html must
404.
