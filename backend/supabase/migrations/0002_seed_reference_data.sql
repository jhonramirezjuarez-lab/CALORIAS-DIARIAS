-- ============================================================================
-- Migración 0002: Datos semilla deterministas (Capa 2 — 0 tokens LLM)
-- Modificadores de calorías ocultas, factores de cocción y base inicial MX/USDA
-- ============================================================================

-- 1. Modificadores deterministas para banderas de "calorías ocultas"
INSERT INTO nutrition.hidden_calorie_modifiers
  (flag_code, option_code, label_mx, default_grams, kcal, protein_g, carbs_g, fat_g, fiber_g, added_sugar_g, sodium_mg, sort_order)
VALUES
  ('aceite', 'aceite_ninguno', 'Sin aceite añadido', 0, 0, 0, 0, 0, 0, 0, 0, 1),
  ('aceite', 'aceite_1_cdita', '1 cucharadita de aceite (5 g)', 5, 44, 0, 0, 5.0, 0, 0, 0, 2),
  ('aceite', 'aceite_1_cda', '1 cucharada de aceite (14 g)', 14, 124, 0, 0, 14.0, 0, 0, 0, 3),

  ('mantequilla', 'mantequilla_ninguna', 'Sin mantequilla', 0, 0, 0, 0, 0, 0, 0, 0, 1),
  ('mantequilla', 'mantequilla_1_cdita', '1 cucharadita de mantequilla (5 g)', 5, 36, 0, 0, 4.1, 0, 0, 32, 2),
  ('mantequilla', 'mantequilla_1_cda', '1 cucharada de mantequilla (14 g)', 14, 100, 0.1, 0, 11.4, 0, 0, 90, 3),

  ('salsa', 'salsa_verde_roja_2cdas', 'Salsa casera verde/roja (2 cdas / 30 g)', 30, 12, 0.4, 2.2, 0.2, 0.6, 0, 165, 1),
  ('salsa', 'salsa_cremosa_2cdas', 'Aderezo o salsa cremosa (2 cdas / 30 g)', 30, 95, 0.4, 2.1, 9.5, 0.1, 1.2, 240, 2),
  ('salsa', 'guacamole_2cdas', 'Guacamole (2 cdas / 30 g)', 30, 48, 0.6, 2.6, 4.4, 2.0, 0, 75, 3),

  ('azucar_en_bebida', 'bebida_sin_azucar', 'Sin azúcar añadida', 0, 0, 0, 0, 0, 0, 0, 0, 1),
  ('azucar_en_bebida', 'azucar_1_cdita', '1 cucharadita de azúcar (5 g)', 5, 20, 0, 5.0, 0, 0, 5.0, 0, 2),
  ('azucar_en_bebida', 'azucar_2_cdas', 'Endulzada normal (2 cdas / 20 g)', 20, 78, 0, 20.0, 0, 0, 20.0, 0, 3),

  ('tipo_de_leche', 'leche_entera_240ml', 'Leche entera (1 taza / 240 ml)', 240, 146, 7.7, 11.5, 7.9, 0, 0, 103, 1),
  ('tipo_de_leche', 'leche_light_240ml', 'Leche descremada / light (240 ml)', 240, 82, 8.2, 12.0, 0.2, 0, 0, 101, 2),
  ('tipo_de_leche', 'bebida_almendra_sin_azucar', 'Bebida de almendra sin azúcar (240 ml)', 240, 32, 1.0, 1.0, 2.6, 0.5, 0, 150, 3)
ON CONFLICT (option_code) DO NOTHING;

-- 2. Factores de cocción deterministas
INSERT INTO nutrition.cooking_yield_factors (cooking_method, food_group, yield_factor, fat_absorption_g_100g, notes)
VALUES
  ('crudo', 'general', 1.000, 0.00, 'Sin cambio por cocción'),
  ('hervido', 'general', 1.000, 0.00, 'Base cocida estándar'),
  ('plancha', 'general', 1.000, 1.50, 'Ligera película antiadherente opcional'),
  ('asado', 'general', 1.000, 0.00, 'Cocción seca sin grasa añadida'),
  ('frito', 'general', 1.000, 6.00, 'Absorción estimada por fritura'),
  ('otro', 'general', 1.000, 0.00, 'Preparación estándar')
ON CONFLICT (cooking_method, food_group) DO NOTHING;

-- 3. Muestra inicial curada MX + USDA (para desarrollo/pruebas; la ingesta masiva >=1M carga el resto)
INSERT INTO nutrition.foods
  (id, source_layer, source_badge, external_ref, canonical_name, normalized_name, synonyms, category_group, is_composite_dish, base_unit, kcal_per_100, protein_g_per_100, carbs_g_per_100, fat_g_per_100, fiber_g_per_100, added_sugar_g_per_100, sodium_mg_per_100, default_cooking_method)
VALUES
  ('11111111-1111-1111-1111-111111111001', 'mx_curated', 'nutriologo', 'MX-SMAE-001', 'Taco al pastor (con tortilla de maíz)', 'taco al pastor con tortilla de maiz', ARRAY['tacos al pastor', 'taco de pastor'], 'antojitos_mx', true, 'g', 225, 13.5, 22.0, 9.2, 2.5, 0.4, 380, 'asado'),
  ('11111111-1111-1111-1111-111111111002', 'mx_curated', 'nutriologo', 'MX-SMAE-002', 'Agua de horchata tradicional', 'agua de horchata tradicional', ARRAY['agua de horchata', 'horchata'], 'bebidas_mx', true, 'ml', 54, 0.6, 11.4, 0.7, 0.1, 8.5, 15, 'otro'),
  ('11111111-1111-1111-1111-111111111003', 'mx_curated', 'nutriologo', 'MX-INCMNSZ-010', 'Tortilla de maíz', 'tortilla de maiz', ARRAY['tortillas', 'tortilla taquera'], 'cereales_mx', false, 'g', 218, 5.7, 44.6, 2.8, 6.3, 0, 45, 'plancha'),
  ('11111111-1111-1111-1111-111111111004', 'mx_curated', 'nutriologo', 'MX-INCMNSZ-024', 'Frijoles negros cocidos (sin caldo)', 'frijoles negros cocidos sin caldo', ARRAY['frijoles', 'frijol negro'], 'leguminosas', false, 'g', 132, 8.9, 23.7, 0.5, 8.7, 0, 2, 'hervido'),
  ('11111111-1111-1111-1111-111111111005', 'usda_fdc', 'usda', 'USDA-171077', 'Pechuga de pollo cocida sin piel', 'pechuga de pollo cocida sin piel', ARRAY['pollo', 'pechuga a la plancha'], 'carnes_aves', false, 'g', 165, 31.0, 0.0, 3.6, 0.0, 0, 74, 'plancha'),
  ('11111111-1111-1111-1111-111111111006', 'usda_fdc', 'usda', 'USDA-171287', 'Huevo entero cocido', 'huevo entero cocido', ARRAY['huevo', 'huevos'], 'huevo', false, 'g', 155, 12.6, 1.1, 10.6, 0.0, 0, 124, 'hervido'),
  ('11111111-1111-1111-1111-111111111007', 'usda_fdc', 'usda', 'USDA-168878', 'Arroz blanco cocido', 'arroz blanco cocido', ARRAY['arroz', 'arroz cocido'], 'cereales', false, 'g', 130, 2.7, 28.2, 0.3, 0.4, 0, 1, 'hervido'),
  ('11111111-1111-1111-1111-111111111008', 'usda_fdc', 'usda', 'USDA-173944', 'Plátano', 'platano', ARRAY['banana', 'platano tabasco'], 'frutas', false, 'g', 89, 1.1, 22.8, 0.3, 2.6, 0, 1, 'crudo'),
  ('11111111-1111-1111-1111-111111111009', 'usda_fdc', 'usda', 'USDA-171705', 'Aguacate', 'aguacate', ARRAY['palta', 'aguacate hass'], 'grasas', false, 'g', 160, 2.0, 8.5, 14.7, 6.7, 0, 7, 'crudo'),
  ('11111111-1111-1111-1111-111111111010', 'usda_fdc', 'usda', 'USDA-173904', 'Avena en hojuelas', 'avena en hojuelas', ARRAY['avena', 'ojuelas de avena'], 'cereales', false, 'g', 389, 16.9, 66.3, 6.9, 10.6, 0, 2, 'crudo')
ON CONFLICT (id) DO NOTHING;

INSERT INTO nutrition.food_portions (food_id, unit_name, label_mx, grams_equivalent, is_default)
VALUES
  ('11111111-1111-1111-1111-111111111001', 'pieza', '1 taco regular (75 g)', 75, true),
  ('11111111-1111-1111-1111-111111111001', 'orden', 'Orden de 3 tacos (225 g)', 225, false),
  ('11111111-1111-1111-1111-111111111002', 'vaso', 'Vaso chico (250 ml)', 250, true),
  ('11111111-1111-1111-1111-111111111002', 'taza', 'Vaso grande / 1/2 L (500 ml)', 500, false),
  ('11111111-1111-1111-1111-111111111003', 'pieza', '1 tortilla de maíz (30 g)', 30, true),
  ('11111111-1111-1111-1111-111111111004', 'taza', '1/2 taza cocida (90 g)', 90, true),
  ('11111111-1111-1111-1111-111111111006', 'pieza', '1 pieza mediana (50 g)', 50, true),
  ('11111111-1111-1111-1111-111111111007', 'taza', '1 taza cocida (158 g)', 158, true),
  ('11111111-1111-1111-1111-111111111008', 'pieza', '1 pieza mediana (118 g)', 118, true),
  ('11111111-1111-1111-1111-111111111009', 'pieza', '1/2 pieza (75 g)', 75, true)
ON CONFLICT DO NOTHING;
