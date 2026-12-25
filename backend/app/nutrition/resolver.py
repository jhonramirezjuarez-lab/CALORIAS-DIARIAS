"""
Resolución jerárquica y búsqueda en español MX (Capa 2 — 0 tokens LLM).

Jerarquía de fuentes obligatoria:
1. Capa propia comida mexicana (INCMNSZ / SMAE) -> `mx_curated`
2. USDA FoodData Central (CC0) -> `usda_fdc`
3. Open Food Facts sanitizado (esquema separado `off_odbl`) -> `off_odbl`
"""

from __future__ import annotations

import re
import unicodedata
from difflib import SequenceMatcher
from typing import Any

from app.core.config import MEDICAL_DISCLAIMER_ES
from app.core.database import InMemoryStore
from app.nutrition.calculator import (
    compute_nutrients_from_per_100,
    get_modifier_options_for_flags,
    sum_nutrients,
)
from app.nutrition.schemas import (
    EditableMealCardItem,
    EditableMealCardResponse,
    FoodCandidate,
    FoodPortion,
    NutrientBreakdown,
)
from app.perception.schemas import PerceptionOutput


# Sinónimos locales MX frecuentes para mejorar autocompletado determinista
MX_SYNONYMS: dict[str, list[str]] = {
    "jitomate": ["tomate", "tomate rojo"],
    "tomate": ["jitomate"],
    "aguacate": ["palta"],
    "palta": ["aguacate"],
    "elote": ["maiz", "mazorca"],
    "chicharo": ["guisante", "arveja"],
    "ejote": ["judia verde", "vainita"],
    "camote": ["batata", "boniato"],
    "platano": ["banana"],
    "banana": ["platano"],
    "papa": ["patata"],
    "frijol": ["frijoles", "poroto", "caraota"],
}


def normalize_mx_text(text: str) -> str:
    decomposed = unicodedata.normalize("NFD", text)
    stripped = "".join(ch for ch in decomposed if unicodedata.category(ch) != "Mn")
    return re.sub(r"\s+", " ", stripped.lower().strip())


def _expand_queries(query: str) -> list[str]:
    norm = normalize_mx_text(query)
    if not norm:
        return []
    expanded = [norm]
    for token in norm.split():
        for syn in MX_SYNONYMS.get(token, []):
            expanded.append(norm.replace(token, syn))
    return list(dict.fromkeys(expanded))


def _row_to_candidate(row: dict[str, Any], score: float) -> FoodCandidate:
    portions = [FoodPortion(**p) for p in row.get("portions", [])]
    return FoodCandidate(
        source_schema=row["source_schema"],
        food_id=str(row["food_id"]),
        source_layer=row["source_layer"],
        source_badge=row["source_badge"],
        display_name=row["display_name"],
        base_unit=row.get("base_unit", "g"),
        kcal_per_100=float(row["kcal_per_100"]),
        protein_g_per_100=float(row["protein_g_per_100"]),
        carbs_g_per_100=float(row["carbs_g_per_100"]),
        fat_g_per_100=float(row["fat_g_per_100"]),
        fiber_g_per_100=float(row.get("fiber_g_per_100", 0.0)),
        added_sugar_g_per_100=float(row.get("added_sugar_g_per_100", 0.0)),
        sodium_mg_per_100=float(row.get("sodium_mg_per_100", 0.0)),
        portions=portions,
        match_score=round(min(1.0, max(0.0, score)), 3),
    )


def search_foods_deterministic(
    query: str,
    store: InMemoryStore,
    user_id: str | None = None,
    limit: int = 15,
) -> list[FoodCandidate]:
    queries = _expand_queries(query)
    if not queries:
        return []

    layer_bonus = {
        "custom": 0.28,
        "mx_curated": 0.22,
        "usda_fdc": 0.14,
        "off_odbl": 0.05,
    }

    pool: list[dict[str, Any]] = []
    if user_id:
        for custom in store.custom_foods.get(user_id, []):
            if custom.get("deleted_at") is not None:
                continue
            pool.append(
                {
                    "source_schema": "custom",
                    "food_id": custom["id"],
                    "source_layer": "custom",
                    "source_badge": custom.get("source_badge", "comunidad"),
                    "display_name": custom["name"],
                    "synonyms": [],
                    "base_unit": custom.get("base_unit", "g"),
                    "kcal_per_100": custom["kcal_per_100"],
                    "protein_g_per_100": custom.get("protein_g_per_100", 0),
                    "carbs_g_per_100": custom.get("carbs_g_per_100", 0),
                    "fat_g_per_100": custom.get("fat_g_per_100", 0),
                    "fiber_g_per_100": custom.get("fiber_g_per_100", 0),
                    "added_sugar_g_per_100": custom.get("added_sugar_g_per_100", 0),
                    "sodium_mg_per_100": custom.get("sodium_mg_per_100", 0),
                    "portions": [],
                }
            )

    pool.extend(store.curated_foods)
    pool.extend(store.off_products.values())

    scored: list[tuple[float, FoodCandidate]] = []
    for row in pool:
        norm_name = normalize_mx_text(row["display_name"])
        norm_syns = [normalize_mx_text(s) for s in row.get("synonyms", [])]
        best_sim = 0.0

        for q in queries:
            if norm_name == q or q in norm_syns:
                best_sim = max(best_sim, 0.98)
            elif q in norm_name or any(q in s for s in norm_syns):
                best_sim = max(best_sim, 0.85)
            else:
                ratio = SequenceMatcher(None, q, norm_name).ratio()
                syn_ratio = max((SequenceMatcher(None, q, s).ratio() for s in norm_syns), default=0.0)
                best_sim = max(best_sim, ratio, syn_ratio)

        if best_sim < 0.42:
            continue

        total_score = min(1.0, best_sim * 0.78 + layer_bonus.get(row["source_layer"], 0.0))
        scored.append((total_score, _row_to_candidate(row, total_score)))

    scored.sort(key=lambda pair: pair[0], reverse=True)
    return [item for _, item in scored[:limit]]


def build_editable_card(
    perception: PerceptionOutput,
    provider_used: str,
    store: InMemoryStore,
    user_id: str | None = None,
) -> EditableMealCardResponse:
    """
    Convierte la salida estructurada de Capa 1 en una tarjeta editable determinista (Capa 2).
    """
    card_items: list[EditableMealCardItem] = []

    for p_item in perception.items:
        matches = search_foods_deterministic(
            p_item.name,
            store=store,
            user_id=user_id,
            limit=4,
        )
        primary = matches[0] if matches else None
        alternatives = matches[1:] if len(matches) > 1 else []
        modifier_options = get_modifier_options_for_flags(
            p_item.hidden_calorie_flags,
            store.hidden_modifiers,
        )

        if primary is not None:
            nutrients = compute_nutrients_from_per_100(
                grams=p_item.estimated_grams,
                kcal_per_100=primary.kcal_per_100,
                protein_g_per_100=primary.protein_g_per_100,
                carbs_g_per_100=primary.carbs_g_per_100,
                fat_g_per_100=primary.fat_g_per_100,
                fiber_g_per_100=primary.fiber_g_per_100,
                added_sugar_g_per_100=primary.added_sugar_g_per_100,
                sodium_mg_per_100=primary.sodium_mg_per_100,
                cooking_method=p_item.cooking_method,
                cooking_factors=store.cooking_factors,
            )
            requires_manual = False
        else:
            nutrients = NutrientBreakdown(
                calories_kcal=0,
                protein_g=0,
                carbs_g=0,
                fat_g=0,
                fiber_g=0,
                added_sugar_g=0,
                sodium_mg=0,
            )
            requires_manual = True

        card_items.append(
            EditableMealCardItem(
                detected_name=p_item.name,
                cooking_method=p_item.cooking_method,
                confidence=p_item.confidence,
                matched_food=primary,
                alternative_matches=alternatives,
                quantity=p_item.estimated_grams,
                unit=primary.base_unit if primary else "g",
                grams_resolved=p_item.estimated_grams,
                hidden_calorie_flags=list(p_item.hidden_calorie_flags),
                hidden_modifier_options=modifier_options,
                selected_modifier_codes=[],
                nutrients=nutrients,
                requires_manual_match=requires_manual,
            )
        )

    totals = sum_nutrients(item.nutrients for item in card_items)
    return EditableMealCardResponse(
        items=card_items,
        totals=totals,
        overall_confidence=perception.overall_confidence,
        provider_used=provider_used,  # type: ignore[arg-type]
        disclaimer=MEDICAL_DISCLAIMER_ES,
    )
