// Types for finish-state.mjs: what the check of the finished app remembers.
export const NOT_OURS: Set<string>;
export function toldKey(kind: string, name: string): string;
export function nameKey(name: string): string;
export function lists(top: string): string[];
export function print(top: string): string;
export type Finish = { dirs: Record<string, { print: string; tries: number; had: string[]; at: number; end: string }>; told: string[] };
export function readFinish(session: string | undefined, stateDir?: string): Finish;
export function writeFinish(session: string | undefined, st: Finish, stateDir?: string): boolean;
export function dirKey(top: string): string;
export function noteTold(session: string | undefined, keys: string[], stateDir?: string): void;
export function clearOld(stateDir?: string, now?: number, all?: boolean): void;
export function topOf(input: { cwd?: string }, env?: Record<string, string | undefined>): string;
export function due(input: object, opts?: { stateDir?: string; env?: Record<string, string | undefined> }): { top: string; print: string; first?: boolean } | null;
export function around(top: string): { lists: string[]; setups: string[]; names: Set<string> };
export const LIST: RegExp;
