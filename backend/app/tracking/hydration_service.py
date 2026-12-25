"""
Hidratación con meta proporcional a la hora del día (Prioridad 1 — MVP).
"""

from __future__ import annotations

import uuid
from datetime import date, datetime, timezone
from zoneinfo import ZoneInfo
from pydantic import BaseModel, Field

from app.core.database import InMemoryStore


class WaterLogCreate(BaseModel):
    client_mutation_id: str = Field(min_length=8, max_length=64)
    local_date: date
    amount_ml: int = Field(gt=0, le=5000)


class HydrationSummary(BaseModel):
    local_date: date
    consumed_ml: int
    daily_goal_ml: int
    expected_by_now_ml: int
    pace_difference_ml: int
    progress_pct: int


def compute_proportional_water_target(
    daily_goal_ml: int,
    local_hour: float,
    start_hour: float = 7.0,
    end_hour: float = 22.0,
) -> int:
    """Calcula la meta esperada a esta hora del día (ventana activa 07:00–22:00)."""
    if local_hour <= start_hour:
        return 0
    if local_hour >= end_hour:
        return daily_goal_ml
    fraction = (local_hour - start_hour) / (end_hour - start_hour)
    return round(daily_goal_ml * fraction)


def log_water(user_id: str, payload: WaterLogCreate, store: InMemoryStore) -> dict:
    entries = store.water_logs.setdefault(user_id, [])
    for existing in entries:
        if existing["client_mutation_id"] == payload.client_mutation_id:
            return existing

    record = {
        "id": str(uuid.uuid4()),
        "user_id": user_id,
        "client_mutation_id": payload.client_mutation_id,
        "local_date": payload.local_date,
        "amount_ml": payload.amount_ml,
        "logged_at": datetime.now(timezone.utc).isoformat(),
        "deleted_at": None,
    }
    entries.append(record)
    return record


def get_hydration_summary(
    user_id: str,
    local_date: date,
    store: InMemoryStore,
    now_utc: datetime | None = None,
) -> HydrationSummary:
    profile = store.profiles.get(user_id, {})
    daily_goal_ml = int(profile.get("water_goal_ml", 2500))
    tz_name = profile.get("timezone", "America/Mexico_City")

    ref_utc = now_utc or datetime.now(timezone.utc)
    try:
        local_dt = ref_utc.astimezone(ZoneInfo(tz_name))
    except Exception:
        local_dt = ref_utc

    local_today = local_dt.date()
    if local_date < local_today:
        expected = daily_goal_ml
    elif local_date > local_today:
        expected = 0
    else:
        local_hour = local_dt.hour + (local_dt.minute / 60.0)
        expected = compute_proportional_water_target(daily_goal_ml, local_hour)

    consumed = sum(
        int(e["amount_ml"])
        for e in store.water_logs.get(user_id, [])
        if e["local_date"] == local_date and e.get("deleted_at") is None
    )
    pct = round((consumed / daily_goal_ml) * 100) if daily_goal_ml > 0 else 0

    return HydrationSummary(
        local_date=local_date,
        consumed_ml=consumed,
        daily_goal_ml=daily_goal_ml,
        expected_by_now_ml=expected,
        pace_difference_ml=consumed - expected,
        progress_pct=pct,
    )
