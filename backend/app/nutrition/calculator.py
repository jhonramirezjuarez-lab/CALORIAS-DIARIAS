"""
Motor de cálculo determinista (Capa 2 — 0 tokens LLM, Prioridad 1 Crítico).

Regla dura del Prompt Maestro v1.0:
Ningún valor nutricional final puede provenir de un LLM. Toda conversión de porción,
método de cocción y modificador de calorías ocultas se calcula aquí de forma exacta
y reproducible sobre registros de la base de datos curada.
"""

from __future__ import annotations

from typing import Any, Iterable

from app.nutrition.schemas import (
    CookingMethod,
    FoodPortion,
    HiddenCalorieFlag,
    HiddenModifierOption,
    NutrientBreakdown,
)


def resolve_quantity_to_grams(
    quantity: float,
    unit: str,
    portions: Iterable[FoodPortion] = (),
) -> float:
    if quantity <= 0:
        raise ValueError("La cantidad debe ser mayor a 0.")

    unit_clean = unit.strip().lower()
    if unit_clean in {"g", "gr", "gramo", "gramos", "ml"}:
        return round(quantity, 2)

    for portion in portions:
        if portion.unit_name.lower() == unit_clean:
            return round(quantity * portion.grams_equivalent, 2)

    # Equivalencias estándar de respaldo en cocina mexicana
    fallback_units = {
        "cucharada": 15.0,
        "cda": 15.0,
        "cdita": 5.0,
        "cucharadita": 5.0,
        "taza": 240.0,
        "vaso": 250.0,
        "pieza": 100.0,
        "rebanada": 30.0,
        "plato": 250.0,
        "orden": 200.0,
    }
    factor = fallback_units.get(unit_clean, 100.0)
    return round(quantity * factor, 2)


def compute_nutrients_from_per_100(
    *,
    grams: float,
    kcal_per_100: float,
    protein_g_per_100: float,
    carbs_g_per_100: float,
    fat_g_per_100: float,
    fiber_g_per_100: float = 0.0,
    added_sugar_g_per_100: float = 0.0,
    sodium_mg_per_100: float = 0.0,
    cooking_method: CookingMethod = "otro",
    cooking_factors: dict[str, dict[str, Any]] | None = None,
    selected_modifiers: Iterable[HiddenModifierOption] = (),
) -> NutrientBreakdown:
    if grams <= 0:
        raise ValueError("Los gramos resueltos deben ser mayores a 0.")

    ratio = grams / 100.0
    factor_cfg = (cooking_factors or {}).get(cooking_method, {"yield_factor": 1.0, "fat_absorption_g_100g": 0.0})
    yield_factor = float(factor_cfg.get("yield_factor", 1.0))

    # Nota: solo agregamos absorción de aceite base por método de cocción 'frito' si el usuario
    # no seleccionó explícitamente un modificador de aceite en la tarjeta editable.
    selected_list = list(selected_modifiers)
    has_explicit_oil = any(m.flag_code == "aceite" for m in selected_list)
    absorbed_fat_g = 0.0
    if cooking_method == "frito" and not has_explicit_oil:
        absorbed_fat_g = round(float(factor_cfg.get("fat_absorption_g_100g", 0.0)) * ratio, 2)

    base_kcal = kcal_per_100 * ratio * yield_factor
    base_protein = protein_g_per_100 * ratio * yield_factor
    base_carbs = carbs_g_per_100 * ratio * yield_factor
    base_fat = fat_g_per_100 * ratio * yield_factor + absorbed_fat_g
    base_fiber = fiber_g_per_100 * ratio * yield_factor
    base_sugar = added_sugar_g_per_100 * ratio * yield_factor
    base_sodium = sodium_mg_per_100 * ratio * yield_factor

    extra_kcal = absorbed_fat_g * 9.0
    for mod in selected_list:
        extra_kcal += mod.nutrients.calories_kcal
        base_protein += mod.nutrients.protein_g
        base_carbs += mod.nutrients.carbs_g
        base_fat += mod.nutrients.fat_g
        base_fiber += mod.nutrients.fiber_g
        base_sugar += mod.nutrients.added_sugar_g
        base_sodium += mod.nutrients.sodium_mg

    return NutrientBreakdown(
        calories_kcal=max(0, round(base_kcal + extra_kcal)),
        protein_g=round(max(0.0, base_protein), 2),
        carbs_g=round(max(0.0, base_carbs), 2),
        fat_g=round(max(0.0, base_fat), 2),
        fiber_g=round(max(0.0, base_fiber), 2),
        added_sugar_g=round(max(0.0, base_sugar), 2),
        sodium_mg=round(max(0.0, base_sodium), 2),
    )


def sum_nutrients(items: Iterable[NutrientBreakdown]) -> NutrientBreakdown:
    kcal = 0
    protein = carbs = fat = fiber = sugar = sodium = 0.0
    for item in items:
        kcal += item.calories_kcal
        protein += item.protein_g
        carbs += item.carbs_g
        fat += item.fat_g
        fiber += item.fiber_g
        sugar += item.added_sugar_g
        sodium += item.sodium_mg
    return NutrientBreakdown(
        calories_kcal=kcal,
        protein_g=round(protein, 2),
        carbs_g=round(carbs, 2),
        fat_g=round(fat, 2),
        fiber_g=round(fiber, 2),
        added_sugar_g=round(sugar, 2),
        sodium_mg=round(sodium, 2),
    )


def get_modifier_options_for_flags(
    flags: Iterable[HiddenCalorieFlag],
    catalog: list[dict[str, Any]],
) -> list[HiddenModifierOption]:
    flag_set = set(flags)
    options: list[HiddenModifierOption] = []
    for row in catalog:
        if row["flag_code"] not in flag_set:
            continue
        options.append(
            HiddenModifierOption(
                flag_code=row["flag_code"],
                option_code=row["option_code"],
                label_mx=row["label_mx"],
                default_grams=float(row["default_grams"]),
                nutrients=NutrientBreakdown(
                    calories_kcal=round(float(row["kcal"])),
                    protein_g=float(row["protein_g"]),
                    carbs_g=float(row["carbs_g"]),
                    fat_g=float(row["fat_g"]),
                    fiber_g=float(row["fiber_g"]),
                    added_sugar_g=float(row["added_sugar_g"]),
                    sodium_mg=float(row["sodium_mg"]),
                ),
            )
        )
    return options
