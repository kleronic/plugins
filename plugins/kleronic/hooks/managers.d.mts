// Types for managers.mjs: what one package-manager command line installs.
import type { Spec } from './advisories.mjs';
import type { Word } from './lexers.mjs';
/** A registry setting the command makes: `url` null when it can't be read, `any` when every registry may have changed. */
export type Setting = { scope?: string; url: string | null; cli?: boolean; any?: true };
export type Call = { regs?: Setting[]; flags?: string[]; tool?: string; global?: boolean; then?: Word[]; specs: (Spec & { soft?: true })[]; updates: { name: string; latest: boolean }[]; remote: string[]; unread: string[]; at?: { t: string; ok: boolean }; select?: boolean; run?: boolean; bin?: string; bare?: boolean; pkg?: boolean; script?: Word };
export function npmCommand(w: string): string | undefined;
export function managerOf(name: string): string | undefined;
export function installVerb(pm: string | undefined, w: string): boolean;
export function envRegs(env: Record<string, string>): Setting[];
export function configCall(name: string, args: Word[], env?: Record<string, string>): { regs: Setting[]; changes: boolean } | null;
export function runsScript(args: Word[]): boolean;
export function managerCall(name: string, args: Word[], env?: Record<string, string>): Call;
export function specOf(tok: string, yarn?: boolean): Spec | null;
export function isRemote(tok: string): boolean;
export const PUBLIC_NPM: RegExp;
