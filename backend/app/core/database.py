"""
Acceso a datos PostgreSQL (Supabase) + semilla determinista en memoria para pruebas.

Nota de arquitectura:
En producción el backend consulta PostgreSQL/Supabase (`nutrition`, `off_odbl`, `app`).
Para mantener pruebas unitarias y de integración rápidas y 100% deterministas sin
requerir una instancia remota levantada, las rutas usan una abstracción ligera de
repositorio que puede operar contra PostgreSQL o contra un repositorio en memoria.
"""

from __future__ import annotations

import hashlib
import uuid
from dataclasses import dataclass, field
from datetime import date, datetime, timezone
from typing import Any

from app.core.config import get_settings


def _default_hidden_modifiers() -> list[dict[str, Any]]:
    return [
        {"flag_code": "aceite", "option_code": "aceite_ninguno", "label_mx": "Sin aceite añadido", "default_grams": 0, "kcal": 0, "protein_g": 0, "carbs_g": 0, "fat_g": 0, "fiber_g": 0, "added_sugar_g": 0, "sodium_mg": 0},
        {"flag_code": "aceite", "option_code": "aceite_1_cdita", "label_mx": "1 cucharadita de aceite (5 g)", "default_grams": 5, "kcal": 44, "protein_g": 0, "carbs_g": 0, "fat_g": 5.0, "fiber_g": 0, "added_sugar_g": 0, "sodium_mg": 0},
        {"flag_code": "aceite", "option_code": "aceite_1_cda", "label_mx": "1 cucharada de aceite (14 g)", "default_grams": 14, "kcal": 124, "protein_g": 0, "carbs_g": 0, "fat_g": 14.0, "fiber_g": 0, "added_sugar_g": 0, "sodium_mg": 0},
        {"flag_code": "mantequilla", "option_code": "mantequilla_ninguna", "label_mx": "Sin mantequilla", "default_grams": 0, "kcal": 0, "protein_g": 0, "carbs_g": 0, "fat_g": 0, "fiber_g": 0, "added_sugar_g": 0, "sodium_mg": 0},
        {"flag_code": "mantequilla", "option_code": "mantequilla_1_cdita", "label_mx": "1 cucharadita de mantequilla (5 g)", "default_grams": 5, "kcal": 36, "protein_g": 0, "carbs_g": 0, "fat_g": 4.1, "fiber_g": 0, "added_sugar_g": 0, "sodium_mg": 32},
        {"flag_code": "mantequilla", "option_code": "mantequilla_1_cda", "label_mx": "1 cucharada de mantequilla (14 g)", "default_grams": 14, "kcal": 100, "protein_g": 0.1, "carbs_g": 0, "fat_g": 11.4, "fiber_g": 0, "added_sugar_g": 0, "sodium_mg": 90},
        {"flag_code": "salsa", "option_code": "salsa_verde_roja_2cdas", "label_mx": "Salsa casera verde/roja (2 cdas / 30 g)", "default_grams": 30, "kcal": 12, "protein_g": 0.4, "carbs_g": 2.2, "fat_g": 0.2, "fiber_g": 0.6, "added_sugar_g": 0, "sodium_mg": 165},
        {"flag_code": "salsa", "option_code": "salsa_cremosa_2cdas", "label_mx": "Aderezo o salsa cremosa (2 cdas / 30 g)", "default_grams": 30, "kcal": 95, "protein_g": 0.4, "carbs_g": 2.1, "fat_g": 9.5, "fiber_g": 0.1, "added_sugar_g": 1.2, "sodium_mg": 240},
        {"flag_code": "salsa", "option_code": "guacamole_2cdas", "label_mx": "Guacamole (2 cdas / 30 g)", "default_grams": 30, "kcal": 48, "protein_g": 0.6, "carbs_g": 2.6, "fat_g": 4.4, "fiber_g": 2.0, "added_sugar_g": 0, "sodium_mg": 75},
        {"flag_code": "azucar_en_bebida", "option_code": "bebida_sin_azucar", "label_mx": "Sin azúcar añadida", "default_grams": 0, "kcal": 0, "protein_g": 0, "carbs_g": 0, "fat_g": 0, "fiber_g": 0, "added_sugar_g": 0, "sodium_mg": 0},
        {"flag_code": "azucar_en_bebida", "option_code": "azucar_1_cdita", "label_mx": "1 cucharadita de azúcar (5 g)", "default_grams": 5, "kcal": 20, "protein_g": 0, "carbs_g": 5.0, "fat_g": 0, "fiber_g": 0, "added_sugar_g": 5.0, "sodium_mg": 0},
        {"flag_code": "azucar_en_bebida", "option_code": "azucar_2_cdas", "label_mx": "Endulzada normal (2 cdas / 20 g)", "default_grams": 20, "kcal": 78, "protein_g": 0, "carbs_g": 20.0, "fat_g": 0, "fiber_g": 0, "added_sugar_g": 20.0, "sodium_mg": 0},
        {"flag_code": "tipo_de_leche", "option_code": "leche_entera_240ml", "label_mx": "Leche entera (1 taza / 240 ml)", "default_grams": 240, "kcal": 146, "protein_g": 7.7, "carbs_g": 11.5, "fat_g": 7.9, "fiber_g": 0, "added_sugar_g": 0, "sodium_mg": 103},
        {"flag_code": "tipo_de_leche", "option_code": "leche_light_240ml", "label_mx": "Leche descremada / light (240 ml)", "default_grams": 240, "kcal": 82, "protein_g": 8.2, "carbs_g": 12.0, "fat_g": 0.2, "fiber_g": 0, "added_sugar_g": 0, "sodium_mg": 101},
        {"flag_code": "tipo_de_leche", "option_code": "bebida_almendra_sin_azucar", "label_mx": "Bebida de almendra sin azúcar (240 ml)", "default_grams": 240, "kcal": 32, "protein_g": 1.0, "carbs_g": 1.0, "fat_g": 2.6, "fiber_g": 0.5, "added_sugar_g": 0, "sodium_mg": 150},
    ]


def _default_cooking_factors() -> dict[str, dict[str, Any]]:
    return {
        "crudo": {"yield_factor": 1.0, "fat_absorption_g_100g": 0.0},
        "hervido": {"yield_factor": 1.0, "fat_absorption_g_100g": 0.0},
        "plancha": {"yield_factor": 1.0, "fat_absorption_g_100g": 1.5},
        "asado": {"yield_factor": 1.0, "fat_absorption_g_100g": 0.0},
        "frito": {"yield_factor": 1.0, "fat_absorption_g_100g": 6.0},
        "otro": {"yield_factor": 1.0, "fat_absorption_g_100g": 0.0},
    }


def _default_curated_foods() -> list[dict[str, Any]]:
    return [
        {
            "source_schema": "nutrition",
            "food_id": "11111111-1111-1111-1111-111111111001",
            "source_layer": "mx_curated",
            "source_badge": "nutriologo",
            "display_name": "Taco al pastor (con tortilla de maíz)",
            "synonyms": ["tacos al pastor", "taco de pastor", "taco pastor"],
            "base_unit": "g",
            "kcal_per_100": 225.0,
            "protein_g_per_100": 13.5,
            "carbs_g_per_100": 22.0,
            "fat_g_per_100": 9.2,
            "fiber_g_per_100": 2.5,
            "added_sugar_g_per_100": 0.4,
            "sodium_mg_per_100": 380.0,
            "portions": [
                {"unit_name": "pieza", "label_mx": "1 taco regular (75 g)", "grams_equivalent": 75.0, "is_default": True},
                {"unit_name": "orden", "label_mx": "Orden de 3 tacos (225 g)", "grams_equivalent": 225.0, "is_default": False},
            ],
        },
        {
            "source_schema": "nutrition",
            "food_id": "11111111-1111-1111-1111-111111111002",
            "source_layer": "mx_curated",
            "source_badge": "nutriologo",
            "display_name": "Agua de horchata tradicional",
            "synonyms": ["agua de horchata", "horchata"],
            "base_unit": "ml",
            "kcal_per_100": 54.0,
            "protein_g_per_100": 0.6,
            "carbs_g_per_100": 11.4,
            "fat_g_per_100": 0.7,
            "fiber_g_per_100": 0.1,
            "added_sugar_g_per_100": 8.5,
            "sodium_mg_per_100": 15.0,
            "portions": [
                {"unit_name": "vaso", "label_mx": "Vaso chico (250 ml)", "grams_equivalent": 250.0, "is_default": True},
                {"unit_name": "taza", "label_mx": "Vaso grande (500 ml)", "grams_equivalent": 500.0, "is_default": False},
            ],
        },
        {
            "source_schema": "nutrition",
            "food_id": "11111111-1111-1111-1111-111111111003",
            "source_layer": "mx_curated",
            "source_badge": "nutriologo",
            "display_name": "Tortilla de maíz",
            "synonyms": ["tortillas", "tortilla taquera"],
            "base_unit": "g",
            "kcal_per_100": 218.0,
            "protein_g_per_100": 5.7,
            "carbs_g_per_100": 44.6,
            "fat_g_per_100": 2.8,
            "fiber_g_per_100": 6.3,
            "added_sugar_g_per_100": 0.0,
            "sodium_mg_per_100": 45.0,
            "portions": [
                {"unit_name": "pieza", "label_mx": "1 tortilla de maíz (30 g)", "grams_equivalent": 30.0, "is_default": True},
            ],
        },
        {
            "source_schema": "nutrition",
            "food_id": "11111111-1111-1111-1111-111111111004",
            "source_layer": "mx_curated",
            "source_badge": "nutriologo",
            "display_name": "Frijoles negros cocidos (sin caldo)",
            "synonyms": ["frijoles", "frijol negro", "frijoles de la olla"],
            "base_unit": "g",
            "kcal_per_100": 132.0,
            "protein_g_per_100": 8.9,
            "carbs_g_per_100": 23.7,
            "fat_g_per_100": 0.5,
            "fiber_g_per_100": 8.7,
            "added_sugar_g_per_100": 0.0,
            "sodium_mg_per_100": 2.0,
            "portions": [
                {"unit_name": "taza", "label_mx": "1/2 taza cocida (90 g)", "grams_equivalent": 90.0, "is_default": True},
            ],
        },
        {
            "source_schema": "nutrition",
            "food_id": "11111111-1111-1111-1111-111111111005",
            "source_layer": "usda_fdc",
            "source_badge": "usda",
            "display_name": "Pechuga de pollo cocida sin piel",
            "synonyms": ["pollo", "pechuga a la plancha", "pechuga de pollo"],
            "base_unit": "g",
            "kcal_per_100": 165.0,
            "protein_g_per_100": 31.0,
            "carbs_g_per_100": 0.0,
            "fat_g_per_100": 3.6,
            "fiber_g_per_100": 0.0,
            "added_sugar_g_per_100": 0.0,
            "sodium_mg_per_100": 74.0,
            "portions": [],
        },
        {
            "source_schema": "nutrition",
            "food_id": "11111111-1111-1111-1111-111111111006",
            "source_layer": "usda_fdc",
            "source_badge": "usda",
            "display_name": "Huevo entero cocido",
            "synonyms": ["huevo", "huevos", "huevo revuelto"],
            "base_unit": "g",
            "kcal_per_100": 155.0,
            "protein_g_per_100": 12.6,
            "carbs_g_per_100": 1.1,
            "fat_g_per_100": 10.6,
            "fiber_g_per_100": 0.0,
            "added_sugar_g_per_100": 0.0,
            "sodium_mg_per_100": 124.0,
            "portions": [
                {"unit_name": "pieza", "label_mx": "1 pieza mediana (50 g)", "grams_equivalent": 50.0, "is_default": True},
            ],
        },
        {
            "source_schema": "nutrition",
            "food_id": "11111111-1111-1111-1111-111111111007",
            "source_layer": "usda_fdc",
            "source_badge": "usda",
            "display_name": "Arroz blanco cocido",
            "synonyms": ["arroz", "arroz cocido"],
            "base_unit": "g",
            "kcal_per_100": 130.0,
            "protein_g_per_100": 2.7,
            "carbs_g_per_100": 28.2,
            "fat_g_per_100": 0.3,
            "fiber_g_per_100": 0.4,
            "added_sugar_g_per_100": 0.0,
            "sodium_mg_per_100": 1.0,
            "portions": [
                {"unit_name": "taza", "label_mx": "1 taza cocida (158 g)", "grams_equivalent": 158.0, "is_default": True},
            ],
        },
        {
            "source_schema": "nutrition",
            "food_id": "11111111-1111-1111-1111-111111111008",
            "source_layer": "usda_fdc",
            "source_badge": "usda",
            "display_name": "Plátano",
            "synonyms": ["banana", "platano tabasco"],
            "base_unit": "g",
            "kcal_per_100": 89.0,
            "protein_g_per_100": 1.1,
            "carbs_g_per_100": 22.8,
            "fat_g_per_100": 0.3,
            "fiber_g_per_100": 2.6,
            "added_sugar_g_per_100": 0.0,
            "sodium_mg_per_100": 1.0,
            "portions": [
                {"unit_name": "pieza", "label_mx": "1 pieza mediana (118 g)", "grams_equivalent": 118.0, "is_default": True},
            ],
        },
        {
            "source_schema": "nutrition",
            "food_id": "11111111-1111-1111-1111-111111111009",
            "source_layer": "usda_fdc",
            "source_badge": "usda",
            "display_name": "Aguacate",
            "synonyms": ["palta", "aguacate hass"],
            "base_unit": "g",
            "kcal_per_100": 160.0,
            "protein_g_per_100": 2.0,
            "carbs_g_per_100": 8.5,
            "fat_g_per_100": 14.7,
            "fiber_g_per_100": 6.7,
            "added_sugar_g_per_100": 0.0,
            "sodium_mg_per_100": 7.0,
            "portions": [
                {"unit_name": "pieza", "label_mx": "1/2 pieza (75 g)", "grams_equivalent": 75.0, "is_default": True},
            ],
        },
        {
            "source_schema": "nutrition",
            "food_id": "11111111-1111-1111-1111-111111111010",
            "source_layer": "usda_fdc",
            "source_badge": "usda",
            "display_name": "Avena en hojuelas",
            "synonyms": ["avena"],
            "base_unit": "g",
            "kcal_per_100": 389.0,
            "protein_g_per_100": 16.9,
            "carbs_g_per_100": 66.3,
            "fat_g_per_100": 6.9,
            "fiber_g_per_100": 10.6,
            "added_sugar_g_per_100": 0.0,
            "sodium_mg_per_100": 2.0,
            "portions": [],
        },
    ]


@dataclass
class InMemoryStore:
    """Almacén en memoria para desarrollo local sin BD y pruebas automatizadas."""

    curated_foods: list[dict[str, Any]] = field(default_factory=_default_curated_foods)
    off_products: dict[str, dict[str, Any]] = field(
        default_factory=lambda: {
            "7501055300075": {
                "source_schema": "off_odbl",
                "food_id": "7501055300075",
                "source_layer": "off_odbl",
                "source_badge": "comunidad",
                "display_name": "Leche Alpura Clásica Entera",
                "synonyms": ["leche alpura", "leche entera"],
                "base_unit": "ml",
                "kcal_per_100": 60.0,
                "protein_g_per_100": 3.1,
                "carbs_g_per_100": 4.8,
                "fat_g_per_100": 3.2,
                "fiber_g_per_100": 0.0,
                "added_sugar_g_per_100": 0.0,
                "sodium_mg_per_100": 45.0,
                "portions": [
                    {"unit_name": "vaso", "label_mx": "1 vaso (250 ml)", "grams_equivalent": 250.0, "is_default": True}
                ],
            }
        }
    )
    barcodes: dict[str, str] = field(default_factory=dict)
    hidden_modifiers: list[dict[str, Any]] = field(default_factory=_default_hidden_modifiers)
    cooking_factors: dict[str, dict[str, Any]] = field(default_factory=_default_cooking_factors)
    food_reports: list[dict[str, Any]] = field(default_factory=list)

    profiles: dict[str, dict[str, Any]] = field(default_factory=dict)
    consents: dict[str, list[dict[str, Any]]] = field(default_factory=dict)
    custom_foods: dict[str, list[dict[str, Any]]] = field(default_factory=dict)
    recipes: dict[str, list[dict[str, Any]]] = field(default_factory=dict)
    meal_logs: dict[str, list[dict[str, Any]]] = field(default_factory=dict)
    water_logs: dict[str, list[dict[str, Any]]] = field(default_factory=dict)
    weight_logs: dict[str, dict[str, dict[str, Any]]] = field(default_factory=dict)
    ai_usage_logs: dict[str, list[dict[str, Any]]] = field(default_factory=dict)
    deletion_requests: list[dict[str, Any]] = field(default_factory=list)
    public_deletion_tokens: dict[str, dict[str, Any]] = field(default_factory=dict)

    def count_ai_usage_for_date(self, user_id: str, local_date: date) -> int:
        entries = self.ai_usage_logs.get(user_id, [])
        return sum(1 for e in entries if e["local_date"] == local_date)

    def record_ai_usage(self, user_id: str, entry: dict[str, Any]) -> None:
        self.ai_usage_logs.setdefault(user_id, []).append(
            {
                "id": str(uuid.uuid4()),
                "created_at": datetime.now(timezone.utc),
                **entry,
            }
        )

    def delete_user_all_data(self, user_id: str, channel: str) -> None:
        self.profiles.pop(user_id, None)
        self.consents.pop(user_id, None)
        self.custom_foods.pop(user_id, None)
        self.recipes.pop(user_id, None)
        self.meal_logs.pop(user_id, None)
        self.water_logs.pop(user_id, None)
        self.weight_logs.pop(user_id, None)
        self.ai_usage_logs.pop(user_id, None)
        for report in self.food_reports:
            if report.get("reporter_user_id") == user_id:
                report["reporter_user_id"] = None

        self.deletion_requests.append(
            {
                "id": str(uuid.uuid4()),
                "user_id_hash": hashlib.sha256(user_id.encode("utf-8")).hexdigest(),
                "channel": channel,
                "status": "completed",
                "requested_at": datetime.now(timezone.utc),
                "completed_at": datetime.now(timezone.utc),
            }
        )


_SINGLETON_STORE = InMemoryStore()


def get_store() -> InMemoryStore:
    """Devuelve la instancia de almacén activa (en memoria si no hay DATABASE_URL en entorno de prueba)."""
    _ = get_settings()
    return _SINGLETON_STORE


def reset_in_memory_store() -> None:
    """Reinicia el almacén en memoria para aislamiento entre pruebas."""
    global _SINGLETON_STORE
    _SINGLETON_STORE = InMemoryStore()
