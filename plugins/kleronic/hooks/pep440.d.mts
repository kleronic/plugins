// Types for pep440.mjs: Python versions and version ranges.
export type PySpec = [op: string, version: string, wildcard: boolean][];
export type PyVersion = { epoch: number; release: number[]; pre: [string, number] | null; post: number | null; dev: number | null; local: string[] | null };
export function pyName(name: unknown): string;
export function parsePy(v: unknown): PyVersion | null;
export function cmpPy(a: string, b: string): number;
export function isPre(v: string): boolean;
export function parseSpec(text: string): PySpec | null;
export function pinned(spec: PySpec | undefined): string | null;
export function allows(spec: PySpec, version: string): boolean;
export function pickPy(spec: PySpec, versions: string[], opts?: { pre?: boolean }): string | undefined;
