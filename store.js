(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.CalorieStore = factory();
  }
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const STORAGE_KEY = 'calorias_diarias_v1';
  const DEFAULT_GOAL = 2000;
  const MIN_GOAL = 100;
  const MAX_GOAL = 20000;
  const MAX_MEAL_CALORIES = 20000;
  const MAX_GRAMS = 10000;
  const MAX_KCAL_PER_100G = 1000;
  const MAX_CUSTOM_FOODS = 100;

  const CATEGORIES = [
    { id: 'desayuno', label: 'Desayuno' },
    { id: 'comida', label: 'Comida' },
    { id: 'cena', label: 'Cena' },
    { id: 'snack', label: 'Snack' }
  ];

  const VALID_CATEGORY_IDS = new Set(CATEGORIES.map((c) => c.id));

  // Referencia aproximada por cada 100 g de alimento
  const FOOD_CATALOG = [
    { name: 'Pechuga de pollo', kcalPer100g: 165, group: 'Proteína' },
    { name: 'Muslo de pollo sin piel', kcalPer100g: 179, group: 'Proteína' },
    { name: 'Carne molida magra', kcalPer100g: 215, group: 'Proteína' },
    { name: 'Bistec de res', kcalPer100g: 210, group: 'Proteína' },
    { name: 'Filete de pescado blanco', kcalPer100g: 128, group: 'Proteína' },
    { name: 'Salmón', kcalPer100g: 208, group: 'Proteína' },
    { name: 'Atún en agua', kcalPer100g: 116, group: 'Proteína' },
    { name: 'Huevo entero', kcalPer100g: 155, group: 'Proteína' },
    { name: 'Clara de huevo', kcalPer100g: 52, group: 'Proteína' },
    { name: 'Jamón de pavo', kcalPer100g: 104, group: 'Proteína' },
    { name: 'Camarones cocidos', kcalPer100g: 99, group: 'Proteína' },
    { name: 'Tofu firme', kcalPer100g: 76, group: 'Proteína' },

    { name: 'Arroz blanco cocido', kcalPer100g: 130, group: 'Cereal' },
    { name: 'Arroz integral cocido', kcalPer100g: 123, group: 'Cereal' },
    { name: 'Avena en hojuelas', kcalPer100g: 389, group: 'Cereal' },
    { name: 'Pasta cocida', kcalPer100g: 131, group: 'Cereal' },
    { name: 'Tortilla de maíz', kcalPer100g: 218, group: 'Cereal' },
    { name: 'Tortilla de harina', kcalPer100g: 312, group: 'Cereal' },
    { name: 'Pan integral', kcalPer100g: 247, group: 'Cereal' },
    { name: 'Pan blanco', kcalPer100g: 265, group: 'Cereal' },
    { name: 'Frijoles cocidos', kcalPer100g: 127, group: 'Legumbre' },
    { name: 'Lentejas cocidas', kcalPer100g: 116, group: 'Legumbre' },
    { name: 'Garbanzos cocidos', kcalPer100g: 164, group: 'Legumbre' },
    { name: 'Quinoa cocida', kcalPer100g: 120, group: 'Cereal' },
    { name: 'Papa cocida', kcalPer100g: 87, group: 'Tubérculo' },
    { name: 'Camote cocido', kcalPer100g: 86, group: 'Tubérculo' },

    { name: 'Plátano', kcalPer100g: 89, group: 'Fruta' },
    { name: 'Manzana', kcalPer100g: 52, group: 'Fruta' },
    { name: 'Naranja', kcalPer100g: 47, group: 'Fruta' },
    { name: 'Fresas', kcalPer100g: 32, group: 'Fruta' },
    { name: 'Uvas', kcalPer100g: 69, group: 'Fruta' },
    { name: 'Mango', kcalPer100g: 60, group: 'Fruta' },
    { name: 'Papaya', kcalPer100g: 43, group: 'Fruta' },
    { name: 'Aguacate', kcalPer100g: 160, group: 'Grasa' },
    { name: 'Brócoli cocido', kcalPer100g: 35, group: 'Verdura' },
    { name: 'Espinaca', kcalPer100g: 23, group: 'Verdura' },
    { name: 'Jitomate / Tomate', kcalPer100g: 18, group: 'Verdura' },
    { name: 'Zanahoria', kcalPer100g: 41, group: 'Verdura' },
    { name: 'Calabacita', kcalPer100g: 17, group: 'Verdura' },

    { name: 'Leche entera', kcalPer100g: 61, group: 'Lácteo' },
    { name: 'Leche descremada', kcalPer100g: 34, group: 'Lácteo' },
    { name: 'Yogurt griego natural', kcalPer100g: 59, group: 'Lácteo' },
    { name: 'Queso panela', kcalPer100g: 245, group: 'Lácteo' },
    { name: 'Queso Oaxaca / mozzarella', kcalPer100g: 280, group: 'Lácteo' },
    { name: 'Crema de cacahuate', kcalPer100g: 588, group: 'Grasa' },
    { name: 'Almendras', kcalPer100g: 579, group: 'Snack' },
    { name: 'Nueces', kcalPer100g: 654, group: 'Snack' },
    { name: 'Aceite de oliva', kcalPer100g: 884, group: 'Grasa' },
    { name: 'Proteína whey en polvo', kcalPer100g: 400, group: 'Suplemento' },
    { name: 'Chocolate amargo 70%', kcalPer100g: 598, group: 'Snack' }
  ];

  function normalizeText(value) {
    if (typeof value !== 'string') return '';
    return value
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .trim();
  }

  function roundToOneDecimal(num) {
    return Math.round(num * 10) / 10;
  }

  function isValidDateKey(dateKey) {
    if (typeof dateKey !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(dateKey)) {
      return false;
    }
    const parts = dateKey.split('-').map(Number);
    const date = new Date(parts[0], parts[1] - 1, parts[2]);
    return (
      date.getFullYear() === parts[0] &&
      date.getMonth() === parts[1] - 1 &&
      date.getDate() === parts[2]
    );
  }

  function toLocalDateKey(date) {
    const d = date instanceof Date ? date : new Date();
    const year = d.getFullYear();
    const month = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
  }

  function parseLocalDate(dateKey) {
    if (!isValidDateKey(dateKey)) {
      return new Date();
    }
    const [year, month, day] = dateKey.split('-').map(Number);
    return new Date(year, month - 1, day);
  }

  function shiftDateKey(dateKey, deltaDays) {
    const date = parseLocalDate(dateKey);
    date.setDate(date.getDate() + deltaDays);
    return toLocalDateKey(date);
  }

  function getDefaultCategoryForHour(hour) {
    if (hour >= 5 && hour < 12) return 'desayuno';
    if (hour >= 12 && hour < 17) return 'comida';
    if (hour >= 17 && hour < 22) return 'cena';
    return 'snack';
  }

  function generateId() {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID();
    }
    return `meal_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;
  }

  function calculateCaloriesFromGrams(grams, kcalPer100g) {
    const g = Number(grams);
    const k = Number(kcalPer100g);
    if (!Number.isFinite(g) || g <= 0 || !Number.isFinite(k) || k <= 0) {
      return 0;
    }
    return Math.max(1, Math.round((g * k) / 100));
  }

  function createEmptyState() {
    return {
      dailyGoal: DEFAULT_GOAL,
      days: {},
      customFoods: []
    };
  }

  function sanitizeCustomFood(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const name = typeof raw.name === 'string' ? raw.name.trim() : '';
    const kcalPer100g = Number(raw.kcalPer100g);
    if (!name || !Number.isFinite(kcalPer100g) || kcalPer100g <= 0 || kcalPer100g > MAX_KCAL_PER_100G) {
      return null;
    }
    return {
      name: name.slice(0, 80),
      kcalPer100g: roundToOneDecimal(kcalPer100g),
      group: 'Guardado'
    };
  }

  function sanitizeMeal(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const name = typeof raw.name === 'string' ? raw.name.trim() : '';
    const calories = Number(raw.calories);
    const category = VALID_CATEGORY_IDS.has(raw.category) ? raw.category : 'snack';
    if (!name || !Number.isFinite(calories) || calories <= 0) {
      return null;
    }

    const meal = {
      id: typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : generateId(),
      name: name.slice(0, 80),
      calories: Math.round(calories),
      category,
      createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : new Date().toISOString()
    };

    const grams = Number(raw.grams);
    const kcalPer100g = Number(raw.kcalPer100g);
    if (
      Number.isFinite(grams) && grams > 0 && grams <= MAX_GRAMS &&
      Number.isFinite(kcalPer100g) && kcalPer100g > 0 && kcalPer100g <= MAX_KCAL_PER_100G
    ) {
      meal.grams = roundToOneDecimal(grams);
      meal.kcalPer100g = roundToOneDecimal(kcalPer100g);
    }

    return meal;
  }

  function normalizeState(raw) {
    const base = createEmptyState();
    if (!raw || typeof raw !== 'object') {
      return base;
    }

    const goal = Number(raw.dailyGoal);
    if (Number.isFinite(goal) && goal >= MIN_GOAL && goal <= MAX_GOAL) {
      base.dailyGoal = Math.round(goal);
    }

    if (raw.days && typeof raw.days === 'object') {
      for (const [dateKey, entries] of Object.entries(raw.days)) {
        if (!isValidDateKey(dateKey) || !Array.isArray(entries)) continue;
        const cleanEntries = entries.map(sanitizeMeal).filter(Boolean);
        if (cleanEntries.length > 0) {
          base.days[dateKey] = cleanEntries;
        }
      }
    }

    if (Array.isArray(raw.customFoods)) {
      const seen = new Set();
      for (const item of raw.customFoods) {
        const clean = sanitizeCustomFood(item);
        if (!clean) continue;
        const key = normalizeText(clean.name);
        if (!seen.has(key)) {
          seen.add(key);
          base.customFoods.push(clean);
        }
        if (base.customFoods.length >= MAX_CUSTOM_FOODS) break;
      }
    }

    return base;
  }

  function loadState(storage) {
    try {
      if (!storage || typeof storage.getItem !== 'function') {
        return createEmptyState();
      }
      const raw = storage.getItem(STORAGE_KEY);
      if (!raw) return createEmptyState();
      return normalizeState(JSON.parse(raw));
    } catch (_err) {
      return createEmptyState();
    }
  }

  function saveState(storage, state) {
    const normalized = normalizeState(state);
    try {
      if (storage && typeof storage.setItem === 'function') {
        storage.setItem(STORAGE_KEY, JSON.stringify(normalized));
      }
    } catch (_err) {
      // Ignore storage quota / restricted storage errors cleanly
    }
    return normalized;
  }

  function validateGoal(value) {
    const num = Number(value);
    if (!Number.isFinite(num) || !Number.isInteger(num) || num < MIN_GOAL || num > MAX_GOAL) {
      return {
        valid: false,
        error: `Ingresa una meta entera entre ${MIN_GOAL} y ${MAX_GOAL.toLocaleString('es-MX')} kcal.`
      };
    }
    return { valid: true, value: num };
  }

  function validateMealInput(input) {
    const name = typeof input.name === 'string' ? input.name.trim() : '';
    if (!name) {
      return { valid: false, error: 'Escribe el nombre de la comida.' };
    }
    if (!VALID_CATEGORY_IDS.has(input.category)) {
      return { valid: false, error: 'Selecciona una categoría válida.' };
    }

    const hasGramsMode =
      input.entryMode === 'grams' ||
      (input.grams !== undefined && input.grams !== null && input.grams !== '');

    if (hasGramsMode) {
      const grams = Number(input.grams);
      const kcalPer100g = Number(input.kcalPer100g);

      if (!Number.isFinite(grams) || grams <= 0 || grams > MAX_GRAMS) {
        return {
          valid: false,
          error: `Ingresa una cantidad de gramos válida entre 1 y ${MAX_GRAMS.toLocaleString('es-MX')} g.`
        };
      }
      if (!Number.isFinite(kcalPer100g) || kcalPer100g <= 0 || kcalPer100g > MAX_KCAL_PER_100G) {
        return {
          valid: false,
          error: `Ingresa las kcal por cada 100 g (entre 1 y ${MAX_KCAL_PER_100G}).`
        };
      }

      const cleanGrams = roundToOneDecimal(grams);
      const cleanKcalPer100g = roundToOneDecimal(kcalPer100g);
      const calculatedCalories = calculateCaloriesFromGrams(cleanGrams, cleanKcalPer100g);
      if (calculatedCalories < 1 || calculatedCalories > MAX_MEAL_CALORIES) {
        return {
          valid: false,
          error: `El total calculado debe estar entre 1 y ${MAX_MEAL_CALORIES.toLocaleString('es-MX')} kcal.`
        };
      }

      return {
        valid: true,
        value: {
          name: name.slice(0, 80),
          calories: calculatedCalories,
          category: input.category,
          grams: cleanGrams,
          kcalPer100g: cleanKcalPer100g
        }
      };
    }

    const calories = Number(input.calories);
    if (!Number.isFinite(calories) || !Number.isInteger(calories) || calories < 1 || calories > MAX_MEAL_CALORIES) {
      return {
        valid: false,
        error: `Ingresa un número entero de calorías entre 1 y ${MAX_MEAL_CALORIES.toLocaleString('es-MX')}.`
      };
    }

    return {
      valid: true,
      value: {
        name: name.slice(0, 80),
        calories,
        category: input.category
      }
    };
  }

  function searchFoodCatalog(query, customFoods) {
    const cleanQuery = normalizeText(query);
    const customList = Array.isArray(customFoods) ? customFoods : [];
    const merged = [];
    const seen = new Set();

    for (const item of customList) {
      const clean = sanitizeCustomFood(item);
      if (!clean) continue;
      const key = normalizeText(clean.name);
      if (!seen.has(key)) {
        seen.add(key);
        merged.push({ ...clean, isCustom: true });
      }
    }

    for (const item of FOOD_CATALOG) {
      const key = normalizeText(item.name);
      if (!seen.has(key)) {
        seen.add(key);
        merged.push({ ...item, isCustom: false });
      }
    }

    if (!cleanQuery) {
      return merged;
    }

    const startsWith = [];
    const includes = [];
    for (const item of merged) {
      const normName = normalizeText(item.name);
      const normGroup = normalizeText(item.group);
      if (normName.startsWith(cleanQuery)) {
        startsWith.push(item);
      } else if (normName.includes(cleanQuery) || normGroup.includes(cleanQuery)) {
        includes.push(item);
      }
    }

    return startsWith.concat(includes);
  }

  function upsertCustomFood(state, name, kcalPer100g) {
    const cleanName = typeof name === 'string' ? name.trim().slice(0, 80) : '';
    const kcal = Number(kcalPer100g);
    if (!cleanName || !Number.isFinite(kcal) || kcal <= 0 || kcal > MAX_KCAL_PER_100G) {
      return state;
    }

    const cleanKcal = roundToOneDecimal(kcal);
    const normKey = normalizeText(cleanName);

    // Si coincide exactamente con el catálogo base y su mismo valor, no hace falta duplicarlo
    const exactCatalogMatch = FOOD_CATALOG.find((item) => normalizeText(item.name) === normKey);
    if (exactCatalogMatch && exactCatalogMatch.kcalPer100g === cleanKcal) {
      return state;
    }

    const existing = Array.isArray(state.customFoods) ? state.customFoods : [];
    const filtered = existing.filter((item) => normalizeText(item.name) !== normKey);
    const updated = [{ name: cleanName, kcalPer100g: cleanKcal, group: 'Guardado' }, ...filtered].slice(
      0,
      MAX_CUSTOM_FOODS
    );

    return {
      ...state,
      customFoods: updated
    };
  }

  function setDailyGoal(state, newGoal) {
    const check = validateGoal(newGoal);
    if (!check.valid) {
      throw new Error(check.error);
    }
    return {
      ...state,
      dailyGoal: check.value
    };
  }

  function getMealsForDate(state, dateKey) {
    if (!isValidDateKey(dateKey) || !state.days || !Array.isArray(state.days[dateKey])) {
      return [];
    }
    return state.days[dateKey].slice();
  }

  function addMeal(state, dateKey, mealInput) {
    if (!isValidDateKey(dateKey)) {
      throw new Error('Fecha inválida.');
    }
    const check = validateMealInput(mealInput);
    if (!check.valid) {
      throw new Error(check.error);
    }

    const meal = {
      id: mealInput.id || generateId(),
      name: check.value.name,
      calories: check.value.calories,
      category: check.value.category,
      createdAt: mealInput.createdAt || new Date().toISOString()
    };

    if (check.value.grams !== undefined && check.value.kcalPer100g !== undefined) {
      meal.grams = check.value.grams;
      meal.kcalPer100g = check.value.kcalPer100g;
    }

    const existing = getMealsForDate(state, dateKey);
    let nextState = {
      ...state,
      days: {
        ...state.days,
        [dateKey]: [...existing, meal]
      }
    };

    if (meal.grams !== undefined && meal.kcalPer100g !== undefined) {
      nextState = upsertCustomFood(nextState, meal.name, meal.kcalPer100g);
    }

    return nextState;
  }

  function updateMeal(state, dateKey, mealId, mealInput) {
    if (!isValidDateKey(dateKey)) {
      throw new Error('Fecha inválida.');
    }
    const check = validateMealInput(mealInput);
    if (!check.valid) {
      throw new Error(check.error);
    }

    const existing = getMealsForDate(state, dateKey);
    let found = false;
    const updated = existing.map((item) => {
      if (item.id !== mealId) return item;
      found = true;
      const nextItem = {
        id: item.id,
        name: check.value.name,
        calories: check.value.calories,
        category: check.value.category,
        createdAt: item.createdAt
      };
      if (check.value.grams !== undefined && check.value.kcalPer100g !== undefined) {
        nextItem.grams = check.value.grams;
        nextItem.kcalPer100g = check.value.kcalPer100g;
      }
      return nextItem;
    });

    if (!found) {
      throw new Error('No se encontró el registro a editar.');
    }

    let nextState = {
      ...state,
      days: {
        ...state.days,
        [dateKey]: updated
      }
    };

    if (check.value.grams !== undefined && check.value.kcalPer100g !== undefined) {
      nextState = upsertCustomFood(nextState, check.value.name, check.value.kcalPer100g);
    }

    return nextState;
  }

  function deleteMeal(state, dateKey, mealId) {
    const existing = getMealsForDate(state, dateKey);
    const removed = existing.find((item) => item.id === mealId) || null;
    const remaining = existing.filter((item) => item.id !== mealId);
    const nextDays = { ...state.days };

    if (remaining.length > 0) {
      nextDays[dateKey] = remaining;
    } else {
      delete nextDays[dateKey];
    }

    return {
      state: {
        ...state,
        days: nextDays
      },
      removed
    };
  }

  function restoreMeal(state, dateKey, meal, index) {
    if (!meal || !isValidDateKey(dateKey)) return state;
    const existing = getMealsForDate(state, dateKey);
    if (existing.some((item) => item.id === meal.id)) {
      return state;
    }
    const targetIndex = Number.isInteger(index) && index >= 0 && index <= existing.length
      ? index
      : existing.length;
    const nextList = existing.slice();
    nextList.splice(targetIndex, 0, meal);

    return {
      ...state,
      days: {
        ...state.days,
        [dateKey]: nextList
      }
    };
  }

  function summarizeDay(state, dateKey) {
    const meals = getMealsForDate(state, dateKey);
    const goal = state.dailyGoal || DEFAULT_GOAL;
    const byCategory = {
      desayuno: 0,
      comida: 0,
      cena: 0,
      snack: 0
    };

    let totalCalories = 0;
    for (const meal of meals) {
      totalCalories += meal.calories;
      if (Object.prototype.hasOwnProperty.call(byCategory, meal.category)) {
        byCategory[meal.category] += meal.calories;
      }
    }

    const rawPercent = goal > 0 ? Math.round((totalCalories / goal) * 100) : 0;
    const barPercent = goal > 0 ? Math.min(100, Math.round((totalCalories / goal) * 1000) / 10) : 0;
    const remaining = goal - totalCalories;
    let status = 'normal';
    if (totalCalories > goal) {
      status = 'over';
    } else if (rawPercent >= 85) {
      status = 'warning';
    }

    return {
      totalCalories,
      goal,
      remaining,
      isOver: totalCalories > goal,
      overBy: Math.max(0, totalCalories - goal),
      rawPercent,
      barPercent,
      status,
      mealCount: meals.length,
      byCategory
    };
  }

  function getHistorySummaries(state) {
    if (!state.days || typeof state.days !== 'object') return [];
    return Object.keys(state.days)
      .filter((key) => isValidDateKey(key) && Array.isArray(state.days[key]) && state.days[key].length > 0)
      .sort((a, b) => b.localeCompare(a))
      .map((dateKey) => ({
        dateKey,
        ...summarizeDay(state, dateKey)
      }));
  }

  return {
    STORAGE_KEY,
    DEFAULT_GOAL,
    CATEGORIES,
    FOOD_CATALOG,
    isValidDateKey,
    toLocalDateKey,
    parseLocalDate,
    shiftDateKey,
    getDefaultCategoryForHour,
    calculateCaloriesFromGrams,
    searchFoodCatalog,
    upsertCustomFood,
    createEmptyState,
    loadState,
    saveState,
    validateGoal,
    validateMealInput,
    setDailyGoal,
    getMealsForDate,
    addMeal,
    updateMeal,
    deleteMeal,
    restoreMeal,
    summarizeDay,
    getHistorySummaries
  };
}));
