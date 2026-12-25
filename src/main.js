import {
  CATEGORIES,
  HIDDEN_MODIFIERS,
  MEDICAL_DISCLAIMER,
  POLICY_VERSION,
  SOURCE_BADGE_LABELS,
  STARTER_CURATED_FOODS,
} from './lib/constants.js';
import {
  calculateGoalsWithBmrFloor,
  calculateWeightTrend,
  computeItemNutrients,
  computeProportionalWaterTarget,
  parseLocalDate,
  resolveQuantityToGrams,
  searchOfflineCatalog,
  shiftDateKey,
  toLocalDateKey,
} from './lib/nutritionCalc.js';
import {
  clearAllLocalData,
  deleteItem,
  getAll,
  getKv,
  putItem,
  seedOfflineCacheIfEmpty,
  setKv,
} from './lib/offlineDb.js';
import {
  apiRequest,
  bootstrapNutritionCache,
  enqueueMutation,
  flushOutbox,
  getApiBaseUrl,
  setApiBaseUrl,
} from './lib/apiClient.js';
import {
  captureCompressedFoodPhoto,
  registerAppRestoreHandler,
  scanProductBarcode,
  startVoiceDictationMX,
  toggleScannerTorch,
} from './lib/nativeCapture.js';

const fmtNum = new Intl.NumberFormat('es-MX');
const fmtShortDate = new Intl.DateTimeFormat('es-MX', { weekday: 'short', day: 'numeric', month: 'short' });
const fmtFullDate = new Intl.DateTimeFormat('es-MX', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
const fmtTime = new Intl.DateTimeFormat('es-MX', { hour: '2-digit', minute: '2-digit' });

const appState = {
  selectedDate: toLocalDateKey(new Date()),
  activeView: 'today',
  theme: 'dark',
  profile: null,
  consents: null,
  meals: [],
  waterLogs: [],
  weightLogs: [],
  customFoods: [],
  recipes: [],
  catalog: STARTER_CURATED_FOODS,
  hiddenModifiers: HIDDEN_MODIFIERS,
  pendingOutboxCount: 0,
  lastToastUndo: null,
  pendingPhotoBlob: null,
  activeCardDraft: null,
  activeCardEntryMethod: 'photo_ai',
  scannerCancelFn: null,
};

let toastTimer = null;

function uuid() {
  return typeof crypto !== 'undefined' && crypto.randomUUID
    ? crypto.randomUUID()
    : `id_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;
}

function escapeHtml(text) {
  const div = document.createElement('div');
  div.textContent = String(text ?? '');
  return div.innerHTML;
}

function formatDateLabel(dateKey, includeYear = false) {
  const today = toLocalDateKey(new Date());
  const yesterday = shiftDateKey(today, -1);
  const d = parseLocalDate(dateKey);
  const raw = (includeYear ? fmtFullDate : fmtShortDate).format(d);
  const cap = raw.charAt(0).toUpperCase() + raw.slice(1);
  if (dateKey === today) return `Hoy · ${cap}`;
  if (dateKey === yesterday) return `Ayer · ${cap}`;
  return cap;
}

function showToast(message, undoFn = null) {
  const toast = document.getElementById('app-toast');
  const msgEl = document.getElementById('toast-message');
  const btn = document.getElementById('toast-action-btn');
  if (toastTimer) clearTimeout(toastTimer);
  msgEl.textContent = message;
  appState.lastToastUndo = undoFn;
  btn.hidden = !undoFn;
  toast.hidden = false;
  toastTimer = window.setTimeout(() => {
    toast.hidden = true;
    appState.lastToastUndo = null;
  }, 5000);
}

function applyTheme(theme) {
  appState.theme = theme === 'light' ? 'light' : 'dark';
  document.documentElement.setAttribute('data-theme', appState.theme);
  const meta = document.getElementById('meta-theme-color');
  if (meta) meta.setAttribute('content', appState.theme === 'light' ? '#f6f8fb' : '#131822');
  document.getElementById('theme-icon').textContent = appState.theme === 'light' ? '☾' : '☀';
  document.querySelectorAll('[data-set-theme]').forEach((btn) => {
    btn.classList.toggle('is-active', btn.dataset.setTheme === appState.theme);
  });
}

async function setAndPersistTheme(theme) {
  applyTheme(theme);
  await setKv('theme', appState.theme);
}

async function loadLocalState() {
  await seedOfflineCacheIfEmpty();
  const [theme, profile, consents, meals, waterLogs, weightLogs, customFoods, recipes, catalog, mods, outbox] =
    await Promise.all([
      getKv('theme', 'dark'),
      getKv('profile', null),
      getKv('consents', null),
      getAll('meals'),
      getAll('waterLogs'),
      getAll('weightLogs'),
      getAll('customFoods'),
      getAll('recipes'),
      getAll('catalogCache'),
      getKv('hiddenModifiers', HIDDEN_MODIFIERS),
      getAll('outbox'),
    ]);

  appState.theme = theme || 'dark';
  appState.profile = profile;
  appState.consents = consents;
  appState.meals = meals.filter((m) => !m.deleted_at);
  appState.waterLogs = waterLogs.filter((w) => !w.deleted_at);
  appState.weightLogs = weightLogs;
  appState.customFoods = customFoods.filter((f) => !f.deleted_at);
  appState.recipes = recipes.filter((r) => !r.deleted_at);
  appState.catalog = catalog.length ? catalog : STARTER_CURATED_FOODS;
  appState.hiddenModifiers = mods || HIDDEN_MODIFIERS;
  appState.pendingOutboxCount = outbox.length;

  applyTheme(appState.theme);
}

async function updateSyncBadge() {
  const outbox = await getAll('outbox');
  appState.pendingOutboxCount = outbox.length;
  const pill = document.getElementById('sync-status-pill');
  const txt = document.getElementById('sync-status-text');
  pill.classList.remove('is-offline', 'is-pending');

  if (!navigator.onLine) {
    pill.classList.add('is-offline');
    txt.textContent = outbox.length ? `Sin conexión (${outbox.length} pend.)` : 'Modo offline';
  } else if (outbox.length > 0) {
    pill.classList.add('is-pending');
    txt.textContent = `${outbox.length} pendiente(s)`;
  } else {
    txt.textContent = 'Offline-first listo';
  }
}

async function trySyncWithBackend({ quiet = true } = {}) {
  const statusEl = document.getElementById('api-test-status');
  try {
    await apiRequest('/health', { timeoutMs: 4500 });
    const res = await flushOutbox();
    await bootstrapNutritionCache().catch(() => {});
    const freshCatalog = await getAll('catalogCache');
    if (freshCatalog.length) appState.catalog = freshCatalog;
    await updateSyncBadge();
    if (!quiet) {
      statusEl.textContent = `Conectado. Sincronizados: ${res.synced}, pendientes: ${res.pending}.`;
      showToast('Sincronización completada');
    }
    return true;
  } catch (err) {
    await updateSyncBadge();
    if (!quiet) {
      statusEl.textContent = `Sin conexión con la API (${err.message}). Todo sigue funcionando offline.`;
    }
    return false;
  }
}

function getGoalOrDefault() {
  return appState.profile || {
    bmr_kcal: 1550,
    tdee_kcal: 2000,
    daily_calorie_goal: 2000,
    protein_target_g: 150,
    carbs_target_g: 200,
    fat_target_g: 67,
    fiber_target_g: 28,
    added_sugar_limit_g: 50,
    sodium_limit_mg: 2300,
    water_goal_ml: 2500,
    sex: 'male',
    birth_date: '1995-06-15',
    height_cm: 170,
    weight_kg: 72,
    activity_level: 'light',
    goal_type: 'maintain',
  };
}

function renderAll() {
  renderTodayView();
  renderProgressView();
  renderSettingsView();
  updateSyncBadge();
}

function renderTodayView() {
  const today = toLocalDateKey(new Date());
  if (appState.selectedDate > today) appState.selectedDate = today;

  const goal = getGoalOrDefault();
  document.getElementById('header-goal-value').textContent = fmtNum.format(goal.daily_calorie_goal);
  document.getElementById('selected-date-label').textContent = formatDateLabel(appState.selectedDate);
  document.getElementById('inline-date-input').max = today;
  document.getElementById('inline-date-input').value = appState.selectedDate;
  document.getElementById('next-day-btn').disabled = appState.selectedDate >= today;

  const pastBanner = document.getElementById('past-day-banner');
  pastBanner.hidden = appState.selectedDate >= today;
  if (!pastBanner.hidden) {
    document.getElementById('past-day-text').textContent = `Consultando ${formatDateLabel(appState.selectedDate, true)}`;
  }

  const dayMeals = appState.meals.filter((m) => m.local_date === appState.selectedDate && !m.deleted_at);
  let kcal = 0;
  let prot = 0;
  let carbs = 0;
  let fat = 0;
  let fiber = 0;
  let sugar = 0;
  let sodium = 0;

  for (const meal of dayMeals) {
    for (const item of meal.items || []) {
      kcal += Number(item.calories_kcal || 0);
      prot += Number(item.protein_g || 0);
      carbs += Number(item.carbs_g || 0);
      fat += Number(item.fat_g || 0);
      fiber += Number(item.fiber_g || 0);
      sugar += Number(item.added_sugar_g || 0);
      sodium += Number(item.sodium_mg || 0);
    }
  }

  const pct = goal.daily_calorie_goal > 0 ? Math.round((kcal / goal.daily_calorie_goal) * 100) : 0;
  const barPct = Math.min(100, pct);
  const diff = goal.daily_calorie_goal - kcal;

  document.getElementById('total-consumed').textContent = fmtNum.format(kcal);
  const remEl = document.getElementById('remaining-value');
  const remLabel = document.getElementById('remaining-label');
  const fillEl = document.getElementById('progress-fill');
  const pctPill = document.getElementById('progress-pct-pill');

  remEl.classList.remove('is-warning', 'is-over');
  fillEl.classList.remove('is-warning', 'is-over');
  pctPill.classList.remove('is-warning', 'is-over');

  if (diff < 0) {
    remLabel.textContent = 'Sobre meta';
    remEl.textContent = `+${fmtNum.format(Math.abs(diff))}`;
    remEl.classList.add('is-over');
    fillEl.classList.add('is-over');
    pctPill.classList.add('is-over');
  } else {
    remLabel.textContent = 'Disponible';
    remEl.textContent = fmtNum.format(diff);
    if (pct >= 85) {
      remEl.classList.add('is-warning');
      fillEl.classList.add('is-warning');
      pctPill.classList.add('is-warning');
    }
  }

  fillEl.style.width = `${barPct}%`;
  pctPill.textContent = `${pct}%`;
  document.getElementById('progress-status-text').textContent = `de ${fmtNum.format(goal.daily_calorie_goal)} kcal`;
  document.getElementById('calorie-progressbar').setAttribute('aria-valuemax', String(goal.daily_calorie_goal));
  document.getElementById('calorie-progressbar').setAttribute('aria-valuenow', String(kcal));
  document.getElementById('bmr-pill-btn').textContent = `BMR ≥ ${fmtNum.format(goal.bmr_kcal || 1550)}`;

  // Macros
  const setMacro = (valId, barId, cur, target) => {
    document.getElementById(valId).textContent = `${Math.round(cur)}/${target} g`;
    document.getElementById(barId).style.width = `${Math.min(100, Math.round((cur / Math.max(1, target)) * 100))}%`;
  };
  setMacro('macro-protein-val', 'macro-protein-bar', prot, goal.protein_target_g || 150);
  setMacro('macro-carbs-val', 'macro-carbs-bar', carbs, goal.carbs_target_g || 200);
  setMacro('macro-fat-val', 'macro-fat-bar', fat, goal.fat_target_g || 67);
  document.getElementById('micro-fiber-val').textContent = `${Math.round(fiber)} g`;
  document.getElementById('micro-sugar-val').textContent = `${Math.round(sugar)} g`;
  document.getElementById('micro-sodium-val').textContent = `${fmtNum.format(Math.round(sodium))} mg`;

  // Hydration
  const waterGoal = goal.water_goal_ml || 2500;
  const waterMl = appState.waterLogs
    .filter((w) => w.local_date === appState.selectedDate && !w.deleted_at)
    .reduce((sum, w) => sum + Number(w.amount_ml || 0), 0);
  const now = new Date();
  const expectedMl = appState.selectedDate < today
    ? waterGoal
    : appState.selectedDate > today
      ? 0
      : computeProportionalWaterTarget(waterGoal, now.getHours() + now.getMinutes() / 60);

  document.getElementById('hydration-value').textContent = `${fmtNum.format(waterMl)} / ${fmtNum.format(waterGoal)} ml`;
  document.getElementById('hydration-pace-text').textContent = `Meta proporcional a esta hora: ${fmtNum.format(expectedMl)} ml`;
  document.getElementById('hydration-bar').style.width = `${Math.min(100, Math.round((waterMl / waterGoal) * 100))}%`;

  // Meals list
  document.getElementById('meals-count-badge').textContent = dayMeals.length === 1 ? '1 registro' : `${dayMeals.length} registros`;
  document.getElementById('empty-day-card').hidden = dayMeals.length > 0;
  renderCategories(dayMeals);
}

function renderCategories(dayMeals) {
  const container = document.getElementById('categories-container');
  container.textContent = '';

  for (const cat of CATEGORIES) {
    const catMeals = dayMeals.filter((m) => m.category === cat.id);
    const catKcal = catMeals.reduce(
      (sum, m) => sum + (m.items || []).reduce((s, i) => s + Number(i.calories_kcal || 0), 0),
      0
    );

    const card = document.createElement('article');
    card.className = 'category-card';
    card.innerHTML = `
      <div class="category-header">
        <div class="category-title-wrap"><span class="mini-dot dot-${cat.id}"></span><span>${cat.label}</span></div>
        <div class="category-header-right">
          <span>${fmtNum.format(catKcal)} kcal</span>
          <button type="button" class="cat-add-btn" data-add-cat="${cat.id}" aria-label="Agregar en ${cat.label}">+</button>
        </div>
      </div>
    `;

    if (catMeals.length > 0) {
      const ul = document.createElement('ul');
      ul.className = 'meal-items';
      for (const meal of catMeals) {
        const mealKcal = (meal.items || []).reduce((s, i) => s + Number(i.calories_kcal || 0), 0);
        const first = meal.items?.[0] || {};
        const names = (meal.items || []).map((i) => i.food_name).join(', ');
        const badgeText = SOURCE_BADGE_LABELS[first.source_badge] || 'Comunidad';
        const gramsText = first.grams_resolved ? `${fmtNum.format(first.grams_resolved)} g` : '';
        const timeText = meal.logged_at ? fmtTime.format(new Date(meal.logged_at)) : '';

        const li = document.createElement('li');
        li.className = 'meal-item';
        li.innerHTML = `
          <div class="meal-info">
            <span class="meal-name">${escapeHtml(names || 'Comida')}</span>
            <span class="meal-meta">
              <span class="source-badge">${escapeHtml(badgeText)}</span>
              ${gramsText ? `<span>${escapeHtml(gramsText)}</span>` : ''}
              ${timeText ? `<span>${escapeHtml(timeText)}</span>` : ''}
            </span>
          </div>
          <div class="meal-actions">
            <span class="meal-kcal-badge">${fmtNum.format(mealKcal)} kcal</span>
            <button type="button" class="row-icon-btn ${meal.is_favorite ? 'is-fav' : ''}" data-fav-meal="${meal.id}" title="Favorito">★</button>
            <button type="button" class="row-icon-btn" data-report-meal="${meal.id}" title="Reportar error">!</button>
            <button type="button" class="row-icon-btn delete-btn" data-del-meal="${meal.id}" title="Eliminar">✕</button>
          </div>
        `;
        ul.appendChild(li);
      }
      card.appendChild(ul);
    }

    container.appendChild(card);
  }
}

function renderProgressView() {
  document.getElementById('weight-date-input').value = toLocalDateKey(new Date());
  const trend = calculateWeightTrend(appState.weightLogs);
  document.getElementById('kpi-weight-latest').textContent = trend.latestWeight ? `${trend.latestWeight} kg` : '—';
  document.getElementById('kpi-weight-7d').textContent = trend.avg7d ? `${trend.avg7d} kg` : '—';
  document.getElementById('kpi-weight-14d').textContent = trend.avg14d ? `${trend.avg14d} kg` : '—';
  document.getElementById('weight-count-badge').textContent = `${trend.points.length} días`;

  const wrap = document.getElementById('weight-chart-wrap');
  if (trend.points.length < 2) {
    wrap.innerHTML = '<p class="card-sub">Registra al menos 2 días de peso para visualizar la línea de tendencia suavizada.</p>';
  } else {
    const w = 360;
    const h = 150;
    const pad = 22;
    const allVals = trend.points.flatMap((p) => [p.weight_kg, p.moving_avg_7d, p.moving_avg_14d]);
    const minV = Math.min(...allVals) - 0.5;
    const maxV = Math.max(...allVals) + 0.5;
    const xAt = (i) => pad + (i / (trend.points.length - 1)) * (w - pad * 2);
    const yAt = (v) => h - pad - ((v - minV) / Math.max(0.1, maxV - minV)) * (h - pad * 2);

    const rawLine = trend.points.map((p, i) => `${xAt(i)},${yAt(p.weight_kg)}`).join(' ');
    const avg7Line = trend.points.map((p, i) => `${xAt(i)},${yAt(p.moving_avg_7d)}`).join(' ');
    const avg14Line = trend.points.map((p, i) => `${xAt(i)},${yAt(p.moving_avg_14d)}`).join(' ');

    wrap.innerHTML = `
      <svg viewBox="0 0 ${w} ${h}" role="img" aria-label="Tendencia de peso 7 y 14 días">
        <polyline fill="none" stroke="rgba(148,163,184,0.45)" stroke-width="1.5" stroke-dasharray="3 3" points="${rawLine}" />
        <polyline fill="none" stroke="#38bdf8" stroke-width="2.5" points="${avg7Line}" />
        <polyline fill="none" stroke="#fbbf24" stroke-width="2" points="${avg14Line}" />
        ${trend.points.map((p, i) => `<circle cx="${xAt(i)}" cy="${yAt(p.weight_kg)}" r="3" fill="#00d4ff" />`).join('')}
      </svg>
      <p class="card-sub">● Peso diario · <span style="color:#38bdf8">━ Prom. 7 días</span> · <span style="color:#fbbf24">━ Prom. 14 días</span></p>
    `;
  }

  const list = document.getElementById('weight-history-list');
  list.innerHTML = trend.points.length === 0
    ? '<p class="card-sub">Sin pesajes registrados todavía.</p>'
    : trend.points
      .slice()
      .reverse()
      .map(
        (p) => `<div class="list-row"><span>${escapeHtml(formatDateLabel(p.local_date, true))}</span><strong>${p.weight_kg} kg (7d: ${p.moving_avg_7d})</strong></div>`
      )
      .join('');
}

async function renderSettingsView() {
  const apiUrl = await getApiBaseUrl();
  document.getElementById('api-url-input').value = apiUrl;
  document.getElementById('policy-version-label').textContent = POLICY_VERSION;
  document.getElementById('delete-account-public-link').href = `${apiUrl}/delete-account`;

  const g = getGoalOrDefault();
  document.getElementById('sg-sex').value = g.sex || 'male';
  document.getElementById('sg-birth').value = g.birth_date || '1995-06-15';
  document.getElementById('sg-height').value = g.height_cm || 170;
  document.getElementById('sg-weight').value = g.weight_kg || 72;
  document.getElementById('sg-activity').value = g.activity_level || 'light';
  document.getElementById('sg-goal').value = g.goal_type || 'maintain';
  document.getElementById('sg-water').value = g.water_goal_ml || 2500;

  const rList = document.getElementById('recipes-list');
  rList.innerHTML = appState.recipes.length === 0
    ? '<p class="card-sub">Aún no guardas recetas en "Mis platos".</p>'
    : appState.recipes
      .map(
        (r) => `
        <div class="list-row">
          <div>
            <strong>${escapeHtml(r.name)}</strong>
            <div class="card-sub">${fmtNum.format(r.per_serving.calories_kcal)} kcal / porción · ${r.servings} porción(es)</div>
          </div>
          <button type="button" class="inline-pill-btn" data-use-recipe="${r.id}">Agregar hoy</button>
        </div>`
      )
      .join('');
}

function switchView(viewName) {
  appState.activeView = viewName;
  ['today', 'progress', 'settings'].forEach((v) => {
    document.getElementById(`view-${v}`).hidden = v !== viewName;
  });
  document.querySelectorAll('[data-nav-view]').forEach((btn) => {
    btn.classList.toggle('is-active', btn.dataset.navView === viewName);
  });
}

function openLogModal(tab = 'search', presetCategory = null) {
  const modal = document.getElementById('log-modal');
  modal.hidden = false;
  if (presetCategory) {
    const r = document.querySelector(`input[name="log-category"][value="${presetCategory}"]`);
    if (r) r.checked = true;
  }
  switchLogTab(tab);
  renderCatalogSearch();
  renderQuickPicks();
  updateManualCalcPreview();
}

function switchLogTab(tab) {
  document.querySelectorAll('.log-tab').forEach((btn) => {
    btn.classList.toggle('is-active', btn.dataset.logTab === tab);
  });
  ['search', 'photo', 'barcode', 'voice', 'manual'].forEach((t) => {
    document.getElementById(`log-panel-${t}`).hidden = t !== tab;
  });
}

function getSelectedCategory() {
  return document.querySelector('input[name="log-category"]:checked')?.value || 'comida';
}

async function saveMealRecord({ category, entryMethod, items, isFavorite = false }) {
  const mutationId = uuid();
  const meal = {
    id: mutationId,
    client_mutation_id: mutationId,
    local_date: appState.selectedDate,
    category,
    entry_method: entryMethod,
    is_favorite: isFavorite,
    logged_at: new Date().toISOString(),
    deleted_at: null,
    items,
  };
  appState.meals.push(meal);
  await putItem('meals', meal);

  const apiPayload = {
    client_mutation_id: mutationId,
    local_date: meal.local_date,
    category: meal.category,
    entry_method: meal.entry_method,
    is_favorite: meal.is_favorite,
    items: items.map((i) => ({
      food_name: i.food_name,
      source_schema: i.source_schema || 'manual',
      source_food_id: i.source_food_id || null,
      source_badge: i.source_badge || 'comunidad',
      quantity: Number(i.quantity || i.grams_resolved || 100),
      unit: i.unit || 'g',
      cooking_method: i.cooking_method || 'otro',
      selected_modifier_codes: i.hidden_modifiers || [],
      manual_kcal_per_100: i.manual_kcal_per_100 ?? null,
      manual_protein_g: Number(i.manual_protein_g ?? i.protein_g ?? 0),
      manual_carbs_g: Number(i.manual_carbs_g ?? i.carbs_g ?? 0),
      manual_fat_g: Number(i.manual_fat_g ?? i.fat_g ?? 0),
      manual_fiber_g: Number(i.fiber_g || 0),
      manual_added_sugar_g: Number(i.added_sugar_g || 0),
      manual_sodium_mg: Number(i.sodium_mg || 0),
      ai_confidence: i.ai_confidence ?? null,
    })),
  };
  await enqueueMutation('POST', '/v1/logs/meals', apiPayload);
  renderAll();
  flushOutbox().then(updateSyncBadge).catch(() => {});
  showToast('Comida guardada');
}

function renderCatalogSearch() {
  const query = document.getElementById('catalog-search-input').value.trim();
  const matches = searchOfflineCatalog(query, appState.catalog, appState.customFoods);
  const el = document.getElementById('catalog-search-results');

  if (!matches.length) {
    el.innerHTML = '<p class="card-sub">Sin coincidencias locales. Usa la pestaña Manual o conéctate a la API.</p>';
    return;
  }

  el.innerHTML = matches
    .slice(0, 8)
    .map(
      (f) => `
      <button type="button" class="result-row" data-pick-food="${escapeHtml(f.food_id)}" data-pick-schema="${escapeHtml(f.source_schema)}">
        <div>
          <strong>${escapeHtml(f.display_name)}</strong>
          <div class="card-sub"><span class="source-badge">${escapeHtml(SOURCE_BADGE_LABELS[f.source_badge] || 'Comunidad')}</span> ${fmtNum.format(f.kcal_per_100)} kcal/100${f.base_unit}</div>
        </div>
        <span class="source-badge">+ Elegir</span>
      </button>`
    )
    .join('');
}

function renderQuickPicks() {
  const el = document.getElementById('quick-picks-list');
  const seen = new Set();
  const recents = [];
  for (const m of appState.meals.slice().reverse()) {
    const label = (m.items || []).map((i) => i.food_name).join(', ');
    if (label && !seen.has(label.toLowerCase())) {
      seen.add(label.toLowerCase());
      recents.push(m);
    }
    if (recents.length >= 6) break;
  }

  const rows = [];
  for (const r of appState.recipes) {
    rows.push(`<button type="button" class="result-row" data-use-recipe="${r.id}"><div><strong>${escapeHtml(r.name)}</strong><div class="card-sub">Mis platos · ${fmtNum.format(r.per_serving.calories_kcal)} kcal</div></div><span class="source-badge">+</span></button>`);
  }
  for (const m of recents) {
    const kcal = (m.items || []).reduce((s, i) => s + Number(i.calories_kcal || 0), 0);
    const label = (m.items || []).map((i) => i.food_name).join(', ');
    rows.push(`<button type="button" class="result-row" data-copy-meal="${m.id}"><div><strong>${m.is_favorite ? '★ ' : ''}${escapeHtml(label)}</strong><div class="card-sub">Reciente · ${fmtNum.format(kcal)} kcal</div></div><span class="source-badge">+</span></button>`);
  }
  el.innerHTML = rows.join('') || '<p class="card-sub">Tus comidas recientes y recetas aparecerán aquí.</p>';
}

function updateManualCalcPreview() {
  const qty = Number(document.getElementById('manual-qty').value) || 0;
  const unit = document.getElementById('manual-unit').value;
  const kcal100 = Number(document.getElementById('manual-kcal100').value) || 0;
  const cooking = document.getElementById('manual-cooking').value;
  const grams = resolveQuantityToGrams(qty, unit, []);
  const res = computeItemNutrients({
    grams,
    food: {
      kcal_per_100: kcal100,
      protein_g_per_100: Number(document.getElementById('manual-p100').value) || 0,
      carbs_g_per_100: Number(document.getElementById('manual-c100').value) || 0,
      fat_g_per_100: Number(document.getElementById('manual-f100').value) || 0,
    },
    cookingMethod: cooking,
  });
  document.getElementById('manual-calc-sub').textContent = `${fmtNum.format(grams)} g · ${cooking}`;
  document.getElementById('manual-calc-kcal').textContent = `${fmtNum.format(res.calories_kcal)} kcal`;
}

// Editable 2-Tap Confirmation Card (mandatory before saving AI photo/voice/text)
function openEditableCard(cardResponse, entryMethod) {
  appState.activeCardEntryMethod = entryMethod;
  appState.activeCardDraft = cardResponse.items.map((item) => ({
    ...item,
    grams: Number(item.grams_resolved || item.quantity || 100),
    selectedMods: new Set(item.selected_modifier_codes || []),
    cooking_method: item.cooking_method || 'otro',
  }));
  document.getElementById('log-modal').hidden = true;
  document.getElementById('editable-card-modal').hidden = false;
  renderEditableCardItems();
}

function renderEditableCardItems() {
  const list = document.getElementById('editable-card-items');
  const draft = appState.activeCardDraft || [];
  let sumKcal = 0;
  let sumP = 0;
  let sumC = 0;
  let sumF = 0;

  list.innerHTML = draft
    .map((item, idx) => {
      const food = item.matched_food || {
        kcal_per_100: 150,
        protein_g_per_100: 5,
        carbs_g_per_100: 15,
        fat_g_per_100: 6,
      };
      const mods = (item.hidden_modifier_options || []).filter((m) => item.selectedMods.has(m.option_code));
      const calc = computeItemNutrients({
        grams: item.grams,
        food,
        cookingMethod: item.cooking_method,
        selectedModifiers: mods,
      });
      item._calc = calc;
      sumKcal += calc.calories_kcal;
      sumP += calc.protein_g;
      sumC += calc.carbs_g;
      sumF += calc.fat_g;

      const badge = SOURCE_BADGE_LABELS[food.source_badge] || 'Comunidad';
      const confPct = Math.round((item.confidence || 0.7) * 100);
      const chips = (item.hidden_modifier_options || [])
        .map(
          (opt) =>
            `<button type="button" class="mod-chip ${item.selectedMods.has(opt.option_code) ? 'is-selected' : ''}" data-ec-idx="${idx}" data-ec-mod="${opt.option_code}">
              ${escapeHtml(opt.label_mx)} (+${opt.nutrients.calories_kcal} kcal)
            </button>`
        )
        .join('');

      return `
        <div class="ec-item-card">
          <div class="ec-item-top">
            <div>
              <strong>${escapeHtml(food.display_name || item.detected_name)}</strong>
              <div class="card-sub">
                <span class="source-badge">${escapeHtml(badge)}</span>
                Confianza visual aprox.: ${confPct}%
              </div>
            </div>
            <strong>${fmtNum.format(calc.calories_kcal)} kcal</strong>
          </div>
          <div class="ec-controls">
            <button type="button" class="ec-step-btn" data-ec-idx="${idx}" data-ec-step="-25">−</button>
            <input type="number" class="form-input" data-ec-grams="${idx}" value="${item.grams}" min="5" max="3000" step="5">
            <button type="button" class="ec-step-btn" data-ec-idx="${idx}" data-ec-step="25">+</button>
            <select class="form-input" data-ec-cook="${idx}">
              ${['crudo', 'hervido', 'plancha', 'asado', 'frito', 'otro']
                .map((m) => `<option value="${m}" ${m === item.cooking_method ? 'selected' : ''}>${m}</option>`)
                .join('')}
            </select>
          </div>
          ${chips ? `<div class="modifier-chips">${chips}</div>` : '<span class="card-sub">Sin banderas de grasas/azúcares ocultos detectadas.</span>'}
        </div>
      `;
    })
    .join('');

  document.getElementById('ec-totals-kcal').textContent = `${fmtNum.format(sumKcal)} kcal`;
  document.getElementById('ec-totals-macros').textContent = `P ${Math.round(sumP)}g · C ${Math.round(sumC)}g · G ${Math.round(sumF)}g`;
}

function buildOfflineEditableFallbackFromText(text) {
  const parts = text
    .split(/\s+y\s+|,|\+/i)
    .map((s) => s.trim())
    .filter(Boolean);
  const items = parts.map((chunk) => {
    const qtyMatch = chunk.match(/^(\d+)\s+(.+)/);
    const count = qtyMatch ? Number(qtyMatch[1]) : 1;
    const cleanName = qtyMatch ? qtyMatch[2] : chunk;
    const matches = searchOfflineCatalog(cleanName, appState.catalog, appState.customFoods);
    const matched = matches[0] || appState.catalog[0];
    const baseGrams = matched.portions?.[0]?.grams_equivalent || 100;
    const grams = Math.round(count * baseGrams);
    const flags = /taco|frit|pollo|carne/i.test(cleanName) ? ['aceite', 'salsa'] : /horchata|agua|cafe|licuado/i.test(cleanName) ? ['azucar_en_bebida'] : [];
    const options = appState.hiddenModifiers
      .filter((m) => flags.includes(m.flag_code))
      .map((m) => ({
        flag_code: m.flag_code,
        option_code: m.option_code,
        label_mx: m.label_mx,
        nutrients: { calories_kcal: m.kcal, protein_g: m.protein_g, carbs_g: m.carbs_g, fat_g: m.fat_g, fiber_g: m.fiber_g, added_sugar_g: m.added_sugar_g, sodium_mg: m.sodium_mg },
      }));

    return {
      detected_name: cleanName,
      cooking_method: 'otro',
      confidence: 0.72,
      matched_food: matched,
      grams_resolved: grams,
      quantity: grams,
      unit: matched.base_unit || 'g',
      hidden_modifier_options: options,
      selected_modifier_codes: [],
    };
  });

  return { items, disclaimer: MEDICAL_DISCLAIMER };
}

async function handleBarcodeFoundOrFallback(code) {
  const statusEl = document.getElementById('barcode-status-text');
  const ocrBox = document.getElementById('ocr-fallback-box');
  statusEl.textContent = `Buscando código ${code}...`;
  ocrBox.hidden = true;

  try {
    const res = await apiRequest(`/v1/foods/barcode/${encodeURIComponent(code)}`);
    if (res.found && res.food) {
      const f = res.food;
      const grams = f.portions?.[0]?.grams_equivalent || 100;
      const calc = computeItemNutrients({ grams, food: f });
      await saveMealRecord({
        category: getSelectedCategory(),
        entryMethod: 'barcode',
        items: [
          {
            food_name: f.display_name,
            source_schema: f.source_schema,
            source_food_id: f.food_id,
            source_badge: f.source_badge,
            quantity: grams,
            unit: f.base_unit || 'g',
            grams_resolved: grams,
            cooking_method: 'otro',
            hidden_modifiers: [],
            ...calc,
          },
        ],
      });
      document.getElementById('log-modal').hidden = true;
      return;
    }
    statusEl.textContent = res.message || 'No encontrado. Regístralo mediante etiqueta (OCR).';
    document.getElementById('ocr-barcode-val').value = code;
    ocrBox.hidden = false;
  } catch {
    statusEl.textContent = `Sin conexión para consultar ${code}. Puedes darlo de alta por etiqueta (OCR) offline.`;
    document.getElementById('ocr-barcode-val').value = code;
    ocrBox.hidden = false;
  }
}

async function copyYesterdayMeals() {
  const yesterday = shiftDateKey(appState.selectedDate, -1);
  const srcMeals = appState.meals.filter((m) => m.local_date === yesterday && !m.deleted_at);
  if (!srcMeals.length) {
    showToast('No hay comidas registradas el día anterior');
    return;
  }
  for (const m of srcMeals) {
    await saveMealRecord({
      category: m.category,
      entryMethod: 'copy',
      isFavorite: m.is_favorite,
      items: (m.items || []).map((i) => ({ ...i })),
    });
  }
  showToast(`Se copiaron ${srcMeals.length} comida(s) de ayer`);
}

function renderHistoryModal() {
  const list = document.getElementById('history-list');
  const today = toLocalDateKey(new Date());
  document.getElementById('history-date-input').max = today;
  document.getElementById('history-date-input').value = appState.selectedDate;

  const grouped = new Map();
  for (const m of appState.meals) {
    if (m.deleted_at) continue;
    const kcal = (m.items || []).reduce((s, i) => s + Number(i.calories_kcal || 0), 0);
    grouped.set(m.local_date, (grouped.get(m.local_date) || 0) + kcal);
  }
  const dates = Array.from(grouped.keys()).sort((a, b) => b.localeCompare(a));
  list.innerHTML = dates.length === 0
    ? '<p class="card-sub">Aún no hay días anteriores guardados.</p>'
    : dates
      .map(
        (d) => `<button type="button" class="list-row" data-jump-date="${d}"><span>${escapeHtml(formatDateLabel(d, true))}</span><strong>${fmtNum.format(grouped.get(d))} kcal</strong></button>`
      )
      .join('');
}

function bindEvents() {
  // Bottom Nav
  document.querySelectorAll('[data-nav-view]').forEach((btn) => {
    btn.addEventListener('click', () => switchView(btn.dataset.navView));
  });
  document.getElementById('fab-add-meal-btn').addEventListener('click', () => openLogModal('search'));
  document.getElementById('header-goal-btn').addEventListener('click', () => switchView('settings'));
  document.getElementById('bmr-pill-btn').addEventListener('click', () => switchView('settings'));
  document.getElementById('theme-toggle-btn').addEventListener('click', () => {
    setAndPersistTheme(appState.theme === 'dark' ? 'light' : 'dark');
  });
  document.querySelectorAll('[data-set-theme]').forEach((btn) => {
    btn.addEventListener('click', () => setAndPersistTheme(btn.dataset.setTheme));
  });

  document.getElementById('sync-status-pill').addEventListener('click', () => trySyncWithBackend({ quiet: false }));
  window.addEventListener('online', () => trySyncWithBackend({ quiet: true }));
  window.addEventListener('offline', updateSyncBadge);

  // Date navigation
  document.getElementById('prev-day-btn').addEventListener('click', () => {
    appState.selectedDate = shiftDateKey(appState.selectedDate, -1);
    renderTodayView();
  });
  document.getElementById('next-day-btn').addEventListener('click', () => {
    const today = toLocalDateKey(new Date());
    const next = shiftDateKey(appState.selectedDate, 1);
    if (next <= today) {
      appState.selectedDate = next;
      renderTodayView();
    }
  });
  document.getElementById('back-to-today-btn').addEventListener('click', () => {
    appState.selectedDate = toLocalDateKey(new Date());
    renderTodayView();
  });
  document.getElementById('date-picker-btn').addEventListener('click', () => {
    const input = document.getElementById('inline-date-input');
    if (input.showPicker) {
      try { input.showPicker(); return; } catch {}
    }
    renderHistoryModal();
    document.getElementById('history-modal').hidden = false;
  });
  document.getElementById('inline-date-input').addEventListener('change', (e) => {
    if (e.target.value) {
      appState.selectedDate = e.target.value;
      renderTodayView();
    }
  });
  document.getElementById('open-history-btn').addEventListener('click', () => {
    renderHistoryModal();
    document.getElementById('history-modal').hidden = false;
  });
  document.getElementById('history-date-input').addEventListener('change', (e) => {
    if (e.target.value) {
      appState.selectedDate = e.target.value;
      document.getElementById('history-modal').hidden = true;
      renderTodayView();
    }
  });
  document.getElementById('history-list').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-jump-date]');
    if (!btn) return;
    appState.selectedDate = btn.dataset.jumpDate;
    document.getElementById('history-modal').hidden = true;
    renderTodayView();
  });

  // Water quick buttons
  document.querySelectorAll('[data-add-water]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const ml = Number(btn.dataset.addWater);
      const id = uuid();
      const entry = {
        id,
        client_mutation_id: id,
        local_date: appState.selectedDate,
        amount_ml: ml,
        logged_at: new Date().toISOString(),
        deleted_at: null,
      };
      appState.waterLogs.push(entry);
      await putItem('waterLogs', entry);
      await enqueueMutation('POST', '/v1/logs/water', {
        client_mutation_id: id,
        local_date: entry.local_date,
        amount_ml: ml,
      });
      renderTodayView();
      flushOutbox().then(updateSyncBadge).catch(() => {});
    });
  });

  // Quick strip
  document.querySelectorAll('[data-open-log-tab]').forEach((btn) => {
    btn.addEventListener('click', () => openLogModal(btn.dataset.openLogTab));
  });
  document.getElementById('quick-copy-yesterday-btn').addEventListener('click', copyYesterdayMeals);
  document.getElementById('modal-copy-yesterday-btn').addEventListener('click', async () => {
    await copyYesterdayMeals();
    document.getElementById('log-modal').hidden = true;
  });

  // Category & meal list actions
  document.getElementById('categories-container').addEventListener('click', async (e) => {
    const addCat = e.target.closest('[data-add-cat]');
    if (addCat) {
      openLogModal('search', addCat.dataset.addCat);
      return;
    }
    const favBtn = e.target.closest('[data-fav-meal]');
    if (favBtn) {
      const meal = appState.meals.find((m) => m.id === favBtn.dataset.favMeal);
      if (meal) {
        meal.is_favorite = !meal.is_favorite;
        await putItem('meals', meal);
        await enqueueMutation('PATCH', `/v1/logs/meals/${meal.id}/favorite`, { is_favorite: meal.is_favorite });
        renderTodayView();
      }
      return;
    }
    const repBtn = e.target.closest('[data-report-meal]');
    if (repBtn) {
      const meal = appState.meals.find((m) => m.id === repBtn.dataset.reportMeal);
      const first = meal?.items?.[0];
      if (first) {
        document.getElementById('rep-schema').value = first.source_schema === 'off_odbl' ? 'off_odbl' : 'nutrition';
        document.getElementById('rep-food-id').value = first.source_food_id || meal.id;
        document.getElementById('rep-food-name').textContent = `Alimento: ${first.food_name}`;
        document.getElementById('report-modal').hidden = false;
      }
      return;
    }
    const delBtn = e.target.closest('[data-del-meal]');
    if (delBtn) {
      const meal = appState.meals.find((m) => m.id === delBtn.dataset.delMeal);
      if (!meal) return;
      meal.deleted_at = new Date().toISOString();
      await putItem('meals', meal);
      await enqueueMutation('DELETE', `/v1/logs/meals/${meal.id}`);
      renderTodayView();
      showToast('Registro eliminado', async () => {
        meal.deleted_at = null;
        await putItem('meals', meal);
        renderTodayView();
      });
    }
  });

  document.getElementById('toast-action-btn').addEventListener('click', async () => {
    if (appState.lastToastUndo) {
      await appState.lastToastUndo();
      appState.lastToastUndo = null;
    }
    document.getElementById('app-toast').hidden = true;
  });

  // Log Modal Tabs
  document.querySelectorAll('.log-tab').forEach((btn) => {
    btn.addEventListener('click', () => switchLogTab(btn.dataset.logTab));
  });
  document.getElementById('catalog-search-input').addEventListener('input', renderCatalogSearch);

  document.getElementById('catalog-search-results').addEventListener('click', async (e) => {
    const row = e.target.closest('[data-pick-food]');
    if (!row) return;
    const foodId = row.dataset.pickFood;
    const found =
      appState.catalog.find((f) => String(f.food_id) === foodId) ||
      appState.customFoods.find((f) => String(f.id) === foodId);
    if (!found) return;
    const isCustom = !found.display_name;
    document.getElementById('manual-name').value = isCustom ? found.name : found.display_name;
    document.getElementById('manual-food-id').value = foodId;
    document.getElementById('manual-source-schema').value = isCustom ? 'custom' : found.source_schema || 'nutrition';
    document.getElementById('manual-source-badge').value = found.source_badge || 'comunidad';
    document.getElementById('manual-qty').value = found.portions?.[0]?.grams_equivalent || 100;
    document.getElementById('manual-unit').value = found.base_unit || 'g';
    document.getElementById('manual-kcal100').value = found.kcal_per_100;
    document.getElementById('manual-p100').value = found.protein_g_per_100 || 0;
    document.getElementById('manual-c100').value = found.carbs_g_per_100 || 0;
    document.getElementById('manual-f100').value = found.fat_g_per_100 || 0;
    switchLogTab('manual');
    updateManualCalcPreview();
  });

  document.getElementById('quick-picks-list').addEventListener('click', async (e) => {
    const copyBtn = e.target.closest('[data-copy-meal]');
    if (copyBtn) {
      const meal = appState.meals.find((m) => m.id === copyBtn.dataset.copyMeal);
      if (meal) {
        await saveMealRecord({ category: getSelectedCategory(), entryMethod: 'copy', items: (meal.items || []).map((i) => ({ ...i })) });
        document.getElementById('log-modal').hidden = true;
      }
      return;
    }
    const recBtn = e.target.closest('[data-use-recipe]');
    if (recBtn) {
      const rec = appState.recipes.find((r) => r.id === recBtn.dataset.useRecipe);
      if (rec) {
        await saveMealRecord({
          category: getSelectedCategory(),
          entryMethod: 'recipe',
          items: [
            {
              food_name: rec.name,
              source_schema: 'recipe',
              source_food_id: rec.id,
              source_badge: 'comunidad',
              quantity: 1,
              unit: 'plato',
              grams_resolved: Math.round((rec.total_grams || 300) / (rec.servings || 1)),
              cooking_method: 'otro',
              hidden_modifiers: [],
              ...rec.per_serving,
            },
          ],
        });
        document.getElementById('log-modal').hidden = true;
      }
    }
  });

  document.getElementById('recipes-list').addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-use-recipe]');
    if (!btn) return;
    const rec = appState.recipes.find((r) => r.id === btn.dataset.useRecipe);
    if (!rec) return;
    await saveMealRecord({
      category: 'comida',
      entryMethod: 'recipe',
      items: [
        {
          food_name: rec.name,
          source_schema: 'recipe',
          source_food_id: rec.id,
          source_badge: 'comunidad',
          quantity: 1,
          unit: 'plato',
          grams_resolved: Math.round((rec.total_grams || 300) / (rec.servings || 1)),
          cooking_method: 'otro',
          hidden_modifiers: [],
          ...rec.per_serving,
        },
      ],
    });
    switchView('today');
  });

  // Manual form live preview & submit
  ['manual-qty', 'manual-unit', 'manual-kcal100', 'manual-cooking', 'manual-p100', 'manual-c100', 'manual-f100'].forEach((id) => {
    document.getElementById(id).addEventListener('input', updateManualCalcPreview);
    document.getElementById(id).addEventListener('change', updateManualCalcPreview);
  });

  document.getElementById('manual-meal-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const qty = Number(document.getElementById('manual-qty').value);
    const unit = document.getElementById('manual-unit').value;
    const grams = resolveQuantityToGrams(qty, unit, []);
    const food = {
      kcal_per_100: Number(document.getElementById('manual-kcal100').value) || 0,
      protein_g_per_100: Number(document.getElementById('manual-p100').value) || 0,
      carbs_g_per_100: Number(document.getElementById('manual-c100').value) || 0,
      fat_g_per_100: Number(document.getElementById('manual-f100').value) || 0,
    };
    const cook = document.getElementById('manual-cooking').value;
    const calc = computeItemNutrients({ grams, food, cookingMethod: cook });

    await saveMealRecord({
      category: getSelectedCategory(),
      entryMethod: 'manual',
      items: [
        {
          food_name: document.getElementById('manual-name').value.trim(),
          source_schema: document.getElementById('manual-source-schema').value,
          source_food_id: document.getElementById('manual-food-id').value || null,
          source_badge: document.getElementById('manual-source-badge').value || 'comunidad',
          quantity: qty,
          unit,
          grams_resolved: grams,
          cooking_method: cook,
          hidden_modifiers: [],
          manual_kcal_per_100: food.kcal_per_100,
          ...calc,
        },
      ],
    });
    document.getElementById('log-modal').hidden = true;
    document.getElementById('manual-meal-form').reset();
  });

  // Photo IA capture & analyze
  document.getElementById('take-photo-btn').addEventListener('click', async () => {
    const status = document.getElementById('photo-status-text');
    try {
      const blob = await captureCompressedFoodPhoto();
      appState.pendingPhotoBlob = blob;
      document.getElementById('photo-preview-img').src = URL.createObjectURL(blob);
      document.getElementById('photo-size-label').textContent = `Imagen comprimida en dispositivo: ${Math.round(blob.size / 1024)} KB`;
      document.getElementById('photo-preview-wrap').hidden = false;
      document.getElementById('analyze-photo-btn').disabled = false;
      status.textContent = 'Lista para enviar a Capa 1 (solo extracción JSON).';
    } catch (err) {
      if (err.message !== 'cancelled') status.textContent = err.message;
    }
  });

  document.getElementById('analyze-photo-btn').addEventListener('click', async () => {
    if (!appState.pendingPhotoBlob) return;
    const status = document.getElementById('photo-status-text');
    status.textContent = 'Analizando imagen...';
    const formData = new FormData();
    formData.append('image', appState.pendingPhotoBlob, 'comida.jpg');
    formData.append('hints', document.getElementById('photo-hints-input').value);
    formData.append('local_date', appState.selectedDate);
    try {
      const card = await apiRequest('/v1/perceive/meal-photo', { method: 'POST', body: formData, timeoutMs: 18000 });
      openEditableCard(card, 'photo_ai');
    } catch (err) {
      status.textContent = `${err.message}. Puedes usar Voz/Texto o Búsqueda sin perder tu registro.`;
    }
  });

  // Barcode scanner + OCR fallback
  document.getElementById('scan-barcode-btn').addEventListener('click', async () => {
    const status = document.getElementById('barcode-status-text');
    try {
      const result = await scanProductBarcode({
        onOverlayChange: (visible) => {
          document.getElementById('scanner-overlay').hidden = !visible;
        },
        onCancelRef: (fn) => {
          appState.scannerCancelFn = fn;
        },
      });
      if (result.code) {
        document.getElementById('barcode-manual-input').value = result.code;
        await handleBarcodeFoundOrFallback(result.code);
      } else if (result.reason) {
        status.textContent = result.reason;
      }
    } catch (err) {
      status.textContent = err.message;
    }
  });

  document.getElementById('scanner-cancel-btn').addEventListener('click', () => {
    if (appState.scannerCancelFn) appState.scannerCancelFn();
  });
  document.getElementById('scanner-torch-btn').addEventListener('click', toggleScannerTorch);

  document.getElementById('lookup-barcode-btn').addEventListener('click', () => {
    const code = document.getElementById('barcode-manual-input').value.trim();
    if (code) handleBarcodeFoundOrFallback(code);
  });

  document.getElementById('ocr-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const payload = {
      name: document.getElementById('ocr-name').value.trim(),
      barcode: document.getElementById('ocr-barcode-val').value.trim() || null,
      base_unit: 'g',
      default_serving_grams: 100,
      kcal_per_100: Number(document.getElementById('ocr-kcal').value),
      protein_g_per_100: Number(document.getElementById('ocr-protein').value) || 0,
      carbs_g_per_100: Number(document.getElementById('ocr-carbs').value) || 0,
      fat_g_per_100: Number(document.getElementById('ocr-fat').value) || 0,
    };
    const localId = uuid();
    const customFood = { id: localId, ...payload, source_badge: 'ocr', deleted_at: null };
    appState.customFoods.push(customFood);
    await putItem('customFoods', customFood);
    await enqueueMutation('POST', '/v1/foods/ocr', payload);

    const calc = computeItemNutrients({ grams: 100, food: payload });
    await saveMealRecord({
      category: getSelectedCategory(),
      entryMethod: 'barcode',
      items: [{
        food_name: payload.name,
        source_schema: 'custom',
        source_food_id: localId,
        source_badge: 'ocr',
        quantity: 100,
        unit: 'g',
        grams_resolved: 100,
        cooking_method: 'otro',
        hidden_modifiers: [],
        manual_kcal_per_100: payload.kcal_per_100,
        ...calc,
      }],
    });
    document.getElementById('log-modal').hidden = true;
    document.getElementById('ocr-form').reset();
  });

  // Voice / Natural MX Text
  document.getElementById('voice-dictate-btn').addEventListener('click', () => {
    const status = document.getElementById('voice-status-text');
    status.textContent = 'Escuchando en español (MX)...';
    startVoiceDictationMX({
      onTranscript: (text) => {
        document.getElementById('voice-text-input').value = text;
        status.textContent = 'Texto capturado. Pulsa Interpretar comida.';
      },
      onError: (msg) => { status.textContent = msg; },
      onEnd: () => {},
    });
  });

  document.getElementById('analyze-text-btn').addEventListener('click', async () => {
    const text = document.getElementById('voice-text-input').value.trim();
    const status = document.getElementById('voice-status-text');
    if (!text) return;
    status.textContent = 'Interpretando platillo...';
    try {
      const card = await apiRequest('/v1/perceive/meal-text', {
        method: 'POST',
        body: JSON.stringify({ text, local_date: appState.selectedDate }),
      });
      openEditableCard(card, 'text_ai');
    } catch {
      status.textContent = 'Sin API IA disponible: usando coincidencia rápida offline para tu tarjeta editable.';
      openEditableCard(buildOfflineEditableFallbackFromText(text), 'text_ai');
    }
  });

  // Editable 2-Tap Card interactions
  document.getElementById('editable-card-items').addEventListener('click', (e) => {
    const stepBtn = e.target.closest('[data-ec-step]');
    if (stepBtn) {
      const idx = Number(stepBtn.dataset.ecIdx);
      const item = appState.activeCardDraft[idx];
      item.grams = Math.max(5, item.grams + Number(stepBtn.dataset.ecStep));
      renderEditableCardItems();
      return;
    }
    const modBtn = e.target.closest('[data-ec-mod]');
    if (modBtn) {
      const idx = Number(modBtn.dataset.ecIdx);
      const code = modBtn.dataset.ecMod;
      const item = appState.activeCardDraft[idx];
      if (item.selectedMods.has(code)) item.selectedMods.delete(code);
      else item.selectedMods.add(code);
      renderEditableCardItems();
    }
  });

  document.getElementById('editable-card-items').addEventListener('change', (e) => {
    if (e.target.dataset.ecGrams !== undefined) {
      const idx = Number(e.target.dataset.ecGrams);
      appState.activeCardDraft[idx].grams = Math.max(5, Number(e.target.value) || 100);
      renderEditableCardItems();
    } else if (e.target.dataset.ecCook !== undefined) {
      const idx = Number(e.target.dataset.ecCook);
      appState.activeCardDraft[idx].cooking_method = e.target.value;
      renderEditableCardItems();
    }
  });

  document.getElementById('confirm-editable-card-btn').addEventListener('click', async () => {
    const draft = appState.activeCardDraft || [];
    const items = draft.map((d) => {
      const food = d.matched_food || {};
      const c = d._calc || { calories_kcal: 0, protein_g: 0, carbs_g: 0, fat_g: 0, fiber_g: 0, added_sugar_g: 0, sodium_mg: 0 };
      return {
        food_name: food.display_name || d.detected_name,
        source_schema: food.source_schema || 'manual',
        source_food_id: food.food_id || null,
        source_badge: food.source_badge || 'comunidad',
        quantity: d.grams,
        unit: food.base_unit || 'g',
        grams_resolved: d.grams,
        cooking_method: d.cooking_method,
        hidden_modifiers: Array.from(d.selectedMods),
        ai_confidence: d.confidence,
        ...c,
      };
    });
    await saveMealRecord({
      category: getSelectedCategory(),
      entryMethod: appState.activeCardEntryMethod,
      items,
    });
    appState.activeCardDraft = null;
    document.getElementById('editable-card-modal').hidden = true;
  });

  // Weight form
  document.getElementById('weight-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const localDate = document.getElementById('weight-date-input').value;
    const weightKg = Number(document.getElementById('weight-kg-input').value);
    const entry = { local_date: localDate, weight_kg: weightKg };
    await putItem('weightLogs', entry);
    appState.weightLogs = await getAll('weightLogs');
    await enqueueMutation('PUT', '/v1/progress/weight', entry);
    document.getElementById('weight-kg-input').value = '';
    renderProgressView();
    flushOutbox().then(updateSyncBadge).catch(() => {});
    showToast('Peso guardado');
  });

  // Settings forms
  document.querySelectorAll('[data-api-preset]').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.getElementById('api-url-input').value = btn.dataset.apiPreset;
    });
  });
  document.getElementById('save-api-url-btn').addEventListener('click', async () => {
    const saved = await setApiBaseUrl(document.getElementById('api-url-input').value);
    document.getElementById('delete-account-public-link').href = `${saved}/delete-account`;
    showToast('URL guardada');
  });
  document.getElementById('force-sync-btn').addEventListener('click', async () => {
    await setApiBaseUrl(document.getElementById('api-url-input').value);
    await trySyncWithBackend({ quiet: false });
  });

  document.getElementById('settings-goals-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const payload = {
      sex: document.getElementById('sg-sex').value,
      birthDate: document.getElementById('sg-birth').value,
      heightCm: Number(document.getElementById('sg-height').value),
      weightKg: Number(document.getElementById('sg-weight').value),
      activityLevel: document.getElementById('sg-activity').value,
      goalType: document.getElementById('sg-goal').value,
      manualCalorieGoal: document.getElementById('sg-manual').value ? Number(document.getElementById('sg-manual').value) : null,
      waterGoalMl: Number(document.getElementById('sg-water').value) || 2500,
    };
    const goals = calculateGoalsWithBmrFloor(payload);
    appState.profile = { ...goals, sex: payload.sex, birth_date: payload.birthDate, height_cm: payload.heightCm, weight_kg: payload.weightKg, activity_level: payload.activityLevel, goal_type: payload.goalType };
    await setKv('profile', appState.profile);
    await enqueueMutation('PUT', '/v1/profile/goals', {
      sex: payload.sex,
      birth_date: payload.birthDate,
      height_cm: payload.heightCm,
      weight_kg: payload.weightKg,
      activity_level: payload.activityLevel,
      goal_type: payload.goalType,
      manual_calorie_goal: payload.manualCalorieGoal,
      water_goal_ml: payload.waterGoalMl,
      theme_preference: appState.theme,
    });
    const noteEl = document.getElementById('sg-safety-note');
    noteEl.hidden = !goals.safety_note;
    noteEl.textContent = goals.safety_note || '';
    renderAll();
    flushOutbox().then(updateSyncBadge).catch(() => {});
    showToast(`Meta actualizada: ${fmtNum.format(goals.daily_calorie_goal)} kcal`);
  });

  // Recipes ("Mis platos")
  document.getElementById('open-recipe-modal-btn').addEventListener('click', () => {
    document.getElementById('recipe-modal').hidden = false;
  });
  document.getElementById('recipe-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const servings = Number(document.getElementById('rec-servings').value) || 1;
    const totalKcal = Number(document.getElementById('rec-kcal').value) || 0;
    const totalP = Number(document.getElementById('rec-prot').value) || 0;
    const totalC = Number(document.getElementById('rec-carbs').value) || 0;
    const totalF = Number(document.getElementById('rec-fat').value) || 0;
    const grams = Number(document.getElementById('rec-grams').value) || 200;
    const rec = {
      id: uuid(),
      name: document.getElementById('rec-name').value.trim(),
      servings,
      total_grams: grams,
      is_favorite: true,
      per_serving: {
        calories_kcal: Math.round(totalKcal / servings),
        protein_g: Math.round((totalP / servings) * 10) / 10,
        carbs_g: Math.round((totalC / servings) * 10) / 10,
        fat_g: Math.round((totalF / servings) * 10) / 10,
        fiber_g: 0,
        added_sugar_g: 0,
        sodium_mg: 0,
      },
      items: [{ food_name: document.getElementById('rec-name').value.trim(), grams, kcal: totalKcal, protein_g: totalP, carbs_g: totalC, fat_g: totalF }],
      deleted_at: null,
    };
    appState.recipes.push(rec);
    await putItem('recipes', rec);
    await enqueueMutation('POST', '/v1/recipes', {
      name: rec.name,
      servings: rec.servings,
      is_favorite: true,
      items: rec.items,
    });
    document.getElementById('recipe-modal').hidden = true;
    document.getElementById('recipe-form').reset();
    renderSettingsView();
    showToast('Receta guardada en Mis platos');
  });

  // Report error
  document.getElementById('report-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    await enqueueMutation('POST', '/v1/foods/reports', {
      target_schema: document.getElementById('rep-schema').value,
      target_food_id: document.getElementById('rep-food-id').value,
      reason: document.getElementById('rep-reason').value,
      notes: document.getElementById('rep-notes').value.trim() || null,
    });
    document.getElementById('report-modal').hidden = true;
    document.getElementById('report-form').reset();
    flushOutbox().then(updateSyncBadge).catch(() => {});
    showToast('Reporte enviado a la cola de revisión');
  });

  // Delete account in-app
  document.getElementById('delete-account-btn').addEventListener('click', async () => {
    const ok = window.confirm('¿Eliminar permanentemente tu cuenta y todos tus datos locales y del servidor? Esta acción no se puede deshacer.');
    if (!ok) return;
    try {
      await apiRequest('/v1/account', { method: 'DELETE' });
    } catch {
      // Si está offline, al menos borramos el almacenamiento local inmediatamente
    }
    await clearAllLocalData();
    window.location.reload();
  });

  // Onboarding NLFPDPPP 2025
  document.getElementById('onboarding-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const errEl = document.getElementById('onb-error');
    const c1 = document.getElementById('consent-privacy').checked;
    const c2 = document.getElementById('consent-health').checked;
    const c3 = document.getElementById('consent-ai').checked;
    if (!c1 || !c2 || !c3) {
      errEl.textContent = 'Debes aceptar los 3 consentimientos obligatorios (NLFPDPPP 2025) para continuar.';
      errEl.hidden = false;
      return;
    }
    errEl.hidden = true;

    try {
      const payload = {
        sex: document.getElementById('onb-sex').value,
        birthDate: document.getElementById('onb-birth').value,
        heightCm: Number(document.getElementById('onb-height').value),
        weightKg: Number(document.getElementById('onb-weight').value),
        activityLevel: document.getElementById('onb-activity').value,
        goalType: document.getElementById('onb-goal').value,
      };
      const goals = calculateGoalsWithBmrFloor(payload);
      const consentRecord = {
        policy_version: POLICY_VERSION,
        privacy_notice: true,
        sensitive_health_data: true,
        ai_paid_tier: true,
        granted_at: new Date().toISOString(),
      };
      appState.consents = consentRecord;
      appState.profile = { ...goals, sex: payload.sex, birth_date: payload.birthDate, height_cm: payload.heightCm, weight_kg: payload.weightKg, activity_level: payload.activityLevel, goal_type: payload.goalType };

      await setKv('consents', consentRecord);
      await setKv('profile', appState.profile);
      await enqueueMutation('POST', '/v1/compliance/consents', {
        privacy_notice: true,
        sensitive_health_data: true,
        ai_paid_tier: true,
        client_meta: { platform: 'capacitor_or_web' },
      });
      await enqueueMutation('PUT', '/v1/profile/goals', {
        sex: payload.sex,
        birth_date: payload.birthDate,
        height_cm: payload.heightCm,
        weight_kg: payload.weightKg,
        activity_level: payload.activityLevel,
        goal_type: payload.goalType,
        water_goal_ml: 2500,
        theme_preference: appState.theme,
      });

      document.getElementById('onboarding-modal').hidden = true;
      renderAll();
      trySyncWithBackend({ quiet: true });
    } catch (err) {
      errEl.textContent = err.message;
      errEl.hidden = false;
    }
  });

  // Generic modal close
  document.addEventListener('click', (e) => {
    const closeBtn = e.target.closest('[data-close-modal]');
    if (closeBtn) {
      const m = document.getElementById(closeBtn.dataset.closeModal);
      if (m) m.hidden = true;
    }
  });
}

async function init() {
  await loadLocalState();
  bindEvents();

  registerAppRestoreHandler(async (event) => {
    if (event.type === 'photo' && event.blob) {
      appState.pendingPhotoBlob = event.blob;
      openLogModal('photo');
      document.getElementById('photo-preview-img').src = URL.createObjectURL(event.blob);
      document.getElementById('photo-preview-wrap').hidden = false;
      document.getElementById('analyze-photo-btn').disabled = false;
      document.getElementById('photo-status-text').textContent = 'Foto restaurada tras reabrir la app.';
    } else if (event.type === 'barcode' && event.code) {
      openLogModal('barcode');
      document.getElementById('barcode-manual-input').value = event.code;
      await handleBarcodeFoundOrFallback(event.code);
    }
  });

  renderAll();

  if (!appState.consents || appState.consents.policy_version !== POLICY_VERSION) {
    document.getElementById('onboarding-modal').hidden = false;
  } else {
    trySyncWithBackend({ quiet: true });
  }
}

init();
