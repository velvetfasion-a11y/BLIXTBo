import time

from blixtbo.billing import entitlement_from_subscription, subscription_view, within_withdrawal
from blixtbo import telemetry


def test_past_due_turns_premium_off_with_its_own_status():
    ent = entitlement_from_subscription({"status": "past_due", "customer": "cus_1", "id": "sub_1"})
    assert ent["status"] == "past_due" and ent["plan"] == "free" and ent["autoApply"] is False


def test_withdrawal_window_is_14_days_from_start():
    now = time.time()
    assert within_withdrawal({"start_date": int(now - 13 * 86400)}, now)
    assert not within_withdrawal({"start_date": int(now - 15 * 86400)}, now)
    assert not within_withdrawal({}, now)


def test_view_shows_withdraw_until_only_inside_the_window():
    now = int(time.time())
    fresh = subscription_view({"status": "active", "start_date": now - 86400})
    old = subscription_view({"status": "active", "start_date": now - 20 * 86400})
    ended = subscription_view({"status": "canceled", "start_date": now - 86400})
    assert fresh["withdrawUntil"] and old["withdrawUntil"] is None and ended["withdrawUntil"] is None


def test_client_errors_are_scrubbed_and_rate_limited():
    telemetry._errors.clear()
    telemetry._per_ip.clear()
    assert telemetry.record({"message": "boom for a@b.se eyJabcdefghijk.abc.def", "path": "/hem?x=1"}, "1.2.3.4")
    sample = telemetry.recent_client_errors()["samples"][-1]
    assert "a@b.se" not in sample["message"] and "eyJ" not in sample["message"] and sample["path"] == "/hem"
    for _ in range(20):
        telemetry.record({"message": "again", "path": "/"}, "9.9.9.9")
    assert telemetry.recent_client_errors()["count"] <= 11
