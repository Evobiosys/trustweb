profiles/<name>/index.html + <name>-portrait.jpg = public profile page for trustweb.one/<name> (static, hand-curated, AI-written text flagged on the page).
Deploy (no Caddy change: a real page of that name wins over the /who/ redirect):
  scp <name>/index.html questhub:/srv/questhub-static/trustweb-one/<name>.html
  scp <name>/<name>-portrait.jpg questhub:/srv/questhub-static/trustweb-one/
Check: curl -sI https://trustweb.one/<name>  -> 200 (was 302 to app.trustweb.one/who/<name>)
