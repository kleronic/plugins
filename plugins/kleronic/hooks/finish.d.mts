// Types for finish.mjs: the check of the finished app, at the end of a turn.
import type { HookInput, Opts } from './lib.mjs';
export type Due = { top: string; print: string; first?: boolean };
export function poetrySpec(v: unknown): string | null;
export function baseline(input: HookInput, opts?: { stateDir?: string; env?: Record<string, string | undefined>; asked?: boolean }): void;
export function finishCheck(input: HookInput, opts?: Opts & { due?: Due | null; walkMs?: number }): Promise<{ decision?: 'block'; reason?: string; systemMessage: string } | null>;
export function asksAll(prompt: unknown): boolean;
