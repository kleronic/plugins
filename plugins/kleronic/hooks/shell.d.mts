// Types for shell.mjs: what a shell command would install.
import type { Spec } from './advisories.mjs';
import type { Call, Setting } from './managers.mjs';
import type { PyInstall } from './python.mjs';
export type { Command, Word } from './lexers.mjs';
export { commands } from './lexers.mjs';
export { isRemote, PUBLIC_NPM, specOf } from './managers.mjs';
export type Install = Omit<Call, 'at'> & { regs: Setting[]; dir?: string | null; visited: string[]; unsure: boolean; from?: string | null; vars: Record<string, string>; foreign: boolean; changes: boolean; fresh: string[]; cloned: string[]; made: boolean; wrote: string[]; file?: { path: string; text: string }; patch?: string; py?: PyInstall; seen: boolean; alien?: true };
export function installs(command: string, shell?: 'bash' | 'ps' | 'cmd', exists?: (path: string) => boolean): Install[];
export function parseInstall(command: string, shell?: 'bash' | 'ps' | 'cmd'): Spec[];
export function replaceSpec(command: string, spec: Spec, to: string): string | undefined;
export const GIT_ROOT: string;
