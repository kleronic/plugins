// Types for history.mjs, the local record (plain JavaScript so any Node 18+ runs it).
export type AgentCounts = { commits: number; rev14: number; adds: number; e30: number; k30: number; r30: number; e90: number; k90: number; changes: number; e48: number; f48: number; wAdded: number; wRemoved: number };
export type Change = { added: string[]; removed: string[]; changed: number; first: boolean };
export type Release = Change & { name: string; t: number; n: number; mix: Record<string, number> };
export type Record_ = { commits: number; agents: Record<string, AgentCounts>; releases: Release[]; unreleased: (Change & { n: number; mix: Record<string, number> }) | null; tagged: number; newestTag: string | null };
export type Counts = { commits: number; agents: Record<string, AgentCounts>; tagged: number; newestTag: string | null };
export type Local = { counts: Counts; full?: Record_; cached: boolean; newTag: boolean };
export type CommitInput = { message: string; authorEmail?: string | null; authorName?: string | null; authorLogin?: string | null; committerEmail?: string | null; branch?: string | null };

export const DAY: number;
export const WINDOW_MONTHS: number;
export const MAX_COMMITS: number;
export const MAX_PATHS: number;
export const MANIFEST_NAMES: string[];
export const CACHE_FILE: string;
export function classifyCommit(c: CommitInput): { agent: string; via: string; multiAgent: boolean; signals: { agent: string; via: string }[]; builder: boolean; copilotIde: boolean };
export function agentKey(c: CommitInput): string;
export function label(agent: string): string;
export function manifestPaths(files: string[]): string[];
export function parseSpecs(path: string, text: string | null): Map<string, string>;
export function git(cwd: string, args: string[], opts?: { input?: string; buffer?: boolean; ms?: number }): Promise<any>;
export function parseBatch(buf: Buffer, asked: string[]): Map<string, string | null>;
export function windowStart(now: number): number;
export function readRecord(dir: string, opts?: { now?: number }): Promise<Record_ | null>;
export function countsOf(r: Record_): Counts;
export function localRecord(dir: string, opts?: { now?: number; stateDir?: string }): Promise<Local | null>;
export function cardLines(r: { counts: Counts; full?: Record_ }, opts?: { newTag?: boolean; now?: number }): string[];
export function fitScreen(r: Record_ | null): string;
export function releasesScreen(r: Record_ | null, opts?: { max?: number }): string;
