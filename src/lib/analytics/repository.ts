import { emptyHistory, mergeHistory, readHistory, type History } from './history';
import { projectPublicHistory, serializePublicHistory, PUBLIC_FORMAT } from './public-history';

const OWNER_REPO = 'popovdmy/niro-spy';
const BRANCH = 'vehicle-history';
const FILE = 'history.json';
export const PUBLIC_HISTORY_URL = `https://raw.githubusercontent.com/${OWNER_REPO}/${BRANCH}/${FILE}`;
export const PUBLIC_BRANCH_URL = `https://github.com/${OWNER_REPO}/tree/${BRANCH}`;

const API = `https://api.github.com/repos/${OWNER_REPO}`;
const CONTENTS = `/contents/${FILE}`;

const encode = (value: string) => {
	const bytes = new TextEncoder().encode(value);
	let binary = '';
	for (let offset = 0; offset < bytes.length; offset += 16384)
		binary += String.fromCharCode(...bytes.subarray(offset, offset + 16384));
	return btoa(binary);
};

export async function publishHistory(token: string, local: History, request = fetch) {
	const headers = {
		Accept: 'application/vnd.github+json',
		'Content-Type': 'application/json',
		Authorization: `Bearer ${token}`,
		'X-GitHub-Api-Version': '2022-11-28'
	};
	const github = (path: string, init?: RequestInit) =>
		request(API + path, {
			...init,
			headers,
			cache: 'no-store',
			redirect: 'error',
			signal: AbortSignal.timeout(45_000)
		});
	const sanitizedLocal = await projectPublicHistory(local);

	for (let attempt = 0; attempt < 4; attempt++) {
		const info = await github(`${CONTENTS}?ref=${BRANCH}`);
		let sha: string | undefined;
		let previous: string | undefined;
		let remote = emptyHistory();
		if (info.ok) {
			const file = await info.json();
			if (file.type !== 'file' || !/^[a-f0-9]{40}$/.test(file.sha))
				throw new Error('Ветка содержит неожиданный объект вместо history.json.');
			sha = file.sha;
			let base64 = file.content;
			if (file.encoding !== 'base64') {
				const blob = await github(`/git/blobs/${sha}`);
				if (!blob.ok) throw new Error(`Не удалось прочитать history.json (GitHub ${blob.status}).`);
				const body = await blob.json();
				if (body.encoding !== 'base64') throw new Error('Неизвестный формат файла GitHub.');
				base64 = body.content;
			}
			previous = new TextDecoder('utf-8', { fatal: true }).decode(
				Uint8Array.from(atob(base64), (char) => char.charCodeAt(0))
			);
			const parsed = JSON.parse(previous);
			if (parsed?.format !== PUBLIC_FORMAT || parsed.version !== 1)
				throw new Error('Неизвестный формат history.json. Запись отменена.');
			remote = await projectPublicHistory(readHistory(parsed));
		} else if (info.status === 404) {
			const branch = await github(`/branches/${BRANCH}`);
			if (!branch.ok)
				throw new Error(
					`Проверьте ветку vehicle-history и доступ токена (GitHub ${branch.status}).`
				);
		} else {
			throw new Error(`GitHub не прочитал историю (${info.status}).`);
		}

		const merged = mergeHistory(remote, sanitizedLocal);
		// Project again to canonicalize the order of fields after merging partial snapshots.
		const content = JSON.stringify(await serializePublicHistory(merged)) + '\n';
		if (previous === content || (!sha && !merged.snapshots.length && !merged.sessions.length))
			return Boolean(sha);
		const result = await github(CONTENTS, {
			method: 'PUT',
			body: JSON.stringify({
				message: 'Update Niro Spy vehicle history',
				branch: BRANCH,
				content: encode(content),
				sha
			})
		});
		if (result.ok) return true;
		// Concurrent creates can return 422 because they lack the now-required SHA.
		if (result.status !== 409 && !(result.status === 422 && sha === undefined))
			throw new Error(
				`GitHub не записал историю (${result.status}). Проверьте Contents: Read and write.`
			);
	}
	throw new Error('История изменилась во время синхронизации. Приложение повторит попытку.');
}
