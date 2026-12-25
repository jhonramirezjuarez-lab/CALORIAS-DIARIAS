import { ACTIVITY_OPTIONS, GOAL_OPTIONS, MX_SYNONYMS } from './constants.js';

export function toLocalDateKey(date = new Date()) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function parseLocalDate(dateKey) {
  const [y, m, d] = dateKey.split('-').map(Number);
  return new Date(y, m - 1, d);
}

export function shiftDateKey(dateKey, deltaDays) {
  const d = parseLocalDate(dateKey);
  d.setDate(d.getDate() + deltaDays);
  return toLocalDateKey(d);
}

export function normalizeMxText(text) {
  if (typeof text !== 'string') return '';
  return text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

export function calculateBmrMifflinStJeor({ sex, weightKg, heightCm, ageYears }) {
  const base = 10 * Number(weightKg) + 6.25 * Number(heightCm) - 5 * Number(ageYears);
  const raw = sex === 'male' ? base + 5 : base - 161;
  return Math.max(600, Math.round(raw));
}

export function calculateAgeYears(birthDateStr, refDate = new Date()) {
  const [y, m, d] = birthDateStr.split('-').map(Number);
  let age = refDate.getFullYear() - y;
  const monthDiff = refDate.getMonth() + 1 - m;
  if (monthDiff < 0 || (monthDiff === 0 && refDate.getDate() < d)) {
    age -= 1;
  }
  return age;
}

export function calculateGoalsWithBmrFloor({
  sex,
  birthDate,
  heightCm,
  weightKg,
  activityLevel,
  goalType,
  manualCalorieGoal = null,
  proteinPct = 30,
  carbsPct = 40,
  fatPct = 30,
  waterGoalMl = 2500,
}) {
  const ageYears = calculateAgeYears(birthDate);
  if (ageYears < 13 || ageYears > 110) {
    throw new Error('La edad debe estar entre 13 y 110 años.');
  }
  if (proteinPct + carbsPct + fatPct !== 100) {
    throw new Error('Los porcentajes de macros deben sumar 100%.');
  }

  const bmrKcal = calculateBmrMifflinStJeor({ sex, weightKg, heightCm, ageYears });
  const activity = ACTIVITY_OPTIONS.find((a) => a.id === activityLevel) || ACTIVITY_OPTIONS[2];
  const goalOpt = GOAL_OPTIONS.find((g) => g.id === goalType) || GOAL_OPTIONS[1];
  const tdeeKcal = Math.round(bmrKcal * activity.factor);

  const desired = manualCalorieGoal !== null && manualCalorieGoal !== '' ? Number(manualCalorieGoal) : tdeeKcal + goalOpt.delta;
  const clampedToBmr = desired < bmrKcal;
  const dailyCalorieGoal = Math.max(bmrKcal, Math.round(desired));

  return {
    bmr_kcal: bmrKcal,
    tdee_kcal: tdeeKcal,
    daily_calorie_goal: dailyCalorieGoal,
    clamped_to_bmr: clampedToBmr,
    safety_note: clampedToBmr
      ? `Por seguridad clínica, ajustamos tu meta al piso mínimo de tu gasto basal estimado (${bmrKcal} kcal).`
      : null,
    protein_target_g: Math.max(20, Math.round((dailyCalorieGoal * (proteinPct / 100)) / 4)),
    carbs_target_g: Math.max(20, Math.round((dailyCalorieGoal * (carbsPct / 100)) / 4)),
    fat_target_g: Math.max(15, Math.round((dailyCalorieGoal * (fatPct / 100)) / 9)),
    fiber_target_g: Math.max(20, Math.round((dailyCalorieGoal / 1000) * 14)),
    added_sugar_limit_g: Math.max(15, Math.round((dailyCalorieGoal * 0.1) / 4)),
    sodium_limit_mg: 2300,
    water_goal_ml: Number(waterGoalMl) || 2500,
  };
}

export function computeProportionalWaterTarget(dailyGoalMl, localHour, startHour = 7, endHour = 22) {
  if (localHour <= startHour) return 0;
  if (localHour >= endHour) return dailyGoalMl;
  return Math.round(dailyGoalMl * ((localHour - startHour) / (endHour - startHour)));
}

export function calculateWeightTrend(entries) {
  if (!Array.isArray(entries) || entries.length === 0) {
    return { points: [], latestWeight: null, avg7d: null, avg14d: null, delta14d: null };
  }

  const ordered = entries
    .slice()
    .sort((a, b) => a.local_date.localeCompare(b.local_date));

  const points = ordered.map((row, idx) => {
    const rowDate = parseLocalDate(row.local_date);
    const w7 = new Date(rowDate);
    w7.setDate(w7.getDate() - 6);
    const w14 = new Date(rowDate);
    w14.setDate(w14.getDate() - 13);

    const w7Key = toLocalDateKey(w7);
    const w14Key = toLocalDateKey(w14);

    const vals7 = ordered.slice(0, idx + 1).filter((r) => r.local_date >= w7Key).map((r) => Number(r.weight_kg));
    const vals14 = ordered.slice(0, idx + 1).filter((r) => r.local_date >= w14Key).map((r) => Number(r.weight_kg));

    return {
      local_date: row.local_date,
      weight_kg: Number(row.weight_kg),
      moving_avg_7d: Math.round((vals7.reduce((s, v) => s + v, 0) / vals7.length) * 100) / 100,
      moving_avg_14d: Math.round((vals14.reduce((s, v) => s + v, 0) / vals14.length) * 100) / 100,
    };
  });

  const latest = points[points.length - 1];
  const delta14d = points.length >= 2
    ? Math.round((latest.moving_avg_14d - points[0].moving_avg_14d) * 100) / 100
    : 0;

  return {
    points,
    latestWeight: latest.weight_kg,
    avg7d: latest.moving_avg_7d,
    avg14d: latest.moving_avg_14d,
    delta14d,
  };
}

export function resolveQuantityToGrams(quantity, unit, portions = []) {
  const q = Number(quantity);
  if (!Number.isFinite(q) || q <= 0) return 0;
  const u = (unit || 'g').toLowerCase().trim();
  if (['g', 'gr', 'gramo', 'gramos', 'ml'].includes(u)) {
    return Math.round(q * 100) / 100;
  }
  const match = (portions || []).find((p) => p.unit_name.toLowerCase() === u);
  if (match) {
    return Math.round(q * Number(match.grams_equivalent) * 100) / 100;
  }
  const defaults = {
    cucharada: 15,
    cda: 15,
    cdita: 5,
    taza: 240,
    vaso: 250,
    pieza: 100,
    rebanada: 30,
    plato: 250,
    orden: 200,
  };
  return Math.round(q * (defaults[u] || 100) * 100) / 100;
}

export function computeItemNutrients({
  grams,
  food,
  cookingMethod = 'otro',
  selectedModifiers = [],
}) {
  const ratio = Math.max(0, Number(grams)) / 100;
  const hasOilMod = selectedModifiers.some((m) => m.flag_code === 'aceite');
  const absorbedFat = cookingMethod === 'frito' && !hasOilMod ? 6.0 * ratio : 0;

  let kcal = Number(food.kcal_per_100 || 0) * ratio + absorbedFat * 9;
  let protein = Number(food.protein_g_per_100 || 0) * ratio;
  let carbs = Number(food.carbs_g_per_100 || 0) * ratio;
  let fat = Number(food.fat_g_per_100 || 0) * ratio + absorbedFat;
  let fiber = Number(food.fiber_g_per_100 || 0) * ratio;
  let sugar = Number(food.added_sugar_g_per_100 || 0) * ratio;
  let sodium = Number(food.sodium_mg_per_100 || 0) * ratio;

  for (const mod of selectedModifiers) {
    const n = mod.nutrients || mod;
    kcal += Number(n.calories_kcal ?? n.kcal ?? 0);
    protein += Number(n.protein_g || 0);
    carbs += Number(n.carbs_g || 0);
    fat += Number(n.fat_g || 0);
    fiber += Number(n.fiber_g || 0);
    sugar += Number(n.added_sugar_g || 0);
    sodium += Number(n.sodium_mg || 0);
  }

  return {
    calories_kcal: Math.max(0, Math.round(kcal)),
    protein_g: Math.round(protein * 10) / 10,
    carbs_g: Math.round(carbs * 10) / 10,
    fat_g: Math.round(fat * 10) / 10,
    fiber_g: Math.round(fiber * 10) / 10,
    added_sugar_g: Math.round(sugar * 10) / 10,
    sodium_mg: Math.round(sodium),
  };
}

export function searchOfflineCatalog(query, catalog = [], customFoods = []) {
  const normQ = normalizeMxText(query);
  const queries = [normQ];
  for (const token of normQ.split(' ')) {
    for (const syn of MX_SYNONYMS[token] || []) {
      queries.push(normQ.replace(token, syn));
    }
  }

  const combined = [
    ...customFoods.map((f) => ({
      source_schema: 'custom',
      food_id: f.id,
      source_layer: 'custom',
      source_badge: f.source_badge || 'comunidad',
      display_name: f.name,
      synonyms: [],
      base_unit: f.base_unit || 'g',
      kcal_per_100: Number(f.kcal_per_100),
      protein_g_per_100: Number(f.protein_g_per_100 || 0),
      carbs_g_per_100: Number(f.carbs_g_per_100 || 0),
      fat_g_per_100: Number(f.fat_g_per_100 || 0),
      fiber_g_per_100: Number(f.fiber_g_per_100 || 0),
      added_sugar_g_per_100: Number(f.added_sugar_g_per_100 || 0),
      sodium_mg_per_100: Number(f.sodium_mg_per_100 || 0),
      portions: [],
    })),
    ...catalog,
  ];

  if (!normQ) return combined.slice(0, 15);

  const matches = [];
  for (const item of combined) {
    const name = normalizeMxText(item.display_name);
    const syns = (item.synonyms || []).map(normalizeMxText);
    const hit = queries.some((q) => name.includes(q) || syns.some((s) => s.includes(q)));
    if (hit) {
      matches.push(item);
    }
  }
  return matches.slice(0, 20);
}
