"""
Configuración central del backend (Prioridad 1 — MVP).

Decisiones de arquitectura documentadas:
- Todas las claves de IA deben corresponder al tier pagado (`ai_paid_tier_confirmed=True`),
  garantizando que los datos de usuarios no se utilicen para entrenamiento de modelos.
- El presupuesto de Capa 1 apunta a <= 0.95 USD/año por usuario intensivo (~90 fotos/mes)
  usando Gemini Flash-Lite como proveedor principal y GPT-5 Mini como respaldo.
"""

from functools import lru_cache
from pydantic import Field
from pydantic_settings import BaseSettings, SettingsConfigDict


MEDICAL_DISCLAIMER_ES = (
    "Esta aplicación no es un dispositivo médico. Las estimaciones nutricionales "
    "son orientativas y no sustituyen la valoración de un profesional de la salud."
)

PRODUCT_PROMISE_ES = (
    "Registro en segundos con confirmación editable en 2 toques "
    "(porción + grasas ocultas). Nunca 'precisión de laboratorio por foto'."
)


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
    )

    app_env: str = "development"
    app_public_base_url: str = "http://127.0.0.1:8000"
    allow_dev_auth: bool = True

    cors_origins: list[str] = Field(
        default_factory=lambda: [
            "https://localhost",
            "http://localhost",
            "capacitor://localhost",
            "http://127.0.0.1:4173",
            "http://localhost:4173",
            "http://127.0.0.1:5173",
            "http://localhost:5173",
        ]
    )

    # Supabase / PostgreSQL
    supabase_url: str = ""
    supabase_anon_key: str = ""
    supabase_service_role_key: str = ""
    supabase_jwt_secret: str = ""
    database_url: str = ""

    # Capa 1 — Percepción multimodal ligera (solo paid tier)
    ai_paid_tier_confirmed: bool = True
    gemini_api_key: str = ""
    gemini_model: str = "gemini-2.5-flash-lite"
    openai_api_key: str = ""
    openai_fallback_model: str = "gpt-5-mini"

    # Guardarraíles de costo / cuota diaria (Plan gratuito honesto: 1-3 fotos/voz al día)
    free_daily_ai_limit: int = Field(default=3, ge=1, le=5)
    premium_daily_ai_limit: int = Field(default=25, ge=1, le=100)
    ai_request_timeout_seconds: float = Field(default=12.0, ge=2.0, le=30.0)

    # Cumplimiento legal NLFPDPPP 2025 (SABG)
    current_privacy_policy_version: str = "2026-12-v1"
    medical_disclaimer: str = MEDICAL_DISCLAIMER_ES


@lru_cache(maxsize=1)
def get_settings() -> Settings:
    return Settings()
