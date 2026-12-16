// features/furniture/product-refs.ts
// Product colours are lookup keys for the review legend only. Never use them as materials.

export interface ProductColour {
  hex: string;
  name: string;
}

/** Cyclic identification keys, independent of physical finishes. */
export const PRODUCT_COLOURS: readonly ProductColour[] = [
  { hex: '#c0504d', name: 'red' },
  { hex: '#3f7fbf', name: 'blue' },
  { hex: '#e3b93b', name: 'yellow' },
  { hex: '#8e63b8', name: 'purple' },
  { hex: '#e07f35', name: 'orange' },
  { hex: '#36a39c', name: 'teal' },
  { hex: '#d36f9c', name: 'pink' },
  { hex: '#8a5a36', name: 'brown' },
];

export interface ProductFinish {
  role: string;
  code?: string;
  name: string;
  hex: string;
}

export interface ProductRef {
  id: string;
  /** Brand and model, or the start of the description. */
  label: string;
  description: string;
  /** A picture of the product: an inline image or an https link. */
  imageUrl?: string;
  finishes?: readonly ProductFinish[];
  colour: ProductColour;
}

let refs = new Map<string, ProductRef>();

export function setProductRefs(list: readonly ProductRef[]): void {
  refs = new Map(list.map((r) => [r.id, r]));
}

export function productRef(id: string): ProductRef | undefined {
  return refs.get(id);
}

export function productRefs(): ProductRef[] {
  return [...refs.values()];
}

export function productLabel(p: { brand?: string; model?: string; description: string }): string {
  return [p.brand, p.model].filter(Boolean).join(' · ') || p.description.replace(/\s+/g, ' ').trim().slice(0, 60);
}
