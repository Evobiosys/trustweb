profiles/<name>/index.html + assets = public profile page for trustweb.one/<name> (static, hand-curated, AI-written text flagged on the page).
Deploy: scp index.html -> /srv/questhub-static/trustweb-one/<name>.html ; assets -> /srv/questhub-static/trustweb-one/<name>/ (Caddy: a real page of that name wins over the /who/ redirect; no Caddy change).
Note: portrait must be served at /<name>/portrait.jpg, so the page file is <name>.html and the assets dir <name>/ (trailing-slash safe: dir has no index.html, so /<name> resolves to <name>.html).
