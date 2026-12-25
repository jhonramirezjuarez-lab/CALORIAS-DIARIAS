"""
Progreso de peso con tendencia suavizada (promedio móvil de 7 y 14 días — Prioridad 1 MVP).
"""

from __future__ import annotations

import uuid
from datetime import date, datetime, timedelta, timezone
from pydantic import BaseModel, Field

from app.core.database import InMemoryStore


class WeightLogUpsert(BaseModel):
    local_date: date
    weight_kg: float = Field(ge=25.0, le=350.0)


class WeightTrendPoint(BaseModel):
    local_date: date
    weight_kg: float
    moving_avg_7d: float
    moving_avg_14d: float


class WeightTrendResponse(BaseModel):
    points: list[WeightTrendPoint]
    latest_weight_kg: float | None = None
    latest_avg_7d: float | None = None
    latest_avg_14d: float | None = None
    delta_14d_kg: float | None = None


def upsert_weight(user_id: str, payload: WeightLogUpsert, store: InMemoryStore) -> dict:
    user_weights = store.weight_logs.setdefault(user_id, {})
    date_key = payload.local_date.isoformat()
    record = {
        "id": user_weights.get(date_key, {}).get("id", str(uuid.uuid4())),
        "user_id": user_id,
        "local_date": payload.local_date,
        "weight_kg": round(payload.weight_kg, 2),
        "logged_at": datetime.now(timezone.utc).isoformat(),
    }
    user_weights[date_key] = record
    return record


def get_weight_trend(user_id: str, store: InMemoryStore) -> WeightTrendResponse:
    raw = list(store.weight_logs.get(user_id, {}).values())
    if not raw:
        return WeightTrendResponse(points=[])

    ordered = sorted(raw, key=lambda r: r["local_date"])
    points: list[WeightTrendPoint] = []

    for idx, row in enumerate(ordered):
        d = row["local_date"]
        window_7_start = d - timedelta(days=6)
        window_14_start = d - timedelta(days=13)

        vals_7 = [r["weight_kg"] for r in ordered[: idx + 1] if r["local_date"] >= window_7_start]
        vals_14 = [r["weight_kg"] for r in ordered[: idx + 1] if r["local_date"] >= window_14_start]

        points.append(
            WeightTrendPoint(
                local_date=d,
                weight_kg=row["weight_kg"],
                moving_avg_7d=round(sum(vals_7) / len(vals_7), 2),
                moving_avg_14d=round(sum(vals_14) / len(vals_14), 2),
            )
        )

    latest = points[-1]
    delta_14d = round(latest.moving_avg_14d - points[0].moving_avg_14d, 2) if len(points) >= 2 else 0.0
    return WeightTrendResponse(
        points=points,
        latest_weight_kg=latest.weight_kg,
        latest_avg_7d=latest.moving_avg_7d,
        latest_avg_14d=latest.moving_avg_14d,
        delta_14d_kg=delta_14d,
    )
