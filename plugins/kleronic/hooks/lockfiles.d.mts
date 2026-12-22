// Types for lockfiles.mjs (plain JavaScript so any Node 18+ runs it).
export const LOCKFILES: string[];
export function findLockfile(dir: string): { file: string; kind: string; rel: string } | null;
export function lockVersions(dir: string, deps: Record<string, string>): { kind: string | null; versions: Record<string, string>; private: string[]; tooBig?: true };
export function lockPublic(dir: string, names: string[]): string[];
export function jsonc(text: string): string;
export function registrySpec(name: string, range: string): boolean;
