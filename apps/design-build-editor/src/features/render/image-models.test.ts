import { expect, it, vi } from 'vitest';
import { discoverImageModels, imageEditingModels, modelProfile, outputSizeFor, qualityLabel } from './image-models';
import { sceneLockFailure } from './geometry-fidelity';
import { buildGeometryLockPrompt } from './render-presets';

it('discovers scene-editing models and prefers the latest full-quality one', () => {
  const list = [
    'gemini-3.1-flash-lite-image',
    'gemini-3.1-flash-image',
    'gemini-3-pro-image-preview',
    'gemini-3.5-flash',
    'nano-banana-test',
  ];
  const models = imageEditingModels(
    list.map((id) => ({
      name: 'models/' + id,
      supportedGenerationMethods: id.startsWith('nano') ? ['predict'] : ['generateContent'],
    })),
  );
  expect(models.map((m) => m.id)).toEqual([
    'gemini-3.1-flash-image',
    'gemini-3-pro-image-preview',
    'gemini-3.1-flash-lite-image',
  ]);
});

it('offers Banana 3 and 2.1 as well as future editors, without treating text-only models as editors', () => {
  const listed = ['gemini-3.1-flash-lite-image', 'gemini-nano-banana-2.1', 'gemini-nano-banana-3',
    'gemini-3.1-flash-image', 'gemini-4-pro', 'gemini-4-flash-image-preview'].map(name => ({
    name: 'models/' + name, supportedGenerationMethods: ['generateContent'],
  }));
  const available = imageEditingModels([...listed, {
    name: 'models/new-editor', supportedGenerationMethods: ['generateContent'],
    supportedInputModalities: ['IMAGE', 'TEXT'], supportedOutputModalities: ['IMAGE'],
  }, {
    name: 'models/gemini-4-pro-image', supportedGenerationMethods: ['generateContent'], supportedOutputModalities: ['TEXT'],
  }]);
  expect(available[0].id).toBe('gemini-nano-banana-3');
  expect(available.map(qualityLabel)).toEqual(expect.arrayContaining([
    'Nano Banana 3', 'Nano Banana 2.1', 'Nano Banana 2', 'Nano Banana 2 Lite', 'gemini-4-flash-image-preview', 'new-editor',
  ]));
  expect(available).toHaveLength(6);
  expect(outputSizeFor('gemini-3.1-flash-lite-image', '4K')).toBe('1K');
  expect(outputSizeFor('gemini-nano-banana-2.1', '4K')).toBe('4K');
  expect(modelProfile('gemini-nano-banana-3').prices?.['2K']).toBe(0.0504);
  expect(modelProfile('new-editor').prices).toBeUndefined();
  expect(outputSizeFor('new-editor')).toBeUndefined();
});

it('keeps realistic finish instructions on retry and confines the ceiling to covered captures', () => {
  const opts = {
    viewKind: 'interior', sceneLocked: true, style: 'daylight', ceilingInView: true,
    withPlan: false, withEdgeGuide: true, strict: true, furnish: false,
    architectural: { slabFinishes: [{
      label: 'Carpet', description: 'low-pile merino', colourHex: '#888888', slabId: 'slab',
    }] },
  } as const;
  const prompt = buildGeometryLockPrompt(opts);
  const furniture = { standIns: 1, plain: [{ kind: 'desk', count: 1 }], products: [] };
  const office = buildGeometryLockPrompt({ ...opts, furniture });
  expect(office).toContain('workstation privacy screens');
  expect(office).toContain('acoustic felt');
  expect(buildGeometryLockPrompt({ ...opts, style: 'clay', furniture })).not.toContain('acoustic felt');
  expect(prompt).not.toContain('workstation privacy screens');
  expect(prompt).toContain('low-pile merino');
  expect(prompt).toContain('acoustic plaster');
  expect(prompt).toContain('contact shadows');
  expect(prompt).toContain('Keep material texture visible');
  expect(prompt).not.toContain('open above the walls');
  const open = buildGeometryLockPrompt({ ...opts, ceilingInView: false });
  expect(open).not.toContain('acoustic plaster');
  expect(open).toContain('open above the walls');
  expect(buildGeometryLockPrompt({ ...opts, style: 'clay' })).not.toMatch(/acoustic plaster|low-pile|wood pores/);
});

it('follows pagination and fails when this provider rejects discovery', async () => {
  const fetchMock = vi
    .spyOn(globalThis, 'fetch')
    .mockResolvedValueOnce(Response.json({ models: [], nextPageToken: 'page 2' }))
    .mockResolvedValueOnce(
      Response.json({
        models: [
          {
            name: 'models/gemini-3.1-flash-image',
            displayName: 'Banana',
            supportedGenerationMethods: ['generateContent'],
          },
        ],
      }),
    )
    .mockResolvedValueOnce(new Response(null, { status: 403 }));
  try {
    const base = 'https://example.test';
    expect(await discoverImageModels(base, 'test-key', new AbortController().signal)).toEqual([
      { id: 'gemini-3.1-flash-image', label: 'Banana' },
    ]);
    expect(String(fetchMock.mock.calls[1][0])).toContain('pageToken=page+2');
    await expect(discoverImageModels(base, 'test-key', new AbortController().signal)).rejects.toThrow('403');
  } finally {
    fetchMock.mockRestore();
  }
});

it('catches local opening loss and framing drift even with a strong overall score', () => {
  const report = {
    score: 0.95,
    openingRecall: 0.92,
    added: 0.1,
    outside: 0,
    recallAligned: 0.96,
    precision: 0.8,
    shift: { dx: 0, dy: 0 },
    aspectMismatch: false,
    modelEdgePixels: 600,
    width: 384,
    height: 240,
  };
  expect(sceneLockFailure(report)).toBeNull();
  expect(sceneLockFailure({ ...report, openingRecall: 0.2 })).toContain('door or window');
  expect(sceneLockFailure({ ...report, shift: { dx: 6, dy: 0 } })).toContain('moved');
  expect(sceneLockFailure({ ...report, outside: 0.08 })).toContain('outside');
  expect(sceneLockFailure({ ...report, aspectMismatch: true })).toContain('aspect ratio');
});

it('keeps the scene lock even when the caller asks to furnish or add a ceiling', () => {
  const prompt = buildGeometryLockPrompt({
    sceneLocked: true,
    viewKind: 'interior',
    style: 'daylight',
    furnish: true,
    ceiling: true,
    withEdgeGuide: true,
    withDepthGuide: true,
    withPlan: false,
    looks: [4],
    furniture: { standIns: 1, products: [{ label: 'Corner desk', colour: 'oak', kinds: ['desk'], count: 1 }] },
    note: 'Add a window',
  });
  expect(prompt).toContain('Keep every furniture silhouette and handedness');
  expect(prompt).toContain('Image 3 shows depth');
  expect(prompt).toContain('Finish and lighting preference only.');
  expect(prompt).not.toMatch(/furnish each room|close the rooms|replace generic stand-in geometry/i);
});
