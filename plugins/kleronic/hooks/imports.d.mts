// Types for imports.mjs: what the project's own source imports, read on this machine only.
export type Sources = { top: string; files: string[]; names: Set<string>; until: number };
export function sources(top: string, ms?: number): Sources | null;
export function outside(text: string): string | null;
export function jsImports(text: string): Set<string>;
export function packageOf(spec: string): string | null;
export function jsUsed(s: Sources): { name: string; file: string; dir: string }[];
export const MODULES: Record<string, string[]>;
export function pyCode(text: string): string | null;
export function pyImports(text: string): Set<string>;
export function serverIn(line: string): string | null;
export function pyUsed(s: Sources, lists: string[]): { name: string; any: string[]; file: string; how: 'start' | 'import'; dir: string }[];
