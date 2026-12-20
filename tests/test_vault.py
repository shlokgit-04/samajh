"""Tests for the client-encrypted profile vault endpoints."""
import os

import pytest

from app import store
from app.main import app


from fastapi.testclient import TestClient  # noqa: E402


def owner_headers(user_id):
    """The client's expected owner is an expectation, never authentication."""
    return {"X-Samajh-Expected-User": str(user_id)}


def current_user_id(client):
    return client.get("/api/auth/me").json()["id"]


@pytest.fixture()
def user_client():
    """A fresh registered user session with its own cookie jar."""
    from app import security
    security.rate_limiter._hits.clear()
    store.reset_for_tests()
    with TestClient(app) as c:
        email = f"vault{os.urandom(4).hex()}@example.com"
        res = c.post("/api/auth/register", json={
            "email": email, "password": "strongpassword1",
            "name": "Vault User", "consent": True,
        })
        assert res.status_code == 200, res.text
        yield c
    store.reset_for_tests()


def test_profile_roundtrip_client_blob(user_client):
    uid = current_user_id(user_client)
    headers = owner_headers(uid)
    blob = "saltb64:cipherb64"  # opaque client ciphertext
    r = user_client.post(
        "/api/vault/profiles", headers=headers,
        json={"name": "Main profile", "blob": blob},
    )
    assert r.status_code == 200, r.text
    pid = r.json()["id"]
    assert r.json()["encrypted"] is True
    assert r.json()["owner_id"] == uid

    got = user_client.get(f"/api/vault/profiles/{pid}", headers=headers)
    assert got.status_code == 200
    assert got.json()["blob"] == blob  # server stores and returns it verbatim
    assert got.json()["owner_id"] == uid

    lst = user_client.get("/api/vault/profiles", headers=headers)
    assert lst.status_code == 200 and lst.json()["profiles"][0]["id"] == pid
    assert lst.json()["owner_id"] == uid

    up = user_client.put(
        f"/api/vault/profiles/{pid}", headers=headers,
        json={"name": "Renamed", "blob": blob + "2"},
    )
    assert up.status_code == 200
    assert up.json()["owner_id"] == uid

    dl = user_client.delete(f"/api/vault/profiles/{pid}", headers=headers)
    assert dl.status_code == 200
    assert user_client.get(f"/api/vault/profiles/{pid}", headers=headers).status_code == 404


def test_profile_requires_auth_and_limits(user_client):
    from app import security
    security.rate_limiter._hits.clear()
    uid = current_user_id(user_client)
    headers = owner_headers(uid)
    fresh = TestClient(app)
    assert fresh.get("/api/vault/profiles").status_code == 401

    # The expected owner identifier is required, but never substitutes for auth.
    assert user_client.get("/api/vault/profiles").status_code == 400
    assert user_client.get(
        "/api/vault/profiles", headers=owner_headers(uid + 1)
    ).status_code == 403
    for i in range(20):
        assert user_client.post("/api/vault/profiles", headers=headers, json={
            "name": f"p{i}", "blob": "x" * 16}).status_code == 200
    assert user_client.post("/api/vault/profiles", headers=headers, json={
        "name": "over", "blob": "x" * 16}).status_code == 409


def test_other_users_cannot_read_profiles():
    from app import security
    security.rate_limiter._hits.clear()  # the suite shares one in-memory limiter
    store.reset_for_tests()
    with TestClient(app) as a:
        email_a = f"one{os.urandom(3).hex()}@example.com"
        assert a.post("/api/auth/register", json={
            "email": email_a, "password": "strongpassword1", "name": "One", "consent": True}).status_code == 200
        id_a = current_user_id(a)
        pid = a.post(
            "/api/vault/profiles", headers=owner_headers(id_a),
            json={"name": "a", "blob": "abc12345"},
        ).json()["id"]

        store.reset_for_tests()
        with TestClient(app) as b:
            assert b.post("/api/auth/register", json={
                "email": f"two{os.urandom(3).hex()}@example.com", "password": "strongpassword1",
                "name": "Two", "consent": True}).status_code == 200
            id_b = current_user_id(b)
            # B cannot read A's profile using B's own valid expected owner...
            assert b.get(
                f"/api/vault/profiles/{pid}", headers=owner_headers(id_b)
            ).status_code == 404
            # ...and claiming to expect A is rejected because the session is B.
            assert b.get(
                f"/api/vault/profiles/{pid}", headers=owner_headers(id_a)
            ).status_code == 403
            assert b.get(
                "/api/vault/profiles", headers=owner_headers(id_a)
            ).status_code == 403


def test_vault_expected_owner_accepts_matching_query_and_header(user_client):
    uid = current_user_id(user_client)
    # Header only.
    assert user_client.get(
        "/api/vault/profiles", headers=owner_headers(uid)
    ).status_code == 200
    # Query only.
    assert user_client.get(
        "/api/vault/profiles", params={"expected_user_id": uid}
    ).status_code == 200
    # Both supplied and agreeing with each other and the session.
    both = user_client.get(
        "/api/vault/profiles",
        params={"expected_user_id": uid},
        headers=owner_headers(uid),
    )
    assert both.status_code == 200, both.text
    assert both.json()["owner_id"] == uid
    # Missing both is still rejected for an authenticated session.
    assert user_client.get("/api/vault/profiles").status_code == 400


def test_vault_expected_owner_rejects_conflicts_and_malformed_before_db(user_client):
    uid = current_user_id(user_client)
    conflicts = [
        # Both valid but disagree; one matches the authenticated session.
        (str(uid), str(uid + 1)),
        # Both valid but disagree; neither matches the authenticated session.
        (str(uid + 1), str(uid + 2)),
        # Malformed query plus a valid header.
        ("abc", str(uid)),
        # Valid query plus a malformed header.
        (str(uid), "12x"),
        # Zero/negative values are malformed owner expectations.
        ("0", str(uid)),
        (str(uid), "-1"),
    ]
    for query, header in conflicts:
        calls = []
        mp = pytest.MonkeyPatch()
        try:
            def _record(name):
                def fn(*args, **kwargs):
                    calls.append(name)
                    raise AssertionError(f"database access {name} must not run")
                return fn

            for name in [
                "get_user", "list_profiles", "get_profile", "create_profile",
                "update_profile", "delete_profile", "delete_all_profiles",
            ]:
                mp.setattr(store, name, _record(name))
            res = user_client.get(
                "/api/vault/profiles",
                params={"expected_user_id": query},
                headers={"X-Samajh-Expected-User": header},
            )
            assert res.status_code == 400, (query, header, res.status_code, res.text)
            assert calls == [], (query, header, calls)
        finally:
            mp.undo()


def test_vault_expected_owner_rejects_mismatched_session(user_client):
    uid = current_user_id(user_client)
    # A syntactically valid shared expectation that names another account is
    # still compared against the signed session and rejected.
    assert user_client.get(
        "/api/vault/profiles",
        params={"expected_user_id": uid + 1},
        headers=owner_headers(uid + 1),
    ).status_code == 403


def test_vault_delete_and_wipe_reject_wrong_expected_owner(user_client):
    uid = current_user_id(user_client)
    headers = owner_headers(uid)
    pid = user_client.post(
        "/api/vault/profiles", headers=headers,
        json={"name": "Main profile", "blob": "opaque-ciphertext-123"},
    ).json()["id"]

    wrong = owner_headers(uid + 1)
    deleted_one = user_client.delete(f"/api/vault/profiles/{pid}", headers=wrong)
    assert deleted_one.status_code == 403
    assert user_client.get(f"/api/vault/profiles/{pid}", headers=headers).status_code == 200

    wiped = user_client.delete("/api/vault/profiles", headers=wrong)
    assert wiped.status_code == 403
    still_there = user_client.get(f"/api/vault/profiles/{pid}", headers=headers)
    assert still_there.status_code == 200
    assert still_there.json()["blob"] == "opaque-ciphertext-123"

    # Also reject a conflicting query/header on delete before touching rows.
    conflict = user_client.delete(
        f"/api/vault/profiles/{pid}",
        params={"expected_user_id": uid},
        headers=wrong,
    )
    assert conflict.status_code == 400
    assert user_client.get(f"/api/vault/profiles/{pid}", headers=headers).status_code == 200


def test_vault_expected_owner_blocks_cross_account_writes_after_session_switch():
    """A stale client's vendor preflight cannot write into the new session's vault."""
    from app import security
    security.rate_limiter._hits.clear()
    store.reset_for_tests()
    original_blob = "A-ciphertext-123456"
    with TestClient(app) as c:
        res_a = c.post("/api/auth/register", json={
            "email": f"vault-a-{os.urandom(4).hex()}@example.com",
            "password": "strongpassword1", "name": "A", "consent": True,
        })
        assert res_a.status_code == 200, res_a.text
        id_a = res_a.json()["user"]["id"]
        pid_a = c.post(
            "/api/vault/profiles", headers=owner_headers(id_a),
            json={"name": "Main profile", "blob": original_blob},
        ).json()["id"]

        # Session cookie now belongs to B while the stale tab still expects A.
        c.post("/api/auth/logout")
        res_b = c.post("/api/auth/register", json={
            "email": f"vault-b-{os.urandom(4).hex()}@example.com",
            "password": "strongpassword1", "name": "B", "consent": True,
        })
        assert res_b.status_code == 200, res_b.text
        id_b = res_b.json()["user"]["id"]
        assert id_a != id_b

        # POST using A's expected owner must not create a B-owned profile.
        post = c.post(
            "/api/vault/profiles", headers=owner_headers(id_a),
            json={"name": "Injected", "blob": "B-new-ciphertext-999"},
        )
        assert post.status_code == 403

        # PUT using A's expected owner must not update anything.
        put_wrong_owner = c.put(
            f"/api/vault/profiles/{pid_a}", headers=owner_headers(id_a),
            json={"name": "Hijacked", "blob": "B-modified-ciphertext"},
        )
        assert put_wrong_owner.status_code == 403

        # Even with B's own valid expected owner, A's profile id is not writable.
        put_other_row = c.put(
            f"/api/vault/profiles/{pid_a}", headers=owner_headers(id_b),
            json={"name": "Hijacked", "blob": "B-modified-ciphertext"},
        )
        assert put_other_row.status_code == 404

        # GET list under B's session with A's expectation is rejected too.
        assert c.get(
            "/api/vault/profiles", headers=owner_headers(id_a)
        ).status_code == 403

        # B has no profiles and A's row is untouched.
        listing_b = c.get("/api/vault/profiles", headers=owner_headers(id_b))
        assert listing_b.status_code == 200
        assert listing_b.json()["profiles"] == []

        c.post("/api/auth/logout")
        assert c.post("/api/auth/login", json={
            "email": res_a.json()["user"]["email"], "password": "strongpassword1",
        }).status_code == 200
        got = c.get(f"/api/vault/profiles/{pid_a}", headers=owner_headers(id_a))
        assert got.status_code == 200
        assert got.json()["blob"] == original_blob


def test_owner_scoped_vault_operations_work_independently_for_a_and_b():
    from app import security
    security.rate_limiter._hits.clear()
    store.reset_for_tests()
    with TestClient(app) as a, TestClient(app) as b:
        ra = a.post("/api/auth/register", json={
            "email": f"indep-a-{os.urandom(4).hex()}@example.com",
            "password": "strongpassword1", "name": "Ind A", "consent": True,
        })
        rb = b.post("/api/auth/register", json={
            "email": f"indep-b-{os.urandom(4).hex()}@example.com",
            "password": "strongpassword1", "name": "Ind B", "consent": True,
        })
        id_a = ra.json()["user"]["id"]
        id_b = rb.json()["user"]["id"]
        ha, hb = owner_headers(id_a), owner_headers(id_b)

        pid_a = a.post("/api/vault/profiles", headers=ha, json={
            "name": "Main profile", "blob": "A-ciphertext-1",
        }).json()["id"]
        pid_b = b.post("/api/vault/profiles", headers=hb, json={
            "name": "Main profile", "blob": "B-ciphertext-1",
        }).json()["id"]
        assert pid_a != pid_b

        assert a.get(f"/api/vault/profiles/{pid_a}", headers=ha).json()["blob"] == "A-ciphertext-1"
        assert b.get(f"/api/vault/profiles/{pid_b}", headers=hb).json()["blob"] == "B-ciphertext-1"
        assert a.get("/api/vault/profiles", headers=ha).json()["profiles"][0]["id"] == pid_a
        assert b.get("/api/vault/profiles", headers=hb).json()["profiles"][0]["id"] == pid_b

        assert a.put(f"/api/vault/profiles/{pid_a}", headers=ha, json={
            "name": "Main profile", "blob": "A-ciphertext-2",
        }).status_code == 200
        assert a.get(f"/api/vault/profiles/{pid_a}", headers=ha).json()["blob"] == "A-ciphertext-2"
        assert b.get(f"/api/vault/profiles/{pid_b}", headers=hb).json()["blob"] == "B-ciphertext-1"


def test_autofill_templates_served():
    fresh = TestClient(app)
    r = fresh.get("/api/autofill/templates")
    assert r.status_code == 200
    data = r.json()
    assert data["count"] >= 5
    for tpl in data["templates"]:
        assert tpl["fields"] and all(f.get("label") for f in tpl["fields"])
