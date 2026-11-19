import hashlib
import hmac
import secrets
from datetime import timedelta
from .timeutil import stamp, now


def password_hash(password, *, minimum=10):
    if not isinstance(password, str) or len(password) < minimum or len(password) > 256:
        raise ValueError(f"密码长度应为{minimum}～256个字符")
    salt = secrets.token_hex(16)
    key = hashlib.pbkdf2_hmac("sha256", password.encode(), bytes.fromhex(salt), 600000).hex()
    return f"pbkdf2_sha256$600000${salt}${key}"


def verify(password, encoded):
    try:
        algorithm, rounds, salt, expected = encoded.split("$")
        actual = hashlib.pbkdf2_hmac("sha256", password.encode(), bytes.fromhex(salt), int(rounds)).hex()
        return hmac.compare_digest(actual, expected)
    except (ValueError, AttributeError): return False


def digest(token):
    return hashlib.sha256(token.encode()).hexdigest()


def create_session(db, uid):
    token, csrf = secrets.token_urlsafe(32), secrets.token_urlsafe(24)
    db.execute("DELETE FROM sessions WHERE expires_at<?", (stamp(),))
    db.execute("INSERT INTO sessions(token_hash,user_id,csrf,expires_at) VALUES (?,?,?,?)", (digest(token), uid, csrf, stamp(now() + timedelta(hours=12))))
    return token, csrf


def session_user(db, token):
    rows = db.rows("SELECT u.id,u.username,u.role,s.csrf FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=? AND s.expires_at>?", (digest(token), stamp()))
    return rows[0] if rows else None
