/* hodor calculation engine - works in browser and Node.js */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.HodorCalc = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const DEFAULT_SETTINGS = {
    monthlySalary: 12000,
    currency: 'ج.م',
    divisorMode: 'workdays', // 'fixed30' | 'workdays' | 'actualMonth'
    shiftStart: '07:00',
    shiftEnd: '15:00',
    weekendDays: [5], // 0=Sun, 1=Mon, 2=Tue, 3=Wed, 4=Thu, 5=Fri, 6=Sat
    payrollStartDay: 1, // 1..28
    lateGraceMin: 15,
    lateCalcMode: 'after_grace', // 'after_grace' | 'from_shift_start'
    lateTier2AfterMin: 60,
    lateTier1Mult: 1,
    lateTier2Mult: 2,
    earlyLeaveGraceMin: 0,
    earlyLeaveMult: 1,
    earlyOtGraceMin: 0,
    earlyOtMult: 2,
    lateOtGraceMin: 0,
    lateOtMult: 2,
    holidayOtMult: 2,
    absentMult: 1,
    officialHolidays: [
      { date: '2026-01-07', name: 'عيد الميلاد المجيد' },
      { date: '2026-01-25', name: 'عيد الشرطة وثورة 25 يناير' },
      { date: '2026-04-25', name: 'عيد تحرير سيناء' },
      { date: '2026-05-01', name: 'عيد العمال' },
      { date: '2026-06-30', name: 'ثورة 30 يونيو' },
      { date: '2026-07-23', name: 'ثورة 23 يوليو' },
      { date: '2026-10-06', name: 'نصر 6 أكتوبر' }
    ]
  };

  const AR_DAYS = ['الأحد', 'الإثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];
  const AR_DAYS_SHORT = ['أحد', 'إثنين', 'ثلاثاء', 'أربعاء', 'خميس', 'جمعة', 'سبت'];
  const AR_MONTHS = [
    'يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو',
    'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'
  ];

  function pad2(n) {
    return String(Math.floor(Math.abs(n))).padStart(2, '0');
  }

  function toDateStr(date) {
    return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
  }

  function parseDateStr(dateStr) {
    const parts = String(dateStr || '').split('-').map(Number);
    if (parts.length !== 3 || parts.some(isNaN)) return null;
    return new Date(parts[0], parts[1] - 1, parts[2], 12, 0, 0, 0);
  }

  function parseTimeToMinutes(hhmm) {
    if (!hhmm || typeof hhmm !== 'string') return null;
    const match = hhmm.trim().match(/^(\d{1,2}):(\d{2})$/);
    if (!match) return null;
    const h = Number(match[1]);
    const m = Number(match[2]);
    if (h < 0 || h > 23 || m < 0 || m > 59) return null;
    return h * 60 + m;
  }

  function formatMinutesToHHMM(totalMin) {
    if (totalMin === null || totalMin === undefined || isNaN(totalMin)) return '--:--';
    const wrapped = ((Math.round(totalMin) % 1440) + 1440) % 1440;
    return `${pad2(Math.floor(wrapped / 60))}:${pad2(wrapped % 60)}`;
  }

  function formatTime12Ar(hhmm) {
    const m = parseTimeToMinutes(hhmm);
    if (m === null) return '--:--';
    let h = Math.floor(m / 60);
    const min = m % 60;
    const period = h < 12 ? 'ص' : 'م';
    h = h % 12;
    if (h === 0) h = 12;
    return `${h}:${pad2(min)} ${period}`;
  }

  function formatDurationAr(minutes) {
    const m = Math.round(Math.abs(Number(minutes) || 0));
    if (m === 0) return '0 د';
    const hrs = Math.floor(m / 60);
    const rem = m % 60;
    if (hrs === 0) return `${rem} د`;
    if (rem === 0) return `${hrs} س`;
    return `${hrs} س و${rem} د`;
  }

  function round2(n) {
    return Math.round((Number(n) + Number.EPSILON) * 100) / 100;
  }

  function formatMoney(amount, currency = 'ج.م', showSign = false) {
    const val = Number(amount) || 0;
    const abs = Math.abs(val);
    const hasFraction = Math.abs(abs - Math.round(abs)) > 0.004;
    const numStr = abs.toLocaleString('en-US', {
      minimumFractionDigits: hasFraction ? 2 : 0,
      maximumFractionDigits: 2
    });
    let sign = '';
    if (val < -0.004) sign = '−';
    else if (showSign && val > 0.004) sign = '+';
    return sign ? `\u2066${sign}${numStr}\u2069 ${currency}` : `${numStr} ${currency}`;
  }

  function mergeSettings(raw) {
    const s = Object.assign({}, DEFAULT_SETTINGS, raw || {});
    s.monthlySalary = Math.max(0, Number(s.monthlySalary) || 0);
    s.payrollStartDay = Math.min(28, Math.max(1, Math.round(Number(s.payrollStartDay) || 1)));
    s.lateGraceMin = Math.max(0, Number(s.lateGraceMin) || 0);
    s.lateTier2AfterMin = Math.max(s.lateGraceMin, Number(s.lateTier2AfterMin) || 60);
    s.lateTier1Mult = Math.max(0, Number(s.lateTier1Mult));
    if (isNaN(s.lateTier1Mult)) s.lateTier1Mult = 1;
    s.lateTier2Mult = Math.max(0, Number(s.lateTier2Mult));
    if (isNaN(s.lateTier2Mult)) s.lateTier2Mult = 2;
    s.earlyLeaveGraceMin = Math.max(0, Number(s.earlyLeaveGraceMin) || 0);
    s.earlyLeaveMult = Math.max(0, isNaN(Number(s.earlyLeaveMult)) ? 1 : Number(s.earlyLeaveMult));
    s.earlyOtGraceMin = Math.max(0, Number(s.earlyOtGraceMin) || 0);
    s.earlyOtMult = Math.max(0, isNaN(Number(s.earlyOtMult)) ? 2 : Number(s.earlyOtMult));
    s.lateOtGraceMin = Math.max(0, Number(s.lateOtGraceMin) || 0);
    s.lateOtMult = Math.max(0, isNaN(Number(s.lateOtMult)) ? 2 : Number(s.lateOtMult));
    s.holidayOtMult = Math.max(0, isNaN(Number(s.holidayOtMult)) ? 2 : Number(s.holidayOtMult));
    s.absentMult = Math.max(0, isNaN(Number(s.absentMult)) ? 1 : Number(s.absentMult));
    s.weekendDays = Array.isArray(s.weekendDays)
      ? s.weekendDays.map(Number).filter((d) => d >= 0 && d <= 6)
      : [5];
    s.officialHolidays = Array.isArray(s.officialHolidays) ? s.officialHolidays : [];
    return s;
  }

  function getPayrollPeriodForDate(dateStr, startDay) {
    const d = parseDateStr(dateStr) || new Date();
    const sd = Math.min(28, Math.max(1, Math.round(Number(startDay) || 1)));
    let year = d.getFullYear();
    let month = d.getMonth() + 1; // 1..12
    if (sd > 1 && d.getDate() >= sd) {
      month += 1;
      if (month > 12) {
        month = 1;
        year += 1;
      }
    }
    return getPayrollPeriod(year, month, sd);
  }

  function getPayrollPeriod(year, month, startDay) {
    const sd = Math.min(28, Math.max(1, Math.round(Number(startDay) || 1)));
    let startObj, endObj;
    if (sd === 1) {
      startObj = new Date(year, month - 1, 1, 12, 0, 0);
      endObj = new Date(year, month, 0, 12, 0, 0);
    } else {
      startObj = new Date(year, month - 2, sd, 12, 0, 0);
      endObj = new Date(year, month - 1, sd - 1, 12, 0, 0);
    }

    const days = [];
    const cursor = new Date(startObj.getTime());
    while (cursor <= endObj) {
      days.push(toDateStr(cursor));
      cursor.setDate(cursor.getDate() + 1);
    }

    const startLabel = `${startObj.getDate()} ${AR_MONTHS[startObj.getMonth()]}`;
    const endLabel = `${endObj.getDate()} ${AR_MONTHS[endObj.getMonth()]}`;
    const label = `${AR_MONTHS[month - 1]} ${year}`;
    const rangeLabel = `${startLabel} – ${endLabel}`;

    return {
      year,
      month,
      startDay: sd,
      startDate: toDateStr(startObj),
      endDate: toDateStr(endObj),
      label,
      rangeLabel,
      days
    };
  }

  function shiftMonth(year, month, delta) {
    let y = year;
    let m = month + delta;
    while (m > 12) { m -= 12; y += 1; }
    while (m < 1) { m += 12; y -= 1; }
    return { year: y, month: m };
  }

  function getRates(rawSettings, periodDays) {
    const s = mergeSettings(rawSettings);
    const shiftStartMin = parseTimeToMinutes(s.shiftStart);
    const shiftEndRaw = parseTimeToMinutes(s.shiftEnd);
    const startMin = shiftStartMin !== null ? shiftStartMin : 420;
    let endMin = shiftEndRaw !== null ? shiftEndRaw : 900;
    const isOvernightShift = endMin <= startMin;
    if (isOvernightShift) endMin += 1440;
    const shiftMinutes = Math.max(60, endMin - startMin);

    let divisorDays = 30;
    if (s.divisorMode === 'actualMonth' && Array.isArray(periodDays) && periodDays.length > 0) {
      divisorDays = periodDays.length;
    } else if (s.divisorMode === 'workdays' && Array.isArray(periodDays) && periodDays.length > 0) {
      const workCount = periodDays.filter((ds) => {
        const d = parseDateStr(ds);
        if (!d) return true;
        return !s.weekendDays.includes(d.getDay());
      }).length;
      divisorDays = Math.max(1, workCount);
    }

    const dailyRate = s.monthlySalary / divisorDays;
    const shiftHours = shiftMinutes / 60;
    const hourlyRate = dailyRate / shiftHours;
    const minuteRate = dailyRate / shiftMinutes;

    return {
      shiftStartMin: startMin,
      shiftEndMin: endMin,
      isOvernightShift,
      shiftMinutes,
      shiftHours,
      divisorDays,
      dailyRate,
      hourlyRate,
      minuteRate
    };
  }

  function findHoliday(dateStr, holidays) {
    if (!Array.isArray(holidays)) return null;
    return holidays.find((h) => h && h.date === dateStr) || null;
  }

  function calculateDay(dateStr, record, rawSettings, ratesObj) {
    const s = mergeSettings(rawSettings);
    const rates = ratesObj || getRates(s, [dateStr]);
    const dateObj = parseDateStr(dateStr);
    const dayOfWeek = dateObj ? dateObj.getDay() : 0;
    const isWeekend = s.weekendDays.includes(dayOfWeek);
    const holidayObj = findHoliday(dateStr, s.officialHolidays);
    const isOfficialHoliday = Boolean(holidayObj) || (record && record.status === 'holiday');
    const holidayName = holidayObj ? holidayObj.name : (record && record.status === 'holiday' ? (record.note || 'إجازة رسمية') : '');
    const isOffDay = isWeekend || isOfficialHoliday;

    let status = 'unrecorded';
    if (record && record.status) {
      status = record.status;
    } else if (record && (record.checkIn || record.checkOut)) {
      status = 'work';
    } else if (isOfficialHoliday) {
      status = 'holiday';
    } else if (isWeekend) {
      status = 'weekend';
    }

    const checkIn = record && record.checkIn ? record.checkIn : '';
    const checkOut = record && record.checkOut ? record.checkOut : '';
    const nextDayCheckout = Boolean(record && record.nextDayCheckout);
    const note = record && record.note ? record.note : '';

    const out = {
      dateStr,
      dayOfWeek,
      dayName: AR_DAYS[dayOfWeek],
      dayNameShort: AR_DAYS_SHORT[dayOfWeek],
      isWeekend,
      isOfficialHoliday,
      holidayName,
      isOffDay,
      status,
      checkIn,
      checkOut,
      nextDayCheckout,
      note,
      hasRecord: Boolean(record),
      inProgress: false,
      workedMin: 0,
      rawLateMin: 0,
      graceAppliedMin: 0,
      lateTier1Min: 0,
      lateTier2Min: 0,
      latePenaltyUnits: 0,
      lateDeduction: 0,
      rawEarlyLeaveMin: 0,
      earlyLeavePenaltyUnits: 0,
      earlyLeaveDeduction: 0,
      earlyOtMin: 0,
      lateOtMin: 0,
      holidayOtMin: 0,
      totalOtMin: 0,
      otUnits: 0,
      otBonus: 0,
      absentDeduction: 0,
      totalAddition: 0,
      totalDeduction: 0,
      netImpact: 0,
      withinGrace: false
    };

    if (status === 'absent') {
      if (!isOffDay) {
        out.absentDeduction = round2(rates.dailyRate * s.absentMult);
        out.totalDeduction = out.absentDeduction;
        out.netImpact = -out.absentDeduction;
      }
      return out;
    }

    if (status !== 'work') {
      return out;
    }

    const inMin = parseTimeToMinutes(checkIn);
    let outMin = parseTimeToMinutes(checkOut);
    if (inMin === null && outMin === null) {
      return out;
    }

    out.inProgress = inMin !== null && outMin === null;

    if (inMin !== null && outMin !== null) {
      if (nextDayCheckout || (outMin < inMin && rates.isOvernightShift) || outMin < inMin) {
        outMin += 1440;
      }
      out.workedMin = Math.max(0, outMin - inMin);
    }

    // Rest day or official holiday worked => all worked minutes are holiday overtime
    if (isOffDay) {
      if (out.workedMin > 0) {
        out.holidayOtMin = out.workedMin;
        out.totalOtMin = out.workedMin;
        out.otUnits = out.holidayOtMin * s.holidayOtMult;
        out.otBonus = round2(out.otUnits * rates.minuteRate);
        out.totalAddition = out.otBonus;
        out.netImpact = out.otBonus;
      }
      return out;
    }

    // Regular workday calculations
    if (inMin !== null) {
      // Early arrival overtime (before shiftStart)
      if (inMin < rates.shiftStartMin) {
        const earlyDiff = rates.shiftStartMin - inMin;
        if (earlyDiff > s.earlyOtGraceMin) {
          out.earlyOtMin = earlyDiff;
        }
      }

      // Late arrival penalty (after shiftStart)
      if (inMin > rates.shiftStartMin) {
        const lateDiff = inMin - rates.shiftStartMin;
        out.rawLateMin = lateDiff;
        if (lateDiff <= s.lateGraceMin) {
          out.graceAppliedMin = lateDiff;
          out.withinGrace = true;
        } else {
          const effectiveStart = s.lateCalcMode === 'from_shift_start' ? 0 : s.lateGraceMin;
          out.graceAppliedMin = s.lateCalcMode === 'from_shift_start' ? 0 : s.lateGraceMin;
          const tier2Cutoff = s.lateTier2AfterMin;
          if (lateDiff <= tier2Cutoff) {
            out.lateTier1Min = Math.max(0, lateDiff - effectiveStart);
            out.lateTier2Min = 0;
          } else {
            out.lateTier1Min = Math.max(0, tier2Cutoff - effectiveStart);
            out.lateTier2Min = Math.max(0, lateDiff - tier2Cutoff);
          }
          out.latePenaltyUnits = out.lateTier1Min * s.lateTier1Mult + out.lateTier2Min * s.lateTier2Mult;
          out.lateDeduction = round2(out.latePenaltyUnits * rates.minuteRate);
        }
      }
    }

    if (outMin !== null) {
      // Late departure overtime (after shiftEnd)
      if (outMin > rates.shiftEndMin) {
        const lateOtDiff = outMin - rates.shiftEndMin;
        if (lateOtDiff > s.lateOtGraceMin) {
          out.lateOtMin = lateOtDiff;
        }
      }

      // Early departure deduction (before shiftEnd)
      if (outMin < rates.shiftEndMin) {
        const earlyLeaveDiff = rates.shiftEndMin - outMin;
        out.rawEarlyLeaveMin = earlyLeaveDiff;
        if (earlyLeaveDiff > s.earlyLeaveGraceMin) {
          out.earlyLeavePenaltyUnits = earlyLeaveDiff * s.earlyLeaveMult;
          out.earlyLeaveDeduction = round2(out.earlyLeavePenaltyUnits * rates.minuteRate);
        }
      }
    }

    out.totalOtMin = out.earlyOtMin + out.lateOtMin;
    out.otUnits = out.earlyOtMin * s.earlyOtMult + out.lateOtMin * s.lateOtMult;
    out.otBonus = round2(out.otUnits * rates.minuteRate);

    out.totalAddition = out.otBonus;
    out.totalDeduction = round2(out.lateDeduction + out.earlyLeaveDeduction + out.absentDeduction);
    out.netImpact = round2(out.totalAddition - out.totalDeduction);

    return out;
  }

  function calculatePeriodSummary(period, recordsMap, adjustments, rawSettings) {
    const s = mergeSettings(rawSettings);
    const rates = getRates(s, period.days);
    const recs = recordsMap || {};
    const adjs = Array.isArray(adjustments) ? adjustments : [];

    const dayResults = period.days.map((ds) => calculateDay(ds, recs[ds] || null, s, rates));

    const counts = {
      totalDays: period.days.length,
      presentDays: 0,
      completedDays: 0,
      openDays: 0,
      absentDays: 0,
      paidLeaveDays: 0,
      holidayDays: 0,
      weekendDays: 0,
      workedOffDays: 0,
      lateDays: 0,
      graceDays: 0,
      otDays: 0
    };

    const totals = {
      workedMin: 0,
      earlyOtMin: 0,
      lateOtMin: 0,
      holidayOtMin: 0,
      totalOtMin: 0,
      otUnits: 0,
      otBonus: 0,
      rawLateMin: 0,
      lateTier1Min: 0,
      lateTier2Min: 0,
      latePenaltyUnits: 0,
      lateDeduction: 0,
      earlyLeaveMin: 0,
      earlyLeavePenaltyUnits: 0,
      earlyLeaveDeduction: 0,
      absentDeduction: 0,
      manualAdditions: 0,
      manualDeductions: 0,
      totalAdditions: 0,
      totalDeductions: 0,
      netSalary: s.monthlySalary
    };

    for (const d of dayResults) {
      if (d.status === 'work') {
        counts.presentDays += 1;
        if (d.inProgress) counts.openDays += 1;
        else if (d.workedMin > 0) counts.completedDays += 1;
        if (d.isOffDay) counts.workedOffDays += 1;
      } else if (d.status === 'absent') {
        counts.absentDays += 1;
      } else if (d.status === 'paid_leave') {
        counts.paidLeaveDays += 1;
      } else if (d.status === 'holiday') {
        counts.holidayDays += 1;
      } else if (d.status === 'weekend') {
        counts.weekendDays += 1;
      }

      if (d.lateDeduction > 0) counts.lateDays += 1;
      else if (d.withinGrace) counts.graceDays += 1;
      if (d.totalOtMin > 0) counts.otDays += 1;

      totals.workedMin += d.workedMin;
      totals.earlyOtMin += d.earlyOtMin;
      totals.lateOtMin += d.lateOtMin;
      totals.holidayOtMin += d.holidayOtMin;
      totals.totalOtMin += d.totalOtMin;
      totals.otUnits += d.otUnits;
      totals.otBonus += d.otBonus;
      totals.rawLateMin += d.rawLateMin;
      totals.lateTier1Min += d.lateTier1Min;
      totals.lateTier2Min += d.lateTier2Min;
      totals.latePenaltyUnits += d.latePenaltyUnits;
      totals.lateDeduction += d.lateDeduction;
      totals.earlyLeaveMin += d.rawEarlyLeaveMin;
      totals.earlyLeavePenaltyUnits += d.earlyLeavePenaltyUnits;
      totals.earlyLeaveDeduction += d.earlyLeaveDeduction;
      totals.absentDeduction += d.absentDeduction;
    }

    const periodAdjustments = adjs
      .filter((a) => a && a.date >= period.startDate && a.date <= period.endDate)
      .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));

    for (const a of periodAdjustments) {
      const amt = Math.max(0, Number(a.amount) || 0);
      if (a.type === 'addition') totals.manualAdditions += amt;
      else totals.manualDeductions += amt;
    }

    totals.otBonus = round2(totals.otBonus);
    totals.lateDeduction = round2(totals.lateDeduction);
    totals.earlyLeaveDeduction = round2(totals.earlyLeaveDeduction);
    totals.absentDeduction = round2(totals.absentDeduction);
    totals.manualAdditions = round2(totals.manualAdditions);
    totals.manualDeductions = round2(totals.manualDeductions);
    totals.totalAdditions = round2(totals.otBonus + totals.manualAdditions);
    totals.totalDeductions = round2(
      totals.lateDeduction + totals.earlyLeaveDeduction + totals.absentDeduction + totals.manualDeductions
    );
    totals.netSalary = round2(s.monthlySalary + totals.totalAdditions - totals.totalDeductions);

    return {
      period,
      settings: s,
      rates,
      dayResults,
      counts,
      totals,
      periodAdjustments
    };
  }

  return {
    DEFAULT_SETTINGS,
    AR_DAYS,
    AR_DAYS_SHORT,
    AR_MONTHS,
    pad2,
    toDateStr,
    parseDateStr,
    parseTimeToMinutes,
    formatMinutesToHHMM,
    formatTime12Ar,
    formatDurationAr,
    formatMoney,
    round2,
    mergeSettings,
    getPayrollPeriod,
    getPayrollPeriodForDate,
    shiftMonth,
    getRates,
    calculateDay,
    calculatePeriodSummary
  };
});
