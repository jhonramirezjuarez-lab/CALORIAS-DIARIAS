from __future__ import annotations

import asyncio
import base64
from datetime import date
import hashlib
import hmac
import json
import time
import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError

from app.core.auth import AuthenticatedUser, get_current_user, verify_supabase_hs256_token
from app.core.config import Settings
from app.core.database import InMemoryStore, get_store, reset_in_memory_store
from app.main import app
from app.nutrition.calculator import compute_nutrients_from_per_100, get_modifier_options_for_flags
from app.nutrition.resolver import build_editable_card, search_foods_deterministic
from app.perception.llm_router import run_perception_pipeline
from app.perception.schemas import PerceptionOutput
from app.tracking.goals_service import ProfileGoalsRequest, compute_and_save_goals
from app.tracking.hydration_service import compute_proportional_water_target
from app.tracking.weight_service import WeightLogUpsert, get_weight_trend, upsert_weight


class _FakeGeminiOk:
    async def analyze(self, *, prompt, image_bytes=None, image_mime="image/jpeg"):
        out = PerceptionOutput.model_validate(
            {
                "items": [
                    {
                        "name": "tacos al pastor",
                        "estimated_grams": 150,
                        "cooking_method": "asado",
                        "confidence": 0.88,
                        "hidden_calorie_flags": ["aceite", "salsa"],
                    }
                ],
                "overall_confidence": 0.88,
            }
        )
        return out, 420, 65


class _FakeBrokenPrimary:
    async def analyze(self, *, prompt, image_bytes=None, image_mime="image/jpeg"):
        raise RuntimeError("Timeout en proveedor primario")


class _FakeOpenAIFallback:
    async def analyze(self, *, prompt, image_bytes=None, image_mime="image/jpeg"):
        out = PerceptionOutput.model_validate(
            {
                "items": [
                    {
                        "name": "agua de horchata",
                        "estimated_grams": 250,
                        "cooking_method": "otro",
                        "confidence": 0.84,
                        "hidden_calorie_flags": ["azucar_en_bebida"],
                    }
                ],
                "overall_confidence": 0.84,
            }
        )
        return out, 300, 50


@pytest.fixture(autouse=True)
def clean_store():
    reset_in_memory_store()
    app.dependency_overrides.clear()
    yield
    app.dependency_overrides.clear()


def test_capa1_rejects_nutritional_fields_from_llm():
    with pytest.raises(ValidationError):
        PerceptionOutput.model_validate(
            {
                "items": [
                    {
                        "name": "taco al pastor",
                        "estimated_grams": 75,
                        "cooking_method": "asado",
                        "confidence": 0.9,
                        "hidden_calorie_flags": [],
                        "calories": 250,
                    }
                ],
                "overall_confidence": 0.9,
            }
        )


def test_capa1_fallback_and_daily_quota_guardrail():
    store = InMemoryStore()
    settings = Settings(free_daily_ai_limit=2, ai_paid_tier_confirmed=True)
    today = date(2026, 12, 19)

    res1 = asyncio.run(
        run_perception_pipeline(
            user_id="user-1",
            plan_tier="free",
            local_date=today,
            input_type="photo",
            store=store,
            settings=settings,
            image_bytes=b"jpeg-bytes",
            primary_provider=_FakeBrokenPrimary(),
            fallback_provider=_FakeOpenAIFallback(),
        )
    )
    assert res1.provider == "openai"
    assert res1.output.items[0].name == "agua de horchata"

    res2 = asyncio.run(
        run_perception_pipeline(
            user_id="user-1",
            plan_tier="free",
            local_date=today,
            input_type="text",
            store=store,
            settings=settings,
            user_text="2 tacos al pastor",
            primary_provider=_FakeGeminiOk(),
            fallback_provider=_FakeOpenAIFallback(),
        )
    )
    assert res2.provider == "gemini"
    assert store.count_ai_usage_for_date("user-1", today) == 2

    from fastapi import HTTPException

    with pytest.raises(HTTPException) as exc_info:
        asyncio.run(
            run_perception_pipeline(
                user_id="user-1",
                plan_tier="free",
                local_date=today,
                input_type="photo",
                store=store,
                settings=settings,
                image_bytes=b"jpeg-bytes",
                primary_provider=_FakeGeminiOk(),
            )
        )
    assert exc_info.value.status_code == 429


def test_capa2_deterministic_search_synonyms_and_editable_card():
    store = InMemoryStore()
    avocado_results = search_foods_deterministic("palta", store=store)
    assert len(avocado_results) >= 1
    assert avocado_results[0].display_name == "Aguacate"
    assert avocado_results[0].source_badge == "usda"

    taco_results = search_foods_deterministic("taco al pastor", store=store)
    assert taco_results[0].source_layer == "mx_curated"
    assert taco_results[0].source_badge == "nutriologo"

    perception = PerceptionOutput.model_validate(
        {
            "items": [
                {
                    "name": "tacos al pastor",
                    "estimated_grams": 150,
                    "cooking_method": "asado",
                    "confidence": 0.9,
                    "hidden_calorie_flags": ["aceite", "salsa"],
                }
            ],
            "overall_confidence": 0.9,
        }
    )
    card = build_editable_card(perception, provider_used="gemini", store=store)
    assert card.items[0].nutrients.calories_kcal == 338
    assert any(opt.option_code == "aceite_1_cdita" for opt in card.items[0].hidden_modifier_options)
    assert "no es un dispositivo médico" in card.disclaimer.lower()

    oil_mod = [
        o for o in get_modifier_options_for_flags(["aceite"], store.hidden_modifiers) if o.option_code == "aceite_1_cdita"
    ]
    with_oil = compute_nutrients_from_per_100(
        grams=150,
        kcal_per_100=225,
        protein_g_per_100=13.5,
        carbs_g_per_100=22.0,
        fat_g_per_100=9.2,
        selected_modifiers=oil_mod,
    )
    assert with_oil.calories_kcal == 382


def test_goals_bmr_safety_floor_and_weight_moving_average():
    store = InMemoryStore()
    req = ProfileGoalsRequest(
        sex="female",
        birth_date=date(1996, 5, 10),
        height_cm=162,
        weight_kg=60,
        activity_level="sedentary",
        goal_type="lose",
        manual_calorie_goal=900,
    )
    res = compute_and_save_goals("u1", req, store, today=date(2026, 12, 19))
    assert res.clamped_to_bmr is True
    assert res.daily_calorie_goal == res.bmr_kcal
    assert res.safety_note is not None

    # Tendencia suavizada de peso 7 y 14 días
    upsert_weight("u1", WeightLogUpsert(local_date=date(2026, 12, 10), weight_kg=61.0), store)
    upsert_weight("u1", WeightLogUpsert(local_date=date(2026, 12, 15), weight_kg=60.0), store)
    upsert_weight("u1", WeightLogUpsert(local_date=date(2026, 12, 19), weight_kg=59.5), store)
    trend = get_weight_trend("u1", store)
    assert trend.latest_weight_kg == 59.5
    assert trend.latest_avg_7d == 59.75
    assert trend.latest_avg_14d == 60.17

    # Hidratación proporcional a la hora
    assert compute_proportional_water_target(2500, 7.0) == 0
    assert compute_proportional_water_target(2500, 14.5) == 1250
    assert compute_proportional_water_target(2500, 22.0) == 2500


def test_api_legal_consents_barcode_sync_and_account_deletion():
    store = get_store()
    app.dependency_overrides[get_current_user] = lambda: AuthenticatedUser(user_id="user-legal-1")
    client = TestClient(app)

    # Bloqueado sin consentimiento expreso NLFPDPPP 2025
    blocked = client.post(
        "/v1/logs/meals",
        json={
            "client_mutation_id": "mut-00000001",
            "local_date": "2026-12-19",
            "category": "comida",
            "entry_method": "manual",
            "items": [
                {
                    "food_name": "Pechuga a la plancha",
                    "source_schema": "nutrition",
                    "source_food_id": "11111111-1111-1111-1111-111111111005",
                    "quantity": 150,
                    "unit": "g",
                }
            ],
        },
    )
    assert blocked.status_code == 403

    # Otorgar consentimientos requeridos
    consent_resp = client.post(
        "/v1/compliance/consents",
        json={
            "privacy_notice": True,
            "sensitive_health_data": True,
            "ai_paid_tier": True,
            "client_meta": {"platform": "android"},
        },
    )
    assert consent_resp.status_code == 200
    assert consent_resp.json()["all_required_granted"] is True

    # Código de barras encontrado en esquema ODbL y código faltante -> salto a OCR
    bc_found = client.get("/v1/foods/barcode/7501055300075")
    assert bc_found.status_code == 200
    assert bc_found.json()["found"] is True
    assert bc_found.json()["food"]["source_schema"] == "off_odbl"

    bc_missing = client.get("/v1/foods/barcode/9999999999999")
    assert bc_missing.status_code == 200
    assert bc_missing.json()["found"] is False
    assert bc_missing.json()["fallback_action"] == "ocr"

    # Sincronización idempotente de comida
    meal_payload = {
        "client_mutation_id": "mut-00000001",
        "local_date": "2026-12-19",
        "category": "comida",
        "entry_method": "search",
        "items": [
            {
                "food_name": "Pechuga de pollo cocida sin piel",
                "source_schema": "nutrition",
                "source_food_id": "11111111-1111-1111-1111-111111111005",
                "quantity": 200,
                "unit": "g",
            }
        ],
    }
    r1 = client.post("/v1/logs/meals", json=meal_payload)
    r2 = client.post("/v1/logs/meals", json=meal_payload)
    assert r1.status_code == 201
    assert r1.json()["id"] == r2.json()["id"]

    day = client.get("/v1/logs/day", params={"local_date": "2026-12-19"})
    assert day.status_code == 200
    assert day.json()["totals"]["calories_kcal"] == 330
    assert len(day.json()["meals"]) == 1

    # URL pública /delete-account y borrado real in-app
    public_page = client.get("/delete-account")
    assert public_page.status_code == 200
    assert "NLFPDPPP 2025" in public_page.text

    deleted = client.delete("/v1/account")
    assert deleted.status_code == 200
    assert deleted.json()["deleted"] is True
    assert "user-legal-1" not in store.meal_logs
    assert "user-legal-1" not in store.consents


def test_ocr_reports_copy_yesterday_water_and_jwt_hs256():
    store = get_store()
    app.dependency_overrides[get_current_user] = lambda: AuthenticatedUser(user_id="user-mvp-2")
    client = TestClient(app)

    client.post(
        "/v1/compliance/consents",
        json={"privacy_notice": True, "sensitive_health_data": True, "ai_paid_tier": True},
    )

    # Alta por OCR y reporte de error
    ocr_resp = client.post(
        "/v1/foods/ocr",
        json={
            "name": "Yogurt Griego Sin Azúcar Marca MX",
            "barcode": "7509999000111",
            "kcal_per_100": 62,
            "protein_g_per_100": 10.0,
            "carbs_g_per_100": 3.8,
            "fat_g_per_100": 0.4,
        },
    )
    assert ocr_resp.status_code == 201
    assert ocr_resp.json()["source_badge"] == "ocr"

    report_resp = client.post(
        "/v1/foods/reports",
        json={
            "target_schema": "off_odbl",
            "target_food_id": "7501055300075",
            "target_barcode": "7501055300075",
            "reason": "wrong_calories",
            "notes": "Etiqueta actualizada dice 58 kcal/100ml",
        },
    )
    assert report_resp.status_code == 201
    assert report_resp.json()["status"] == "pending"

    # Metas Mifflin-St Jeor + piso BMR vía API
    goals_resp = client.put(
        "/v1/profile/goals",
        json={
            "sex": "male",
            "birth_date": "1994-03-15",
            "height_cm": 175,
            "weight_kg": 76,
            "activity_level": "moderate",
            "goal_type": "lose",
        },
    )
    assert goals_resp.status_code == 200
    assert goals_resp.json()["daily_calorie_goal"] >= goals_resp.json()["bmr_kcal"]

    # Copia rápida de ayer
    client.post(
        "/v1/logs/meals",
        json={
            "client_mutation_id": "mut-yesterday-1",
            "local_date": "2026-12-18",
            "category": "desayuno",
            "entry_method": "search",
            "items": [
                {
                    "food_name": "Plátano",
                    "source_schema": "nutrition",
                    "source_food_id": "11111111-1111-1111-1111-111111111008",
                    "quantity": 1,
                    "unit": "pieza",
                }
            ],
        },
    )
    copied = client.post("/v1/logs/copy-yesterday", params={"target_date": "2026-12-19"})
    assert copied.status_code == 200
    assert copied.json()["copied_count"] == 1

    # Hidratación API
    water_resp = client.post(
        "/v1/logs/water",
        json={"client_mutation_id": "water-mut-01", "local_date": "2026-12-19", "amount_ml": 500},
    )
    assert water_resp.status_code == 201
    water_summary = client.get("/v1/logs/water/summary", params={"local_date": "2026-12-19"})
    assert water_summary.status_code == 200
    assert water_summary.json()["consumed_ml"] == 500

    # Verificación HS256 de Supabase Auth
    secret = "test-super-secret-jwt-key"
    h = base64.urlsafe_b64encode(json.dumps({"alg": "HS256", "typ": "JWT"}).encode()).decode().rstrip("=")
    p = base64.urlsafe_b64encode(json.dumps({"sub": "u-jwt-1", "exp": int(time.time()) + 300}).encode()).decode().rstrip("=")
    s = base64.urlsafe_b64encode(hmac.new(secret.encode(), f"{h}.{p}".encode(), hashlib.sha256).digest()).decode().rstrip("=")
    decoded = verify_supabase_hs256_token(f"{h}.{p}.{s}", secret)
    assert decoded["sub"] == "u-jwt-1"
    assert len(store.food_reports) == 1

    # Flujo público /delete-account/request + /delete-account/confirm
    from app.compliance.deletion_service import create_public_deletion_token

    req_pub = client.post("/delete-account/request", json={"email": "user@example.com"})
    assert req_pub.status_code == 200
    assert req_pub.json()["accepted"] is True

    token = create_public_deletion_token(
        email="user@example.com",
        store=store,
        user_id_override="user-mvp-2",
    )
    conf_pub = client.post("/delete-account/confirm", json={"token": token})
    assert conf_pub.status_code == 200
    assert conf_pub.json()["deleted"] is True
    assert conf_pub.json()["channel"] == "web_public"
    assert "user-mvp-2" not in store.meal_logs
    assert "user-mvp-2" not in store.profiles


def test_recipes_favorites_quick_picks_and_dev_auth():
    reset_in_memory_store()
    client = TestClient(app)
    headers = {"Authorization": "Bearer dev:local-device-1"}

    assert client.post(
        "/v1/compliance/consents",
        headers=headers,
        json={"privacy_notice": True, "sensitive_health_data": True, "ai_paid_tier": True},
    ).status_code == 200

    boot = client.get("/v1/nutrition/bootstrap", headers=headers)
    assert boot.status_code == 200
    assert len(boot.json()["curated_foods"]) >= 10

    rec = client.post(
        "/v1/recipes",
        headers=headers,
        json={
            "name": "Bowl de pollo con arroz",
            "servings": 2,
            "is_favorite": True,
            "items": [
                {"food_name": "Pechuga de pollo", "grams": 200, "kcal": 330, "protein_g": 62},
                {"food_name": "Arroz blanco", "grams": 200, "kcal": 260, "carbs_g": 56},
            ],
        },
    )
    assert rec.status_code == 201
    assert rec.json()["per_serving"]["calories_kcal"] == 295

    meal = client.post(
        "/v1/logs/meals",
        headers=headers,
        json={
            "client_mutation_id": "fav-mut-001",
            "local_date": "2026-12-19",
            "category": "comida",
            "entry_method": "recipe",
            "is_favorite": True,
            "items": [
                {
                    "food_name": "Bowl de pollo con arroz",
                    "source_schema": "recipe",
                    "quantity": 1,
                    "unit": "plato",
                    "manual_protein_g": 31,
                    "manual_carbs_g": 28,
                    "manual_fat_g": 2,
                }
            ],
        },
    )
    assert meal.status_code == 201
    meal_id = meal.json()["id"]

    qp = client.get("/v1/logs/quick-picks", headers=headers, params={"target_date": "2026-12-19"})
    assert qp.status_code == 200
    assert len(qp.json()["favorites"]) == 1

    assert client.delete(f"/v1/logs/meals/{meal_id}", headers=headers).status_code == 200
    assert client.get("/v1/logs/day", headers=headers, params={"local_date": "2026-12-19"}).json()["meals"] == []
