"""Unit tests for position sizing (position_size.py).

The numbers in test_review_example are the ones from the 25 Dec 2026
review: capital Rs 1,00,000, 1% risk, entry Rs 13,060, stop Rs 12,650.
"""

from position_size import compute_position_size


def test_review_example():
    res = compute_position_size(100_000, 1.0, 13_060, 12_650)
    assert res["risk_budget"] == 1000.0
    assert res["risk_per_share"] == 410.0
    assert res["qty"] == 2
    assert res["position_value"] == 26_120.0
    # Only Rs 820 is at risk (2 x 410), inside the Rs 1,000 budget.
    assert res["capital_at_risk"] == 820.0
    assert res["capital_at_risk"] <= res["risk_budget"]
    # The rest of the capital was never deployed — it is not at risk.
    assert res["cash_remaining"] == 73_880.0
    assert res["position_value"] + res["cash_remaining"] == res["capital"]
    assert res["warning"] is None


def test_capital_at_risk_never_exceeds_budget():
    # Floored qty guarantees capital_at_risk <= risk_budget.
    for entry, stop in [(100.0, 95.0), (2500.0, 2400.0), (33.3, 30.0)]:
        res = compute_position_size(50_000, 1.0, entry, stop)
        assert res["capital_at_risk"] <= res["risk_budget"]
        assert res["position_value"] + res["cash_remaining"] == res["capital"]


def test_one_share_exceeds_budget_warns_with_zero_qty():
    res = compute_position_size(10_000, 1.0, 13_060, 12_650)
    assert res["qty"] == 0
    assert res["position_value"] == 0.0
    assert res["capital_at_risk"] == 0.0
    assert res["warning"] is not None


def test_stop_at_or_above_entry_is_invalid():
    res = compute_position_size(100_000, 1.0, 12_650, 13_060)
    assert res["qty"] == 0
    assert res["warning"] is not None


if __name__ == "__main__":
    test_review_example()
    test_capital_at_risk_never_exceeds_budget()
    test_one_share_exceeds_budget_warns_with_zero_qty()
    test_stop_at_or_above_entry_is_invalid()
    print("ALL POSITION SIZE TESTS PASSED")
