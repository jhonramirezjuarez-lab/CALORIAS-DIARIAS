# Backend FastAPI — Calorías Diarias MVP (México/LATAM)

Implementación de **Prioridad 1 (Crítico)** + **Cumplimiento legal día 1** según el Prompt Maestro v1.0.

## Arquitectura de capas
- **Capa 1 (`app/perception/`):** LLM multimodal ligero (`Gemini Flash-Lite` principal, `GPT-5 Mini` respaldo, solo *paid tier*). Devuelve únicamente JSON estructurado (`items`, `estimated_grams`, `cooking_method`, `confidence`, `hidden_calorie_flags`), nunca calorías ni macros.
- **Capa 2 (`app/nutrition/`):** Motor 100% determinista (**0 tokens LLM**) con jerarquía `mx_curated > usda_fdc > off_odbl`, separación de esquema `off_odbl` por licencia ODbL, búsqueda híbrida (`pg_trgm` + `pgvector`), códigos de barras con salto a OCR, tarjetas editables (porción + calorías ocultas) y cola de reportes.
- **Seguimiento (`app/tracking/`):** Mifflin-St Jeor + piso de seguridad duro sobre BMR, hidratación proporcional a la hora local, tendencia suavizada de peso 7–14 días y sincronización offline idempotente.
- **Cumplimiento (`app/compliance/`):** Consentimiento expreso NLFPDPPP 2025 (SABG), borrado real `DELETE /v1/account`, ruta pública `/delete-account` y descargo visible *"no es un dispositivo médico"*.

## Migraciones Supabase / PostgreSQL
Ejecuta en el **SQL Editor** de Supabase (en orden):
1. `supabase/migrations/0001_mvp_schema.sql`
2. `supabase/migrations/0002_seed_reference_data.sql`

## Ejecución local y pruebas
```powershell
cd backend
copy .env.example .env
.\.venv\Scripts\python.exe -m pytest
.\.venv\Scripts\python.exe -m uvicorn app.main:app --reload --port 8000
```
