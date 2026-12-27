import type { ScultaCompiledAssemblyResult } from './sculta-templates';
import type { ProgressiveBuildPlan, ProgressiveStageStep, BoothDesignCheckResult } from './booth-progressive';
import type { BoothDesignCheckRecord } from './booth-process-state';

type StageStreamEvent =
  | { type: 'status'; message: string }
  | { type: 'plan'; plan: ProgressiveBuildPlan; stages: ProgressiveStageStep[]; modelUsed: string | null }
  | { type: 'design-check'; check: BoothDesignCheckResult }
  | {
      type: 'compiled';
      stageId: string;
      script: string;
      compiled: ScultaCompiledAssemblyResult;
      repairsUsed: number;
      warnings: string[];
      modelUsed: string | null;
    }
  | { type: 'error'; message: string; quotaStop?: boolean };

type StageOutput = Exclude<StageStreamEvent, { type: 'status' | 'error' }>;

/** Only a complete, successful stream may produce a scene write. */
export async function runStage<T extends StageOutput['type']>(
  expected: T,
  payload: Record<string, unknown>,
  headers: Record<string, string>,
  onStatus?: (message: string) => void,
  signal?: AbortSignal,
): Promise<Extract<StageOutput, { type: T }>> {
  signal?.throwIfAborted();
  const res = await fetch('/api/models/booth/stage', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(payload),
    signal,
  });
  if (!res.body) throw new Error(`No response for ${payload.stageKind} (HTTP ${res.status}).`);
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  let output: StageOutput | undefined;
  function consume(line: string) {
    if (!line.trim()) return;
    const ev = JSON.parse(line) as StageStreamEvent;
    if (ev.type === 'error') throw new Error(ev.message);
    if (ev.type === 'status') onStatus?.(ev.message);
    else if (ev.type === expected && !output) output = ev;
    else throw new Error(`Unexpected ${payload.stageKind} result.`);
  }
  try {
    while (true) {
      const { done, value } = await reader.read();
      signal?.throwIfAborted();
      if (done) break;
      const lines = (buffer + value).split('\n');
      buffer = lines.pop()!;
      for (const line of lines) consume(line);
    }
    consume(buffer);
    signal?.throwIfAborted();
    if (!res.ok || !output) throw new Error(`No ${expected} result (HTTP ${res.status}).`);
    return output as Extract<StageOutput, { type: T }>;
  } finally {
    await reader.cancel().catch(() => {});
  }
}

export function stageGeometry(compiled?: Pick<ScultaCompiledAssemblyResult, 'manifest' | 'lintFindings'> | null) {
  const m = compiled?.manifest;
  const existingParts = m?.instances?.length
    ? m.instances.map(({ instanceId, bboxMinMm, bboxMaxMm, supported }) =>
        ({ name: instanceId, bboxMinMm, bboxMaxMm, supported }))
    : (m?.parts ?? []).map(({ name, bboxMinMm, bboxMaxMm }) => ({ name, bboxMinMm, bboxMaxMm }));
  const lint = compiled?.lintFindings ?? m?.lintFindings ?? [];
  const contacts = m?.contacts ?? [];
  const permittedPairs = new Set(
    contacts
      .filter(c => (c as { allowedJoint?: boolean }).allowedJoint)
      .map(c => [c.a, c.b].sort().join('\0')),
  );
  const nonJointLint = lint.filter(f => {
    if (f.code !== 'PART_INTERSECTION') return true;
    const parts = (f.part ?? '').split('<->').map(s => s.trim());
    return !(parts.length === 2 && permittedPairs.has([parts[0], parts[1]].sort().join('\0')));
  });
  const unpermittedLintClashes = nonJointLint.filter(f => f.code === 'PART_INTERSECTION').length;
  // The audit covers all physical parts. Only the explanatory text may be shortened.
  const workshopWarningCount = Math.max(m?.warnings?.length ?? 0,
    nonJointLint.filter(f => f.code !== 'PART_INTERSECTION').length,
    contacts.filter(c => c.kind === 'NearGap').length,
    m?.verified === false || m?.booleanApproximate || (m?.lintClean === false && (m?.clashCount > 0 || unpermittedLintClashes > 0 || nonJointLint.length > 0)) ? 1 : 0,
    !m?.instances?.length && m?.parts.some(p => p.qty > 1) ? 1 : 0);
  return {
    existingParts, workshopWarningCount,
    existingLintFindings: lint.slice(0, 400).map(f => ({
      code: f.code, part: f.part?.slice(0, 120), message: f.message?.slice(0, 320),
    })),
    existingContacts: contacts.slice(0, 2000),
    prevClashCount: m?.clashCount ?? 0,
  };
}

export function exportStatus(c: ScultaCompiledAssemblyResult | null) {
  if (c?.deformedMeshOnly) return 'mesh-only';
  if (c?.artifactRevision && c.artifactRevision !== c.geometryRevision) return 'missing-step-svg';
  return c?.stepBase64?.trim() && c.svg?.trim() ? 'complete' : 'missing-step-svg';
}

export function nextCheckPhase(check: BoothDesignCheckRecord, attempt: number, limit: number) {
  // A missing image must never trigger paid visual refinements.
  const needsDevelopment = check.scored ? !check.passed :
    check.floatingCount > 0 || check.clashCount > 0 || check.missingFeatures.length > 0;
  return needsDevelopment && attempt <= limit ? 'develop' : 'finalize';
}

export function summarizeCheck(check: BoothDesignCheckRecord) {
  const visual = check.scored ? `${check.score}/100` : 'Visual unscored';
  return visual + (check.fabricationReady ? (check.passed ? ' · Passed' : ' · Geometry clear') : ' · Workshop review required');
}
