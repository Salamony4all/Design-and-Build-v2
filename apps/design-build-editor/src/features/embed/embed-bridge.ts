// features/embed/embed-bridge.ts
// BOQ Flow express mode. Design & Build runs inside BOQ Flow's "Design & Build"
// modal as an iframe (`?embed=boqflow`). The two pages talk only by postMessage:
// BOQ Flow sends the plan (and later its products); this page reports progress,
// the finished model and the files BOQ Flow's export suite needs.
//
// Messages are accepted only from BOQ Flow's own origins and only from the
// parent window. Replies go to that origin alone; the first "ready" carries no
// data, so it may be announced before the parent has proved its origin.

import { useCallback, useEffect, useRef } from 'react';

export const EMBED_PARAM = 'embed';
export const EMBED_PARENT = 'boqflow';
export const BRIDGE_SOURCE = 'design-build';
export const BRIDGE_VERSION = 1;

const DEFAULT_ORIGINS = [
  'https://boqv-2.vercel.app',
  'http://localhost:5173',
  'http://127.0.0.1:5173',
  'http://localhost:4173',
  'http://127.0.0.1:4173',
  'http://localhost:3000',
  'http://127.0.0.1:3000',
];
/** Vercel preview deployments of the BOQ Flow project. */
const PREVIEW_ORIGIN = /^https:\/\/boqv-2-[a-z0-9-]+\.vercel\.app$/;

const MAX_PLAN_BYTES = 60 * 1024 * 1024;
const MAX_PRODUCTS = 500;
/** A product picture sent inline (BOQ Flow sends small JPEG thumbnails). */
const MAX_PICTURE_CHARS = 600_000;
/** A company or client logo sent inline from BOQ Flow's Project/Company settings. */
const MAX_LOGO_CHARS = 1_600_000;
const INLINE_PICTURE = /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/;
const INLINE_LOGO = /^data:image\/(?:png|jpeg|jpg|webp|svg\+xml);base64,[A-Za-z0-9+/=]+$/;

/** BOQ Flow origins allowed to drive this page (more can be added with NEXT_PUBLIC_DB_EMBED_ORIGINS). */
export function embedOriginAllowed(origin: string, extra: string = process.env.NEXT_PUBLIC_DB_EMBED_ORIGINS ?? ''): boolean {
  if (!origin || origin === 'null') return false;
  const list = [...DEFAULT_ORIGINS, ...extra.split(',').map((s) => s.trim()).filter(Boolean)];
  return list.includes(origin) || PREVIEW_ORIGIN.test(origin);
}

/** True when this page is BOQ Flow's embedded express view. */
export function isEmbedded(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.parent !== window && new URLSearchParams(window.location.search).get(EMBED_PARAM) === EMBED_PARENT;
  } catch {
    return false;
  }
}

/** One BOQ Flow line with the product chosen for it (brand, model and picture). */
export interface EmbedProduct {
  id: string;
  description: string;
  qty: number;
  unit?: string;
  location?: string;
  category?: string;
  brand?: string;
  model?: string;
  code?: string;
  imageUrl?: string;
  modelGlbUrl?: string;
  modelGlbDimensionsM?: [number, number, number];
  /** Size in metres when BOQ Flow knows it (width, depth, height). */
  dims?: { w?: number; d?: number; h?: number };
  /** Structured furniture/joinery kind, subtype, role & shape passed from BOQ Flow. */
  designBuildKind?: string;
  subtype?: string;
  architecturalRole?: string;
  customZoneId?: string;
  shape?: string;
  placeable3D?: boolean;
  finishes?: { role: string; code?: string; name: string; hex: string }[];
  /** A custom item: the drawn furniture type it stands in for (from `furniture-ready`). */
  typeId?: string;
  /** Design & Build's own BOQ line matched by BOQ Flow: the drawn types the line counts. */
  typeIds?: string[];
}

export interface EmbedAuthAiSync {
  token?: string;
  provider?: {
    providerType: 'gemini' | 'anthropic' | 'openrouter';
    baseUrl?: string;
    apiKey: string;
    modelId?: string;
  };
}

export interface EmbedProjectSettingsSync {
  project?: Record<string, unknown>;
  brand?: {
    company?: string;
    website?: string;
    logo?: string | null;
    logoWhite?: string | null;
    logoIsLight?: boolean;
    logoWidth?: number;
    logoHeight?: number;
    accentColor?: string;
    secondaryColor?: string;
  };
}

let ephemeralEmbedSync: EmbedAuthAiSync | null = null;
export const getEphemeralEmbedSync = (): EmbedAuthAiSync | null => ephemeralEmbedSync;
export function setEphemeralEmbedSync(next: EmbedAuthAiSync | null): void {
  ephemeralEmbedSync = next;
}

export type ParentMessage =
  | { type: 'plan'; file: Blob; name: string }
  | { type: 'products'; items: EmbedProduct[] }
  | { type: 'artifacts'; requestId: string }
  /** Ephemeral auth token + AI provider forwarded by parent BOQ Flow into memory only. */
  | ({ type: 'auth-ai-sync' } & EmbedAuthAiSync)
  /** Live Project Settings & Company Branding (including Company + Client logos) from BOQ Flow. */
  | ({ type: 'project-settings-sync' } & EmbedProjectSettingsSync)
  /** Open the photoreal render panel. */
  | { type: 'render' }
  /** Show where one product stands in the model (null: the whole model again). */
  | { type: 'focus-product'; productId: string | null }
  /** Show where the pieces of one drawn furniture type stand (null: the whole model again). */
  | { type: 'focus-type'; typeId: string | null }
  | { type: 'ping' };

const TYPE_ID = /^[\w-]{1,40}$/;

const str = (v: unknown, max: number): string | undefined =>
  typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined;

/** A picture link (https) or an inline picture; anything else is dropped. */
function productPicture(v: unknown): string | undefined {
  if (typeof v !== 'string') return undefined;
  const s = v.trim();
  if (/^https?:\/\//i.test(s)) return s.length <= 2000 ? s : undefined;
  if (s.startsWith('data:image/')) return s.length <= MAX_PICTURE_CHARS && INLINE_PICTURE.test(s) ? s : undefined;
  return undefined;
}

/** A company/client logo data URL forwarded from BOQ Flow; anything else is dropped. */
function safeLogoDataUrl(v: unknown): string | undefined {
  if (typeof v !== 'string') return undefined;
  const s = v.trim();
  if (!s || s.length > MAX_LOGO_CHARS) return undefined;
  return INLINE_LOGO.test(s) ? s : undefined;
}

const safeHexColor = (v: unknown): string | undefined =>
  typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v.trim()) ? v.trim() : undefined;

const PROJECT_STR_FIELDS = [
  'projectName', 'projectNumber', 'clientName', 'locationZone', 'projectLocation',
  'issueDate', 'revision', 'vatPercent', 'contractor', 'consultant',
  'projectManager', 'siteEngineer', 'originatorName', 'originatorDesignation',
  'clientRepName', 'clientRepDesignation', 'masReference', 'mirReference',
  'wirReference', 'dnReference', 'contractDurationDays', 'brand',
  'brandOrigin', 'unitOfMeasure', 'currency', 'issueStatus',
] as const;

function parseProjectSettingsSync(m: Record<string, unknown>): EmbedProjectSettingsSync | null {
  let project: Record<string, unknown> | undefined;
  if (m.project && typeof m.project === 'object') {
    const raw = m.project as Record<string, unknown>;
    const clean: Record<string, unknown> = {};
    for (const k of PROJECT_STR_FIELDS) {
      if (typeof raw[k] === 'string' || typeof raw[k] === 'number') {
        clean[k] = String(raw[k]).trim().slice(0, 240);
      }
    }
    if (typeof raw.includeContractor === 'boolean') clean.includeContractor = raw.includeContractor;
    if (typeof raw.includeConsultant === 'boolean') clean.includeConsultant = raw.includeConsultant;
    const cLogo = safeLogoDataUrl(raw.clientLogo);
    if (cLogo) clean.clientLogo = cLogo;
    else if (raw.clientLogo === '') clean.clientLogo = '';
    if (Object.keys(clean).length > 0) project = clean;
  }

  let brand: EmbedProjectSettingsSync['brand'];
  if (m.brand && typeof m.brand === 'object') {
    const raw = m.brand as Record<string, unknown>;
    const clean: NonNullable<EmbedProjectSettingsSync['brand']> = {};
    const company = str(raw.company ?? raw.companyName, 160);
    if (company) clean.company = company;
    const website = str(raw.website, 200);
    if (website) clean.website = website;
    const logo = safeLogoDataUrl(raw.logo);
    if (logo) clean.logo = logo;
    const logoWhite = safeLogoDataUrl(raw.logoWhite);
    if (logoWhite) clean.logoWhite = logoWhite;
    if (typeof raw.logoIsLight === 'boolean') clean.logoIsLight = raw.logoIsLight;
    if (typeof raw.logoWidth === 'number' && Number.isFinite(raw.logoWidth) && raw.logoWidth > 0 && raw.logoWidth <= 4096) {
      clean.logoWidth = Math.round(raw.logoWidth);
    }
    if (typeof raw.logoHeight === 'number' && Number.isFinite(raw.logoHeight) && raw.logoHeight > 0 && raw.logoHeight <= 4096) {
      clean.logoHeight = Math.round(raw.logoHeight);
    }
    const accent = safeHexColor(raw.accentColor);
    if (accent) clean.accentColor = accent;
    const secondary = safeHexColor(raw.secondaryColor);
    if (secondary) clean.secondaryColor = secondary;
    if (Object.keys(clean).length > 0) brand = clean;
  }

  return project || brand ? { ...(project ? { project } : {}), ...(brand ? { brand } : {}) } : null;
}

const metres = (v: unknown): number | undefined =>
  typeof v === 'number' && Number.isFinite(v) && v > 0.05 && v < 30 ? v : undefined;

const glbDims = (v: unknown): [number, number, number] | undefined => {
  if (!Array.isArray(v) || v.length !== 3) return undefined;
  const nums = v.map(metres);
  return nums.every((n): n is number => typeof n === 'number') ? [nums[0], nums[1], nums[2]] : undefined;
};

function parseProduct(v: unknown, i: number): EmbedProduct | null {
  if (!v || typeof v !== 'object') return null;
  const p = v as Record<string, unknown>;
  const description = str(p.description, 1000);
  if (!description) return null;
  const qty = typeof p.qty === 'number' ? p.qty : Number(p.qty);
  const dims = p.dims && typeof p.dims === 'object' ? (p.dims as Record<string, unknown>) : null;
  const glbUrlRaw = str(p.modelGlbUrl, 2000);
  const modelGlbUrl = glbUrlRaw && /^https?:\/\//i.test(glbUrlRaw) ? glbUrlRaw : undefined;
  const modelGlbDimensionsM = glbDims(p.modelGlbDimensionsM);
  const typeIds = Array.isArray(p.typeIds)
    ? p.typeIds.filter((t): t is string => typeof t === 'string' && TYPE_ID.test(t)).slice(0, 40)
    : undefined;
  return {
    id: str(p.id, 100) ?? `item_${i + 1}`,
    description,
    qty: Number.isFinite(qty) && qty > 0 ? Math.min(Math.round(qty), 1000) : 1,
    unit: str(p.unit, 20),
    location: str(p.location, 200),
    category: str(p.category, 200),
    brand: str(p.brand, 200),
    model: str(p.model, 300),
    code: str(p.code ?? p.skuCode, 60),
    imageUrl: productPicture(p.imageUrl),
    ...(modelGlbUrl ? { modelGlbUrl } : {}),
    ...(modelGlbDimensionsM ? { modelGlbDimensionsM } : {}),
    dims: dims ? { w: metres(dims.w), d: metres(dims.d), h: metres(dims.h) } : undefined,
    designBuildKind: str(p.designBuildKind, 40),
    subtype: str(p.subtype, 40),
    architecturalRole: str(p.architecturalRole, 40),
    customZoneId: typeof p.customZoneId === 'string' && TYPE_ID.test(p.customZoneId) ? p.customZoneId : undefined,
    shape: str(p.shape, 40),
    ...(p.placeable3D === false ? { placeable3D: false } : {}),
    ...(Array.isArray(p.finishes) && p.finishes.length
      ? {
          finishes: p.finishes
            .slice(0, 4)
            .map((f) => {
              const rec = (f && typeof f === 'object' ? f : {}) as Record<string, unknown>;
              const name = str(rec.name, 80);
              const hex = typeof rec.hex === 'string' && /^#[0-9a-f]{3,8}$/i.test(rec.hex.trim()) ? rec.hex.trim() : '#888888';
              return name ? { role: str(rec.role, 40) || 'Finish', ...(str(rec.code, 40) ? { code: str(rec.code, 40) } : {}), name, hex } : null;
            })
            .filter((x): x is { role: string; code?: string; name: string; hex: string } => !!x),
        }
      : {}),
    typeId: typeof p.typeId === 'string' && TYPE_ID.test(p.typeId) ? p.typeId : undefined,
    ...(typeIds?.length ? { typeIds } : {}),
  };
}

/** Validate one message from BOQ Flow; null when it is not a well-formed bridge message. */
export function parseParentMessage(data: unknown): ParentMessage | null {
  if (!data || typeof data !== 'object') return null;
  const m = data as Record<string, unknown>;
  if (m.source !== EMBED_PARENT || m.v !== BRIDGE_VERSION || typeof m.type !== 'string') return null;
  switch (m.type) {
    case 'plan': {
      const file = m.file;
      if (typeof Blob === 'undefined' || !(file instanceof Blob)) return null;
      if (file.size <= 0 || file.size > MAX_PLAN_BYTES) return null;
      const name = str(m.name, 200) ?? 'plan.pdf';
      if (file.type !== 'application/pdf' && !/\.pdf$/i.test(name)) return null;
      return { type: 'plan', file, name };
    }
    case 'products': {
      if (!Array.isArray(m.items)) return null;
      const items = m.items.slice(0, MAX_PRODUCTS).map(parseProduct).filter((p): p is EmbedProduct => !!p);
      return { type: 'products', items };
    }
    case 'artifacts':
      return typeof m.requestId === 'string' && m.requestId.length > 0 && m.requestId.length <= 100
        ? { type: 'artifacts', requestId: m.requestId }
        : null;
    case 'auth-ai-sync': {
      const token = typeof m.token === 'string' && m.token.trim() && m.token.trim().length <= 4096 ? m.token.trim() : undefined;
      let provider: EmbedAuthAiSync['provider'];
      if (m.provider && typeof m.provider === 'object') {
        const pr = m.provider as Record<string, unknown>;
        const pType = pr.providerType === 'gemini' || pr.providerType === 'anthropic' || pr.providerType === 'openrouter'
          ? pr.providerType
          : undefined;
        const apiKey = typeof pr.apiKey === 'string' && pr.apiKey.trim() && pr.apiKey.trim().length <= 512 ? pr.apiKey.trim() : undefined;
        if (pType && apiKey) {
          const baseUrlRaw = str(pr.baseUrl, 200);
          provider = {
            providerType: pType,
            ...(baseUrlRaw && /^https:\/\//i.test(baseUrlRaw) ? { baseUrl: baseUrlRaw } : {}),
            apiKey,
            ...(str(pr.modelId, 120) ? { modelId: str(pr.modelId, 120) } : {}),
          };
        }
      }
      return token || provider ? { type: 'auth-ai-sync', ...(token ? { token } : {}), ...(provider ? { provider } : {}) } : null;
    }
    case 'project-settings-sync': {
      const parsed = parseProjectSettingsSync(m);
      return parsed ? { type: 'project-settings-sync', ...parsed } : null;
    }
    case 'render':
      return { type: 'render' };
    case 'focus-product':
      if (m.productId === null) return { type: 'focus-product', productId: null };
      return typeof m.productId === 'string' && m.productId.length > 0 && m.productId.length <= 100
        ? { type: 'focus-product', productId: m.productId }
        : null;
    case 'focus-type':
      if (m.typeId === null) return { type: 'focus-type', typeId: null };
      return typeof m.typeId === 'string' && TYPE_ID.test(m.typeId) ? { type: 'focus-type', typeId: m.typeId } : null;
    case 'ping':
      return { type: 'ping' };
    default:
      return null;
  }
}

export interface SceneCounts {
  walls: number;
  glassWalls: number;
  curvedWalls: number;
  windows: number;
  doors: number;
  items: number;
}

/** Counts shown in BOQ Flow's modal and carried into its export suite. */
export function countSceneNodes(nodes: Record<string, unknown> | undefined | null): SceneCounts {
  const c: SceneCounts = { walls: 0, glassWalls: 0, curvedWalls: 0, windows: 0, doors: 0, items: 0 };
  for (const raw of Object.values(nodes ?? {})) {
    const n = raw as { type?: string; material?: { preset?: string }; curveOffset?: number } | null;
    if (!n) continue;
    if (n.type === 'wall') {
      c.walls++;
      if (n.material?.preset === 'glass') c.glassWalls++;
      if (typeof n.curveOffset === 'number' && Math.abs(n.curveOffset) > 1e-6) c.curvedWalls++;
    } else if (n.type === 'window') c.windows++;
    else if (n.type === 'door') c.doors++;
    else if (n.type === 'item') c.items++;
  }
  return c;
}

export interface EmbedHandlers {
  plan: (file: Blob, name: string) => void;
  products?: (items: EmbedProduct[]) => void;
  artifacts?: (requestId: string) => void;
  /** Open the photoreal render panel. */
  render?: () => void;
  /** Show where a product stands in the model (null: the whole model). */
  focusProduct?: (productId: string | null) => void;
  /** Show where the pieces of a drawn furniture type stand (null: the whole model). */
  focusType?: (typeId: string | null) => void;
  /** Parent BOQ Flow forwarded an ephemeral session token and active AI provider into memory. */
  authAiSync?: (sync: EmbedAuthAiSync) => void;
  /** Parent BOQ Flow forwarded Project Settings & Company/Client logos. */
  projectSettingsSync?: (sync: EmbedProjectSettingsSync) => void;
  /** The parent asks again whether we are there (for example after it re-opened its modal). */
  ping?: () => void;
}

/**
 * Listen for BOQ Flow and return `post(type, payload)` for replies. Does nothing
 * unless `enabled` (the page is embedded).
 */
export function useEmbedBridge(enabled: boolean, handlers: EmbedHandlers) {
  const originRef = useRef<string | null>(null);
  const handlersRef = useRef(handlers);
  handlersRef.current = handlers;

  const post = useCallback(
    (type: string, payload: Record<string, unknown> = {}) => {
      const target = originRef.current;
      if (!enabled || !target) return;
      try {
        window.parent.postMessage({ source: BRIDGE_SOURCE, v: BRIDGE_VERSION, type, ...payload }, target);
      } catch (e) {
        console.warn('[embed] could not reach BOQ Flow:', e);
      }
    },
    [enabled],
  );

  useEffect(() => {
    if (!enabled) return;
    const onMessage = (e: MessageEvent) => {
      if (e.source !== window.parent || !embedOriginAllowed(e.origin)) return;
      const msg = parseParentMessage(e.data);
      if (!msg) return;
      originRef.current = e.origin;
      const h = handlersRef.current;
      if (msg.type === 'plan') h.plan(msg.file, msg.name);
      else if (msg.type === 'products') h.products?.(msg.items);
      else if (msg.type === 'artifacts') h.artifacts?.(msg.requestId);
      else if (msg.type === 'auth-ai-sync') {
        const next: EmbedAuthAiSync = {
          ...(msg.token ? { token: msg.token } : {}),
          ...(msg.provider ? { provider: msg.provider } : {}),
        };
        setEphemeralEmbedSync(next);
        h.authAiSync?.(next);
      }
      else if (msg.type === 'project-settings-sync') {
        h.projectSettingsSync?.({
          ...(msg.project ? { project: msg.project } : {}),
          ...(msg.brand ? { brand: msg.brand } : {}),
        });
      }
      else if (msg.type === 'render') h.render?.();
      else if (msg.type === 'focus-product') h.focusProduct?.(msg.productId);
      else if (msg.type === 'focus-type') h.focusType?.(msg.typeId);
      else if (msg.type === 'ping') h.ping?.();
    };
    window.addEventListener('message', onMessage);
    window.parent.postMessage({ source: BRIDGE_SOURCE, v: BRIDGE_VERSION, type: 'ready' }, '*');
    return () => window.removeEventListener('message', onMessage);
  }, [enabled]);

  return post;
}
