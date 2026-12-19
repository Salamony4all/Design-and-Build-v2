import type { WorkspaceLibraryItem } from './workspace-library-catalog';

// Original design proxies from scripts/build-study-models.py. FF&E references are
// search aliases for the sample drawing schedule, not manufacturer part numbers.
const models: Pick<WorkspaceLibraryItem,
  'id' | 'name' | 'kind' | 'subtype' | 'dimensionsM' | 'seats' | 'summary' | 'tags'
>[] = [
  {
    id: 'workspace-bay', name: 'Compact office bay', kind: 'desk', subtype: 'workstation-bay-single',
    dimensionsM: [1.4, 1.12, 0.7], seats: 1,
    summary: 'A single station with an acoustic screen, power sockets and a mobile drawer pedestal. Combine back to back for a bench.',
    tags: ['FU-DE-02', 'office', 'desk', 'workstation', 'bench', 'pedestal'],
  },
  {
    id: 'library-study-table', name: 'Reading table · 8 seats', kind: 'table', subtype: 'study-table',
    dimensionsM: [4, 0.76, 1.2], seats: 8,
    summary: 'Two-sided reading table with two power modules, a central cable riser and tapered steel legs.',
    tags: ['FF-TB-04', 'reading', 'study', 'shared table'],
  },
  {
    id: 'library-reference-table', name: 'Reference table · 8 seats', kind: 'table', subtype: 'study-table',
    dimensionsM: [4, 0.76, 1.6], seats: 8,
    summary: 'Extra-deep shared table with room for periodicals, large reference volumes and laptops.',
    tags: ['FF-TB-06', 'reference', 'periodicals', 'study', 'shared table'],
  },
  {
    id: 'library-counter-3', name: 'Study counter · 3 seats', kind: 'desk', subtype: 'workstation-linear',
    dimensionsM: [3.2, 0.76, 0.65], seats: 3,
    summary: 'Single-sided study counter with a felt modesty panel and three power modules.',
    tags: ['FF-DE-07', 'linear', 'counter', 'study', 'eLibrary'],
  },
  {
    id: 'library-counter-4', name: 'Study counter · 4 seats', kind: 'desk', subtype: 'workstation-linear',
    dimensionsM: [4, 0.76, 0.65], seats: 4,
    summary: 'Single-sided study counter with a felt modesty panel and four power modules.',
    tags: ['FF-DE-08', 'linear', 'counter', 'study', 'eLibrary'],
  },
  {
    id: 'library-focus', name: 'Circular study carrel', kind: 'desk', subtype: 'study-carrel',
    dimensionsM: [2.1, 1.4, 1.84], seats: 1,
    summary: 'A wraparound acoustic screen with a curved writing surface, power module and overhead book ledge.',
    tags: ['FF-DE-02', 'focus', 'pod', 'curved', 'carrel', 'acoustic', 'study'],
  },
  {
    id: 'library-chair', name: 'Reading chair', kind: 'seat', subtype: 'visitor-chair',
    dimensionsM: [0.6, 0.82, 0.56], seats: 1,
    summary: 'Upholstered reading chair with a curved timber back, oak armrests and splayed metal legs.',
    tags: ['FU-CH-29', 'reading', 'study', 'chair', 'visitor'],
  },
  {
    id: 'library-stacks', name: 'Double-sided book stacks', kind: 'storage', subtype: 'shelving',
    dimensionsM: [4, 1.5, 0.8],
    summary: 'Four bays of mid-height book shelving with access from both sides.',
    tags: ['FF-LB-32', 'bookshelf', 'bookcase', 'stacks', 'shelving', 'storage'],
  },
  {
    id: 'archive-shelf', name: 'Archive shelving', kind: 'storage', subtype: 'shelving',
    dimensionsM: [2, 2.1, 0.4],
    summary: 'Five levels of labelled archive boxes in two bays. Place along a wall or pair back to back.',
    tags: ['FF-SH40-01', 'records', 'archive', 'shelving', 'storage'],
  },
];

export const additionalWorkspaces: WorkspaceLibraryItem[] = models.map(model => ({
  ...model,
  category: 'workstations',
  family: model.id.startsWith('library-') ? 'Library' : 'Office & archives',
  shortLabel: model.name,
  directGlbUrl: '/items/study/' + model.id + '.glb',
  directThumbUrl: '/items/study/' + model.id + '.jpg',
  tags: [...model.tags, model.id.startsWith('library-') ? 'library' : 'office'],
}));
