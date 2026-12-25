// Types for check.mjs: the check run by hand (`npx github:kleronic/plugins`, `kleronic check`).
import type { Opts } from './lib.mjs';
export type Found = { kind: string; serious: boolean; package: string; version?: string; advisory?: string; folder?: string; what: string; fix: string };
export type Checked = { verdict: 'clean' | 'found' | 'unchecked'; say?: string; why?: string; part?: boolean; hedge?: boolean; found: Found[]; minor: string[]; checked: { npm: number; pypi: number; lists: string[] }; notChecked: string[]; notOpened: string; complete: boolean; packages: { listed: number; checked: number; own: number; leftAlone: number }; asked: string[]; exit: 0 | 1 | 2 };
export const CHECK_HELP: string;
export function projectAt(cwd: string, home?: string): { top?: string; lists?: string[]; stop?: 'home' | 'several' | 'none'; parts?: string[] };
export function check(cwd: string, opts?: Opts & { home?: string; walkMs?: number; exact?: boolean }): Promise<Checked>;
export function report(x: Checked, opts?: { color?: boolean; all?: boolean; run?: string; npx?: boolean }): string;
/** Whether everything was looked at, from what the report says it left out. */
export function isComplete(left: { part: boolean; alone: number; notChecked: string[]; notOpened: string; broken: number }): boolean;
/** The same as checkCmd, in a process of its own that is stopped after a time limit. */
export function checkTimed(io: Record<string, unknown>, args: string[], opts?: { npx?: boolean }): Promise<number>;
export function checkCmd(io: Record<string, unknown>, args?: string[], opts?: { npx?: boolean }): Promise<number>;
