"""
Registro diario, sincronización offline idempotente, copia rápida y recetas (Prioridad 1 MVP).
"""

from __future__ import annotations

import uuid
from datetime import date, datetime, timedelta, timezone
from typing import Literal, Optional
from pydantic import BaseModel, Field

from app.core.database import InMemoryStore
from app.nutrition.calculator import compute_nutrients_from_per_100, resolve_quantity_to_grams
from app.nutrition.schemas import (
    CookingMethod,
    FoodPortion,
    NutrientBreakdown,
    SourceBadge,
)


MealCategory = Literal["desayuno", "comida", "cena", "snack"]
EntryMethod = Literal[
    "barcode",
    "photo_ai",
    "voice_ai",
    "text_ai",
    "search",
    "manual",
    "recipe",
    "copy",
]


class MealItemInput(BaseModel):
    food_name: str = Field(min_length=1, max_length=120)
    source_schema: Literal["nutrition", "off_odbl", "custom", "manual", "recipe"] = "manual"
    source_food_id: Optional[str] = None
    source_badge: SourceBadge = "comunidad"
    quantity: float = Field(gt=0)
    unit: str = "g"
    cooking_method: CookingMethod = "otro"
    selected_modifier_codes: list[str] = Field(default_factory=list)
    # Respaldo explícito cuando el usuario captura manualmente sin alimento de catálogo
    manual_kcal_per_100: Optional[float] = Field(default=None, ge=0, le=950)
    manual_protein_g: float = Field(default=0, ge=0)
    manual_carbs_g: float = Field(default=0, ge=0)
    manual_fat_g: float = Field(default=0, ge=0)
    manual_fiber_g: float = Field(default=0, ge=0)
    manual_added_sugar_g: float = Field(default=0, ge=0)
    manual_sodium_mg: float = Field(default=0, ge=0)
    ai_confidence: Optional[float] = Field(default=None, ge=0.0, le=1.0)


class MealLogCreate(BaseModel):
    client_mutation_id: str = Field(min_length=8, max_length=64)
    local_date: date
    category: MealCategory
    entry_method: EntryMethod = "manual"
    is_favorite: bool = False
    items: list[MealItemInput] = Field(min_length=1, max_length=25)


class DaySummaryResponse(BaseModel):
    local_date: date
    totals: NutrientBreakdown
    goal_kcal: int
    meals: list[dict]


def _resolve_catalog_row(
    item: MealItemInput,
    user_id: str,
    store: InMemoryStore,
) -> dict | None:
    if not item.source_food_id:
        return None
    if item.source_schema == "nutrition":
        return next((r for r in store.curated_foods if str(r["food_id"]) == item.source_food_id), None)
    if item.source_schema == "off_odbl":
        return store.off_products.get(item.source_food_id)
    if item.source_schema == "custom":
        return next(
            (r for r in store.custom_foods.get(user_id, []) if str(r["id"]) == item.source_food_id),
            None,
        )
    return None


def _resolve_item_snapshot(
    item: MealItemInput,
    user_id: str,
    store: InMemoryStore,
) -> dict:
    catalog_row = _resolve_catalog_row(item, user_id, store)
    portions = [FoodPortion(**p) for p in catalog_row.get("portions", [])] if catalog_row else []
    grams = resolve_quantity_to_grams(item.quantity, item.unit, portions)

    selected_mods = []
    for mod in store.hidden_modifiers:
        if mod["option_code"] in item.selected_modifier_codes:
            from app.nutrition.schemas import HiddenModifierOption

            selected_mods.append(
                HiddenModifierOption(
                    flag_code=mod["flag_code"],
                    option_code=mod["option_code"],
                    label_mx=mod["label_mx"],
                    default_grams=float(mod["default_grams"]),
                    nutrients=NutrientBreakdown(
                        calories_kcal=round(float(mod["kcal"])),
                        protein_g=float(mod["protein_g"]),
                        carbs_g=float(mod["carbs_g"]),
                        fat_g=float(mod["fat_g"]),
                        fiber_g=float(mod["fiber_g"]),
                        added_sugar_g=float(mod["added_sugar_g"]),
                        sodium_mg=float(mod["sodium_mg"]),
                    ),
                )
            )

    if catalog_row is not None:
        nutrients = compute_nutrients_from_per_100(
            grams=grams,
            kcal_per_100=float(catalog_row["kcal_per_100"]),
            protein_g_per_100=float(catalog_row.get("protein_g_per_100", 0)),
            carbs_g_per_100=float(catalog_row.get("carbs_g_per_100", 0)),
            fat_g_per_100=float(catalog_row.get("fat_g_per_100", 0)),
            fiber_g_per_100=float(catalog_row.get("fiber_g_per_100", 0)),
            added_sugar_g_per_100=float(catalog_row.get("added_sugar_g_per_100", 0)),
            sodium_mg_per_100=float(catalog_row.get("sodium_mg_per_100", 0)),
            cooking_method=item.cooking_method,
            cooking_factors=store.cooking_factors,
            selected_modifiers=selected_mods,
        )
        badge = catalog_row.get("source_badge", item.source_badge)
    elif item.manual_kcal_per_100 is not None:
        nutrients = compute_nutrients_from_per_100(
            grams=grams,
            kcal_per_100=item.manual_kcal_per_100,
            protein_g_per_100=item.manual_protein_g,
            carbs_g_per_100=item.manual_carbs_g,
            fat_g_per_100=item.manual_fat_g,
            fiber_g_per_100=item.manual_fiber_g,
            added_sugar_g_per_100=item.manual_added_sugar_g,
            sodium_mg_per_100=item.manual_sodium_mg,
            cooking_method=item.cooking_method,
            cooking_factors=store.cooking_factors,
            selected_modifiers=selected_mods,
        )
        badge = item.source_badge
    else:
        # Entrada manual directa por totales del platillo
        nutrients = NutrientBreakdown(
            calories_kcal=round(item.manual_protein_g * 4 + item.manual_carbs_g * 4 + item.manual_fat_g * 9),
            protein_g=round(item.manual_protein_g, 2),
            carbs_g=round(item.manual_carbs_g, 2),
            fat_g=round(item.manual_fat_g, 2),
            fiber_g=round(item.manual_fiber_g, 2),
            added_sugar_g=round(item.manual_added_sugar_g, 2),
            sodium_mg=round(item.manual_sodium_mg, 2),
        )
        badge = "comunidad"

    return {
        "id": str(uuid.uuid4()),
        "food_name": item.food_name.strip(),
        "source_schema": item.source_schema,
        "source_food_id": item.source_food_id,
        "source_badge": badge,
        "quantity": item.quantity,
        "unit": item.unit,
        "grams_resolved": grams,
        "cooking_method": item.cooking_method,
        "hidden_modifiers": [m.option_code for m in selected_mods],
        "calories_kcal": nutrients.calories_kcal,
        "protein_g": nutrients.protein_g,
        "carbs_g": nutrients.carbs_g,
        "fat_g": nutrients.fat_g,
        "fiber_g": nutrients.fiber_g,
        "added_sugar_g": nutrients.added_sugar_g,
        "sodium_mg": nutrients.sodium_mg,
        "ai_confidence": item.ai_confidence,
    }


def save_meal_log(user_id: str, payload: MealLogCreate, store: InMemoryStore) -> dict:
    user_meals = store.meal_logs.setdefault(user_id, [])
    for existing in user_meals:
        if existing["client_mutation_id"] == payload.client_mutation_id:
            return existing

    items = [_resolve_item_snapshot(i, user_id, store) for i in payload.items]
    record = {
        "id": str(uuid.uuid4()),
        "user_id": user_id,
        "client_mutation_id": payload.client_mutation_id,
        "local_date": payload.local_date,
        "category": payload.category,
        "entry_method": payload.entry_method,
        "is_favorite": payload.is_favorite,
        "logged_at": datetime.now(timezone.utc).isoformat(),
        "deleted_at": None,
        "items": items,
    }
    user_meals.append(record)
    return record


def get_day_summary(user_id: str, local_date: date, store: InMemoryStore) -> DaySummaryResponse:
    meals = [
        m
        for m in store.meal_logs.get(user_id, [])
        if m["local_date"] == local_date and m.get("deleted_at") is None
    ]
    kcal = 0
    protein = carbs = fat = fiber = sugar = sodium = 0.0
    for meal in meals:
        for item in meal["items"]:
            kcal += int(item["calories_kcal"])
            protein += float(item["protein_g"])
            carbs += float(item["carbs_g"])
            fat += float(item["fat_g"])
            fiber += float(item["fiber_g"])
            sugar += float(item["added_sugar_g"])
            sodium += float(item["sodium_mg"])

    goal_kcal = int(store.profiles.get(user_id, {}).get("daily_calorie_goal", 2000))
    return DaySummaryResponse(
        local_date=local_date,
        totals=NutrientBreakdown(
            calories_kcal=kcal,
            protein_g=round(protein, 2),
            carbs_g=round(carbs, 2),
            fat_g=round(fat, 2),
            fiber_g=round(fiber, 2),
            added_sugar_g=round(sugar, 2),
            sodium_mg=round(sodium, 2),
        ),
        goal_kcal=goal_kcal,
        meals=meals,
    )


def copy_meals_from_yesterday(
    user_id: str,
    target_date: date,
    store: InMemoryStore,
) -> list[dict]:
    yesterday = target_date - timedelta(days=1)
    source_meals = [
        m
        for m in store.meal_logs.get(user_id, [])
        if m["local_date"] == yesterday and m.get("deleted_at") is None
    ]
    copied: list[dict] = []
    for meal in source_meals:
        new_record = {
            **meal,
            "id": str(uuid.uuid4()),
            "client_mutation_id": str(uuid.uuid4()),
            "local_date": target_date,
            "entry_method": "copy",
            "logged_at": datetime.now(timezone.utc).isoformat(),
            "items": [{**item, "id": str(uuid.uuid4())} for item in meal["items"]],
        }
        store.meal_logs.setdefault(user_id, []).append(new_record)
        copied.append(new_record)
    return copied


class CustomFoodCreate(BaseModel):
    client_id: Optional[str] = None
    name: str = Field(min_length=1, max_length=120)
    barcode: Optional[str] = Field(default=None, max_length=64)
    base_unit: Literal["g", "ml"] = "g"
    default_serving_grams: float = Field(default=100.0, gt=0, le=5000)
    kcal_per_100: float = Field(ge=0, le=950)
    protein_g_per_100: float = Field(default=0, ge=0, le=100)
    carbs_g_per_100: float = Field(default=0, ge=0, le=100)
    fat_g_per_100: float = Field(default=0, ge=0, le=100)
    fiber_g_per_100: float = Field(default=0, ge=0, le=100)
    added_sugar_g_per_100: float = Field(default=0, ge=0, le=100)
    sodium_mg_per_100: float = Field(default=0, ge=0, le=40000)


class RecipeItemInput(BaseModel):
    food_name: str = Field(min_length=1, max_length=120)
    source_schema: Literal["nutrition", "off_odbl", "custom", "manual"] = "manual"
    source_food_id: Optional[str] = None
    grams: float = Field(gt=0, le=5000)
    kcal: float = Field(ge=0)
    protein_g: float = Field(default=0, ge=0)
    carbs_g: float = Field(default=0, ge=0)
    fat_g: float = Field(default=0, ge=0)
    fiber_g: float = Field(default=0, ge=0)
    added_sugar_g: float = Field(default=0, ge=0)
    sodium_mg: float = Field(default=0, ge=0)


class RecipeCreate(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    servings: float = Field(default=1.0, gt=0, le=50)
    is_favorite: bool = False
    items: list[RecipeItemInput] = Field(min_length=1, max_length=30)


def delete_meal_log(user_id: str, meal_id: str, store: InMemoryStore) -> bool:
    for meal in store.meal_logs.get(user_id, []):
        if meal["id"] == meal_id and meal.get("deleted_at") is None:
            meal["deleted_at"] = datetime.now(timezone.utc).isoformat()
            return True
    return False


def toggle_meal_favorite(
    user_id: str,
    meal_id: str,
    is_favorite: bool,
    store: InMemoryStore,
) -> dict | None:
    for meal in store.meal_logs.get(user_id, []):
        if meal["id"] == meal_id and meal.get("deleted_at") is None:
            meal["is_favorite"] = is_favorite
            return meal
    return None


def get_quick_picks(user_id: str, target_date: date, store: InMemoryStore) -> dict:
    active_meals = [
        m for m in store.meal_logs.get(user_id, []) if m.get("deleted_at") is None
    ]
    ordered = sorted(active_meals, key=lambda m: m.get("logged_at", ""), reverse=True)

    recents: list[dict] = []
    seen_names: set[str] = set()
    for meal in ordered:
        key = "|".join(i["food_name"].lower() for i in meal.get("items", []))
        if key and key not in seen_names:
            seen_names.add(key)
            recents.append(meal)
        if len(recents) >= 15:
            break

    favorites = [m for m in ordered if m.get("is_favorite")][:20]
    yesterday = target_date - timedelta(days=1)
    yesterday_meals = [m for m in active_meals if m["local_date"] == yesterday]

    return {
        "recents": recents,
        "favorites": favorites,
        "yesterday_count": len(yesterday_meals),
    }


def list_custom_foods(user_id: str, store: InMemoryStore) -> list[dict]:
    return [
        f for f in store.custom_foods.get(user_id, []) if f.get("deleted_at") is None
    ]


def create_custom_food(
    user_id: str,
    payload: CustomFoodCreate,
    store: InMemoryStore,
) -> dict:
    cid = payload.client_id or str(uuid.uuid4())
    for existing in store.custom_foods.get(user_id, []):
        if existing.get("client_id") == cid and existing.get("deleted_at") is None:
            return existing

    record = {
        "id": str(uuid.uuid4()),
        "client_id": cid,
        "name": payload.name.strip(),
        "barcode": payload.barcode.strip() if payload.barcode else None,
        "base_unit": payload.base_unit,
        "default_serving_grams": payload.default_serving_grams,
        "kcal_per_100": payload.kcal_per_100,
        "protein_g_per_100": payload.protein_g_per_100,
        "carbs_g_per_100": payload.carbs_g_per_100,
        "fat_g_per_100": payload.fat_g_per_100,
        "fiber_g_per_100": payload.fiber_g_per_100,
        "added_sugar_g_per_100": payload.added_sugar_g_per_100,
        "sodium_mg_per_100": payload.sodium_mg_per_100,
        "source_badge": "comunidad",
        "deleted_at": None,
        "updated_at": datetime.now(timezone.utc).isoformat(),
    }
    store.custom_foods.setdefault(user_id, []).append(record)
    return record


def list_recipes(user_id: str, store: InMemoryStore) -> list[dict]:
    return [r for r in store.recipes.get(user_id, []) if r.get("deleted_at") is None]


def create_recipe(user_id: str, payload: RecipeCreate, store: InMemoryStore) -> dict:
    total_kcal = round(sum(i.kcal for i in payload.items))
    total_p = round(sum(i.protein_g for i in payload.items), 2)
    total_c = round(sum(i.carbs_g for i in payload.items), 2)
    total_f = round(sum(i.fat_g for i in payload.items), 2)
    total_fiber = round(sum(i.fiber_g for i in payload.items), 2)
    total_sugar = round(sum(i.added_sugar_g for i in payload.items), 2)
    total_sodium = round(sum(i.sodium_mg for i in payload.items), 2)
    total_grams = round(sum(i.grams for i in payload.items), 2)

    record = {
        "id": str(uuid.uuid4()),
        "user_id": user_id,
        "name": payload.name.strip(),
        "servings": payload.servings,
        "is_favorite": payload.is_favorite,
        "total_grams": total_grams,
        "per_serving": {
            "calories_kcal": round(total_kcal / payload.servings),
            "protein_g": round(total_p / payload.servings, 2),
            "carbs_g": round(total_c / payload.servings, 2),
            "fat_g": round(total_f / payload.servings, 2),
            "fiber_g": round(total_fiber / payload.servings, 2),
            "added_sugar_g": round(total_sugar / payload.servings, 2),
            "sodium_mg": round(total_sodium / payload.servings, 2),
        },
        "items": [i.model_dump() for i in payload.items],
        "deleted_at": None,
        "created_at": datetime.now(timezone.utc).isoformat(),
    }
    store.recipes.setdefault(user_id, []).append(record)
    return record


def delete_recipe(user_id: str, recipe_id: str, store: InMemoryStore) -> bool:
    for recipe in store.recipes.get(user_id, []):
        if recipe["id"] == recipe_id and recipe.get("deleted_at") is None:
            recipe["deleted_at"] = datetime.now(timezone.utc).isoformat()
            return True
    return False


def recalculate_meal_items_preview(
    items: list[MealItemInput],
    user_id: str,
    store: InMemoryStore,
) -> dict:
    resolved = [_resolve_item_snapshot(i, user_id, store) for i in items]
    totals = NutrientBreakdown(
        calories_kcal=sum(int(i["calories_kcal"]) for i in resolved),
        protein_g=round(sum(float(i["protein_g"]) for i in resolved), 2),
        carbs_g=round(sum(float(i["carbs_g"]) for i in resolved), 2),
        fat_g=round(sum(float(i["fat_g"]) for i in resolved), 2),
        fiber_g=round(sum(float(i["fiber_g"]) for i in resolved), 2),
        added_sugar_g=round(sum(float(i["added_sugar_g"]) for i in resolved), 2),
        sodium_mg=round(sum(float(i["sodium_mg"]) for i in resolved), 2),
    )
    return {"items": resolved, "totals": totals.model_dump()}
