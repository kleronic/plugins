// Types for lexers.mjs: a script's simple commands, for bash, cmd and PowerShell.
export type Word = { t: string; ok: boolean; q?: boolean; subs?: string[] };
export type Command = Word[] & { scope: number[]; to: (Word & { append?: boolean })[]; stdin?: { t: string; ok: boolean }; from?: Command; op?: string; fn?: true; call?: true };
export function commands(src: string): Command[] | null;
export function cmdCommands(src: string): Command[] | null;
export function psCommands(src: string): Command[] | null;
