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

const log = (...a) => console.log(new Date().toISOString(), ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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

async function cycle(state) {
	const { history, changed } = await fetchHistory();
	const analysis = core.analyze(history, settings);
	// Сенсоры отправляются каждый цикл: после перезапуска Home Assistant они иначе пропадут.
	const sent = await publishSensors(core.computeSensors(analysis, settings));
	const { notifications, state: next } = core.computeNotifications(analysis, settings, state);
	await sendNotifications(notifications);
	saveState(next);
	if (changed) {
		const last = analysis.latestSnapshot;
		log(
			`История: снимков ${history.snapshots.length}, зарядок ${analysis.charges.length}; последний снимок ${last ? new Date(last.createdAt).toLocaleString('ru-RU') : '—'}; сенсоров ${sent}.`
		);
	}
	return next;
}

// ---------- цикл ----------

log(
	`Niro Spy запущен. История: ${URL}, опрос каждые ${POLL / 60e3} мин, часовой пояс ${process.env.TZ}, тариф ${settings.tariff.dayPrice}/${settings.tariff.nightPrice} ${settings.tariff.currency}.`
);
await logNotifyServices().catch((e) => log('Home Assistant API:', e.message));
let state = loadState();
for (;;) {
	try {
		state = await cycle(state);
	} catch (e) {
		log('Не удалось обновить:', e.message);
	}
	if (process.env.RUN_ONCE === '1') break;
	await sleep(POLL);
}
