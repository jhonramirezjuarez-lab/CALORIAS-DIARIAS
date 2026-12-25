"""
Aplicación principal FastAPI — MVP Prioridad 1 (Crítico + Cumplimiento Día 1).
"""

from __future__ import annotations

from datetime import date
from typing import Optional

from fastapi import Depends, FastAPI, File, Form, HTTPException, Query, UploadFile, status
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import HTMLResponse
from pydantic import BaseModel

from app.compliance.consent_service import (
    ConsentGrantRequest,
    ConsentStatusResponse,
    get_consent_status,
    record_consents,
    require_active_consents,
)
from app.compliance.deletion_service import (
    PUBLIC_DELETE_PAGE_HTML,
    AccountDeleteResult,
    PublicDeleteConfirm,
    PublicDeleteRequest,
    confirm_public_deletion,
    create_public_deletion_token,
    execute_account_deletion,
)
from app.core.auth import AuthenticatedUser, get_current_user
from app.core.config import MEDICAL_DISCLAIMER_ES, PRODUCT_PROMISE_ES, Settings, get_settings
from app.core.database import InMemoryStore, get_store
from app.nutrition.barcode_service import lookup_barcode, register_ocr_food
from app.nutrition.reports_service import submit_food_report
from app.nutrition.resolver import build_editable_card, search_foods_deterministic
from app.nutrition.schemas import (
    BarcodeLookupResponse,
    EditableMealCardResponse,
    FoodCandidate,
    FoodReportCreate,
    FoodReportOut,
    OcrFoodCreate,
)
from app.perception.llm_router import run_perception_pipeline
from app.perception.schemas import PerceiveTextRequest
from app.tracking.goals_service import (
    ProfileGoalsRequest,
    ProfileGoalsResponse,
    compute_and_save_goals,
)
from app.tracking.hydration_service import (
    HydrationSummary,
    WaterLogCreate,
    get_hydration_summary,
    log_water,
)
from app.tracking.logs_service import (
    CustomFoodCreate,
    DaySummaryResponse,
    MealItemInput,
    MealLogCreate,
    RecipeCreate,
    copy_meals_from_yesterday,
    create_custom_food,
    create_recipe,
    delete_meal_log,
    delete_recipe,
    get_day_summary,
    get_quick_picks,
    list_custom_foods,
    list_recipes,
    recalculate_meal_items_preview,
    save_meal_log,
    toggle_meal_favorite,
)
from app.tracking.weight_service import (
    WeightLogUpsert,
    WeightTrendResponse,
    get_weight_trend,
    upsert_weight,
)


app = FastAPI(
    title="Calorías Diarias API (México/LATAM)",
    version="0.1.0",
    description="API híbrida determinista: Capa 1 percepción ligera + Capa 2 cálculo nutricional exacto.",
)

_settings = get_settings()
app.add_middleware(
    CORSMiddleware,
    allow_origins=_settings.cors_origins,
    allow_origin_regex=(
        r"^http://(192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)\d+\.\d+(:\d+)?$"
        if _settings.app_env == "development"
        else None
    ),
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


class FavoriteToggleRequest(BaseModel):
    is_favorite: bool


class CardRecalculateRequest(BaseModel):
    items: list[MealItemInput]


@app.get("/health")
def health(settings: Settings = Depends(get_settings)) -> dict:
    return {
        "status": "ok",
        "environment": settings.app_env,
        "dev_auth_enabled": settings.app_env == "development" and settings.allow_dev_auth and not settings.supabase_url,
        "promise": PRODUCT_PROMISE_ES,
        "disclaimer": MEDICAL_DISCLAIMER_ES,
    }


# ----------------------------------------------------------------------------
# Cumplimiento Legal y Privacidad (Bloqueante Día 1)
# ----------------------------------------------------------------------------
@app.get("/v1/compliance/consents", response_model=ConsentStatusResponse)
def read_consents(
    user: AuthenticatedUser = Depends(get_current_user),
    store: InMemoryStore = Depends(get_store),
    settings: Settings = Depends(get_settings),
) -> ConsentStatusResponse:
    return get_consent_status(user.user_id, store, settings)


@app.post("/v1/compliance/consents", response_model=ConsentStatusResponse)
def save_consents(
    payload: ConsentGrantRequest,
    user: AuthenticatedUser = Depends(get_current_user),
    store: InMemoryStore = Depends(get_store),
    settings: Settings = Depends(get_settings),
) -> ConsentStatusResponse:
    return record_consents(user.user_id, payload, store, settings)


@app.delete("/v1/account", response_model=AccountDeleteResult)
async def delete_account_in_app(
    user: AuthenticatedUser = Depends(get_current_user),
    store: InMemoryStore = Depends(get_store),
    settings: Settings = Depends(get_settings),
) -> AccountDeleteResult:
    return await execute_account_deletion(
        user_id=user.user_id,
        channel="in_app",
        store=store,
        settings=settings,
    )


@app.get("/delete-account", response_class=HTMLResponse)
def public_delete_account_page() -> HTMLResponse:
    return HTMLResponse(content=PUBLIC_DELETE_PAGE_HTML)


@app.post("/delete-account/request")
def request_public_deletion(
    payload: PublicDeleteRequest,
    store: InMemoryStore = Depends(get_store),
) -> dict:
    _ = create_public_deletion_token(email=payload.email, store=store)
    return {
        "accepted": True,
        "message": (
            "Si existe una cuenta asociada a ese correo, enviamos un enlace "
            "para confirmar la eliminación permanente."
        ),
    }


@app.post("/delete-account/confirm", response_model=AccountDeleteResult)
async def confirm_public_deletion_route(
    payload: PublicDeleteConfirm,
    store: InMemoryStore = Depends(get_store),
    settings: Settings = Depends(get_settings),
) -> AccountDeleteResult:
    return await confirm_public_deletion(token=payload.token, store=store, settings=settings)


# ----------------------------------------------------------------------------
# Capa 1 (Percepción) -> Capa 2 (Tarjeta Editable Determinista)
# ----------------------------------------------------------------------------
@app.post("/v1/perceive/meal-text", response_model=EditableMealCardResponse)
async def perceive_meal_text(
    payload: PerceiveTextRequest,
    user: AuthenticatedUser = Depends(get_current_user),
    store: InMemoryStore = Depends(get_store),
    settings: Settings = Depends(get_settings),
) -> EditableMealCardResponse:
    require_active_consents(user.user_id, store, settings)
    local_day = date.fromisoformat(payload.local_date) if payload.local_date else date.today()
    plan_tier = store.profiles.get(user.user_id, {}).get("plan_tier", user.plan_tier)

    perception = await run_perception_pipeline(
        user_id=user.user_id,
        plan_tier=plan_tier,
        local_date=local_day,
        input_type="text",
        store=store,
        settings=settings,
        user_text=payload.text,
        hints=payload.hints,
    )
    return build_editable_card(
        perception.output,
        provider_used=perception.provider,
        store=store,
        user_id=user.user_id,
    )


@app.post("/v1/perceive/meal-photo", response_model=EditableMealCardResponse)
async def perceive_meal_photo(
    image: UploadFile = File(...),
    hints: Optional[str] = Form(default=None),
    local_date: Optional[str] = Form(default=None),
    user: AuthenticatedUser = Depends(get_current_user),
    store: InMemoryStore = Depends(get_store),
    settings: Settings = Depends(get_settings),
) -> EditableMealCardResponse:
    require_active_consents(user.user_id, store, settings)
    image_bytes = await image.read()
    if not image_bytes or len(image_bytes) > 2 * 1024 * 1024:
        raise HTTPException(
            status_code=status.HTTP_413_CONTENT_TOO_LARGE,
            detail="Comprime la imagen en el dispositivo (máximo 2 MB) antes de enviarla.",
        )

    local_day = date.fromisoformat(local_date) if local_date else date.today()
    plan_tier = store.profiles.get(user.user_id, {}).get("plan_tier", user.plan_tier)
    hint_list = [h.strip() for h in (hints or "").split("|") if h.strip()][:5]

    perception = await run_perception_pipeline(
        user_id=user.user_id,
        plan_tier=plan_tier,
        local_date=local_day,
        input_type="photo",
        store=store,
        settings=settings,
        image_bytes=image_bytes,
        image_mime=image.content_type or "image/jpeg",
        hints=hint_list,
    )
    return build_editable_card(
        perception.output,
        provider_used=perception.provider,
        store=store,
        user_id=user.user_id,
    )


# ----------------------------------------------------------------------------
# Capa 2 (Catálogo, Código de Barras, OCR, Cálculo y Reportes — 0 tokens LLM)
# ----------------------------------------------------------------------------
@app.get("/v1/nutrition/bootstrap")
def nutrition_bootstrap(
    _user: AuthenticatedUser = Depends(get_current_user),
    store: InMemoryStore = Depends(get_store),
) -> dict:
    """Entrega datos base deterministas para caché offline-first en Capacitor."""
    return {
        "curated_foods": store.curated_foods,
        "hidden_modifiers": store.hidden_modifiers,
        "cooking_factors": store.cooking_factors,
    }


@app.post("/v1/nutrition/calculate-card")
def calculate_card(
    payload: CardRecalculateRequest,
    user: AuthenticatedUser = Depends(get_current_user),
    store: InMemoryStore = Depends(get_store),
) -> dict:
    return recalculate_meal_items_preview(payload.items, user.user_id, store)


@app.get("/v1/foods/search", response_model=list[FoodCandidate])
def search_foods(
    q: str = Query(min_length=1, max_length=100),
    limit: int = Query(default=15, ge=1, le=30),
    user: AuthenticatedUser = Depends(get_current_user),
    store: InMemoryStore = Depends(get_store),
) -> list[FoodCandidate]:
    return search_foods_deterministic(q, store=store, user_id=user.user_id, limit=limit)


@app.get("/v1/foods/barcode/{barcode}", response_model=BarcodeLookupResponse)
def get_food_by_barcode(
    barcode: str,
    _user: AuthenticatedUser = Depends(get_current_user),
    store: InMemoryStore = Depends(get_store),
) -> BarcodeLookupResponse:
    return lookup_barcode(barcode, store)


@app.post("/v1/foods/ocr", response_model=FoodCandidate, status_code=status.HTTP_201_CREATED)
def create_ocr_food(
    payload: OcrFoodCreate,
    user: AuthenticatedUser = Depends(get_current_user),
    store: InMemoryStore = Depends(get_store),
    settings: Settings = Depends(get_settings),
) -> FoodCandidate:
    require_active_consents(user.user_id, store, settings)
    return register_ocr_food(user.user_id, payload, store)


@app.get("/v1/foods/custom")
def read_custom_foods(
    user: AuthenticatedUser = Depends(get_current_user),
    store: InMemoryStore = Depends(get_store),
) -> list[dict]:
    return list_custom_foods(user.user_id, store)


@app.post("/v1/foods/custom", status_code=status.HTTP_201_CREATED)
def add_custom_food(
    payload: CustomFoodCreate,
    user: AuthenticatedUser = Depends(get_current_user),
    store: InMemoryStore = Depends(get_store),
    settings: Settings = Depends(get_settings),
) -> dict:
    require_active_consents(user.user_id, store, settings)
    return create_custom_food(user.user_id, payload, store)


@app.post("/v1/foods/reports", response_model=FoodReportOut, status_code=status.HTTP_201_CREATED)
def create_food_report(
    payload: FoodReportCreate,
    user: AuthenticatedUser = Depends(get_current_user),
    store: InMemoryStore = Depends(get_store),
) -> FoodReportOut:
    return submit_food_report(user.user_id, payload, store)


# ----------------------------------------------------------------------------
# Seguimiento Básico, Recetas, Metas (BMR Floor), Hidratación y Peso
# ----------------------------------------------------------------------------
@app.get("/v1/profile/goals")
def read_profile_goals(
    user: AuthenticatedUser = Depends(get_current_user),
    store: InMemoryStore = Depends(get_store),
) -> dict:
    profile = store.profiles.get(user.user_id)
    if not profile:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Perfil aún no configurado.")
    return profile


@app.put("/v1/profile/goals", response_model=ProfileGoalsResponse)
def update_profile_goals(
    payload: ProfileGoalsRequest,
    user: AuthenticatedUser = Depends(get_current_user),
    store: InMemoryStore = Depends(get_store),
    settings: Settings = Depends(get_settings),
) -> ProfileGoalsResponse:
    require_active_consents(user.user_id, store, settings)
    try:
        return compute_and_save_goals(user.user_id, payload, store)
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail=str(exc)) from exc


@app.post("/v1/logs/meals", status_code=status.HTTP_201_CREATED)
def create_meal_log(
    payload: MealLogCreate,
    user: AuthenticatedUser = Depends(get_current_user),
    store: InMemoryStore = Depends(get_store),
    settings: Settings = Depends(get_settings),
) -> dict:
    require_active_consents(user.user_id, store, settings)
    return save_meal_log(user.user_id, payload, store)


@app.delete("/v1/logs/meals/{meal_id}")
def remove_meal_log(
    meal_id: str,
    user: AuthenticatedUser = Depends(get_current_user),
    store: InMemoryStore = Depends(get_store),
    settings: Settings = Depends(get_settings),
) -> dict:
    require_active_consents(user.user_id, store, settings)
    if not delete_meal_log(user.user_id, meal_id, store):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Registro no encontrado.")
    return {"deleted": True, "id": meal_id}


@app.patch("/v1/logs/meals/{meal_id}/favorite")
def set_meal_favorite(
    meal_id: str,
    payload: FavoriteToggleRequest,
    user: AuthenticatedUser = Depends(get_current_user),
    store: InMemoryStore = Depends(get_store),
    settings: Settings = Depends(get_settings),
) -> dict:
    require_active_consents(user.user_id, store, settings)
    meal = toggle_meal_favorite(user.user_id, meal_id, payload.is_favorite, store)
    if not meal:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Registro no encontrado.")
    return meal


@app.get("/v1/logs/day", response_model=DaySummaryResponse)
def read_day_summary(
    local_date: date,
    user: AuthenticatedUser = Depends(get_current_user),
    store: InMemoryStore = Depends(get_store),
    settings: Settings = Depends(get_settings),
) -> DaySummaryResponse:
    require_active_consents(user.user_id, store, settings)
    return get_day_summary(user.user_id, local_date, store)


@app.get("/v1/logs/quick-picks")
def read_quick_picks(
    target_date: date,
    user: AuthenticatedUser = Depends(get_current_user),
    store: InMemoryStore = Depends(get_store),
    settings: Settings = Depends(get_settings),
) -> dict:
    require_active_consents(user.user_id, store, settings)
    return get_quick_picks(user.user_id, target_date, store)


@app.post("/v1/logs/copy-yesterday")
def copy_yesterday(
    target_date: date,
    user: AuthenticatedUser = Depends(get_current_user),
    store: InMemoryStore = Depends(get_store),
    settings: Settings = Depends(get_settings),
) -> dict:
    require_active_consents(user.user_id, store, settings)
    copied = copy_meals_from_yesterday(user.user_id, target_date, store)
    return {"copied_count": len(copied), "meals": copied}


@app.get("/v1/recipes")
def read_recipes(
    user: AuthenticatedUser = Depends(get_current_user),
    store: InMemoryStore = Depends(get_store),
) -> list[dict]:
    return list_recipes(user.user_id, store)


@app.post("/v1/recipes", status_code=status.HTTP_201_CREATED)
def add_recipe(
    payload: RecipeCreate,
    user: AuthenticatedUser = Depends(get_current_user),
    store: InMemoryStore = Depends(get_store),
    settings: Settings = Depends(get_settings),
) -> dict:
    require_active_consents(user.user_id, store, settings)
    return create_recipe(user.user_id, payload, store)


@app.delete("/v1/recipes/{recipe_id}")
def remove_recipe(
    recipe_id: str,
    user: AuthenticatedUser = Depends(get_current_user),
    store: InMemoryStore = Depends(get_store),
) -> dict:
    if not delete_recipe(user.user_id, recipe_id, store):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Receta no encontrada.")
    return {"deleted": True, "id": recipe_id}


@app.post("/v1/logs/water", status_code=status.HTTP_201_CREATED)
def create_water_log(
    payload: WaterLogCreate,
    user: AuthenticatedUser = Depends(get_current_user),
    store: InMemoryStore = Depends(get_store),
    settings: Settings = Depends(get_settings),
) -> dict:
    require_active_consents(user.user_id, store, settings)
    return log_water(user.user_id, payload, store)


@app.get("/v1/logs/water/summary", response_model=HydrationSummary)
def read_water_summary(
    local_date: date,
    user: AuthenticatedUser = Depends(get_current_user),
    store: InMemoryStore = Depends(get_store),
    settings: Settings = Depends(get_settings),
) -> HydrationSummary:
    require_active_consents(user.user_id, store, settings)
    return get_hydration_summary(user.user_id, local_date, store)


@app.put("/v1/progress/weight")
def record_weight(
    payload: WeightLogUpsert,
    user: AuthenticatedUser = Depends(get_current_user),
    store: InMemoryStore = Depends(get_store),
    settings: Settings = Depends(get_settings),
) -> dict:
    require_active_consents(user.user_id, store, settings)
    return upsert_weight(user.user_id, payload, store)


@app.get("/v1/progress/weight", response_model=WeightTrendResponse)
def read_weight_trend(
    user: AuthenticatedUser = Depends(get_current_user),
    store: InMemoryStore = Depends(get_store),
    settings: Settings = Depends(get_settings),
) -> WeightTrendResponse:
    require_active_consents(user.user_id, store, settings)
    return get_weight_trend(user.user_id, store)
