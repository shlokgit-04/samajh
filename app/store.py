"""SQLite persistence: users, encrypted scan vault, paperwork tracker, alerts.

One connection guarded by a lock (a single-process demo server). WAL mode for
read performance. No document text, no analysis content and no passwords in
plaintext columns: sensitive JSON lives in *_enc BLOB columns, encrypted per
user (see security.py).
"""
import json
import os
import sqlite3
import threading
import time
from contextlib import contextmanager

from . import config

_lock = threading.RLock()
_conn = None


SCHEMA = """
CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    email TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL DEFAULT '',
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'citizen',
    lang TEXT NOT NULL DEFAULT 'en',
    area TEXT NOT NULL DEFAULT '',
    phone TEXT NOT NULL DEFAULT '',
    consented_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS scans (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    label_enc BLOB,
    blob_enc BLOB NOT NULL,
    analysis_enc BLOB,
    lang TEXT NOT NULL DEFAULT 'en',
    mime TEXT NOT NULL DEFAULT 'image/jpeg',
    size INTEGER NOT NULL DEFAULT 0,
    sha256 TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    expires_at TEXT,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS applications (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    form_id TEXT NOT NULL DEFAULT '',
    form_name TEXT NOT NULL,
    office TEXT NOT NULL DEFAULT '',
    reference_no TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'started',
    target_date TEXT,
    notes TEXT NOT NULL DEFAULT '',
    remind_days INTEGER NOT NULL DEFAULT 3,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS app_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    application_id INTEGER NOT NULL,
    status TEXT NOT NULL,
    note TEXT NOT NULL DEFAULT '',
    at TEXT NOT NULL,
    FOREIGN KEY (application_id) REFERENCES applications(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS alerts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    title TEXT NOT NULL,
    body TEXT NOT NULL DEFAULT '',
    due_date TEXT,
    kind TEXT NOT NULL DEFAULT 'reminder',
    read INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS security_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    email TEXT NOT NULL DEFAULT '',
    action TEXT NOT NULL,
    ip TEXT NOT NULL DEFAULT '',
    at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_scans_user ON scans(user_id);
CREATE INDEX IF NOT EXISTS idx_apps_user ON applications(user_id);
CREATE INDEX IF NOT EXISTS idx_events_app ON app_events(application_id);
CREATE INDEX IF NOT EXISTS idx_alerts_user ON alerts(user_id);
"""

STATUSES = (
    "started",
    "documents_gathered",
    "submitted",
    "under_review",
    "action_needed",
    "approved",
    "rejected",
    "completed",
)


def now_iso():
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())


def _connect():
    global _conn
    if _conn is None:
        os.makedirs(os.path.dirname(config.DB_PATH), exist_ok=True)
        _conn = sqlite3.connect(config.DB_PATH, check_same_thread=False)
        _conn.row_factory = sqlite3.Row
        _conn.execute("PRAGMA journal_mode=WAL")
        _conn.execute("PRAGMA foreign_keys=ON")
    return _conn


@contextmanager
def _tx():
    with _lock:
        conn = _connect()
        try:
            yield conn
            conn.commit()
        except Exception:
            conn.rollback()
            raise


def _ensure_column(conn, table, column, ddl):
    cols = {r["name"] for r in conn.execute(f"PRAGMA table_info({table})").fetchall()}
    if column not in cols:
        conn.execute(f"ALTER TABLE {table} ADD COLUMN {column} {ddl}")


def init_db():
    with _tx() as conn:
        conn.executescript(SCHEMA)
        init_profiles_table(conn)
        init_extended_tables(conn)
        # Idempotent migrations for existing SQLite databases.
        _ensure_column(conn, "users", "is_admin", "INTEGER NOT NULL DEFAULT 0")
        _ensure_column(conn, "users", "token_version", "INTEGER NOT NULL DEFAULT 0")
        _ensure_column(conn, "users", "ai_consent", "INTEGER NOT NULL DEFAULT 0")
        _ensure_column(conn, "scans", "category", "TEXT NOT NULL DEFAULT 'other'")
        _ensure_column(conn, "scans", "description_enc", "BLOB")
        _ensure_column(conn, "scans", "issue_date", "TEXT")
        _ensure_column(conn, "scans", "expiry_date", "TEXT")
        _ensure_column(conn, "scans", "status", "TEXT NOT NULL DEFAULT 'active'")
        _ensure_column(conn, "scans", "retention_days", "INTEGER")
        _ensure_column(conn, "scans", "extracted_text_enc", "BLOB")
        _ensure_column(conn, "scans", "metadata_enc", "BLOB")
        _ensure_column(conn, "scans", "updated_at", "TEXT")


def init_extended_tables(conn):
    conn.executescript("""
CREATE TABLE IF NOT EXISTS revoked_tokens (
    jti TEXT PRIMARY KEY,
    expires_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS conversations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    title_enc BLOB NOT NULL,
    lang TEXT NOT NULL DEFAULT 'en',
    pinned INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    conversation_id INTEGER NOT NULL,
    user_id INTEGER NOT NULL,
    role TEXT NOT NULL,
    content_enc BLOB NOT NULL,
    meta_enc BLOB,
    created_at TEXT NOT NULL,
    FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS ai_keys (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    provider TEXT NOT NULL,
    label TEXT NOT NULL DEFAULT '',
    masked TEXT NOT NULL,
    key_enc BLOB NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 1,
    created_by INTEGER,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS ai_config (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS admin_audit_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    admin_user_id INTEGER,
    admin_email TEXT NOT NULL DEFAULT '',
    action TEXT NOT NULL,
    target TEXT NOT NULL DEFAULT '',
    ip TEXT NOT NULL DEFAULT '',
    at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS vault_audit_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    doc_id INTEGER,
    action TEXT NOT NULL,
    ip TEXT NOT NULL DEFAULT '',
    at TEXT NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS usage_stats (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    kind TEXT NOT NULL,
    provider TEXT NOT NULL DEFAULT '',
    model TEXT NOT NULL DEFAULT '',
    lang TEXT NOT NULL DEFAULT '',
    latency_ms INTEGER,
    ok INTEGER NOT NULL DEFAULT 1,
    at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_conv_user ON conversations(user_id);
CREATE INDEX IF NOT EXISTS idx_msg_conv ON messages(conversation_id);
CREATE INDEX IF NOT EXISTS idx_msg_user ON messages(user_id);
CREATE INDEX IF NOT EXISTS idx_vaudit_user ON vault_audit_log(user_id);
""")


def reset_for_tests():
    """Close and forget the connection so a new DB path can be used."""
    global _conn
    with _lock:
        if _conn is not None:
            try:
                _conn.close()
            except Exception:  # noqa: BLE001
                pass
            _conn = None


def _row_to_dict(row):
    return dict(row) if row is not None else None


# ---------------------------------------------------------------- users

def create_user(email, name, password_hash, role="citizen", lang="en", area="", phone="", consented=True):
    ts = now_iso()
    with _tx() as conn:
        cur = conn.execute(
            "INSERT INTO users (email, name, password_hash, role, lang, area, phone, consented_at, created_at, updated_at)"
            " VALUES (?,?,?,?,?,?,?,?,?,?)",
            (email.lower().strip(), name.strip(), password_hash, role, lang, area.strip(), phone.strip(),
             ts if consented else None, ts, ts),
        )
        return cur.lastrowid


def get_user_by_email(email):
    with _lock:
        row = _connect().execute(
            "SELECT * FROM users WHERE lower(email) = ?", (email.lower().strip(),)
        ).fetchone()
    return _row_to_dict(row)


def get_user(user_id):
    with _lock:
        row = _connect().execute("SELECT * FROM users WHERE id = ?", (user_id,)).fetchone()
    return _row_to_dict(row)


def update_user(user_id, **fields):
    allowed = {"name", "role", "lang", "area", "phone", "password_hash", "is_admin", "token_version", "ai_consent"}
    sets = {k: v for k, v in fields.items() if k in allowed}
    if not sets:
        return
    sets["updated_at"] = now_iso()
    cols = ", ".join(f"{k} = ?" for k in sets)
    with _tx() as conn:
        conn.execute(f"UPDATE users SET {cols} WHERE id = ?", (*sets.values(), user_id))


def bump_token_version(user_id):
    with _tx() as conn:
        conn.execute(
            "UPDATE users SET token_version = COALESCE(token_version, 0) + 1, updated_at = ? WHERE id = ?",
            (now_iso(), user_id),
        )


def revoke_token(jti, expires_at):
    if not jti:
        return
    now = int(time.time())
    with _tx() as conn:
        conn.execute("DELETE FROM revoked_tokens WHERE expires_at < ?", (now,))
        conn.execute(
            "INSERT OR REPLACE INTO revoked_tokens (jti, expires_at) VALUES (?, ?)",
            (str(jti), int(expires_at)),
        )


def is_token_revoked(jti):
    if not jti:
        return False
    with _lock:
        row = _connect().execute("SELECT 1 FROM revoked_tokens WHERE jti = ?", (str(jti),)).fetchone()
    return row is not None


def delete_user(user_id):
    """Hard delete: the user row and every derived row cascade away."""
    with _tx() as conn:
        conn.execute("DELETE FROM users WHERE id = ?", (user_id,))


def count_users():
    with _lock:
        return _connect().execute("SELECT COUNT(*) AS n FROM users").fetchone()["n"]


def log_security(email, action, ip=""):
    with _tx() as conn:
        conn.execute(
            "INSERT INTO security_log (email, action, ip, at) VALUES (?,?,?,?)",
            (email.lower().strip(), action, ip, now_iso()),
        )


# ---------------------------------------------------------------- scans

def create_scan(
    user_id,
    blob_enc,
    label_enc=None,
    analysis_enc=None,
    lang="en",
    mime="image/jpeg",
    sha256="",
    category="other",
    description_enc=None,
    issue_date=None,
    expiry_date=None,
    status="active",
    retention_days=None,
    extracted_text_enc=None,
    metadata_enc=None,
):
    """Store an encrypted document/scan. Blobs and metadata only ever live encrypted in SQLite."""
    ts = now_iso()
    ret = config.SCAN_RETENTION_DAYS if retention_days is None else int(retention_days)
    expires = None
    if ret > 0:
        expires = time.strftime(
            "%Y-%m-%dT%H:%M:%SZ",
            time.gmtime(time.time() + ret * 86400),
        )
    with _tx() as conn:
        cur = conn.execute(
            "INSERT INTO scans (user_id, label_enc, blob_enc, analysis_enc, lang, mime, size, sha256,"
            " category, description_enc, issue_date, expiry_date, status, retention_days,"
            " extracted_text_enc, metadata_enc, created_at, updated_at, expires_at)"
            " VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
            (
                user_id, label_enc, blob_enc, analysis_enc, lang, mime, len(blob_enc), sha256,
                category, description_enc, issue_date, expiry_date, status, ret,
                extracted_text_enc, metadata_enc, ts, ts, expires,
            ),
        )
        return cur.lastrowid


def list_scans(user_id):
    with _lock:
        rows = _connect().execute(
            "SELECT id, label_enc, analysis_enc, lang, mime, size, category, description_enc,"
            " issue_date, expiry_date, status, retention_days, metadata_enc, created_at, updated_at, expires_at"
            " FROM scans WHERE user_id = ? ORDER BY id DESC",
            (user_id,),
        ).fetchall()
    return [_row_to_dict(r) for r in rows]


def update_scan_fields(user_id, scan_id, **fields):
    allowed = {
        "label_enc", "category", "description_enc", "issue_date", "expiry_date",
        "status", "retention_days", "expires_at", "metadata_enc", "extracted_text_enc",
    }
    sets = {k: v for k, v in fields.items() if k in allowed}
    if not sets:
        return False
    sets["updated_at"] = now_iso()
    cols = ", ".join(f"{k} = ?" for k in sets)
    with _tx() as conn:
        cur = conn.execute(
            f"UPDATE scans SET {cols} WHERE id = ? AND user_id = ?",
            (*sets.values(), scan_id, user_id),
        )
        return cur.rowcount > 0


def count_scans(user_id):
    with _lock:
        return _connect().execute(
            "SELECT COUNT(*) AS n FROM scans WHERE user_id = ?", (user_id,)
        ).fetchone()["n"]


def get_scan(user_id, scan_id):
    with _lock:
        row = _connect().execute(
            "SELECT * FROM scans WHERE id = ? AND user_id = ?", (scan_id, user_id)
        ).fetchone()
    return _row_to_dict(row)


def update_scan_label(user_id, scan_id, label_enc):
    with _tx() as conn:
        conn.execute(
            "UPDATE scans SET label_enc = ? WHERE id = ? AND user_id = ?",
            (label_enc, scan_id, user_id),
        )


def update_scan_analysis(user_id, scan_id, analysis_enc, lang=None):
    with _tx() as conn:
        if lang:
            conn.execute(
                "UPDATE scans SET analysis_enc = ?, lang = ? WHERE id = ? AND user_id = ?",
                (analysis_enc, lang, scan_id, user_id),
            )
        else:
            conn.execute(
                "UPDATE scans SET analysis_enc = ? WHERE id = ? AND user_id = ?",
                (analysis_enc, scan_id, user_id),
            )


def delete_scan(user_id, scan_id):
    with _tx() as conn:
        cur = conn.execute("DELETE FROM scans WHERE id = ? AND user_id = ?", (scan_id, user_id))
        return cur.rowcount > 0


def delete_all_scans(user_id):
    with _tx() as conn:
        cur = conn.execute("DELETE FROM scans WHERE user_id = ?", (user_id,))
        return cur.rowcount


def cleanup_expired_scans():
    """Delete scans past their retention date. Returns the number removed."""
    with _tx() as conn:
        cur = conn.execute(
            "DELETE FROM scans WHERE expires_at IS NOT NULL AND expires_at < ?", (now_iso(),)
        )
        return cur.rowcount


# ---------------------------------------------------------------- applications

def create_application(user_id, form_id, form_name, office="", reference_no="", target_date=None,
                       notes="", remind_days=3):
    ts = now_iso()
    with _tx() as conn:
        cur = conn.execute(
            "INSERT INTO applications (user_id, form_id, form_name, office, reference_no, status, target_date, notes, remind_days, created_at, updated_at)"
            " VALUES (?,?,?,?,?,?,?,?,?,?,?)",
            (user_id, form_id, form_name, office, reference_no, "started", target_date, notes, remind_days, ts, ts),
        )
        app_id = cur.lastrowid
        conn.execute(
            "INSERT INTO app_events (application_id, status, note, at) VALUES (?,?,?,?)",
            (app_id, "started", "Application tracked in Samajh.", ts),
        )
    return app_id


def list_applications(user_id):
    with _lock:
        rows = _connect().execute(
            "SELECT * FROM applications WHERE user_id = ? ORDER BY id DESC", (user_id,)
        ).fetchall()
    return [_row_to_dict(r) for r in rows]


def get_application(user_id, app_id):
    with _lock:
        row = _connect().execute(
            "SELECT * FROM applications WHERE id = ? AND user_id = ?", (app_id, user_id)
        ).fetchone()
    return _row_to_dict(row)


def update_application(user_id, app_id, **fields):
    allowed = {"office", "reference_no", "status", "target_date", "notes", "remind_days", "form_name"}
    sets = {k: v for k, v in fields.items() if k in allowed and v is not None}
    if not sets:
        return False
    sets["updated_at"] = now_iso()
    cols = ", ".join(f"{k} = ?" for k in sets)
    with _tx() as conn:
        cur = conn.execute(
            f"UPDATE applications SET {cols} WHERE id = ? AND user_id = ?",
            (*sets.values(), app_id, user_id),
        )
        return cur.rowcount > 0


def add_app_event(user_id, app_id, status, note=""):
    ts = now_iso()
    with _tx() as conn:
        owns = conn.execute(
            "SELECT id FROM applications WHERE id = ? AND user_id = ?", (app_id, user_id)
        ).fetchone()
        if not owns:
            return None
        conn.execute(
            "INSERT INTO app_events (application_id, status, note, at) VALUES (?,?,?,?)",
            (app_id, status, note, ts),
        )
        conn.execute(
            "UPDATE applications SET status = ?, updated_at = ? WHERE id = ?",
            (status, ts, app_id),
        )
        return ts


def list_events(app_id, user_id=None):
    with _lock:
        if user_id is not None:
            rows = _connect().execute(
                "SELECT e.* FROM app_events e JOIN applications a ON a.id = e.application_id"
                " WHERE e.application_id = ? AND a.user_id = ? ORDER BY e.id ASC",
                (app_id, user_id),
            ).fetchall()
        else:
            rows = _connect().execute(
                "SELECT * FROM app_events WHERE application_id = ? ORDER BY id ASC", (app_id,)
            ).fetchall()
    return [_row_to_dict(r) for r in rows]


def delete_application(user_id, app_id):
    with _tx() as conn:
        cur = conn.execute(
            "DELETE FROM applications WHERE id = ? AND user_id = ?", (app_id, user_id)
        )
        return cur.rowcount > 0


# ---------------------------------------------------------------- alerts

def create_alert(user_id, title, body="", due_date=None, kind="reminder"):
    with _tx() as conn:
        cur = conn.execute(
            "INSERT INTO alerts (user_id, title, body, due_date, kind, read, created_at) VALUES (?,?,?,?,?,0,?)",
            (user_id, title, body, due_date, kind, now_iso()),
        )
        return cur.lastrowid


def list_alerts(user_id):
    with _lock:
        rows = _connect().execute(
            "SELECT * FROM alerts WHERE user_id = ? ORDER BY read ASC, id DESC", (user_id,)
        ).fetchall()
    return [_row_to_dict(r) for r in rows]


def set_alert_read(user_id, alert_id, read=True):
    with _tx() as conn:
        cur = conn.execute(
            "UPDATE alerts SET read = ? WHERE id = ? AND user_id = ?",
            (1 if read else 0, alert_id, user_id),
        )
        return cur.rowcount > 0


def delete_alert(user_id, alert_id):
    with _tx() as conn:
        cur = conn.execute(
            "DELETE FROM alerts WHERE id = ? AND user_id = ?", (alert_id, user_id)
        )
        return cur.rowcount > 0


# ---------------------------------------------------------------- export

def export_user_data(user_id):
    """Everything we hold for a user (excluding raw binary blobs and password hash)."""
    with _lock:
        conn = _connect()
        user = _row_to_dict(conn.execute("SELECT * FROM users WHERE id = ?", (user_id,)).fetchone())
        apps = [_row_to_dict(r) for r in conn.execute(
            "SELECT * FROM applications WHERE user_id = ?", (user_id,)).fetchall()]
        scans = [_row_to_dict(r) for r in conn.execute(
            "SELECT id, lang, mime, size, category, issue_date, expiry_date, status, retention_days,"
            " label_enc, description_enc, metadata_enc, created_at, updated_at, expires_at"
            " FROM scans WHERE user_id = ?",
            (user_id,)).fetchall()]
        alerts = [_row_to_dict(r) for r in conn.execute(
            "SELECT * FROM alerts WHERE user_id = ?", (user_id,)).fetchall()]
        profiles = [_row_to_dict(r) for r in conn.execute(
            "SELECT id, name, blob, size, created_at, updated_at FROM profiles WHERE user_id = ?",
            (user_id,)).fetchall()]
        convs = [_row_to_dict(r) for r in conn.execute(
            "SELECT id, title_enc, lang, pinned, created_at, updated_at FROM conversations WHERE user_id = ? ORDER BY id DESC",
            (user_id,)).fetchall()]
        msgs = [_row_to_dict(r) for r in conn.execute(
            "SELECT id, conversation_id, role, content_enc, created_at FROM messages WHERE user_id = ? ORDER BY id ASC",
            (user_id,)).fetchall()]
    if user:
        user.pop("password_hash", None)
    for a in apps:
        a["events"] = list_events(a["id"], user_id=user_id)
    return {
        "user": user,
        "applications": apps,
        "scans": scans,
        "alerts": alerts,
        "profiles_encrypted": profiles,
        "conversations": convs,
        "messages": msgs,
    }


# ---------------------------------------------------------------- profiles
# Client-encrypted autofill profiles. The server stores only an opaque
# ciphertext blob produced in the browser (AES-GCM via WebCrypto, key derived
# from the user's passphrase with PBKDF2 and never sent anywhere). The server
# cannot decrypt these rows by design.

def init_profiles_table(conn):
    conn.executescript("""
CREATE TABLE IF NOT EXISTS profiles (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    name TEXT NOT NULL DEFAULT '',
    blob TEXT NOT NULL,
    size INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_profiles_user ON profiles(user_id);
""")


def list_profiles(user_id):
    with _tx() as conn:
        cur = conn.execute(
            "SELECT id, name, size, created_at, updated_at FROM profiles "
            "WHERE user_id = ? ORDER BY updated_at DESC",
            (user_id,),
        )
        return [dict(r) for r in cur.fetchall()]


def get_profile(user_id, profile_id):
    with _tx() as conn:
        cur = conn.execute(
            "SELECT id, name, blob, size, created_at, updated_at FROM profiles "
            "WHERE id = ? AND user_id = ?",
            (profile_id, user_id),
        )
        row = cur.fetchone()
        return dict(row) if row else None


def create_profile(user_id, name, blob, size):
    ts = now_iso()
    with _tx() as conn:
        cur = conn.execute(
            "INSERT INTO profiles (user_id, name, blob, size, created_at, updated_at) "
            "VALUES (?, ?, ?, ?, ?, ?)",
            (user_id, name, blob, size, ts, ts),
        )
        return cur.lastrowid


def update_profile(user_id, profile_id, name, blob, size):
    with _tx() as conn:
        cur = conn.execute(
            "UPDATE profiles SET name = ?, blob = ?, size = ?, updated_at = ? "
            "WHERE id = ? AND user_id = ?",
            (name, blob, size, now_iso(), profile_id, user_id),
        )
        return cur.rowcount > 0


def delete_profile(user_id, profile_id):
    with _tx() as conn:
        cur = conn.execute("DELETE FROM profiles WHERE id = ? AND user_id = ?", (profile_id, user_id))
        return cur.rowcount > 0


def delete_all_profiles(user_id):
    with _tx() as conn:
        cur = conn.execute("DELETE FROM profiles WHERE user_id = ?", (user_id,))
        return cur.rowcount


# ---------------------------------------------------------------- conversations (Sarthi)

def create_conversation(user_id, title_enc, lang="en"):
    ts = now_iso()
    with _tx() as conn:
        cur = conn.execute(
            "INSERT INTO conversations (user_id, title_enc, lang, pinned, created_at, updated_at)"
            " VALUES (?,?,?,0,?,?)",
            (user_id, title_enc, lang, ts, ts),
        )
        return cur.lastrowid


def list_conversations(user_id, limit=50):
    with _lock:
        rows = _connect().execute(
            "SELECT id, title_enc, lang, pinned, created_at, updated_at"
            " FROM conversations WHERE user_id = ? ORDER BY pinned DESC, updated_at DESC, id DESC LIMIT ?",
            (user_id, max(1, min(200, int(limit)))),
        ).fetchall()
    return [_row_to_dict(r) for r in rows]


def get_conversation(user_id, conv_id):
    with _lock:
        row = _connect().execute(
            "SELECT id, user_id, title_enc, lang, pinned, created_at, updated_at"
            " FROM conversations WHERE id = ? AND user_id = ?",
            (conv_id, user_id),
        ).fetchone()
    return _row_to_dict(row)


def update_conversation(user_id, conv_id, title_enc=None, lang=None, pinned=None):
    sets = {}
    if title_enc is not None:
        sets["title_enc"] = title_enc
    if lang is not None:
        sets["lang"] = lang
    if pinned is not None:
        sets["pinned"] = 1 if pinned else 0
    if not sets:
        return False
    sets["updated_at"] = now_iso()
    cols = ", ".join(f"{k} = ?" for k in sets)
    with _tx() as conn:
        cur = conn.execute(
            f"UPDATE conversations SET {cols} WHERE id = ? AND user_id = ?",
            (*sets.values(), conv_id, user_id),
        )
        return cur.rowcount > 0


def delete_conversation(user_id, conv_id):
    with _tx() as conn:
        cur = conn.execute(
            "DELETE FROM conversations WHERE id = ? AND user_id = ?", (conv_id, user_id)
        )
        return cur.rowcount > 0


def add_message(user_id, conv_id, role, content_enc, meta_enc=None):
    ts = now_iso()
    with _tx() as conn:
        owns = conn.execute(
            "SELECT id FROM conversations WHERE id = ? AND user_id = ?", (conv_id, user_id)
        ).fetchone()
        if not owns:
            return None
        cur = conn.execute(
            "INSERT INTO messages (conversation_id, user_id, role, content_enc, meta_enc, created_at)"
            " VALUES (?,?,?,?,?,?)",
            (conv_id, user_id, role, content_enc, meta_enc, ts),
        )
        conn.execute("UPDATE conversations SET updated_at = ? WHERE id = ?", (ts, conv_id))
        return cur.lastrowid


def list_messages(user_id, conv_id, limit=200):
    with _lock:
        rows = _connect().execute(
            "SELECT id, conversation_id, role, content_enc, meta_enc, created_at"
            " FROM messages WHERE conversation_id = ? AND user_id = ? ORDER BY id ASC LIMIT ?",
            (conv_id, user_id, max(1, min(500, int(limit)))),
        ).fetchall()
    return [_row_to_dict(r) for r in rows]


# ---------------------------------------------------------------- admin AI keys & config

def create_ai_key(provider, label, masked, key_enc, created_by=None):
    ts = now_iso()
    with _tx() as conn:
        cur = conn.execute(
            "INSERT INTO ai_keys (provider, label, masked, key_enc, enabled, created_by, created_at, updated_at)"
            " VALUES (?,?,?,?,1,?,?,?)",
            (provider, label[:100], masked[:20], key_enc, created_by, ts, ts),
        )
        return cur.lastrowid


def list_ai_keys(include_blob=False):
    cols = "id, provider, label, masked, enabled, created_by, created_at, updated_at"
    if include_blob:
        cols += ", key_enc"
    with _lock:
        rows = _connect().execute(f"SELECT {cols} FROM ai_keys ORDER BY id ASC").fetchall()
    return [_row_to_dict(r) for r in rows]


def get_ai_key(key_id, include_blob=False):
    cols = "id, provider, label, masked, enabled, created_by, created_at, updated_at"
    if include_blob:
        cols += ", key_enc"
    with _lock:
        row = _connect().execute(f"SELECT {cols} FROM ai_keys WHERE id = ?", (key_id,)).fetchone()
    return _row_to_dict(row)


def update_ai_key(key_id, *, enabled=None, label=None, key_enc=None, masked=None):
    sets = {}
    if enabled is not None:
        sets["enabled"] = 1 if enabled else 0
    if label is not None:
        sets["label"] = str(label)[:100]
    if key_enc is not None:
        sets["key_enc"] = key_enc
    if masked is not None:
        sets["masked"] = str(masked)[:20]
    if not sets:
        return False
    sets["updated_at"] = now_iso()
    cols = ", ".join(f"{k} = ?" for k in sets)
    with _tx() as conn:
        cur = conn.execute(f"UPDATE ai_keys SET {cols} WHERE id = ?", (*sets.values(), key_id))
        return cur.rowcount > 0


def delete_ai_key(key_id):
    with _tx() as conn:
        cur = conn.execute("DELETE FROM ai_keys WHERE id = ?", (key_id,))
        return cur.rowcount > 0


def get_ai_config():
    with _lock:
        rows = _connect().execute("SELECT key, value FROM ai_config").fetchall()
    out = {}
    for r in rows:
        try:
            out[r["key"]] = json.loads(r["value"])
        except json.JSONDecodeError:
            out[r["key"]] = r["value"]
    return out


def set_ai_config(updates: dict):
    ts = now_iso()
    allowed = {
        "preferred_provider",
        "primary_model",
        "fallback_model",
        "openrouter_model",
        "openrouter_fallback_model",
        "timeout_seconds",
        "max_outer_retries",
    }
    with _tx() as conn:
        for k, v in updates.items():
            if k not in allowed:
                continue
            conn.execute(
                "INSERT OR REPLACE INTO ai_config (key, value, updated_at) VALUES (?,?,?)",
                (k, json.dumps(v), ts),
            )


# ---------------------------------------------------------------- audit & usage logs

def log_admin_audit(admin_user_id, admin_email, action, target="", ip=""):
    with _tx() as conn:
        conn.execute(
            "INSERT INTO admin_audit_log (admin_user_id, admin_email, action, target, ip, at)"
            " VALUES (?,?,?,?,?,?)",
            (admin_user_id, (admin_email or "").lower(), str(action)[:80], str(target)[:160], str(ip)[:64], now_iso()),
        )


def list_admin_audit(limit=100):
    with _lock:
        rows = _connect().execute(
            "SELECT id, admin_user_id, admin_email, action, target, ip, at"
            " FROM admin_audit_log ORDER BY id DESC LIMIT ?",
            (max(1, min(300, int(limit))),),
        ).fetchall()
    return [_row_to_dict(r) for r in rows]


def log_vault_audit(user_id, action, doc_id=None, ip=""):
    with _tx() as conn:
        conn.execute(
            "INSERT INTO vault_audit_log (user_id, doc_id, action, ip, at) VALUES (?,?,?,?,?)",
            (user_id, doc_id, str(action)[:60], str(ip)[:64], now_iso()),
        )


def list_vault_audit(user_id, limit=50):
    with _lock:
        rows = _connect().execute(
            "SELECT id, doc_id, action, at FROM vault_audit_log"
            " WHERE user_id = ? ORDER BY id DESC LIMIT ?",
            (user_id, max(1, min(200, int(limit)))),
        ).fetchall()
    return [_row_to_dict(r) for r in rows]


def record_usage(kind, provider="", model="", lang="", latency_ms=None, ok=True):
    """Non-PII request telemetry stored locally for Admin stats."""
    with _tx() as conn:
        conn.execute(
            "INSERT INTO usage_stats (kind, provider, model, lang, latency_ms, ok, at)"
            " VALUES (?,?,?,?,?,?,?)",
            (str(kind)[:40], str(provider)[:30], str(model)[:80], str(lang)[:12], latency_ms, 1 if ok else 0, now_iso()),
        )


def get_usage_summary():
    with _lock:
        conn = _connect()
        totals = conn.execute(
            "SELECT COUNT(*) AS total, SUM(ok) AS ok_count, AVG(latency_ms) AS avg_latency_ms FROM usage_stats"
        ).fetchone()
        by_kind = [
            _row_to_dict(r)
            for r in conn.execute(
                "SELECT kind, COUNT(*) AS count, SUM(ok) AS ok_count FROM usage_stats GROUP BY kind ORDER BY count DESC"
            ).fetchall()
        ]
        by_model = [
            _row_to_dict(r)
            for r in conn.execute(
                "SELECT provider, model, COUNT(*) AS count, SUM(ok) AS ok_count, AVG(latency_ms) AS avg_latency_ms"
                " FROM usage_stats GROUP BY provider, model ORDER BY count DESC LIMIT 12"
            ).fetchall()
        ]
    return {
        "total_requests": totals["total"] or 0,
        "ok_requests": totals["ok_count"] or 0,
        "error_requests": (totals["total"] or 0) - (totals["ok_count"] or 0),
        "avg_latency_ms": int(totals["avg_latency_ms"]) if totals["avg_latency_ms"] is not None else None,
        "by_kind": by_kind,
        "by_model": by_model,
    }
