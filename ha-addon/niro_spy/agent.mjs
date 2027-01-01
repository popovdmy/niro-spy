// Niro Spy → Home Assistant (дополнение).
// Раз в poll_minutes читает опубликованную историю машины (history.json на GitHub), пересчитывает её
// той же аналитикой, что и приложение (niro-core.mjs собирается из src/lib/ha/ha-core.ts),
// и пишет сенсоры sensor.niro_spy_* в Home Assistant. О завершённой зарядке, низком заряде АКБ 12 В
// и долгом отсутствии данных — уведомления. Home Assistant в интернет открывать не нужно:
// дополнение само ходит на GitHub.
import fs from 'node:fs';

const OPTIONS_FILE = process.env.OPTIONS_FILE ?? '/data/options.json';
const STATE_FILE = process.env.STATE_FILE ?? '/data/state.json';
const opts = fs.existsSync(OPTIONS_FILE) ? JSON.parse(fs.readFileSync(OPTIONS_FILE, 'utf8')) : {};

// Часовой пояс нужен до первой работы с датами: месяц и ночной тариф считаются по местному времени.
process.env.TZ = process.env.TZ || opts.timezone || 'Europe/Sofia';

const core = await import('./niro-core.mjs');
const settings = core.settingsFromOptions(opts);
const URL = String(opts.history_url || core.DEFAULT_HISTORY_URL);
const POLL = Math.max(1, Number(opts.poll_minutes ?? 10)) * 60e3;
const NOTIFY = String(opts.notify_service ?? '')
	.trim()
	.replace(/^notify\./, '');
// В дополнении — Supervisor; для проверки вне HA можно задать HA_URL и HA_TOKEN.
const HA = process.env.SUPERVISOR_TOKEN
	? 'http://supervisor/core/api'
	: (process.env.HA_URL?.replace(/\/+$/, '') ?? null);
const HA_TOKEN = process.env.SUPERVISOR_TOKEN ?? process.env.HA_TOKEN;
// Зарядная станция через интеграцию OCPP (lbbrhzn/ocpp): реальные кВт·ч из сети по каждой сессии.
const OCPP_ENABLED = opts.ocpp_enabled ?? true;
const OCPP = {
	transaction: String(opts.ocpp_transaction_entity || core.DEFAULT_OCPP_ENTITIES.transaction),
	energy: String(opts.ocpp_energy_entity || core.DEFAULT_OCPP_ENTITIES.energy),
	status: String(opts.ocpp_status_entity || core.DEFAULT_OCPP_ENTITIES.status),
	register: String(opts.ocpp_register_entity || core.DEFAULT_OCPP_ENTITIES.register)
};
// Идентификатор станции в интеграции OCPP (cpid) — для запроса замеров у станции.
const OCPP_CHARGER = String(opts.ocpp_charger_id || 'charger').trim();
// Ток и мощность станции — для живых сенсоров текущей зарядки.
const OCPP_CURRENT = `sensor.${OCPP_CHARGER}_current_import`;
const OCPP_POWER = `sensor.${OCPP_CHARGER}_power_active_import`;
// Сторож: станция заряжает, а замеры не приходят (HA перезапустился в момент старта зарядки) —
// попросить станцию прислать замеры и статус.
const WATCHDOG = OCPP_ENABLED && (opts.ocpp_watchdog ?? true);
const WATCHDOG_EVERY_MS = Number(process.env.WATCHDOG_MS) || 5 * 60e3;
const SILENT_AFTER_MS = 5 * 60e3;
const OCPP_DAYS = Math.max(1, Number(opts.ocpp_history_days ?? 3));
// Приватный Gist приложения: сессии станции попадают в Niro Spy на телефоне.
const GIST_ID =
	String(opts.gist_id ?? '')
		.trim()
		.match(/[0-9a-f]{20,}/i)?.[0] ?? '';
const GIST_TOKEN = String(opts.gist_token ?? '').replace(/\s+/g, '');
const GIST_TOKEN_KIND = GIST_TOKEN.startsWith('ghp_')
	? 'classic ghp_'
	: GIST_TOKEN.startsWith('github_pat_')
		? 'fine-grained github_pat_'
		: GIST_TOKEN
			? 'неизвестного вида'
			: '';

const log = (...a) => console.log(new Date().toISOString(), ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** Как часто между циклами смотреть статус станции: конец зарядки объявляется сразу. */
const STATUS_EVERY_MS = Number(process.env.STATUS_MS) || 60e3;

async function ha(path, body) {
	if (!HA) return null;
	const r = await fetch(`${HA}${path}`, {
		method: body ? 'POST' : 'GET',
		headers: { Authorization: `Bearer ${HA_TOKEN}`, 'Content-Type': 'application/json' },
		body: body ? JSON.stringify(body) : undefined,
		signal: AbortSignal.timeout(20e3)
	});
	if (!r.ok) throw new Error(`HA ${path}: HTTP ${r.status}`);
	return r.json().catch(() => null);
}

function loadState() {
	try {
		return { ...core.INITIAL_STATE, ...JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')) };
	} catch {
		return { ...core.INITIAL_STATE };
	}
}
const saveState = (state) => fs.writeFileSync(STATE_FILE, JSON.stringify(state));

// ---------- история с GitHub (с ETag, чтобы не качать одно и то же) ----------

let etag;
let cached;

async function fetchHistory() {
	const r = await fetch(URL, {
		headers: etag ? { 'If-None-Match': etag } : {},
		signal: AbortSignal.timeout(60e3)
	});
	if (r.status === 304 && cached) return { history: cached, changed: false };
	if (r.status === 404)
		throw new Error(
			`история не найдена (404): ${URL}. Создайте ветку vehicle-history и опубликуйте историю в Niro Spy (Аналитика → Данные).`
		);
	if (!r.ok) throw new Error(`GitHub: HTTP ${r.status}`);
	cached = core.parsePublicHistory(await r.json());
	etag = r.headers.get('etag') ?? undefined;
	return { history: cached, changed: true };
}

// ---------- сессии зарядной станции из истории Home Assistant ----------

let ocppWarned = false;
/** Статусы станции из последнего запроса истории: по ним видно, что связь пропала посреди зарядки. */
let ocppStatus;

async function fetchOcppSessions(previous) {
	if (!OCPP_ENABLED || !HA) return previous;
	const now = Date.now();
	// Первый запуск — вся история, которую хранит HA (по умолчанию 10 дней), дальше — последние дни.
	const days = previous.length ? OCPP_DAYS : 10;
	const windowStart = now - days * 24 * 3.6e6;
	const start = new Date(windowStart).toISOString();
	const ids = [OCPP.transaction, OCPP.energy, OCPP.status, OCPP.register].join(',');
	const response = await ha(
		`/history/period/${encodeURIComponent(start)}?filter_entity_id=${encodeURIComponent(ids)}` +
			`&end_time=${encodeURIComponent(new Date(now).toISOString())}&minimal_response&no_attributes`
	);
	const series = core.parseHistoryResponse(response);
	if (!series[OCPP.transaction] || !series[OCPP.energy]) {
		if (!ocppWarned)
			log(
				`OCPP: нет истории ${OCPP.transaction} / ${OCPP.energy} — проверьте имена объектов в настройках или выключите ocpp_enabled.`
			);
		ocppWarned = true;
		return previous;
	}
	ocppWarned = false;
	ocppStatus = series[OCPP.status];
	const fresh = core.buildOcppSessions(
		series[OCPP.transaction],
		series[OCPP.energy],
		series[OCPP.status],
		settings.tariff,
		now
	);
	// Зарядки, начало которых HA потерял: замеры есть только в счётчике станции.
	const byMeter = series[OCPP.register]
		? core.buildRegisterSessions(
				series[OCPP.register],
				series[OCPP.status],
				core.mergeOcppSessions(previous, fresh),
				settings.tariff,
				now,
				windowStart
			)
		: [];
	return core.mergeOcppSessions(previous, [...fresh, ...byMeter]);
}

// ---------- сторож: станция заряжает, но замеры не приходят ----------

let watchdogAsking = false;

async function watchdog() {
	const [status, energy, register] = await Promise.all(
		[OCPP.status, OCPP.energy, OCPP.register].map((id) =>
			ha(`/states/${encodeURIComponent(id)}`).catch(() => null)
		)
	);
	if (!status || !core.ACTIVE_STATUSES.has(status.state)) {
		if (watchdogAsking) log('Станция больше не заряжает — замеры не запрашиваю.');
		watchdogAsking = false;
		return;
	}
	const heard = Math.max(
		...[energy, register].map(
			(entity) => Date.parse(entity?.last_reported ?? entity?.last_updated ?? '') || 0
		)
	);
	// Замеры свежие — спрашивать нечего. Замолчавшая станция обычно отвечает только на запрос,
	// поэтому сторож продолжает спрашивать молча, пока зарядка не закончится.
	if (Date.now() - heard < SILENT_AFTER_MS) return;
	if (!watchdogAsking)
		log(
			`Станция в статусе ${status.state}, но замеров нет с ${heard ? new Date(heard).toISOString() : 'запуска'} — запрашиваю их у станции каждые ${WATCHDOG_EVERY_MS / 60e3} мин.`
		);
	watchdogAsking = true;
	for (const requested_message of ['StatusNotification', 'MeterValues'])
		await ha('/services/ocpp/trigger_custom_message', { devid: OCPP_CHARGER, requested_message });
}

// ---------- сессии станции → приватный Gist (их читает приложение) ----------

async function publishChargerSessions(sessions, previousHash, live, rain) {
	if (!GIST_ID || !GIST_TOKEN) return previousHash;
	// Время замера в сравнение не входит: без изменений Gist не трогается.
	const hash = JSON.stringify({ sessions, live: live && { ...live, at: undefined }, rain });
	if (hash === previousHash) return previousHash;
	const content = JSON.stringify(core.serializeChargerSessions(sessions, Date.now(), live, rain));
	const r = await fetch(`${process.env.GITHUB_API ?? 'https://api.github.com'}/gists/${GIST_ID}`, {
		method: 'PATCH',
		headers: {
			Accept: 'application/vnd.github+json',
			Authorization: `Bearer ${GIST_TOKEN}`,
			'X-GitHub-Api-Version': '2022-11-28',
			'Content-Type': 'application/json',
			'User-Agent': 'niro-spy-ha-addon'
		},
		// Меняется только файл станции; копии телефона в этом Gist не трогаются.
		body: JSON.stringify({ files: { [core.CHARGER_FILE]: { content } } }),
		signal: AbortSignal.timeout(30e3)
	});
	if (!r.ok) {
		const reason = await r
			.json()
			.then((body) => body?.message)
			.catch(() => undefined);
		const hint =
			r.status === 401
				? 'токен не принят — вставьте его целиком'
				: r.status === 403
					? GIST_TOKEN.startsWith('github_pat_')
						? 'это fine-grained токен github_pat_ (для публичной истории) — у него нет права на Gist. Нужен classic-токен ghp_ с правом gist, тот же, что в Niro Spy → Данные → Gist'
						: 'у токена нет права gist или превышен лимит GitHub'
					: r.status === 404
						? 'Gist не найден — проверьте gist_id и что токен того же аккаунта'
						: '';
		throw new Error(
			`Gist: HTTP ${r.status}${reason ? ` (${reason})` : ''}${hint ? ` — ${hint}.` : ''}`
		);
	}
	log(`Gist: сессий станции ${sessions.length} отправлено в ${core.CHARGER_FILE}.`);
	return hash;
}

// ---------- сенсоры и уведомления ----------

async function publishSensors(sensors) {
	let failed = 0;
	for (const s of sensors) {
		await ha(`/states/${s.entityId}`, { state: s.state, attributes: s.attributes }).catch((e) => {
			failed += 1;
			log(`Сенсор ${s.entityId}:`, e.message);
		});
	}
	return sensors.length - failed;
}

async function sendNotifications(notifications) {
	for (const n of notifications) {
		log(`Уведомление: ${n.title}`);
		if (!HA) continue;
		await ha('/services/persistent_notification/create', {
			title: n.title,
			message: n.message,
			notification_id: n.id
		});
		if (NOTIFY)
			await ha(`/services/notify/${NOTIFY}`, {
				title: n.title,
				message: n.message,
				data: { tag: n.id }
			});
	}
}

async function logNotifyServices() {
	if (!HA) return log('Home Assistant API недоступен (нет SUPERVISOR_TOKEN) — только журнал.');
	const services = await ha('/services').catch(() => null);
	const names = (services ?? []).find((d) => d.domain === 'notify')?.services ?? {};
	const list = Object.keys(names).filter(
		(n) => n !== 'send_message' && n !== 'persistent_notification'
	);
	log(
		NOTIFY
			? `Уведомления на телефон: notify.${NOTIFY}`
			: `Уведомления — в Home Assistant. Для телефона впиши notify_service в настройках, доступно: ${list.join(', ') || 'нет (поставь приложение Home Assistant на телефон)'}`
	);
}

// ---------- текущая зарядка: живые сенсоры ----------

const number = (entity) => {
	const value = Number(entity?.state);
	return entity && entity.state !== '' && Number.isFinite(value) ? value : undefined;
};

/** Статус, ток, мощность и энергия станции прямо сейчас. */
async function readLive() {
	if (!OCPP_ENABLED || !HA) return undefined;
	const [status, current, power, energy, register] = await Promise.all(
		[OCPP.status, OCPP_CURRENT, OCPP_POWER, OCPP.energy, OCPP.register].map((id) =>
			ha(`/states/${encodeURIComponent(id)}`).catch(() => null)
		)
	);
	if (!status) return undefined;
	const live = { at: Date.now(), status: String(status.state) };
	const currentA = number(current);
	const powerKw = number(power);
	if (currentA !== undefined) live.currentA = currentA;
	if (powerKw !== undefined) live.powerKw = powerKw;
	return { live, energyKwh: number(energy), registerKwh: number(register) };
}

// ---------- дождь: погода из Home Assistant ----------

let weatherEntity = String(opts.weather_entity ?? '').trim();
let weatherWarned = false;
let lastRain;

/** Дождь сейчас или в ближайшие часы — по объекту weather.* (пусто в настройках — первый найденный). */
async function readRain() {
	if (!HA) return undefined;
	try {
		if (!weatherEntity) {
			const all = (await ha('/states')) ?? [];
			weatherEntity = all.find((e) => e.entity_id.startsWith('weather.'))?.entity_id ?? '';
			if (weatherEntity) log(`Погода: ${weatherEntity}.`);
		}
		if (!weatherEntity) {
			if (!weatherWarned) log('Погода: в Home Assistant нет объекта weather.* — дождь не виден.');
			weatherWarned = true;
			return undefined;
		}
		const entity = await ha(`/states/${encodeURIComponent(weatherEntity)}`);
		// Без почасового прогноза хватит и текущей погоды.
		const forecast = await ha('/services/weather/get_forecasts?return_response', {
			entity_id: weatherEntity,
			type: 'hourly'
		})
			.then((r) => r?.service_response?.[weatherEntity]?.forecast ?? [])
			.catch(() => []);
		lastRain = core.findRain(entity?.state, forecast);
		weatherWarned = false;
	} catch (e) {
		if (!weatherWarned) log('Погода:', e.message);
		weatherWarned = true;
	}
	return lastRain;
}

/** Последний разбор и сессии — чтобы раз в минуту обновлять живые сенсоры без полного цикла. */
let lastAnalysis;
let lastSessions = [];

async function publishLive(reading) {
	if (!lastAnalysis) return;
	const liveKwh = reading
		? core.liveSessionEnergy(lastSessions, reading.energyKwh, reading.registerKwh)
		: undefined;
	await publishSensors(
		core.computeLiveSensors(
			lastAnalysis,
			lastSessions,
			reading?.live,
			settings,
			Date.now(),
			liveKwh
		)
	);
}

async function cycle(state) {
	// Без истории машины (нет сети, не опубликована) всё равно считаем зарядки по станции.
	const { history, changed } = await fetchHistory().catch((e) => {
		log('История машины:', e.message);
		return { history: cached ?? core.EMPTY_HISTORY, changed: false };
	});
	const ocppSessions = await fetchOcppSessions(state.ocppSessions ?? []).catch((e) => {
		log('OCPP:', e.message);
		return state.ocppSessions ?? [];
	});
	const ocppChanged = JSON.stringify(ocppSessions) !== JSON.stringify(state.ocppSessions ?? []);
	const analysis = core.analyze(history, settings, ocppSessions);
	lastAnalysis = analysis;
	lastSessions = ocppSessions;
	const reading = await readLive().catch(() => undefined);
	// Сенсоры отправляются каждый цикл: после перезапуска Home Assistant они иначе пропадут.
	const sent = await publishSensors(core.computeSensors(analysis, settings));
	await publishLive(reading).catch((e) => log('Сенсоры зарядки:', e.message));
	const awaySince = core.ongoingChargingOutage(ocppStatus, Date.now());
	const result = core.computeNotifications(analysis, settings, state, Date.now(), awaySince);
	const rain = core.markRainDuringCharge(
		await readRain(),
		analysis,
		ocppSessions,
		reading?.live,
		settings,
		Date.now(),
		reading && core.liveSessionEnergy(ocppSessions, reading.energyKwh, reading.registerKwh)
	);
	await publishSensors([core.computeRainSensor(rain)]);
	const wet = core.computeRainNotification(rain, reading?.live.status, result.state);
	await sendNotifications([...result.notifications, ...wet.notifications]);
	const chargerHash = await publishChargerSessions(
		ocppSessions,
		state.chargerHash,
		reading?.live,
		rain
	).catch((e) => {
		log(e.message);
		return state.chargerHash;
	});
	const next = { ...wet.state, ocppSessions, chargerHash };
	saveState(next);
	if (changed || ocppChanged) {
		const last = analysis.latestSnapshot;
		const lastSession = ocppSessions.at(-1);
		log(
			`История: снимков ${history.snapshots.length}, зарядок ${analysis.charges.length}; последний снимок ${last ? new Date(last.createdAt).toLocaleString('ru-RU') : '—'}; ` +
				`сессий станции ${ocppSessions.length}${lastSession ? ` (последняя ${lastSession.energyKwh} кВт·ч${lastSession.finished ? '' : ', идёт'})` : ''}; сенсоров ${sent}.`
		);
	}
	return next;
}

// ---------- цикл ----------

async function chargerStatus() {
	if (!OCPP_ENABLED || !HA) return undefined;
	const entity = await ha(`/states/${encodeURIComponent(OCPP.status)}`).catch(() => null);
	return entity?.state;
}

/**
 * Ждёт следующего цикла, но раз в минуту смотрит статус станции: когда зарядка перестала идти
 * (машина полная — SuspendedEV, кабель вынут), цикл запускается сразу, а не через poll_minutes.
 */
async function waitForNextCycle() {
	const until = Date.now() + POLL;
	if (!OCPP_ENABLED || !HA) return sleep(POLL);
	let last = await chargerStatus();
	while (Date.now() < until) {
		await sleep(Math.min(STATUS_EVERY_MS, Math.max(0, until - Date.now())));
		const reading = await readLive().catch(() => undefined);
		const current = reading?.live.status;
		// Пока идёт зарядка, оценка заряда, ток и сумма обновляются каждую минуту.
		if (current && (core.ACTIVE_STATUSES.has(current) || core.ACTIVE_STATUSES.has(last)))
			await publishLive(reading).catch((e) => log('Сенсоры зарядки:', e.message));
		// Кабель только что вставлен: обновить сразу — если идёт дождь, предупредить нужно сейчас.
		if (
			core.ACTIVE_STATUSES.has(current) &&
			last &&
			last !== 'unavailable' &&
			!core.ACTIVE_STATUSES.has(last)
		) {
			log(`Станция: ${last} → ${current}, обновляю.`);
			return;
		}
		if (last === 'Charging' && current && current !== 'Charging' && current !== 'unavailable') {
			log(`Станция: ${last} → ${current}, обновляю через минуту.`);
			// Статус должен простоять минуту, тогда сессия считается законченной.
			await sleep(core.SUSPENDED_EV_FINISH_MS + 10e3);
			return;
		}
		if (current) last = current;
	}
}

log(
	`Niro Spy запущен. История: ${URL}, опрос каждые ${POLL / 60e3} мин, часовой пояс ${process.env.TZ}, тариф ${settings.tariff.dayPrice}/${settings.tariff.nightPrice} ${settings.tariff.currency}, ` +
		(OCPP_ENABLED ? `станция: ${OCPP.energy}` : 'станция OCPP выключена') +
		(GIST_ID && GIST_TOKEN ? `, сессии станции → Gist (токен ${GIST_TOKEN_KIND}).` : '.')
);
await logNotifyServices().catch((e) => log('Home Assistant API:', e.message));
if (WATCHDOG && HA && process.env.RUN_ONCE !== '1')
	setInterval(
		() => watchdog().catch((e) => log('Сторож станции:', e.message)),
		WATCHDOG_EVERY_MS
	).unref();
let state = loadState();
for (;;) {
	try {
		state = await cycle(state);
	} catch (e) {
		log('Не удалось обновить:', e.message);
	}
	if (process.env.RUN_ONCE === '1') break;
	await waitForNextCycle();
}
