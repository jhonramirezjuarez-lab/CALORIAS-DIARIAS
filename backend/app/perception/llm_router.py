"""
Enrutador de Capa 1 — Gemini Flash-Lite (principal) + GPT-5 Mini (respaldo).

Decisiones de arquitectura documentadas:
- Solo opera con `ai_paid_tier_confirmed=True` para garantizar que los datos
  multimodales no se usen para entrenamiento de modelos (cumplimiento día 1).
- Aplica la cuota diaria gratuita (1-3 usos/día) antes de invocar cualquier API
  para preservar el presupuesto objetivo (~0.95 USD/año por usuario intensivo)
  y el margen bruto del 79-83%.
"""

from __future__ import annotations

import base64
import json
import time
from dataclasses import dataclass
from datetime import date
from typing import Literal, Optional, Protocol

import httpx
from fastapi import HTTPException, status

from app.core.config import Settings
from app.core.database import InMemoryStore
from app.perception.prompts import GEMINI_RESPONSE_SCHEMA, build_perception_prompt
from app.perception.schemas import PerceptionOutput


# Tarifas estimadas de referencia para telemetría de margen (USD por 1M tokens)
MODEL_COSTS_PER_1M: dict[str, tuple[float, float]] = {
    "gemini-2.5-flash-lite": (0.10, 0.40),
    "gpt-5-mini": (0.25, 2.00),
}


@dataclass(frozen=True)
class PerceptionCallResult:
    output: PerceptionOutput
    provider: Literal["gemini", "openai"]
    model: str
    input_tokens: int
    output_tokens: int
    estimated_cost_usd: float
    latency_ms: int


class PerceptionProviderProtocol(Protocol):
    async def analyze(
        self,
        *,
        prompt: str,
        image_bytes: Optional[bytes] = None,
        image_mime: str = "image/jpeg",
    ) -> tuple[PerceptionOutput, int, int]: ...


def estimate_call_cost_usd(model: str, input_tokens: int, output_tokens: int) -> float:
    in_rate, out_rate = MODEL_COSTS_PER_1M.get(model, (0.15, 0.60))
    cost = (input_tokens * in_rate + output_tokens * out_rate) / 1_000_000.0
    return round(cost, 6)


class GeminiFlashLiteProvider:
    def __init__(self, api_key: str, model: str, timeout: float = 12.0) -> None:
        self.api_key = api_key
        self.model = model
        self.timeout = timeout

    async def analyze(
        self,
        *,
        prompt: str,
        image_bytes: Optional[bytes] = None,
        image_mime: str = "image/jpeg",
    ) -> tuple[PerceptionOutput, int, int]:
        if not self.api_key:
            raise RuntimeError("GEMINI_API_KEY no configurada")

        parts: list[dict] = [{"text": prompt}]
        if image_bytes:
            parts.append(
                {
                    "inline_data": {
                        "mime_type": image_mime,
                        "data": base64.b64encode(image_bytes).decode("ascii"),
                    }
                }
            )

        payload = {
            "contents": [{"role": "user", "parts": parts}],
            "generationConfig": {
                "temperature": 0.1,
                "responseMimeType": "application/json",
                "responseSchema": GEMINI_RESPONSE_SCHEMA,
            },
        }
        url = (
            f"https://generativelanguage.googleapis.com/v1beta/models/"
            f"{self.model}:generateContent?key={self.api_key}"
        )
        async with httpx.AsyncClient(timeout=self.timeout) as client:
            resp = await client.post(url, json=payload)
            resp.raise_for_status()
            data = resp.json()

        raw_text = data["candidates"][0]["content"]["parts"][0]["text"]
        parsed = PerceptionOutput.model_validate_json(raw_text)
        usage = data.get("usageMetadata", {})
        return (
            parsed,
            int(usage.get("promptTokenCount", 0)),
            int(usage.get("candidatesTokenCount", 0)),
        )


class OpenAIFallbackProvider:
    def __init__(self, api_key: str, model: str, timeout: float = 12.0) -> None:
        self.api_key = api_key
        self.model = model
        self.timeout = timeout

    async def analyze(
        self,
        *,
        prompt: str,
        image_bytes: Optional[bytes] = None,
        image_mime: str = "image/jpeg",
    ) -> tuple[PerceptionOutput, int, int]:
        if not self.api_key:
            raise RuntimeError("OPENAI_API_KEY no configurada")

        content: list[dict] = [{"type": "input_text", "text": prompt}]
        if image_bytes:
            b64 = base64.b64encode(image_bytes).decode("ascii")
            content.append(
                {
                    "type": "input_image",
                    "image_url": f"data:{image_mime};base64,{b64}",
                }
            )

        json_schema = PerceptionOutput.model_json_schema()
        payload = {
            "model": self.model,
            "input": [{"role": "user", "content": content}],
            "text": {
                "format": {
                    "type": "json_schema",
                    "name": "meal_perception",
                    "strict": True,
                    "schema": json_schema,
                }
            },
        }
        headers = {"Authorization": f"Bearer {self.api_key}"}
        async with httpx.AsyncClient(timeout=self.timeout) as client:
            resp = await client.post("https://api.openai.com/v1/responses", json=payload, headers=headers)
            resp.raise_for_status()
            data = resp.json()

        raw_text = data.get("output_text")
        if not raw_text:
            raw_text = data["output"][0]["content"][0]["text"]
        parsed = PerceptionOutput.model_validate(json.loads(raw_text))
        usage = data.get("usage", {})
        return (
            parsed,
            int(usage.get("input_tokens", 0)),
            int(usage.get("output_tokens", 0)),
        )


def check_and_get_daily_ai_limit(
    user_id: str,
    plan_tier: str,
    local_date: date,
    store: InMemoryStore,
    settings: Settings,
) -> tuple[int, int]:
    used = store.count_ai_usage_for_date(user_id, local_date)
    limit = (
        settings.premium_daily_ai_limit
        if plan_tier in {"premium", "family"}
        else settings.free_daily_ai_limit
    )
    if used >= limit:
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail=(
                f"Alcanzaste tu límite diario de {limit} registros con IA. "
                "Puedes seguir registrando de forma ilimitada con código de barras, "
                "búsqueda o entrada manual."
            ),
        )
    return used, limit


async def run_perception_pipeline(
    *,
    user_id: str,
    plan_tier: str,
    local_date: date,
    input_type: Literal["photo", "voice", "text"],
    store: InMemoryStore,
    settings: Settings,
    image_bytes: Optional[bytes] = None,
    image_mime: str = "image/jpeg",
    user_text: Optional[str] = None,
    hints: list[str] | None = None,
    primary_provider: Optional[PerceptionProviderProtocol] = None,
    fallback_provider: Optional[PerceptionProviderProtocol] = None,
) -> PerceptionCallResult:
    if not settings.ai_paid_tier_confirmed:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Cumplimiento: solo se permiten proveedores de IA en tier pagado sin entrenamiento.",
        )

    check_and_get_daily_ai_limit(user_id, plan_tier, local_date, store, settings)
    prompt = build_perception_prompt(hints=hints or [], user_text=user_text)

    primary = primary_provider or GeminiFlashLiteProvider(
        api_key=settings.gemini_api_key,
        model=settings.gemini_model,
        timeout=settings.ai_request_timeout_seconds,
    )
    fallback = fallback_provider or OpenAIFallbackProvider(
        api_key=settings.openai_api_key,
        model=settings.openai_fallback_model,
        timeout=settings.ai_request_timeout_seconds,
    )

    started = time.perf_counter()
    used_provider: Literal["gemini", "openai"] = "gemini"
    used_model = settings.gemini_model

    try:
        output, in_tok, out_tok = await primary.analyze(
            prompt=prompt,
            image_bytes=image_bytes,
            image_mime=image_mime,
        )
    except Exception:
        try:
            used_provider = "openai"
            used_model = settings.openai_fallback_model
            output, in_tok, out_tok = await fallback.analyze(
                prompt=prompt,
                image_bytes=image_bytes,
                image_mime=image_mime,
            )
        except Exception as exc:
            raise HTTPException(
                status_code=status.HTTP_502_BAD_GATEWAY,
                detail=(
                    "No pudimos analizar la comida en este momento. "
                    "Puedes buscar o registrar el alimento manualmente."
                ),
            ) from exc

    latency_ms = max(1, round((time.perf_counter() - started) * 1000))
    cost_usd = estimate_call_cost_usd(used_model, in_tok, out_tok)

    store.record_ai_usage(
        user_id,
        {
            "local_date": local_date,
            "input_type": input_type,
            "provider": used_provider,
            "model": used_model,
            "input_tokens": in_tok,
            "output_tokens": out_tok,
            "estimated_cost_usd": cost_usd,
            "latency_ms": latency_ms,
            "overall_confidence": output.overall_confidence,
        },
    )

    return PerceptionCallResult(
        output=output,
        provider=used_provider,
        model=used_model,
        input_tokens=in_tok,
        output_tokens=out_tok,
        estimated_cost_usd=cost_usd,
        latency_ms=latency_ms,
    )
