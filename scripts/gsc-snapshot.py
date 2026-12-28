#!/usr/bin/env python3
"""Weekly Search Console snapshot of this site, as one JSON file.

Reads Search Analytics through the Search Console API with a read-only service
account and writes 12 whole weeks (Monday-Sunday) of clicks, impressions and
positions. `gsc-snapshot.yml` runs it weekly and keeps the file as the artifact
`gsc-snapshot`; AI Dreaming Center reads that artifact, so the names of the keys
below are a contract with it. Same format as in micode-ai/ai-budget-assistant.

Auth (first match wins):
  --key-file PATH                  service-account JSON key file
  GSC_SERVICE_ACCOUNT_JSON (env)   the contents of that file (CI secret)
The service account must be a user (Restricted is enough) of the property SITE.

  python scripts/gsc-snapshot.py --key-file key.json --json snapshot.json

No model call, and nothing is written to Google.
"""
import argparse
import datetime as dt
import json
import os
import subprocess
import sys
import urllib.parse

SITE = "sc-domain:eksiegowyai.pl"
# Commits that touch these paths change what visitors and Google see.
SITE_PATHS = ["packages/web/content", "packages/web/public", "packages/web/src"]

SCOPE = "https://www.googleapis.com/auth/webmasters.readonly"
API = "https://searchconsole.googleapis.com/webmasters/v3/sites/{}/searchAnalytics/query"
# Search Console lags about two days and revises the last ones, so a week is
# taken only once its Sunday is at least LAG_DAYS old.
LAG_DAYS = 3
WEEKS = 12
PAGE = 25000  # the API's cap on rows per answer


def session_from_key(key_file):
    from google.auth.transport.requests import AuthorizedSession
    from google.oauth2 import service_account
    if key_file:
        creds = service_account.Credentials.from_service_account_file(key_file, scopes=[SCOPE])
    else:
        raw = os.environ.get("GSC_SERVICE_ACCOUNT_JSON", "").strip()
        if not raw:
            sys.exit("no credentials: pass --key-file or set GSC_SERVICE_ACCOUNT_JSON")
        creds = service_account.Credentials.from_service_account_info(json.loads(raw), scopes=[SCOPE])
    return AuthorizedSession(creds)


def query(session, start, end, dimensions):
    """All rows of the range."""
    url = API.format(urllib.parse.quote(SITE, safe=""))
    rows = []
    while True:
        r = session.post(url, timeout=60, json={
            "startDate": start.isoformat(), "endDate": end.isoformat(), "dimensions": dimensions,
            "type": "web", "rowLimit": PAGE, "startRow": len(rows)})
        if r.status_code != 200:
            sys.exit(f"Search Console API {r.status_code}: {r.text[:500]}")
        page = r.json().get("rows", [])
        rows += [{k: x[k] for k in ("keys", "clicks", "impressions", "position")} for x in page]
        if len(page) < PAGE:
            return rows


def week_range(today):
    """Monday of the first week and Sunday of the last settled one."""
    end = today - dt.timedelta(days=LAG_DAYS)
    end -= dt.timedelta(days=(end.weekday() + 1) % 7)
    return end - dt.timedelta(days=7 * WEEKS - 1), end


def site_changes(start, end):
    """[[date, "site", subject]] of the commits that changed public pages."""
    root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    out = subprocess.run(
        ["git", "log", "--no-merges", f"--since={start} 00:00", f"--until={end} 23:59:59",
         "--date=short", "--format=%ad%x09%s", "--", *SITE_PATHS],
        capture_output=True, text=True, encoding="utf-8", check=True, cwd=root).stdout
    return [[day, "site", subject] for day, subject in
            (line.split("\t", 1) for line in out.splitlines() if line)]


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--key-file")
    ap.add_argument("--json", required=True, help="write the snapshot here")
    args = ap.parse_args()

    today = dt.date.today()
    start, end = week_range(today)
    session = session_from_key(args.key_file)
    snap = {
        "site": SITE, "start": start.isoformat(), "end": end.isoformat(), "fetched": today.isoformat(),
        # Totals need their own query: a search that shows two pages counts once here.
        "by_date": query(session, start, end, ["date"]),
        "by_date_page": query(session, start, end, ["date", "page"]),
        "last_week_page_query": query(session, end - dt.timedelta(days=6), end, ["page", "query"]),
        "changes": site_changes(start, end),
    }
    with open(args.json, "w", encoding="utf-8") as f:
        json.dump(snap, f)
    print(f"{SITE} {start} - {end}: {len(snap['by_date'])} days with data, "
          f"{len({r['keys'][1] for r in snap['by_date_page']})} pages, {len(snap['changes'])} site commits")


if __name__ == "__main__":
    main()
