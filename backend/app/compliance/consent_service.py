"""
Consentimiento expreso bajo NLFPDPPP 2025 (autoridad SABG) — Bloqueante Día 1.
"""

from __future__ import annotations

import uuid
from datetime import datetime, timezone
from typing import Literal
from fastapi import HTTPException, status
from pydantic import BaseModel, Field

from app.core.config import MEDICAL_DISCLAIMER_ES, Settings
from app.core.database import InMemoryStore


ConsentType = Literal["privacy_notice", "sensitive_health_data", "ai_paid_tier"]
REQUIRED_CONSENTS: tuple[ConsentType, ...] = (
    "privacy_notice",
    "sensitive_health_data",
    "ai_paid_tier",
)


class ConsentGrantRequest(BaseModel):
    privacy_notice: bool
    sensitive_health_data: bool
    ai_paid_tier: bool
    client_meta: dict[str, str] = Field(default_factory=dict)


class ConsentStatusResponse(BaseModel):
    policy_version: str
    all_required_granted: bool
    consents: dict[str, bool]
    disclaimer: str = MEDICAL_DISCLAIMER_ES


def record_consents(
    user_id: str,
    payload: ConsentGrantRequest,
    store: InMemoryStore,
    settings: Settings,
) -> ConsentStatusResponse:
    now = datetime.now(timezone.utc)
    ledger = store.consents.setdefault(user_id, [])

    mapping: dict[ConsentType, bool] = {
        "privacy_notice": payload.privacy_notice,
        "sensitive_health_data": payload.sensitive_health_data,
        "ai_paid_tier": payload.ai_paid_tier,
    }
    for consent_type, granted in mapping.items():
        ledger.append(
            {
                "id": str(uuid.uuid4()),
                "user_id": user_id,
                "consent_type": consent_type,
                "policy_version": settings.current_privacy_policy_version,
                "granted": granted,
                "granted_at": now.isoformat(),
                "revoked_at": None if granted else now.isoformat(),
                "client_meta": payload.client_meta,
            }
        )

    return get_consent_status(user_id, store, settings)


def get_consent_status(
    user_id: str,
    store: InMemoryStore,
    settings: Settings,
) -> ConsentStatusResponse:
    ledger = store.consents.get(user_id, [])
    latest: dict[str, bool] = {c: False for c in REQUIRED_CONSENTS}

    for entry in ledger:
        if entry["policy_version"] != settings.current_privacy_policy_version:
            continue
        latest[entry["consent_type"]] = bool(entry["granted"]) and entry.get("revoked_at") is None

    return ConsentStatusResponse(
        policy_version=settings.current_privacy_policy_version,
        all_required_granted=all(latest.values()),
        consents=latest,
    )


def require_active_consents(
    user_id: str,
    store: InMemoryStore,
    settings: Settings,
) -> None:
    status_obj = get_consent_status(user_id, store, settings)
    if not status_obj.all_required_granted:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=(
                "Se requiere tu consentimiento expreso (NLFPDPPP 2025) para tratar datos "
                "sensibles de salud/nutrición antes de usar esta función."
            ),
        )
