(function () {
  'use strict';

  const Store = window.CalorieStore;
  if (!Store) return;

  const numberFormatter = new Intl.NumberFormat('es-MX');
  const fullDateFormatter = new Intl.DateTimeFormat('es-MX', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: 'numeric'
  });
  const shortDateFormatter = new Intl.DateTimeFormat('es-MX', {
    weekday: 'short',
    day: 'numeric',
    month: 'short'
  });
  const timeFormatter = new Intl.DateTimeFormat('es-MX', {
    hour: '2-digit',
    minute: '2-digit'
  });

  let state = Store.loadState(window.localStorage);
  let selectedDateKey = Store.toLocalDateKey(new Date());
  let lastDeleted = null;
  let toastTimer = null;
  let lastFocusedTrigger = null;
  let currentEntryMode = 'grams';
  let catalogForcedOpen = false;

  // DOM References
  const el = {
    headerGoalValue: document.getElementById('header-goal-value'),
    openGoalBtn: document.getElementById('open-goal-btn'),
    inlineGoalBtn: document.getElementById('inline-goal-btn'),
    prevDayBtn: document.getElementById('prev-day-btn'),
    nextDayBtn: document.getElementById('next-day-btn'),
    datePickerBtn: document.getElementById('date-picker-btn'),
    inlineDateInput: document.getElementById('inline-date-input'),
    selectedDateLabel: document.getElementById('selected-date-label'),
    pastDayBanner: document.getElementById('past-day-banner'),
    pastDayText: document.getElementById('past-day-text'),
    backToTodayBtn: document.getElementById('back-to-today-btn'),
    openHistoryBtn: document.getElementById('open-history-btn'),

    totalConsumed: document.getElementById('total-consumed'),
    remainingLabel: document.getElementById('remaining-label'),
    remainingValue: document.getElementById('remaining-value'),
    progressBar: document.getElementById('calorie-progressbar'),
    progressFill: document.getElementById('progress-fill'),
    progressPctPill: document.getElementById('progress-pct-pill'),
    progressStatusText: document.getElementById('progress-status-text'),

    miniDesayuno: document.getElementById('mini-desayuno'),
    miniComida: document.getElementById('mini-comida'),
    miniCena: document.getElementById('mini-cena'),
    miniSnack: document.getElementById('mini-snack'),

    mealsCountBadge: document.getElementById('meals-count-badge'),
    emptyDayCard: document.getElementById('empty-day-card'),
    categoriesContainer: document.getElementById('categories-container'),
    openAddMealBtn: document.getElementById('open-add-meal-btn'),

    undoToast: document.getElementById('undo-toast'),
    toastMessage: document.getElementById('toast-message'),
    undoDeleteBtn: document.getElementById('undo-delete-btn'),

    mealModalBackdrop: document.getElementById('meal-modal-backdrop'),
    mealModalTitle: document.getElementById('meal-modal-title'),
    mealForm: document.getElementById('meal-form'),
    mealEditId: document.getElementById('meal-edit-id'),
    modeGramsBtn: document.getElementById('mode-grams-btn'),
    modeManualBtn: document.getElementById('mode-manual-btn'),
    toggleCatalogBtn: document.getElementById('toggle-catalog-btn'),
    mealNameInput: document.getElementById('meal-name-input'),
    foodSuggestions: document.getElementById('food-suggestions'),
    gramsModeSection: document.getElementById('grams-mode-section'),
    manualModeSection: document.getElementById('manual-mode-section'),
    mealGramsInput: document.getElementById('meal-grams-input'),
    mealKcal100Input: document.getElementById('meal-kcal100-input'),
    gramsCalcFormula: document.getElementById('grams-calc-formula'),
    gramsCalcResult: document.getElementById('grams-calc-result'),
    mealCaloriesInput: document.getElementById('meal-calories-input'),
    mealFormError: document.getElementById('meal-form-error'),
    mealSubmitBtn: document.getElementById('meal-submit-btn'),

    goalModalBackdrop: document.getElementById('goal-modal-backdrop'),
    goalForm: document.getElementById('goal-form'),
    goalInput: document.getElementById('goal-input'),
    goalFormError: document.getElementById('goal-form-error'),

    historyModalBackdrop: document.getElementById('history-modal-backdrop'),
    historyDateInput: document.getElementById('history-date-input'),
    historyDaysCount: document.getElementById('history-days-count'),
    historyList: document.getElementById('history-list')
  };

  function formatNumber(n) {
    return numberFormatter.format(n);
  }

  function capitalize(text) {
    if (!text) return '';
    return text.charAt(0).toUpperCase() + text.slice(1);
  }

  function formatDateDisplay(dateKey, includeYear) {
    const todayKey = Store.toLocalDateKey(new Date());
    const yesterdayKey = Store.shiftDateKey(todayKey, -1);
    const dateObj = Store.parseLocalDate(dateKey);
    const formatted = capitalize(
      (includeYear ? fullDateFormatter : shortDateFormatter).format(dateObj)
    );

    if (dateKey === todayKey) return `Hoy · ${formatted}`;
    if (dateKey === yesterdayKey) return `Ayer · ${formatted}`;
    return formatted;
  }

  function formatTime(isoString) {
    if (!isoString) return '';
    const date = new Date(isoString);
    if (Number.isNaN(date.getTime())) return '';
    return timeFormatter.format(date);
  }

  function persistAndRender() {
    state = Store.saveState(window.localStorage, state);
    render();
  }

  function render() {
    const todayKey = Store.toLocalDateKey(new Date());
    if (selectedDateKey > todayKey) {
      selectedDateKey = todayKey;
    }

    const summary = Store.summarizeDay(state, selectedDateKey);
    const meals = Store.getMealsForDate(state, selectedDateKey);

    // Header & Date nav
    el.headerGoalValue.textContent = formatNumber(summary.goal);
    el.selectedDateLabel.textContent = formatDateDisplay(selectedDateKey, false);
    el.inlineDateInput.max = todayKey;
    el.inlineDateInput.value = selectedDateKey;
    el.nextDayBtn.disabled = selectedDateKey >= todayKey;

    const isPastDay = selectedDateKey < todayKey;
    el.pastDayBanner.hidden = !isPastDay;
    if (isPastDay) {
      el.pastDayText.textContent = `Consultando ${formatDateDisplay(selectedDateKey, true)}`;
    }

    // Summary metrics
    el.totalConsumed.textContent = formatNumber(summary.totalCalories);
    el.remainingValue.classList.remove('is-warning', 'is-over');
    el.progressFill.classList.remove('is-warning', 'is-over');
    el.progressPctPill.classList.remove('is-warning', 'is-over');

    if (summary.isOver) {
      el.remainingLabel.textContent = 'Excedido';
      el.remainingValue.textContent = `+${formatNumber(summary.overBy)}`;
      el.remainingValue.classList.add('is-over');
    } else {
      el.remainingLabel.textContent = 'Restantes';
      el.remainingValue.textContent = formatNumber(summary.remaining);
      if (summary.status === 'warning') {
        el.remainingValue.classList.add('is-warning');
      }
    }

    el.progressBar.setAttribute('aria-valuemax', String(summary.goal));
    el.progressBar.setAttribute('aria-valuenow', String(summary.totalCalories));
    el.progressFill.style.width = `${summary.barPercent}%`;
    if (summary.status === 'warning') {
      el.progressFill.classList.add('is-warning');
      el.progressPctPill.classList.add('is-warning');
    } else if (summary.status === 'over') {
      el.progressFill.classList.add('is-over');
      el.progressPctPill.classList.add('is-over');
    }

    el.progressPctPill.textContent = `${summary.rawPercent}%`;
    el.progressStatusText.textContent = `de ${formatNumber(summary.goal)} kcal`;

    // Category mini totals
    el.miniDesayuno.textContent = formatNumber(summary.byCategory.desayuno);
    el.miniComida.textContent = formatNumber(summary.byCategory.comida);
    el.miniCena.textContent = formatNumber(summary.byCategory.cena);
    el.miniSnack.textContent = formatNumber(summary.byCategory.snack);

    // Meals list
    const countLabel = summary.mealCount === 1 ? '1 registro' : `${summary.mealCount} registros`;
    el.mealsCountBadge.textContent = countLabel;
    el.emptyDayCard.hidden = summary.mealCount > 0;

    renderCategories(meals, summary.byCategory);
  }

  function createSvgIcon(type) {
    const svgNS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(svgNS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '2');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');

    const paths = {
      plus: ['M12 5v14', 'M5 12h14'],
      edit: ['M12 20h9', 'M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z'],
      trash: ['M3 6h18', 'M8 6V4h8v2', 'M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6', 'M10 11v6', 'M14 11v6']
    };

    for (const d of paths[type] || []) {
      const path = document.createElementNS(svgNS, 'path');
      path.setAttribute('d', d);
      svg.appendChild(path);
    }
    return svg;
  }

  function buildMealMetaText(meal, categoryLabel) {
    const parts = [];
    if (meal.grams !== undefined && meal.kcalPer100g !== undefined) {
      parts.push(`${formatNumber(meal.grams)} g (${formatNumber(meal.kcalPer100g)} kcal/100g)`);
    }
    const timeText = formatTime(meal.createdAt);
    if (timeText) {
      parts.push(parts.length > 0 ? timeText : `Registrado a las ${timeText}`);
    }
    if (parts.length === 0) {
      parts.push(categoryLabel);
    }
    return parts.join(' · ');
  }

  function renderCategories(meals, byCategory) {
    el.categoriesContainer.textContent = '';

    for (const cat of Store.CATEGORIES) {
      const catMeals = meals.filter((m) => m.category === cat.id);
      const card = document.createElement('article');
      card.className = 'category-card';

      const header = document.createElement('div');
      header.className = 'category-header';

      const titleWrap = document.createElement('div');
      titleWrap.className = 'category-title-wrap';

      const dot = document.createElement('span');
      dot.className = `mini-dot dot-${cat.id}`;

      const nameEl = document.createElement('span');
      nameEl.className = 'category-name';
      nameEl.textContent = cat.label;

      titleWrap.append(dot, nameEl);

      const rightWrap = document.createElement('div');
      rightWrap.className = 'category-header-right';

      const subtotal = document.createElement('span');
      subtotal.className = 'category-subtotal';
      subtotal.textContent = `${formatNumber(byCategory[cat.id] || 0)} kcal`;

      const addBtn = document.createElement('button');
      addBtn.type = 'button';
      addBtn.className = 'cat-add-btn';
      addBtn.dataset.action = 'add-category';
      addBtn.dataset.category = cat.id;
      addBtn.setAttribute('aria-label', `Agregar comida en ${cat.label}`);
      addBtn.title = `Agregar en ${cat.label}`;
      addBtn.appendChild(createSvgIcon('plus'));

      rightWrap.append(subtotal, addBtn);
      header.append(titleWrap, rightWrap);
      card.appendChild(header);

      if (catMeals.length > 0) {
        const list = document.createElement('ul');
        list.className = 'meal-items';

        for (const meal of catMeals) {
          const li = document.createElement('li');
          li.className = 'meal-item';

          const info = document.createElement('div');
          info.className = 'meal-info';

          const mealName = document.createElement('span');
          mealName.className = 'meal-name';
          mealName.textContent = meal.name;

          const mealMeta = document.createElement('span');
          mealMeta.className = 'meal-meta';
          mealMeta.textContent = buildMealMetaText(meal, cat.label);

          info.append(mealName, mealMeta);

          const actions = document.createElement('div');
          actions.className = 'meal-actions';

          const kcalBadge = document.createElement('span');
          kcalBadge.className = 'meal-kcal-badge';
          kcalBadge.textContent = `${formatNumber(meal.calories)} kcal`;

          const editBtn = document.createElement('button');
          editBtn.type = 'button';
          editBtn.className = 'row-icon-btn';
          editBtn.dataset.action = 'edit-meal';
          editBtn.dataset.mealId = meal.id;
          editBtn.setAttribute('aria-label', `Editar ${meal.name}`);
          editBtn.title = 'Editar';
          editBtn.appendChild(createSvgIcon('edit'));

          const deleteBtn = document.createElement('button');
          deleteBtn.type = 'button';
          deleteBtn.className = 'row-icon-btn delete-btn';
          deleteBtn.dataset.action = 'delete-meal';
          deleteBtn.dataset.mealId = meal.id;
          deleteBtn.setAttribute('aria-label', `Eliminar ${meal.name}`);
          deleteBtn.title = 'Eliminar';
          deleteBtn.appendChild(createSvgIcon('trash'));

          actions.append(kcalBadge, editBtn, deleteBtn);
          li.append(info, actions);
          list.appendChild(li);
        }

        card.appendChild(list);
      }

      el.categoriesContainer.appendChild(card);
    }
  }

  function renderHistoryList() {
    const todayKey = Store.toLocalDateKey(new Date());
    el.historyDateInput.max = todayKey;
    el.historyDateInput.value = selectedDateKey;

    const history = Store.getHistorySummaries(state);
    el.historyDaysCount.textContent = history.length === 1 ? '1 día' : `${history.length} días`;
    el.historyList.textContent = '';

    if (history.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'history-empty';
      empty.textContent = 'Todavía no hay días guardados con comidas registradas.';
      el.historyList.appendChild(empty);
      return;
    }

    for (const day of history) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'history-day-btn';
      if (day.dateKey === selectedDateKey) {
        btn.classList.add('is-active');
      }
      btn.dataset.selectHistoryDate = day.dateKey;

      const top = document.createElement('div');
      top.className = 'history-day-top';

      const dateSpan = document.createElement('span');
      dateSpan.className = 'history-day-date';
      dateSpan.textContent = formatDateDisplay(day.dateKey, true);

      const kcalSpan = document.createElement('span');
      kcalSpan.className = 'history-day-kcal';
      kcalSpan.textContent = `${formatNumber(day.totalCalories)} / ${formatNumber(day.goal)} kcal`;

      top.append(dateSpan, kcalSpan);

      const bar = document.createElement('div');
      bar.className = 'history-mini-bar';

      const fill = document.createElement('div');
      fill.className = 'history-mini-fill';
      if (day.status === 'warning') fill.classList.add('is-warning');
      if (day.status === 'over') fill.classList.add('is-over');
      fill.style.width = `${day.barPercent}%`;
      bar.appendChild(fill);

      const sub = document.createElement('div');
      sub.className = 'history-day-sub';

      const countSpan = document.createElement('span');
      countSpan.textContent = day.mealCount === 1 ? '1 comida' : `${day.mealCount} comidas`;

      const pctSpan = document.createElement('span');
      pctSpan.textContent = day.isOver
        ? `${day.rawPercent}% (+${formatNumber(day.overBy)} kcal)`
        : `${day.rawPercent}% de la meta`;

      sub.append(countSpan, pctSpan);
      btn.append(top, bar, sub);
      el.historyList.appendChild(btn);
    }
  }

  // Entry mode & grams calculation helpers
  function updateGramsPreview() {
    const grams = Number(el.mealGramsInput.value);
    const kcalPer100 = Number(el.mealKcal100Input.value);
    const total = Store.calculateCaloriesFromGrams(grams, kcalPer100);

    if (total > 0) {
      el.gramsCalcResult.textContent = `${formatNumber(total)} kcal`;
      el.gramsCalcFormula.textContent = `${formatNumber(grams)} g × ${formatNumber(kcalPer100)} kcal / 100 g`;
      el.mealCaloriesInput.value = String(total);
    } else {
      el.gramsCalcResult.textContent = '0 kcal';
      el.gramsCalcFormula.textContent = 'Elige un alimento o ingresa gramos y kcal/100g';
      el.mealCaloriesInput.value = '';
    }
  }

  function hideFoodSuggestions() {
    catalogForcedOpen = false;
    el.foodSuggestions.hidden = true;
    el.toggleCatalogBtn.classList.remove('is-open');
  }

  function renderFoodSuggestions(query, showAll) {
    if (currentEntryMode !== 'grams') {
      hideFoodSuggestions();
      return;
    }

    const matches = Store.searchFoodCatalog(query, state.customFoods);
    const list = showAll ? matches : matches.slice(0, 8);
    el.foodSuggestions.textContent = '';

    if (list.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'food-suggestions-empty';
      empty.textContent = 'No está en el catálogo: escribe sus kcal por 100 g abajo y se guardará para la próxima.';
      el.foodSuggestions.appendChild(empty);
      el.foodSuggestions.hidden = false;
      return;
    }

    for (const item of list) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'food-suggestion-item';
      btn.dataset.foodName = item.name;
      btn.dataset.foodKcal = String(item.kcalPer100g);

      const main = document.createElement('div');
      main.className = 'food-suggestion-main';

      const nameEl = document.createElement('span');
      nameEl.className = 'food-suggestion-name';
      nameEl.textContent = item.name;

      const groupEl = document.createElement('span');
      groupEl.className = 'food-suggestion-group';
      if (item.isCustom) {
        groupEl.classList.add('is-custom');
      }
      groupEl.textContent = item.group;

      main.append(nameEl, groupEl);

      const kcalEl = document.createElement('span');
      kcalEl.className = 'food-suggestion-kcal';
      kcalEl.textContent = `${formatNumber(item.kcalPer100g)} kcal/100g`;

      btn.append(main, kcalEl);
      el.foodSuggestions.appendChild(btn);
    }

    el.foodSuggestions.hidden = false;
  }

  function tryAutofillExactFood() {
    if (currentEntryMode !== 'grams') return;
    if (el.mealKcal100Input.value.trim() !== '') return;
    const rawName = el.mealNameInput.value.trim();
    if (!rawName) return;

    const normalizedQuery = rawName
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase();

    const matches = Store.searchFoodCatalog(rawName, state.customFoods);
    const exact = matches.find(
      (item) =>
        item.name
          .normalize('NFD')
          .replace(/[\u0300-\u036f]/g, '')
          .toLowerCase() === normalizedQuery
    );

    if (exact) {
      el.mealNameInput.value = exact.name;
      el.mealKcal100Input.value = String(exact.kcalPer100g);
      updateGramsPreview();
    }
  }

  function setEntryMode(mode) {
    currentEntryMode = mode === 'manual' ? 'manual' : 'grams';
    const isGrams = currentEntryMode === 'grams';

    el.modeGramsBtn.classList.toggle('is-active', isGrams);
    el.modeGramsBtn.setAttribute('aria-selected', String(isGrams));
    el.modeManualBtn.classList.toggle('is-active', !isGrams);
    el.modeManualBtn.setAttribute('aria-selected', String(!isGrams));

    el.gramsModeSection.hidden = !isGrams;
    el.manualModeSection.hidden = isGrams;
    el.toggleCatalogBtn.hidden = !isGrams;
    el.mealFormError.hidden = true;

    if (isGrams) {
      el.mealNameInput.placeholder = 'Ej. Pechuga de pollo, avena, plátano...';
      updateGramsPreview();
    } else {
      hideFoodSuggestions();
      el.mealNameInput.placeholder = 'Ej. Tacos al pastor o ensalada';
      const calculated = Store.calculateCaloriesFromGrams(
        Number(el.mealGramsInput.value),
        Number(el.mealKcal100Input.value)
      );
      if (!el.mealCaloriesInput.value && calculated > 0) {
        el.mealCaloriesInput.value = String(calculated);
      }
    }
  }

  // Modal helpers
  function openModal(backdropEl, focusEl) {
    lastFocusedTrigger = document.activeElement;
    backdropEl.hidden = false;
    document.body.style.overflow = 'hidden';
    if (focusEl) {
      window.requestAnimationFrame(() => focusEl.focus());
    }
  }

  function closeModal(backdropEl) {
    backdropEl.hidden = true;
    const anyOpen = [el.mealModalBackdrop, el.goalModalBackdrop, el.historyModalBackdrop].some((m) => !m.hidden);
    if (!anyOpen) {
      document.body.style.overflow = '';
    }
    if (lastFocusedTrigger && typeof lastFocusedTrigger.focus === 'function') {
      lastFocusedTrigger.focus();
      lastFocusedTrigger = null;
    }
  }

  function setSelectedCategoryRadio(categoryId) {
    const radios = el.mealForm.querySelectorAll('input[name="meal-category"]');
    for (const radio of radios) {
      radio.checked = radio.value === categoryId;
    }
  }

  function getSelectedCategoryRadio() {
    const checked = el.mealForm.querySelector('input[name="meal-category"]:checked');
    return checked ? checked.value : 'desayuno';
  }

  function openAddMealModal(presetCategory) {
    el.mealModalTitle.textContent = 'Registrar comida';
    el.mealSubmitBtn.textContent = 'Guardar comida';
    el.mealEditId.value = '';
    el.mealNameInput.value = '';
    el.mealCaloriesInput.value = '';
    el.mealGramsInput.value = '';
    el.mealKcal100Input.value = '';
    el.mealFormError.hidden = true;
    el.mealFormError.textContent = '';
    hideFoodSuggestions();

    const defaultCategory = presetCategory || Store.getDefaultCategoryForHour(new Date().getHours());
    setSelectedCategoryRadio(defaultCategory);
    setEntryMode('grams');
    updateGramsPreview();
    openModal(el.mealModalBackdrop, el.mealNameInput);
  }

  function openEditMealModal(mealId) {
    const meals = Store.getMealsForDate(state, selectedDateKey);
    const meal = meals.find((m) => m.id === mealId);
    if (!meal) return;

    el.mealModalTitle.textContent = 'Editar comida';
    el.mealSubmitBtn.textContent = 'Guardar cambios';
    el.mealEditId.value = meal.id;
    el.mealNameInput.value = meal.name;
    el.mealCaloriesInput.value = String(meal.calories);
    el.mealFormError.hidden = true;
    el.mealFormError.textContent = '';
    hideFoodSuggestions();

    setSelectedCategoryRadio(meal.category);

    if (meal.grams !== undefined && meal.kcalPer100g !== undefined) {
      el.mealGramsInput.value = String(meal.grams);
      el.mealKcal100Input.value = String(meal.kcalPer100g);
      setEntryMode('grams');
      updateGramsPreview();
    } else {
      el.mealGramsInput.value = '';
      el.mealKcal100Input.value = '';
      setEntryMode('manual');
    }

    openModal(el.mealModalBackdrop, el.mealNameInput);
  }

  function openGoalModal() {
    el.goalInput.value = String(state.dailyGoal);
    el.goalFormError.hidden = true;
    el.goalFormError.textContent = '';
    openModal(el.goalModalBackdrop, el.goalInput);
  }

  function openHistoryModal() {
    renderHistoryList();
    openModal(el.historyModalBackdrop, el.historyDateInput);
  }

  function showUndoToast(mealName) {
    if (toastTimer) {
      clearTimeout(toastTimer);
    }
    el.toastMessage.textContent = `"${mealName}" eliminado`;
    el.undoToast.hidden = false;
    toastTimer = window.setTimeout(() => {
      el.undoToast.hidden = true;
      lastDeleted = null;
    }, 5500);
  }

  function hideUndoToast() {
    if (toastTimer) {
      clearTimeout(toastTimer);
      toastTimer = null;
    }
    el.undoToast.hidden = true;
  }

  // Event Listeners
  el.openAddMealBtn.addEventListener('click', () => openAddMealModal());
  el.openGoalBtn.addEventListener('click', openGoalModal);
  el.inlineGoalBtn.addEventListener('click', openGoalModal);
  el.openHistoryBtn.addEventListener('click', openHistoryModal);

  el.modeGramsBtn.addEventListener('click', () => setEntryMode('grams'));
  el.modeManualBtn.addEventListener('click', () => setEntryMode('manual'));

  el.toggleCatalogBtn.addEventListener('click', () => {
    if (catalogForcedOpen && !el.foodSuggestions.hidden) {
      hideFoodSuggestions();
    } else {
      catalogForcedOpen = true;
      el.toggleCatalogBtn.classList.add('is-open');
      renderFoodSuggestions(el.mealNameInput.value, true);
    }
  });

  el.mealNameInput.addEventListener('input', () => {
    if (currentEntryMode !== 'grams') return;
    const val = el.mealNameInput.value.trim();
    if (val.length > 0 || catalogForcedOpen) {
      renderFoodSuggestions(val, catalogForcedOpen && val.length === 0);
    } else {
      hideFoodSuggestions();
    }
  });

  el.mealNameInput.addEventListener('blur', () => {
    window.setTimeout(() => {
      tryAutofillExactFood();
    }, 120);
  });

  el.mealGramsInput.addEventListener('focus', tryAutofillExactFood);
  el.mealGramsInput.addEventListener('input', updateGramsPreview);
  el.mealKcal100Input.addEventListener('input', updateGramsPreview);

  el.foodSuggestions.addEventListener('click', (event) => {
    const itemBtn = event.target.closest('.food-suggestion-item');
    if (!itemBtn) return;

    el.mealNameInput.value = itemBtn.dataset.foodName || '';
    el.mealKcal100Input.value = itemBtn.dataset.foodKcal || '';
    hideFoodSuggestions();
    updateGramsPreview();

    if (!el.mealGramsInput.value) {
      el.mealGramsInput.focus();
    }
  });

  el.mealForm.addEventListener('click', (event) => {
    const presetBtn = event.target.closest('[data-grams-preset]');
    if (!presetBtn) return;
    tryAutofillExactFood();
    el.mealGramsInput.value = presetBtn.dataset.gramsPreset;
    updateGramsPreview();
  });

  el.prevDayBtn.addEventListener('click', () => {
    selectedDateKey = Store.shiftDateKey(selectedDateKey, -1);
    hideUndoToast();
    render();
  });

  el.nextDayBtn.addEventListener('click', () => {
    const todayKey = Store.toLocalDateKey(new Date());
    const nextKey = Store.shiftDateKey(selectedDateKey, 1);
    if (nextKey <= todayKey) {
      selectedDateKey = nextKey;
      hideUndoToast();
      render();
    }
  });

  el.backToTodayBtn.addEventListener('click', () => {
    selectedDateKey = Store.toLocalDateKey(new Date());
    hideUndoToast();
    render();
  });

  el.datePickerBtn.addEventListener('click', () => {
    if (typeof el.inlineDateInput.showPicker === 'function') {
      try {
        el.inlineDateInput.showPicker();
        return;
      } catch (_err) {
        // Fallback to history modal with date selector
      }
    }
    openHistoryModal();
  });

  el.inlineDateInput.addEventListener('change', () => {
    const chosen = el.inlineDateInput.value;
    const todayKey = Store.toLocalDateKey(new Date());
    if (Store.isValidDateKey(chosen) && chosen <= todayKey) {
      selectedDateKey = chosen;
      hideUndoToast();
      render();
    }
  });

  el.historyDateInput.addEventListener('change', () => {
    const chosen = el.historyDateInput.value;
    const todayKey = Store.toLocalDateKey(new Date());
    if (Store.isValidDateKey(chosen) && chosen <= todayKey) {
      selectedDateKey = chosen;
      hideUndoToast();
      closeModal(el.historyModalBackdrop);
      render();
    }
  });

  el.historyList.addEventListener('click', (event) => {
    const btn = event.target.closest('[data-select-history-date]');
    if (!btn) return;
    const dateKey = btn.dataset.selectHistoryDate;
    if (Store.isValidDateKey(dateKey)) {
      selectedDateKey = dateKey;
      hideUndoToast();
      closeModal(el.historyModalBackdrop);
      render();
    }
  });

  el.categoriesContainer.addEventListener('click', (event) => {
    const actionBtn = event.target.closest('[data-action]');
    if (!actionBtn) return;

    const action = actionBtn.dataset.action;
    if (action === 'add-category') {
      openAddMealModal(actionBtn.dataset.category);
    } else if (action === 'edit-meal') {
      openEditMealModal(actionBtn.dataset.mealId);
    } else if (action === 'delete-meal') {
      const mealId = actionBtn.dataset.mealId;
      const currentMeals = Store.getMealsForDate(state, selectedDateKey);
      const index = currentMeals.findIndex((m) => m.id === mealId);
      const result = Store.deleteMeal(state, selectedDateKey, mealId);
      if (result.removed) {
        lastDeleted = {
          dateKey: selectedDateKey,
          meal: result.removed,
          index
        };
        state = result.state;
        persistAndRender();
        showUndoToast(result.removed.name);
      }
    }
  });

  el.undoDeleteBtn.addEventListener('click', () => {
    if (!lastDeleted) return;
    state = Store.restoreMeal(state, lastDeleted.dateKey, lastDeleted.meal, lastDeleted.index);
    selectedDateKey = lastDeleted.dateKey;
    lastDeleted = null;
    hideUndoToast();
    persistAndRender();
  });

  el.mealForm.addEventListener('submit', (event) => {
    event.preventDefault();
    const editId = el.mealEditId.value.trim();

    if (currentEntryMode === 'grams') {
      tryAutofillExactFood();
    }

    const payload = currentEntryMode === 'grams'
      ? {
          entryMode: 'grams',
          name: el.mealNameInput.value,
          grams: el.mealGramsInput.value === '' ? NaN : Number(el.mealGramsInput.value),
          kcalPer100g: el.mealKcal100Input.value === '' ? NaN : Number(el.mealKcal100Input.value),
          category: getSelectedCategoryRadio()
        }
      : {
          entryMode: 'manual',
          name: el.mealNameInput.value,
          calories: el.mealCaloriesInput.value === '' ? NaN : Number(el.mealCaloriesInput.value),
          category: getSelectedCategoryRadio()
        };

    try {
      if (editId) {
        state = Store.updateMeal(state, selectedDateKey, editId, payload);
      } else {
        state = Store.addMeal(state, selectedDateKey, payload);
      }
      closeModal(el.mealModalBackdrop);
      persistAndRender();
    } catch (err) {
      el.mealFormError.textContent = err.message || 'Verifica los datos ingresados.';
      el.mealFormError.hidden = false;
    }
  });

  el.goalForm.addEventListener('submit', (event) => {
    event.preventDefault();
    try {
      state = Store.setDailyGoal(state, Number(el.goalInput.value));
      closeModal(el.goalModalBackdrop);
      persistAndRender();
    } catch (err) {
      el.goalFormError.textContent = err.message || 'Meta inválida.';
      el.goalFormError.hidden = false;
    }
  });

  el.goalForm.addEventListener('click', (event) => {
    const presetBtn = event.target.closest('[data-goal-preset]');
    if (!presetBtn) return;
    el.goalInput.value = presetBtn.dataset.goalPreset;
    el.goalFormError.hidden = true;
  });

  // Close modal via close button or backdrop click
  document.addEventListener('click', (event) => {
    const closeBtn = event.target.closest('[data-close-modal]');
    if (closeBtn) {
      const targetId = closeBtn.dataset.closeModal;
      const modal = document.getElementById(targetId);
      if (modal) closeModal(modal);
      return;
    }

    if (event.target.classList && event.target.classList.contains('modal-backdrop')) {
      closeModal(event.target);
    }
  });

  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    if (!el.foodSuggestions.hidden) {
      hideFoodSuggestions();
      return;
    }
    if (!el.mealModalBackdrop.hidden) closeModal(el.mealModalBackdrop);
    if (!el.goalModalBackdrop.hidden) closeModal(el.goalModalBackdrop);
    if (!el.historyModalBackdrop.hidden) closeModal(el.historyModalBackdrop);
  });

  // Initial render
  render();
})();
