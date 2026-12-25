import test from 'node:test';
import assert from 'node:assert/strict';
import {
  calculateGoalsWithBmrFloor,
  calculateWeightTrend,
  computeItemNutrients,
  computeProportionalWaterTarget,
  resolveQuantityToGrams,
  searchOfflineCatalog,
} from '../src/lib/nutritionCalc.js';
import { HIDDEN_MODIFIERS, STARTER_CURATED_FOODS } from '../src/lib/constants.js';

test('Mifflin-St Jeor enforces BMR safety floor', () => {
  const res = calculateGoalsWithBmrFloor({
    sex: 'female',
    birthDate: '1996-05-10',
    heightCm: 162,
    weightKg: 60,
    activityLevel: 'sedentary',
    goalType: 'lose',
    manualCalorieGoal: 850,
  });
  assert.equal(res.clamped_to_bmr, true);
  assert.equal(res.daily_calorie_goal, res.bmr_kcal);
  assert.ok(res.safety_note.includes('piso'));
});

test('proportional hydration target scales across active hours', () => {
  assert.equal(computeProportionalWaterTarget(2500, 6), 0);
  assert.equal(computeProportionalWaterTarget(2500, 14.5), 1250);
  assert.equal(computeProportionalWaterTarget(2500, 22), 2500);
});

test('weight trend calculates 7-day and 14-day smoothed averages', () => {
  const trend = calculateWeightTrend([
    { local_date: '2026-12-10', weight_kg: 61.0 },
    { local_date: '2026-12-15', weight_kg: 60.0 },
    { local_date: '2026-12-19', weight_kg: 59.5 },
  ]);
  assert.equal(trend.latestWeight, 59.5);
  assert.equal(trend.avg7d, 59.75);
  assert.equal(trend.avg14d, 60.17);
});

test('offline catalog search resolves MX synonyms and modifiers deterministically', () => {
  const avocado = searchOfflineCatalog('palta', STARTER_CURATED_FOODS, []);
  assert.equal(avocado[0].display_name, 'Aguacate');

  const taco = STARTER_CURATED_FOODS[0];
  const grams = resolveQuantityToGrams(2, 'pieza', taco.portions);
  assert.equal(grams, 150);

  const oilMod = HIDDEN_MODIFIERS.filter((m) => m.option_code === 'aceite_1_cdita');
  const totals = computeItemNutrients({
    grams,
    food: taco,
    cookingMethod: 'asado',
    selectedModifiers: oilMod,
  });
  assert.equal(totals.calories_kcal, 382);
});
