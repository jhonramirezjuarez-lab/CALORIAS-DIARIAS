"""
Contrato estricto de salida de Capa 1 (LLM multimodal ligero).

Regla dura:
`extra="forbid"` impide que el modelo devuelva calorías, macros o micronutrientes.
Cualquier cálculo nutricional se ejecuta exclusivamente en Capa 2.
"""

from __future__ import annotations

from pydantic import BaseModel, ConfigDict, Field

from app.nutrition.schemas import CookingMethod, HiddenCalorieFlag


class PerceivedItem(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: str = Field(min_length=1, max_length=120)
    estimated_grams: float = Field(gt=0, le=5000)
    cooking_method: CookingMethod = "otro"
    confidence: float = Field(ge=0.0, le=1.0)
    hidden_calorie_flags: list[HiddenCalorieFlag] = Field(default_factory=list)


class PerceptionOutput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    items: list[PerceivedItem] = Field(min_length=1, max_length=25)
    overall_confidence: float = Field(ge=0.0, le=1.0)


class PerceiveTextRequest(BaseModel):
    text: str = Field(min_length=2, max_length=600)
    hints: list[str] = Field(default_factory=list, max_length=5)
    local_date: str | None = Field(default=None, pattern=r"^\d{4}-\d{2}-\d{2}$")
