(function () {
  'use strict';

  const C = window.HodorCalc;
  const STORAGE_KEY = 'hodor_pwa_state_v1';
  const THEME_KEY = 'hodor_pwa_theme_v1';

  let state = loadState();
  const initialPeriod = C.getPayrollPeriodForDate(C.toDateStr(new Date()), state.settings.payrollStartDay);
  let viewYear = initialPeriod.year;
  let viewMonth = initialPeriod.month;
  let logFilter = 'recorded';
  let activeTab = 'today';
  let modalStatus = 'work';
  let adjType = 'addition';
  let undoTimer = null;
  let undoSnapshot = null;

  function loadState() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        const migratedSettings = C.mergeSettings(parsed.settings);
        if (!parsed.settingsVersion || parsed.settingsVersion < 2) {
          if (migratedSettings.divisorMode === 'fixed30') {
            migratedSettings.divisorMode = 'workdays';
          }
        }
        return {
          settingsVersion: 2,
          settings: migratedSettings,
          records: parsed.records && typeof parsed.records === 'object' ? parsed.records : {},
          adjustments: Array.isArray(parsed.adjustments) ? parsed.adjustments : []
        };
      }
    } catch (_) {}
    return {
      settingsVersion: 2,
      settings: C.mergeSettings(C.DEFAULT_SETTINGS),
      records: {},
      adjustments: []
    };
  }

  function saveState() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch (e) {
      showToast('تعذّر الحفظ في ذاكرة الجهاز');
    }
  }

  function cloneState() {
    return JSON.parse(JSON.stringify(state));
  }

  function applyTheme(theme) {
    document.documentElement.setAttribute('data-theme', theme);
    const moon = document.getElementById('icon-moon');
    const sun = document.getElementById('icon-sun');
    if (moon && sun) {
      moon.style.display = theme === 'dark' ? 'none' : 'block';
      sun.style.display = theme === 'dark' ? 'block' : 'none';
    }
    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) metaTheme.setAttribute('content', theme === 'dark' ? '#0b1311' : '#0f766e');
  }

  function initTheme() {
    let saved = null;
    try { saved = localStorage.getItem(THEME_KEY); } catch (_) {}
    let prefersDark = false;
    try { prefersDark = Boolean(window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches); } catch (_) {}
    applyTheme(saved || (prefersDark ? 'dark' : 'light'));
  }

  function showToast(msg, allowUndo = false) {
    const toast = document.getElementById('toast');
    const msgEl = document.getElementById('toast-msg');
    const undoBtn = document.getElementById('toast-undo');
    msgEl.textContent = msg;
    undoBtn.style.display = allowUndo && undoSnapshot ? 'inline-block' : 'none';
    toast.classList.add('show');
    if (undoTimer) clearTimeout(undoTimer);
    undoTimer = setTimeout(() => {
      toast.classList.remove('show');
      undoSnapshot = null;
    }, allowUndo ? 5000 : 2800);
  }

  function currentTimeHHMM() {
    const now = new Date();
    return `${C.pad2(now.getHours())}:${C.pad2(now.getMinutes())}`;
  }

  function currentTimeLabel() {
    const now = new Date();
    return `${C.pad2(now.getHours())}:${C.pad2(now.getMinutes())}:${C.pad2(now.getSeconds())}`;
  }

  function currentDateStr() {
    return C.toDateStr(new Date());
  }

  function getActivePeriod() {
    return C.getPayrollPeriod(viewYear, viewMonth, state.settings.payrollStartDay);
  }

  function formatArabicDateFull(dateStr) {
    const d = C.parseDateStr(dateStr);
    if (!d) return dateStr;
    return `${C.AR_DAYS[d.getDay()]}، ${d.getDate()} ${C.AR_MONTHS[d.getMonth()]} ${d.getFullYear()}`;
  }

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function switchTab(tab) {
    activeTab = tab;
    document.querySelectorAll('.tab-panel').forEach((p) => p.classList.toggle('active', p.id === `tab-${tab}`));
    document.querySelectorAll('.nav-btn').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
    renderAll();
    window.scrollTo({ top: 0, behavior: 'auto' });
  }

  function renderHeader() {
    const s = state.settings;
    document.getElementById('header-shift-sub').textContent =
      `${C.formatTime12Ar(s.shiftStart)} – ${C.formatTime12Ar(s.shiftEnd)}`;
  }

  function renderLiveClock() {
    const el = document.getElementById('live-clock');
    if (el) el.textContent = currentTimeLabel();
  }

  function buildDayBreakdownHTML(res, rates, s) {
    const cur = s.currency;
    const rows = [];

    if (res.status === 'absent') {
      rows.push(`
        <div class="breakdown-item">
          <div class="breakdown-label">
            <span>غياب بدون إذن</span>
            <span class="breakdown-sub">خصم ${s.absentMult}× قيمة اليوم (${C.formatMoney(rates.dailyRate, cur)})</span>
          </div>
          <span class="breakdown-val val-danger tabular">${C.formatMoney(-res.absentDeduction, cur, true)}</span>
        </div>`);
      return `<div class="breakdown-list">${rows.join('')}</div>`;
    }

    if (res.status === 'paid_leave') {
      return `<div class="empty-state">إجازة مدفوعة — لا يوجد خصم</div>`;
    }
    if (res.status === 'holiday' && !res.checkIn) {
      return `<div class="empty-state">إجازة رسمية${res.holidayName ? ' (' + escapeHtml(res.holidayName) + ')' : ''} — مدفوعة بالكامل</div>`;
    }
    if (res.status === 'weekend' && !res.checkIn) {
      return `<div class="empty-state">عطلة أسبوعية — لا يوجد خصم</div>`;
    }
    if (!res.checkIn && !res.checkOut) {
      return `<div class="empty-state">لم يُسجّل حضور اليوم بعد. اضغط زر <strong>تسجيل حضور الآن</strong> عند وصولك.</div>`;
    }

    rows.push(`
      <div class="breakdown-item">
        <div class="breakdown-label">
          <span>الحضور والانصراف</span>
          <span class="breakdown-sub">${res.inProgress ? 'جاري العمل حالياً...' : (res.workedMin > 0 ? 'إجمالي الدوام: ' + C.formatDurationAr(res.workedMin) : 'غير مكتمل')}</span>
        </div>
        <span class="breakdown-val tabular">${res.checkIn ? C.formatTime12Ar(res.checkIn) : '—'} ← ${res.checkOut ? C.formatTime12Ar(res.checkOut) : 'الآن'}</span>
      </div>`);

    if (res.isOffDay && res.holidayOtMin > 0) {
      rows.push(`
        <div class="breakdown-item">
          <div class="breakdown-label">
            <span>عمل يوم إجازة (${res.holidayName || 'جمعة'})</span>
            <span class="breakdown-sub">${C.formatDurationAr(res.holidayOtMin)} × ${s.holidayOtMult}</span>
          </div>
          <span class="breakdown-val val-success tabular">${C.formatMoney(res.otBonus, cur, true)}</span>
        </div>`);
    } else {
      if (res.earlyOtMin > 0) {
        rows.push(`
          <div class="breakdown-item">
            <div class="breakdown-label">
              <span>أوفر تايم قبل الشفت (قبل ${C.formatTime12Ar(s.shiftStart)})</span>
              <span class="breakdown-sub">${C.formatDurationAr(res.earlyOtMin)} × ${s.earlyOtMult} = ${C.formatDurationAr(res.earlyOtMin * s.earlyOtMult)} أجر</span>
            </div>
            <span class="breakdown-val val-success tabular">${C.formatMoney(res.earlyOtMin * s.earlyOtMult * rates.minuteRate, cur, true)}</span>
          </div>`);
      }

      if (res.withinGrace) {
        rows.push(`
          <div class="breakdown-item">
            <div class="breakdown-label">
              <span>تأخير داخل فترة السماح</span>
              <span class="breakdown-sub">${res.rawLateMin} دقيقة (السماح ${s.lateGraceMin} د)</span>
            </div>
            <span class="breakdown-val val-muted tabular">0 ${cur}</span>
          </div>`);
      } else if (res.lateDeduction > 0) {
        const parts = [];
        if (res.lateTier1Min > 0) parts.push(`${res.lateTier1Min} د × ${s.lateTier1Mult}`);
        if (res.lateTier2Min > 0) parts.push(`${res.lateTier2Min} د × ${s.lateTier2Mult}`);
        rows.push(`
          <div class="breakdown-item">
            <div class="breakdown-label">
              <span>خصم تأخير (${res.rawLateMin} د تأخير)</span>
              <span class="breakdown-sub">${parts.join(' + ')} = ${res.latePenaltyUnits} د خصم</span>
            </div>
            <span class="breakdown-val val-danger tabular">${C.formatMoney(-(res.lateDeduction), cur, true)}</span>
          </div>`);
      }

      if (res.lateOtMin > 0) {
        rows.push(`
          <div class="breakdown-item">
            <div class="breakdown-label">
              <span>أوفر تايم بعد الشفت (بعد ${C.formatTime12Ar(s.shiftEnd)})</span>
              <span class="breakdown-sub">${C.formatDurationAr(res.lateOtMin)} × ${s.lateOtMult} = ${C.formatDurationAr(res.lateOtMin * s.lateOtMult)} أجر</span>
            </div>
            <span class="breakdown-val val-success tabular">${C.formatMoney(res.lateOtMin * s.lateOtMult * rates.minuteRate, cur, true)}</span>
          </div>`);
      }

      if (res.earlyLeaveDeduction > 0) {
        rows.push(`
          <div class="breakdown-item">
            <div class="breakdown-label">
              <span>انصراف مبكر قبل ${C.formatTime12Ar(s.shiftEnd)}</span>
              <span class="breakdown-sub">${res.rawEarlyLeaveMin} دقيقة × ${s.earlyLeaveMult}</span>
            </div>
            <span class="breakdown-val val-danger tabular">${C.formatMoney(-(res.earlyLeaveDeduction), cur, true)}</span>
          </div>`);
      }
    }

    if (res.note) {
      rows.push(`
        <div class="breakdown-item">
          <div class="breakdown-label">
            <span>ملاحظة</span>
            <span class="breakdown-sub">${escapeHtml(res.note)}</span>
          </div>
        </div>`);
    }

    return `<div class="breakdown-list">${rows.join('')}</div>`;
  }

  function renderTodayTab() {
    const todayStr = currentDateStr();
    const s = state.settings;
    const todayPeriod = C.getPayrollPeriodForDate(todayStr, s.payrollStartDay);
    const summary = C.calculatePeriodSummary(todayPeriod, state.records, state.adjustments, s);
    const todayRes = C.calculateDay(todayStr, state.records[todayStr] || null, s, summary.rates);

    document.getElementById('today-date-label').textContent = formatArabicDateFull(todayStr);
    document.getElementById('today-shift-info').textContent =
      `الشفت الرسمي: ${C.formatTime12Ar(s.shiftStart)} – ${C.formatTime12Ar(s.shiftEnd)} (${summary.rates.shiftHours} ساعات)`;

    const typeBadge = document.getElementById('today-type-badge');
    if (todayRes.isOfficialHoliday) {
      typeBadge.textContent = todayRes.holidayName || 'إجازة رسمية';
      typeBadge.className = 'badge badge-info';
    } else if (todayRes.isWeekend) {
      typeBadge.textContent = 'عطلة أسبوعية';
      typeBadge.className = 'badge badge-info';
    } else {
      typeBadge.textContent = 'يوم عمل';
      typeBadge.className = 'badge badge-primary';
    }

    const actionArea = document.getElementById('today-action-area');
    if (todayRes.status === 'absent') {
      actionArea.innerHTML = `
        <button type="button" class="punch-btn done" id="btn-edit-today-inline" style="color:var(--danger);background:var(--danger-soft);border-color:transparent">
          مُسجّل غياب اليوم — اضغط للتعديل
        </button>`;
      document.getElementById('btn-edit-today-inline').onclick = () => openDayModal(todayStr);
    } else if (todayRes.status === 'paid_leave') {
      actionArea.innerHTML = `
        <button type="button" class="punch-btn done" id="btn-edit-today-inline" style="color:var(--info);background:var(--info-soft);border-color:transparent">
          مُسجّل إجازة مدفوعة اليوم — اضغط للتعديل
        </button>`;
      document.getElementById('btn-edit-today-inline').onclick = () => openDayModal(todayStr);
    } else if (todayRes.inProgress) {
      const nowMin = new Date().getHours() * 60 + new Date().getMinutes();
      const inMin = C.parseTimeToMinutes(todayRes.checkIn) || 0;
      const elapsed = nowMin >= inMin ? nowMin - inMin : 0;
      const liveHint = todayRes.earlyOtMin > 0
        ? `أوفر تايم مبكر: ${todayRes.earlyOtMin} د`
        : todayRes.lateDeduction > 0
          ? `تأخير: ${todayRes.rawLateMin} د`
          : todayRes.withinGrace
            ? `سماح (${todayRes.rawLateMin} د)`
            : 'في الموعد';
      actionArea.innerHTML = `
        <button type="button" class="punch-btn out" id="btn-clock-out">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" y1="12" x2="9" y2="12"/></svg>
          تسجيل انصراف الآن
        </button>
        <div class="live-session-bar">
          <span>حضرت: <strong class="tabular">${C.formatTime12Ar(todayRes.checkIn)}</strong> (${liveHint})</span>
          <span class="tabular" style="font-weight:800;color:var(--primary)">${C.formatDurationAr(elapsed)}</span>
        </div>`;
      document.getElementById('btn-clock-out').onclick = handleClockOut;
    } else if (todayRes.checkIn && todayRes.checkOut) {
      actionArea.innerHTML = `
        <button type="button" class="punch-btn done" id="btn-edit-today-inline">
          تم تسجيل اليوم (${C.formatTime12Ar(todayRes.checkIn)} ← ${C.formatTime12Ar(todayRes.checkOut)}) · تعديل
        </button>`;
      document.getElementById('btn-edit-today-inline').onclick = () => openDayModal(todayStr);
    } else {
      actionArea.innerHTML = `
        <button type="button" class="punch-btn in" id="btn-clock-in">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"><path d="M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4"/><polyline points="10 17 15 12 10 7"/><line x1="15" y1="12" x2="3" y2="12"/></svg>
          تسجيل حضور الآن
        </button>`;
      document.getElementById('btn-clock-in').onclick = handleClockIn;
    }

    const netBadge = document.getElementById('today-net-badge');
    netBadge.textContent = C.formatMoney(todayRes.netImpact, s.currency, true);
    if (todayRes.netImpact > 0.004) netBadge.className = 'badge badge-success tabular';
    else if (todayRes.netImpact < -0.004) netBadge.className = 'badge badge-danger tabular';
    else netBadge.className = 'badge badge-muted tabular';

    document.getElementById('today-breakdown-body').innerHTML = buildDayBreakdownHTML(todayRes, summary.rates, s);

    document.getElementById('home-month-title').textContent = `ملخص ${todayPeriod.label}`;
    document.getElementById('home-month-stats').innerHTML = `
      <div class="stat-box">
        <span class="stat-num val-primary tabular">${C.formatMoney(summary.totals.netSalary, s.currency)}</span>
        <span class="stat-label">صافي متوقع</span>
      </div>
      <div class="stat-box">
        <span class="stat-num val-success tabular">${C.formatMoney(summary.totals.otBonus, s.currency, true)}</span>
        <span class="stat-label">أوفر تايم</span>
      </div>
      <div class="stat-box">
        <span class="stat-num val-danger tabular">${C.formatMoney(-(summary.totals.totalDeductions), s.currency, true)}</span>
        <span class="stat-label">إجمالي الخصم</span>
      </div>`;
  }

  function handleClockIn() {
    const todayStr = currentDateStr();
    const nowTime = currentTimeHHMM();
    undoSnapshot = cloneState();
    state.records[todayStr] = {
      status: 'work',
      checkIn: nowTime,
      checkOut: '',
      nextDayCheckout: false,
      note: state.records[todayStr]?.note || ''
    };
    saveState();
    renderAll();
    const res = C.calculateDay(todayStr, state.records[todayStr], state.settings);
    let extra = '';
    if (res.earlyOtMin > 0) extra = ` — أوفر تايم مبكر ${res.earlyOtMin} د!`;
    else if (res.withinGrace) extra = ` — داخل السماح (${res.rawLateMin} د)`;
    else if (res.lateDeduction > 0) extra = ` — تأخير ${res.rawLateMin} د`;
    showToast(`تم تسجيل الحضور الساعة ${C.formatTime12Ar(nowTime)}${extra}`, true);
  }

  function handleClockOut() {
    const todayStr = currentDateStr();
    const rec = state.records[todayStr];
    if (!rec) return;
    const nowTime = currentTimeHHMM();
    const inMin = C.parseTimeToMinutes(rec.checkIn);
    const outMin = C.parseTimeToMinutes(nowTime);
    undoSnapshot = cloneState();
    state.records[todayStr] = {
      ...rec,
      status: 'work',
      checkOut: nowTime,
      nextDayCheckout: inMin !== null && outMin !== null && outMin < inMin
    };
    saveState();
    renderAll();
    const res = C.calculateDay(todayStr, state.records[todayStr], state.settings);
    showToast(`تم تسجيل الانصراف الساعة ${C.formatTime12Ar(nowTime)} (صافي اليوم ${C.formatMoney(res.netImpact, state.settings.currency, true)})`, true);
  }

  function renderLogTab() {
    const period = getActivePeriod();
    const summary = C.calculatePeriodSummary(period, state.records, state.adjustments, state.settings);
    const s = state.settings;
    const todayStr = currentDateStr();

    document.getElementById('log-period-label').textContent = period.label;
    document.getElementById('log-period-range').textContent = period.rangeLabel;

    // Calendar starting on Saturday (6)
    const weekOrder = [6, 0, 1, 2, 3, 4, 5];
    document.getElementById('cal-weekdays').innerHTML = weekOrder.map((d) => `<div>${C.AR_DAYS_SHORT[d]}</div>`).join('');

    const firstDate = C.parseDateStr(period.startDate);
    const startOffset = weekOrder.indexOf(firstDate.getDay());
    const cells = [];
    for (let i = 0; i < startOffset; i++) {
      cells.push('<div class="cal-cell empty"></div>');
    }

    for (const dayRes of summary.dayResults) {
      const dObj = C.parseDateStr(dayRes.dateStr);
      const classes = ['cal-cell'];
      if (dayRes.dateStr === todayStr) classes.push('today');
      if (dayRes.status === 'absent') classes.push('has-absent');
      else if (dayRes.status === 'paid_leave' || (dayRes.status === 'holiday' && !dayRes.checkIn)) classes.push('has-leave');
      else if (dayRes.status === 'work') {
        if (dayRes.totalOtMin > 0 && dayRes.lateDeduction > 0) classes.push('has-late');
        else if (dayRes.totalOtMin > 0) classes.push('has-ot');
        else if (dayRes.lateDeduction > 0 || dayRes.earlyLeaveDeduction > 0) classes.push('has-late');
        else classes.push('has-ok');
      } else if (dayRes.isWeekend) classes.push('weekend');

      const dots = [];
      if (dayRes.totalOtMin > 0) dots.push('<span class="cal-dot" style="background:var(--success)"></span>');
      if (dayRes.lateDeduction > 0 || dayRes.earlyLeaveDeduction > 0) dots.push('<span class="cal-dot" style="background:var(--warning)"></span>');
      if (dayRes.status === 'absent') dots.push('<span class="cal-dot" style="background:var(--danger)"></span>');

      cells.push(`
        <button type="button" class="${classes.join(' ')}" data-edit-date="${dayRes.dateStr}">
          <span class="tabular">${dObj.getDate()}</span>
          <span class="cal-dots">${dots.join('')}</span>
        </button>`);
    }
    document.getElementById('cal-grid').innerHTML = cells.join('');
    document.querySelectorAll('#cal-grid [data-edit-date]').forEach((btn) => {
      btn.onclick = () => openDayModal(btn.dataset.editDate);
    });

    // Filtered list (most recent first)
    const filtered = [...summary.dayResults].reverse().filter((d) => {
      if (logFilter === 'all') return true;
      if (logFilter === 'ot') return d.totalOtMin > 0;
      if (logFilter === 'late') return d.lateDeduction > 0 || d.withinGrace;
      if (logFilter === 'absent') return d.status === 'absent' || d.status === 'paid_leave' || d.status === 'holiday';
      return d.hasRecord;
    });

    const listEl = document.getElementById('log-list');
    if (filtered.length === 0) {
      listEl.innerHTML = `<div class="card empty-state">لا توجد أيام مطابقة للفلتر الحالي. اضغط على أي يوم في التقويم للتسجيل.</div>`;
      return;
    }

    listEl.innerHTML = filtered.map((d) => {
      const dObj = C.parseDateStr(d.dateStr);
      const chips = [];
      let mainText = '';
      if (d.status === 'work') {
        mainText = `${d.checkIn ? C.formatTime12Ar(d.checkIn) : '—'} ← ${d.checkOut ? C.formatTime12Ar(d.checkOut) : 'مفتوح'}`;
        if (d.inProgress) chips.push('<span class="badge badge-warning">لم ينصرف بعد</span>');
        if (d.holidayOtMin > 0) chips.push(`<span class="badge badge-success">إجازة +${C.formatDurationAr(d.holidayOtMin)}</span>`);
        if (d.earlyOtMin > 0) chips.push(`<span class="badge badge-success">مبكر ${d.earlyOtMin} د</span>`);
        if (d.lateOtMin > 0) chips.push(`<span class="badge badge-success">إضافي ${d.lateOtMin} د</span>`);
        if (d.withinGrace) chips.push(`<span class="badge badge-muted">سماح ${d.rawLateMin} د</span>`);
        if (d.lateDeduction > 0) chips.push(`<span class="badge badge-danger">تأخير ${d.rawLateMin} د</span>`);
        if (d.earlyLeaveDeduction > 0) chips.push(`<span class="badge badge-warning">مبكر ${d.rawEarlyLeaveMin} د</span>`);
      } else if (d.status === 'absent') {
        mainText = 'غياب بدون إذن';
        chips.push('<span class="badge badge-danger">خصم غياب</span>');
      } else if (d.status === 'paid_leave') {
        mainText = 'إجازة مدفوعة';
        chips.push('<span class="badge badge-info">بدون خصم</span>');
      } else if (d.status === 'holiday') {
        mainText = d.holidayName || 'إجازة رسمية';
        chips.push('<span class="badge badge-info">إجازة رسمية</span>');
      } else if (d.status === 'weekend') {
        mainText = 'عطلة أسبوعية';
      } else {
        mainText = 'غير مسجل';
      }

      const netClass = d.netImpact > 0.004 ? 'val-success' : d.netImpact < -0.004 ? 'val-danger' : 'val-muted';
      const netText = d.hasRecord || d.netImpact !== 0 ? C.formatMoney(d.netImpact, s.currency, true) : '—';

      return `
        <button type="button" class="log-item" data-edit-date="${d.dateStr}">
          <div class="log-date-col">
            <span class="log-date-num tabular">${dObj.getDate()}</span>
            <span class="log-date-day">${d.dayNameShort}</span>
          </div>
          <div class="log-main-col">
            <div class="log-times tabular">${escapeHtml(mainText)}</div>
            ${chips.length ? `<div class="log-chips">${chips.join('')}</div>` : ''}
            ${d.note ? `<span class="breakdown-sub">${escapeHtml(d.note)}</span>` : ''}
          </div>
          <div class="log-net tabular ${netClass}">${netText}</div>
        </button>`;
    }).join('');

    listEl.querySelectorAll('[data-edit-date]').forEach((btn) => {
      btn.onclick = () => openDayModal(btn.dataset.editDate);
    });
  }

  function renderSalaryTab() {
    const period = getActivePeriod();
    const summary = C.calculatePeriodSummary(period, state.records, state.adjustments, state.settings);
    const { rates, counts, totals, settings: s, periodAdjustments } = summary;
    const cur = s.currency;

    document.getElementById('sal-period-label').textContent = period.label;
    document.getElementById('sal-period-range').textContent = period.rangeLabel;
    document.getElementById('sal-hero-period').textContent = period.label;
    document.getElementById('sal-net-amount').textContent = C.formatMoney(totals.netSalary, cur);
    document.getElementById('sal-hero-base').textContent = C.formatMoney(s.monthlySalary, cur);
    document.getElementById('sal-hero-add').textContent = `${C.formatMoney(totals.totalAdditions, cur, true)}`;
    document.getElementById('sal-hero-ded').textContent = `${C.formatMoney(-(totals.totalDeductions), cur, true)}`;
    document.getElementById('sal-rate-pill').textContent =
      `الساعة: ${C.formatMoney(rates.hourlyRate, cur)} · اليوم: ${C.formatMoney(rates.dailyRate, cur)}`;

    const otDetail = [];
    if (totals.earlyOtMin > 0) otDetail.push(`قبل الشفت ${C.formatDurationAr(totals.earlyOtMin)}`);
    if (totals.lateOtMin > 0) otDetail.push(`بعد الشفت ${C.formatDurationAr(totals.lateOtMin)}`);
    if (totals.holidayOtMin > 0) otDetail.push(`إجازات ${C.formatDurationAr(totals.holidayOtMin)}`);

    const lateDetail = [];
    if (totals.lateTier1Min > 0) lateDetail.push(`${totals.lateTier1Min} د × ${s.lateTier1Mult}`);
    if (totals.lateTier2Min > 0) lateDetail.push(`${totals.lateTier2Min} د × ${s.lateTier2Mult}`);

    document.getElementById('sal-breakdown-list').innerHTML = `
      <div class="breakdown-item">
        <div class="breakdown-label">
          <span>المرتب الأساسي</span>
          <span class="breakdown-sub">مقسوم على ${rates.divisorDays} يوم × ${rates.shiftHours} س</span>
        </div>
        <span class="breakdown-val tabular">${C.formatMoney(s.monthlySalary, cur)}</span>
      </div>
      <div class="breakdown-item">
        <div class="breakdown-label">
          <span>الأوفر تايم (الإضافي)</span>
          <span class="breakdown-sub">${otDetail.length ? otDetail.join(' · ') : 'لا يوجد إضافي مسجل'}</span>
        </div>
        <span class="breakdown-val val-success tabular">${C.formatMoney(totals.otBonus, cur, true)}</span>
      </div>
      <div class="breakdown-item">
        <div class="breakdown-label">
          <span>الإضافات والمكافآت اليدوية</span>
          <span class="breakdown-sub">${periodAdjustments.filter((a) => a.type === 'addition').length} بند</span>
        </div>
        <span class="breakdown-val val-success tabular">${C.formatMoney(totals.manualAdditions, cur, true)}</span>
      </div>
      <div class="breakdown-item">
        <div class="breakdown-label">
          <span>خصم التأخير (${counts.lateDays} يوم)</span>
          <span class="breakdown-sub">${lateDetail.length ? lateDetail.join(' + ') + ` = ${totals.latePenaltyUnits} د` : 'لا يوجد خصم تأخير'}</span>
        </div>
        <span class="breakdown-val val-danger tabular">${C.formatMoney(-(totals.lateDeduction), cur, true)}</span>
      </div>
      <div class="breakdown-item">
        <div class="breakdown-label">
          <span>خصم الانصراف المبكر</span>
          <span class="breakdown-sub">${totals.earlyLeaveMin > 0 ? C.formatDurationAr(totals.earlyLeaveMin) : 'لا يوجد'}</span>
        </div>
        <span class="breakdown-val val-danger tabular">${C.formatMoney(-(totals.earlyLeaveDeduction), cur, true)}</span>
      </div>
      <div class="breakdown-item">
        <div class="breakdown-label">
          <span>خصم الغياب (${counts.absentDays} يوم)</span>
          <span class="breakdown-sub">×${s.absentMult} قيمة اليوم</span>
        </div>
        <span class="breakdown-val val-danger tabular">${C.formatMoney(-(totals.absentDeduction), cur, true)}</span>
      </div>
      <div class="breakdown-item">
        <div class="breakdown-label">
          <span>الخصومات والسلف اليدوية</span>
          <span class="breakdown-sub">${periodAdjustments.filter((a) => a.type === 'deduction').length} بند</span>
        </div>
        <span class="breakdown-val val-danger tabular">${C.formatMoney(-(totals.manualDeductions), cur, true)}</span>
      </div>`;

    document.getElementById('sal-stats-grid').innerHTML = `
      <div class="stat-box"><span class="stat-num tabular">${counts.presentDays}</span><span class="stat-label">أيام حضور</span></div>
      <div class="stat-box"><span class="stat-num tabular">${counts.absentDays}</span><span class="stat-label">أيام غياب</span></div>
      <div class="stat-box"><span class="stat-num tabular">${counts.paidLeaveDays + counts.holidayDays}</span><span class="stat-label">إجازات</span></div>
      <div class="stat-box"><span class="stat-num tabular">${C.formatDurationAr(totals.workedMin)}</span><span class="stat-label">ساعات عمل</span></div>
      <div class="stat-box"><span class="stat-num val-success tabular">${C.formatDurationAr(totals.totalOtMin)}</span><span class="stat-label">إجمالي إضافي</span></div>
      <div class="stat-box"><span class="stat-num val-warning tabular">${counts.lateDays}</span><span class="stat-label">أيام تأخير</span></div>`;

    const adjList = document.getElementById('sal-adj-list');
    if (periodAdjustments.length === 0) {
      adjList.innerHTML = `<div class="empty-state">مفيش بنود يدوية في الشهر ده. ضيف مكافأة، بدل، سلفة، أو تأمينات من زرار <strong>+ إضافة</strong>.</div>`;
    } else {
      adjList.innerHTML = periodAdjustments.map((a) => `
        <div class="item-row">
          <div>
            <strong style="font-size:14px">${escapeHtml(a.title)}</strong>
            <div class="breakdown-sub tabular">${a.date} · ${a.type === 'addition' ? 'زيادة' : 'خصم'}</div>
          </div>
          <div style="display:flex;align-items:center;gap:8px">
            <span class="breakdown-val tabular ${a.type === 'addition' ? 'val-success' : 'val-danger'}">
              ${C.formatMoney(a.type === 'addition' ? a.amount : -a.amount, cur, true)}
            </span>
            <button type="button" class="btn btn-sm no-print" data-edit-adj="${escapeHtml(a.id)}">تعديل</button>
          </div>
        </div>`).join('');
      adjList.querySelectorAll('[data-edit-adj]').forEach((btn) => {
        btn.onclick = () => openAdjModal(btn.dataset.editAdj);
      });
    }
  }

  function renderSettingsTab() {
    const s = state.settings;
    const rates = C.getRates(s, getActivePeriod().days);
    document.getElementById('set-rate-preview').textContent = `${C.formatMoney(rates.hourlyRate, s.currency)}/س`;
    document.getElementById('set-salary').value = s.monthlySalary;
    document.getElementById('set-currency').value = s.currency;
    document.getElementById('set-shift-start').value = s.shiftStart;
    document.getElementById('set-shift-end').value = s.shiftEnd;
    document.getElementById('set-divisor').value = s.divisorMode;
    document.getElementById('set-payroll-day').value = s.payrollStartDay;
    document.getElementById('set-late-grace').value = s.lateGraceMin;
    document.getElementById('set-late-tier2-after').value = s.lateTier2AfterMin;
    document.getElementById('set-late-mode').value = s.lateCalcMode;
    document.getElementById('set-late-t1-mult').value = s.lateTier1Mult;
    document.getElementById('set-late-t2-mult').value = s.lateTier2Mult;
    document.getElementById('set-early-leave-grace').value = s.earlyLeaveGraceMin;
    document.getElementById('set-early-leave-mult').value = s.earlyLeaveMult;
    document.getElementById('set-absent-mult').value = String(s.absentMult);
    document.getElementById('set-early-ot-mult').value = s.earlyOtMult;
    document.getElementById('set-late-ot-mult').value = s.lateOtMult;
    document.getElementById('set-holiday-ot-mult').value = s.holidayOtMult;
    document.getElementById('set-ot-grace').value = s.lateOtGraceMin;

    const weekOrder = [6, 0, 1, 2, 3, 4, 5];
    const picker = document.getElementById('set-weekend-picker');
    picker.innerHTML = weekOrder.map((d) => `
      <button type="button" class="weekday-toggle ${s.weekendDays.includes(d) ? 'active' : ''}" data-wd="${d}">
        ${C.AR_DAYS_SHORT[d]}
      </button>`).join('');
    picker.querySelectorAll('[data-wd]').forEach((btn) => {
      btn.onclick = () => btn.classList.toggle('active');
    });

    const holList = document.getElementById('holidays-list');
    const sortedHols = [...s.officialHolidays].sort((a, b) => (a.date > b.date ? 1 : -1));
    if (sortedHols.length === 0) {
      holList.innerHTML = '<div class="empty-state">لا توجد إجازات رسمية مضافة.</div>';
    } else {
      holList.innerHTML = sortedHols.map((h) => `
        <div class="item-row">
          <div>
            <strong style="font-size:13.5px">${escapeHtml(h.name)}</strong>
            <div class="breakdown-sub tabular">${escapeHtml(h.date)}</div>
          </div>
          <button type="button" class="btn btn-danger btn-sm" data-del-hol="${escapeHtml(h.date)}">حذف</button>
        </div>`).join('');
      holList.querySelectorAll('[data-del-hol]').forEach((btn) => {
        btn.onclick = () => {
          state.settings.officialHolidays = state.settings.officialHolidays.filter((h) => h.date !== btn.dataset.delHol);
          saveState();
          renderAll();
          showToast('تم حذف الإجازة');
        };
      });
    }
  }

  function saveSettingsFromUI() {
    const activeWeekends = Array.from(document.querySelectorAll('#set-weekend-picker .weekday-toggle.active'))
      .map((b) => Number(b.dataset.wd));
    const otGrace = Math.max(0, Number(document.getElementById('set-ot-grace').value) || 0);
    state.settings = C.mergeSettings({
      ...state.settings,
      monthlySalary: Number(document.getElementById('set-salary').value),
      currency: document.getElementById('set-currency').value.trim() || 'ج.م',
      shiftStart: document.getElementById('set-shift-start').value || '07:00',
      shiftEnd: document.getElementById('set-shift-end').value || '15:00',
      divisorMode: document.getElementById('set-divisor').value,
      payrollStartDay: Number(document.getElementById('set-payroll-day').value),
      weekendDays: activeWeekends,
      lateGraceMin: Number(document.getElementById('set-late-grace').value),
      lateTier2AfterMin: Number(document.getElementById('set-late-tier2-after').value),
      lateCalcMode: document.getElementById('set-late-mode').value,
      lateTier1Mult: Number(document.getElementById('set-late-t1-mult').value),
      lateTier2Mult: Number(document.getElementById('set-late-t2-mult').value),
      earlyLeaveGraceMin: Number(document.getElementById('set-early-leave-grace').value),
      earlyLeaveMult: Number(document.getElementById('set-early-leave-mult').value),
      absentMult: Number(document.getElementById('set-absent-mult').value),
      earlyOtMult: Number(document.getElementById('set-early-ot-mult').value),
      lateOtMult: Number(document.getElementById('set-late-ot-mult').value),
      holidayOtMult: Number(document.getElementById('set-holiday-ot-mult').value),
      earlyOtGraceMin: otGrace,
      lateOtGraceMin: otGrace
    });
    const np = C.getPayrollPeriodForDate(currentDateStr(), state.settings.payrollStartDay);
    viewYear = np.year;
    viewMonth = np.month;
    saveState();
    renderAll();
    showToast('تم حفظ الإعدادات وتحديث كل الحسابات');
  }

  /* Modals */
  function openDayModal(dateStr, forcedStatus = null) {
    const rec = state.records[dateStr] || null;
    document.getElementById('dm-date').value = dateStr;
    document.getElementById('day-modal-title').textContent = formatArabicDateFull(dateStr);

    const calc = C.calculateDay(dateStr, rec, state.settings);
    modalStatus = forcedStatus || (rec ? rec.status : (calc.isOfficialHoliday ? 'holiday' : 'work'));
    document.getElementById('dm-in').value = rec?.checkIn || (modalStatus === 'work' ? state.settings.shiftStart : '');
    document.getElementById('dm-out').value = rec?.checkOut || '';
    document.getElementById('dm-nextday').checked = Boolean(rec?.nextDayCheckout);
    document.getElementById('dm-note').value = rec?.note || '';
    document.getElementById('dm-delete').style.display = rec ? 'inline-flex' : 'none';

    syncDayModalStatus();
    updateDayModalPreview();
    document.getElementById('day-modal').classList.add('open');
  }

  function syncDayModalStatus() {
    document.querySelectorAll('#dm-status-seg .seg-btn').forEach((b) => {
      b.classList.toggle('active', b.dataset.status === modalStatus);
    });
    document.getElementById('dm-time-fields').style.display = modalStatus === 'work' ? 'flex' : 'none';
  }

  function updateDayModalPreview() {
    const dateStr = document.getElementById('dm-date').value;
    const tempRec = {
      status: modalStatus,
      checkIn: modalStatus === 'work' ? document.getElementById('dm-in').value : '',
      checkOut: modalStatus === 'work' ? document.getElementById('dm-out').value : '',
      nextDayCheckout: document.getElementById('dm-nextday').checked,
      note: document.getElementById('dm-note').value
    };
    const period = C.getPayrollPeriodForDate(dateStr, state.settings.payrollStartDay);
    const rates = C.getRates(state.settings, period.days);
    const res = C.calculateDay(dateStr, tempRec, state.settings, rates);
    const cur = state.settings.currency;
    const lines = [];
    if (res.status === 'work' && res.workedMin > 0) {
      lines.push(`إجمالي الدوام: <strong class="tabular">${C.formatDurationAr(res.workedMin)}</strong>`);
    }
    if (res.otBonus > 0) lines.push(`<span class="val-success">إضافي: ${C.formatMoney(res.otBonus, cur, true)} (${C.formatDurationAr(res.totalOtMin)})</span>`);
    if (res.withinGrace) lines.push(`<span class="val-muted">تأخير ${res.rawLateMin} د داخل السماح (0 خصم)</span>`);
    if (res.lateDeduction > 0) lines.push(`<span class="val-danger">خصم تأخير: ${C.formatMoney(-(res.lateDeduction), cur, true)}</span>`);
    if (res.earlyLeaveDeduction > 0) lines.push(`<span class="val-danger">انصراف مبكر: ${C.formatMoney(-(res.earlyLeaveDeduction), cur, true)}</span>`);
    if (res.absentDeduction > 0) lines.push(`<span class="val-danger">خصم غياب: ${C.formatMoney(-(res.absentDeduction), cur, true)}</span>`);
    if (lines.length === 0) lines.push('<span class="val-muted">التأثير على المرتب: 0 ' + escapeHtml(cur) + '</span>');
    else lines.push(`<strong>الصافي: <span class="tabular ${res.netImpact >= 0 ? 'val-success' : 'val-danger'}">${C.formatMoney(res.netImpact, cur, true)}</span></strong>`);
    document.getElementById('dm-preview').innerHTML = lines.join('<div></div>');
  }

  function openAdjModal(adjId = null) {
    const existing = adjId ? state.adjustments.find((a) => a.id === adjId) : null;
    document.getElementById('am-id').value = existing ? existing.id : '';
    document.getElementById('adj-modal-title').textContent = existing ? 'تعديل البند' : 'إضافة بند جديد';
    adjType = existing ? existing.type : 'addition';
    document.getElementById('am-amount').value = existing ? existing.amount : '';
    document.getElementById('am-date').value = existing ? existing.date : currentDateStr();
    document.getElementById('am-title').value = existing ? existing.title : '';
    document.getElementById('am-delete').style.display = existing ? 'inline-flex' : 'none';
    document.querySelectorAll('#am-type-seg .seg-btn').forEach((b) => {
      b.classList.toggle('active', b.dataset.type === adjType);
    });
    document.getElementById('adj-modal').classList.add('open');
  }

  function closeModal(id) {
    document.getElementById(id).classList.remove('open');
  }

  /* Exports & Backup */
  function downloadFile(filename, content, mime) {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function exportCSV() {
    const period = getActivePeriod();
    const summary = C.calculatePeriodSummary(period, state.records, state.adjustments, state.settings);
    const rows = [
      ['التاريخ', 'اليوم', 'الحالة', 'الحضور', 'الانصراف', 'دقائق العمل', 'إضافي قبل الشفت', 'إضافي بعد الشفت', 'إضافي إجازة', 'قيمة الإضافي', 'دقائق التأخير', 'خصم التأخير', 'خصم انصراف مبكر', 'خصم غياب', 'صافي اليوم', 'ملاحظة']
    ];
    for (const d of summary.dayResults) {
      rows.push([
        d.dateStr, d.dayName, d.status, d.checkIn, d.checkOut,
        d.workedMin, d.earlyOtMin, d.lateOtMin, d.holidayOtMin, d.otBonus,
        d.rawLateMin, d.lateDeduction, d.earlyLeaveDeduction, d.absentDeduction, d.netImpact,
        (d.note || '').replace(/"/g, '""')
      ]);
    }
    rows.push([]);
    rows.push(['ملخص الشهر', period.label]);
    rows.push(['المرتب الأساسي', summary.settings.monthlySalary]);
    rows.push(['إجمالي الأوفر تايم', summary.totals.otBonus]);
    rows.push(['الإضافات اليدوية', summary.totals.manualAdditions]);
    rows.push(['خصم التأخير', summary.totals.lateDeduction]);
    rows.push(['خصم الانصراف المبكر', summary.totals.earlyLeaveDeduction]);
    rows.push(['خصم الغياب', summary.totals.absentDeduction]);
    rows.push(['الخصومات اليدوية', summary.totals.manualDeductions]);
    rows.push(['صافي المرتب', summary.totals.netSalary]);

    const csv = '\uFEFF' + rows.map((r) => r.map((v) => `"${v ?? ''}"`).join(',')).join('\n');
    downloadFile(`hodor-${period.year}-${C.pad2(period.month)}.csv`, csv, 'text/csv;charset=utf-8;');
    showToast('تم تصدير كشف CSV بنجاح');
  }

  function exportJSON() {
    const payload = JSON.stringify({ app: 'hodor', version: 1, exportedAt: new Date().toISOString(), ...state }, null, 2);
    downloadFile(`hodor-backup-${currentDateStr()}.json`, payload, 'application/json');
    showToast('تم تنزيل النسخة الاحتياطية');
  }

  function importJSON(file) {
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result));
        if (!parsed || typeof parsed !== 'object') throw new Error('bad');
        state = {
          settings: C.mergeSettings(parsed.settings || state.settings),
          records: parsed.records && typeof parsed.records === 'object' ? parsed.records : {},
          adjustments: Array.isArray(parsed.adjustments) ? parsed.adjustments : []
        };
        saveState();
        renderAll();
        showToast('تم استعادة النسخة الاحتياطية بنجاح');
      } catch (_) {
        showToast('ملف النسخة الاحتياطية غير صالح');
      }
    };
    reader.readAsText(file);
  }

  function loadDemoData() {
    const today = new Date();
    const y = today.getFullYear();
    const m = today.getMonth() + 1;
    const samples = [
      { day: 1, rec: { status: 'work', checkIn: '06:30', checkOut: '16:00', note: 'جيت بدري وسهرت ساعة' } },
      { day: 2, rec: { status: 'work', checkIn: '07:12', checkOut: '15:00', note: 'داخل فترة السماح' } },
      { day: 3, rec: { status: 'work', checkIn: '07:30', checkOut: '15:00', note: 'زحمة مواصلات' } },
      { day: 4, rec: { status: 'work', checkIn: '08:20', checkOut: '15:00', note: 'تأخير فوق ساعة' } },
      { day: 5, rec: { status: 'absent', note: 'ظرف عائلي' } },
      { day: 6, rec: { status: 'work', checkIn: '06:45', checkOut: '15:30', note: '' } },
      { day: 7, rec: { status: 'paid_leave', note: 'إجازة عارضة' } }
    ];
    for (const item of samples) {
      const ds = `${y}-${C.pad2(m)}-${C.pad2(item.day)}`;
      const dt = C.parseDateStr(ds);
      if (dt && !state.settings.weekendDays.includes(dt.getDay())) {
        state.records[ds] = item.rec;
      }
    }
    state.adjustments.push(
      { id: 'demo-' + Date.now() + '1', date: `${y}-${C.pad2(m)}-03`, type: 'addition', title: 'مكافأة التزام (تجربة)', amount: 500 },
      { id: 'demo-' + Date.now() + '2', date: `${y}-${C.pad2(m)}-06`, type: 'deduction', title: 'سلفة (تجربة)', amount: 300 }
    );
    saveState();
    renderAll();
    showToast('تم تحميل أيام تجريبية في بداية الشهر الحالي');
  }

  function renderAll() {
    renderHeader();
    if (activeTab === 'today') renderTodayTab();
    else if (activeTab === 'log') renderLogTab();
    else if (activeTab === 'salary') renderSalaryTab();
    else if (activeTab === 'settings') renderSettingsTab();
  }

  function bindEvents() {
    document.querySelectorAll('.nav-btn').forEach((btn) => {
      btn.onclick = () => switchTab(btn.dataset.tab);
    });
    document.querySelectorAll('[data-goto-tab]').forEach((btn) => {
      btn.onclick = () => switchTab(btn.dataset.gotoTab);
    });

    document.getElementById('btn-theme-toggle').onclick = () => {
      const next = document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
      try { localStorage.setItem(THEME_KEY, next); } catch (_) {}
      applyTheme(next);
    };

    document.getElementById('btn-today-manual').onclick = () => openDayModal(currentDateStr());
    document.getElementById('btn-today-leave').onclick = () => openDayModal(currentDateStr(), 'paid_leave');
    document.getElementById('btn-today-absent').onclick = () => openDayModal(currentDateStr(), 'absent');

    const movePeriod = (delta) => {
      const n = C.shiftMonth(viewYear, viewMonth, delta);
      viewYear = n.year;
      viewMonth = n.month;
      renderAll();
    };
    document.getElementById('log-prev-month').onclick = () => movePeriod(-1);
    document.getElementById('log-next-month').onclick = () => movePeriod(1);
    document.getElementById('sal-prev-month').onclick = () => movePeriod(-1);
    document.getElementById('sal-next-month').onclick = () => movePeriod(1);

    document.querySelectorAll('#log-filters .chip').forEach((chip) => {
      chip.onclick = () => {
        logFilter = chip.dataset.filter;
        document.querySelectorAll('#log-filters .chip').forEach((c) => c.classList.toggle('active', c === chip));
        renderLogTab();
      };
    });

    document.getElementById('btn-add-adj').onclick = () => openAdjModal();
    document.getElementById('btn-export-csv').onclick = exportCSV;
    document.getElementById('btn-print-pdf').onclick = () => window.print();
    document.getElementById('btn-save-settings').onclick = saveSettingsFromUI;
    document.getElementById('btn-export-json').onclick = exportJSON;
    document.getElementById('btn-load-demo').onclick = loadDemoData;

    document.getElementById('input-import-json').onchange = (e) => {
      if (e.target.files && e.target.files[0]) importJSON(e.target.files[0]);
      e.target.value = '';
    };

    document.getElementById('btn-clear-all').onclick = () => {
      if (!confirm('متأكد إنك عايز تمسح كل سجلات الحضور والإضافات؟ يُنصح بتصدير نسخة احتياطية الأول.')) return;
      state.records = {};
      state.adjustments = [];
      saveState();
      renderAll();
      showToast('تم مسح كل السجلات');
    };

    document.getElementById('btn-add-holiday').onclick = () => {
      const date = document.getElementById('hol-date').value;
      const name = document.getElementById('hol-name').value.trim();
      if (!date || !name) {
        showToast('اختار التاريخ واكتب اسم الإجازة');
        return;
      }
      state.settings.officialHolidays = state.settings.officialHolidays.filter((h) => h.date !== date);
      state.settings.officialHolidays.push({ date, name });
      document.getElementById('hol-date').value = '';
      document.getElementById('hol-name').value = '';
      saveState();
      renderSettingsTab();
      showToast('تم إضافة الإجازة الرسمية');
    };

    // Modals close
    document.querySelectorAll('[data-close-modal]').forEach((btn) => {
      btn.onclick = () => closeModal(btn.dataset.closeModal);
    });
    document.querySelectorAll('.modal-backdrop').forEach((bd) => {
      bd.onclick = (e) => {
        if (e.target === bd) bd.classList.remove('open');
      };
    });

    // Day modal bindings
    document.querySelectorAll('#dm-status-seg .seg-btn').forEach((b) => {
      b.onclick = () => {
        modalStatus = b.dataset.status;
        syncDayModalStatus();
        updateDayModalPreview();
      };
    });
    ['dm-in', 'dm-out', 'dm-nextday', 'dm-note'].forEach((id) => {
      document.getElementById(id).addEventListener('input', updateDayModalPreview);
      document.getElementById(id).addEventListener('change', updateDayModalPreview);
    });
    document.getElementById('day-form').onsubmit = (e) => {
      e.preventDefault();
      const dateStr = document.getElementById('dm-date').value;
      const checkIn = modalStatus === 'work' ? document.getElementById('dm-in').value : '';
      const checkOut = modalStatus === 'work' ? document.getElementById('dm-out').value : '';
      if (modalStatus === 'work' && !checkIn && !checkOut) {
        showToast('سجّل وقت الحضور أو اختار حالة تانية');
        return;
      }
      undoSnapshot = cloneState();
      state.records[dateStr] = {
        status: modalStatus,
        checkIn,
        checkOut,
        nextDayCheckout: document.getElementById('dm-nextday').checked,
        note: document.getElementById('dm-note').value.trim()
      };
      saveState();
      closeModal('day-modal');
      renderAll();
      showToast('تم حفظ بيانات اليوم', true);
    };
    document.getElementById('dm-delete').onclick = () => {
      const dateStr = document.getElementById('dm-date').value;
      if (!state.records[dateStr]) return;
      undoSnapshot = cloneState();
      delete state.records[dateStr];
      saveState();
      closeModal('day-modal');
      renderAll();
      showToast('تم حذف سجل اليوم', true);
    };

    // Adjustment modal bindings
    document.querySelectorAll('#am-type-seg .seg-btn').forEach((b) => {
      b.onclick = () => {
        adjType = b.dataset.type;
        document.querySelectorAll('#am-type-seg .seg-btn').forEach((x) => x.classList.toggle('active', x === b));
      };
    });
    document.getElementById('adj-form').onsubmit = (e) => {
      e.preventDefault();
      const id = document.getElementById('am-id').value || ('adj-' + Date.now());
      const amount = Number(document.getElementById('am-amount').value);
      const date = document.getElementById('am-date').value;
      const title = document.getElementById('am-title').value.trim();
      if (!amount || amount <= 0 || !date || !title) {
        showToast('كمّل كل البيانات المطلوبة');
        return;
      }
      const idx = state.adjustments.findIndex((a) => a.id === id);
      const item = { id, date, type: adjType, amount, title };
      if (idx >= 0) state.adjustments[idx] = item;
      else state.adjustments.push(item);
      saveState();
      closeModal('adj-modal');
      renderAll();
      showToast('تم حفظ البند');
    };
    document.getElementById('am-delete').onclick = () => {
      const id = document.getElementById('am-id').value;
      state.adjustments = state.adjustments.filter((a) => a.id !== id);
      saveState();
      closeModal('adj-modal');
      renderAll();
      showToast('تم حذف البند');
    };

    // Undo toast
    document.getElementById('toast-undo').onclick = () => {
      if (!undoSnapshot) return;
      state = undoSnapshot;
      undoSnapshot = null;
      saveState();
      renderAll();
      document.getElementById('toast').classList.remove('show');
      showToast('تم التراجع');
    };
  }

  function registerSW() {
    if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    }
  }

  initTheme();
  bindEvents();
  renderLiveClock();
  renderAll();
  setInterval(renderLiveClock, 1000);
  registerSW();
})();
