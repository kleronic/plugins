// Types for together.mjs: whether a version goes with the project's other packages, and what has to move with it.
export function markerSays(text: string, opts?: { python?: string; extras?: string[] }): boolean | null;
export function lowestPython(text: string): string | null;
export type Moves = { ok: boolean; moves: { name: string; from?: string; version: string }[]; say: string[]; unsure: boolean };
type Ask = { name: string; ok: (version: string) => boolean | null; say: string };
type Around = { have: Map<string, { v: string; takes?: (version: string) => boolean }>; asks: (name: string, version: string) => Promise<Ask[] | null>; options: (name: string, ok: (version: string) => boolean) => Promise<string[]>; safe: (name: string, version: string) => Promise<boolean> };
export function newerOf(versions: string[], from: string, how: { cmp: (a: string, b: string) => number; same: (a: string, b: string) => boolean; per?: number }): string[];
export function whatMoves(x: Around & { name: string; to: string }): Promise<Moves>;
export function goesWith(x: Around & { name: string; fix: { version: string; also?: string[] } }): Promise<Moves & { version: string }>;
