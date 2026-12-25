-- ============================================================================
-- Migración 0001: Esquema MVP (Prioridad 1 — Crítico + Cumplimiento Día 1)
-- Arquitectura híbrida determinista (Capa 2 = 0 tokens LLM)
-- Separación estricta de licencias:
--   * nutrition.* -> USDA FoodData Central (CC0) + Capa propia MX (INCMNSZ/SMAE)
--   * off_odbl.*  -> Volcado sanitizado de Open Food Facts (licencia ODbL aislada)
--   * app.*       -> Datos operativos del usuario con RLS y piso duro BMR
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS unaccent;
CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE EXTENSION IF NOT EXISTS vector;

-- Función auxiliar determinista para normalizar texto en español MX sin acentos
CREATE OR REPLACE FUNCTION public.normalize_mx_text(input_text text)
RETURNS text
LANGUAGE sql
IMMUTABLE
STRICT
AS $$
  SELECT trim(regexp_replace(lower(unaccent(input_text)), '\s+', ' ', 'g'));
$$;

-- Trigger genérico para actualizar updated_at
CREATE OR REPLACE FUNCTION public.set_updated_at()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;

-- ============================================================================
-- 1. ESQUEMA off_odbl (Volcado Open Food Facts sanitizado — Licencia ODbL)
-- ============================================================================
CREATE SCHEMA IF NOT EXISTS off_odbl;

CREATE TABLE IF NOT EXISTS off_odbl.products (
  barcode            text PRIMARY KEY,
  product_name       text NOT NULL,
  normalized_name    text NOT NULL,
  brands             text,
  countries_tags     text[] NOT NULL DEFAULT '{}',
  serving_size_text  text,
  serving_grams      numeric(8,2) CHECK (serving_grams IS NULL OR serving_grams > 0),
  kcal_per_100       numeric(8,2) NOT NULL CHECK (kcal_per_100 >= 0 AND kcal_per_100 <= 950),
  protein_g_per_100  numeric(7,2) NOT NULL DEFAULT 0 CHECK (protein_g_per_100 >= 0 AND protein_g_per_100 <= 100),
  carbs_g_per_100    numeric(7,2) NOT NULL DEFAULT 0 CHECK (carbs_g_per_100 >= 0 AND carbs_g_per_100 <= 100),
  fat_g_per_100      numeric(7,2) NOT NULL DEFAULT 0 CHECK (fat_g_per_100 >= 0 AND fat_g_per_100 <= 100),
  fiber_g_per_100    numeric(7,2) NOT NULL DEFAULT 0 CHECK (fiber_g_per_100 >= 0 AND fiber_g_per_100 <= 100),
  sugars_g_per_100   numeric(7,2) NOT NULL DEFAULT 0 CHECK (sugars_g_per_100 >= 0 AND sugars_g_per_100 <= 100),
  sodium_mg_per_100  numeric(9,2) NOT NULL DEFAULT 0 CHECK (sodium_mg_per_100 >= 0 AND sodium_mg_per_100 <= 40000),
  source_badge       text NOT NULL DEFAULT 'comunidad' CHECK (source_badge IN ('ocr', 'comunidad')),
  quality_score      smallint NOT NULL DEFAULT 50 CHECK (quality_score BETWEEN 0 AND 100),
  embedding          vector(768),
  sanitized_at       timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_off_products_trgm
  ON off_odbl.products USING gin (normalized_name gin_trgm_ops);

CREATE INDEX IF NOT EXISTS idx_off_products_embedding
  ON off_odbl.products USING hnsw (embedding vector_cosine_ops);

-- ============================================================================
-- 2. ESQUEMA nutrition (USDA CC0 + Capa propia mexicana INCMNSZ/SMAE)
-- ============================================================================
CREATE SCHEMA IF NOT EXISTS nutrition;

CREATE TABLE IF NOT EXISTS nutrition.foods (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source_layer           text NOT NULL CHECK (source_layer IN ('mx_curated', 'usda_fdc')),
  source_badge           text NOT NULL CHECK (source_badge IN ('usda', 'nutriologo', 'ocr', 'comunidad')),
  external_ref           text,
  canonical_name         text NOT NULL,
  normalized_name        text NOT NULL,
  synonyms               text[] NOT NULL DEFAULT '{}',
  category_group         text NOT NULL DEFAULT 'general',
  is_composite_dish      boolean NOT NULL DEFAULT false,
  base_unit              text NOT NULL DEFAULT 'g' CHECK (base_unit IN ('g', 'ml')),
  kcal_per_100           numeric(8,2) NOT NULL CHECK (kcal_per_100 >= 0 AND kcal_per_100 <= 950),
  protein_g_per_100      numeric(7,2) NOT NULL DEFAULT 0 CHECK (protein_g_per_100 >= 0),
  carbs_g_per_100        numeric(7,2) NOT NULL DEFAULT 0 CHECK (carbs_g_per_100 >= 0),
  fat_g_per_100          numeric(7,2) NOT NULL DEFAULT 0 CHECK (fat_g_per_100 >= 0),
  fiber_g_per_100        numeric(7,2) NOT NULL DEFAULT 0 CHECK (fiber_g_per_100 >= 0),
  added_sugar_g_per_100  numeric(7,2) NOT NULL DEFAULT 0 CHECK (added_sugar_g_per_100 >= 0),
  sodium_mg_per_100      numeric(9,2) NOT NULL DEFAULT 0 CHECK (sodium_mg_per_100 >= 0),
  default_cooking_method text NOT NULL DEFAULT 'otro'
    CHECK (default_cooking_method IN ('crudo', 'hervido', 'plancha', 'asado', 'frito', 'otro')),
  verification_status    text NOT NULL DEFAULT 'verified'
    CHECK (verification_status IN ('verified', 'pending_review', 'deprecated')),
  canonical_parent_id    uuid REFERENCES nutrition.foods(id) ON DELETE SET NULL,
  embedding              vector(768),
  created_at             timestamptz NOT NULL DEFAULT now(),
  updated_at             timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_nutrition_foods_trgm
  ON nutrition.foods USING gin (normalized_name gin_trgm_ops);

CREATE INDEX IF NOT EXISTS idx_nutrition_foods_synonyms
  ON nutrition.foods USING gin (synonyms);

CREATE INDEX IF NOT EXISTS idx_nutrition_foods_layer
  ON nutrition.foods (source_layer, verification_status)
  WHERE canonical_parent_id IS NULL;

CREATE INDEX IF NOT EXISTS idx_nutrition_foods_embedding
  ON nutrition.foods USING hnsw (embedding vector_cosine_ops);

DROP TRIGGER IF EXISTS trg_nutrition_foods_updated ON nutrition.foods;
CREATE TRIGGER trg_nutrition_foods_updated
  BEFORE UPDATE ON nutrition.foods
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TABLE IF NOT EXISTS nutrition.food_portions (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  food_id           uuid NOT NULL REFERENCES nutrition.foods(id) ON DELETE CASCADE,
  unit_name         text NOT NULL CHECK (unit_name IN ('g', 'ml', 'pieza', 'taza', 'cucharada', 'cdita', 'vaso', 'plato', 'orden', 'rebanada')),
  label_mx          text NOT NULL,
  grams_equivalent  numeric(8,2) NOT NULL CHECK (grams_equivalent > 0),
  is_default        boolean NOT NULL DEFAULT false
);

CREATE INDEX IF NOT EXISTS idx_nutrition_portions_food ON nutrition.food_portions (food_id);

CREATE TABLE IF NOT EXISTS nutrition.food_barcodes (
  barcode        text PRIMARY KEY,
  food_id        uuid NOT NULL REFERENCES nutrition.foods(id) ON DELETE CASCADE,
  source_badge   text NOT NULL DEFAULT 'ocr' CHECK (source_badge IN ('usda', 'nutriologo', 'ocr', 'comunidad')),
  verified       boolean NOT NULL DEFAULT false,
  created_by     uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at     timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS nutrition.cooking_yield_factors (
  id                      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  cooking_method          text NOT NULL CHECK (cooking_method IN ('crudo', 'hervido', 'plancha', 'asado', 'frito', 'otro')),
  food_group              text NOT NULL DEFAULT 'general',
  yield_factor            numeric(5,3) NOT NULL DEFAULT 1.000 CHECK (yield_factor > 0 AND yield_factor <= 4.000),
  fat_absorption_g_100g   numeric(6,2) NOT NULL DEFAULT 0.00 CHECK (fat_absorption_g_100g >= 0),
  notes                   text,
  UNIQUE (cooking_method, food_group)
);

CREATE TABLE IF NOT EXISTS nutrition.hidden_calorie_modifiers (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  flag_code      text NOT NULL CHECK (flag_code IN ('aceite', 'mantequilla', 'salsa', 'azucar_en_bebida', 'tipo_de_leche')),
  option_code    text NOT NULL UNIQUE,
  label_mx       text NOT NULL,
  default_grams  numeric(7,2) NOT NULL DEFAULT 0,
  kcal           numeric(7,2) NOT NULL DEFAULT 0 CHECK (kcal >= 0),
  protein_g      numeric(6,2) NOT NULL DEFAULT 0 CHECK (protein_g >= 0),
  carbs_g        numeric(6,2) NOT NULL DEFAULT 0 CHECK (carbs_g >= 0),
  fat_g          numeric(6,2) NOT NULL DEFAULT 0 CHECK (fat_g >= 0),
  fiber_g        numeric(6,2) NOT NULL DEFAULT 0 CHECK (fiber_g >= 0),
  added_sugar_g  numeric(6,2) NOT NULL DEFAULT 0 CHECK (added_sugar_g >= 0),
  sodium_mg      numeric(7,2) NOT NULL DEFAULT 0 CHECK (sodium_mg >= 0),
  sort_order     smallint NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS nutrition.food_reports (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reporter_user_id  uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  target_schema     text NOT NULL CHECK (target_schema IN ('nutrition', 'off_odbl')),
  target_food_id    text NOT NULL,
  target_barcode    text,
  reason            text NOT NULL CHECK (reason IN ('wrong_calories', 'wrong_macros', 'wrong_portion', 'duplicate', 'other')),
  notes             text,
  suggested_values  jsonb NOT NULL DEFAULT '{}'::jsonb,
  status            text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'reviewed', 'resolved', 'rejected')),
  created_at        timestamptz NOT NULL DEFAULT now(),
  resolved_at       timestamptz
);

CREATE INDEX IF NOT EXISTS idx_food_reports_status ON nutrition.food_reports (status, created_at DESC);

-- Función de búsqueda híbrida determinista (Capa 2):
-- Prioriza capa propia mexicana > USDA CC0 > Open Food Facts (ODbL aislado)
CREATE OR REPLACE FUNCTION nutrition.search_foods_hybrid(
  query_text text,
  query_embedding vector(768) DEFAULT NULL,
  result_limit integer DEFAULT 20
)
RETURNS TABLE (
  source_schema text,
  food_id text,
  source_layer text,
  source_badge text,
  display_name text,
  base_unit text,
  kcal_per_100 numeric,
  protein_g_per_100 numeric,
  carbs_g_per_100 numeric,
  fat_g_per_100 numeric,
  fiber_g_per_100 numeric,
  added_sugar_g_per_100 numeric,
  sodium_mg_per_100 numeric,
  score double precision
)
LANGUAGE sql
STABLE
AS $$
  WITH norm AS (
    SELECT public.normalize_mx_text(query_text) AS q
  ),
  curated_matches AS (
    SELECT
      'nutrition'::text AS source_schema,
      f.id::text AS food_id,
      f.source_layer,
      f.source_badge,
      f.canonical_name AS display_name,
      f.base_unit,
      f.kcal_per_100,
      f.protein_g_per_100,
      f.carbs_g_per_100,
      f.fat_g_per_100,
      f.fiber_g_per_100,
      f.added_sugar_g_per_100,
      f.sodium_mg_per_100,
      (
        CASE WHEN f.source_layer = 'mx_curated' THEN 0.25 ELSE 0.12 END
        + GREATEST(
            similarity(f.normalized_name, norm.q),
            CASE WHEN EXISTS (
              SELECT 1 FROM unnest(f.synonyms) s
              WHERE public.normalize_mx_text(s) = norm.q
                 OR public.normalize_mx_text(s) LIKE norm.q || '%'
            ) THEN 0.92 ELSE 0.0 END
          ) * 0.65
        + CASE
            WHEN query_embedding IS NOT NULL AND f.embedding IS NOT NULL
            THEN (1.0 - (f.embedding <=> query_embedding)) * 0.35
            ELSE 0.0
          END
      ) AS score
    FROM nutrition.foods f, norm
    WHERE f.canonical_parent_id IS NULL
      AND f.verification_status <> 'deprecated'
      AND (
        f.normalized_name % norm.q
        OR f.normalized_name LIKE '%' || norm.q || '%'
        OR EXISTS (
          SELECT 1 FROM unnest(f.synonyms) s
          WHERE public.normalize_mx_text(s) LIKE '%' || norm.q || '%'
        )
        OR (query_embedding IS NOT NULL AND f.embedding IS NOT NULL)
      )
    ORDER BY score DESC
    LIMIT result_limit
  ),
  off_matches AS (
    SELECT
      'off_odbl'::text AS source_schema,
      p.barcode AS food_id,
      'off_odbl'::text AS source_layer,
      p.source_badge,
      CASE
        WHEN p.brands IS NOT NULL AND length(trim(p.brands)) > 0
        THEN p.product_name || ' (' || p.brands || ')'
        ELSE p.product_name
      END AS display_name,
      'g'::text AS base_unit,
      p.kcal_per_100,
      p.protein_g_per_100,
      p.carbs_g_per_100,
      p.fat_g_per_100,
      p.fiber_g_per_100,
      p.sugars_g_per_100 AS added_sugar_g_per_100,
      p.sodium_mg_per_100,
      (
        similarity(p.normalized_name, norm.q) * 0.60
        + CASE
            WHEN query_embedding IS NOT NULL AND p.embedding IS NOT NULL
            THEN (1.0 - (p.embedding <=> query_embedding)) * 0.30
            ELSE 0.0
          END
        + (p.quality_score::double precision / 1000.0)
      ) AS score
    FROM off_odbl.products p, norm
    WHERE p.normalized_name % norm.q
       OR p.normalized_name LIKE '%' || norm.q || '%'
       OR (query_embedding IS NOT NULL AND p.embedding IS NOT NULL)
    ORDER BY score DESC
    LIMIT result_limit
  )
  SELECT * FROM (
    SELECT * FROM curated_matches
    UNION ALL
    SELECT * FROM off_matches
  ) combined
  ORDER BY score DESC
  LIMIT result_limit;
$$;

-- ============================================================================
-- 3. ESQUEMA app (Datos operativos del usuario + Cumplimiento Legal Día 1)
-- ============================================================================
CREATE SCHEMA IF NOT EXISTS app;

CREATE TABLE IF NOT EXISTS app.user_profiles (
  user_id             uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  display_name        text,
  sex                 text NOT NULL CHECK (sex IN ('female', 'male')),
  birth_date          date NOT NULL,
  height_cm           numeric(5,2) NOT NULL CHECK (height_cm BETWEEN 90 AND 250),
  activity_level      text NOT NULL CHECK (activity_level IN ('sedentary', 'light', 'moderate', 'active', 'very_active')),
  goal_type           text NOT NULL CHECK (goal_type IN ('lose', 'maintain', 'gain')),
  bmr_kcal            integer NOT NULL CHECK (bmr_kcal BETWEEN 600 AND 5000),
  tdee_kcal           integer NOT NULL CHECK (tdee_kcal >= bmr_kcal),
  -- Piso de seguridad no negociable: nunca permitir metas por debajo del BMR
  daily_calorie_goal  integer NOT NULL CHECK (daily_calorie_goal >= bmr_kcal AND daily_calorie_goal <= 12000),
  protein_target_g    integer NOT NULL CHECK (protein_target_g >= 20),
  carbs_target_g      integer NOT NULL CHECK (carbs_target_g >= 20),
  fat_target_g        integer NOT NULL CHECK (fat_target_g >= 15),
  fiber_target_g      integer NOT NULL DEFAULT 28 CHECK (fiber_target_g >= 5),
  added_sugar_limit_g integer NOT NULL DEFAULT 36 CHECK (added_sugar_limit_g >= 0),
  sodium_limit_mg     integer NOT NULL DEFAULT 2300 CHECK (sodium_limit_mg >= 500),
  water_goal_ml       integer NOT NULL DEFAULT 2500 CHECK (water_goal_ml BETWEEN 500 AND 8000),
  theme_preference    text NOT NULL DEFAULT 'system' CHECK (theme_preference IN ('light', 'dark', 'system')),
  timezone            text NOT NULL DEFAULT 'America/Mexico_City',
  plan_tier           text NOT NULL DEFAULT 'free' CHECK (plan_tier IN ('free', 'premium', 'family')),
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now()
);

DROP TRIGGER IF EXISTS trg_user_profiles_updated ON app.user_profiles;
CREATE TRIGGER trg_user_profiles_updated
  BEFORE UPDATE ON app.user_profiles
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- Cumplimiento NLFPDPPP 2025 (autoridad SABG) — consentimiento expreso para datos sensibles
CREATE TABLE IF NOT EXISTS app.user_consents (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id         uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  consent_type    text NOT NULL CHECK (consent_type IN ('privacy_notice', 'sensitive_health_data', 'ai_paid_tier')),
  policy_version  text NOT NULL,
  granted         boolean NOT NULL,
  granted_at      timestamptz NOT NULL DEFAULT now(),
  revoked_at      timestamptz,
  client_meta     jsonb NOT NULL DEFAULT '{}'::jsonb
);

CREATE INDEX IF NOT EXISTS idx_user_consents_lookup
  ON app.user_consents (user_id, consent_type, granted_at DESC);

CREATE TABLE IF NOT EXISTS app.user_custom_foods (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id                uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  client_id              uuid,
  name                   text NOT NULL,
  barcode                text,
  base_unit              text NOT NULL DEFAULT 'g' CHECK (base_unit IN ('g', 'ml')),
  default_serving_grams  numeric(8,2) NOT NULL DEFAULT 100 CHECK (default_serving_grams > 0),
  kcal_per_100           numeric(8,2) NOT NULL CHECK (kcal_per_100 >= 0 AND kcal_per_100 <= 950),
  protein_g_per_100      numeric(7,2) NOT NULL DEFAULT 0,
  carbs_g_per_100        numeric(7,2) NOT NULL DEFAULT 0,
  fat_g_per_100          numeric(7,2) NOT NULL DEFAULT 0,
  fiber_g_per_100        numeric(7,2) NOT NULL DEFAULT 0,
  added_sugar_g_per_100  numeric(7,2) NOT NULL DEFAULT 0,
  sodium_mg_per_100      numeric(9,2) NOT NULL DEFAULT 0,
  source_badge           text NOT NULL DEFAULT 'comunidad' CHECK (source_badge IN ('ocr', 'comunidad')),
  deleted_at             timestamptz,
  created_at             timestamptz NOT NULL DEFAULT now(),
  updated_at             timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, client_id)
);

CREATE TABLE IF NOT EXISTS app.user_recipes (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  name         text NOT NULL,
  servings     numeric(6,2) NOT NULL DEFAULT 1 CHECK (servings > 0),
  is_favorite  boolean NOT NULL DEFAULT false,
  deleted_at   timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS app.user_recipe_items (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  recipe_id      uuid NOT NULL REFERENCES app.user_recipes(id) ON DELETE CASCADE,
  food_name      text NOT NULL,
  source_schema  text NOT NULL CHECK (source_schema IN ('nutrition', 'off_odbl', 'custom', 'manual')),
  source_food_id text,
  grams          numeric(8,2) NOT NULL CHECK (grams > 0),
  kcal           numeric(8,2) NOT NULL CHECK (kcal >= 0),
  protein_g      numeric(7,2) NOT NULL DEFAULT 0,
  carbs_g        numeric(7,2) NOT NULL DEFAULT 0,
  fat_g          numeric(7,2) NOT NULL DEFAULT 0,
  fiber_g        numeric(7,2) NOT NULL DEFAULT 0,
  added_sugar_g  numeric(7,2) NOT NULL DEFAULT 0,
  sodium_mg      numeric(9,2) NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS app.meal_logs (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id             uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  client_mutation_id  uuid NOT NULL,
  local_date          date NOT NULL,
  category            text NOT NULL CHECK (category IN ('desayuno', 'comida', 'cena', 'snack')),
  entry_method        text NOT NULL CHECK (entry_method IN ('barcode', 'photo_ai', 'voice_ai', 'text_ai', 'search', 'manual', 'recipe', 'copy')),
  is_favorite         boolean NOT NULL DEFAULT false,
  logged_at           timestamptz NOT NULL DEFAULT now(),
  deleted_at          timestamptz,
  updated_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, client_mutation_id)
);

CREATE INDEX IF NOT EXISTS idx_meal_logs_user_date
  ON app.meal_logs (user_id, local_date DESC)
  WHERE deleted_at IS NULL;

CREATE TABLE IF NOT EXISTS app.meal_log_items (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  meal_log_id       uuid NOT NULL REFERENCES app.meal_logs(id) ON DELETE CASCADE,
  food_name         text NOT NULL,
  source_schema     text NOT NULL CHECK (source_schema IN ('nutrition', 'off_odbl', 'custom', 'manual', 'recipe')),
  source_food_id    text,
  source_badge      text NOT NULL CHECK (source_badge IN ('usda', 'nutriologo', 'ocr', 'comunidad')),
  quantity          numeric(8,2) NOT NULL CHECK (quantity > 0),
  unit              text NOT NULL DEFAULT 'g',
  grams_resolved    numeric(8,2) NOT NULL CHECK (grams_resolved > 0),
  cooking_method    text NOT NULL DEFAULT 'otro'
    CHECK (cooking_method IN ('crudo', 'hervido', 'plancha', 'asado', 'frito', 'otro')),
  hidden_modifiers  jsonb NOT NULL DEFAULT '[]'::jsonb,
  calories_kcal     integer NOT NULL CHECK (calories_kcal >= 0),
  protein_g         numeric(7,2) NOT NULL DEFAULT 0,
  carbs_g           numeric(7,2) NOT NULL DEFAULT 0,
  fat_g             numeric(7,2) NOT NULL DEFAULT 0,
  fiber_g           numeric(7,2) NOT NULL DEFAULT 0,
  added_sugar_g     numeric(7,2) NOT NULL DEFAULT 0,
  sodium_mg         numeric(9,2) NOT NULL DEFAULT 0,
  ai_confidence     numeric(4,3)
);

CREATE INDEX IF NOT EXISTS idx_meal_log_items_meal ON app.meal_log_items (meal_log_id);

CREATE TABLE IF NOT EXISTS app.water_logs (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id             uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  client_mutation_id  uuid NOT NULL,
  local_date          date NOT NULL,
  amount_ml           integer NOT NULL CHECK (amount_ml > 0 AND amount_ml <= 5000),
  logged_at           timestamptz NOT NULL DEFAULT now(),
  deleted_at          timestamptz,
  UNIQUE (user_id, client_mutation_id)
);

CREATE INDEX IF NOT EXISTS idx_water_logs_user_date
  ON app.water_logs (user_id, local_date DESC)
  WHERE deleted_at IS NULL;

CREATE TABLE IF NOT EXISTS app.weight_logs (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  local_date   date NOT NULL,
  weight_kg    numeric(5,2) NOT NULL CHECK (weight_kg BETWEEN 25 AND 350),
  logged_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, local_date)
);

CREATE INDEX IF NOT EXISTS idx_weight_logs_user_date
  ON app.weight_logs (user_id, local_date DESC);

CREATE TABLE IF NOT EXISTS app.ai_usage_logs (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id             uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  local_date          date NOT NULL,
  input_type          text NOT NULL CHECK (input_type IN ('photo', 'voice', 'text')),
  provider            text NOT NULL CHECK (provider IN ('gemini', 'openai')),
  model               text NOT NULL,
  input_tokens        integer NOT NULL DEFAULT 0,
  output_tokens       integer NOT NULL DEFAULT 0,
  estimated_cost_usd  numeric(10,6) NOT NULL DEFAULT 0,
  latency_ms          integer NOT NULL DEFAULT 0,
  overall_confidence  numeric(4,3),
  created_at          timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_ai_usage_user_date
  ON app.ai_usage_logs (user_id, local_date);

-- Registro auditable para cumplimiento de /delete-account (sin conservar PII tras purgar)
CREATE TABLE IF NOT EXISTS app.account_deletion_requests (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id_hash     text NOT NULL,
  channel          text NOT NULL CHECK (channel IN ('in_app', 'web_public')),
  status           text NOT NULL CHECK (status IN ('pending_verification', 'completed', 'failed')),
  requested_at     timestamptz NOT NULL DEFAULT now(),
  completed_at     timestamptz
);

-- ============================================================================
-- 4. ROW LEVEL SECURITY (RLS)
-- ============================================================================
ALTER TABLE off_odbl.products ENABLE ROW LEVEL SECURITY;
ALTER TABLE nutrition.foods ENABLE ROW LEVEL SECURITY;
ALTER TABLE nutrition.food_portions ENABLE ROW LEVEL SECURITY;
ALTER TABLE nutrition.food_barcodes ENABLE ROW LEVEL SECURITY;
ALTER TABLE nutrition.cooking_yield_factors ENABLE ROW LEVEL SECURITY;
ALTER TABLE nutrition.hidden_calorie_modifiers ENABLE ROW LEVEL SECURITY;
ALTER TABLE nutrition.food_reports ENABLE ROW LEVEL SECURITY;

ALTER TABLE app.user_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.user_consents ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.user_custom_foods ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.user_recipes ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.user_recipe_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.meal_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.meal_log_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.water_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.weight_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.ai_usage_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.account_deletion_requests ENABLE ROW LEVEL SECURITY;

-- Lectura de catálogos para usuarios autenticados
CREATE POLICY "read_off_products" ON off_odbl.products FOR SELECT TO authenticated USING (true);
CREATE POLICY "read_nutrition_foods" ON nutrition.foods FOR SELECT TO authenticated USING (true);
CREATE POLICY "read_nutrition_portions" ON nutrition.food_portions FOR SELECT TO authenticated USING (true);
CREATE POLICY "read_nutrition_barcodes" ON nutrition.food_barcodes FOR SELECT TO authenticated USING (true);
CREATE POLICY "read_cooking_factors" ON nutrition.cooking_yield_factors FOR SELECT TO authenticated USING (true);
CREATE POLICY "read_hidden_modifiers" ON nutrition.hidden_calorie_modifiers FOR SELECT TO authenticated USING (true);

-- Reportes: el usuario ve y crea los suyos
CREATE POLICY "own_food_reports_insert" ON nutrition.food_reports
  FOR INSERT TO authenticated WITH CHECK (auth.uid() = reporter_user_id);
CREATE POLICY "own_food_reports_select" ON nutrition.food_reports
  FOR SELECT TO authenticated USING (auth.uid() = reporter_user_id);

-- Datos del usuario aislados por auth.uid()
CREATE POLICY "own_profile" ON app.user_profiles
  FOR ALL TO authenticated USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);
CREATE POLICY "own_consents" ON app.user_consents
  FOR ALL TO authenticated USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);
CREATE POLICY "own_custom_foods" ON app.user_custom_foods
  FOR ALL TO authenticated USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);
CREATE POLICY "own_recipes" ON app.user_recipes
  FOR ALL TO authenticated USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);
CREATE POLICY "own_recipe_items" ON app.user_recipe_items
  FOR ALL TO authenticated
  USING (EXISTS (SELECT 1 FROM app.user_recipes r WHERE r.id = recipe_id AND r.user_id = auth.uid()))
  WITH CHECK (EXISTS (SELECT 1 FROM app.user_recipes r WHERE r.id = recipe_id AND r.user_id = auth.uid()));
CREATE POLICY "own_meal_logs" ON app.meal_logs
  FOR ALL TO authenticated USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);
CREATE POLICY "own_meal_log_items" ON app.meal_log_items
  FOR ALL TO authenticated
  USING (EXISTS (SELECT 1 FROM app.meal_logs m WHERE m.id = meal_log_id AND m.user_id = auth.uid()))
  WITH CHECK (EXISTS (SELECT 1 FROM app.meal_logs m WHERE m.id = meal_log_id AND m.user_id = auth.uid()));
CREATE POLICY "own_water_logs" ON app.water_logs
  FOR ALL TO authenticated USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);
CREATE POLICY "own_weight_logs" ON app.weight_logs
  FOR ALL TO authenticated USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);
CREATE POLICY "own_ai_usage" ON app.ai_usage_logs
  FOR SELECT TO authenticated USING (auth.uid() = user_id);
