import { describe, expect, it } from 'vitest';
import {
  appendBoothEditEntry,
  countRemainingBoothStages,
  readBoothProcessFromNode,
  type PersistedBoothProcess,
} from './booth-process-state';

function makeSampleBoothNode(opts: {
  id: string;
  title: string;
  status: 'completed' | 'paused';
  refImg: string;
  cadPng: string;
}): Record<string, unknown> {
  const proc: PersistedBoothProcess = {
    version: 1,
    boothGroupId: `group_${opts.id}`,
    title: opts.title,
    status: opts.status,
    modelUsed: 'gemini-4-neon',
    referenceImageDataUrl: opts.refImg,
    referenceImageTitle: `${opts.id}.jpg`,
    previewPngDataUrl: opts.cadPng,
    stages: [
      { id: 'slab', shortLabel: 'Slab', title: 'Organic Plinth', status: 'done', partCount: 1, clashCount: 0, detail: '1 parts · 0 clash' },
      { id: 'wall_1', shortLabel: 'Wall 1', title: 'Left Pier', status: 'done', partCount: 4, clashCount: 0, detail: '4 parts · 0 clash' },
      {
        id: 'overhead',
        shortLabel: 'Overhead',
        title: 'Organic Canopy',
        status: opts.status === 'completed' ? 'done' : 'failed',
        detail: opts.status === 'completed' ? '8 parts · 0 clash' : 'Paused (API limit / cap)',
      },
    ],
    stagesCompleted: opts.status === 'completed' ? 3 : 2,
    totalStages: 3,
    warnings: [],
    resumeState:
      opts.status === 'paused'
        ? {
            plan: {
              title: opts.title,
              overallMm: { W: 6600, D: 5400, H: 4200 },
              floor: { mode: 'raised-organic-plinth', heightMm: 120, description: 'Organic plinth' },
              walls: [{ id: 'w1', title: 'Left Pier', locationHint: 'left', description: 'Lofted pier' }],
              overhead: { mode: 'solid-organic-roof', title: 'Canopy', description: 'Canopy with oculus' },
              wallDetails: [],
              items: [],
            },
            stages: [
              { id: 'slab', shortLabel: 'Slab', title: 'Organic Plinth', category: 'slab', instruction: 'Build slab' },
              { id: 'wall_1', shortLabel: 'Wall 1', title: 'Left Pier', category: 'wall', instruction: 'Build pier' },
              { id: 'overhead', shortLabel: 'Overhead', title: 'Organic Canopy', category: 'overhead', instruction: 'Build roof' },
            ],
            nextStageIndex: 2,
            failedStagesSummary: [],
            usedModels: ['gemini-4-neon'],
            hasFinalStepSvg: false,
            anchor: {
              mode: 'picked-point',
              label: 'Pinned (12.0, 8.0)',
              ceilingHeightMm: 4200,
              availableFloorMm: [20000, 15000],
              centerM: [12, 8],
              existingWallCount: 4,
              hasSlab: true,
            },
          }
        : null,
    editHistory: [
      {
        id: 'ev_init',
        at: '2026-12-22T09:00:00.000Z',
        kind: 'build',
        summary: `Initial AI build of ${opts.title}`,
        partCount: opts.status === 'completed' ? 8 : 4,
        clashCount: 0,
      },
    ],
    createdAt: '2026-12-22T09:00:00.000Z',
    updatedAt: '2026-12-22T09:05:00.000Z',
  };

  return {
    id: opts.id,
    type: 'item',
    name: opts.title,
    metadata: {
      source: 'sculta-parametric',
      kind: 'booth',
      subtype: 'free-sculta-booth',
      boothGroupId: proc.boothGroupId,
      boothTitle: opts.title,
      boothProcess: proc,
      scultaAssembly: {
        engineVersion: 'sculta-0.4.6',
        sourceScript: 'floor_slab = box(6000, 5000, 120)',
        params: {},
        paramSchema: [],
        referenceImageDataUrl: opts.refImg,
        previewPngDataUrl: opts.cadPng,
        manifest: {
          assemblyId: opts.id,
          name: opts.title,
          overallMm: [6000, 5000, 3400],
          clashCount: 0,
          verified: true,
          parts: [],
        },
      },
    },
  };
}

describe('booth-process-state (per-booth isolated process, side-by-side & edit log)', () => {
  it('keeps independent processed stages, side-by-side images, and edit logs across multiple built booths in the same scene', () => {
    const boothA = makeSampleBoothNode({
      id: 'booth_modon',
      title: 'MODON Organic Pavilion',
      status: 'completed',
      refImg: 'data:image/jpeg;base64,MODON_REF',
      cadPng: 'data:image/png;base64,MODON_CAD',
    });
    const boothB = makeSampleBoothNode({
      id: 'booth_fts',
      title: 'FTS Expo Stand 1015',
      status: 'paused',
      refImg: 'data:image/jpeg;base64,FTS_REF',
      cadPng: 'data:image/png;base64,FTS_CAD',
    });

    // Apply manual geometry stretch + point drag edit onto Booth A only
    const procA0 = readBoothProcessFromNode(boothA)!;
    const procA1 = appendBoothEditEntry(
      procA0,
      {
        kind: 'geometry-edit',
        summary: 'Applied 2 geometry edits (Stretched booth 115% W)',
        details: ['Stretched booth (115% W · 100% D · 100% H)', 'Adjusted point #3 on _arch_curve (bezier)'],
        partCount: 8,
        clashCount: 0,
      },
      { previewPngDataUrl: 'data:image/png;base64,MODON_CAD_V2' },
    );
    (boothA.metadata as Record<string, unknown>).boothProcess = procA1;

    // Re-selecting Booth A after building Booth B restores Booth A's exact side-by-side & edits
    const readA = readBoothProcessFromNode(boothA)!;
    const readB = readBoothProcessFromNode(boothB)!;

    expect(readA.title).toBe('MODON Organic Pavilion');
    expect(readA.status).toBe('completed');
    expect(readA.referenceImageDataUrl).toBe('data:image/jpeg;base64,MODON_REF');
    expect(readA.previewPngDataUrl).toBe('data:image/png;base64,MODON_CAD_V2');
    expect(readA.editHistory).toHaveLength(2);
    expect(readA.editHistory[1]!.kind).toBe('geometry-edit');
    expect(readA.editHistory[1]!.details).toContain('Adjusted point #3 on _arch_curve (bezier)');
    expect(countRemainingBoothStages(readA)).toBe(0);

    // Booth B remains completely isolated with its paused resume state & own reference photo
    expect(readB.title).toBe('FTS Expo Stand 1015');
    expect(readB.status).toBe('paused');
    expect(readB.referenceImageDataUrl).toBe('data:image/jpeg;base64,FTS_REF');
    expect(readB.previewPngDataUrl).toBe('data:image/png;base64,FTS_CAD');
    expect(readB.editHistory).toHaveLength(1);
    expect(countRemainingBoothStages(readB)).toBe(1);
    expect(readB.resumeState?.nextStageIndex).toBe(2);
  });

  it('synthesizes side-by-side and initial build log gracefully for legacy AI booths without boothProcess', () => {
    const legacyNode = {
      id: 'legacy_1',
      type: 'item',
      name: 'Legacy Pavilion',
      metadata: {
        kind: 'booth',
        subtype: 'free-sculta-booth',
        scultaAssembly: {
          engineVersion: 'sculta-0.4.6',
          sourceScript: 'slab = box(5000, 4000, 100)',
          params: {},
          paramSchema: [],
          aiSynthesized: true,
          aiNote: 'Progressive Free Sculta CAD by gemini-2.5-pro',
          referenceImageDataUrl: 'data:image/jpeg;base64,LEGACY_REF',
          previewPngDataUrl: 'data:image/png;base64,LEGACY_CAD',
          manifest: {
            assemblyId: 'legacy_1',
            name: 'Legacy Pavilion',
            overallMm: [5000, 4000, 3200],
            clashCount: 0,
            verified: true,
            parts: [{ partTag: 'P01', name: 'slab', materialCode: 'MDF', qty: 1, cutMm: [5000, 4000, 100], bboxMinMm: [-2500, -2000, 0], bboxMaxMm: [2500, 2000, 100], cncOps: [] }],
          },
        },
      },
    };
    const proc = readBoothProcessFromNode(legacyNode);
    expect(proc).not.toBeNull();
    expect(proc!.referenceImageDataUrl).toBe('data:image/jpeg;base64,LEGACY_REF');
    expect(proc!.previewPngDataUrl).toBe('data:image/png;base64,LEGACY_CAD');
    expect(proc!.editHistory).toHaveLength(1);
    expect(proc!.stages).toHaveLength(1);
  });
});
