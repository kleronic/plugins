// Types for credits.mjs (plain JavaScript, shared by the plugin hooks and the MCP Worker).
export type Stage = 'bootstrapped' | 'pre_seed' | 'seed' | 'series_a' | 'later';
export type Age = 'under_2y' | '2_5y' | '5_10y' | 'over_10y';
export type Answers = { stage?: Stage; age?: Age };
export type Program = {
  id: string; vendor: string; program: string; stack_match: string[]; official_url: string; last_checked_on?: string | null;
  listed?: string | null; amount_text?: string | null; amount_usd_max?: number | null; eligibility?: { stages?: Stage[]; ages?: Age[] };
  via?: 'direct' | 'partner' | null; apply_minutes?: number | null; pays_kleronic: boolean; status: 'active' | 'paused' | 'ended' | 'unverified';
  page_sha256?: string | null;
};
export type Match = { program: Program; pair: string; category: string };

export const STAGES: Stage[];
export const AGES: Age[];
export const STAGE_LABEL: Record<Stage, string>;
export const AGE_LABEL: Record<Age, string>;
export const MAX_CHECK_AGE_DAYS: number;
export const INDUCED_DAYS: number;
export const EARNS_NOTHING: string;
export function cleanUrl(u: unknown): boolean;
export function daysSince(d: string, now: number): number;
export function visible(p: Program | null | undefined, now: number): boolean;
export function cleanAnswers(a: unknown): Answers;
export function ruledOut(p: Program, answers: unknown): boolean;
export function matchPrograms(programs: readonly Program[], stack: readonly string[], answers: unknown, now: number): Match[];
export function hostPath(u: string): string;
export function shortDate(d: string): string;
export function answersText(answers: unknown): string | null;
export function wrap(text: string, width: number): string[];
export function creditLines(m: Match, o?: { answers?: Answers; added?: boolean; ask?: boolean; width?: number }): string[];
export function savingsNote(m: Match): string;
export function scanCredit(text: string): string[];
export function programProblems(p: Program): string[];
