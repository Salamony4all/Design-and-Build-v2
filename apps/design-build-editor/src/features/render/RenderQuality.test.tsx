import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { RenderQuality } from './RenderQuality';
import { outputSizeFor } from './image-models';

const choices = ['gemini-nano-banana-3', 'gemini-3.1-flash-lite-image'].map(id => ({ id, label: id }));
const controls = { onChoose: vi.fn(), onRefresh: vi.fn(), onSize: vi.fn(), running: false };

it('shows a required quality dropdown without opening a settings sheet and only offers sizes for this selection', () => {
  const status = { ready: true, providerLabel: 'Office key', models: choices };
  const picker = (index: number) => renderToStaticMarkup(
    <RenderQuality {...controls} status={status} model={choices[index]} size={outputSizeFor(choices[index].id, '4K')} />,
  );
  const high = picker(0);
  expect(high).toMatch(/<select[^>]*required[^>]*Photoreal quality/);
  expect(high).toContain('Nano Banana 3 · $0.113');
  expect(high).toContain('Office key');
  expect(high).toContain('Nano Banana 2 Lite · $0.0336');
  expect(high).toContain('8K');
  expect(high).not.toContain('Nano Banana Pro');
  const lite = picker(1);
  expect(lite).not.toMatch(/(2K|4K|8K)/);
  expect(lite).toContain('1K');
});

it('clears stale choices while the selected key is being checked', () => {
  const html = renderToStaticMarkup(<RenderQuality {...controls} status={null} />);
  expect(html).toContain('Finding models');
  expect(html).not.toContain('Nano Banana');
  expect(html).toContain('disabled');
});
