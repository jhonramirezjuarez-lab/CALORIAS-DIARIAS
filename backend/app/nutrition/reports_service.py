"""Cola de reportes de errores y duplicados en el catálogo (Capa 2 — Prioridad 1)."""

from __future__ import annotations

import uuid
from datetime import datetime, timezone

from app.core.database import InMemoryStore
from app.nutrition.schemas import FoodReportCreate, FoodReportOut


def submit_food_report(
    user_id: str,
    payload: FoodReportCreate,
    store: InMemoryStore,
) -> FoodReportOut:
    report_id = str(uuid.uuid4())
    created_at = datetime.now(timezone.utc).isoformat()
    store.food_reports.append(
        {
            "id": report_id,
            "reporter_user_id": user_id,
            "target_schema": payload.target_schema,
            "target_food_id": payload.target_food_id,
            "target_barcode": payload.target_barcode,
            "reason": payload.reason,
            "notes": payload.notes,
            "suggested_values": payload.suggested_values,
            "status": "pending",
            "created_at": created_at,
        }
    )
    return FoodReportOut(
        id=report_id,
        status="pending",
        reason=payload.reason,
        created_at=created_at,
    )
