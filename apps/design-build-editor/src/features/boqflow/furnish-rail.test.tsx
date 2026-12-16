import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { Composer } from '../conversation/Composer';
import { ExportRail } from '../project-export/ExportRail';
import { FurnishRail } from './FurnishRail';

vi.mock('../conversation/attachment-repository', () => ({ attachmentRepository: {} }));
vi.mock('@/features/project-export/brand-catalogue', () => ({ loadCatalogueBrands: async () => [] }));
vi.mock('@/features/render/RenderStudio.module.css', () => ({ default: {} }));
vi.mock('@/features/window-pilot/install-pilot-windows', () => ({ isPilotCommercialExcluded: () => false }));

it('puts Furnish beside Render before review and Export', () => {
  const bar = renderToStaticMarkup(
    <Composer compact onSend={vi.fn()} onQuickRender={vi.fn()} onFurnish={vi.fn()} onOpenExport={vi.fn()} furnitureReview={<button>Check</button>} />,
  );
  expect(bar).toMatch(/>Render<.*>Furnish<.*>Check<.*>Export</);
});

it('only offers downloads in the export panel', () => {
  const html = renderToStaticMarkup(<ExportRail visible onExport={vi.fn()} />);
  expect(html).toContain('Download everything (ZIP)');
  expect(html).toContain('BOQ summary');
  expect(html).toContain('Renders');
  expect(html).not.toMatch(/Value Engineer|BOQ Flow|Project Details|Auto detect|Edit BOQ/);
});

it('offers Auto Detect before manual matching, with no export controls', () => {
  const html = renderToStaticMarkup(
    <FurnishRail onClose={vi.fn()} currency="OMR" boqFlow={{ active: 'mid', busy: false, results: {} }}
      boqFlowTotals={{}} onBoqFlowMatchBudgets={vi.fn()} onBoqFlowValueEngineer={vi.fn()} onBoqFlowSelect={vi.fn()} />,
  );
  expect(html).toMatch(/Auto detect brand and model.*1-Click Value Engineer.*Match the three budgets/);
  expect(html).not.toMatch(/Download everything|Export suite/);
});
