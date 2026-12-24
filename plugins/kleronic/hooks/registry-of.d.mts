// Types for registry-of.mjs: which registry an install asks, answered by npm itself.
export type Answer = 'public' | 'private' | 'unknown';
export type AskOpts = { lines?: string[]; flags?: string[]; env?: Record<string, string>; scopes?: string[]; ms?: number };
export type Ask = (dir: string, o?: AskOpts) => Promise<Record<string, Answer>>;
export const ASK_MS: number;
export const askNpm: Ask;
export function setAsk(f?: Ask): void;
export function projectTool(dir: string, lockfile?: string | null): string;
export function npmProjects(dir: string): string[] | null;
export function registryLines(dir: string): string[] | null;
export function settingsOf(vars: Record<string, string> | undefined): Record<string, string> | null;
export function registryAnswers(dir: string, o: AskOpts & { session?: string; stateDir: string; own?: string[] }): Promise<Record<string, Answer>>;
export function shellSets(home?: string, names?: RegExp, env?: Record<string, string | undefined>): boolean;
