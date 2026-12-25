"""Position sizing for a single swing/averaging entry.

The three money quantities are deliberately kept apart, because confusing
them is the classic sizing mistake:

* ``position_value``  — cash actually deployed to buy the shares
  (qty x entry price). This is NOT the amount at risk.
* ``capital_at_risk`` — the most you lose if the stop-loss is hit
  (qty x (entry - stop)). This is what the risk budget limits.
* ``cash_remaining``  — capital left undeployed after the purchase
  (capital - position_value).

Example (the numbers from the earlier review): capital Rs 1,00,000,
risk 1% (= Rs 1,000 budget), entry Rs 13,060, stop Rs 12,650.
Risk per share is Rs 410, so qty = floor(1000 / 410) = 2 shares,
position value Rs 26,120, capital at risk Rs 820 (<= Rs 1,000 budget),
cash remaining Rs 73,880. The old UI showed "Remaining Capital
Rs 73,880" next to "Risk Rs 1,000" with no explanation, which read as if
Rs 73,880 of the Rs 1,00,000 were somehow at risk — it is simply the
cash that was never deployed.
"""

from __future__ import annotations

import math
from typing import Any, Dict, Optional

DEFAULT_CAPITAL = 100_000.0
DEFAULT_RISK_PCT = 1.0


def compute_position_size(
    capital: float,
    risk_pct: float,
    entry: float,
    stop: float,
) -> Dict[str, Any]:
    """Size a position so the loss at the stop stays within the risk budget.

    Returns a dict with the inputs echoed plus ``risk_budget``,
    ``risk_per_share``, ``qty`` (whole shares, floored), ``position_value``,
    ``capital_at_risk`` and ``cash_remaining``. ``qty`` is 0 when the trade
    cannot be sized inside the budget (e.g. one share already risks more
    than the budget) — the caller must not round it up.
    """
    capital_f = float(capital or 0.0)
    risk_pct_f = float(risk_pct or 0.0)
    entry_f = float(entry or 0.0)
    stop_f = float(stop or 0.0)

    risk_budget = round(max(capital_f, 0.0) * max(risk_pct_f, 0.0) / 100.0, 2)
    risk_per_share = round(entry_f - stop_f, 2)

    qty = 0
    warning: Optional[str] = None
    if risk_per_share > 0 and risk_budget > 0 and entry_f > 0:
        qty = int(math.floor(risk_budget / risk_per_share))
        if qty <= 0:
            warning = (
                "One share already risks more than the risk budget — "
                "increase capital/risk % or wait for a tighter stop."
            )
    elif risk_per_share <= 0:
        warning = "Stop must be below the entry price to size a long position."
    elif risk_budget <= 0:
        warning = "Risk budget is zero — set a capital and risk % above zero."

    position_value = round(qty * entry_f, 2)
    capital_at_risk = round(qty * risk_per_share, 2) if qty > 0 else 0.0
    cash_remaining = round(max(capital_f - position_value, 0.0), 2)

    return {
        "capital": round(capital_f, 2),
        "risk_pct": risk_pct_f,
        "risk_budget": risk_budget,
        "entry": round(entry_f, 2),
        "stop": round(stop_f, 2),
        "risk_per_share": risk_per_share,
        "qty": qty,
        "position_value": position_value,
        "capital_at_risk": capital_at_risk,
        "cash_remaining": cash_remaining,
        "warning": warning,
    }
