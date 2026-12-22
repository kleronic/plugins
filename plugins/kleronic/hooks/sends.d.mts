export type Send = { to: string; what: string; off: string; match: [method: string, host: string, path: RegExp, tools?: string[]][] };
export const SENDS: Send[];
export const NEVER: string;
export const UNSURE: string;
export function sendsMarkdown(): string;
