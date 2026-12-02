/** Keep one physical output line per row. Quoted fields use JSON string escaping. */
export function sqlField(text: string): string {
	return /[\t\r\n]/u.test(text) || text.startsWith('"') ? JSON.stringify(text) : text;
}
