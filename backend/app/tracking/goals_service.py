"""
Objetivos calóricos con Mifflin-St Jeor y piso duro de seguridad sobre el BMR (Prioridad 1 MVP).

Regla del Prompt Maestro v1.0:
- Fórmula Mifflin-St Jeor + factores de actividad.
- Piso de seguridad: nunca permitir metas crónicamente por debajo del BMR.
- Evitar lenguaje de precisión absoluta o culpabilizante.
"""

from __future__ import annotations

from datetime import date, datetime, timezone
from typing import Literal, Optional
from pydantic import BaseModel, Field

from app.core.config import MEDICAL_DISCLAIMER_ES
from app.core.database import InMemoryStore


ActivityLevel = Literal["sedentary", "light", "moderate", "active", "very_active"]
GoalType = Literal["lose", "maintain", "gain"]
BiologicalSex = Literal["female", "male"]

ACTIVITY_MULTIPLIERS: dict[ActivityLevel, float] = {
    "sedentary": 1.2,
    "light": 1.375,
    "moderate": 1.55,
    "active": 1.725,
    "very_active": 1.9,
}

GOAL_DELTAS_KCAL: dict[GoalType, int] = {
    "lose": -400,
    "maintain": 0,
    "gain": 300,
}


class ProfileGoalsRequest(BaseModel):
    sex: BiologicalSex
    birth_date: date
    height_cm: float = Field(ge=90, le=250)
    weight_kg: float = Field(ge=25, le=350)
    activity_level: ActivityLevel
    goal_type: GoalType
    manual_calorie_goal: Optional[int] = Field(default=None, ge=600, le=12000)
    protein_pct: int = Field(default=30, ge=10, le=60)
    carbs_pct: int = Field(default=40, ge=10, le=70)
    fat_pct: int = Field(default=30, ge=15, le=60)
    water_goal_ml: int = Field(default=2500, ge=500, le=8000)
    theme_preference: Literal["light", "dark", "system"] = "system"
    timezone: str = "America/Mexico_City"


class ProfileGoalsResponse(BaseModel):
    bmr_kcal: int
    tdee_kcal: int
    daily_calorie_goal: int
    clamped_to_bmr: bool
    safety_note: Optional[str] = None
    protein_target_g: int
    carbs_target_g: int
    fat_target_g: int
    fiber_target_g: int
    added_sugar_limit_g: int
    sodium_limit_mg: int
    water_goal_ml: int
    theme_preference: str
    disclaimer: str = MEDICAL_DISCLAIMER_ES


def calculate_age_years(birth_date: date, today: date | None = None) -> int:
    ref = today or date.today()
    years = ref.year - birth_date.year - ((ref.month, ref.day) < (birth_date.month, birth_date.day))
    if years < 13 or years > 110:
        raise ValueError("La edad debe estar entre 13 y 110 años.")
    return years


def calculate_bmr_mifflin_st_jeor(
    *,
    sex: BiologicalSex,
    weight_kg: float,
    height_cm: float,
    age_years: int,
) -> int:
    base = (10.0 * weight_kg) + (6.25 * height_cm) - (5.0 * age_years)
    raw = base + 5.0 if sex == "male" else base - 161.0
    return max(600, round(raw))


def compute_and_save_goals(
    user_id: str,
    payload: ProfileGoalsRequest,
    store: InMemoryStore,
    today: date | None = None,
) -> ProfileGoalsResponse:
    if payload.protein_pct + payload.carbs_pct + payload.fat_pct != 100:
        raise ValueError("Los porcentajes de proteína, carbohidratos y grasa deben sumar 100%.")

    age = calculate_age_years(payload.birth_date, today=today)
    bmr = calculate_bmr_mifflin_st_jeor(
        sex=payload.sex,
        weight_kg=payload.weight_kg,
        height_cm=payload.height_cm,
        age_years=age,
    )
    tdee = round(bmr * ACTIVITY_MULTIPLIERS[payload.activity_level])

    desired_goal = (
        payload.manual_calorie_goal
        if payload.manual_calorie_goal is not None
        else tdee + GOAL_DELTAS_KCAL[payload.goal_type]
    )

    # Piso duro de seguridad: nunca permitir metas por debajo del BMR
    clamped = desired_goal < bmr
    final_goal = max(bmr, desired_goal)
    safety_note = (
        f"Ajustamos tu meta diaria al piso de seguridad ({bmr} kcal, tu gasto basal estimado) "
        "para cuidar tu energía y salud."
        if clamped
        else None
    )

    protein_g = max(20, round((final_goal * (payload.protein_pct / 100.0)) / 4.0))
    carbs_g = max(20, round((final_goal * (payload.carbs_pct / 100.0)) / 4.0))
    fat_g = max(15, round((final_goal * (payload.fat_pct / 100.0)) / 9.0))
    fiber_g = max(20, round((final_goal / 1000.0) * 14.0))
    added_sugar_limit_g = max(15, round((final_goal * 0.10) / 4.0))
    sodium_limit_mg = 2300

    profile_record = {
        "user_id": user_id,
        "sex": payload.sex,
        "birth_date": payload.birth_date.isoformat(),
        "height_cm": payload.height_cm,
        "activity_level": payload.activity_level,
        "goal_type": payload.goal_type,
        "bmr_kcal": bmr,
        "tdee_kcal": tdee,
        "daily_calorie_goal": final_goal,
        "protein_target_g": protein_g,
        "carbs_target_g": carbs_g,
        "fat_target_g": fat_g,
        "fiber_target_g": fiber_g,
        "added_sugar_limit_g": added_sugar_limit_g,
        "sodium_limit_mg": sodium_limit_mg,
        "water_goal_ml": payload.water_goal_ml,
        "theme_preference": payload.theme_preference,
        "timezone": payload.timezone,
        "plan_tier": store.profiles.get(user_id, {}).get("plan_tier", "free"),
        "updated_at": datetime.now(timezone.utc).isoformat(),
    }
    store.profiles[user_id] = profile_record

    return ProfileGoalsResponse(
        bmr_kcal=bmr,
        tdee_kcal=tdee,
        daily_calorie_goal=final_goal,
        clamped_to_bmr=clamped,
        safety_note=safety_note,
        protein_target_g=protein_g,
        carbs_target_g=carbs_g,
        fat_target_g=fat_g,
        fiber_target_g=fiber_g,
        added_sugar_limit_g=added_sugar_limit_g,
        sodium_limit_mg=sodium_limit_mg,
        water_goal_ml=payload.water_goal_ml,
        theme_preference=payload.theme_preference,
    )
