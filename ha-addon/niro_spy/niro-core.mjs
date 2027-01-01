// Сгенерировано из src/lib/ha/ha-core.ts командой `npm run build:ha-addon`. Не редактировать вручную.

// src/lib/analytics/snapshot.ts
var STALE_AFTER_MS = 6e4;
var KEY_FIELDS = [
  "socBms",
  "socDisplay",
  "cumulativeEnergyCharged",
  "cumulativeEnergyDischarged",
  "odometerKm"
];
var COMPACT_FIELDS = [
  ...KEY_FIELDS,
  "soh",
  "batteryPower",
  "batteryCurrent",
  "batteryVoltage",
  "isBatteryCharging",
  "cumulativeCapacityCharged",
  "cumulativeCapacityDischarged",
  "batteryMaxTemp",
  "batteryMinTemp",
  "batteryInletTemp",
  "heaterTemp",
  "batteryMaxCellVoltage",
  "batteryMaxCellVoltageNo",
  "batteryMinCellVoltage",
  "batteryMinCellVoltageNo",
  "ambientTemperature",
  "interiorTemperature",
  "auxBatteryVoltage",
  "auxBatterySoc",
  "acVoltage",
  "acChargingCurrent",
  "dcOutputVoltageObc",
  "dcOutputCurrentObc",
  "obcTemperatureA",
  "obcTemperatureB",
  "numberOfAcChargingSessions",
  "vehicleSpeed",
  "operationalTimeHours"
];
var getValue = (snapshot, field) => snapshot?.params[field]?.v;
var getAgeMs = (snapshot, field) => {
  const param = snapshot.params[field];
  return param ? snapshot.createdAt - param.t : void 0;
};
function getCellVoltages(snapshot) {
  return Object.entries(snapshot.params).filter(([field]) => /^cellVoltage\d+$/.test(field)).map(([field, param]) => ({ no: Number(field.replace("cellVoltage", "")), v: param.v })).sort((a, b) => a.no - b.no);
}
function getCellStats(snapshot) {
  const cells = getCellVoltages(snapshot).filter((cell) => cell.v > 0);
  if (!cells.length) return void 0;
  let min = cells[0];
  let max = cells[0];
  for (const cell of cells) {
    if (cell.v < min.v) min = cell;
    if (cell.v > max.v) max = cell;
  }
  return {
    count: cells.length,
    min,
    max,
    spreadMv: Math.round((max.v - min.v) * 1e3),
    avg: cells.reduce((sum, cell) => sum + cell.v, 0) / cells.length
  };
}

// src/lib/analytics/tariff.ts
var DEFAULT_TARIFF = {
  dayPrice: 0.15425,
  nightPrice: 0.09192,
  currency: "\u20AC",
  winterNightStartHour: 22,
  winterNightEndHour: 6,
  summerNightStartHour: 23,
  summerNightEndHour: 7,
  winterFromMonth: 11,
  winterToMonth: 3
};
var isWinterMonth = (month, tariff) => tariff.winterFromMonth <= tariff.winterToMonth ? month >= tariff.winterFromMonth && month <= tariff.winterToMonth : month >= tariff.winterFromMonth || month <= tariff.winterToMonth;
var isInHourWindow = (hour, start, end) => start <= end ? hour >= start && hour < end : hour >= start || hour < end;
function isNightRate(date, tariff = DEFAULT_TARIFF) {
  const hour = date.getHours() + date.getMinutes() / 60;
  const winter = isWinterMonth(date.getMonth() + 1, tariff);
  return winter ? isInHourWindow(hour, tariff.winterNightStartHour, tariff.winterNightEndHour) : isInHourWindow(hour, tariff.summerNightStartHour, tariff.summerNightEndHour);
}
function nightShareOfInterval(startMs, endMs, tariff = DEFAULT_TARIFF) {
  if (!(endMs > startMs)) return 0;
  const STEP_MS = 6e4;
  let nightMs = 0;
  for (let t = startMs; t < endMs; t += STEP_MS) {
    const slice = Math.min(STEP_MS, endMs - t);
    if (isNightRate(new Date(t + slice / 2), tariff)) nightMs += slice;
  }
  return nightMs / (endMs - startMs);
}
function chargingCost(gridKwh, nightShare, tariff) {
  const share = Math.min(1, Math.max(0, nightShare));
  const nightKwh = gridKwh * share;
  const dayKwh = gridKwh - nightKwh;
  const dayCost = dayKwh * tariff.dayPrice;
  const nightCost = nightKwh * tariff.nightPrice;
  const total = dayCost + nightCost;
  return {
    dayKwh,
    nightKwh,
    dayCost,
    nightCost,
    total,
    pricePerKwh: gridKwh > 0 ? total / gridKwh : 0
  };
}

// src/lib/analytics/sessions.ts
var PUBLIC_EFFICIENCY = { AC: 0.9, DC: 0.93 };
function publicChargeCost(session, gridKwh) {
  const total = session.totalCost ?? (session.pricePerKwh !== void 0 && gridKwh !== void 0 ? session.pricePerKwh * gridKwh : void 0);
  if (total === void 0) return void 0;
  return {
    dayKwh: 0,
    nightKwh: 0,
    dayCost: 0,
    nightCost: 0,
    total,
    pricePerKwh: gridKwh ? total / gridKwh : session.pricePerKwh ?? 0
  };
}
var sessionSource = (session) => session.source ?? "test";
var sessionStartAt = (session) => session.chargeStartedAt ?? session.start?.createdAt ?? session.startedAt ?? 0;
var sessionEndAt = (session) => session.chargeEndedAt ?? session.end?.createdAt ?? session.endedAt;
function sessionGridKwh(session) {
  const energy = session.gridKwh ?? (session.gridKwhEnd ?? NaN) - (session.gridKwhStart ?? NaN);
  return Number.isFinite(energy) && energy > 0 ? energy : void 0;
}
var delta = (start, end, field) => {
  const a = getValue(start, field);
  const b = getValue(end, field);
  return a === void 0 || b === void 0 ? void 0 : b - a;
};
var div = (a, b) => a === void 0 || b === void 0 || b === 0 ? void 0 : a / b;
function nightShareFromSnapshots(points, tariff) {
  const usable2 = points.filter((point) => getValue(point, "cumulativeEnergyCharged") !== void 0).sort((a, b) => a.createdAt - b.createdAt);
  if (usable2.length < 3) return void 0;
  let total = 0;
  let night = 0;
  for (let i = 1; i < usable2.length; i++) {
    const energy = delta(usable2[i - 1], usable2[i], "cumulativeEnergyCharged") ?? 0;
    if (energy <= 0) continue;
    total += energy;
    night += energy * nightShareOfInterval(usable2[i - 1].createdAt, usable2[i].createdAt, tariff);
  }
  return total > 0 ? night / total : void 0;
}
function analyzeCharging(session, tariff, nominalCapacityKwh, intermediate = []) {
  const { start, end } = session;
  const warnings = [];
  const startAt = sessionStartAt(session);
  const endAt = sessionEndAt(session);
  if (endAt === void 0) return { warnings, done: false };
  const charged = delta(start, end, "cumulativeEnergyCharged");
  const discharged = delta(start, end, "cumulativeEnergyDischarged");
  const chargedAh = delta(start, end, "cumulativeCapacityCharged");
  const dischargedAh = delta(start, end, "cumulativeCapacityDischarged");
  if ((charged ?? 0) < 0 || (discharged ?? 0) < 0) warnings.push("counterDecreased");
  const batteryKwh = charged === void 0 || discharged === void 0 || charged < 0 || discharged < 0 ? void 0 : charged - discharged;
  const netAh = chargedAh === void 0 || dischargedAh === void 0 ? void 0 : chargedAh - dischargedAh;
  const socBmsDelta = delta(start, end, "socBms");
  const socDisplayDelta = delta(start, end, "socDisplay") ?? (session.socStart !== void 0 && session.socEnd !== void 0 ? session.socEnd - session.socStart : void 0);
  const capacityBms = div(batteryKwh, socBmsDelta === void 0 ? void 0 : socBmsDelta / 100);
  const capacityDisplay = div(
    batteryKwh,
    socDisplayDelta === void 0 ? void 0 : socDisplayDelta / 100
  );
  if (start && end && (socBmsDelta ?? 0) < 20) warnings.push("smallSocDelta");
  if (capacityBms !== void 0 && capacityBms > nominalCapacityKwh * 1.05)
    warnings.push("capacityAboveNominal");
  const isPublic = session.location === "public";
  let gridKwh = sessionGridKwh(session);
  let gridEstimated = false;
  if (isPublic && gridKwh === void 0 && batteryKwh !== void 0 && batteryKwh > 0) {
    gridKwh = batteryKwh / PUBLIC_EFFICIENCY[session.chargerType ?? "AC"];
    gridEstimated = true;
  } else if (session.gridKwhEstimated && gridKwh !== void 0) {
    gridEstimated = true;
  }
  const efficiency = gridEstimated ? void 0 : div(batteryKwh, gridKwh);
  if (efficiency !== void 0 && (efficiency > 1 || efficiency < 0.5))
    warnings.push("implausibleEfficiency");
  const timeNightShare = nightShareOfInterval(startAt, endAt, tariff);
  const points = [start, ...intermediate, end].filter(
    (point) => Boolean(point) && point.createdAt >= startAt - 1e3 && point.createdAt <= endAt + 6e4
  );
  const snapshotNightShare = nightShareFromSnapshots(points, tariff);
  const autoNightShare = snapshotNightShare ?? timeNightShare;
  const nightShare = session.nightShareOverride ?? autoNightShare;
  const nightShareSource = session.nightShareOverride !== void 0 ? "manual" : snapshotNightShare !== void 0 ? "snapshots" : "time";
  const cost = isPublic ? publicChargeCost(session, gridKwh) : gridKwh !== void 0 ? chargingCost(gridKwh, nightShare, tariff) : void 0;
  return {
    done: true,
    startAt,
    endAt,
    durationMs: endAt - startAt,
    charged,
    discharged,
    batteryKwh,
    netAh,
    socBmsDelta,
    socDisplayDelta,
    capacityBms,
    capacityDisplay,
    capacityToNominal: div(capacityBms, nominalCapacityKwh),
    gridKwh,
    gridEstimated,
    efficiency,
    lossesKwh: gridKwh !== void 0 && batteryKwh !== void 0 ? gridKwh - batteryKwh : void 0,
    autoNightShare,
    nightShare,
    nightShareSource,
    cost,
    sessionsDelta: delta(start, end, "numberOfAcChargingSessions"),
    cellsStart: start ? getCellStats(start) : void 0,
    cellsEnd: end ? getCellStats(end) : void 0,
    warnings
  };
}

// src/lib/analytics/history.ts
var isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
var isId = (id) => typeof id === "string" && id.length > 0;
var isSnapshot = (value) => isObject(value) && isId(value.id) && Number.isFinite(value.createdAt) && Math.abs(value.createdAt) <= 864e13 && isObject(value.params) && Object.values(value.params).every(
  (param) => isObject(param) && Number.isFinite(param.v) && Number.isFinite(param.t)
);
function readHistory(data) {
  const history = data;
  if (!isObject(history) || !Array.isArray(history.snapshots) || !Array.isArray(history.sessions) || !history.snapshots.every(isSnapshot) || !history.sessions.every(
    (session) => isObject(session) && isId(session.id) && (session.kind === "charging" || session.kind === "trip") && (session.start === void 0 || isSnapshot(session.start)) && (session.end === void 0 || isSnapshot(session.end))
  ))
    throw new Error("\u0412 \u0438\u0441\u0442\u043E\u0440\u0438\u0438 \u043F\u043E\u0432\u0440\u0435\u0436\u0434\u0435\u043D\u044B \u0441\u043D\u0438\u043C\u043A\u0438 \u0438\u043B\u0438 \u0441\u0435\u0441\u0441\u0438\u0438. \u0417\u0430\u043F\u0438\u0441\u044C \u043E\u0442\u043C\u0435\u043D\u0435\u043D\u0430.");
  return { snapshots: history.snapshots, sessions: history.sessions };
}

// src/lib/analytics/timeline.ts
var CHARGING_THRESHOLD_KWH = 0.3;
var usable = (snapshot) => ["cumulativeEnergyCharged", "cumulativeEnergyDischarged", "odometerKm"].every((field) => {
  const age = getAgeMs(snapshot, field);
  return age !== void 0 && age >= 0 && age <= STALE_AFTER_MS;
});
function classify(start, end) {
  const km = delta(start, end, "odometerKm");
  const charged = delta(start, end, "cumulativeEnergyCharged");
  const discharged = delta(start, end, "cumulativeEnergyDischarged");
  if (charged < 0 || discharged < 0 || km < 0) return void 0;
  const gained = charged - discharged;
  if (km >= 1) return gained > CHARGING_THRESHOLD_KWH ? "mixed" : "driving";
  return gained > CHARGING_THRESHOLD_KWH ? "charging" : "parking";
}
function makeSegment(type, points) {
  const start = points[0];
  const end = points[points.length - 1];
  const charged = delta(start, end, "cumulativeEnergyCharged") ?? 0;
  const discharged = delta(start, end, "cumulativeEnergyDischarged") ?? 0;
  return {
    type,
    start,
    end,
    points,
    distanceKm: delta(start, end, "odometerKm") ?? 0,
    charged,
    discharged,
    batteryKwh: charged - discharged,
    durationMs: end.createdAt - start.createdAt
  };
}
function buildSegments(snapshots) {
  const sorted = snapshots.filter(usable).sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
  const segments = [];
  let currentType;
  let currentPoints = [];
  const flush = () => {
    if (currentType && currentPoints.length >= 2)
      segments.push(makeSegment(currentType, currentPoints));
    currentType = void 0;
    currentPoints = [];
  };
  for (let i = 1; i < sorted.length; i++) {
    const previous = sorted[i - 1];
    const next = sorted[i];
    const type = classify(previous, next);
    if (!type) {
      flush();
      continue;
    }
    if (type !== currentType || type === "charging" && previous.reason === "chargingStopped") {
      flush();
      currentType = type;
      currentPoints = [previous];
    }
    currentPoints.push(next);
  }
  flush();
  return segments;
}
function overlapShare(aStart, aEnd, bStart, bEnd) {
  const length = aEnd - aStart;
  if (length <= 0) return aStart >= bStart && aStart <= bEnd ? 1 : 0;
  return Math.max(0, Math.min(aEnd, bEnd) - Math.max(aStart, bStart)) / length;
}

// src/lib/analytics/stats.ts
var median = (values) => {
  if (!values.length) return void 0;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};
var inRange = (snapshots, from, to) => snapshots.filter((snapshot) => snapshot.createdAt > from && snapshot.createdAt < to);
function measuredEfficiency(entries) {
  return median(
    entries.filter(
      (entry) => !entry.gridEstimated && entry.efficiency !== void 0 && entry.location !== "public"
    ).map((entry) => entry.efficiency).filter((efficiency) => efficiency >= 0.5 && efficiency <= 1)
  );
}
function buildChargeEntries(sessions, segments, snapshots, settings) {
  const { tariff, nominalCapacityKwh } = settings;
  const autoSnapshots = snapshots.filter((snapshot) => snapshot.kind === "auto");
  const recorded = [];
  for (const session of sessions) {
    if (session.kind !== "charging") continue;
    const startAt = sessionStartAt(session);
    const endAt = sessionEndAt(session);
    if (endAt === void 0) continue;
    const analysis = analyzeCharging(
      session,
      tariff,
      nominalCapacityKwh,
      inRange(autoSnapshots, startAt, endAt)
    );
    if (!analysis.done) continue;
    const plausibleCapacity = analysis.capacityBms !== void 0 && (analysis.socBmsDelta ?? 0) >= 20 && !analysis.warnings.includes("capacityAboveNominal") && !analysis.warnings.includes("counterDecreased");
    recorded.push({
      id: session.id,
      source: sessionSource(session),
      startAt,
      endAt,
      gridKwh: analysis.gridKwh,
      gridEstimated: analysis.gridEstimated,
      gridSource: session.location === "public" ? analysis.gridEstimated ? "estimate" : "receipt" : analysis.gridKwh !== void 0 ? analysis.gridEstimated ? "estimate" : "charger_manual" : void 0,
      location: session.location,
      chargerType: session.chargerType,
      timeSource: (session.chargeStartedAt !== void 0 || !session.start) && (session.chargeEndedAt !== void 0 || !session.end) ? "charger_times_entered" : "snapshot_window",
      batteryKwh: analysis.batteryKwh,
      efficiency: analysis.efficiency,
      capacity: plausibleCapacity ? analysis.capacityBms : void 0,
      socStart: getValue(session.start, "socDisplay") ?? session.socStart,
      socEnd: getValue(session.end, "socDisplay") ?? session.socEnd,
      odometer: getValue(session.end, "odometerKm") ?? session.odometer,
      nightShare: analysis.nightShare,
      nightShareSource: analysis.nightShareSource,
      cost: analysis.cost,
      session,
      analysis
    });
  }
  const efficiency = measuredEfficiency(recorded) ?? settings.defaultChargingEfficiency;
  const detected = segments.filter((segment) => segment.type === "charging").filter(
    (segment) => !recorded.some(
      (entry) => overlapShare(
        segment.start.createdAt,
        segment.end.createdAt,
        entry.session?.start?.createdAt ?? entry.startAt,
        entry.session?.end?.createdAt ?? entry.endAt
      ) > 0.3
    )
  ).map((segment) => {
    const observedStart = segment.points.find((point) => point.reason === "chargingStarted");
    const observedEnd = segment.points.find((point) => point.reason === "chargingStopped");
    const observed = observedStart && observedEnd && observedStart.createdAt < observedEnd.createdAt;
    const startAt = observed ? observedStart.createdAt : segment.start.createdAt;
    const endAt = observed ? observedEnd.createdAt : segment.end.createdAt;
    const gridKwh = segment.batteryKwh / efficiency;
    const flagAge = getAgeMs(segment.end, "isBatteryCharging");
    const snapshotShare = nightShareFromSnapshots(segment.points, tariff);
    const nightShare = snapshotShare ?? nightShareOfInterval(startAt, endAt, tariff);
    const socBmsDelta = (getValue(segment.end, "socBms") ?? 0) - (getValue(segment.start, "socBms") ?? 0);
    const capacity = socBmsDelta >= 20 ? segment.batteryKwh / (socBmsDelta / 100) : void 0;
    const maxChargeKw = Math.max(
      0,
      ...segment.points.map((point) => -(getValue(point, "batteryPower") ?? 0) / 1e3)
    );
    const dc = maxChargeKw > 11;
    return {
      id: `detected-${segment.start.id}`,
      source: "detected",
      chargerType: dc ? "DC" : void 0,
      publicHint: dc ? "dc_power" : void 0,
      startAt,
      endAt,
      gridKwh,
      gridEstimated: true,
      timeSource: observed ? "bms_transitions_observed" : "snapshot_window",
      batteryKwh: segment.batteryKwh,
      bmsChargingAtLastSnapshot: flagAge !== void 0 && flagAge >= 0 && flagAge <= STALE_AFTER_MS ? Boolean(getValue(segment.end, "isBatteryCharging")) : void 0,
      capacity: capacity && capacity <= nominalCapacityKwh * 1.05 ? capacity : void 0,
      socStart: getValue(segment.start, "socDisplay"),
      socEnd: getValue(segment.end, "socDisplay"),
      odometer: getValue(segment.end, "odometerKm"),
      nightShare,
      nightShareSource: snapshotShare !== void 0 ? "snapshots" : "time",
      cost: chargingCost(gridKwh, nightShare, tariff),
      segment
    };
  });
  return [...recorded, ...detected].sort((a, b) => b.endAt - a.endAt);
}
var monthKey = (ms) => {
  const date = new Date(ms);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;
};
function emptyPeriod(key) {
  return {
    key,
    charges: 0,
    estimatedCharges: 0,
    estimatedKwh: 0,
    estimatedCost: 0,
    estimatedTripKm: 0,
    gridKwh: 0,
    nightKwh: 0,
    cost: 0,
    homeCost: 0,
    publicCharges: 0,
    publicKwh: 0,
    publicCost: 0,
    savings: 0,
    km: 0,
    drivingKm: 0,
    drivingKwh: 0
  };
}
function finalizePeriod(period, efficiency, tariff) {
  period.avgPrice = period.gridKwh > 0 ? period.homeCost / period.gridKwh : void 0;
  period.consumption = period.drivingKm > 0 ? period.drivingKwh / period.drivingKm * 100 : void 0;
  const price = period.avgPrice ?? (tariff.dayPrice + tariff.nightPrice) / 2;
  period.costPer100 = period.consumption !== void 0 ? period.consumption / efficiency * price : void 0;
  return period;
}
function periodStats(entries, segments, settings, keyOf = monthKey, estimatedTrips = []) {
  const efficiency = measuredEfficiency(entries) ?? settings.defaultChargingEfficiency;
  const periods = /* @__PURE__ */ new Map();
  const total = emptyPeriod("total");
  const get = (key) => {
    if (!periods.has(key)) periods.set(key, emptyPeriod(key));
    return periods.get(key);
  };
  for (const entry of entries) {
    if (entry.gridKwh === void 0 || !entry.cost) continue;
    for (const period of [get(keyOf(entry.endAt)), total]) {
      period.charges += 1;
      if (entry.gridEstimated) {
        period.estimatedCharges += 1;
        period.estimatedKwh += entry.gridKwh;
        period.estimatedCost += entry.cost.total;
      }
      period.cost += entry.cost.total;
      if (entry.location === "public") {
        period.publicCharges += 1;
        period.publicKwh += entry.gridKwh;
        period.publicCost += entry.cost.total;
        continue;
      }
      period.gridKwh += entry.gridKwh;
      period.nightKwh += entry.cost.nightKwh;
      period.homeCost += entry.cost.total;
      period.savings += entry.gridKwh * settings.tariff.dayPrice - entry.cost.total;
    }
  }
  const recovered = new Set(estimatedTrips.map((trip) => trip.segment));
  for (const segment of segments) {
    if (segment.type !== "driving" && segment.type !== "mixed") continue;
    for (const period of [get(keyOf(segment.end.createdAt)), total]) {
      period.km += segment.distanceKm;
      if (segment.type === "driving" && !recovered.has(segment)) {
        period.drivingKm += segment.distanceKm;
        period.drivingKwh += -segment.batteryKwh;
      }
    }
  }
  for (const trip of estimatedTrips) {
    for (const period of [get(keyOf(trip.segment.end.createdAt)), total]) {
      period.drivingKm += trip.distanceKm;
      period.drivingKwh += trip.netKwh;
      period.estimatedTripKm += trip.distanceKm;
    }
  }
  return {
    efficiency,
    periods: [...periods.values()].map((period) => finalizePeriod(period, efficiency, settings.tariff)).sort((a, b) => b.key.localeCompare(a.key)),
    total: finalizePeriod(total, efficiency, settings.tariff)
  };
}

// src/lib/analytics/public-history.ts
var PUBLIC_FORMAT = "niro-spy-vehicle-history";
var fields = /* @__PURE__ */ new Set([
  ...COMPACT_FIELDS,
  "cellVoltageDifference",
  "batteryTemp1",
  "batteryTemp2",
  "batteryTemp3",
  "batteryTemp4"
]);

// src/lib/analytics/wallbox.ts
var DEFAULT_OCPP_ENTITIES = {
  transaction: "sensor.charger_transaction_id",
  energy: "sensor.charger_energy_session",
  status: "sensor.charger_status_connector",
  register: "sensor.charger_energy_active_import_register"
};
var ACTIVE_STATUSES = /* @__PURE__ */ new Set(["Preparing", "Charging", "SuspendedEV", "SuspendedEVSE"]);
var IDLE_FINISH_MS = 10 * 6e4;
var SILENT_FINISH_MS = 2 * 36e5;
var MIN_SESSION_KWH = 0.1;
var METER_SESSION_PREFIX = "meter-";
var SESSION_GROUP_GAP_MS = 30 * 6e4;
var isValue = (state) => state !== "" && state !== "unknown" && state !== "unavailable" && state !== "None";
var CONNECTION_LOST_MS = 15 * 6e4;
var LAST_READING_BEFORE_LOSS_MS = 15 * 6e4;
var SUSPENDED_EV_FINISH_MS = 6e4;
var READING_LAG_MS = 2 * 6e4;
function suspendedEvSince(status) {
  const valid = (status ?? []).filter((sample) => isValue(sample.state));
  let since;
  for (let i = valid.length - 1; i >= 0 && valid[i].state === "SuspendedEV"; i--)
    since = valid[i].t;
  return since;
}
var carStoppedTaking = (endAt, since, now) => since !== void 0 && now - since >= SUSPENDED_EV_FINISH_MS && endAt <= since + READING_LAG_MS;
var LOST_WAIT_MS = 24 * 36e5;
function chargingOutages(status, now = Date.now()) {
  const outages = [];
  let lastValue;
  let open;
  for (const sample of status ?? []) {
    if (isValue(sample.state)) {
      if (open) {
        open.to = sample.t;
        outages.push(open);
        open = void 0;
      }
      lastValue = sample.state;
    } else if (sample.state === "unavailable" && !open && lastValue === "Charging") {
      open = { from: sample.t };
    }
  }
  if (open) outages.push(open);
  return outages.filter((outage) => (outage.to ?? now) - outage.from >= CONNECTION_LOST_MS);
}
function outageAfter(endAt, outages) {
  return outages.find(
    (outage) => outage.from >= endAt && outage.from - endAt <= LAST_READING_BEFORE_LOSS_MS
  );
}
function ongoingChargingOutage(status, now = Date.now()) {
  const last = chargingOutages(status, now).at(-1);
  return last && last.to === void 0 ? last.from : void 0;
}
function parseHistoryResponse(response) {
  const result = {};
  if (!Array.isArray(response)) return result;
  for (const series of response) {
    if (!Array.isArray(series) || !series.length) continue;
    const entityId = series[0]?.entity_id;
    if (typeof entityId !== "string") continue;
    result[entityId] = series.map((item) => ({
      t: Date.parse(item?.last_changed ?? item?.last_updated ?? ""),
      state: String(item?.state ?? "")
    })).filter((sample) => Number.isFinite(sample.t)).sort((a, b) => a.t - b.t);
  }
  return result;
}
var lostFields = (outage) => outage ? {
  connectionLost: true,
  ...outage.to !== void 0 ? { connectionLostUntil: outage.to } : {}
} : {};
var lostSessionFinished = (outage, now) => outage.to !== void 0 || now - outage.from > LOST_WAIT_MS;
function buildOcppSessions(transaction, energy, status, tariff, now = Date.now()) {
  const intervals = [];
  for (let i = 0; i < transaction.length; i++) {
    const { t, state } = transaction[i];
    if (!isValue(state) || state === "0") continue;
    const next = transaction[i + 1];
    const last = intervals[intervals.length - 1];
    const byNewTransaction = Boolean(next) && isValue(next.state) && next.state !== "0";
    if (last && last.id === state) {
      last.end = next?.t ?? now;
      last.closed = Boolean(next);
      last.byNewTransaction = byNewTransaction;
      continue;
    }
    intervals.push({
      id: state,
      start: t,
      end: next?.t ?? now,
      closed: Boolean(next),
      byNewTransaction
    });
  }
  const energySamples = energy.filter((sample) => isValue(sample.state)).map((sample) => ({ t: sample.t, v: Number(sample.state) })).filter((sample) => Number.isFinite(sample.v));
  const latestStatus = status?.filter((sample) => isValue(sample.state)).at(-1)?.state;
  const outages = chargingOutages(status, now);
  const suspendedSince = suspendedEvSince(status);
  const sessions = [];
  const reached = /* @__PURE__ */ new Map();
  for (const interval of intervals) {
    const inside = energySamples.filter((s) => s.t >= interval.start && s.t <= interval.end);
    const baseline = reached.get(interval.id) ?? 0;
    reached.set(interval.id, Math.max(baseline, ...inside.map((sample) => sample.v)));
    let previous = { t: interval.start, v: baseline };
    let energyKwh = 0;
    let nightKwh = 0;
    let endAt = interval.start;
    for (const sample of inside) {
      const delta2 = sample.v - previous.v;
      if (delta2 > 0) {
        energyKwh += delta2;
        nightKwh += delta2 * nightShareOfInterval(previous.t, sample.t, tariff);
        endAt = sample.t;
      }
      previous = sample;
    }
    if (energyKwh < MIN_SESSION_KWH) continue;
    const idleFor = now - endAt;
    const lost = outageAfter(endAt, outages);
    const finished = lost ? lostSessionFinished(lost, now) : interval.closed && (!interval.byNewTransaction || idleFor > SESSION_GROUP_GAP_MS) || latestStatus !== void 0 && !ACTIVE_STATUSES.has(latestStatus) && idleFor > IDLE_FINISH_MS || carStoppedTaking(endAt, suspendedSince, now) || idleFor > SILENT_FINISH_MS;
    sessions.push({
      id: interval.id,
      startAt: interval.start,
      endAt,
      energyKwh: +energyKwh.toFixed(3),
      nightKwh: +nightKwh.toFixed(3),
      finished,
      ...lostFields(lost)
    });
  }
  return sessions;
}
var WINDOW_EDGE_MS = 1e3;
var sameReading = (a, b) => Math.abs(a - b) <= 15e-4;
function dropRepeatedReadings(sessions) {
  return sessions.filter(
    (session) => !(session.id.startsWith(METER_SESSION_PREFIX) && session.startAt === session.endAt && sessions.some(
      (other) => other.startAt < session.startAt && other.endAt > other.startAt && sameReading(other.energyKwh, session.energyKwh)
    ))
  );
}
function buildRegisterSessions(register, status, known, tariff, now = Date.now(), windowStart = -Infinity) {
  const samples = register.filter((sample) => isValue(sample.state)).map((sample) => ({ t: sample.t, v: Number(sample.state) })).filter((sample) => Number.isFinite(sample.v) && sample.v >= 0);
  const groups = [];
  for (const sample of samples) {
    const group = groups.at(-1);
    if (group && sample.v >= group.at(-1).v - 1e-3) group.push(sample);
    else groups.push([sample]);
  }
  const statuses = (status ?? []).filter((sample) => isValue(sample.state));
  const latestStatus = statuses.at(-1)?.state;
  const outages = chargingOutages(status, now);
  const suspendedSince = suspendedEvSince(status);
  const sessions = [];
  let previousEnd = -Infinity;
  for (const group of groups) {
    const first = group[0];
    let startAt = first.t;
    for (let i = statuses.length - 1; i >= 0; i--) {
      const sample = statuses[i];
      if (sample.t > first.t) continue;
      if (sample.t <= previousEnd) break;
      const before = statuses[i - 1];
      if (ACTIVE_STATUSES.has(sample.state) && !(before && ACTIVE_STATUSES.has(before.state))) {
        startAt = sample.t;
        break;
      }
    }
    previousEnd = group.at(-1).t;
    const earlier = known.find(
      (session) => session.id.startsWith(METER_SESSION_PREFIX) && session.startAt <= previousEnd && session.endAt >= first.t
    );
    if (earlier) startAt = Math.min(startAt, earlier.startAt);
    const repeated = !earlier && (first.t <= windowStart + WINDOW_EDGE_MS || known.some(
      (session) => session.endAt < first.t && sameReading(session.energyKwh, first.v)
    ));
    if (repeated) startAt = first.t;
    let previous = { t: startAt, v: repeated ? first.v : 0 };
    let energyKwh = 0;
    let nightKwh = 0;
    let endAt = startAt;
    for (const sample of group) {
      const delta2 = sample.v - previous.v;
      if (delta2 > 0) {
        energyKwh += delta2;
        nightKwh += delta2 * nightShareOfInterval(previous.t, sample.t, tariff);
        endAt = sample.t;
      }
      previous = sample;
    }
    if (energyKwh < MIN_SESSION_KWH) continue;
    if (known.some(
      (session) => !session.id.startsWith(METER_SESSION_PREFIX) && session.startAt < endAt && session.endAt > startAt
    ))
      continue;
    const idleFor = now - endAt;
    const lost = outageAfter(endAt, outages);
    sessions.push({
      id: earlier?.id ?? `${METER_SESSION_PREFIX}${Math.round(startAt / 1e3)}`,
      startAt,
      endAt,
      energyKwh: +energyKwh.toFixed(3),
      nightKwh: +nightKwh.toFixed(3),
      finished: lost ? lostSessionFinished(lost, now) : latestStatus !== void 0 && !ACTIVE_STATUSES.has(latestStatus) && idleFor > IDLE_FINISH_MS || carStoppedTaking(endAt, suspendedSince, now) || idleFor > SILENT_FINISH_MS,
      ...lostFields(lost)
    });
  }
  return sessions;
}
function mergeOcppSessions(previous, fresh, limit = 400) {
  const byId = new Map(previous.map((session) => [session.id, session]));
  for (const session of fresh) {
    const known = byId.get(session.id);
    byId.set(
      session.id,
      known && known.energyKwh >= session.energyKwh ? {
        ...known,
        finished: session.finished || known.finished,
        // Found later from the status history: the stored session learns it too.
        ...lostOf(session, known)
      } : { ...session, ...lostOf(session, known) }
    );
  }
  return dropRepeatedReadings([...byId.values()]).sort((a, b) => a.startAt - b.startAt).slice(-limit);
}
function lostOf(fresh, known) {
  const until = fresh.connectionLostUntil ?? known?.connectionLostUntil;
  return fresh.connectionLost || known?.connectionLost ? {
    connectionLost: true,
    ...until !== void 0 ? { connectionLostUntil: until } : {}
  } : {};
}
function groupOcppSessions(sessions, gapMs = SESSION_GROUP_GAP_MS) {
  const groups = [];
  for (const session of [...sessions].sort((a, b) => a.startAt - b.startAt)) {
    const last = groups[groups.length - 1];
    if (last && session.startAt - last.endAt < gapMs) {
      groups[groups.length - 1] = {
        id: `${last.id}+${session.id}`,
        startAt: last.startAt,
        endAt: Math.max(last.endAt, session.endAt),
        energyKwh: +(last.energyKwh + session.energyKwh).toFixed(3),
        nightKwh: +(last.nightKwh + session.nightKwh).toFixed(3),
        finished: session.finished,
        ...lostOf(session, last)
      };
    } else {
      groups.push({ ...session });
    }
  }
  return groups;
}
function combineSessions(parts) {
  if (parts.length === 1) return parts[0];
  const sorted = [...parts].sort((a, b) => a.startAt - b.startAt);
  return {
    id: sorted.map((part) => part.id).join("+"),
    startAt: sorted[0].startAt,
    endAt: Math.max(...sorted.map((part) => part.endAt)),
    energyKwh: +sorted.reduce((sum, part) => sum + part.energyKwh, 0).toFixed(3),
    nightKwh: +sorted.reduce((sum, part) => sum + part.nightKwh, 0).toFixed(3),
    finished: sorted.every((part) => part.finished),
    ...sorted.reduce((acc, part) => ({ ...acc, ...lostOf(part, void 0) }), {})
  };
}
function applyOcppSessions(charges, transactions, tariff) {
  const sessions = groupOcppSessions(transactions);
  const coveredFrom = sessions[0]?.startAt ?? Infinity;
  const used = /* @__PURE__ */ new Set();
  const result = charges.map((charge) => {
    const base = {
      ...charge,
      gridSource: charge.gridSource ?? (charge.gridEstimated ? "estimate" : "charger_manual")
    };
    if (charge.location === "public") return base;
    const candidates = sessions.filter((session) => !used.has(session.id)).map((session) => ({
      session,
      inside: overlapShare(session.startAt, session.endAt, charge.startAt, charge.endAt),
      overlap: Math.max(
        overlapShare(session.startAt, session.endAt, charge.startAt, charge.endAt),
        overlapShare(charge.startAt, charge.endAt, session.startAt, session.endAt)
      )
    })).filter((candidate) => candidate.overlap > 0.2).sort((a, b) => b.overlap - a.overlap);
    const inside = candidates.filter((candidate) => candidate.inside > 0.5);
    const parts = (inside.length > 1 ? inside : candidates.slice(0, 1)).map((c) => c.session);
    if (!parts.length) {
      const awayFromHome = charge.source === "detected" && charge.startAt >= coveredFrom && charge.endAt < Date.now() - 30 * 6e4;
      return awayFromHome && !base.publicHint ? { ...base, publicHint: "no_wallbox_session" } : base;
    }
    for (const part of parts) used.add(part.id);
    const match = combineSessions(parts);
    if (match.connectionLost) {
      const manual = base.gridSource === "charger_manual" && base.gridKwh !== void 0;
      const gridKwh = manual ? base.gridKwh : Math.max(base.gridKwh ?? 0, match.energyKwh);
      return {
        ...base,
        startAt: Math.min(base.startAt, match.startAt),
        endAt: Math.max(base.endAt, match.endAt),
        gridKwh,
        gridEstimated: !manual,
        gridSource: manual ? "charger_manual" : "estimate",
        cost: chargingCost(gridKwh, base.nightShare, tariff),
        ocpp: match
      };
    }
    const nightShare = match.energyKwh > 0 ? match.nightKwh / match.energyKwh : 0;
    const efficiency = charge.batteryKwh !== void 0 && match.energyKwh > 0 ? charge.batteryKwh / match.energyKwh : void 0;
    return {
      ...base,
      // The wallbox knows exactly when energy flowed; car snapshots only bracket it.
      startAt: match.startAt,
      endAt: match.endAt,
      timeSource: "wallbox",
      gridKwh: match.energyKwh,
      gridEstimated: false,
      gridSource: "ocpp",
      efficiency: efficiency !== void 0 && efficiency <= 1 && efficiency >= 0.5 ? efficiency : void 0,
      nightShare,
      nightShareSource: "snapshots",
      cost: chargingCost(match.energyKwh, nightShare, tariff),
      ocpp: match
    };
  });
  for (const session of sessions) {
    if (used.has(session.id)) continue;
    const nightShare = session.energyKwh > 0 ? session.nightKwh / session.energyKwh : 0;
    result.push({
      id: `ocpp-${session.id}`,
      source: "ocpp",
      startAt: session.startAt,
      endAt: session.endAt,
      gridKwh: session.energyKwh,
      // Cut off by a lost connection: a lower bound until car data or a reading completes it.
      gridEstimated: Boolean(session.connectionLost),
      gridSource: session.connectionLost ? "estimate" : "ocpp",
      timeSource: "wallbox",
      nightShare,
      nightShareSource: "snapshots",
      cost: chargingCost(session.energyKwh, nightShare, tariff),
      ocpp: session,
      finished: session.finished
    });
  }
  return result.sort((a, b) => b.endAt - a.endAt);
}
var CHARGER_FILE = "niro-spy-charger.json";
var CHARGER_FORMAT = "niro-spy-charger-sessions";
function serializeChargerSessions(sessions, now = Date.now(), live, rain) {
  return {
    format: CHARGER_FORMAT,
    version: 1,
    updatedAt: new Date(now).toISOString(),
    sessions,
    ...live ? { live } : {},
    ...rain ? { rain } : {}
  };
}
var isNumber = (value) => typeof value === "number" && Number.isFinite(value);
function parseChargerSessions(data) {
  const file = data;
  if (file?.format !== CHARGER_FORMAT || file.version !== 1 || !Array.isArray(file.sessions))
    throw new Error("\u041D\u0435\u0438\u0437\u0432\u0435\u0441\u0442\u043D\u044B\u0439 \u0444\u043E\u0440\u043C\u0430\u0442 \u0444\u0430\u0439\u043B\u0430 \u0441\u0442\u0430\u043D\u0446\u0438\u0438.");
  const sessions = file.sessions.filter(
    (session) => typeof session?.id === "string" && isNumber(session.startAt) && isNumber(session.endAt) && isNumber(session.energyKwh) && isNumber(session.nightKwh) && typeof session.finished === "boolean" && session.energyKwh >= 0 && session.nightKwh >= 0 && session.nightKwh <= session.energyKwh + 1e-6
  ).map(
    ({
      id,
      startAt,
      endAt,
      energyKwh,
      nightKwh,
      finished,
      connectionLost,
      connectionLostUntil
    }) => ({
      id,
      startAt,
      endAt,
      energyKwh,
      nightKwh,
      finished,
      ...connectionLost === true ? { connectionLost: true } : {},
      ...connectionLost === true && isNumber(connectionLostUntil) ? { connectionLostUntil } : {}
    })
  );
  return dropRepeatedReadings(sessions);
}
function parseChargerLive(data) {
  const live = data?.live;
  if (!live || !isNumber(live.at) || typeof live.status !== "string") return void 0;
  return {
    at: live.at,
    status: live.status,
    ...isNumber(live.currentA) ? { currentA: live.currentA } : {},
    ...isNumber(live.powerKw) ? { powerKw: live.powerKw } : {}
  };
}
var INSIDE_SLACK_MS = 10 * 6e4;
var BATTERY_TOLERANCE_KWH = 1;
function chargesBetweenSnapshots(entries, homeEfficiency) {
  return entries.flatMap(
    (entry) => entry.gridKwh !== void 0 && entry.gridKwh > 0 && !entry.gridEstimated && !entry.segment && !entry.session?.start && !entry.session?.end ? [
      {
        startAt: entry.startAt,
        endAt: entry.endAt,
        gridKwh: entry.gridKwh,
        efficiency: entry.location === "public" ? PUBLIC_EFFICIENCY[entry.chargerType ?? "AC"] : homeEfficiency
      }
    ] : []
  );
}
function tripsWithCharges(segments, charges) {
  const trips = [];
  for (const segment of segments) {
    if (segment.type !== "mixed" && segment.type !== "driving") continue;
    if (segment.distanceKm < 1) continue;
    const from = segment.start.createdAt - INSIDE_SLACK_MS;
    const to = segment.end.createdAt + INSIDE_SLACK_MS;
    const inside = charges.filter((charge) => charge.startAt >= from && charge.endAt <= to);
    if (!inside.length) continue;
    const gridKwh = inside.reduce((sum, charge) => sum + charge.gridKwh, 0);
    const intoBattery = inside.reduce((sum, charge) => sum + charge.gridKwh * charge.efficiency, 0);
    const regenKwh = segment.charged - intoBattery;
    if (regenKwh < -BATTERY_TOLERANCE_KWH) continue;
    const netKwh = segment.discharged - Math.max(0, regenKwh);
    if (!(netKwh > 0)) continue;
    const values = (field) => segment.points.map((point) => getValue(point, field)).filter((value) => value !== void 0);
    const average = (list) => list.length ? list.reduce((sum, value) => sum + value, 0) / list.length : void 0;
    trips.push({
      segment,
      estimated: { chargedGridKwh: gridKwh, efficiency: intoBattery / gridKwh },
      distanceKm: segment.distanceKm,
      netKwh,
      consumption: netKwh / segment.distanceKm * 100,
      regenKwh: Math.max(0, regenKwh),
      ambientTemp: average(values("ambientTemperature")),
      batteryTemp: average(values("batteryMinTemp"))
    });
  }
  return trips;
}
function mergeTrips(plain, withCharges) {
  const replaced = new Set(withCharges.map((trip) => trip.segment));
  return [...plain.filter((trip) => !replaced.has(trip.segment)), ...withCharges];
}

// src/lib/analytics/live-charge.ts
var MIN_POWER_WINDOW_MS = 10 * 6e4;
function energyAfter(session, from, now) {
  let { startAt, endAt, energyKwh } = session;
  let extrapolated = false;
  if (session.connectionLost) {
    const until = session.connectionLostUntil ?? now;
    const window = Math.max(endAt - startAt, MIN_POWER_WINDOW_MS);
    const powerKw = energyKwh / (window / 36e5);
    if (until > endAt && powerKw > 0) {
      energyKwh += powerKw * (until - endAt) / 36e5;
      endAt = until;
      extrapolated = true;
    }
  }
  if (endAt <= from) return { kwh: 0, extrapolated: false };
  if (startAt >= from) return { kwh: energyKwh, extrapolated };
  const share = endAt > startAt ? (endAt - from) / (endAt - startAt) : 0;
  return { kwh: energyKwh * share, extrapolated };
}
function estimateSoc(snapshots, sessions, efficiency, capacityKwh, now = Date.now(), liveSessionKwh) {
  const base = snapshots.filter((snapshot) => getValue(snapshot, "socDisplay") !== void 0).reduce((best, snapshot) => !best || snapshot.createdAt > best.createdAt ? snapshot : best, void 0);
  if (!base || capacityKwh <= 0) return void 0;
  const baseSoc = getValue(base, "socDisplay");
  let gridKwh = 0;
  let rough = false;
  const running = runningSession(sessions);
  for (const session of sessions) {
    const fresh = session === running && liveSessionKwh !== void 0 ? withLiveEnergy(session, liveSessionKwh, now) : session;
    const part = energyAfter(fresh, base.createdAt, now);
    gridKwh += part.kwh;
    rough ||= part.extrapolated;
  }
  const batteryKwh = gridKwh * efficiency;
  return {
    soc: Math.min(100, baseSoc + batteryKwh / capacityKwh * 100),
    baseSoc,
    baseAt: base.createdAt,
    gridKwh: +gridKwh.toFixed(3),
    batteryKwh: +batteryKwh.toFixed(3),
    efficiency,
    rough
  };
}
function runningSession(sessions) {
  return [...sessions].sort((a, b) => b.startAt - a.startAt).find((session) => !session.finished);
}
function withLiveEnergy(session, liveKwh, now) {
  if (!(liveKwh > session.energyKwh) || liveKwh - session.energyKwh > 3) return session;
  const added = liveKwh - session.energyKwh;
  const share = session.energyKwh > 0 ? session.nightKwh / session.energyKwh : 0;
  return {
    ...session,
    energyKwh: liveKwh,
    nightKwh: session.nightKwh + added * share,
    endAt: now
  };
}
function chargingState(status) {
  switch (status) {
    case "Charging":
      return "charging";
    case "SuspendedEV":
      return "carPaused";
    case "SuspendedEVSE":
      return "wallboxPaused";
    case "Preparing":
    case "Finishing":
      return "plugged";
    case "unavailable":
      return "offline";
    default:
      return void 0;
  }
}
function chargingNow(sessions, live, estimate, tariff, capacityKwh, now = Date.now(), liveSessionKwh) {
  const stored = runningSession(sessions);
  const state = chargingState(live?.status);
  if (!stored || !state) return void 0;
  const session = liveSessionKwh !== void 0 ? withLiveEnergy(stored, liveSessionKwh, now) : stored;
  const nightShare = session.energyKwh > 0 ? session.nightKwh / session.energyKwh : 0;
  const powerKw = live?.powerKw;
  const eta = (target) => {
    if (!estimate || state !== "charging" || !powerKw || powerKw < 0.3) return void 0;
    if (estimate.soc >= target) return void 0;
    const batteryKwh = (target - estimate.soc) / 100 * capacityKwh;
    return now + batteryKwh / (powerKw * estimate.efficiency) * 36e5;
  };
  return {
    state,
    session,
    startAt: session.startAt,
    durationMs: Math.max(0, now - session.startAt),
    gridKwh: session.energyKwh,
    cost: chargingCost(session.energyKwh, nightShare, tariff).total,
    ...live?.currentA !== void 0 ? { currentA: live.currentA } : {},
    ...powerKw !== void 0 ? { powerKw } : {},
    at80: eta(80),
    at100: eta(100)
  };
}

// src/lib/analytics/rain.ts
var HOUR = 36e5;
var WET = /* @__PURE__ */ new Set(["rainy", "pouring", "lightning-rainy", "snowy-rainy", "hail"]);
var STORM = /* @__PURE__ */ new Set(["lightning", "lightning-rainy"]);
var AHEAD_MS = 48 * HOUR;
var RAIN_SOON_MS = 2 * HOUR;
var floorHour = (ms) => Math.floor(ms / HOUR) * HOUR;
var isWet = (condition) => WET.has(String(condition)) || STORM.has(String(condition));
function findRain(condition, forecast, now = Date.now()) {
  const slots = forecast.map((slot) => ({
    at: Date.parse(String(slot.datetime)),
    wet: isWet(slot.condition),
    storm: STORM.has(String(slot.condition)),
    mm: typeof slot.precipitation === "number" ? slot.precipitation : 0
  })).filter((slot) => Number.isFinite(slot.at) && slot.at + HOUR > now).sort((a, b) => a.at - b.at);
  const wetNow = isWet(condition);
  if (wetNow)
    slots.unshift({
      at: floorHour(now),
      wet: true,
      storm: STORM.has(String(condition)),
      mm: 0
    });
  let rain;
  for (const slot of slots) {
    if (!slot.wet) continue;
    if (!rain) {
      if (slot.at > now + AHEAD_MS) return void 0;
      rain = { from: slot.at, until: slot.at + HOUR, mm: slot.mm };
    } else {
      if (slot.at > rain.until + HOUR) break;
      rain.until = Math.max(rain.until, slot.at + HOUR);
      rain.mm += slot.mm;
    }
    if (slot.storm) rain.storm = true;
  }
  if (!rain) return void 0;
  const { mm, ...rest } = rain;
  return mm > 0 ? { ...rest, mm: Math.round(mm * 10) / 10 } : rest;
}
function rainPhase(rain, now = Date.now()) {
  if (!rain || now >= rain.until) return void 0;
  if (now >= rain.from) return "now";
  return rain.duringCharge || rain.from - now <= RAIN_SOON_MS ? "soon" : void 0;
}

// src/lib/ha/ha-core.ts
var DEFAULT_HISTORY_URL = "https://raw.githubusercontent.com/popovdmy/niro-spy/vehicle-history/history.json";
var num = (value, fallback) => typeof value === "number" && Number.isFinite(value) ? value : fallback;
function settingsFromOptions(options) {
  const tariff = {
    ...DEFAULT_TARIFF,
    dayPrice: num(options.day_price, DEFAULT_TARIFF.dayPrice),
    nightPrice: num(options.night_price, DEFAULT_TARIFF.nightPrice),
    currency: options.currency?.trim() || DEFAULT_TARIFF.currency,
    winterNightStartHour: num(options.winter_night_start, DEFAULT_TARIFF.winterNightStartHour),
    winterNightEndHour: num(options.winter_night_end, DEFAULT_TARIFF.winterNightEndHour),
    summerNightStartHour: num(options.summer_night_start, DEFAULT_TARIFF.summerNightStartHour),
    summerNightEndHour: num(options.summer_night_end, DEFAULT_TARIFF.summerNightEndHour)
  };
  return {
    tariff,
    nominalCapacityKwh: num(options.nominal_capacity_kwh, 64),
    defaultChargingEfficiency: num(options.default_efficiency_pct, 90) / 100,
    auxBatteryAlertPct: num(options.aux_battery_alert_pct, 50),
    staleHours: num(options.stale_hours, 48),
    notifyCharges: options.notify_charges ?? true
  };
}
function parsePublicHistory(data) {
  const format = data?.format;
  if (format !== PUBLIC_FORMAT)
    throw new Error(`\u041D\u0435\u0438\u0437\u0432\u0435\u0441\u0442\u043D\u044B\u0439 \u0444\u043E\u0440\u043C\u0430\u0442 \u0438\u0441\u0442\u043E\u0440\u0438\u0438: ${String(format)} (\u043E\u0436\u0438\u0434\u0430\u043B\u0441\u044F ${PUBLIC_FORMAT}).`);
  return readHistory(data);
}
var ENTITY_PREFIX = "niro_spy_";
var DEVICE = "Niro Spy";
var iso = (ms) => ms === void 0 ? void 0 : new Date(ms).toISOString();
var round = (value, digits) => value === void 0 || !Number.isFinite(value) ? void 0 : +value.toFixed(digits);
function latest(snapshots, field) {
  let best;
  for (const snapshot of snapshots) {
    const param = snapshot.params[field];
    if (param && (!best || param.t > best.t)) best = param;
  }
  return best;
}
function sensor(spec) {
  const attributes = {
    friendly_name: `${DEVICE} ${spec.name}`,
    ...spec.unit ? { unit_of_measurement: spec.unit } : {},
    ...spec.deviceClass ? { device_class: spec.deviceClass } : {},
    ...spec.stateClass ? { state_class: spec.stateClass } : {},
    ...spec.icon ? { icon: spec.icon } : {},
    ...Object.fromEntries(
      Object.entries(spec.attributes ?? {}).filter(([, value]) => value !== void 0)
    )
  };
  return {
    entityId: `sensor.${ENTITY_PREFIX}${spec.key}`,
    state: spec.value ?? "unknown",
    attributes
  };
}
var EMPTY_HISTORY = { snapshots: [], sessions: [] };
function analyze(history, settings, ocppSessions = []) {
  const segments = buildSegments(history.snapshots);
  const charges = applyOcppSessions(
    buildChargeEntries(history.sessions, segments, history.snapshots, settings),
    ocppSessions,
    settings.tariff
  );
  const latestSnapshot = history.snapshots.reduce(
    (best, snapshot) => !best || snapshot.createdAt > best.createdAt ? snapshot : best,
    void 0
  );
  const estimatedTrips = tripsWithCharges(
    segments,
    chargesBetweenSnapshots(
      charges,
      measuredEfficiency(charges) ?? settings.defaultChargingEfficiency
    )
  );
  return { history, charges, estimatedTrips, latestSnapshot };
}
function finishedCharges(analysis) {
  const lastAt = analysis.latestSnapshot?.createdAt ?? 0;
  return analysis.charges.filter(
    (charge) => charge.ocpp ? charge.ocpp.finished : charge.source !== "detected" || charge.endAt < lastAt || charge.bmsChargingAtLastSnapshot === false
  );
}
function computeSensors(analysis, settings, now = Date.now()) {
  const { history } = analysis;
  const snapshots = history.snapshots;
  const value = (field) => latest(snapshots, field);
  const measured = (field) => ({ measured_at: iso(value(field)?.t) });
  const cur = settings.tariff.currency;
  const withCells = [...snapshots].sort((a, b) => b.createdAt - a.createdAt).find((snapshot) => getCellStats(snapshot));
  const cells = withCells ? getCellStats(withCells) : void 0;
  const maxCell = value("batteryMaxCellVoltage");
  const minCell = value("batteryMinCellVoltage");
  const spreadMv = cells?.spreadMv ?? (maxCell && minCell ? Math.round((maxCell.v - minCell.v) * 1e3) : void 0);
  const chargingFlag = value("isBatteryCharging");
  const chargingFresh = chargingFlag && now - chargingFlag.t < 30 * 6e4;
  const sensors = [
    sensor({
      key: "soc",
      name: "\u0417\u0430\u0440\u044F\u0434 \u0431\u0430\u0442\u0430\u0440\u0435\u0438",
      value: round(value("socDisplay")?.v, 0),
      unit: "%",
      deviceClass: "battery",
      stateClass: "measurement",
      attributes: { ...measured("socDisplay"), soc_bms: round(value("socBms")?.v, 1) }
    }),
    sensor({
      key: "soc_bms",
      name: "SOC BMS",
      value: round(value("socBms")?.v, 1),
      unit: "%",
      stateClass: "measurement",
      icon: "mdi:battery-high",
      attributes: measured("socBms")
    }),
    sensor({
      key: "soh",
      name: "\u0417\u0434\u043E\u0440\u043E\u0432\u044C\u0435 \u0431\u0430\u0442\u0430\u0440\u0435\u0438 (SOH)",
      value: round(value("soh")?.v, 1),
      unit: "%",
      stateClass: "measurement",
      icon: "mdi:battery-heart-variant",
      attributes: measured("soh")
    }),
    sensor({
      key: "odometer",
      name: "\u041F\u0440\u043E\u0431\u0435\u0433",
      value: round(value("odometerKm")?.v, 0),
      unit: "km",
      deviceClass: "distance",
      stateClass: "total_increasing",
      icon: "mdi:counter",
      attributes: measured("odometerKm")
    }),
    sensor({
      key: "aux_battery_soc",
      name: "\u0410\u041A\u0411 12 \u0412 \u0437\u0430\u0440\u044F\u0434",
      value: round(value("auxBatterySoc")?.v, 0),
      unit: "%",
      deviceClass: "battery",
      stateClass: "measurement",
      attributes: measured("auxBatterySoc")
    }),
    sensor({
      key: "aux_battery_voltage",
      name: "\u0410\u041A\u0411 12 \u0412 \u043D\u0430\u043F\u0440\u044F\u0436\u0435\u043D\u0438\u0435",
      value: round(value("auxBatteryVoltage")?.v, 2),
      unit: "V",
      deviceClass: "voltage",
      stateClass: "measurement",
      attributes: measured("auxBatteryVoltage")
    }),
    sensor({
      key: "battery_temp_max",
      name: "\u0422\u0435\u043C\u043F\u0435\u0440\u0430\u0442\u0443\u0440\u0430 \u0431\u0430\u0442\u0430\u0440\u0435\u0438 \u043C\u0430\u043A\u0441.",
      value: round(value("batteryMaxTemp")?.v, 1),
      unit: "\xB0C",
      deviceClass: "temperature",
      stateClass: "measurement",
      attributes: measured("batteryMaxTemp")
    }),
    sensor({
      key: "battery_temp_min",
      name: "\u0422\u0435\u043C\u043F\u0435\u0440\u0430\u0442\u0443\u0440\u0430 \u0431\u0430\u0442\u0430\u0440\u0435\u0438 \u043C\u0438\u043D.",
      value: round(value("batteryMinTemp")?.v, 1),
      unit: "\xB0C",
      deviceClass: "temperature",
      stateClass: "measurement",
      attributes: measured("batteryMinTemp")
    }),
    sensor({
      key: "cell_spread",
      name: "\u0420\u0430\u0437\u0431\u0440\u043E\u0441 \u044F\u0447\u0435\u0435\u043A",
      value: spreadMv,
      unit: "mV",
      stateClass: "measurement",
      icon: "mdi:align-vertical-distribute",
      attributes: {
        min_cell: cells?.min.no ?? value("batteryMinCellVoltageNo")?.v,
        max_cell: cells?.max.no ?? value("batteryMaxCellVoltageNo")?.v,
        measured_at: iso(withCells?.createdAt ?? maxCell?.t)
      }
    }),
    sensor({
      key: "energy_charged_total",
      name: "\u0417\u0430\u0440\u044F\u0436\u0435\u043D\u043E \u0432\u0441\u0435\u0433\u043E (BMS)",
      value: round(value("cumulativeEnergyCharged")?.v, 1),
      unit: "kWh",
      deviceClass: "energy",
      stateClass: "total_increasing",
      attributes: measured("cumulativeEnergyCharged")
    }),
    sensor({
      key: "energy_discharged_total",
      name: "\u0420\u0430\u0437\u0440\u044F\u0436\u0435\u043D\u043E \u0432\u0441\u0435\u0433\u043E (BMS)",
      value: round(value("cumulativeEnergyDischarged")?.v, 1),
      unit: "kWh",
      deviceClass: "energy",
      stateClass: "total_increasing",
      attributes: measured("cumulativeEnergyDischarged")
    }),
    sensor({
      key: "last_snapshot",
      name: "\u041F\u043E\u0441\u043B\u0435\u0434\u043D\u0438\u0439 \u0441\u043D\u0438\u043C\u043E\u043A",
      value: iso(analysis.latestSnapshot?.createdAt),
      deviceClass: "timestamp",
      attributes: {
        snapshots: snapshots.length,
        reason: analysis.latestSnapshot?.reason ?? analysis.latestSnapshot?.kind,
        charging_now: chargingFresh ? Boolean(chargingFlag.v) : void 0
      }
    })
  ];
  const last = finishedCharges(analysis).slice().sort((a, b) => b.endAt - a.endAt)[0];
  const chargeAttributes = last ? {
    started_at: iso(last.startAt),
    ended_at: iso(last.endAt),
    source: last.source,
    grid_source: last.gridSource,
    grid_estimated: last.gridEstimated,
    ocpp_transaction: last.ocpp?.id,
    soc_start: round(last.socStart, 0),
    soc_end: round(last.socEnd, 0),
    odometer: round(last.odometer, 0)
  } : {};
  sensors.push(
    sensor({
      key: "last_charge_grid_energy",
      name: "\u041F\u043E\u0441\u043B\u0435\u0434\u043D\u044F\u044F \u0437\u0430\u0440\u044F\u0434\u043A\u0430: \u0438\u0437 \u0441\u0435\u0442\u0438",
      value: round(last?.gridKwh, 2),
      unit: "kWh",
      deviceClass: "energy",
      icon: "mdi:ev-plug-type2",
      attributes: chargeAttributes
    }),
    sensor({
      key: "last_charge_battery_energy",
      name: "\u041F\u043E\u0441\u043B\u0435\u0434\u043D\u044F\u044F \u0437\u0430\u0440\u044F\u0434\u043A\u0430: \u0432 \u0431\u0430\u0442\u0430\u0440\u0435\u044E",
      value: round(last?.batteryKwh, 2),
      unit: "kWh",
      deviceClass: "energy",
      icon: "mdi:battery-charging",
      attributes: chargeAttributes
    }),
    sensor({
      key: "last_charge_efficiency",
      name: "\u041F\u043E\u0441\u043B\u0435\u0434\u043D\u044F\u044F \u0437\u0430\u0440\u044F\u0434\u043A\u0430: \u041A\u041F\u0414",
      value: round(last?.efficiency !== void 0 ? last.efficiency * 100 : void 0, 1),
      unit: "%",
      icon: "mdi:percent",
      attributes: chargeAttributes
    }),
    sensor({
      key: "last_charge_cost",
      name: "\u041F\u043E\u0441\u043B\u0435\u0434\u043D\u044F\u044F \u0437\u0430\u0440\u044F\u0434\u043A\u0430: \u0441\u0442\u043E\u0438\u043C\u043E\u0441\u0442\u044C",
      value: round(last?.cost?.total, 2),
      unit: cur,
      deviceClass: "monetary",
      attributes: {
        ...chargeAttributes,
        price_per_kwh: round(last?.cost?.pricePerKwh, 4),
        night_share_pct: round(last ? last.nightShare * 100 : void 0, 0),
        night_share_source: last?.nightShareSource,
        day_kwh: round(last?.cost?.dayKwh, 2),
        night_kwh: round(last?.cost?.nightKwh, 2)
      }
    }),
    sensor({
      key: "last_charge_end",
      name: "\u041F\u043E\u0441\u043B\u0435\u0434\u043D\u044F\u044F \u0437\u0430\u0440\u044F\u0434\u043A\u0430: \u043E\u043A\u043E\u043D\u0447\u0430\u043D\u0438\u0435",
      value: iso(last?.endAt),
      deviceClass: "timestamp",
      attributes: chargeAttributes
    }),
    sensor({
      key: "last_charge_capacity",
      name: "\u041F\u043E\u0441\u043B\u0435\u0434\u043D\u044F\u044F \u0437\u0430\u0440\u044F\u0434\u043A\u0430: \u0451\u043C\u043A\u043E\u0441\u0442\u044C",
      value: round(last?.capacity, 1),
      unit: "kWh",
      icon: "mdi:battery-arrow-up",
      attributes: {
        ...chargeAttributes,
        nominal_kwh: settings.nominalCapacityKwh
      }
    })
  );
  const { periods, efficiency } = periodStats(
    analysis.charges,
    buildSegments(snapshots),
    settings,
    monthKey,
    analysis.estimatedTrips
  );
  const month = periods.find((period) => period.key === monthKey(now));
  const monthAttributes = {
    month: monthKey(now),
    charges: month?.charges ?? 0,
    estimated_charges: month?.estimatedCharges ?? 0,
    efficiency_pct: round(efficiency * 100, 1)
  };
  const share = (part = 0, whole = 0) => whole > 0 ? round(part / whole * 100, 0) ?? 0 : 0;
  const costShare = share(month?.estimatedCost, month?.cost);
  const kwhShare = share(month?.estimatedKwh, (month?.gridKwh ?? 0) + (month?.publicKwh ?? 0));
  const tripShare = share(month?.estimatedTripKm, month?.drivingKm);
  sensors.push(
    sensor({
      key: "month_cost",
      name: "\u0417\u0430\u0440\u044F\u0434\u043A\u0430 \u0437\u0430 \u043C\u0435\u0441\u044F\u0446",
      value: round(month?.cost ?? 0, 2),
      unit: cur,
      deviceClass: "monetary",
      attributes: { ...monthAttributes, estimated_share: costShare }
    }),
    sensor({
      key: "month_grid_energy",
      name: "\u0418\u0437 \u0441\u0435\u0442\u0438 \u0437\u0430 \u043C\u0435\u0441\u044F\u0446",
      value: round(month?.gridKwh ?? 0, 1),
      unit: "kWh",
      deviceClass: "energy",
      attributes: {
        ...monthAttributes,
        estimated_share: kwhShare,
        night_share_pct: month?.gridKwh ? round(month.nightKwh / month.gridKwh * 100, 0) : void 0
      }
    }),
    sensor({
      key: "month_savings",
      name: "\u042D\u043A\u043E\u043D\u043E\u043C\u0438\u044F \u043D\u043E\u0447\u044C\u044E \u0437\u0430 \u043C\u0435\u0441\u044F\u0446",
      value: round(month?.savings ?? 0, 2),
      unit: cur,
      deviceClass: "monetary",
      icon: "mdi:piggy-bank-outline",
      attributes: { ...monthAttributes, estimated_share: costShare }
    }),
    sensor({
      key: "month_distance",
      name: "\u041F\u0440\u043E\u0431\u0435\u0433 \u0437\u0430 \u043C\u0435\u0441\u044F\u0446",
      value: round(month?.km ?? 0, 0),
      unit: "km",
      deviceClass: "distance",
      attributes: monthAttributes
    }),
    sensor({
      key: "month_consumption",
      name: "\u0420\u0430\u0441\u0445\u043E\u0434 \u0437\u0430 \u043C\u0435\u0441\u044F\u0446",
      value: round(month?.consumption, 1),
      unit: "kWh/100km",
      stateClass: "measurement",
      icon: "mdi:speedometer",
      attributes: { ...monthAttributes, estimated_share: tripShare }
    }),
    sensor({
      key: "month_cost_per_100km",
      name: "\u0421\u0442\u043E\u0438\u043C\u043E\u0441\u0442\u044C 100 \u043A\u043C \u0437\u0430 \u043C\u0435\u0441\u044F\u0446",
      value: round(month?.costPer100, 2),
      unit: cur,
      deviceClass: "monetary",
      attributes: { ...monthAttributes, estimated_share: Math.max(tripShare, costShare) }
    })
  );
  return sensors;
}
var STATE_LABEL = {
  charging: "\u0417\u0430\u0440\u044F\u0436\u0430\u0435\u0442",
  carPaused: "\u041C\u0430\u0448\u0438\u043D\u0430 \u043D\u0435 \u0431\u0435\u0440\u0451\u0442 \u0442\u043E\u043A",
  wallboxPaused: "\u041F\u0430\u0443\u0437\u0430 \u0441\u0442\u0430\u043D\u0446\u0438\u0438",
  plugged: "\u041A\u0430\u0431\u0435\u043B\u044C \u0432\u0441\u0442\u0430\u0432\u043B\u0435\u043D",
  offline: "\u0421\u0442\u0430\u043D\u0446\u0438\u044F \u043D\u0435 \u043D\u0430 \u0441\u0432\u044F\u0437\u0438"
};
function liveSessionEnergy(sessions, energyKwh, registerKwh) {
  const running = runningSession(sessions);
  if (!running) return void 0;
  return running.id.startsWith("meter-") ? registerKwh : energyKwh;
}
function computeLiveSensors(analysis, sessions, live, settings, now = Date.now(), liveSessionKwh) {
  const efficiency = measuredEfficiency(analysis.charges) ?? settings.defaultChargingEfficiency;
  const estimate = estimateSoc(
    analysis.history.snapshots,
    sessions,
    efficiency,
    settings.nominalCapacityKwh,
    now,
    liveSessionKwh
  );
  const charging = chargingNow(
    sessions,
    live,
    estimate,
    settings.tariff,
    settings.nominalCapacityKwh,
    now,
    liveSessionKwh
  );
  const sessionAttributes = charging ? {
    started: iso(charging.startAt),
    current_a: round(charging.currentA, 1),
    power_kw: round(charging.powerKw, 2)
  } : {};
  return [
    sensor({
      key: "estimated_soc",
      name: "\u0417\u0430\u0440\u044F\u0434 (\u043E\u0446\u0435\u043D\u043A\u0430)",
      value: round(estimate?.soc, 0),
      unit: "%",
      deviceClass: "battery",
      stateClass: "measurement",
      attributes: {
        base_soc: estimate?.baseSoc,
        base_time: iso(estimate?.baseAt),
        grid_kwh_since: round(estimate?.gridKwh, 2),
        battery_kwh_since: round(estimate?.batteryKwh, 2),
        efficiency_pct: round(efficiency * 100, 0),
        rough: estimate?.rough,
        note: "\u041F\u043E\u0441\u043B\u0435\u0434\u043D\u0438\u0439 \u0441\u043D\u0438\u043C\u043E\u043A OBD + \u043A\u0412\u0442\xB7\u0447 \u0441\u0442\u0430\u043D\u0446\u0438\u0438 \u043F\u043E\u0441\u043B\u0435 \u043D\u0435\u0433\u043E; \u043F\u043E\u0435\u0437\u0434\u043A\u0438 \u043F\u043E\u0441\u043B\u0435 \u0441\u043D\u0438\u043C\u043A\u0430 \u043D\u0435 \u0443\u0447\u0442\u0435\u043D\u044B."
      }
    }),
    sensor({
      key: "charging_state",
      name: "\u0417\u0430\u0440\u044F\u0434\u043A\u0430: \u0441\u043E\u0441\u0442\u043E\u044F\u043D\u0438\u0435",
      value: charging ? STATE_LABEL[charging.state] : "\u041D\u0435 \u0437\u0430\u0440\u044F\u0436\u0430\u0435\u0442",
      icon: "mdi:ev-station",
      attributes: { ...sessionAttributes, status: live?.status }
    }),
    sensor({
      key: "charging_session_energy",
      name: "\u0417\u0430\u0440\u044F\u0434\u043A\u0430: \u043E\u0442\u0434\u0430\u043D\u043E",
      value: round(charging?.gridKwh, 2),
      unit: "kWh",
      deviceClass: "energy",
      stateClass: "measurement",
      attributes: sessionAttributes
    }),
    sensor({
      key: "charging_session_duration",
      name: "\u0417\u0430\u0440\u044F\u0434\u043A\u0430: \u0438\u0434\u0451\u0442",
      value: charging ? Math.round(charging.durationMs / 6e4) : void 0,
      unit: "min",
      deviceClass: "duration",
      attributes: sessionAttributes
    }),
    sensor({
      key: "charging_session_cost",
      name: "\u0417\u0430\u0440\u044F\u0434\u043A\u0430: \u0441\u0442\u043E\u0438\u043C\u043E\u0441\u0442\u044C",
      value: round(charging?.cost, 2),
      unit: settings.tariff.currency,
      deviceClass: "monetary",
      attributes: sessionAttributes
    }),
    sensor({
      key: "charging_80_at",
      name: "\u0417\u0430\u0440\u044F\u0434\u043A\u0430: 80 % \u043A",
      value: iso(charging?.at80),
      deviceClass: "timestamp",
      attributes: { rough: estimate?.rough }
    }),
    sensor({
      key: "charging_full_at",
      name: "\u0417\u0430\u0440\u044F\u0434\u043A\u0430: 100 % \u043A",
      value: iso(charging?.at100),
      deviceClass: "timestamp",
      attributes: { rough: estimate?.rough }
    })
  ];
}
var RAIN_ADVICE = "\u0412\u0438\u043B\u043A\u0430, \u0440\u043E\u0437\u0435\u0442\u043A\u0430, \u043F\u0435\u0440\u0435\u0445\u043E\u0434\u043D\u0438\u043A \u0438 \u0440\u0430\u0437\u044A\u0451\u043C \u043D\u0435 \u0434\u043E\u043B\u0436\u043D\u044B \u043B\u0435\u0436\u0430\u0442\u044C \u0432 \u0432\u043E\u0434\u0435. \u041F\u0435\u0440\u0435\u0434 \u0442\u0435\u043C \u043A\u0430\u043A \u0432\u0441\u0442\u0430\u0432\u0438\u0442\u044C \u0438\u043B\u0438 \u0432\u044B\u043D\u0443\u0442\u044C, \u043E\u0441\u0442\u0430\u043D\u043E\u0432\u0438\u0442\u0435 \u0437\u0430\u0440\u044F\u0434\u043A\u0443 \u0438 \u0431\u0435\u0440\u0438\u0442\u0435 \u0438\u0445 \u0441\u0443\u0445\u0438\u043C\u0438 \u0440\u0443\u043A\u0430\u043C\u0438. \u0415\u0441\u043B\u0438 \u0432\u043D\u0443\u0442\u0440\u044C \u043F\u043E\u043F\u0430\u043B\u0430 \u0432\u043E\u0434\u0430 \u2014 \u043D\u0435 \u0437\u0430\u0440\u044F\u0436\u0430\u0439\u0442\u0435.";
function moment(ms, now) {
  const day = (shift) => {
    const date2 = new Date(now);
    date2.setDate(date2.getDate() + shift);
    return date2.toDateString();
  };
  const date = new Date(ms).toDateString();
  if (date === day(0)) return clock(ms);
  if (date === day(1)) return `\u0437\u0430\u0432\u0442\u0440\u0430 ${clock(ms)}`;
  return `${new Date(ms).toLocaleDateString("ru-RU", { day: "numeric", month: "short" })} ${clock(ms)}`;
}
var CHARGE_END_SLACK_MS = 2 * 36e5;
var UNKNOWN_CHARGE_MS = 24 * 36e5;
function markRainDuringCharge(rain, analysis, sessions, live, settings, now = Date.now(), liveSessionKwh) {
  if (!rain || live?.status !== "Charging" && live?.status !== "SuspendedEVSE") return rain;
  if (live.status === "Charging" && !((live.powerKw ?? 0) >= 0.3)) return rain;
  const efficiency = measuredEfficiency(analysis.charges) ?? settings.defaultChargingEfficiency;
  const capacity = settings.nominalCapacityKwh;
  const estimate = estimateSoc(
    analysis.history.snapshots,
    sessions,
    efficiency,
    capacity,
    now,
    liveSessionKwh
  );
  const full = chargingNow(
    sessions,
    live,
    estimate,
    settings.tariff,
    capacity,
    now,
    liveSessionKwh
  )?.at100;
  const end = full !== void 0 ? full + CHARGE_END_SLACK_MS : now + UNKNOWN_CHARGE_MS;
  return rain.from <= end ? { ...rain, duringCharge: true } : rain;
}
function computeRainSensor(rain, now = Date.now()) {
  const phase = rainPhase(rain, now);
  return sensor({
    key: "rain",
    name: "\u0414\u043E\u0436\u0434\u044C",
    value: phase === "now" ? "\u0418\u0434\u0451\u0442 \u0434\u043E\u0436\u0434\u044C" : phase === "soon" ? "\u0411\u0443\u0434\u0435\u0442 \u0434\u043E\u0436\u0434\u044C" : "\u0421\u0443\u0445\u043E",
    icon: phase ? "mdi:weather-pouring" : "mdi:weather-partly-cloudy",
    attributes: {
      phase: phase ?? "dry",
      from: iso(rain?.from),
      until: iso(rain?.until),
      from_text: rain && moment(rain.from, now),
      until_text: rain && moment(rain.until, now),
      precipitation_mm: rain?.mm,
      storm: rain?.storm,
      advice: phase ? RAIN_ADVICE : void 0
    }
  });
}
var RAIN_AGAIN_MS = 3 * 36e5;
function computeRainNotification(rain, status, previous, now = Date.now()) {
  const state = { ...previous };
  if (!status || status === "unavailable" || status === "unknown")
    return { notifications: [], state };
  if (!ACTIVE_STATUSES.has(status)) {
    delete state.rainAlertedUntil;
    delete state.rainAlertedEarly;
    return { notifications: [], state };
  }
  const phase = rainPhase(rain, now);
  if (!rain || !phase) return { notifications: [], state };
  const known = state.rainAlertedUntil;
  const early = rain.from - now > RAIN_SOON_MS;
  const reminder = state.rainAlertedEarly === true && !early;
  if (known !== void 0 && rain.from < known + RAIN_AGAIN_MS && !reminder) {
    state.rainAlertedUntil = Math.max(known, rain.until);
    return { notifications: [], state };
  }
  state.rainAlertedUntil = rain.until;
  if (early) state.rainAlertedEarly = true;
  else delete state.rainAlertedEarly;
  const what = rain.storm ? "\u0433\u0440\u043E\u0437\u0430" : "\u0434\u043E\u0436\u0434\u044C";
  return {
    state,
    notifications: [
      {
        id: "niro_spy_rain",
        title: phase === "now" ? `Niro: ${what}, \u0430 \u043C\u0430\u0448\u0438\u043D\u0430 \u043D\u0430 \u0437\u0430\u0440\u044F\u0434\u043A\u0435` : early ? `Niro: ${what} \u0434\u043E \u043A\u043E\u043D\u0446\u0430 \u0437\u0430\u0440\u044F\u0434\u043A\u0438 \u2014 ${moment(rain.from, now)}` : `Niro: \u0441\u043A\u043E\u0440\u043E ${what} (${moment(rain.from, now)}), \u043C\u0430\u0448\u0438\u043D\u0430 \u043D\u0430 \u0437\u0430\u0440\u044F\u0434\u043A\u0435`,
        message: `\u041F\u043E \u043F\u0440\u043E\u0433\u043D\u043E\u0437\u0443 ${phase === "now" ? "" : `\u0441 ${moment(rain.from, now)} `}\u0434\u043E ${moment(rain.until, now)}. ${RAIN_ADVICE}`
      }
    ]
  };
}
var INITIAL_STATE = {
  initialized: false,
  seenCharges: [],
  auxAlerted: false,
  staleAlerted: false
};
var NEWS_WINDOW_MS = 3 * 24 * 36e5;
var REANNOUNCE_KWH = 1;
var chargeKey = (charge) => Math.round((charge.ocpp?.startAt ?? charge.startAt) / 6e4);
var fmt = (value, digits = 1) => value === void 0 || !Number.isFinite(value) ? "\u2014" : value.toFixed(digits).replace(".", ",");
var GRID_SOURCE_LABEL = {
  ocpp: " (\u0441\u0447\u0451\u0442\u0447\u0438\u043A \u0437\u0430\u0440\u044F\u0434\u043A\u0438)",
  charger_manual: "",
  estimate: " (\u043E\u0446\u0435\u043D\u043A\u0430)",
  receipt: " (\u043F\u043E \u0447\u0435\u043A\u0443)"
};
function describeCharge(charge, currency) {
  const lines = [
    charge.socStart !== void 0 || charge.socEnd !== void 0 ? `SOC ${fmt(charge.socStart, 0)} \u2192 ${fmt(charge.socEnd, 0)} %` : void 0,
    charge.batteryKwh !== void 0 ? `\u0412 \u0431\u0430\u0442\u0430\u0440\u0435\u044E: ${fmt(charge.batteryKwh, 1)} \u043A\u0412\u0442\xB7\u0447` : void 0,
    charge.gridKwh !== void 0 ? `\u0418\u0437 \u0441\u0435\u0442\u0438: ${fmt(charge.gridKwh, 1)} \u043A\u0412\u0442\xB7\u0447${GRID_SOURCE_LABEL[charge.gridSource]}` : void 0,
    charge.efficiency !== void 0 ? `\u041A\u041F\u0414: ${fmt(charge.efficiency * 100, 1)} %` : void 0,
    charge.cost ? `\u0421\u0442\u043E\u0438\u043C\u043E\u0441\u0442\u044C: ${fmt(charge.cost.total, 2)} ${currency} (\u043D\u043E\u0447\u044C\u044E ${fmt(charge.nightShare * 100, 0)} %)` : void 0,
    charge.ocpp?.connectionLost ? "\u0421\u0442\u0430\u043D\u0446\u0438\u044F \u0442\u0435\u0440\u044F\u043B\u0430 \u0441\u0432\u044F\u0437\u044C \u0441 Home Assistant \u0432\u043E \u0432\u0440\u0435\u043C\u044F \u0437\u0430\u0440\u044F\u0434\u043A\u0438 \u2014 \u0447\u0430\u0441\u0442\u044C \u043A\u0412\u0442\xB7\u0447 \u043D\u0435 \u0437\u0430\u043F\u0438\u0441\u0430\u043D\u0430." : void 0,
    charge.gridEstimated ? "\u0412\u0432\u0435\u0434\u0438\u0442\u0435 \u043A\u0412\u0442\xB7\u0447 \u0438\u0437 \u043F\u0440\u0438\u043B\u043E\u0436\u0435\u043D\u0438\u044F \u0437\u0430\u0440\u044F\u0434\u043D\u043E\u0433\u043E \u0443\u0441\u0442\u0440\u043E\u0439\u0441\u0442\u0432\u0430 \u0432 Niro Spy." : void 0
  ];
  return lines.filter(Boolean).join("\n");
}
var clock = (ms) => new Date(ms).toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" });
function computeNotifications(analysis, settings, previous, now = Date.now(), wallboxAwaySince) {
  const state = {
    ...previous,
    seenCharges: [...previous.seenCharges],
    announcedKwh: { ...previous.announcedKwh }
  };
  const announced = state.announcedKwh;
  const notifications = [];
  const finished = finishedCharges(analysis);
  if (!state.initialized) {
    state.seenCharges = finished.map(chargeKey);
    for (const charge of finished)
      if (charge.ocpp) announced[chargeKey(charge)] = charge.ocpp.energyKwh;
    state.initialized = true;
  } else if (settings.notifyCharges) {
    for (const charge of finished) {
      const key = chargeKey(charge);
      const energy = charge.ocpp?.energyKwh;
      const before = announced[key];
      const grew = energy !== void 0 && before !== void 0 && energy - before >= REANNOUNCE_KWH;
      if (state.seenCharges.includes(key) && !grew) continue;
      if (!state.seenCharges.includes(key)) state.seenCharges.push(key);
      if (energy !== void 0) announced[key] = energy;
      if (now - charge.endAt > NEWS_WINDOW_MS) continue;
      notifications.push({
        // Same id: the updated notification replaces the earlier one.
        id: `niro_spy_charge_${key}`,
        title: `Niro: \u0437\u0430\u0440\u044F\u0434\u043A\u0430 \u0437\u0430\u0432\u0435\u0440\u0448\u0435\u043D\u0430${charge.cost ? ` \u2014 ${fmt(charge.cost.total, 2)} ${settings.tariff.currency}` : ""}`,
        message: describeCharge(charge, settings.tariff.currency)
      });
    }
  }
  state.seenCharges = state.seenCharges.slice(-500);
  const kept = new Set(state.seenCharges.map(String));
  for (const key of Object.keys(announced)) if (!kept.has(key)) delete announced[key];
  const lastAt = analysis.latestSnapshot?.createdAt;
  const fresh = lastAt !== void 0 && now - lastAt < settings.staleHours * 36e5;
  const aux = latest(analysis.history.snapshots, "auxBatterySoc");
  if (aux && fresh) {
    if (!state.auxAlerted && aux.v < settings.auxBatteryAlertPct) {
      state.auxAlerted = true;
      notifications.push({
        id: "niro_spy_aux_battery",
        title: `Niro: \u0410\u041A\u0411 12 \u0412 \u2014 ${fmt(aux.v, 0)} %`,
        message: `\u0417\u0430\u0440\u044F\u0434 12 \u0412 \u043D\u0438\u0436\u0435 ${settings.auxBatteryAlertPct} %. \u041F\u0440\u043E\u0432\u0435\u0440\u044C\u0442\u0435 \u0430\u043A\u043A\u0443\u043C\u0443\u043B\u044F\u0442\u043E\u0440 \u0438\u043B\u0438 \u043F\u0440\u043E\u043A\u0430\u0442\u0438\u0442\u0435\u0441\u044C \u043F\u043E\u0434\u043E\u043B\u044C\u0448\u0435.`
      });
    } else if (state.auxAlerted && aux.v >= settings.auxBatteryAlertPct + 5) {
      state.auxAlerted = false;
    }
  }
  if (lastAt !== void 0 && !fresh && !state.staleAlerted) {
    state.staleAlerted = true;
    notifications.push({
      id: "niro_spy_stale",
      title: "Niro: \u043D\u0435\u0442 \u043D\u043E\u0432\u044B\u0445 \u0434\u0430\u043D\u043D\u044B\u0445",
      message: `\u041F\u043E\u0441\u043B\u0435\u0434\u043D\u0438\u0439 \u0441\u043D\u0438\u043C\u043E\u043A ${new Date(lastAt).toLocaleString("ru-RU")}. \u041E\u0442\u043A\u0440\u043E\u0439\u0442\u0435 Niro Spy \u0438 \u043F\u043E\u0434\u043A\u043B\u044E\u0447\u0438\u0442\u0435\u0441\u044C \u043A \u043C\u0430\u0448\u0438\u043D\u0435, \u0447\u0442\u043E\u0431\u044B \u043D\u0435 \u043F\u0440\u043E\u043F\u0443\u0441\u0442\u0438\u0442\u044C \u0437\u0430\u0440\u044F\u0434\u043A\u0443.`
    });
  } else if (fresh) {
    state.staleAlerted = false;
  }
  if (wallboxAwaySince === void 0) {
    delete state.wallboxAwayAlerted;
  } else if (state.wallboxAwayAlerted !== wallboxAwaySince) {
    state.wallboxAwayAlerted = wallboxAwaySince;
    notifications.push({
      id: "niro_spy_wallbox_away",
      title: "Niro: \u0441\u0442\u0430\u043D\u0446\u0438\u044F \u043F\u043E\u0442\u0435\u0440\u044F\u043B\u0430 \u0441\u0432\u044F\u0437\u044C \u0441 Home Assistant",
      message: `\u0428\u043B\u0430 \u0437\u0430\u0440\u044F\u0434\u043A\u0430, \u043D\u043E \u0441 ${clock(wallboxAwaySince)} \u0441\u0442\u0430\u043D\u0446\u0438\u044F \u043D\u0435 \u043D\u0430 \u0441\u0432\u044F\u0437\u0438 \u2014 \u043A\u0412\u0442\xB7\u0447 \u044D\u0442\u043E\u0439 \u0437\u0430\u0440\u044F\u0434\u043A\u0438 \u043D\u0435 \u0437\u0430\u043F\u0438\u0441\u044B\u0432\u0430\u044E\u0442\u0441\u044F. \u041F\u0435\u0440\u0435\u0437\u0430\u0433\u0440\u0443\u0437\u0438\u0442\u0435 \u0441\u0442\u0430\u043D\u0446\u0438\u044E: \u0432\u044B\u043D\u044C\u0442\u0435 \u0432\u0438\u043B\u043A\u0443 \u043D\u0430 30 \u0441\u0435\u043A\u0443\u043D\u0434 \u0438 \u0432\u0441\u0442\u0430\u0432\u044C\u0442\u0435 \u0441\u043D\u043E\u0432\u0430. \u041F\u043E\u0442\u043E\u043C \u0432\u0432\u0435\u0434\u0438\u0442\u0435 \u043A\u0412\u0442\xB7\u0447 \u0438\u0437 \u043F\u0440\u0438\u043B\u043E\u0436\u0435\u043D\u0438\u044F \u0441\u0442\u0430\u043D\u0446\u0438\u0438 \u0432 Niro Spy.`
    });
  }
  return { notifications, state };
}
export {
  ACTIVE_STATUSES,
  CHARGER_FILE,
  CHARGER_FORMAT,
  CONNECTION_LOST_MS,
  DEFAULT_HISTORY_URL,
  DEFAULT_OCPP_ENTITIES,
  EMPTY_HISTORY,
  INITIAL_STATE,
  METER_SESSION_PREFIX,
  PUBLIC_FORMAT,
  RAIN_ADVICE,
  SESSION_GROUP_GAP_MS,
  SUSPENDED_EV_FINISH_MS,
  analyze,
  applyOcppSessions,
  buildOcppSessions,
  buildRegisterSessions,
  chargesBetweenSnapshots,
  chargingNow,
  chargingOutages,
  computeLiveSensors,
  computeNotifications,
  computeRainNotification,
  computeRainSensor,
  computeSensors,
  dropRepeatedReadings,
  estimateSoc,
  findRain,
  finishedCharges,
  groupOcppSessions,
  liveSessionEnergy,
  markRainDuringCharge,
  mergeOcppSessions,
  mergeTrips,
  ongoingChargingOutage,
  parseChargerLive,
  parseChargerSessions,
  parseHistoryResponse,
  parsePublicHistory,
  rainPhase,
  runningSession,
  serializeChargerSessions,
  settingsFromOptions,
  tripsWithCharges
};
