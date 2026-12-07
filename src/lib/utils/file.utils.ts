export function downloadJsonFile(jsonObject: any, filename: string) {
	const text = JSON.stringify(jsonObject, null, 4);

	var element = document.createElement('a');
	element.setAttribute('href', 'data:text/plain;charset=utf-8,' + encodeURIComponent(text));
	element.setAttribute('download', filename);

	element.style.display = 'none';
	document.body.appendChild(element);

	element.click();

	document.body.removeChild(element);
}

export function downloadTextFile(text: string, filename: string, mimeType = 'text/plain') {
	const url = URL.createObjectURL(new Blob([text], { type: `${mimeType};charset=utf-8` }));
	const element = document.createElement('a');
	element.href = url;
	element.download = filename;
	element.style.display = 'none';
	document.body.appendChild(element);
	element.click();
	document.body.removeChild(element);
	setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export const fileTimestamp = (date = new Date()) =>
	date
		.toISOString()
		.replaceAll(':', '-')
		.replace(/\.\d+Z$/, '');
