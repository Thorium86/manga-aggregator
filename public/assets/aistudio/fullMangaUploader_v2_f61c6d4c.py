#!/usr/bin/env python3
"""
MangaDot Uploader — interactive edition (Linux / LibreWolf)
==============================================================================
MENU FLOW (loops until you exit):
  Main menu → Upload manga →
    1. Dry run or Live upload
    2. New manga entry  /  Existing entry (enter ID or search by title)
    3. Pick a folder from  <script>/scraped/<TODAY>/<manga-name>[N]/
       (each folder: {MANGANAME}.zip + cover.jpg + metadata.json;
        other dates are offered if today has nothing new)
       Or upload all eligible work folders for an artist under scraped/authors/.
    4. Enter the chapter number  (default: last used for this manga + 1,
       cross-checked against the server's highest chapter)
    5. Upload →  "Next chapter of this manga" continues the running number
       → back to the upload selection when you're done.

COOKIES: read directly from
    ~/.config/librewolf/librewolf/vqk6hggh.default-default/cookies.sqlite
  (WAL-copied so recent cookies are included; override with MANGADOT_PROFILE
   or MANGADOT_COOKIES if needed).

FILES:
  imported.json              folders already uploaded (resume protection)
  unmatched_tags.json        scraped tags that didn't match tags.json
  logs/failed_*.json         failures from this run
  logs/api_requests.log      HTTP dump with --debug (cookies redacted)
  ~/.mangadot_uploader.json  cached User-Agent + per-manga running chapter numbers
"""

from __future__ import annotations  # noqa: I001

import argparse
import atexit
import base64
import hashlib
import json
import logging
import logging.handlers
import math
import os
import re
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import threading
import time
import zipfile
from collections import deque
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any

# Lazy/optional TUI dependencies (Phase 4.2 Option A): the non-interactive
# API surface (AuthManager, search/create/chapter-numbering/verify — consumed
# by uploader.py, cli.py, reconcile_mangadot.py and the test suite) must be
# importable with `requests` alone; questionary and rich power the
# interactive menu/TUI only and are enforced at that entry point instead of
# at import time.
import requests

try:  # interactive-only; recorded and enforced at the interactive entry point
    import questionary
except ImportError:
    questionary = None

try:  # rich renders the interactive TUI only (progress bars, tables, live)
    from rich import box
    from rich.console import Console, Group
    from rich.live import Live
    from rich.markup import escape as rich_escape
    from rich.progress import (
        BarColumn,
        DownloadColumn,
        Progress,
        SpinnerColumn,
        TaskProgressColumn,
        TextColumn,
        TimeRemainingColumn,
        TransferSpeedColumn,
    )
    from rich.rule import Rule
    from rich.table import Table
    from rich.text import Text

    _RICH_AVAILABLE = True
except ImportError:
    _RICH_AVAILABLE = False
    box = Group = Live = rich_escape = None
    BarColumn = DownloadColumn = Progress = SpinnerColumn = None
    TaskProgressColumn = TextColumn = TimeRemainingColumn = None
    TransferSpeedColumn = Rule = Table = Text = None


# ============================================================================
# Dependency check (no auto-pip: breaks on PEP 668 distros)
# ============================================================================
def _require_interactive_deps():
    """Guard for the interactive TUI entry point (main).

    Formerly the import-time _MISSING check (importlib.metadata +
    sys.exit(1)), which killed any non-interactive importer (live package,
    test collection) when rich/questionary were absent — and could not see
    an import failure when metadata was present. Checks the actual import
    results instead. No auto-pip: breaks on PEP 668 distros.
    """
    missing = []
    if not _RICH_AVAILABLE:
        missing.append("rich")
    if questionary is None:
        missing.append("questionary")
    if missing:
        print("Missing Python packages for interactive mode: " + ", ".join(missing))
        print("Install with:")
        print(f"  python3 -m pip install --user {' '.join(missing)}")
        sys.exit(1)


class _PlainConsole:
    """Graceful degradation when rich is absent: plain prints, no markup."""

    def print(self, *args, **kwargs):
        print(*args, sep=kwargs.get("sep", " "))


console = Console() if _RICH_AVAILABLE else _PlainConsole()

# ============================================================================
# Configuration
# ============================================================================
BASE_URL = "https://mangadot.net"
CREATE_MANGA_URL = f"{BASE_URL}/api/manga/create-from-mangabaka"
BATCH_INIT_URL = f"{BASE_URL}/api/uploads/batch/init"
TUS_URL = f"{BASE_URL}/api/tus/"
MY_UPLOADS_URL = f"{BASE_URL}/api/uploads/mine"
SEARCH_URL = f"{BASE_URL}/api/search"

CHUNK_SIZE = 8 * 1024 * 1024
TIMEOUT = (10, 60)
MAX_RETRIES = 3
RETRY_DELAY = 3
RETRYABLE_STATUSES = {429, 500, 502, 503, 504, 524}
VERIFY_POLL = 3
DEFAULT_VERIFY_TIMEOUT = 60
# Detector only — never written. "masterbater" was the fabricated default
# scanlator; INCIDENTS.md eradicated it from the live upload chain
# (uploader/live_upload/group_upload + sources/eahentai.py). Kept here solely
# so legacy metadata.json values carrying it are not re-trusted as evidence.
DEFAULT_SCANLATOR_LEGACY = "masterbater"
BASE_GENRES = ["Adult", "Hentai", "Doujinshi"]
CSRF_HEADER = os.environ.get("MANGADOT_CSRF_HEADER", "X-CSRF-Token")

SCRIPT_DIR = Path(__file__).resolve().parent
TAGS_FILE = SCRIPT_DIR / "tags.json"
IMPORTED_FILE = SCRIPT_DIR / "imported.json"
UNMATCHED_TAGS_FILE = SCRIPT_DIR / "unmatched_tags.json"
LOGS_DIR = SCRIPT_DIR / "logs"
CONFIG_PATH = Path.home() / ".mangadot_uploader.json"

# Your LibreWolf profile — checked FIRST, before any scanning.
DEFAULT_COOKIE_DB = (
    Path.home()
    / ".config"
    / "librewolf"
    / "librewolf"
    / "vqk6hggh.default-default"
    / "cookies.sqlite"
)

LIBREWOLF_ROOTS = [
    Path.home() / ".librewolf",
    Path.home() / ".config" / "librewolf",
    Path.home() / ".var" / "app" / "io.gitlab.librewolf-community" / ".librewolf",
    Path.home()
    / ".var"
    / "app"
    / "io.gitlab.librewolf-community"
    / ".config"
    / "librewolf",
]


# ============================================================================
# Small helpers
# ============================================================================
def print_success(msg):
    console.print(f"[bold green]✅[/bold green] {msg}")


def print_info(msg):
    console.print(f"[bold cyan]ℹ️[/bold cyan]  {msg}")


def print_warning(msg):
    console.print(f"[bold yellow]⚠️[/bold yellow] {msg}")


def print_error(msg):
    console.print(f"[bold red]❌[/bold red] {msg}")


def _first(d, *keys, default=None):
    for k in keys:
        if d.get(k) is not None:
            return d[k]
    return default


def _to_float(v):
    try:
        return float(v)
    except (TypeError, ValueError):
        return None


def fmt_size(n):
    if not n:
        return "0 B"
    gb = n / 1024**3
    if gb >= 1:
        return f"{gb:.2f} GB"
    mb = n / 1024**2
    if mb >= 1:
        return f"{mb:.2f} MB"
    kb = n / 1024
    if kb >= 1:
        return f"{kb:.2f} KB"
    return f"{n} B"


def fmt_duration(seconds):
    seconds = int(seconds)
    h, rem = divmod(seconds, 3600)
    m, s = divmod(rem, 60)
    if h:
        return f"{h}h {m}m {s}s"
    if m:
        return f"{m}m {s}s"
    return f"{s}s"


def fmt_num(v):
    f = _to_float(v)
    return f"{f:g}" if f is not None else str(v)


def natural_sort_key(s):
    return [
        f"{float(t):015.4f}" if re.match(r"^-?\d+(?:\.\d+)?$", t) else t.lower()
        for t in re.split(r"(-?\d+(?:\.\d+)?)", str(s))
    ]


def encode_tus_metadata(meta_dict):
    pairs = []
    for k, v in meta_dict.items():
        if v is None:
            continue
        if isinstance(v, list):
            val_str = json.dumps(v)
        elif isinstance(v, float) and v.is_integer():
            val_str = str(int(v))
        else:
            val_str = str(v)
        pairs.append(f"{k} {base64.b64encode(val_str.encode('utf-8')).decode('utf-8')}")
    return ",".join(pairs)


def load_config():
    try:
        data = json.loads(CONFIG_PATH.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else {}
    except (OSError, json.JSONDecodeError):
        return {}


def save_config(cfg):
    try:
        CONFIG_PATH.write_text(json.dumps(cfg, indent=2), encoding="utf-8")
    except OSError:
        pass


def restore_terminal():
    try:
        sys.stdout.write("\033[?7h")
        sys.stdout.flush()
    except OSError:
        pass


atexit.register(restore_terminal)

# ============================================================================
# Debug logging (cookies/CSRF redacted)
# ============================================================================
_SENSITIVE_HEADERS = frozenset(
    {"cookie", "authorization", "x-auth-token", "x-session-token", "x-csrf-token"}
)
_STRIP_ANSI_RE = re.compile(r"\033\[[0-9;?]*[A-Za-z]")


def strip_ansi(text):
    return _STRIP_ANSI_RE.sub("", str(text))


def setup_debug_logging():
    LOGS_DIR.mkdir(exist_ok=True)
    logger = logging.getLogger("mangadot")
    logger.setLevel(logging.DEBUG)
    if logger.handlers:
        return
    h = logging.handlers.RotatingFileHandler(
        LOGS_DIR / "api_requests.log",
        maxBytes=1_000_000,
        backupCount=1,
        encoding="utf-8",
    )
    h.setFormatter(logging.Formatter("%(asctime)s %(message)s"))
    logger.addHandler(h)


def log_http(resp):
    logger = logging.getLogger("mangadot")
    if not logger.handlers:
        return
    req = resp.request
    logger.debug(strip_ansi(f"=== {req.method} {req.url} ==="))
    for k, v in req.headers.items():
        if k.lower() in _SENSITIVE_HEADERS:
            logger.debug("  >%s: [REDACTED]", k)
        else:
            logger.debug(strip_ansi(f"  >{k}: {v}"))
    body = req.body
    if isinstance(body, (bytes, bytearray)) and len(body) > 1024:
        logger.debug("  >body: <%d bytes binary>", len(body))
    elif body:
        logger.debug(strip_ansi(f"  >body: {str(body)[:800]}"))
    logger.debug("  <status: %s %s", resp.status_code, resp.reason)
    for k, v in resp.headers.items():
        logger.debug(strip_ansi(f"  <{k}: {v}"))
    try:
        t = resp.text
        logger.debug(strip_ansi(t[:1200] + ("..." if len(t) > 1200 else "")))
    except ValueError:
        logger.debug("  <body: <binary>>")
    logger.debug("=" * 70)


# ============================================================================
# LibreWolf cookie loading (direct sqlite read; no rookiepy)
# ============================================================================
def find_cookie_databases():
    found, seen = [], set()

    def add(p):
        try:
            rp = p.resolve()
        except OSError:
            return
        if rp not in seen and p.exists():
            seen.add(rp)
            found.append(p)

    env = os.environ.get("MANGADOT_PROFILE")
    if env:
        p = Path(env)
        direct = p / "cookies.sqlite" if p.is_dir() else p
        if direct.name == "cookies.sqlite":
            add(direct)
        else:
            print_warning(
                f"MANGADOT_PROFILE is set but no cookies.sqlite found at {env}"
            )

    # Your profile — always checked before any scanning.
    add(DEFAULT_COOKIE_DB)

    for root in LIBREWOLF_ROOTS:
        if not root.is_dir():
            continue
        try:
            for p in root.rglob("cookies.sqlite"):
                add(p)
        except OSError:
            pass
    return found


def _copy_db_with_wal(db_path):
    """Copy cookies.sqlite plus -wal/-shm so recent cookies aren't lost
    (works even while LibreWolf is running)."""
    tmpdir = Path(tempfile.mkdtemp())
    dest = tmpdir / "cookies.sqlite"
    shutil.copy2(db_path, dest)
    for suffix in ("-wal", "-shm"):
        src = db_path.with_name(db_path.name + suffix)
        if src.exists():
            shutil.copy2(src, tmpdir / Path("cookies.sqlite" + suffix))
    return dest


def cookies_from_env():
    raw = os.environ.get("MANGADOT_COOKIES", "").strip()
    if not raw:
        return None
    out = []
    for part in raw.split(";"):
        if "=" in part:
            n, v = part.strip().split("=", 1)
            out.append((n, v, ".mangadot.net", "/"))
    return out or None


def load_librewolf_cookies(domain="mangadot.net", required=True):
    """Return [(name, value, host, path)] for the profile with an active
    session. Raises SessionExpired (with a diagnostic report) when required
    and nothing usable is found."""
    manual = cookies_from_env()
    if manual:
        if required and not any("ory_kratos_session" in n for n, _, _, _ in manual):
            print_warning(
                "No ory_kratos_session in $MANGADOT_COOKIES — requests will likely fail."
            )
        return manual

    candidates = find_cookie_databases()
    report = []
    if not candidates:
        report.append(
            f"no cookie database found (checked {DEFAULT_COOKIE_DB} and LibreWolf roots)"
        )
    else:
        now = int(time.time())
        for db_path in candidates:
            tmp_db = None
            try:
                tmp_db = _copy_db_with_wal(db_path)
                conn = sqlite3.connect(str(tmp_db))
                rows = conn.execute(
                    "SELECT name, value, host, path, expiry FROM moz_cookies "
                    "WHERE host LIKE ? ORDER BY lastAccessed ASC",
                    (f"%{domain}%",),
                ).fetchall()
                conn.close()
            except (OSError, sqlite3.Error) as e:
                report.append(f"{db_path}: unreadable ({e})")
                continue
            finally:
                if tmp_db is not None:
                    shutil.rmtree(tmp_db.parent, ignore_errors=True)

            by_name, session_state = {}, "absent"
            for name, value, host, path, expiry in rows:
                exp = expiry / 1000 if expiry > 1e12 else expiry
                is_expired = bool(exp) and exp < now
                if "ory_kratos_session" in name:
                    session_state = "EXPIRED" if is_expired else "present"
                if is_expired:
                    continue
                by_name[name] = (name, value, host, path)

            if session_state == "present" and any(
                "ory_kratos_session" in n for n in by_name
            ):
                if required:
                    print_success(
                        f"Loaded {len(by_name)} cookie(s) for {domain} "
                        f"from profile '{db_path.parent.name}'"
                    )
                return list(by_name.values())
            report.append(
                f"{db_path.parent}: {len(rows)} cookie(s), ory_kratos_session: {session_state}"
            )

    msg = (
        f"No active ory_kratos_session for {domain}.\n  "
        + "\n  ".join(report)
        + "\nFix: log in to mangadot.net in LibreWolf (normal window, not private), then retry."
    )
    if not required:
        return None
    raise SessionExpired(msg)


# ============================================================================
# User-Agent (LibreWolf = Firefox UA; must match the browser that got cf_clearance)
# ============================================================================
def _clean_version(raw):
    if not raw:
        return None
    m = re.search(r"(\d+(?:\.\d+)*)", str(raw))
    return m.group(1) if m else None


def _detect_librewolf_version():
    for cmd in (
        ["librewolf", "--version"],
        ["librewolf-bin", "--version"],
        ["/opt/librewolf/librewolf", "--version"],
        ["flatpak", "run", "io.gitlab.librewolf-community", "--version"],
    ):
        try:
            out = subprocess.run(
                cmd, capture_output=True, text=True, timeout=15, check=False
            )
            if out.returncode == 0 and out.stdout:
                v = _clean_version(out.stdout)
                if v:
                    return v
        except (OSError, subprocess.SubprocessError):
            continue
    return None


def _latest_firefox_major():
    try:
        r = requests.get(
            "https://product-details.mozilla.org/1.0/firefox_versions.json", timeout=8
        )
        if r.status_code == 200:
            v = _clean_version(r.json().get("LATEST_FIREFOX_VERSION"))
            return v.split(".")[0] if v else None
    except requests.RequestException:
        pass
    return None


def build_firefox_ua(major):
    return f"Mozilla/5.0 (X11; Linux x86_64; rv:{major}.0) Gecko/20100101 Firefox/{major}.0"


def get_user_agent():
    env = os.environ.get("MANGADOT_UA")
    if env:
        return env
    cfg = load_config()
    version = _detect_librewolf_version()
    if version:
        ua = build_firefox_ua(version.split(".")[0])
    else:
        major = _latest_firefox_major()
        if major:
            ua = build_firefox_ua(major)
        elif cfg.get("cached_user_agent"):
            ua = cfg["cached_user_agent"]
        else:
            ua = (
                "Mozilla/5.0 (X11; Linux x86_64; rv:139.0) Gecko/20100101 Firefox/139.0"
            )
    if cfg.get("cached_user_agent") != ua:
        cfg["cached_user_agent"] = ua
        save_config(cfg)
    return ua


# ============================================================================
# Session / auth manager
# ============================================================================
class SessionExpired(Exception):
    pass


class ApiError(Exception):
    def __init__(self, status, message):
        super().__init__(f"HTTP {status}: {message}")
        self.status = status


class UploadError(Exception):
    pass


def _cookie_pairs(session):
    try:
        d = session.cookies.get_dict()
        if d:
            return d
    except AttributeError:
        pass
    try:
        return {c.name: c.value for c in session.cookies}
    except (AttributeError, TypeError):
        return {}


def apply_csrf(session):
    for name, value in _cookie_pairs(session).items():
        if name.startswith("csrf_token"):
            session.headers[CSRF_HEADER] = value
            return
    session.headers.pop(CSRF_HEADER, None)


def cookie_fingerprint(cookies):
    h = hashlib.sha1()
    for name, value, _, _ in sorted(cookies):
        h.update(f"{name}={value};".encode())
    return h.hexdigest()


def _is_cf_challenge(resp):
    if resp.status_code not in (403, 429, 503):
        return False
    try:
        body = resp.text[:2000].lower()
    except ValueError:
        return False
    return "cloudflare" in body or "just a moment" in body or "cf-ray" in resp.headers


class AuthManager:
    def __init__(
        self, use_cffi=False, interactive=True, proxy=None, proxy_no_verify=False
    ):
        self.use_cffi = use_cffi
        self.interactive = interactive
        self.proxy = proxy
        self.proxy_no_verify = proxy_no_verify
        self.lock = threading.RLock()
        self.session: requests.Session | Any = None
        self._fp = None

    def build(self) -> requests.Session | Any:
        cookies = load_librewolf_cookies(
            required=True
        )  # raises SessionExpired on failure
        self._install(cookies)
        return self.session

    def _install(self, cookies):
        s = None
        if self.use_cffi:
            try:
                from curl_cffi import requests as cffi_requests

                s = cffi_requests.Session(impersonate="firefox")
            except ImportError:
                print_warning(
                    "--cffi requested but curl_cffi isn't installed — using plain requests."
                )
                self.use_cffi = False
        if s is None:
            s = requests.Session()
        for name, value, host, path in cookies:
            try:
                s.cookies.set(name, value, domain=host, path=path or "/")
            except ValueError:
                pass
        headers = {
            "Accept": "*/*",
            "Accept-Language": "en-US,en;q=0.9",
            "Origin": BASE_URL,
            "Sec-Fetch-Dest": "empty",
            "Sec-Fetch-Mode": "cors",
            "Sec-Fetch-Site": "same-origin",
        }
        if not self.use_cffi:
            headers["User-Agent"] = get_user_agent()
        s.headers.update(headers)
        if self.proxy:
            s.proxies = {"http": self.proxy, "https": self.proxy}  # type: ignore[assignment]
            if self.proxy_no_verify:
                s.verify = False
        apply_csrf(s)
        self.session = s
        self._fp = cookie_fingerprint(cookies)

    def refresh(self):
        """Silently reload cookies from LibreWolf. True if the cookie set changed."""
        with self.lock:
            cookies = load_librewolf_cookies(required=False)
            if cookies and cookie_fingerprint(cookies) != self._fp:
                self._install(cookies)
                return True
            return False

    def interactive_refresh(self, reason):
        print_warning(reason)
        for _ in range(4):
            if self.interactive:
                try:
                    input(
                        "  Refresh/log in at mangadot.net in LibreWolf, then press Enter... "
                    )
                except EOFError:
                    return False
            if self.refresh():
                print_success("Session refreshed ✓")
                return True
            if not self.interactive:
                return False
            print_warning(
                "Cookies unchanged — the browser session still looks expired."
            )
        return False

    def request(
        self,
        method,
        url,
        *,
        retries=MAX_RETRIES,
        backoff=RETRY_DELAY,
        headers=None,
        referer=None,
        log=True,
        **kw,
    ):
        kw.setdefault("timeout", TIMEOUT)
        hdrs = dict(headers or {})
        if referer:
            hdrs.setdefault("Referer", referer)
        attempt, refreshes = 0, 0
        while True:
            try:
                if self.session is None:
                    self.build()
                s = self.session
                assert s is not None
                apply_csrf(s)
                resp = s.request(method, url, headers=hdrs, **kw)
            except Exception as e:
                attempt += 1
                if attempt > retries:
                    raise ApiError(
                        0, f"{method} {url} failed after {retries + 1} tries: {e}"
                    ) from e
                time.sleep(backoff * (2 ** (attempt - 1)))
                continue
            if log:
                log_http(resp)
            if resp.status_code in (401, 403) or (
                resp.status_code == 503 and _is_cf_challenge(resp)
            ):
                if refreshes < 2 and self.refresh():
                    refreshes += 1
                    continue
                hint = (
                    "Cloudflare block — reload the site in LibreWolf"
                    if _is_cf_challenge(resp)
                    else "session expired — log in again in LibreWolf"
                )
                raise SessionExpired(f"{resp.status_code} from {url} ({hint})")
            if resp.status_code in RETRYABLE_STATUSES:
                attempt += 1
                if attempt > retries:
                    return resp
                time.sleep(backoff * (2 ** (attempt - 1)))
                continue
            return resp


# ============================================================================
# Site API: search / manga brief / chapters / my uploads / verify
# ============================================================================
def _item_title(item):
    t = item.get("title")
    if isinstance(t, dict):
        t = t.get("en") or next(iter(t.values()), "")
    return str(t or "")


_SCHEMA_WARNED = False


def search_manga(auth, query, limit=28):
    global _SCHEMA_WARNED
    r = auth.request(
        "GET",
        SEARCH_URL,
        params={
            "search": query,
            "sortBy": "relevance",
            "sortOrder": "desc",
            "limit": limit,
        },
    )
    if r.status_code != 200:
        return []
    try:
        items = r.json().get("manga_list")
    except (ValueError, AttributeError):
        items = None
    if not isinstance(items, list):
        if not _SCHEMA_WARNED:
            _SCHEMA_WARNED = True
            print_warning(
                "Search API schema changed (no manga_list) — search is disabled."
            )
        return []
    return [
        {
            "id": i["id"],
            "title": _item_title(i),
            "year": i.get("year"),
            "status": i.get("status"),
        }
        for i in items
        if isinstance(i, dict) and "id" in i and "title" in i
    ]


def to_full_cover_url(photo):
    if not photo:
        return None
    return photo if photo.startswith(("http://", "https://")) else f"{BASE_URL}{photo}"


def fetch_manga_brief(auth, manga_id):
    r = auth.request("GET", f"{BASE_URL}/api/manga/{manga_id}")
    if r.status_code == 200:
        try:
            m = r.json().get("manga", {})
            return m.get("title"), to_full_cover_url(m.get("photo", ""))
        except (ValueError, AttributeError):
            pass
    return None, None


def get_chapter_numbers(auth, manga_id):
    r = auth.request("GET", f"{BASE_URL}/api/manga/{manga_id}/chapters/list")
    if r.status_code != 200:
        return []
    try:
        data = r.json()
    except ValueError:
        return []
    if isinstance(data, dict):
        data = data.get("chapters", [])
    nums = []
    for c in data if isinstance(data, list) else []:
        n = _to_float(c.get("chapter_number")) if isinstance(c, dict) else None
        if n is not None:
            nums.append(n)
    return nums


def get_next_chapter_number(auth, manga_id):
    """max(existing chapter_number) + 1, or 1 if none / on failure."""
    nums = get_chapter_numbers(auth, manga_id)
    if not nums:
        return 1
    n = max(nums) + 1
    return int(n) if n == int(n) else n


def fetch_my_uploads(auth):
    r = auth.request("GET", MY_UPLOADS_URL)
    if r.status_code != 200:
        return None
    try:
        j = r.json()
    except ValueError:
        return None
    if isinstance(j, list):
        raw = j
    elif isinstance(j, dict):
        raw = None
        for k in ("uploads", "uploads_list", "history", "data", "results"):
            if isinstance(j.get(k), list):
                raw = j[k]
                break
        if raw is None:
            return None
    else:
        return None
    out = []
    for it in raw:
        if not isinstance(it, dict):
            continue
        manga = it.get("manga")
        manga_dict = manga if isinstance(manga, dict) else {}
        out.append(
            {
                "manga_id": _first(it, "manga_id", "mangaId") or manga_dict.get("id"),
                "chapter_number": _first(it, "chapter_number", "chapterNumber"),
                "language": _first(it, "language", "lang") or "en",
                "scanlator": _first(
                    it, "scanlator_name", "scanlator", "group_name", "group"
                ),
                "status": str(it.get("status", "")),
                "date_added": str(it.get("date_added", it.get("created_at", ""))),
            }
        )
    return out


def verify_upload(auth, manga_id, chapter_number, language, timeout):
    """Ghost-chapter prevention: poll /api/uploads/mine until the new entry
    appears (works even while pending moderation). Fail-open on schema change."""
    deadline = time.time() + timeout
    known_shape = True
    while time.time() < deadline:
        ups = fetch_my_uploads(auth)
        if ups is None:
            known_shape = False
            break
        for u in ups:
            if (
                str(u.get("manga_id")) == str(manga_id)
                and _to_float(u.get("chapter_number")) == float(chapter_number)
                and str(u.get("language", "")).lower() == str(language).lower()
            ):
                return True
        time.sleep(VERIFY_POLL)
    try:
        nums = get_chapter_numbers(auth, manga_id)
        if any(n == float(chapter_number) for n in nums):
            return True
    except (ApiError, ValueError):
        pass
    if not known_shape:
        print_warning(
            "Could not parse /api/uploads/mine — skipping verification (schema changed?)."
        )
        return True
    return False


# ============================================================================
# Tag filtering + import tracking + running chapter numbers + failures
# ============================================================================
def load_allowed_tags():
    if not TAGS_FILE.exists():
        print_warning(f"{TAGS_FILE.name} not found — no tag filtering will be applied.")
        return []
    try:
        with open(TAGS_FILE) as f:
            data = json.load(f)
        return data.get("tags", data) if isinstance(data, dict) else data
    except (OSError, json.JSONDecodeError) as e:
        print_warning(f"Could not read tags.json ({e}) — no tag filtering.")
        return []


def filter_tags(scraped_tags, allowed_tags):
    allowed_lower = {str(t).lower(): t for t in allowed_tags}
    matched, unmatched = [], []
    skip = {
        "latest",
        "bookmarks",
        "characters",
        "parodies",
        "tags",
        "tier list",
        "blacklist",
        "info",
    }
    for tag in scraped_tags:
        tl = str(tag).strip().lower()
        if tl in skip:
            continue
        if tl in allowed_lower:
            matched.append(allowed_lower[tl])
        else:
            unmatched.append(str(tag))
    return matched, unmatched


def update_unmatched_tags(unmatched):
    data = {}
    if UNMATCHED_TAGS_FILE.exists():
        try:
            data = json.loads(UNMATCHED_TAGS_FILE.read_text())
            if not isinstance(data, dict):
                data = {}
        except (OSError, json.JSONDecodeError):
            data = {}
    for tag in unmatched:
        data[tag] = data.get(tag, 0) + 1
    try:
        UNMATCHED_TAGS_FILE.write_text(json.dumps(data, indent=2))
    except OSError:
        pass


_IMPORT_LOCK = threading.Lock()


def load_imported():
    try:
        data = json.loads(IMPORTED_FILE.read_text(encoding="utf-8"))
        return data if isinstance(data, list) else []
    except (OSError, json.JSONDecodeError):
        return []


def is_already_imported(rel, folder_name):
    """rel = '<date>/<folder>' (new keys); legacy entries stored just the name."""
    for e in load_imported():
        if e.get("folder") in (rel, folder_name):
            return True
    return False


def add_imported_entry(rel, folder_name, manga_id, title, url):
    with _IMPORT_LOCK:
        imported = load_imported()
        imported.append(
            {
                "folder": rel,
                "name": folder_name,
                "manga_id": manga_id,
                "title": title,
                "url": url,
                "uploaded_at": time.strftime("%Y-%m-%d %H:%M:%S"),
            }
        )
        try:
            IMPORTED_FILE.write_text(json.dumps(imported, indent=2), encoding="utf-8")
        except OSError:
            pass


def get_last_chapter(manga_id):
    v = load_config().get("running_chapters", {}).get(str(manga_id))
    return _to_float(v)


def set_last_chapter(manga_id, chapter):
    """Remember the running chapter number per manga (only ever advances)."""
    cfg = load_config()
    rc = cfg.get("running_chapters", {})
    old = _to_float(rc.get(str(manga_id)))
    if old is None or chapter > old:
        rc[str(manga_id)] = chapter
        cfg["running_chapters"] = rc
        save_config(cfg)


_FAILURES = []
_FAIL_LOCK = threading.Lock()


def record_failure(key, reason, extra=None):
    with _FAIL_LOCK:
        _FAILURES.append({"key": key, "reason": reason, **(extra or {})})


def write_failure_log():
    if not _FAILURES:
        return
    try:
        LOGS_DIR.mkdir(exist_ok=True)
        path = LOGS_DIR / f"failed_{time.strftime('%Y%m%d_%H%M%S')}.json"
        path.write_text(json.dumps(_FAILURES, indent=2), encoding="utf-8")
        print_error(f"{len(_FAILURES)} failure(s) recorded in {path}")
    except OSError:
        pass


atexit.register(write_failure_log)


# ============================================================================
# API: create manga / batch init / complete / TUS upload
# ============================================================================
def debug_test_create_manga(auth, meta, cover_path, scanlator):
    """Debug helper to test manga creation POST request and print/return server response."""
    m = meta.get("payload", meta)
    genres = m.get("genres", [])
    if not genres:
        genres = m.get("tags", [])
    if not isinstance(genres, list):
        genres = [str(genres)]
    matched = list(genres)
    for g in BASE_GENRES:
        if g not in matched:
            matched.append(g)

    artists = m.get("artists", [])
    artists_str = ", ".join(artists) if isinstance(artists, list) else str(artists or "")
    authors = m.get("authors", artists)
    authors_str = ", ".join(authors) if isinstance(authors, list) else str(authors or "")

    data = {
        "title": m.get("title", ""),
        "description": m.get("description", ""),
        "status": m.get("status", "Completed"),
        "country_of_origin": "JP",
        "genres": json.dumps(matched),
        "alt_titles": json.dumps(m.get("alt_titles", [])),
        "authors": authors_str,
        "artists": artists_str,
        "anilist_id": m.get("anilist_id"),
        "mangaupdates_id": m.get("mangaupdates_id"),
        "mangabaka_id": m.get("mangabaka_id"),
        "source_url": m.get("url") or m.get("source_url", ""),
        "scanlator": scanlator,
    }

    print_info(f"[DEBUG] Sending multipart POST to {CREATE_MANGA_URL}")
    print_info(f"[DEBUG] Form data payload: {json.dumps(data, indent=2, ensure_ascii=False)}")

    if not cover_path or not cover_path.exists():
        print_error(f"[DEBUG] Cover image not found: {cover_path}")
        return None

    cover_bytes = cover_path.read_bytes()
    r = auth.request(
        "POST",
        CREATE_MANGA_URL,
        data=data,
        files={"cover_file": ("cover.jpg", cover_bytes, "image/jpeg")},
        referer=f"{BASE_URL}/add-manga",
    )
    print_info(f"[DEBUG] Server Response Status Code: {r.status_code}")
    print_info(f"[DEBUG] Server Response Text: {r.text}")
    try:
        j = r.json()
        print_info(f"[DEBUG] Server Response JSON: {json.dumps(j, indent=2, ensure_ascii=False)}")
        return j
    except Exception as e:
        print_error(f"[DEBUG] Failed to parse JSON response: {e}")
        return {"status_code": r.status_code, "text": r.text}


def create_manga(auth, meta, cover_path, scanlator):
    # Use payload if present, otherwise assume top-level keys
    m = meta.get("payload", meta)

    genres = m.get("genres", [])
    if not genres:
        genres = m.get("tags", [])
    if not isinstance(genres, list):
        genres = [str(genres)]
    matched = list(genres)
    for g in BASE_GENRES:
        if g not in matched:
            matched.append(g)

    artists = m.get("artists", [])
    artists_str = (
        ", ".join(artists) if isinstance(artists, list) else str(artists or "")
    )

    authors = m.get("authors", artists)  # Fallback to artists if authors is missing
    authors_str = (
        ", ".join(authors) if isinstance(authors, list) else str(authors or "")
    )

    # ...
    data = {
        "title": m.get("title", ""),
        "description": m.get("description", ""),
        "status": m.get("status", "Completed"),
        "country_of_origin": "JP",
        "genres": json.dumps(matched),
        "alt_titles": json.dumps(m.get("alt_titles", [])),
        "authors": authors_str,
        "artists": artists_str,
        "anilist_id": m.get("anilist_id"),
        "mangaupdates_id": m.get("mangaupdates_id"),
        "mangabaka_id": m.get("mangabaka_id"),
        "source_url": m.get("url") or m.get("source_url", ""),
        "scanlator": scanlator,
    }

    if not cover_path or not cover_path.exists():
        raise UploadError(f"cover image not found ({cover_path})")
    cover_bytes = cover_path.read_bytes()  # bytes so internal retries can re-send
    print_info(f"Creating manga entry: {data['title']}")
    print_info(f"Genres: {matched}")
    print_info(f"[DEBUG CREATE] Payload sent: {json.dumps(data, ensure_ascii=False)}")
    r = auth.request(
        "POST",
        CREATE_MANGA_URL,
        data=data,
        files={"cover_file": ("cover.jpg", cover_bytes, "image/jpeg")},
        referer=f"{BASE_URL}/add-manga",
    )
    print_info(f"[DEBUG CREATE] Response status: {r.status_code}, text: {r.text[:500]}")
    if r.status_code not in (200, 201):
        raise UploadError(f"create-manga failed: {r.status_code} {r.text[:300]}")
    try:
        result = r.json()
    except ValueError:
        raise UploadError(f"create-manga returned invalid JSON: {r.text[:200]}")

    if not result.get("success", True):  # Assume true if key missing, otherwise check
        raise UploadError(f"create-manga reported failure: {str(result)[:200]}")

    manga_id = (
        (result.get("manga") or {}).get("id")
        or result.get("id")
        or result.get("manga_id")
        or (result.get("data") or {}).get("id")
    )
    if not manga_id:
        raise UploadError(f"create-manga returned no id: {str(result)[:200]}")
    print_success(f"Created manga #{manga_id}")
    return manga_id


def init_batch(auth, manga_id, language, chapter_number, chapter_title, scanlator):
    payload = {
        "manga_id": manga_id,
        "language": language,
        "group_ids": [],
        "type": "chapter",
        "scanlator_name": scanlator,
        "chapters": [
            {
                "chapter_number": chapter_number,
                "volume_number": None,
                "chapter_title": chapter_title,
            }
        ],
    }
    r = auth.request(
        "POST",
        BATCH_INIT_URL,
        json=payload,
        referer=f"{BASE_URL}/manga/{manga_id}/upload",
    )
    if r.status_code != 200:
        raise UploadError(f"batch init failed: {r.status_code} {r.text[:300]}")
    try:
        result = r.json()
    except ValueError:
        raise UploadError(f"batch init returned invalid JSON: {r.text[:200]}")
    batch_id = (
        result.get("batch_id")
        or result.get("id")
        or (result.get("data") or {}).get("batch_id")
        or (result.get("data") or {}).get("id")
    )
    if not batch_id:
        raise UploadError(f"no batch_id in init response: {str(result)[:200]}")
    return str(batch_id)


def complete_batch(auth, batch_id, manga_id):
    r = auth.request(
        "POST",
        f"{BASE_URL}/api/uploads/batch/{batch_id}/complete",
        headers={"Content-Length": "0"},
        referer=f"{BASE_URL}/manga/{manga_id}/upload",
    )
    if r.status_code != 200:
        raise UploadError(f"batch complete failed: {r.status_code} {r.text[:200]}")
    return True


def _tus_server_offset(auth, upload_url):
    """HEAD the upload resource to learn the server's committed offset
    (rescues stalled/dropped chunks)."""
    try:
        r = auth.request(
            "HEAD", upload_url, retries=1, headers={"Tus-Resumable": "1.0.0"}
        )
        if r.status_code == 404:
            raise UploadError("TUS upload resource vanished (404)")
        return int(r.headers.get("Upload-Offset", "0"))
    except UploadError:
        raise
    except Exception:
        return 0


def tus_upload(auth, filepath, meta_fields, key, ui):
    size = os.path.getsize(filepath)
    upload_metadata = encode_tus_metadata(meta_fields)
    referer = f"{BASE_URL}/manga/{meta_fields['manga_id']}/upload"

    r = auth.request(
        "POST",
        TUS_URL,
        data=b"",
        headers={
            "Tus-Resumable": "1.0.0",
            "Upload-Length": str(size),
            "Upload-Metadata": upload_metadata,
        },
        referer=referer,
    )
    if r.status_code not in (200, 201):
        raise UploadError(f"TUS create failed: {r.status_code} {r.text[:180]}")
    loc = r.headers.get("Location")
    if not loc:
        raise UploadError("TUS create returned no Location header")
    upload_url = loc if loc.startswith("http") else BASE_URL + loc

    offset, resyncs = 0, 0
    with open(filepath, "rb") as f:
        while offset < size:
            f.seek(offset)
            chunk = f.read(CHUNK_SIZE)
            if not chunk:
                break
            try:
                r = auth.request(
                    "PATCH",
                    upload_url,
                    data=chunk,
                    log=False,
                    retries=2,
                    headers={
                        "Tus-Resumable": "1.0.0",
                        "Upload-Offset": str(offset),
                        "Content-Type": "application/offset+octet-stream",
                    },
                    referer=referer,
                )
            except ApiError:
                resyncs += 1
                if resyncs > 5:
                    raise UploadError("too many network failures during TUS upload")
                time.sleep(2 * resyncs)
                offset = _tus_server_offset(auth, upload_url)
                continue
            if r.status_code in (200, 204):
                offset += len(chunk)
                ui.update(key, "uploading", completed=offset, total=size)
            elif r.status_code in (409, 412):
                resyncs += 1
                if resyncs > 5:
                    raise UploadError("TUS offset kept mismatching (409/412)")
                offset = _tus_server_offset(auth, upload_url)
            else:
                raise UploadError(
                    f"TUS chunk @ {offset} failed: {r.status_code} {r.text[:180]}"
                )
    if offset < size:
        raise UploadError(f"upload incomplete ({offset}/{size} bytes)")
    return True


# ============================================================================
# Archive sanity check
# ============================================================================
ARCHIVE_IMAGE_EXTS = (".jpg", ".jpeg", ".png", ".webp", ".gif", ".bmp", ".avif")


def validate_archive(filepath):
    try:
        with zipfile.ZipFile(filepath) as zf:
            names = [n for n in zf.namelist() if not n.endswith("/")]
            if not names:
                return "archive is empty"
            if not any(n.lower().endswith(ARCHIVE_IMAGE_EXTS) for n in names):
                return "no image files inside"
    except zipfile.BadZipFile:
        return "not a valid ZIP/CBZ archive"
    except Exception as e:
        return f"unreadable archive ({str(e)[:40]})"
    return None


# ============================================================================
# Live dashboard
# ============================================================================
class Dashboard:
    FINAL_MARKERS = ("✅", "❌", "⏸️")
    MAX_FINISHED = 12

    def __init__(self, keys, unit="item"):
        self.lock = threading.Lock()
        self.total = len(keys)
        self.done = 0
        self.overall = Progress(
            TextColumn("[bold cyan]Overall[/bold cyan]"),
            BarColumn(bar_width=50),
            TaskProgressColumn(),
            TextColumn(
                f"[cyan]{{task.completed:.0f}}/{{task.total:.0f}} {unit}s[/cyan]"
            ),
            console=console,
        )
        self.otask = self.overall.add_task("overall", total=max(1, self.total))
        self.items = Progress(
            SpinnerColumn(),
            TextColumn("{task.fields[label]}", justify="left"),
            BarColumn(bar_width=24),
            TaskProgressColumn(),
            DownloadColumn(),
            TransferSpeedColumn(),
            TimeRemainingColumn(),
            console=console,
        )
        self.tasks = {}
        self.finished = deque()
        self._counted = set()
        self.live = Live(
            Group(self.overall, Rule(style="dim cyan"), self.items),
            console=console,
            refresh_per_second=8,
        )

    def _label(self, key, status):
        name = rich_escape(key if len(key) <= 46 else key[:43] + "...")
        if "✅" in status:
            color = "green"
        elif "❌" in status:
            color = "red"
        elif "⏸️" in status:
            color = "yellow"
        else:
            color = "white"
        return f"[{color}]{name}[/{color}]  [dim]{rich_escape(status)}[/dim]"

    def _task(self, tid):
        return next((t for t in self.items.tasks if t.id == tid), None)

    def update(self, key, status="", completed=None, total=None):
        with self.lock:
            if key not in self.tasks:
                self.tasks[key] = self.items.add_task(
                    key,
                    total=total or 1,
                    completed=completed or 0,
                    label=self._label(key, status),
                )
            tid = self.tasks[key]
            updates: dict[str, Any] = {"label": self._label(key, status)}
            if total is not None:
                updates["total"] = total
            if completed is not None:
                updates["completed"] = completed
            final = any(m in status for m in self.FINAL_MARKERS)
            if final:
                t = self._task(tid)
                eff_total = total if total is not None else (t.total if t else None)
                if not eff_total:
                    updates.update(total=1, completed=1)
                elif "completed" not in updates:
                    updates["completed"] = eff_total
                if key not in self._counted:
                    self._counted.add(key)
                    self.done += 1
                    self.overall.update(self.otask, completed=self.done)
                if key not in self.finished:
                    self.finished.append(key)
                    while len(self.finished) > self.MAX_FINISHED:
                        old = self.finished.popleft()
                        otid = self.tasks.pop(old, None)
                        if otid is not None:
                            try:
                                self.items.remove_task(otid)
                            except Exception:
                                pass
            try:
                self.items.update(tid, **updates)
            except Exception:
                pass
            self.live.refresh()

    def start(self):
        self.live.start()

    def stop(self):
        try:
            self.live.stop()
        except Exception:
            pass


# ============================================================================
# Interactive helpers
# ============================================================================
def ask_select(message, choices, default=None):
    if default is not None:
        dv = getattr(default, "value", default)
        for i, c in enumerate(choices):
            if getattr(c, "value", c) == dv and i > 0:
                choices = [choices[i]] + choices[:i] + choices[i + 1 :]
                break
    try:
        answer = questionary.select(message, choices=choices, qmark="?").ask()
    except KeyboardInterrupt:
        answer = None
    if answer is None:
        print_warning("No selection made — exiting.")
        sys.exit(0)
    return answer


def ask_checkbox(message, choices):
    try:
        answer = questionary.checkbox(message, choices=choices, qmark="?").ask()
    except KeyboardInterrupt:
        answer = None
    if answer is None:
        print_warning("No selection made — exiting.")
        sys.exit(0)
    return answer


def ask_confirm(message, default=True):
    choices = [questionary.Choice("Yes", True), questionary.Choice("No", False)]
    if not default:
        choices.reverse()
    return ask_select(message, choices)


def ask_int(message):
    while True:
        try:
            raw = input(f"{message}: ").strip()
        except EOFError:
            return None
        if raw.isdigit() and int(raw) > 0:
            return int(raw)
        print_warning("Enter a positive whole number (digits only).")


def ask_chapter_number(default, target=None):
    """Ask the user for the chapter number (running number continues per manga)."""
    label = ""
    if target and target.get("kind") == "existing":
        label = f" for manga #{target['id']}"
        if target.get("title"):
            label += f" ('{target['title']}')"
    while True:
        try:
            raw = input(f"Chapter number{label} [{fmt_num(default)}]: ").strip()
        except EOFError:
            return default
        if not raw:
            return default
        try:
            v = float(raw)
            if v <= 0 or math.isnan(v) or math.isinf(v):
                raise ValueError
            return int(v) if v.is_integer() else v
        except ValueError:
            print_warning("Enter a positive number (e.g. 5 or 5.5).")


def show_cover(url, session):
    if not url or shutil.which("chafa") is None:
        return
    try:
        r = session.get(url, timeout=15)
        r.raise_for_status()
        fd, tmp = tempfile.mkstemp(suffix=".jpg")
        os.close(fd)
        Path(tmp).write_bytes(r.content)
        try:
            subprocess.run(
                ["chafa", "--size=20x30", tmp], stderr=subprocess.DEVNULL, check=False
            )
        finally:
            os.unlink(tmp)
    except (OSError, subprocess.SubprocessError) as e:
        print_error(f"Failed to show cover: {e}")


def read_metadata(folder):
    try:
        data = json.loads((folder / "metadata.json").read_text(encoding="utf-8"))
        if isinstance(data, list):
            return data[0] if data else {}
        return data if isinstance(data, dict) else {}
    except (OSError, json.JSONDecodeError):
        return {}


# ============================================================================
# Scraped-folder discovery:  scraped/<YYYY-MM-DD>/<manga-name>[N]/
# ============================================================================
def resolve_scraped_root(cli=None):
    cands = []
    if cli:
        cands.append(Path(cli).expanduser())
    envv = os.environ.get("MANGADOT_SCRAPED")
    if envv:
        cands.append(Path(envv).expanduser())
    cands.append(SCRIPT_DIR / "scraped")
    cands.append(Path.cwd() / "scraped")
    for c in cands:
        if c.is_dir():
            return c
    return SCRIPT_DIR / "scraped"


def is_manga_folder(p):
    if not p.is_dir():
        return False
    if (p / "metadata.json").exists():
        return True
    return any(p.glob("*.zip")) or any(p.glob("*.cbz"))


def list_manga_folders(date_dir):
    try:
        return sorted(
            (x for x in date_dir.iterdir() if x.is_dir()),
            key=lambda p: natural_sort_key(p.name),
        )
    except OSError:
        return []


def list_date_dirs(root):
    out = []
    try:
        dirs = sorted(
            (x for x in root.iterdir() if x.is_dir()),
            key=lambda p: natural_sort_key(p.name),
            reverse=True,
        )
    except OSError:
        return out
    for d in dirs:
        if any(is_manga_folder(s) for s in list_manga_folders(d)):
            out.append(d)
    if not out and any(is_manga_folder(s) for s in list_manga_folders(root)):
        out.append(root)  # folders directly under scraped/ — tolerated fallback
    return out


def folder_info(date_dir, folder):
    name = folder.name
    rel = f"{date_dir.name}/{name}" if date_dir != folder.parent.parent else name
    meta = read_metadata(folder)
    if isinstance(meta, list):
        meta = meta[0] if meta else {}
    zips = sorted(
        [*folder.glob("*.zip"), *folder.glob("*.cbz")],
        key=lambda p: natural_sort_key(p.name),
    )
    hinted = (
        (meta or {}).get("zip")
        or (meta or {}).get("file")
        or (meta or {}).get("archive")
    )
    if hinted:
        p = folder / str(hinted)
        if p.exists():
            zips = [p] + [z for z in zips if z != p]
    zip_path = None
    if len(zips) == 1:
        zip_path = zips[0]
    elif len(zips) > 1:
        named = folder / f"{name}.zip"
        zip_path = named if named in zips else zips[0]
    cover = None
    cover_name = str((meta or {}).get("cover") or "cover.jpg")
    cand = folder / cover_name
    if cand.is_file():
        cover = cand
    else:
        for c in sorted(folder.glob("cover.*")) + sorted(folder.glob("*cover*.jpg")):
            if c.is_file():
                cover = c
                break
    return {
        "folder": folder,
        "name": name,
        "rel": rel,
        "meta": meta,
        "zip": zip_path,
        "zip_count": len(zips),
        "cover": cover,
        "size": zip_path.stat().st_size if zip_path else 0,
        "title": ((meta or {}).get("title") or name),
        "pages": (meta or {}).get("pages"),
        "imported": is_already_imported(rel, name),
    }


def pick_date_dir(state):
    root = state.scraped_root
    if not root.is_dir():
        print_error(f"Scraped folder not found: {root}")
        print_info(
            "Use --scraped <path> or set MANGADOT_SCRAPED to your scraped folder."
        )
        return None
    dates = list_date_dirs(root)
    if not dates:
        print_error(f"No manga folders found under {root}")
        print_info(
            f"Expected layout: {root}/<YYYY-MM-DD>/<manga-name>[N]/  with a zip + metadata.json"
        )
        return None
    today = time.strftime("%Y-%m-%d")
    default_dir, choices = None, []
    for d in dates:
        infos = [folder_info(d, f) for f in list_manga_folders(d) if is_manga_folder(f)]
        pending = sum(1 for x in infos if not x["imported"])
        label = d.name if d != root else "(top level)"
        if d.name == today:
            label += "  (today)"
        label += f"  —  {len(infos)} folder(s)"
        if pending < len(infos):
            label += f", {pending} new"
        if d.name == today:
            default_dir = d
        choices.append(questionary.Choice(label, d))
    if default_dir is None:
        default_dir = dates[0]
    choices.append(questionary.Choice("← cancel", "back"))
    selected = ask_select("Which scrape date?", choices, default=default_dir)
    return None if selected == "back" else selected


def pick_author_dir(state):
    root = state.scraped_root
    authors = list_author_dirs(root)
    if not authors:
        print_error(f"No artist work folders found under {root / 'authors'}")
        return None
    choices = []
    for author in authors:
        infos, skipped = get_author_work_infos(author, live=False)
        label = f"{author.name}  —  {len(infos)} work folder(s)"
        if skipped:
            label += f" ({len(skipped)} skipped)"
        choices.append(questionary.Choice(label, author))
    choices.append(questionary.Choice("← cancel", "back"))
    selected = ask_select("Which author?", choices)
    return None if selected == "back" else selected


def get_all_manga_folder_info(root):
    all_infos = []
    seen = set()
    for d in list_date_dirs(root):
        for f in list_manga_folders(d):
            if is_manga_folder(f) and f.resolve() not in seen:
                seen.add(f.resolve())
                all_infos.append(folder_info(d, f))
    authors_root = root / "authors"
    if authors_root.is_dir():
        for author in list_author_dirs(root):
            for f in list_manga_folders(author):
                if is_manga_folder(f) and f.resolve() not in seen:
                    seen.add(f.resolve())
                    all_infos.append(folder_info(author, f))
    return all_infos


def validate_package_manifest_entries(author_dir, manga_entries):
    valid_entries = []
    stale_count = 0
    for entry in manga_entries:
        manga_title = entry.get("manga") or "Unknown Manga"
        manga_dir_name = entry.get("directory") or ""
        manga_dir = author_dir / manga_dir_name
        
        if not manga_dir.is_dir():
            print_warning(f"package_manifest.json entry '{manga_title}' points to non-existent directory '{manga_dir_name}' under scraped/author/{author_dir.name}/ (entry may have been deleted from disk). Skipping stale entry.")
            stale_count += 1
            continue
            
        chapters = entry.get("chapters", [])
        if not chapters:
            print_warning(f"package_manifest.json entry '{manga_title}' ('{manga_dir_name}') has no chapters listed. Skipping stale entry.")
            stale_count += 1
            continue
            
        has_valid_chapter = False
        for ch in chapters:
            archive_name = ch.get("archive")
            zip_path = manga_dir / archive_name if archive_name else None
            if zip_path and zip_path.is_file():
                has_valid_chapter = True
                break
            else:
                zips = list(manga_dir.glob("*.zip")) + list(manga_dir.glob("*.cbz"))
                if zips:
                    has_valid_chapter = True
                    break
                    
        if not has_valid_chapter:
            print_warning(f"package_manifest.json entry '{manga_title}' ('{manga_dir_name}') has no existing archive files on disk under scraped/author/{author_dir.name}/{manga_dir_name}/ (files may have been deleted). Skipping stale entry.")
            stale_count += 1
            continue
            
        valid_entries.append(entry)
        
    return valid_entries, stale_count


def list_author_dirs(root):
    authors_root = root / "authors"
    try:
        valid_authors = []
        for author in authors_root.iterdir():
            if not author.is_dir():
                continue
            has_folders = any(is_manga_folder(work) for work in list_manga_folders(author))
            has_valid_manifest = False
            manifest_path = author / "package_manifest.json"
            if manifest_path.is_file():
                try:
                    data = json.loads(manifest_path.read_text(encoding="utf-8"))
                    raw_entries = data.get("manga", [])
                    valid_entries, _ = validate_package_manifest_entries(author, raw_entries)
                    if valid_entries:
                        has_valid_manifest = True
                except Exception:
                    pass
            if has_folders or has_valid_manifest:
                valid_authors.append(author)
        return sorted(valid_authors, key=lambda p: natural_sort_key(p.name))
    except OSError:
        return []


def get_author_work_infos(author_dir, live):
    infos, skipped = [], []
    for work_dir in list_manga_folders(author_dir):
        if not is_manga_folder(work_dir):
            continue
        info = folder_info(author_dir, work_dir)
        if info["imported"]:
            skipped.append((info["name"], "already uploaded"))
        elif not info["zip"]:
            skipped.append((info["name"], "missing .zip/.cbz archive"))
        elif live and not info["cover"]:
            skipped.append((info["name"], "missing cover image"))
        else:
            infos.append(info)
    return infos, skipped


def pick_folder(state, need_cover, need_meta):
    root = state.scraped_root
    current_dir = None
    mode = None  # "date" | "author" | "all"
    while True:
        if current_dir is None and mode is None:
            browse_mode = ask_select(
                "Browse scraped folders by...",
                [
                    questionary.Choice("Browse by Date (scraped/<YYYY-MM-DD>/)", "date"),
                    questionary.Choice("Browse by Author (scraped/authors/<author>/)", "author"),
                    questionary.Choice("Show all folders across all dates and authors", "all"),
                    questionary.Choice("← cancel (back to selection)", "back"),
                ],
            )
            if browse_mode == "back" or browse_mode is None:
                return None
            if browse_mode == "all":
                mode = "all"
            elif browse_mode == "date":
                d = pick_date_dir(state)
                if d is None:
                    continue
                current_dir = d
                mode = "single_date"
            elif browse_mode == "author":
                a = pick_author_dir(state)
                if a is None:
                    continue
                current_dir = a
                mode = "single_author"

        if mode == "all":
            infos = get_all_manga_folder_info(root)
            folder_label = "All folders (dates & authors)"
        elif mode == "single_date":
            infos = [folder_info(current_dir, f) for f in list_manga_folders(current_dir) if is_manga_folder(f)]
            folder_label = current_dir.name
        elif mode == "single_author":
            infos = [folder_info(current_dir, f) for f in list_manga_folders(current_dir) if is_manga_folder(f)]
            folder_label = f"Author: {current_dir.name}"
        else:
            current_dir, mode = None, None
            continue

        if not infos:
            print_error("No manga folders found.")
            current_dir, mode = None, None
            continue
        selectable, choices = 0, []
        for x in infos:
            label = x["name"]
            extras = []
            if x["title"] and x["title"] != x["name"]:
                extras.append(str(x["title"]))
            if x["pages"]:
                extras.append(f"{x['pages']}p")
            if x["zip"]:
                extras.append(fmt_size(x["size"]))
            if extras:
                label += "  ·  " + " · ".join(extras)
            if x["imported"]:
                choices.append(
                    questionary.Choice(
                        f"{label}  [✓ uploaded]", x, disabled="already in imported.json"
                    )
                )
            elif need_meta and not x["meta"]:
                choices.append(
                    questionary.Choice(label, x, disabled="no metadata.json")
                )
            elif not x["zip"]:
                choices.append(
                    questionary.Choice(label, x, disabled="no .zip/.cbz in folder")
                )
            elif need_cover and not x["cover"]:
                choices.append(
                    questionary.Choice(
                        label, x, disabled="no cover image (required for a new entry)"
                    )
                )
            elif not x["meta"]:
                label += "  (no metadata — title will be the folder name)"
                choices.append(questionary.Choice(label, x))
                selectable += 1
            else:
                choices.append(questionary.Choice(label, x))
                selectable += 1
        if selectable == 0:
            print_warning("Every folder in this location is already uploaded or invalid.")
        choices.append(questionary.Choice("← browse by a different date/author", "browse"))
        choices.append(questionary.Choice("← cancel (back to selection)", "back"))
        picks = ask_checkbox(
            f"Select manga folder(s) [Press Space to check, Enter to confirm] — {folder_label}",
            choices,
        )
        if "browse" in picks:
            current_dir, mode = None, None
            continue
        if "back" in picks:
            return None
        if not picks:
            print_warning(
                "No folders selected. Please use the Space bar to check/select one or more folders, then press Enter."
            )
            continue
        valid_picks = [p for p in picks if isinstance(p, dict)]
        if not valid_picks:
            continue
        for pick in valid_picks:
            if pick["zip_count"] > 1:
                print_warning(
                    f"{pick['name']}: {pick['zip_count']} archives found — using '{pick['zip'].name}'."
                )
        return valid_picks


# ============================================================================
# Existing-manga picker (ID entry or title search)
# ============================================================================
def pick_existing_manga(state):
    auth = ensure_session(
        state, required=False
    )  # best effort: enables search/title check
    while True:
        how = ask_select(
            "Find the existing manga how?",
            [
                questionary.Choice("Enter the manga ID number", "id"),
                questionary.Choice("Search by title", "search"),
                questionary.Choice("← back", "back"),
            ],
        )
        if how == "back":
            return None
        if how == "id":
            mid = ask_int("Manga ID")
            if mid is None:
                continue
            if auth:
                title, cover = fetch_manga_brief(auth, mid)
                if not title:
                    print_warning(
                        f"Couldn't fetch manga #{mid} (wrong ID, network, or not visible)."
                    )
                    continue
                show_cover(cover, auth.session)
                if ask_confirm(f"Use '{title}' (#{mid})?"):
                    return mid, title
                continue
            print_info(f"Using manga ID {mid} (no session to verify the title).")
            return mid, None
        # search
        if auth is None:
            print_warning(
                "Title search needs your LibreWolf session — use 'Enter the manga ID' instead."
            )
            continue
        try:
            q = (questionary.text("Search for:").ask() or "").strip()
        except Exception:
            q = ""
        if not q:
            continue
        results = search_manga(auth, q)
        if not results:
            print_warning("No results — try another spelling.")
            continue
        choices = []
        for m in results[:10]:
            extra = ", ".join(str(x) for x in (m.get("year"), m.get("status")) if x)
            choices.append(
                questionary.Choice(
                    f"{m['title']}  (#{m['id']}{', ' + extra if extra else ''})", m
                )
            )
        choices.append(questionary.Choice("← search again", "again"))
        pick = ask_select("Results", choices)
        if pick == "again":
            continue
        title, cover = fetch_manga_brief(auth, pick["id"])
        show_cover(cover, auth.session)
        if ask_confirm(f"Use '{title or pick['title']}' (#{pick['id']})?"):
            return pick["id"], title or pick["title"]


# ============================================================================
# Upload execution
# ============================================================================
def default_chapter(state, target):
    """Default chapter: remembered running number + 1, vs server max + 1, vs 1."""
    if target["kind"] != "existing":
        return 1
    best = 1.0
    last = get_last_chapter(target["id"])
    if last is not None:
        best = max(best, last + 1)
    if state.session_ok():
        try:
            best = max(best, get_next_chapter_number(state.auth, target["id"]))
        except Exception:
            pass
    return int(best) if best.is_integer() else best


def print_dry_plan(state, info, target, chapter, title, scanlator, language):
    t = Table(box=box.ROUNDED, header_style="bold cyan", title="Dry Run — Verbose Plan & Metadata Payload")
    t.add_column("Property / Payload Field", style="bold cyan")
    t.add_column("Details / Value", overflow="fold")
    
    rows = [
        ("Chapter Number", fmt_num(chapter)),
        ("Chapter Title", f"Chapter {fmt_num(chapter)}"),
        ("Folder Location", str(info["folder"])),
        ("Relative Path", info["rel"]),
        ("Archive Location", str(info["zip"]) if info["zip"] else "None (Missing Archive)"),
        ("Archive File", info["zip"].name if info["zip"] else "-"),
        ("Archive Size", fmt_size(info["size"])),
        ("Cover Location", str(info["cover"]) if info["cover"] else "None (Missing Cover)"),
        ("Manga Title", title),
        ("Scanlator", scanlator),
        ("Language", language),
        (
            "Target Manga",
            "CREATE NEW ENTRY (create-from-mangabaka)"
            if target["kind"] == "new"
            else f"EXISTING #{target['id']}"
            + (f" — {target['title']}" if target.get("title") else ""),
        ),
    ]

    # Include all payload fields from metadata.json
    meta = info.get("meta") or {}
    payload = meta.get("payload", meta) if isinstance(meta, dict) else {}
    if isinstance(payload, dict) and payload:
        rows.append(("--- metadata.json payload ---", ""))
        for pk, pv in payload.items():
            if isinstance(pv, (list, dict)):
                pv_str = json.dumps(pv, ensure_ascii=False)
            else:
                pv_str = str(pv) if pv is not None else "-"
            rows.append((f"payload.{pk}", pv_str))

    if target["kind"] == "new":
        genres = (info["meta"] or {}).get("genres", []) or (info["meta"] or {}).get("tags", [])
        if not isinstance(genres, list):
            genres = [str(genres)]
        matched = list(genres)
        for g in BASE_GENRES:
            if g not in matched:
                matched.append(g)
        rows.append(
            (
                "Cover File",
                info["cover"].name if info["cover"] else Text("✗ MISSING", style="red"),
            )
        )
        rows.append(("Genres", ", ".join(matched) if matched else "-"))
            
    for k, v in rows:
        t.add_row(str(k), str(v))
    console.print(t)
    print_info("DRY RUN — nothing was created or uploaded.")


JUNK_SCANLATOR_WORDS = {
    "b/w",
    "bw",
    "black & white",
    "black and white",
    "full color",
    "color",
    "colorized",
    "fullcolor",
    "decensored",
    "uncensored",
    "censored",
    "digital",
    "english",
    "raw",
    "j18",
    "r18",
    "webtoon",
    "hd",
    "full",
}


def extract_scanlators(title: str) -> list[str]:
    if not title:
        return []

    # 1. Strip prefix brackets (brackets at start of title: [Artist] (C108))
    s = title.strip()
    idx = 0
    while idx < len(s):
        if s[idx] in ("[", "("):
            close_char = "]" if s[idx] == "[" else ")"
            close_idx = s.find(close_char, idx + 1)
            if close_idx != -1:
                idx = close_idx + 1
                while idx < len(s) and s[idx] in (" ", "\t", "\n"):
                    idx += 1
            else:
                break
        else:
            break

    remaining = s[idx:]

    def is_junk(text: str) -> bool:
        t = text.strip().lower()
        if not t:
            return True
        if t in JUNK_SCANLATOR_WORDS:
            return True
        if re.match(r"^\d+$", t):
            return True
        if re.search(r"^(ch|chapter|vol|volume)\.?\s*\d", t, re.I):
            return True
        return False

    sq_matches = re.findall(r"\[([^\]]+)\]", remaining)
    sq_candidates = [m.strip() for m in sq_matches if not is_junk(m)]
    if sq_candidates:
        return sq_candidates

    paren_matches = re.findall(r"\(([^)]+)\)", remaining)
    paren_candidates = [m.strip() for m in paren_matches if not is_junk(m)]
    return paren_candidates


def upload_one(state, info, target, chapter, live):
    meta = info["meta"] or {}
    title = (meta.get("title") or info["name"]).strip()
    language = state.args.language or "en"
    auth = state.auth

    # 1. Chapter Title: "Chapter [INDEX]"
    chapter_title = f"Chapter {fmt_num(chapter)}"

    # 2. Scanlator detection
    scanlator = state.args.scanlator
    if (
        not scanlator
        and meta.get("scanlator")
        and meta.get("scanlator") != DEFAULT_SCANLATOR_LEGACY
    ):
        scanlator = meta.get("scanlator")

    if not scanlator:
        candidates = extract_scanlators(title)
        if len(candidates) == 1:
            scanlator = candidates[0]
        elif len(candidates) > 1:
            choices = [questionary.Choice(f"Use '{c}'", c) for c in candidates]
            choices.append(questionary.Choice("Manual enter", "manual"))
            choices.append(questionary.Choice("Skip scanlator name", "skip"))
            ans = ask_select(
                f"Multiple [] or () found: {', '.join(candidates)} — choose scanlator:",
                choices,
            )
            if ans == "manual":
                raw_input = questionary.text("Enter scanlator name:").ask()
                # Evidenced value or None — never a fabricated default
                # scanlator (INCIDENTS.md eradication; matches uploader.py).
                scanlator = (
                    raw_input.strip()
                    if raw_input and raw_input.strip()
                    else None
                )
            elif ans == "skip":
                scanlator = None
            else:
                scanlator = ans
        else:
            scanlator = None

    if not live:
        print_dry_plan(state, info, target, chapter, title, scanlator, language)
        return {"ok": True, "dry": True, "chapter": chapter}

    err = validate_archive(info["zip"])
    if err:
        raise UploadError(f"archive check failed: {err}")

    # Resolve the manga entry. NOTE: 'target' is mutated in place when a new
    # entry is created, so a retry after a partial failure reuses it instead
    # of creating a duplicate.
    if target["kind"] == "existing":
        manga_id = target["id"]
    else:
        manga_id = create_manga(auth, meta, info["cover"], scanlator)
        target["kind"], target["id"], target["title"] = "existing", manga_id, title

    t0 = time.time()
    ui = Dashboard([info["name"]], unit="file")
    verified = False
    ui.start()
    try:
        ui.update(info["name"], f"batch init (ch {fmt_num(chapter)})")
        batch_id = init_batch(
            auth, manga_id, language, chapter, chapter_title, scanlator
        )

        ui.update(info["name"], "uploading", completed=0, total=info["size"])
        tus_upload(
            auth,
            info["zip"],
            {
                "manga_id": manga_id,
                "language": language,
                "group_ids": "[]",
                "group_id": 0,
                "upload_type": "chapter",
                "stitch_spreads": 0,
                "scanlator_name": scanlator,
                "chapter_number": chapter,
                "batch_id": batch_id,
                "chapter_title": chapter_title,
                "name": info["zip"].name,
                "type": "application/zip",
                "filetype": "application/zip",
                "filename": info["zip"].name,
            },
            info["name"],
            ui,
        )

        ui.update(info["name"], "completing batch")
        complete_batch(auth, batch_id, manga_id)

        ui.update(info["name"], "verifying")
        verified = verify_upload(
            auth, manga_id, chapter, language, state.args.verify_timeout
        )
        ui.update(
            info["name"],
            f"✅ ch {fmt_num(chapter)} → #{manga_id}"
            if verified
            else f"⏸️ ch {fmt_num(chapter)} uploaded (verify timed out)",
        )
    finally:
        ui.stop()

    set_last_chapter(manga_id, chapter)
    add_imported_entry(info["rel"], info["name"], manga_id, title, meta.get("url", ""))
    print_success(
        f"Chapter {fmt_num(chapter)} of '{title}' is up "
        f"({fmt_duration(time.time() - t0)}): {BASE_URL}/manga/{manga_id}"
    )
    if not verified:
        print_warning(
            "It didn't appear in your upload history within the timeout — check the site (may still be processing)."
        )
    return {"ok": True, "chapter": chapter, "manga_id": manga_id}


def upload_with_recovery(state, info, target, chapter, live):
    attempts = 0
    while True:
        try:
            return upload_one(state, info, target, chapter, live)
        except SessionExpired as e:
            attempts += 1
            if attempts > 2 or not state.auth.interactive_refresh(
                f"Session problem: {e}"
            ):
                record_failure(info["rel"], f"session lost: {e}")
                return {"ok": False, "error": f"session lost: {e}"}
            print_info("Retrying with a fresh session...")
        except Exception as e:
            record_failure(info["rel"], str(e), {"chapter": chapter})
            return {"ok": False, "error": str(e)}


# ============================================================================
# The upload flow (exactly the requested order, looping)
# ============================================================================
def upload_round(state, mode, target):
    """Chapter loop for one target. Returns 'menu' or 'restart'."""
    live = mode == "live"
    while True:
        infos = pick_folder(
            state,
            need_cover=(target["kind"] == "new" and live),
            need_meta=(target["kind"] == "new"),
        )
        if infos is None:
            return "restart"

        if len(infos) > 1:
            print_info(
                f"Selected {len(infos)} folders. Uploading concurrently (max 3 at once)..."
            )
            with ThreadPoolExecutor(max_workers=3) as executor:
                futures = []
                curr_ch = default_chapter(state, target)
                for info in infos:
                    ch = curr_ch
                    if target["kind"] == "existing":
                        curr_ch += 1
                    t_copy = dict(target)
                    futures.append(
                        executor.submit(
                            upload_with_recovery, state, info, t_copy, ch, live
                        )
                    )

                for future in futures:
                    result = future.result()
                    if not result.get("ok") and not result.get("dry"):
                        print_error(result.get("error") or "upload failed")

            if mode == "dry":
                if ask_confirm("Preview another upload?"):
                    continue
                return "restart"

            what = ask_select(
                "What next?",
                [
                    questionary.Choice(
                        "Upload something else (new/existing entry)", "other"
                    ),
                    questionary.Choice("Back to main menu", "menu"),
                ],
            )
            if what == "other":
                return "restart"
            return "menu"

        else:
            info = infos[0]
            chapter = ask_chapter_number(default_chapter(state, target), target)

            # attempt loop (retry on failure)
            while True:
                result = upload_with_recovery(state, info, target, chapter, live)
                if result.get("dry"):
                    break
                if result.get("ok"):
                    break
                print_error(result.get("error") or "upload failed")
                what = ask_select(
                    "Upload failed — what next?",
                    [
                        questionary.Choice(
                            f"Retry '{info['name']}' as chapter {fmt_num(chapter)}",
                            "retry",
                        ),
                        questionary.Choice("Pick a different folder", "folder"),
                        questionary.Choice("Start over (mode / target)", "restart"),
                        questionary.Choice("Back to main menu", "menu"),
                    ],
                )
                if what == "retry":
                    continue
                if what == "folder":
                    sub_infos = pick_folder(
                        state,
                        need_cover=(target["kind"] == "new" and live),
                        need_meta=(target["kind"] == "new"),
                    )
                    if not sub_infos:
                        return "restart"
                    info = sub_infos[0]
                    chapter = ask_chapter_number(default_chapter(state, target), target)
                    continue
                if what == "restart":
                    return "restart"
                return "menu"

            if result.get("dry"):
                if ask_confirm("Preview another upload?"):
                    continue
                return "restart"

            # success — target may have been mutated from 'new' to the created id
            nxt = result["chapter"] + 1
            what = ask_select(
                "What next?",
                [
                    questionary.Choice(
                        f"Next chapter of this manga — will offer ch {fmt_num(nxt)}",
                        "next",
                    ),
                    questionary.Choice(
                        "Upload something else (new/existing entry)", "other"
                    ),
                    questionary.Choice("Back to main menu", "menu"),
                ],
            )
            if what == "next":
                continue  # same target, fresh folder pick, running number continues
            if what == "other":
                return "restart"  # back to dry/live + new/existing selection
            return "menu"


def upload_author_work(state, author_dir, mode):
    live = mode == "live"
    manifest_path = author_dir / "package_manifest.json"
    
    manga_entries = []
    if manifest_path.is_file():
        try:
            data = json.loads(manifest_path.read_text(encoding="utf-8"))
            raw_entries = data.get("manga", [])
            manga_entries, stale_count = validate_package_manifest_entries(author_dir, raw_entries)
            if stale_count > 0:
                print_info(f"Checked package_manifest.json for {author_dir.name}: {len(manga_entries)} valid entry/entries, {stale_count} stale/deleted entry/entries filtered out.")
        except Exception as e:
            print_warning(f"Could not parse package_manifest.json: {e}")

    if manga_entries:
        print_info(f"Loaded {len(manga_entries)} manga entries from package_manifest.json for {author_dir.name}.")
        if live and not ask_confirm(f"Upload all {len(manga_entries)} manga entry/entries with queued chapters for {author_dir.name}?"):
            return

        succeeded = failed = 0
        for m_idx, entry in enumerate(manga_entries, start=1):
            manga_title = entry.get("manga") or "Unknown Manga"
            manga_dir_name = entry.get("directory") or ""
            manga_dir = author_dir / manga_dir_name
            chapters = entry.get("chapters", [])
            if not manga_dir.is_dir() or not chapters:
                print_warning(f"[{m_idx}/{len(manga_entries)}] {manga_title}: missing directory or chapters, skipping.")
                continue

            print_info(f"\n[{m_idx}/{len(manga_entries)}] Manga Entry: {manga_title} ({len(chapters)} chapter(s) queued)")
            
            info = folder_info(author_dir, manga_dir)
            meta = info["meta"] or {}
            if not meta:
                meta = {
                    "title": manga_title,
                    "authors": author_dir.name,
                    "artists": author_dir.name,
                }
                info["meta"] = meta

            # Target for this manga entry (starts as new; created on first chapter upload, then mutated to existing)
            target = {"kind": "new", "id": None, "title": manga_title}

            for c_idx, ch in enumerate(chapters, start=1):
                ch_num_str = ch.get("chapter_number") or str(c_idx)
                try:
                    ch_num = float(ch_num_str)
                    if ch_num.is_integer():
                        ch_num = int(ch_num)
                except ValueError:
                    ch_num = c_idx

                archive_name = ch.get("archive")
                zip_path = manga_dir / archive_name if archive_name else info["zip"]
                if not zip_path or not zip_path.is_file():
                    zips = sorted([*manga_dir.glob("*.zip"), *manga_dir.glob("*.cbz")], key=lambda p: natural_sort_key(p.name))
                    if zips:
                        zip_path = zips[0]

                ch_info = dict(info)
                ch_info["zip"] = zip_path
                ch_info["size"] = zip_path.stat().st_size if zip_path and zip_path.is_file() else 0
                ch_info["name"] = zip_path.name if zip_path else manga_dir.name

                print_info(f"  -> Queued Chapter {ch_num} ({ch_info['name']})")
                result = upload_with_recovery(state, ch_info, target, ch_num, live)
                if result.get("ok"):
                    succeeded += 1
                else:
                    failed += 1
                    print_error(f"    Chapter {ch_num}: {result.get('error') or 'upload failed'}")

        if mode == "dry":
            print_info(f"Dry run complete: previewed {succeeded} chapter(s) across {len(manga_entries)} manga entries.")
        else:
            print_info(f"Artist upload complete: {succeeded} chapter(s) succeeded, {failed} failed.")
        return

    # Fallback to legacy author work infos scan if package_manifest.json is absent
    infos, skipped = get_author_work_infos(author_dir, live)
    if skipped:
        print_info(
            f"Skipping {len(skipped)} folder(s) that are already uploaded or invalid:"
        )
        for name, reason in skipped:
            print_info(f"  {name}: {reason}")
    if not infos:
        print_warning(f"No eligible work folders found for {author_dir.name}.")
        return

    without_metadata = [info for info in infos if not info["meta"]]
    for info in without_metadata:
        info["meta"] = {
            "title": info["name"],
            "authors": author_dir.name,
            "artists": author_dir.name,
        }
    if without_metadata:
        print_info(
            f"{len(without_metadata)} folder(s) lack metadata.json; using the "
            "folder name as the title and the selected artist name for attribution."
        )

    print_info(
        f"{author_dir.name}: {len(infos)} work folder(s) will each be uploaded "
        "as a separate new manga entry at chapter 1."
    )
    if live and not ask_confirm(
        f"Upload all {len(infos)} work folder(s) for {author_dir.name}?"
    ):
        return

    succeeded = failed = 0
    for index, info in enumerate(infos, start=1):
        print_info(f"[{index}/{len(infos)}] {info['name']}")
        result = upload_with_recovery(state, info, {"kind": "new"}, 1, live)
        if result.get("ok"):
            succeeded += 1
        else:
            failed += 1
            print_error(
                f"{info['name']}: {result.get('error') or 'upload failed'}"
            )

    if mode == "dry":
        print_info(f"Dry run complete: previewed {succeeded} work folder(s).")
    else:
        print_info(
            f"Artist upload complete: {succeeded} succeeded, {failed} failed."
        )


def pick_author(state, mode):
    authors = list_author_dirs(state.scraped_root)
    if not authors:
        print_error(
            f"No artist work folders found under {state.scraped_root / 'authors'}"
        )
        return None

    choices = []
    for author in authors:
        infos, skipped = get_author_work_infos(author, live=(mode == "live"))
        label = f"{author.name}  —  {len(infos)} eligible"
        if skipped:
            label += f", {len(skipped)} skipped"
        choices.append(questionary.Choice(label, author))
    choices.append(questionary.Choice("← back", "back"))
    selected = ask_select("Which artist's work?", choices)
    return None if selected == "back" else selected


def upload_flow(state):
    while True:
        # 1. Live upload or Dry run
        mode = ask_select(
            "Upload mode?",
            [
                questionary.Choice(
                    "Live upload — real uploads to mangadot.net", "live"
                ),
                questionary.Choice("Dry run — preview, nothing is uploaded", "dry"),
            ],
        )
        if mode == "live" and ensure_session(state, required=True) is None:
            continue

        # 2. New entry or existing entry
        kind = ask_select(
            "Upload to...",
            [
                questionary.Choice(
                    "Entire artist's work (from scraped/authors)", "artist"
                ),
                questionary.Choice(
                    "New manga entry (created from the folder's metadata.json + cover.jpg)",
                    "new",
                ),
                questionary.Choice(
                    "Existing manga entry (enter ID or search)", "existing"
                ),
                questionary.Choice("← back to main menu", "back"),
            ],
        )
        if kind == "artist":
            author_dir = pick_author(state, mode)
            if author_dir is not None:
                upload_author_work(state, author_dir, mode)
            continue
        if kind == "back":
            return
        if kind == "existing":
            picked = pick_existing_manga(state)
            if picked is None:
                continue
            target = {"kind": "existing", "id": picked[0], "title": picked[1]}
        else:
            target = {"kind": "new"}

        # 3-6. folder pick → chapter number → upload → loop
        if upload_round(state, mode, target) == "menu":
            return


# ============================================================================
# History viewer
# ============================================================================
def show_history(state):
    auth = ensure_session(state, required=True)
    if auth is None:
        return
    ups = fetch_my_uploads(auth)
    if ups is None:
        print_error(
            "Could not read /api/uploads/mine (unexpected schema or auth problem)."
        )
        return
    ups.sort(key=lambda u: u.get("date_added", ""), reverse=True)
    table = Table(
        box=box.ROUNDED,
        header_style="bold cyan",
        title=f"Your uploads ({len(ups)} total, newest first)",
    )
    for c in ("Date", "Manga", "Chapter", "Lang", "Scanlator", "Status"):
        table.add_column(c)
    for u in ups[:50]:
        table.add_row(
            u.get("date_added", "")[:19],
            str(u.get("manga_id", "")),
            str(u.get("chapter_number", "")),
            str(u.get("language", "")),
            str(u.get("scanlator") or "-"),
            str(u.get("status") or "-"),
        )
    console.print(table)
    if len(ups) > 50:
        print_info(f"...and {len(ups) - 50} older entries not shown.")


# ============================================================================
# App state + main
# ============================================================================
class State:
    def __init__(self, args):
        self.args = args
        self.auth = None
        self.scraped_root = resolve_scraped_root(args.scraped)

    def session_ok(self):
        return bool(self.auth and self.auth.session)


def ensure_session(state, required=True):
    if state.session_ok():
        return state.auth
    auth = AuthManager(
        use_cffi=state.args.cffi,
        interactive=True,
        proxy=state.args.proxy,
        proxy_no_verify=state.args.proxy_no_verify,
    )
    try:
        auth.build()
    except SessionExpired as e:
        if required:
            print_error(str(e))
        else:
            print_warning(
                "No LibreWolf session available — continuing without server lookups."
            )
        return None
    state.auth = auth
    return auth


def main():
    _require_interactive_deps()
    global CHUNK_SIZE
    p = argparse.ArgumentParser(
        description="MangaDot uploader — interactive edition (Linux / LibreWolf)",
        formatter_class=argparse.RawDescriptionHelpFormatter,
        epilog="The script runs a menu loop; everything is selectable interactively.",
    )
    p.add_argument(
        "--scraped",
        metavar="DIR",
        help=f"scraped root (default: {SCRIPT_DIR / 'scraped'})",
    )
    p.add_argument("--scanlator", default=None, help="override the scanlator name")
    p.add_argument("--language", default=None, help="language code (default: en)")
    p.add_argument(
        "--verify-timeout",
        type=int,
        default=DEFAULT_VERIFY_TIMEOUT,
        help="seconds to wait for ingestion verification (default 60)",
    )
    p.add_argument(
        "--chunk-mib", type=int, default=8, help="TUS chunk size in MiB (default 8)"
    )
    p.add_argument(
        "--cffi", action="store_true", help="use curl_cffi Firefox TLS impersonation"
    )
    p.add_argument(
        "--debug",
        action="store_true",
        help="dump HTTP traffic to logs/api_requests.log",
    )
    p.add_argument(
        "--history", action="store_true", help="show upload history on startup"
    )
    p.add_argument(
        "--proxy", default=None, help="route all traffic through a proxy URL"
    )
    p.add_argument(
        "--proxy-no-verify",
        action="store_true",
        help="disable TLS verification (proxies that intercept)",
    )
    args = p.parse_args()

    if args.debug:  # type: ignore[attr-defined]
        setup_debug_logging()
        print_info(f"Debug logging → {LOGS_DIR / 'api_requests.log'}")
    CHUNK_SIZE = max(1, args.chunk_mib) * 1024 * 1024  # type: ignore[attr-defined]

    state = State(args)
    console.print(
        Rule(
            "[bold cyan] MangaDot Uploader — interactive (LibreWolf) [/bold cyan]",
            style="cyan",
        )
    )
    print_info(f"Scraped data: {state.scraped_root}")
    print_info(f"Cookie DB:    {DEFAULT_COOKIE_DB}")

    if args.history:  # type: ignore[attr-defined]
        show_history(state)

    while True:
        choice = ask_select(
            "Main menu — what do you want to do?",
            [
                questionary.Choice("Upload manga", "upload"),
                questionary.Choice("View my upload history", "history"),
                questionary.Choice("Exit", "exit"),
            ],
        )
        if choice == "upload":
            upload_flow(state)
        elif choice == "history":
            show_history(state)
        else:
            break

    print_info("Bye 👋")
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main() or 0)
    except KeyboardInterrupt:
        print("\nInterrupted.")
        sys.exit(130)
