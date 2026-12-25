// Types for pypi.mjs: the package check for Python.
import type { FetchLike, Fix } from './advisories.mjs';
import type { PySpec } from './pep440.mjs';
export type PyResult = null | { kind: 'missing'; name: string; suggestion?: string } | { kind: 'malware'; name: string; id: string }
  | { kind: 'cve'; name: string; version: string; id: string; sev: string; fix: Fix } | { kind: 'unchecked'; name: string; why: string; id?: string };
export const PYPI: string;
export function pyKey(name: string): string;
export function cvss3(vector: string): number | null;
export function affectsPy(vuln: any, name: string, version: string): boolean | null;
export function safeFixPy(name: string, version: string, vulns: any[], versions: string[]): Fix;
export function fixWhyPy(version: string, fix: { tier: string; clear?: boolean }): string;
export function suggestPy(name: string): string | undefined;
export function checkPy(specs: { name: string; spec: PySpec; pre?: boolean; python?: string }[], opts?: { fetch?: FetchLike; ms?: number; osvMs?: number; verdicts?: any; deadline?: number; lanes?: number; maxDetails?: number; lesser?: boolean }): Promise<PyResult[]>;
