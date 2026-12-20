// Types for install.mjs (the agent's install path for Claude Code).
export type Proc = { pid: number; exe: string };
export type Opts = { env?: Record<string, string | undefined>; platform?: string; home?: string; pid?: number; chain?: Proc[] };
export function ancestors(pid: number, platform: string, run?: (cmd: string, args: string[]) => string, read?: (p: string, enc: string) => string, link?: (p: string) => string): Proc[];
export function candidates(o?: Opts): string[];
export function findClaude(o?: Opts, exists?: (p: string) => boolean, run?: (exe: string, args: string[]) => string): string | null;
export const USER_STEPS: string[];
export const ARGS: string[][];
export function main(argv?: string[], out?: (s: string) => void, o?: Opts, exists?: (p: string) => boolean, run?: (exe: string, args: string[]) => string): number;
