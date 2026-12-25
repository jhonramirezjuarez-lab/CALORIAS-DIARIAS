"""Prompts de Capa 1 enfocados en gastronomía mexicana/LATAM."""

from __future__ import annotations

from typing import Sequence


BASE_PERCEPTION_PROMPT = """Eres el módulo de percepción alimentaria de una app enfocada en México y LATAM.
Tu única tarea es IDENTIFICAR alimentos/platillos y ESTIMAR porciones en gramos, método de cocción y posibles calorías ocultas.

REGLAS ESTRICTAS:
1. NUNCA calcules ni incluyas calorías, proteínas, carbohidratos, grasas ni micronutrientes.
2. Usa nombres comunes en español de México (ej. "taco al pastor", "agua de horchata", "frijoles cocidos", "tortilla de maíz", "pechuga de pollo").
3. Si detectas aceite, mantequilla, salsas/aderezos, azúcar en bebidas o leche en café/licuado, incluye la bandera correspondiente en `hidden_calorie_flags`.
4. Responde únicamente con JSON válido acorde al esquema."""


def build_perception_prompt(hints: Sequence[str] = (), user_text: str | None = None) -> str:
    sections = [BASE_PERCEPTION_PROMPT]
    clean_hints = [h.strip() for h in hints if h and h.strip()]
    if clean_hints:
        joined = "\n".join(f"- {h}" for h in clean_hints[:5])
        sections.append(f"Contexto fijo del usuario (hints):\n{joined}")
    if user_text:
        sections.append(f"Descripción en español MX del usuario:\n\"{user_text.strip()}\"")
    return "\n\n".join(sections)


GEMINI_RESPONSE_SCHEMA = {
    "type": "OBJECT",
    "required": ["items", "overall_confidence"],
    "properties": {
        "items": {
            "type": "ARRAY",
            "items": {
                "type": "OBJECT",
                "required": [
                    "name",
                    "estimated_grams",
                    "cooking_method",
                    "confidence",
                    "hidden_calorie_flags",
                ],
                "properties": {
                    "name": {"type": "STRING"},
                    "estimated_grams": {"type": "NUMBER"},
                    "cooking_method": {
                        "type": "STRING",
                        "enum": ["crudo", "hervido", "plancha", "asado", "frito", "otro"],
                    },
                    "confidence": {"type": "NUMBER"},
                    "hidden_calorie_flags": {
                        "type": "ARRAY",
                        "items": {
                            "type": "STRING",
                            "enum": [
                                "aceite",
                                "mantequilla",
                                "salsa",
                                "azucar_en_bebida",
                                "tipo_de_leche",
                            ],
                        },
                    },
                },
            },
        },
        "overall_confidence": {"type": "NUMBER"},
    },
}
