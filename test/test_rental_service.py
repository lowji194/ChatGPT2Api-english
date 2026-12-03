import sqlite3
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from services.rental_service import RentalAccessError, RentalService


class RentalServiceTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.service = RentalService(Path(self.temp.name) / "test.sqlite3")

    def test_create_unlimited_model_renew_suspend(self):
        item, secret = self.service.create(name="Test", duration_days=1,
                                           rpm_limit=9, allowed_models=["model-a"])
        self.assertTrue(secret.startswith("sk-rent-"))
        self.assertEqual(self.service.identify(secret)["role"], "rental")
        self.assertNotIn("key_hash", self.service.get(item["id"]))
        self.assertEqual(self.service.list_keys()[0]['key'], secret); self.assertNotIn('key_hash', self.service.list_keys()[0])
        self.assertTrue(self.service.get(item["id"])["can_reveal"])
        self.assertEqual(self.service.reveal(item["id"]), secret)
        with self.assertRaises(RentalAccessError) as denied:
            self.service.consume(item["id"], "/v1/chat/completions", "model-b")
        self.assertEqual(denied.exception.code, "model_not_allowed")
        self.assertEqual(self.service.get(item["id"])["used_total"], 0)
        for _ in range(2):
            self.service.consume(item["id"], "/v1/chat/completions", "model-a")
        self.service.consume(item["id"], "/v1/chat/completions", "model-a")
        self.assertEqual(len(self.service.usage(item["id"])), 3)
        renewed = self.service.renew(item["id"], extend_days=7)
        self.assertIsNone(renewed["quota_remaining"])
        self.assertTrue(renewed["unlimited"])
        self.service.update(item["id"], enabled=False)
        with self.assertRaises(RentalAccessError) as suspended:
            self.service.identify(secret)
        self.assertEqual(suspended.exception.code, "key_disabled")
        self.service.update(item["id"], enabled=True)
        self.assertIsNotNone(self.service.identify(secret))
        self.assertTrue(self.service.delete(item["id"]))
        self.assertIsNone(self.service.identify(secret))

    def test_rotate_invalidates_old_key_and_persists_revealable_new_key(self):
        item, old_secret = self.service.create(name="Rotate")
        rotated, new_secret = self.service.rotate(item["id"])
        self.assertNotEqual(old_secret, new_secret)
        self.assertIsNone(self.service.identify(old_secret))
        self.assertEqual(self.service.identify(new_secret)["id"], item["id"])
        self.assertEqual(self.service.reveal(item["id"]), new_secret)
        self.assertTrue(rotated["can_reveal"])

    def test_expiration_and_reactivation(self):
        item, secret = self.service.create(name="Expiring", duration_days=1)
        with sqlite3.connect(self.service.path) as db:
            db.execute("UPDATE rental_keys SET expires_at=? WHERE id=?",
                       ("2020-01-01T00:00:00+00:00", item["id"]))
        with self.assertRaises(RentalAccessError) as expired:
            self.service.identify(secret)
        self.assertEqual(expired.exception.code, "key_expired")
        result = self.service.renew(item["id"], extend_days=7)
        self.assertEqual(result["status"], "active")

    def test_atomic_concurrency_and_rpm(self):
        item, _ = self.service.create(name="Concurrent", rpm_limit=100)
        def consume(_):
            try:
                self.service.consume(item["id"], "/v1/responses", "m")
                return True
            except RentalAccessError:
                return False
        with ThreadPoolExecutor(max_workers=12) as pool:
            result = list(pool.map(consume, range(40)))
        self.assertEqual(sum(result), 40)
        self.assertEqual(self.service.get(item["id"])["used_total"], 40)
        limited, _ = self.service.create(name="Rate", rpm_limit=1)
        self.service.consume(limited["id"], "/v1/responses", "m")
        with self.assertRaises(RentalAccessError) as rate:
            self.service.consume(limited["id"], "/v1/responses", "m")
        self.assertEqual(rate.exception.code, "rate_limited")
        self.assertEqual(self.service.get(limited["id"])["status"], "rate_limited")
        self.assertEqual(self.service.get(limited["id"])["used_total"], 1)


if __name__ == "__main__":
    unittest.main()
