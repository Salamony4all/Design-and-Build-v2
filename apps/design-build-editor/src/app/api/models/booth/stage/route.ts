// apps/design-build-editor/src/app/api/models/booth/stage/route.ts
// Thin, Vercel-safe NDJSON streaming endpoint executing ONE progressive stage
// at a time for Free Sculta-Direct Vision CAD:
//   - stageKind = "plan"        -> analyzes photo, emits adaptive stage list (Slab, No walls / Wall 1..4, Overhead, Wall Detailing, Items, Lighting & Signs)
//   - stageKind = "build-stage" -> appends focused Sculta-Pipe snippet for ONE stage, compiles live on sculta-worker, auto-repairs syntax/clashes/stray OOB parts, and streams real-time status + updated GLB/4-view PNG!
//   - stageKind = "finalize"    -> runs fast final STEP + SVG export compile on the accumulated script.

import { NextRequest } from 'next/server';
import { z } from 'zod';
import { readRequestProvider } from '../../../../../features/providers/request-provider';
import {
  callBoothAi,
  extractJsonObject,
  parseDataImageUrl,
  resolveBoothAiProvider,
  type InlineImage,
} from '../../../../../features/sculta/booth-ai-provider';
import { compileScultaServerRequest } from '../../../../../features/sculta/compile-sculta-server';
import {
  BoothDesignCheckSchema,
  DESIGN_CHECK_SYSTEM_PROMPT,
  DEVELOPING_LOOP_SYSTEM_PROMPT,
  FREE_SCULTA_PLAN_PROMPT,
  PROGRESSIVE_STAGE_SYSTEM_PROMPT,
  VISUAL_REPLICA_POLISH_SYSTEM_PROMPT,
  ProgressiveBuildPlanSchema,
  buildProgressiveStageList,
  detectFloatingParts,
  detectOutOfBoundsParts,
  formatClashReport,
  formatExistingPartsTable,
  normalizeDesignCheckResult,
  normalizeProgressiveBuildPlan,
  sanitizeScultaPipeCode,
  type ProgressiveBuildPlan,
} from '../../../../../features/sculta/booth-progressive';
import { flattenScultaListExpressions } from '../../../../../features/sculta/sculta-list-flatten';
import type { ScultaCompiledAssemblyResult } from '../../../../../features/sculta/sculta-templates';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 120;

const SceneAnchorSchema = z
  .object({
    mode: z.enum(['picked-point', 'selected-wall', 'open-floor']).optional(),
    ceilingHeightMm: z.number().finite().min(2000).max(8000).optional(),
    selectedWallLengthMm: z.number().finite().min(1000).max(30000).optional(),
    selectedWallHeightMm: z.number().finite().min(2000).max(8000).optional(),
    availableFloorMm: z.tuple([z.number().finite(), z.number().finite()]).optional(),
    paletteHints: z.array(z.string().max(80)).max(8).optional(),
  })
  .optional();

const ExistingPartSummarySchema = z.object({
  name: z.string().min(1).max(120),
  bboxMinMm: z.tuple([z.number().finite(), z.number().finite(), z.number().finite()]).optional(),
  bboxMaxMm: z.tuple([z.number().finite(), z.number().finite(), z.number().finite()]).optional(),
  bboxMm: z
    .object({
      min: z.tuple([z.number().finite(), z.number().finite(), z.number().finite()]),
      max: z.tuple([z.number().finite(), z.number().finite(), z.number().finite()]),
    })
    .optional(),
});

const LintFindingSummarySchema = z.object({
  code: z.string().max(64).optional(),
  part: z.string().max(120).optional(),
  message: z.string().max(320).optional(),
});

const ContactSummarySchema = z.object({
  a: z.string().min(1).max(120),
  b: z.string().min(1).max(120),
  kind: z.string().max(40),
  minDistanceMm: z.number().finite().optional(),
});

const StageRequestSchema = z.object({
  stageKind: z.enum(['plan', 'build-stage', 'design-check', 'develop', 'polish', 'finalize']),
  round: z.number().int().min(1).max(6).optional(),
  designCheck: BoothDesignCheckSchema.optional(),
  stageId: z.string().max(48).optional(),
  stageShortLabel: z.string().max(80).optional(),
  stageTitle: z.string().max(160).optional(),
  stageInstruction: z.string().max(3000).optional(),
  plan: ProgressiveBuildPlanSchema.optional(),
  currentScript: z.string().max(65_536).optional(),
  currentPreviewPngBase64: z.string().max(2_000_000).optional(),
  existingParts: z.array(ExistingPartSummarySchema).max(160).optional(),
  existingLintFindings: z.array(LintFindingSummarySchema).max(60).optional(),
  existingContacts: z.array(ContactSummarySchema).max(200).optional(),
  prevClashCount: z.number().int().min(0).optional(),
  failedStagesSummary: z.array(z.string().max(240)).max(12).optional(),
  referenceImageDataUrl: z
    .string()
    .max(3_800_000)
    .regex(/^data:image\/(?:jpeg|jpg|png|webp);base64,[A-Za-z0-9+/=\s]+$/i)
    .optional(),
  prompt: z.string().max(4000).optional(),
  sceneAnchor: SceneAnchorSchema,
  isFirstBuildStage: z.boolean().optional(),
  isFinalStage: z.boolean().optional(),
  preferredModel: z.string().max(120).nullable().optional(),
});

function sanitizeAppendedSnippet(rawSnippet: string, plan: ProgressiveBuildPlan, isFirst: boolean): string {
  const normalized = sanitizeScultaPipeCode(rawSnippet);
  const lines = normalized.split(/\r?\n/);
  if (isFirst) {
    const hasUnits = lines.some((l) => /^\s*units\s*\(/i.test(l));
    const hasW = lines.some((l) => /^\s*W\s*=/.test(l));
    const hasD = lines.some((l) => /^\s*D\s*=/.test(l));
    const hasH = lines.some((l) => /^\s*H\s*=/.test(l));
    const header: string[] = [];
    if (!lines.some((l) => /^\s*#\s*@assembly/i.test(l))) {
      header.push(
        `# @assembly type=booth | division=06-Architectural-Joinery | title=${plan.title.replace(/[\r\n|]+/g, ' ')}`,
      );
    }
    if (!hasUnits) header.push('units("mm")');
    if (!hasW) header.push(`W = ${plan.overallMm.W}  # [1600..16000, step=100] mm: Overall Width`);
    if (!hasD) header.push(`D = ${plan.overallMm.D}  # [1400..14000, step=100] mm: Overall Depth`);
    if (!hasH) header.push(`H = ${plan.overallMm.H}  # [2200..6500, step=100] mm: Overall Height`);
    return [...header, normalized.trim()].filter(Boolean).join('\n') + '\n';
  }

  // Subsequent stage: strip accidentally repeated header/units/W/D/H lines so we append cleanly
  const filtered = lines.filter(
    (l) =>
      !/^\s*#\s*@assembly\b/i.test(l) &&
      !/^\s*units\s*\(/i.test(l) &&
      !/^\s*[WDH]\s*=\s*\d/.test(l),
  );
  return filtered.join('\n').trim();
}

function mergeScripts(baseScript: string, snippet: string, stageTitle: string, isFirst: boolean): string {
  const merged =
    isFirst || !baseScript.trim()
      ? snippet
      : `${baseScript.trimEnd()}\n\n# ---- STAGE: ${stageTitle.replace(/[\r\n]+/g, ' ')} ----\n${snippet.trim()}\n`;
  // Flatten full merged script so Stage 2..N point-list concats can resolve Stage 1 W/D/H constants!
  return flattenScultaListExpressions(merged);
}

async function compileStageScript(
  script: string,
  title: string,
  isFinalStage: boolean,
): Promise<{
  ok: boolean;
  compiled?: ScultaCompiledAssemblyResult & { workerError?: string };
  error?: string;
}> {
  if (!script.trim() || script.length > 65_000) {
    return { ok: false, error: 'Accumulated Sculta script is empty or exceeds 65,000 characters.' };
  }
  const compiled = await compileScultaServerRequest({
    assemblyId: `booth_stage_${Date.now().toString(36)}`,
    name: title,
    category: 'booth',
    script,
    includeStep: isFinalStage,
    includeSvg: isFinalStage,
    includePng: true,
    pngView: 'quad',
    pngSize: 512,
  });

  if (compiled.engine !== 'sculta-worker' || !compiled.ok || !compiled.glbBase64 || compiled.manifest.parts.length === 0) {
    return {
      ok: false,
      error: compiled.workerError || 'Sculta worker failed to evaluate stage script.',
    };
  }
  return { ok: true, compiled };
}

export async function POST(req: NextRequest) {
  const rawBody = await req.json().catch(() => null);
  const parsedReq = StageRequestSchema.safeParse(rawBody);
  if (!parsedReq.success) {
    return new Response(
      JSON.stringify({
        type: 'error',
        message: 'Invalid progressive stage request.',
        issues: parsedReq.error.issues.slice(0, 4),
      }) + '\n',
      { status: 400, headers: { 'Content-Type': 'application/x-ndjson; charset=utf-8' } },
    );
  }

  const body = parsedReq.data;
  const fromBrowser = readRequestProvider(req);
  const resolvedProvider = body.stageKind === 'finalize' ? null : resolveBoothAiProvider(fromBrowser);

  if (body.stageKind !== 'finalize' && !resolvedProvider) {
    return new Response(
      JSON.stringify({
        type: 'error',
        message: 'No AI API key configured. Open AI Studio (top right) and add your Gemini or OpenAI API key.',
      }) + '\n',
      { status: 400, headers: { 'Content-Type': 'application/x-ndjson; charset=utf-8' } },
    );
  }

  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const emit = (payload: Record<string, unknown>) => {
        try {
          controller.enqueue(encoder.encode(JSON.stringify(payload) + '\n'));
        } catch {
          // Client aborted stream
        }
      };

      try {
        // ----------------------------------------------------------- STAGE: PLAN
        if (body.stageKind === 'plan') {
          const refImg = parseDataImageUrl(body.referenceImageDataUrl);
          const prompt = (body.prompt ?? '').trim();
          if (!refImg && !prompt) {
            emit({ type: 'error', message: 'Upload a reference photo or describe the structure to build.' });
            controller.close();
            return;
          }

          emit({
            type: 'status',
            message: refImg
              ? 'Inspecting photo & mapping slab, walls, overhead, detailing & items…'
              : 'Planning progressive architectural stages from brief…',
          });

          const anchor = body.sceneAnchor;
          const anchorNote = anchor?.selectedWallLengthMm
            ? `HOST ANCHOR: Anchored flush against an existing wall (${Math.round(anchor.selectedWallLengthMm)} mm long × ${Math.round(anchor.selectedWallHeightMm ?? anchor.ceilingHeightMm ?? 3000)} mm tall). Keep overallMm.W <= ${Math.round(anchor.selectedWallLengthMm)} and overallMm.H <= ${Math.round(anchor.selectedWallHeightMm ?? anchor.ceilingHeightMm ?? 3000)}.`
            : 'HOST ANCHOR: Freestanding open exhibition site/plaza spot. Use true proportional scale from the photo (up to H=6000 mm if tall hanging signs/gantries appear).';

          const userPrompt = [
            refImg
              ? 'REFERENCE PHOTO ATTACHED: Break down EVERY physical element visible in the photo into progressive stages (floor slab, 0..4 walls, overhead/roof/hanging signs, wall detailing, interior/foreground items, lighting & exact visible 3D signage text).'
              : '',
            prompt ? `USER BRIEF: ${prompt}` : 'USER BRIEF: Faithfully reconstruct the complete architecture in the photo.',
            anchorNote,
          ]
            .filter(Boolean)
            .join('\n\n');

          const aiRes = await callBoothAi(
            resolvedProvider!,
            FREE_SCULTA_PLAN_PROMPT,
            userPrompt,
            refImg ? [refImg] : [],
            {
              jsonMode: true,
              thinkingBudget: 512,
              maxOutputTokens: 4096,
              timeoutMs: 90_000,
              onStatus: (m) => emit({ type: 'status', message: m }),
            },
          );
          if (!aiRes.text) {
            emit({ type: 'error', message: aiRes.error || 'AI could not produce an architectural build plan.' });
            controller.close();
            return;
          }

          const obj = extractJsonObject(aiRes.text);
          if (!obj) {
            console.warn(
              `[Progressive Sculta Plan] Invalid JSON from ${aiRes.modelUsed}:`,
              aiRes.text.slice(0, 400),
            );
            emit({ type: 'error', message: 'AI returned invalid build plan JSON. Please retry.' });
            controller.close();
            return;
          }

          let plan: ProgressiveBuildPlan;
          try {
            plan = normalizeProgressiveBuildPlan(obj);
          } catch (err) {
            emit({
              type: 'error',
              message: `Build plan validation failed: ${err instanceof Error ? err.message : 'schema error'}`,
            });
            controller.close();
            return;
          }

          const stages = buildProgressiveStageList(plan);
          console.info(
            `[Progressive Sculta Plan] ${aiRes.modelUsed} -> "${plan.title}" (${plan.overallMm.W}x${plan.overallMm.D}x${plan.overallMm.H}mm, floor=${plan.floor.mode}, walls=${plan.walls.length}, overhead=${plan.overhead.mode}, details=${plan.wallDetails.length}, items=${plan.items.length})`,
          );

          emit({
            type: 'plan',
            plan,
            stages,
            modelUsed: aiRes.modelUsed,
          });
          controller.close();
          return;
        }

        // ----------------------------------------------------------- STAGE: POLISH (1:1 IMAGE REPLICA DIFF)
        if (body.stageKind === 'polish') {
          const baseScript = (body.currentScript ?? '').trim();
          const refImg = parseDataImageUrl(body.referenceImageDataUrl);
          if (!baseScript) {
            emit({ type: 'error', message: 'No Sculta script available to refine.' });
            controller.close();
            return;
          }

          const title = body.plan?.title || 'AI Sculpted Booth';
          const floorH = body.plan?.floor?.heightMm ?? 100;
          const allowSuspended = body.plan?.overhead?.mode === 'hanging-rings';
          emit({ type: 'status', message: 'Auditing floating roofs, clashes & comparing 4-view render against photo…' });

          const imgs: InlineImage[] = [];
          if (refImg) imgs.push(refImg);
          if (body.currentPreviewPngBase64) {
            imgs.push({ mimeType: 'image/png', base64: body.currentPreviewPngBase64 });
          }

          const existingParts = body.existingParts ?? [];
          const prevPartCount = existingParts.length;
          const prevClashCount = body.prevClashCount ?? 0;
          const initialFloating = detectFloatingParts(
            existingParts,
            body.existingContacts ?? [],
            floorH,
            allowSuspended,
          );
          const initialClashLines = formatClashReport(
            body.existingLintFindings ?? [],
            body.existingContacts ?? [],
          );

          const buildPolishPrompt = (extraDirective?: string) =>
            [
              refImg && body.currentPreviewPngBase64
                ? 'IMAGE 1 is the target reference photo. IMAGE 2 is the current 4-view 3D render. Perform a SUBSTANTIVE 1:1 visual & structural rebuild of the Sculta-Pipe v0.4.6 script so IMAGE 2 matches IMAGE 1 faithfully (solid load-bearing walls/piers/arches, accurate organic curves, exact material & emissive LED colors, 0 floating parts, 0 clashes).'
                : refImg
                  ? 'IMAGE 1 is the target reference photo. Refine the complete Sculta-Pipe v0.4.6 script to match IMAGE 1 1:1 with 0 floating parts and 0 clashes.'
                  : 'Refine the complete Sculta-Pipe v0.4.6 script according to the user notes with 0 clashes.',
              body.prompt?.trim()
                ? `USER REFINEMENT REQUEST: ${body.prompt.trim()}`
                : 'USER REFINEMENT REQUEST: Make this a true 1:1 architectural replica of IMAGE 1 — add any missing solid walls/enclosures/arches, thicken skinny sticks to real architectural thickness (200..360 mm), anchor all floating roofs/details, and resolve every clash.',
              extraDirective ? `CRITICAL MANDATORY CORRECTIONS:\n${extraDirective}` : '',
              initialFloating.length
                ? `FLOATING / UNSUPPORTED PARTS DETECTED (MUST BE SUPPORTED BY SOLID FLOOR-TO-ROOF WALLS/PIERS!):\n${initialFloating.map((s) => `- ${s}`).join('\n')}`
                : '',
              initialClashLines.length
                ? `EXACT INTERSECTING / CLASHING PART PAIRS TO SEPARATE (currently ${prevClashCount} clashes):\n${initialClashLines.join('\n')}`
                : prevClashCount > 0
                  ? `CLASHES TO RESOLVE: ${prevClashCount} part overlaps detected — add 2..5 mm clearance at every contact.`
                  : '',
              body.failedStagesSummary?.length
                ? `STAGES THAT FAILED EARLIER AND MUST BE RESTORED:\n${body.failedStagesSummary.map((s) => `- ${s}`).join('\n')}`
                : '',
              `CURRENT COMPILED PARTS (${prevPartCount} parts, ${prevClashCount} clashes):\n${formatExistingPartsTable(existingParts)}`,
              `CURRENT FULL SCULTA SCRIPT (modify & expand substantially — DO NOT return unchanged!):\n${baseScript}`,
            ]
              .filter(Boolean)
              .join('\n\n');

          const attemptPolish = async (extraDirective?: string, modelOverride?: string | null) => {
            const aiRes = await callBoothAi(
              resolvedProvider!,
              VISUAL_REPLICA_POLISH_SYSTEM_PROMPT,
              buildPolishPrompt(extraDirective),
              imgs,
              {
                thinkingBudget: 768,
                maxOutputTokens: 8192,
                timeoutMs: 105_000,
                preferredModel: modelOverride,
                requireScultaCode: true,
                onStatus: (m) => emit({ type: 'status', message: m }),
              },
            );
            if (!aiRes.text) {
              return { ok: false as const, error: aiRes.error || '1:1 visual replica polish failed.' };
            }
            let script = sanitizeScultaPipeCode(aiRes.text ?? '').trim();
            if (!/^\s*units\s*\(/im.test(script)) script = `units("mm")\n${script}`;
            emit({ type: 'status', message: 'Compiling 1:1 polished model in Sculta v0.4.6…' });
            let compiledRes = await compileStageScript(script, title, true);
            let repairs = 0;

            if (!compiledRes.ok) {
              repairs++;
              emit({ type: 'status', message: 'Auto-repairing Sculta syntax on 1:1 replica…' });
              const rep = await callBoothAi(
                resolvedProvider!,
                VISUAL_REPLICA_POLISH_SYSTEM_PROMPT,
                `SCULTA COMPILER ERROR:\n${compiledRes.error}\n\nFix ONLY the syntax error (no math.*, no //, no %, no :, no floor/round/int/min/max, quoted axis="x"|"y"|"z" in deform) and return the complete fixed script:\n${script}`,
                refImg ? [refImg] : [],
                {
                  thinkingBudget: 384,
                  maxOutputTokens: 8192,
                  timeoutMs: 65_000,
                  preferredModel: aiRes.modelUsed,
                  requireScultaCode: true,
                  onStatus: (m) => emit({ type: 'status', message: m }),
                },
              );
              if (rep.text) {
                script = sanitizeScultaPipeCode(rep.text).trim();
                if (!/^\s*units\s*\(/im.test(script)) script = `units("mm")\n${script}`;
                compiledRes = await compileStageScript(script, title, true);
              }
            }

            if (!compiledRes.ok || !compiledRes.compiled) {
              return { ok: false as const, error: compiledRes.error || 'Polished 1:1 script could not compile in Sculta.' };
            }

            const floatingAfter = detectFloatingParts(
              compiledRes.compiled.manifest.parts,
              compiledRes.compiled.manifest.contacts ?? [],
              floorH,
              allowSuspended,
            );
            return {
              ok: true as const,
              script,
              compiled: compiledRes.compiled,
              repairs,
              floatingAfter,
              modelUsed: aiRes.modelUsed,
            };
          };

          // Always start polish with user's configured primary model (do NOT lock to old fallback!)
          let best = await attemptPolish(undefined, null);
          if (!best.ok) {
            emit({ type: 'error', message: best.error });
            controller.close();
            return;
          }

          // Anti-no-op check: if the model echoed back an unchanged script or failed to fix floating parts/clashes, force one targeted second pass!
          const unchangedScript = best.script.replace(/\s+/g, '') === baseScript.replace(/\s+/g, '');
          const stillHasIssues =
            (initialFloating.length > 0 && best.floatingAfter.length >= initialFloating.length) ||
            (prevClashCount >= 4 && best.compiled.manifest.clashCount >= prevClashCount);

          if (unchangedScript || stillHasIssues) {
            emit({
              type: 'status',
              message: `Refining further (${best.floatingAfter.length} floating, ${best.compiled.manifest.clashCount} overlaps remaining)…`,
            });
            const remainingClashes = formatClashReport(
              best.compiled.lintFindings ?? [],
              best.compiled.manifest.contacts ?? [],
            );
            const directive = [
              unchangedScript
                ? 'Your previous output was identical to the input script! You MUST make real structural improvements.'
                : '',
              best.floatingAfter.length
                ? `STILL FLOATING (MUST ADD SOLID WALLS/PIERS FROM Z=${floorH} TO ROOF BOTTOM!):\n${best.floatingAfter.join('\n')}`
                : '',
              remainingClashes.length ? `STILL INTERSECTING (SEPARATE THESE EXACT PAIRS!):\n${remainingClashes.join('\n')}` : '',
            ]
              .filter(Boolean)
              .join('\n\n');

            const second = await attemptPolish(directive, null);
            if (second.ok) {
              const firstScore = best.floatingAfter.length * 10 + best.compiled.manifest.clashCount;
              const secondScore = second.floatingAfter.length * 10 + second.compiled.manifest.clashCount;
              const secondAddedMass =
                second.compiled.manifest.parts.length >= best.compiled.manifest.parts.length &&
                second.floatingAfter.length <= best.floatingAfter.length;
              if (secondScore < firstScore || (unchangedScript && secondAddedMass)) {
                best = second;
              }
            }
          }

          // Monotonic safety guard: never wipe out the model with a tiny degenerate script
          if (
            prevPartCount >= 4 &&
            best.compiled.manifest.parts.length < Math.max(2, Math.floor(prevPartCount * 0.5))
          ) {
            emit({
              type: 'error',
              message: `Polish produced too few parts (${best.compiled.manifest.parts.length} vs ${prevPartCount}); keeping current model.`,
            });
            controller.close();
            return;
          }

          console.info(
            `[Progressive Sculta Polish] ${best.modelUsed ?? 'ai'} "${title}" -> ${best.compiled.manifest.parts.length} parts, ${best.compiled.manifest.clashCount} clashes, ${best.floatingAfter.length} floating (was ${prevPartCount} parts, ${prevClashCount} clashes, ${initialFloating.length} floating), repairs=${best.repairs}`,
          );

          emit({
            type: 'compiled',
            stageId: 'polish',
            script: best.script,
            compiled: best.compiled,
            repairsUsed: best.repairs,
            warnings: best.floatingAfter.slice(0, 2),
            modelUsed: best.modelUsed ?? null,
          });
          controller.close();
          return;
        }

        // ----------------------------------------------------------- STAGE: DESIGN-CHECK
        if (body.stageKind === 'design-check') {
          const round = body.round ?? 1;
          const title = body.plan?.title || 'AI Sculpted Booth';
          const existingParts = body.existingParts ?? [];
          const floorH = body.plan?.floor?.heightMm ?? 100;
          const allowSuspended = body.plan?.overhead?.mode === 'hanging-rings';
          const floatingIssues = detectFloatingParts(
            existingParts,
            body.existingContacts ?? [],
            floorH,
            allowSuspended,
          );
          const clashLines = formatClashReport(
            body.existingLintFindings ?? [],
            body.existingContacts ?? [],
          );
          const clashCount = body.prevClashCount ?? clashLines.length;

          emit({ type: 'status', message: `Running Design Check #${round} (comparing 4-view CAD vs photo)…` });

          const refImg = parseDataImageUrl(body.referenceImageDataUrl);
          const checkImgs: InlineImage[] = [];
          if (refImg) checkImgs.push(refImg);
          if (body.currentPreviewPngBase64) {
            checkImgs.push({ mimeType: 'image/png', base64: body.currentPreviewPngBase64 });
          }

          const checkUserPrompt = [
            `DESIGN CHECK ROUND #${round} FOR: "${title}"`,
            body.plan
              ? `TARGET ENVELOPE: W=${body.plan.overallMm.W} mm, D=${body.plan.overallMm.D} mm, H=${body.plan.overallMm.H} mm (floor=${body.plan.floor.mode} ${body.plan.floor.heightMm}mm, overhead=${body.plan.overhead.mode}).`
              : '',
            body.prompt ? `USER BRIEF: ${body.prompt}` : '',
            body.failedStagesSummary?.length
              ? `STAGES THAT FAILED EARLIER (CHECK IF MISSING IN IMAGE 2!):\n- ${body.failedStagesSummary.join('\n- ')}`
              : '',
            `CURRENT COMPILED PARTS (${existingParts.length} parts):\n${formatExistingPartsTable(existingParts)}`,
            floatingIssues.length
              ? `DETERMINISTIC FLOATING / UNSUPPORTED PARTS (${floatingIssues.length}):\n${floatingIssues.join('\n')}`
              : 'GROUNDING CHECK: 0 floating parts.',
            clashLines.length
              ? `DETERMINISTIC CLASH REPORT (${clashCount} overlaps):\n${clashLines.join('\n')}`
              : `CLASH CHECK: ${clashCount} overlaps.`,
            'Compare IMAGE 1 (Reference Photo) against IMAGE 2 (4-view 3D CAD render). Score strictly 0..100 and output ONLY the strict JSON critique object.',
          ]
            .filter(Boolean)
            .join('\n\n');

          const aiRes = await callBoothAi(
            resolvedProvider!,
            DESIGN_CHECK_SYSTEM_PROMPT,
            checkUserPrompt,
            checkImgs,
            {
              thinkingBudget: 512,
              maxOutputTokens: 2048,
              timeoutMs: 75_000,
              jsonMode: true,
              onStatus: (m) => emit({ type: 'status', message: m }),
            },
          );

          const rawObj = extractJsonObject(aiRes.text ?? '');
          const check = rawObj
            ? normalizeDesignCheckResult(rawObj, {
                round,
                partCount: existingParts.length,
                clashCount,
                floatingCount: floatingIssues.length,
                modelUsed: aiRes.modelUsed,
              })
            : normalizeDesignCheckResult(
                {
                  score: floatingIssues.length > 0 || (body.failedStagesSummary?.length ?? 0) > 0 ? 58 : clashCount > 4 ? 72 : 85,
                  passed: floatingIssues.length === 0 && clashCount <= 4 && (body.failedStagesSummary?.length ?? 0) === 0,
                  verdict:
                    floatingIssues.length > 0
                      ? `${floatingIssues.length} floating part(s) and ${clashCount} overlap(s) need structural anchoring.`
                      : clashCount > 4
                        ? `${clashCount} part overlaps need clearance cleanup.`
                        : 'Geometry matches target proportions with clean contacts.',
                  matchedFeatures: existingParts.slice(0, 4).map((p) => p.name),
                  missingFeatures: body.failedStagesSummary ?? [],
                  geometryFixes: [...floatingIssues.slice(0, 4), ...clashLines.slice(0, 4)],
                  nextDevelopmentBrief: 'Rebuild any missing major features and separate all clashing pairs by 2..5 mm.',
                },
                {
                  round,
                  partCount: existingParts.length,
                  clashCount,
                  floatingCount: floatingIssues.length,
                  modelUsed: aiRes.modelUsed,
                },
              );

          console.info(
            `[Progressive Design Check #${round}] ${aiRes.modelUsed ?? 'ai'} "${title}" -> score=${check.score}/100 passed=${check.passed} (missing=${check.missingFeatures.length}, fixes=${check.geometryFixes.length}, floating=${floatingIssues.length}, clashes=${clashCount})`,
          );

          emit({ type: 'design-check', check });
          controller.close();
          return;
        }

        // ----------------------------------------------------------- STAGE: DEVELOP (Developing Loop Iteration)
        if (body.stageKind === 'develop') {
          const round = body.round ?? 1;
          const baseScript = (body.currentScript ?? '').trim();
          const title = body.plan?.title || 'AI Sculpted Booth';
          if (!baseScript) {
            emit({ type: 'error', message: 'No existing Sculta script to develop.' });
            controller.close();
            return;
          }

          const existingParts = body.existingParts ?? [];
          const prevPartCount = existingParts.length;
          const prevClashCount = body.prevClashCount ?? 0;
          const floorH = body.plan?.floor?.heightMm ?? 100;
          const allowSuspended = body.plan?.overhead?.mode === 'hanging-rings';
          const floatingIssues = detectFloatingParts(
            existingParts,
            body.existingContacts ?? [],
            floorH,
            allowSuspended,
          );
          const clashLines = formatClashReport(
            body.existingLintFindings ?? [],
            body.existingContacts ?? [],
          );
          const dc = body.designCheck;

          emit({
            type: 'status',
            message: `Developing Loop #${round}: building missing features & fixing geometry…`,
          });

          const refImg = parseDataImageUrl(body.referenceImageDataUrl);
          const devImgs: InlineImage[] = [];
          if (refImg) devImgs.push(refImg);
          if (body.currentPreviewPngBase64) {
            devImgs.push({ mimeType: 'image/png', base64: body.currentPreviewPngBase64 });
          }

          const devPrompt = [
            `DEVELOPING LOOP ITERATION #${round} FOR: "${title}"`,
            body.plan
              ? `TARGET ENVELOPE: W=${body.plan.overallMm.W} mm, D=${body.plan.overallMm.D} mm, H=${body.plan.overallMm.H} mm (floor Z=${floorH} mm, overhead=${body.plan.overhead.mode}).`
              : '',
            dc
              ? [
                  `DESIGN CHECK #${round} SCORE: ${dc.score}/100 — ${dc.verdict}`,
                  dc.matchedFeatures.length ? `KEEP THESE MATCHED FEATURES:\n- ${dc.matchedFeatures.join('\n- ')}` : '',
                  dc.missingFeatures.length ? `MUST ADD THESE MISSING FEATURES:\n- ${dc.missingFeatures.join('\n- ')}` : '',
                  dc.geometryFixes.length ? `MUST EXECUTE THESE GEOMETRY FIXES:\n- ${dc.geometryFixes.join('\n- ')}` : '',
                  dc.nextDevelopmentBrief ? `ENGINEERING BRIEF:\n${dc.nextDevelopmentBrief}` : '',
                ]
                  .filter(Boolean)
                  .join('\n\n')
              : '',
            floatingIssues.length ? `FLOATING PARTS TO GROUND IMMEDIATELY:\n${floatingIssues.join('\n')}` : '',
            clashLines.length ? `CLASHING PAIRS TO SEPARATE BY 2..5 mm:\n${clashLines.join('\n')}` : '',
            body.prompt ? `USER BRIEF / NOTES:\n${body.prompt}` : '',
            `CURRENT PART BOUNDS:\n${formatExistingPartsTable(existingParts)}`,
            `CURRENT SCULTA-PIPE v0.4.6 SCRIPT TO UPGRADE (return the COMPLETE upgraded script with all matched parts preserved + all missing features built + clashes resolved):\n${baseScript}`,
          ]
            .filter(Boolean)
            .join('\n\n');

          const aiRes = await callBoothAi(
            resolvedProvider!,
            DEVELOPING_LOOP_SYSTEM_PROMPT,
            devPrompt,
            devImgs,
            {
              thinkingBudget: 512,
              maxOutputTokens: 8192,
              timeoutMs: 105_000,
              requireScultaCode: true,
              onStatus: (m) => emit({ type: 'status', message: m }),
            },
          );

          let script = sanitizeScultaPipeCode(aiRes.text ?? '').trim();
          if (!/^\s*units\s*\(/im.test(script)) script = `units("mm")\n${script}`;

          emit({ type: 'status', message: `Compiling Developing Loop #${round} in Sculta…` });
          let compiledRes = await compileStageScript(script, title, true);
          let repairs = 0;

          for (let attempt = 1; attempt <= 2 && !compiledRes.ok; attempt++) {
            repairs++;
            const errStr = compiledRes.error ?? 'Compile failed';
            const specificHint = /WT=false|invalid solid|self-intersecting/i.test(errStr)
              ? 'WATERTIGHTNESS FIX: Build arched/curved LED strips as ONE continuous `tube(pts, r=18)` — NEVER `tube(...) | add(cyl(...))`!'
              : /expected 'range|arithmetic: expected number/i.test(errStr)
                ? 'SYNTAX FIX: NEVER use `+` on 3D solids (`a + b` crashes — use `a | add(b)`!). For curved canopy ribs use `sweep(prof2d, bezier(path3d))` or clean numeric `extrude2d` polygons!'
                : 'Fix only the syntax/geometry error while keeping all booth parts.';
            emit({ type: 'status', message: `Auto-repairing Developing Loop #${round} (${attempt}/2)…` });
            const rep = await callBoothAi(
              resolvedProvider!,
              DEVELOPING_LOOP_SYSTEM_PROMPT,
              `SCULTA ERROR:\n${errStr}\n\n${specificHint}\n\nSCRIPT TO FIX:\n${script}`,
              refImg ? [refImg] : [],
              {
                thinkingBudget: 384,
                maxOutputTokens: 8192,
                timeoutMs: 85_000,
                preferredModel: aiRes.modelUsed,
                requireScultaCode: true,
                onStatus: (m) => emit({ type: 'status', message: m }),
              },
            );
            if (rep.text) {
              script = sanitizeScultaPipeCode(rep.text).trim();
              if (!/^\s*units\s*\(/im.test(script)) script = `units("mm")\n${script}`;
              compiledRes = await compileStageScript(script, title, true);
            } else {
              break;
            }
          }

          if (!compiledRes.ok || !compiledRes.compiled) {
            emit({
              type: 'error',
              message: compiledRes.error || `Developing Loop #${round} could not compile in Sculta.`,
            });
            controller.close();
            return;
          }

          // Monotonic safety guard: never wipe out a populated booth with a degenerate stub
          if (
            prevPartCount >= 4 &&
            compiledRes.compiled.manifest.parts.length < Math.max(2, Math.floor(prevPartCount * 0.55))
          ) {
            emit({
              type: 'error',
              message: `Developing Loop #${round} dropped too many parts (${compiledRes.compiled.manifest.parts.length} vs ${prevPartCount}); keeping current build.`,
            });
            controller.close();
            return;
          }

          const floatingAfter = detectFloatingParts(
            compiledRes.compiled.manifest.parts,
            compiledRes.compiled.manifest.contacts ?? [],
            floorH,
            allowSuspended,
          );

          console.info(
            `[Progressive Develop #${round}] ${aiRes.modelUsed ?? 'ai'} "${title}" -> ${compiledRes.compiled.manifest.parts.length} parts (was ${prevPartCount}), ${compiledRes.compiled.manifest.clashCount} clashes (was ${prevClashCount}), ${floatingAfter.length} floating, repairs=${repairs}`,
          );

          emit({
            type: 'compiled',
            stageId: `develop_${round}`,
            script,
            compiled: compiledRes.compiled,
            repairsUsed: repairs,
            warnings: floatingAfter.slice(0, 2),
            modelUsed: aiRes.modelUsed ?? null,
          });
          controller.close();
          return;
        }

        // ----------------------------------------------------------- STAGE: FINALIZE
        if (body.stageKind === 'finalize') {
          const script = (body.currentScript ?? '').trim();
          const title = body.plan?.title || 'AI Sculpted Booth';
          if (!script) {
            emit({ type: 'error', message: 'No Sculta script available to finalize.' });
            controller.close();
            return;
          }
          emit({ type: 'status', message: 'Generating final watertight STEP AP214 & 3-view SVG blueprint…' });
          const fin = await compileStageScript(script, title, true);
          if (!fin.ok || !fin.compiled) {
            emit({ type: 'error', message: fin.error || 'Final Sculta STEP/SVG export failed.' });
            controller.close();
            return;
          }
          emit({
            type: 'compiled',
            stageId: 'finalize',
            script,
            compiled: fin.compiled,
            repairsUsed: 0,
            warnings: [],
            modelUsed: body.preferredModel ?? null,
          });
          controller.close();
          return;
        }

        // ----------------------------------------------------------- STAGE: BUILD-STAGE
        if (!body.plan || !body.stageInstruction) {
          emit({ type: 'error', message: 'Missing build plan or stage instruction.' });
          controller.close();
          return;
        }

        const plan = normalizeProgressiveBuildPlan(body.plan);
        const stageId = body.stageId || 'stage';
        const shortLabel = body.stageShortLabel || stageId;
        const stageTitle = body.stageTitle || shortLabel;
        const isFirst = Boolean(body.isFirstBuildStage || !body.currentScript?.trim());
        const isFinal = Boolean(body.isFinalStage);
        const baseScript = body.currentScript ?? '';
        const existingParts = body.existingParts ?? [];
        const existingNameSet = new Set(existingParts.map((p) => p.name));
        const prevClashCount = body.prevClashCount ?? 0;

        emit({ type: 'status', message: `Sculpting ${shortLabel} with Vision AI…` });

        const refImg = parseDataImageUrl(body.referenceImageDataUrl);
        const images: InlineImage[] = [];
        if (refImg) images.push(refImg);
        if (!isFirst && body.currentPreviewPngBase64) {
          images.push({ mimeType: 'image/png', base64: body.currentPreviewPngBase64 });
        }

        const stageUserPrompt = [
          refImg
            ? images.length === 2
              ? 'IMAGE 1 is the target reference photo. IMAGE 2 is the live 4-view 3D render of the stages built SO FAR. Match IMAGE 1 faithfully while attaching cleanly to what is already built in IMAGE 2.'
              : 'IMAGE 1 is the target reference photo. Build this first stage accurately to match IMAGE 1.'
            : '',
          `PROJECT: "${plan.title}" | PLANNED ENVELOPE: W=${plan.overallMm.W} mm, D=${plan.overallMm.D} mm, H=${plan.overallMm.H} mm (X:[-${Math.round(plan.overallMm.W / 2)}..+${Math.round(plan.overallMm.W / 2)}], Y:[-${Math.round(plan.overallMm.D / 2)}..+${Math.round(plan.overallMm.D / 2)}] where -Y=FRONT, Z:[0..${plan.overallMm.H}]).`,
          body.prompt ? `USER NOTES: ${body.prompt}` : '',
          `EXISTING PARTS BUILT SO FAR:\n${formatExistingPartsTable(existingParts)}`,
          baseScript.trim()
            ? `EXISTING SCULTA SCRIPT SO FAR (DO NOT repeat these lines; output ONLY the NEW lines to append for THIS stage!):\n${baseScript.trim()}`
            : 'THIS IS STAGE 1: Start with `# @assembly ...`, `units("mm")`, `W`, `D`, `H` parameter lines, then build THIS stage.',
          `CURRENT STAGE TO BUILD NOW — ${stageTitle}:\n${body.stageInstruction}`,
        ]
          .filter(Boolean)
          .join('\n\n');

        const aiRes = await callBoothAi(
          resolvedProvider!,
          PROGRESSIVE_STAGE_SYSTEM_PROMPT,
          stageUserPrompt,
          images,
          {
            thinkingBudget: 640,
            maxOutputTokens: 8192,
            timeoutMs: 90_000,
            // Do NOT lock stages to a previous fallback model; try user's primary model first unless explicitly requested
            preferredModel: body.preferredModel,
            requireScultaCode: true,
            onStatus: (m) => emit({ type: 'status', message: m }),
          },
        );

        if (!aiRes.text) {
          emit({ type: 'error', message: aiRes.error || `AI failed to generate Sculta code for ${shortLabel}.` });
          controller.close();
          return;
        }

        let snippet = sanitizeAppendedSnippet(aiRes.text, plan, isFirst);
        let fullScript = mergeScripts(baseScript, snippet, stageTitle, isFirst);
        let repairsUsed = 0;

        emit({ type: 'status', message: `Compiling ${shortLabel} in Sculta v0.4.6…` });
        let compileRes = await compileStageScript(fullScript, plan.title, isFinal);

        // ---- Repair Pass 1 (up to 2 attempts): Syntax / Eval / Organic Watertight Error ----
        for (let syntaxAttempt = 1; syntaxAttempt <= 2 && !compileRes.ok; syntaxAttempt++) {
          repairsUsed++;
          const errStr = compileRes.error ?? 'Evaluation failed.';
          const isWatertightErr = /WT=false|invalid solid|self-intersecting/i.test(errStr);
          const isListOrArithErr = /expected 'range|arithmetic: expected number/i.test(errStr);
          emit({
            type: 'status',
            message: isWatertightErr
              ? `Fixing watertight mesh on ${shortLabel}…`
              : syntaxAttempt === 1
                ? `Auto-repairing Sculta syntax on ${shortLabel}…`
                : `Retrying clean organic geometry on ${shortLabel}…`,
          });
          const specificHint = isWatertightErr
            ? 'WATERTIGHTNESS FIX REQUIRED: Do NOT boolean `| add(...)` a curved `tube()` onto vertical cylinders/boxes (causes WT=BAD seams!). Build curved/arched LED strips as ONE single continuous `tube(pts, r=18)` without `| add(...)`!'
            : isListOrArithErr
              ? 'SYNTAX FIX REQUIRED: NEVER use `+` on 3D solids (`a + b` crashes — always use `a | add(b)`!). List comprehensions ONLY allow `[expr for i in range(N)]`. For sweeping curved canopy ribs, prefer `sweep(prof2d, bezier(path3d, segs=24))`!'
              : 'REMEMBER: NEVER use `math.`, `//`, `%`, `:`, `floor`, `round`, `int`, `min`, `max`, `len`, `**`, or `bezier(...) | mat(...)`!';
          const repairPrompt = [
            `SCULTA COMPILER ERROR ON STAGE "${stageTitle}":\n${errStr}`,
            specificHint,
            `EXISTING PARTS:\n${formatExistingPartsTable(existingParts)}`,
            `FAILING STAGE SNIPPET (fix ONLY this stage snippet — output ONLY the fixed snippet lines to append):\n${snippet}`,
          ].join('\n\n');
          const rep = await callBoothAi(
            resolvedProvider!,
            PROGRESSIVE_STAGE_SYSTEM_PROMPT,
            repairPrompt,
            refImg ? [refImg] : [],
            {
              thinkingBudget: 384,
              maxOutputTokens: 3500,
              timeoutMs: 60_000,
              preferredModel: aiRes.modelUsed ?? body.preferredModel,
              requireScultaCode: true,
            },
          );
          if (rep.text) {
            snippet = sanitizeAppendedSnippet(rep.text, plan, isFirst);
            fullScript = mergeScripts(baseScript, snippet, stageTitle, isFirst);
            emit({ type: 'status', message: `Recompiling ${shortLabel}…` });
            compileRes = await compileStageScript(fullScript, plan.title, isFinal);
          } else {
            break;
          }
        }

        if (!compileRes.ok || !compileRes.compiled) {
          emit({
            type: 'error',
            message: `${shortLabel} could not compile in Sculta: ${compileRes.error || 'unknown error'}`,
          });
          controller.close();
          return;
        }

        let bestCompiled = compileRes.compiled;
        let bestScript = fullScript;

        // ---- Repair Pass 2: Alignment / Out-of-Bounds / Floating / New Clashes Check ----
        const oobIssues = detectOutOfBoundsParts(bestCompiled.manifest.parts, plan.overallMm, existingNameSet);
        const floatingIssues = detectFloatingParts(
          bestCompiled.manifest.parts,
          bestCompiled.manifest.contacts ?? [],
          plan.floor.heightMm,
          plan.overhead.mode === 'hanging-rings',
        ).filter((msg) => !existingParts.some((ep) => msg.includes(`"${ep.name}"`)));
        const newClashes = Math.max(0, bestCompiled.manifest.clashCount - prevClashCount);

        if (oobIssues.length > 0 || floatingIssues.length > 0 || newClashes > 0) {
          repairsUsed++;
          emit({
            type: 'status',
            message:
              oobIssues.length > 0
                ? `Re-anchoring stray part on ${shortLabel}…`
                : floatingIssues.length > 0
                  ? `Grounding floating part on ${shortLabel}…`
                  : `Fixing ${newClashes} overlap(s) on ${shortLabel}…`,
          });

          const clashLines = formatClashReport(
            bestCompiled.lintFindings ?? [],
            bestCompiled.manifest.contacts ?? [],
          );

          const fixPrompt = [
            `GEOMETRY ALIGNMENT CHECK FOR STAGE "${stageTitle}" FAILED:`,
            ...(oobIssues.length ? ['OUT-OF-BOUNDS FLOATING PARTS:', ...oobIssues] : []),
            ...(floatingIssues.length ? ['FLOATING / UNSUPPORTED PARTS (ANCHOR TO FLOOR OR WALL!):', ...floatingIssues] : []),
            ...(clashLines.length ? ['CLASH / OVERLAP FINDINGS:', ...clashLines] : []),
            `CURRENT COMPILED PART BOUNDS:\n${formatExistingPartsTable(bestCompiled.manifest.parts)}`,
            `STAGE SNIPPET TO FIX (adjust move()/align()/rot()/dimensions so every new part is physically supported, inside envelope, and clash-free; output ONLY the fixed snippet lines for THIS stage):\n${snippet}`,
          ].join('\n\n');

          const fixImgs: InlineImage[] = [];
          if (refImg) fixImgs.push(refImg);
          if (bestCompiled.previewPngBase64) {
            fixImgs.push({ mimeType: 'image/png', base64: bestCompiled.previewPngBase64 });
          }

          const fixed = await callBoothAi(
            resolvedProvider!,
            PROGRESSIVE_STAGE_SYSTEM_PROMPT,
            fixPrompt,
            fixImgs,
            {
              thinkingBudget: 384,
              maxOutputTokens: 3500,
              timeoutMs: 60_000,
              preferredModel: aiRes.modelUsed,
              requireScultaCode: true,
              onStatus: (m) => emit({ type: 'status', message: m }),
            },
          );

          if (fixed.text) {
            const fixedSnippet = sanitizeAppendedSnippet(fixed.text, plan, isFirst);
            const fixedFull = mergeScripts(baseScript, fixedSnippet, stageTitle, isFirst);
            emit({ type: 'status', message: `Verifying polished ${shortLabel}…` });
            const fixedCompile = await compileStageScript(fixedFull, plan.title, isFinal);
            if (fixedCompile.ok && fixedCompile.compiled) {
              const fixedOob = detectOutOfBoundsParts(
                fixedCompile.compiled.manifest.parts,
                plan.overallMm,
                existingNameSet,
              );
              const fixedFloat = detectFloatingParts(
                fixedCompile.compiled.manifest.parts,
                fixedCompile.compiled.manifest.contacts ?? [],
                plan.floor.heightMm,
                plan.overhead.mode === 'hanging-rings',
              ).filter((msg) => !existingParts.some((ep) => msg.includes(`"${ep.name}"`)));
              const beforeScore = oobIssues.length * 10 + floatingIssues.length * 5 + bestCompiled.manifest.clashCount;
              const afterScore = fixedOob.length * 10 + fixedFloat.length * 5 + fixedCompile.compiled.manifest.clashCount;
              if (afterScore < beforeScore) {
                bestCompiled = fixedCompile.compiled;
                bestScript = fixedFull;
              }
            }
          }
        }

        const warnings: string[] = [];
        const finalOob = detectOutOfBoundsParts(bestCompiled.manifest.parts, plan.overallMm, existingNameSet);
        if (finalOob.length > 0) warnings.push(finalOob[0]!);

        console.info(
          `[Progressive Sculta Stage] ${stageId} (${shortLabel}) -> ${bestCompiled.manifest.parts.length} parts, ${bestCompiled.manifest.clashCount} clashes, repairs=${repairsUsed}`,
        );

        emit({
          type: 'compiled',
          stageId,
          script: bestScript,
          compiled: bestCompiled,
          repairsUsed,
          warnings,
          modelUsed: aiRes.modelUsed ?? body.preferredModel ?? null,
        });
        controller.close();
      } catch (err) {
        emit({
          type: 'error',
          message: err instanceof Error ? err.message : 'Progressive booth stage failed.',
        });
        controller.close();
      }
    },
  });

  return new Response(stream, {
    status: 200,
    headers: {
      'Content-Type': 'application/x-ndjson; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      'X-Accel-Buffering': 'no',
    },
  });
}
