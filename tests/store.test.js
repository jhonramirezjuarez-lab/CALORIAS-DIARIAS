const test = require('node:test');
const assert = require('node:assert/strict');
const Store = require('../store.js');

function createMemoryStorage() {
  const map = new Map();
  return {
    getItem(key) {
      return map.has(key) ? map.get(key) : null;
    },
    setItem(key, value) {
      map.set(key, String(value));
    },
    removeItem(key) {
      map.delete(key);
    }
  };
}

test('toLocalDateKey and shiftDateKey handle calendar dates safely', () => {
  const d = new Date(2026, 11, 8, 23, 50, 0);
  assert.equal(Store.toLocalDateKey(d), '2026-12-08');
  assert.equal(Store.shiftDateKey('2026-12-08', -1), '2026-12-07');
  assert.equal(Store.shiftDateKey('2026-03-01', -1), '2026-02-28');
  assert.equal(Store.isValidDateKey('2026-02-29'), false);
  assert.equal(Store.isValidDateKey('2024-02-29'), true);
});

test('setDailyGoal validates and updates goal', () => {
  const initial = Store.createEmptyState();
  assert.equal(initial.dailyGoal, 2000);

  const updated = Store.setDailyGoal(initial, 1850);
  assert.equal(updated.dailyGoal, 1850);

  assert.throws(() => Store.setDailyGoal(initial, 50));
  assert.throws(() => Store.setDailyGoal(initial, 1800.5));
});

test('addMeal, updateMeal, deleteMeal, and restoreMeal work across days', () => {
  const storage = createMemoryStorage();
  let state = Store.loadState(storage);

  state = Store.addMeal(state, '2026-12-08', {
    id: 'm1',
    name: 'Avena con fruta',
    calories: 350,
    category: 'desayuno'
  });
  state = Store.addMeal(state, '2026-12-08', {
    id: 'm2',
    name: 'Pollo con arroz',
    calories: 650,
    category: 'comida'
  });
  state = Store.addMeal(state, '2026-12-07', {
    id: 'm3',
    name: 'Ensalada César',
    calories: 420,
    category: 'cena'
  });

  state = Store.updateMeal(state, '2026-12-08', 'm1', {
    name: 'Avena con plátano',
    calories: 410,
    category: 'desayuno'
  });

  Store.saveState(storage, state);
  const reloaded = Store.loadState(storage);

  const todaySummary = Store.summarizeDay(reloaded, '2026-12-08');
  assert.equal(todaySummary.totalCalories, 1060);
  assert.equal(todaySummary.remaining, 940);
  assert.equal(todaySummary.byCategory.desayuno, 410);
  assert.equal(todaySummary.byCategory.comida, 650);
  assert.equal(todaySummary.status, 'normal');

  const del = Store.deleteMeal(reloaded, '2026-12-08', 'm2');
  assert.equal(del.removed.id, 'm2');
  assert.equal(Store.summarizeDay(del.state, '2026-12-08').totalCalories, 410);

  const restored = Store.restoreMeal(del.state, '2026-12-08', del.removed, 1);
  assert.equal(Store.getMealsForDate(restored, '2026-12-08').length, 2);

  const history = Store.getHistorySummaries(restored);
  assert.deepEqual(history.map((h) => h.dateKey), ['2026-12-08', '2026-12-07']);
});

test('summarizeDay reports warning and over thresholds accurately', () => {
  let state = Store.setDailyGoal(Store.createEmptyState(), 1000);
  state = Store.addMeal(state, '2026-12-08', {
    id: 'm1',
    name: 'Comida fuerte',
    calories: 850,
    category: 'comida'
  });

  const warn = Store.summarizeDay(state, '2026-12-08');
  assert.equal(warn.status, 'warning');
  assert.equal(warn.rawPercent, 85);

  state = Store.addMeal(state, '2026-12-08', {
    id: 'm2',
    name: 'Postre',
    calories: 300,
    category: 'snack'
  });

  const over = Store.summarizeDay(state, '2026-12-08');
  assert.equal(over.status, 'over');
  assert.equal(over.isOver, true);
  assert.equal(over.overBy, 150);
  assert.equal(over.barPercent, 100);
});

test('loadState gracefully recovers from corrupted JSON in localStorage', () => {
  const storage = createMemoryStorage();
  storage.setItem(Store.STORAGE_KEY, '{corrupted_json');
  const recovered = Store.loadState(storage);
  assert.equal(recovered.dailyGoal, 2000);
  assert.deepEqual(recovered.days, {});
});

test('calculateCaloriesFromGrams and searchFoodCatalog work accurately', () => {
  assert.equal(Store.calculateCaloriesFromGrams(150, 165), 248);
  assert.equal(Store.calculateCaloriesFromGrams(0, 165), 0);
  assert.equal(Store.calculateCaloriesFromGrams(5, 18), 1);

  const bananaMatches = Store.searchFoodCatalog('platano', []);
  assert.equal(bananaMatches[0].name, 'Plátano');
  assert.equal(bananaMatches[0].kcalPer100g, 89);

  const customMatches = Store.searchFoodCatalog('chilaquiles', [
    { name: 'Chilaquiles verdes', kcalPer100g: 195 }
  ]);
  assert.equal(customMatches[0].name, 'Chilaquiles verdes');
  assert.equal(customMatches[0].isCustom, true);
});

test('addMeal and updateMeal support grams mode and customFoods persistence', () => {
  const storage = createMemoryStorage();
  let state = Store.loadState(storage);

  state = Store.addMeal(state, '2026-12-08', {
    id: 'g1',
    entryMode: 'grams',
    name: 'Chilaquiles verdes',
    grams: 220,
    kcalPer100g: 195,
    category: 'desayuno'
  });

  let meals = Store.getMealsForDate(state, '2026-12-08');
  assert.equal(meals[0].calories, 429);
  assert.equal(meals[0].grams, 220);
  assert.equal(meals[0].kcalPer100g, 195);
  assert.equal(state.customFoods.length, 1);
  assert.equal(state.customFoods[0].name, 'Chilaquiles verdes');

  // Updating to manual mode removes grams metadata and preserves manual calories
  state = Store.updateMeal(state, '2026-12-08', 'g1', {
    entryMode: 'manual',
    name: 'Chilaquiles verdes',
    calories: 500,
    category: 'desayuno'
  });

  Store.saveState(storage, state);
  const reloaded = Store.loadState(storage);
  meals = Store.getMealsForDate(reloaded, '2026-12-08');
  assert.equal(meals[0].calories, 500);
  assert.equal(meals[0].grams, undefined);
  assert.equal(reloaded.customFoods[0].kcalPer100g, 195);
});
