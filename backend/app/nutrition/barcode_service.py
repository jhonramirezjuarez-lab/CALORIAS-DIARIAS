"""Servicio de códigos de barras y salto a OCR (Capa 2 — 0 tokens LLM, Prioridad 1)."""

from __future__ import annotations

import uuid
from datetime import datetime, timezone

from app.core.database import InMemoryStore
from app.nutrition.resolver import _row_to_candidate
from app.nutrition.schemas import BarcodeLookupResponse, FoodCandidate, OcrFoodCreate


def lookup_barcode(barcode: str, store: InMemoryStore) -> BarcodeLookupResponse:
    clean_code = "".join(ch for ch in barcode.strip() if ch.isalnum())
    if not clean_code:
        return BarcodeLookupResponse(
            found=False,
            barcode=barcode,
            fallback_action="ocr",
            message="Código vacío. Puedes escanear la etiqueta nutrimental con OCR.",
        )

    # 1. Prioridad a códigos verificados en `nutrition.food_barcodes`
    curated_food_id = store.barcodes.get(clean_code)
    if curated_food_id:
        for row in store.curated_foods:
            if str(row["food_id"]) == curated_food_id:
                return BarcodeLookupResponse(
                    found=True,
                    barcode=clean_code,
                    food=_row_to_candidate(row, 1.0),
                    message="Producto encontrado en base curada.",
                )

    # 2. Respaldo en esquema aislado ODbL (`off_odbl.products`)
    off_row = store.off_products.get(clean_code)
    if off_row:
        return BarcodeLookupResponse(
            found=True,
            barcode=clean_code,
            food=_row_to_candidate(off_row, 1.0),
            message="Producto encontrado en Open Food Facts (verificado ODbL).",
        )

    # 3. No encontrado -> salto inmediato a OCR sin fricción
    return BarcodeLookupResponse(
        found=False,
        barcode=clean_code,
        fallback_action="ocr",
        message="Código aún no registrado. Captura la tabla nutrimental con OCR para agregarlo.",
    )


def register_ocr_food(
    user_id: str,
    payload: OcrFoodCreate,
    store: InMemoryStore,
) -> FoodCandidate:
    food_id = str(uuid.uuid4())
    entry = {
        "id": food_id,
        "client_id": food_id,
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
        "source_badge": "ocr",
        "deleted_at": None,
        "updated_at": datetime.now(timezone.utc).isoformat(),
    }
    store.custom_foods.setdefault(user_id, []).append(entry)
    return FoodCandidate(
        source_schema="custom",
        food_id=food_id,
        source_layer="custom",
        source_badge="ocr",
        display_name=entry["name"],
        base_unit=payload.base_unit,
        kcal_per_100=payload.kcal_per_100,
        protein_g_per_100=payload.protein_g_per_100,
        carbs_g_per_100=payload.carbs_g_per_100,
        fat_g_per_100=payload.fat_g_per_100,
        fiber_g_per_100=payload.fiber_g_per_100,
        added_sugar_g_per_100=payload.added_sugar_g_per_100,
        sodium_mg_per_100=payload.sodium_mg_per_100,
        portions=[],
        match_score=1.0,
    )
