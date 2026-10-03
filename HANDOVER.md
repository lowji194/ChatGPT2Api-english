# chatgpt2api production handover

Updated: 2026-10-03 12:52 +07

## Current architecture

`chatgpt2api` runs directly on the host. Docker is not used by this application.

```text
Internet -> aaPanel Nginx -> 127.0.0.1:3100 -> Python/FastAPI (systemd)
FastAPI -> Privoxy 127.0.0.1:8118 -> WARP SOCKS5 127.0.0.1:40000 -> Internet
FastAPI -> FlareSolverr 127.0.0.1:8191
FastAPI -> local SQLite `/www/wwwroot/gpt.theloi.io.vn/data/accounts.db`
```

The backend remains Python/FastAPI. The frontend remains Next.js/TypeScript and is served from the built `web_dist` directory.

## Paths and services

- Source: `/www/wwwroot/gpt.theloi.io.vn`
- Application service: `/etc/systemd/system/chatgpt2api.service`
- Application environment: `/etc/chatgpt2api/chatgpt2api.env`
- FlareSolverr service: `/etc/systemd/system/flaresolverr.service`
- Application config: `/www/wwwroot/gpt.theloi.io.vn/config.json`
- Persistent data: `/www/wwwroot/gpt.theloi.io.vn/data`
- SQLite database: `/www/wwwroot/gpt.theloi.io.vn/data/accounts.db`
- Nginx site: `/www/server/panel/vhost/nginx/gpt.theloi.io.vn.conf`
- Main backup: `/root/backups/chatgpt2api-clean-docker-20261003-103054`
- MySQL-to-SQLite backup: `/root/backups/chatgpt2api-mysql-to-sqlite-20261003-105740`
- Pre-v1.8/English backup: `/root/backups/chatgpt2api-pre-v1.8-english-20261003-113905`
- Pre-SaaS-UI backup: `/root/backups/chatgpt2api-pre-saas-ui-20261003-124625`
- Earlier source rollback: `/root/backups/chatgpt2api-old-source-20261003-1026`

System services:

- `chatgpt2api.service`: Uvicorn on `127.0.0.1:3100`
- `warp-svc.service`: WARP SOCKS5 on `127.0.0.1:40000`
- `privoxy.service`: HTTP proxy on `127.0.0.1:8118`
- `flaresolverr.service`: FlareSolverr on `127.0.0.1:8191`

## Start, stop, restart, and logs

```bash
systemctl status chatgpt2api.service warp-svc.service privoxy.service flaresolverr.service
systemctl restart chatgpt2api.service
systemctl stop chatgpt2api.service
systemctl start chatgpt2api.service
journalctl -u chatgpt2api.service -n 200 --no-pager
journalctl -u chatgpt2api.service -f
```

Restart the proxy chain only when needed:

```bash
systemctl restart warp-svc.service privoxy.service flaresolverr.service
```

## Edit and deploy source without Docker

Python source is loaded from `/www/wwwroot/gpt.theloi.io.vn`. After changing backend code:

```bash
cd /www/wwwroot/gpt.theloi.io.vn
.venv/bin/python -m compileall -q api services utils main.py
systemctl restart chatgpt2api.service
curl -fsS http://127.0.0.1:3100/health
```

For Python dependency changes, install into the existing virtual environment after reviewing the lock/project changes:

```bash
cd /www/wwwroot/gpt.theloi.io.vn
.venv/bin/pip install -r requirements.txt   # only if a reviewed requirements file exists
systemctl restart chatgpt2api.service
```

This repository currently uses `pyproject.toml` and `uv.lock`; do not invent or overwrite a requirements file. Use the project's selected dependency workflow and verify imports before restarting production.

For frontend changes:

```bash
cd /www/wwwroot/gpt.theloi.io.vn/web
npm install
npm run build
cd ..
rsync -a --delete web/out/ web_dist/
systemctl restart chatgpt2api.service
```

The deployed frontend is English. User-facing strings are localized directly in `web/src`, while Chinese account-status values remain unchanged internally for API and database compatibility. `CHANGELOG.md` contains the localized release notes embedded at build time. The version checker fetches only the newest version number, so untranslated upstream notes do not replace the local English notes at runtime.

The SaaS interface design source of truth is `design-system/chatgpt2api-console/MASTER.md`. It defines the responsive sidebar shell, semantic colors, typography, density, interaction, dark mode, and accessibility rules. Keep new pages and components aligned with this file. The main shared styling lives in `web/src/app/globals.css` and `web/src/components/ui`; avoid page-specific replacements for shared primitives.

## SQLite verification and backup

Production storage uses SQLite in WAL mode. The former MySQL database remains unchanged as a rollback source; port 3306 must not be exposed publicly.

```bash
/www/wwwroot/gpt.theloi.io.vn/.venv/bin/python - <<'PY'
from sqlalchemy import create_engine, text
engine = create_engine("sqlite:////www/wwwroot/gpt.theloi.io.vn/data/accounts.db")
with engine.connect() as conn:
    print(conn.execute(text("SELECT COUNT(*) FROM accounts")).scalar())
    print(conn.execute(text("SELECT COUNT(*) FROM auth_keys")).scalar())
    print(conn.execute(text("PRAGMA journal_mode")).scalar())
    print(conn.execute(text("PRAGMA integrity_check")).scalar())
engine.dispose()
PY
```

Create a consistent SQLite backup through SQLite's backup API rather than copying only the main file while the service is running.

## WARP and Privoxy verification

```bash
curl -fsS --socks5-hostname 127.0.0.1:40000 \
  https://www.cloudflare.com/cdn-cgi/trace | awk -F= '$1=="warp"'

curl -fsS -x http://127.0.0.1:8118 \
  https://www.cloudflare.com/cdn-cgi/trace | awk -F= '$1=="warp"'

curl -fsS http://127.0.0.1:8191/ >/dev/null
```

Both proxy commands must print `warp=on`.

## HTTP verification

```bash
curl -fsS -o /dev/null -w '%{http_code}\n' http://127.0.0.1:3100/
curl -fsS -o /dev/null -w '%{http_code}\n' http://127.0.0.1:3100/health
curl -fsS -o /dev/null -w '%{http_code}\n' https://gpt.theloi.io.vn/health
```

## Updating from upstream safely

```bash
cd /www/wwwroot/gpt.theloi.io.vn
git -c safe.directory=/www/wwwroot/gpt.theloi.io.vn status
git -c safe.directory=/www/wwwroot/gpt.theloi.io.vn fetch origin
git -c safe.directory=/www/wwwroot/gpt.theloi.io.vn log --oneline HEAD..origin/main
git -c safe.directory=/www/wwwroot/gpt.theloi.io.vn diff HEAD..origin/main
```

Create a source/config backup and a consistent SQLite backup before merging. Preserve or commit local changes and review upstream differences. Never use `git reset --hard` or `git clean` on production. After merging, update the virtual environment if dependencies changed, rebuild `web_dist` if frontend files changed, restart the service, and repeat all live checks.

As checked on 2026-10-03, upstream `origin/main` and tag `v1.8.0` were merged. Local SQLite support and native deployment changes were preserved in separate local commits. Production is therefore ahead of `origin/main`; future updates must merge upstream rather than resetting the branch. Review conflicts in the SQLite storage adapter, localized frontend strings, and `CHANGELOG.md`, then rebuild the frontend and repeat all live checks.

## Docker removal status

The `chatgpt2api` Docker containers, `chatgpt2api_default` network, and these application-specific image tags were removed:

- `chatgpt2api:warp`
- `caomingjun/warp:latest`
- `lusky3/privoxy:latest`
- `ghcr.io/flaresolverr/flaresolverr:latest`

Docker Engine remains installed because unrelated `9router` and `earn-*` workloads use it. Upstream Dockerfile and Compose files remain in Git as source artifacts only; no `chatgpt2api` Docker object uses them.

## Rollback

The current native SQLite runtime is the production target. Configuration and source snapshots are in `/root/backups/chatgpt2api-clean-docker-20261003-103054`, including:

- `source-full.tar.gz`
- verified `mysql-chatgpt2api.complete.sql.gz`
- Nginx configuration
- systemd units and environment
- Docker-era configuration and manifests

The pre-migration MySQL environment and a fresh verified MySQL dump are in `/root/backups/chatgpt2api-mysql-to-sqlite-20261003-105740`. To roll back storage, stop `chatgpt2api.service`, restore `chatgpt2api.env.mysql` to `/etc/chatgpt2api/chatgpt2api.env`, and start the service. The MySQL database was not deleted or modified by the migration.

An earlier full source tree is retained at `/root/backups/chatgpt2api-old-source-20261003-1026`.

## Production verification completed

After switching to native operation on 2026-10-03:

- All four system services were enabled, active, and had zero restarts across checks 15 seconds apart.
- Local `/` and `/health` returned HTTP 200.
- Domain `/`, `/health`, and authenticated `/v1/models` returned HTTP 200.
- SQLite contained 9 accounts and 1 auth key, used WAL mode, and passed `PRAGMA integrity_check`.
- The unchanged MySQL rollback source also contained 9 accounts and 1 auth key.
- A real completion returned HTTP 200 with a normal stop reason.
- Streaming SSE returned HTTP 200 and ended with `data: [DONE]`.
- SOCKS WARP and Privoxy egress both returned `warp=on`.
- FlareSolverr returned HTTP 200.
- Post-cutover application logs had no traceback, `OperationalError`, SQLite lock/open error, DNS error, or proxy error.
- No `chatgpt2api` container, Docker network, or application-specific Docker image tag remained.

After the v1.8.0 and English frontend deployment on 2026-10-03:

- Next.js production build and `tsc --noEmit` passed.
- The deployed assets contained the English navigation, login, account-management, and localized release-note text; known Chinese UI phrases were absent.
- Local and domain `/` and `/health` returned HTTP 200.
- Unauthenticated `/v1/models` returned HTTP 401 and authenticated `/v1/models` returned HTTP 200 with 10 models.
- A real completion returned HTTP 200, and SSE returned HTTP 200 with `text/event-stream` and terminated with `data: [DONE]`.
- SQLite still contained 9 accounts and 1 auth key, used WAL mode, and passed its integrity check.
- SOCKS WARP and Privoxy egress both returned `warp=on`.

After the SaaS UI deployment on 2026-10-03:

- The responsive desktop sidebar, mobile app bar/drawer, login experience, shared controls, data tables, tabs, dialogs, page headers, and light/dark themes were redesigned.
- Next.js production build and `tsc --noEmit` passed.
- Browser checks passed at 1440×1000 and 390×844; the 390px viewport had no document-level horizontal overflow and no visible web pointer target smaller than 24px.
- Reduced-motion behavior is defined globally, viewport zoom remains enabled, and navigation controls have text labels and visible focus states.

After the clean UI rebuild on 2026-10-03:

- The previous compatibility CSS layer was removed. Layout, theme, sidebar, mobile header, cards, forms, dialogs, tables, tabs, and page headers now use shared semantic design tokens and components.
- Dense dashboard spacing replaced oversized section spacing. Account metrics use a six-column desktop grid and a two-column mobile grid.
- Long and repeated actions were shortened, with descriptive titles or accessible labels retained where needed. Emoji controls were replaced with Lucide icons.
- Next.js production build and `tsc --noEmit` passed. Live browser checks passed at 1440×1000 and 390×844, and the mobile document had no horizontal overflow.
- The pre-deployment UI backup is `/root/backups/chatgpt2api-pre-clean-ui-20261003-133509`.
- The immediately previous deployed frontend remains at `/www/wwwroot/gpt.theloi.io.vn/web_dist.pre-clean-ui-20261003-133509` for direct rollback.

After the menubar workspace rebuild on 2026-10-03:

- The sidebar shell was removed across every route and replaced by a shared horizontal menubar. Mobile uses the same menu as a horizontally scrollable bar.
- Administrator login and the brand link open `/accounts`; non-administrator login still opens `/image`.
- Accounts now uses a unified status strip and a nine-column operations table. Related fields are grouped, and reset time remains on one line with the exact timestamp available as a tooltip.
- Generate, Library, Activity, Playground, Settings, and Login use the same full-width workspace, background, surface, control, and navigation system.
- Stored Chinese log summaries are translated at render time, while new call/account logs are written with English summaries and identity labels.
- The rollback backup made before this deployment is `/root/backups/chatgpt2api-pre-menubar-rebuild-20261003-144240`.
