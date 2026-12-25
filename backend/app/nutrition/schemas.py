"""Esquemas Pydantic de Capa 2 (búsqueda, cálculo, tarjeta editable y reportes)."""

from __future__ import annotations

from typing import Literal, Optional
from pydantic import BaseModel, Field


SourceBadge = Literal["usda", "nutriologo", "ocr", "comunidad"]
SourceLayer = Literal["mx_curated", "usda_fdc", "off_odbl", "custom", "manual"]
CookingMethod = Literal["crudo", "hervido", "plancha", "asado", "frito", "otro"]
HiddenCalorieFlag = Literal[
    "aceite",
    "mantequilla",
    "salsa",
    "azucar_en_bebida",
    "tipo_de_leche",
]
UnitName = Literal[
    "g",
    "ml",
    "pieza",
    "taza",
    "cucharada",
    "cdita",
    "vaso",
    "plato",
    "orden",
    "rebanada",
]


class FoodPortion(BaseModel):
    unit_name: str
    label_mx: str
    grams_equivalent: float = Field(gt=0)
    is_default: bool = False


class NutrientBreakdown(BaseModel):
    calories_kcal: int = Field(ge=0)
    protein_g: float = Field(ge=0)
    carbs_g: float = Field(ge=0)
    fat_g: float = Field(ge=0)
    fiber_g: float = Field(ge=0)
    added_sugar_g: float = Field(ge=0)
    sodium_mg: float = Field(ge=0)


class FoodCandidate(BaseModel):
    source_schema: Literal["nutrition", "off_odbl", "custom"]
    food_id: str
    source_layer: SourceLayer
    source_badge: SourceBadge
    display_name: str
    base_unit: Literal["g", "ml"] = "g"
    kcal_per_100: float = Field(ge=0)
    protein_g_per_100: float = Field(ge=0)
    carbs_g_per_100: float = Field(ge=0)
    fat_g_per_100: float = Field(ge=0)
    fiber_g_per_100: float = Field(ge=0)
    added_sugar_g_per_100: float = Field(ge=0)
    sodium_mg_per_100: float = Field(ge=0)
    portions: list[FoodPortion] = Field(default_factory=list)
    match_score: float = Field(default=1.0, ge=0.0, le=1.0)


class HiddenModifierOption(BaseModel):
    flag_code: HiddenCalorieFlag
    option_code: str
    label_mx: str
    default_grams: float = Field(ge=0)
    nutrients: NutrientBreakdown


class EditableMealCardItem(BaseModel):
    detected_name: str
    cooking_method: CookingMethod
    confidence: float = Field(ge=0.0, le=1.0)
    matched_food: Optional[FoodCandidate] = None
    alternative_matches: list[FoodCandidate] = Field(default_factory=list)
    quantity: float = Field(gt=0)
    unit: str = "g"
    grams_resolved: float = Field(gt=0)
    hidden_calorie_flags: list[HiddenCalorieFlag] = Field(default_factory=list)
    hidden_modifier_options: list[HiddenModifierOption] = Field(default_factory=list)
    selected_modifier_codes: list[str] = Field(default_factory=list)
    nutrients: NutrientBreakdown
    requires_manual_match: bool = False


class EditableMealCardResponse(BaseModel):
    items: list[EditableMealCardItem]
    totals: NutrientBreakdown
    overall_confidence: float = Field(ge=0.0, le=1.0)
    provider_used: Literal["gemini", "openai"]
    disclaimer: str
    guidance_note: str = (
        "Estimación lista para editar en 2 toques: ajusta la porción o agrega "
        "grasas/azúcares ocultos antes de guardar."
    )


class BarcodeLookupResponse(BaseModel):
    found: bool
    barcode: str
    food: Optional[FoodCandidate] = None
    fallback_action: Optional[Literal["ocr"]] = None
    message: str


class OcrFoodCreate(BaseModel):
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


class FoodReportCreate(BaseModel):
    target_schema: Literal["nutrition", "off_odbl"]
    target_food_id: str = Field(min_length=1, max_length=128)
    target_barcode: Optional[str] = Field(default=None, max_length=64)
    reason: Literal["wrong_calories", "wrong_macros", "wrong_portion", "duplicate", "other"]
    notes: Optional[str] = Field(default=None, max_length=500)
    suggested_values: dict[str, float | str] = Field(default_factory=dict)


class FoodReportOut(BaseModel):
    id: str
    status: str
    reason: str
    created_at: str
