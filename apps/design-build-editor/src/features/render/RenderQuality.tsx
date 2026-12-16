import React from 'react';
import { modelProfile, outputSizeFor, qualityLabel, type ImageModel, type OutputSize } from './image-models';
import type { RenderStatus } from './render-client';
import styles from './RenderStudio.module.css';

function price(model: ImageModel, size?: OutputSize) {
  const resolution = outputSizeFor(model.id, size);
  const cost = resolution && modelProfile(model.id).prices?.[resolution];
  return cost === undefined ? null : '$' + cost;
}

/** Only show models returned by discovery for this provider. */
export function RenderQuality({ status, model, size, running, onChoose, onSize, onRefresh }: {
  status: RenderStatus | null;
  model?: ImageModel;
  size?: OutputSize;
  running: boolean;
  onChoose: (model: ImageModel) => void;
  onSize: (size: OutputSize) => void;
  onRefresh: () => void;
}) {
  const sizes = model ? modelProfile(model.id).sizes : [];
  const estimate = model && price(model, size);
  return (
    <div className={styles.quality}>
      <div className={styles.qualityRow}>
        <label className={styles.modelPicker}>
          Quality
          <select required aria-label="Photoreal quality" title={model?.id} value={model?.id ?? ''}
            disabled={running || !status?.ready}
            onChange={e => {
              const next = status?.models.find(m => m.id === e.target.value);
              if (next) onChoose(next);
            }}>
            {!model && <option value="" disabled>{!status ? 'Finding models…' : status.ready ? 'Select an available model' : 'No models available'}</option>}
            {status?.models.map(m => {
              const amount = price(m, size);
              const duplicate = status.models.some(other => other.id !== m.id && qualityLabel(other) === qualityLabel(m));
              return <option key={m.id} value={m.id} title={m.id}>
                {qualityLabel(m)}{amount ? ' · ' + amount : ''}{duplicate ? ' · ' + m.id : ''}
              </option>;
            })}
          </select>
        </label>
        <label className={styles.modelPicker}>
          Resolution
          <select aria-label="Output resolution" value={size ?? ''} disabled={running || sizes.length < 2}
            onChange={e => onSize(e.target.value as OutputSize)}>
            {!sizes.length && <option value="">Default</option>}
            {sizes.map(s => <option key={s} value={s}>{s}</option>)}
          </select>
        </label>
        <button type="button" className={styles.refreshModels} aria-label="Refresh image models"
          title="Refresh models for the active AI Studio key" disabled={running || !status} onClick={onRefresh}>↻</button>
      </div>
      {status?.providerLabel && (
        <div className={styles.costNote} aria-live="polite">
          <span title={status.providerLabel}>{status.providerLabel}</span>
          <span>{estimate ? 'Google output estimate per image' : 'Price unavailable'}</span>
        </div>
      )}
    </div>
  );
}
