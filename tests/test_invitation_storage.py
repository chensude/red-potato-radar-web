from contextlib import closing
from pathlib import Path
import sqlite3
import tempfile
import unittest

from radar.database import Database
from radar import invitations


class InvitationStorageTests(unittest.TestCase):
    def test_old_sqlite_invitations_are_preserved_during_additive_upgrade(self):
        with tempfile.TemporaryDirectory() as folder:
            path=Path(folder)/'legacy.db'
            with closing(sqlite3.connect(path)) as old:
                old.executescript("""CREATE TABLE invitations(id TEXT PRIMARY KEY,token_hash TEXT NOT NULL UNIQUE,
                    created_by INTEGER NOT NULL,created_at TEXT NOT NULL,expires_at TEXT NOT NULL,
                    used_by INTEGER,revoked INTEGER NOT NULL DEFAULT 0);
                    INSERT INTO invitations VALUES('legacy','old-hash',1,'created','expires',NULL,0);
                    PRAGMA user_version=11;""")
                old.commit()
            db=Database(path)
            row=db.rows("SELECT * FROM invitations WHERE id='legacy'")[0]
            self.assertEqual(row['token_hash'],'old-hash');self.assertEqual(row['token_ciphertext'],'')
            self.assertEqual(db.rows('PRAGMA user_version')[0]['user_version'],12)
            Database(path)
            self.assertEqual(db.rows('SELECT COUNT(*) n FROM invitations')[0]['n'],1)

    def test_invitation_encryption_survives_reload_and_rejects_tampering(self):
        with tempfile.TemporaryDirectory() as folder:
            data=Path(folder);code='synthetic-test-invitation'
            encrypted=invitations.seal(data,code)
            self.assertNotIn(code,encrypted);self.assertEqual(invitations.unseal(data,encrypted),code)
            with self.assertRaises(ValueError):invitations.unseal(data,encrypted[:-10]+'tampered')
