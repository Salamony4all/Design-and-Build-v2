// features/project-settings/project-settings-store.ts
// Unified Project Settings & Company Branding store for Design & Build.
// Mirrors BOQ v2's ProjectContext + CompanyContext schemas so settings & logos
// sync seamlessly via postMessage (when embedded in BOQ v2), JSON import/export,
// or same-origin localStorage fallback.

export type DrawingIssueStatus =
  | 'FOR APPROVAL'
  | 'FOR CONSTRUCTION'
  | 'FOR TENDER'
  | 'PRELIMINARY'
  | 'AS-BUILT';

export interface ProjectSettingsState {
  // Company & Branding (BOQ v2 CompanyContext parity)
  company: string;
  companyWebsite: string;
  companyLogo: string;
  companyLogoWhite: string;
  companyLogoIsLight: boolean;
  companyLogoWidth?: number;
  companyLogoHeight?: number;
  accentColor: string;
  secondaryColor: string;
  currency: string;

  // Core Project Identity (BOQ v2 ProjectContext parity)
  projectName: string;
  projectNumber: string;
  clientName: string;
  clientLogo: string;
  clientLogoWidth?: number;
  clientLogoHeight?: number;
  locationZone: string;
  projectLocation: string;
  issueDate: string;
  revision: string;
  issueStatus: DrawingIssueStatus | string;
  vatPercent: string;

  // Stakeholders & Signatories
  contractor: string;
  consultant: string;
  includeContractor: boolean;
  includeConsultant: boolean;
  projectManager: string;
  siteEngineer: string;
  originatorName: string;
  originatorDesignation: string;
  clientRepName: string;
  clientRepDesignation: string;

  // Submittals & Schedule
  masReference: string;
  mirReference: string;
  wirReference: string;
  dnReference: string;
  contractDurationDays: string;

  // BOQ & Brand Defaults (Presets)
  brand: string;
  brandOrigin: string;
  unitOfMeasure: string;

  // Sync provenance
  syncedFromBoqFlowAt?: string;
}

export interface ProjectSettingsSummaryMeta {
  filled: number;
  total: number;
  coreFilled: number;
  coreTotal: number;
  pct: number;
  hasName: boolean;
  hasClient: boolean;
  hasBasics: boolean;
  hasCompanyLogo: boolean;
  hasClientLogo: boolean;
  displayLabel: string;
}

export interface ProcessedLogoAsset {
  dataUrl: string;
  whiteDataUrl: string;
  width: number;
  height: number;
  isLight: boolean;
}

export const DB_PROJECT_SETTINGS_STORAGE_KEY = 'db_project_settings_v1';
const BOQFLOW_PROJECT_STORAGE_KEY = 'boqflow_project_settings';
const BOQFLOW_COMPANY_STORAGE_KEY = 'boqflow_company_profile';

export function todayIsoDate(): string {
  return new Date().toISOString().split('T')[0] ?? '2026-01-01';
}

export function createDefaultProjectSettings(): ProjectSettingsState {
  return {
    company: 'Design & Build Studio',
    companyWebsite: '',
    companyLogo: '',
    companyLogoWhite: '',
    companyLogoIsLight: false,
    accentColor: '#2563EB',
    secondaryColor: '#0F172A',
    currency: 'OMR',

    projectName: '',
    projectNumber: '',
    clientName: '',
    clientLogo: '',
    locationZone: '',
    projectLocation: '',
    issueDate: todayIsoDate(),
    revision: 'Rev 00',
    issueStatus: 'FOR APPROVAL',
    vatPercent: '5',

    contractor: '',
    consultant: '',
    includeContractor: true,
    includeConsultant: true,
    projectManager: '',
    siteEngineer: '',
    originatorName: '',
    originatorDesignation: '',
    clientRepName: '',
    clientRepDesignation: '',

    masReference: 'MAS-001',
    mirReference: 'MIR-001',
    wirReference: 'WIR-001',
    dnReference: 'DN-001',
    contractDurationDays: '',

    brand: '',
    brandOrigin: '',
    unitOfMeasure: '',
  };
}

const CORE_KEYS: (keyof ProjectSettingsState)[] = [
  'company',
  'projectName',
  'projectNumber',
  'clientName',
  'locationZone',
  'issueDate',
];

const ALL_TRACKED_KEYS: (keyof ProjectSettingsState)[] = [
  'company',
  'companyWebsite',
  'companyLogo',
  'projectName',
  'projectNumber',
  'clientName',
  'clientLogo',
  'locationZone',
  'contractor',
  'consultant',
  'siteEngineer',
  'projectManager',
  'issueDate',
  'revision',
  'masReference',
  'mirReference',
  'wirReference',
  'dnReference',
  'brand',
  'brandOrigin',
  'unitOfMeasure',
  'originatorName',
  'originatorDesignation',
  'clientRepName',
  'clientRepDesignation',
  'contractDurationDays',
  'vatPercent',
];

const SAFE_HEX = /^#[0-9a-f]{6}$/i;
const SAFE_DATA_IMAGE = /^data:image\/(?:png|jpeg|jpg|webp|svg\+xml);base64,/i;

function strVal(v: unknown, fallback = ''): string {
  if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  if (typeof v === 'string') return v;
  return fallback;
}

function imgVal(v: unknown, fallback = ''): string {
  if (typeof v !== 'string') return fallback;
  const s = v.trim();
  if (!s) return '';
  return SAFE_DATA_IMAGE.test(s) ? s : fallback;
}

export function normalizeProjectSettings(raw?: Partial<ProjectSettingsState> | Record<string, unknown> | null): ProjectSettingsState {
  const base = createDefaultProjectSettings();
  if (!raw || typeof raw !== 'object') return base;
  const r = raw as Record<string, unknown>;

  const companyName = strVal(r.company ?? r.companyName, base.company);
  const loc = strVal(r.locationZone ?? r.projectLocation, '');
  const accent = typeof r.accentColor === 'string' && SAFE_HEX.test(r.accentColor.trim()) ? r.accentColor.trim() : base.accentColor;
  const secondary = typeof r.secondaryColor === 'string' && SAFE_HEX.test(r.secondaryColor.trim()) ? r.secondaryColor.trim() : base.secondaryColor;

  return {
    ...base,
    company: companyName,
    companyWebsite: strVal(r.companyWebsite ?? r.website, ''),
    companyLogo: imgVal(r.companyLogo, ''),
    companyLogoWhite: imgVal(r.companyLogoWhite, ''),
    companyLogoIsLight: Boolean(r.companyLogoIsLight),
    ...(typeof r.companyLogoWidth === 'number' && r.companyLogoWidth > 0 ? { companyLogoWidth: r.companyLogoWidth } : {}),
    ...(typeof r.companyLogoHeight === 'number' && r.companyLogoHeight > 0 ? { companyLogoHeight: r.companyLogoHeight } : {}),
    accentColor: accent,
    secondaryColor: secondary,
    currency: strVal(r.currency, base.currency).trim() || base.currency,

    projectName: strVal(r.projectName, ''),
    projectNumber: strVal(r.projectNumber, ''),
    clientName: strVal(r.clientName, ''),
    clientLogo: imgVal(r.clientLogo, ''),
    ...(typeof r.clientLogoWidth === 'number' && r.clientLogoWidth > 0 ? { clientLogoWidth: r.clientLogoWidth } : {}),
    ...(typeof r.clientLogoHeight === 'number' && r.clientLogoHeight > 0 ? { clientLogoHeight: r.clientLogoHeight } : {}),
    locationZone: loc,
    projectLocation: loc,
    issueDate: strVal(r.issueDate, base.issueDate) || base.issueDate,
    revision: strVal(r.revision, base.revision) || base.revision,
    issueStatus: strVal(r.issueStatus, base.issueStatus) || base.issueStatus,
    vatPercent: strVal(r.vatPercent, base.vatPercent),

    contractor: strVal(r.contractor, ''),
    consultant: strVal(r.consultant, ''),
    includeContractor: r.includeContractor !== false,
    includeConsultant: r.includeConsultant !== false,
    projectManager: strVal(r.projectManager, ''),
    siteEngineer: strVal(r.siteEngineer, ''),
    originatorName: strVal(r.originatorName, ''),
    originatorDesignation: strVal(r.originatorDesignation, ''),
    clientRepName: strVal(r.clientRepName, ''),
    clientRepDesignation: strVal(r.clientRepDesignation, ''),

    masReference: strVal(r.masReference, base.masReference),
    mirReference: strVal(r.mirReference, base.mirReference),
    wirReference: strVal(r.wirReference, base.wirReference),
    dnReference: strVal(r.dnReference, base.dnReference),
    contractDurationDays: strVal(r.contractDurationDays, ''),

    brand: strVal(r.brand, ''),
    brandOrigin: strVal(r.brandOrigin, ''),
    unitOfMeasure: strVal(r.unitOfMeasure, ''),

    ...(typeof r.syncedFromBoqFlowAt === 'string' && r.syncedFromBoqFlowAt ? { syncedFromBoqFlowAt: r.syncedFromBoqFlowAt } : {}),
  };
}

export interface BoqFlowBrandingBundle {
  project?: Record<string, unknown> | null;
  brand?: {
    company?: string;
    companyName?: string;
    website?: string;
    logo?: string | null;
    logoWhite?: string | null;
    logoIsLight?: boolean;
    logoWidth?: number;
    logoHeight?: number;
    accentColor?: string;
    secondaryColor?: string;
  } | null;
}

/** Merge a BOQ v2 project + brand payload into current Design & Build settings without clobbering unset values. */
export function mergeBoqFlowSettings(
  current: ProjectSettingsState,
  bundle: BoqFlowBrandingBundle,
): ProjectSettingsState {
  const next: Record<string, unknown> = { ...current };
  const p = bundle.project && typeof bundle.project === 'object' ? bundle.project : null;
  const b = bundle.brand && typeof bundle.brand === 'object' ? bundle.brand : null;

  if (p) {
    const copyStr = [
      'projectName',
      'projectNumber',
      'clientName',
      'locationZone',
      'projectLocation',
      'issueDate',
      'revision',
      'vatPercent',
      'contractor',
      'consultant',
      'projectManager',
      'siteEngineer',
      'originatorName',
      'originatorDesignation',
      'clientRepName',
      'clientRepDesignation',
      'masReference',
      'mirReference',
      'wirReference',
      'dnReference',
      'contractDurationDays',
      'brand',
      'brandOrigin',
      'unitOfMeasure',
      'currency',
      'issueStatus',
    ];
    for (const k of copyStr) {
      if (p[k] !== undefined && p[k] !== null) {
        const val = strVal(p[k]);
        if (val !== '' || !String(next[k] ?? '').trim()) next[k] = val;
      }
    }
    if (typeof p.includeContractor === 'boolean') next.includeContractor = p.includeContractor;
    if (typeof p.includeConsultant === 'boolean') next.includeConsultant = p.includeConsultant;
    if (typeof p.clientLogo === 'string') {
      const cleaned = imgVal(p.clientLogo, '');
      if (cleaned) {
        next.clientLogo = cleaned;
        delete next.clientLogoWidth;
        delete next.clientLogoHeight;
      }
    }
  }

  if (b) {
    const cname = strVal(b.company ?? b.companyName).trim();
    if (cname) next.company = cname;
    if (typeof b.website === 'string' && b.website.trim()) next.companyWebsite = b.website.trim();
    const logo = imgVal(b.logo, '');
    const logoWhite = imgVal(b.logoWhite, '');
    if (logo) {
      next.companyLogo = logo;
      if (typeof b.logoWidth === 'number' && b.logoWidth > 0) next.companyLogoWidth = b.logoWidth;
      if (typeof b.logoHeight === 'number' && b.logoHeight > 0) next.companyLogoHeight = b.logoHeight;
    }
    if (logoWhite) next.companyLogoWhite = logoWhite;
    if (typeof b.logoIsLight === 'boolean') next.companyLogoIsLight = b.logoIsLight;
    if (typeof b.accentColor === 'string' && SAFE_HEX.test(b.accentColor.trim())) next.accentColor = b.accentColor.trim();
    if (typeof b.secondaryColor === 'string' && SAFE_HEX.test(b.secondaryColor.trim())) next.secondaryColor = b.secondaryColor.trim();
  }

  next.syncedFromBoqFlowAt = new Date().toISOString();
  return normalizeProjectSettings(next);
}

/** Load persisted Design & Build settings, auto-hydrating from same-origin BOQ v2 keys on first load if present. */
export function loadProjectSettings(): ProjectSettingsState {
  if (typeof window === 'undefined') return createDefaultProjectSettings();
  try {
    const raw = window.localStorage.getItem(DB_PROJECT_SETTINGS_STORAGE_KEY);
    if (raw) {
      return normalizeProjectSettings(JSON.parse(raw));
    }
  } catch {
    // ignore storage errors
  }

  // Opportunistic same-origin hydration from BOQ v2 if user runs both on same origin
  try {
    const boqProjRaw = window.localStorage.getItem(BOQFLOW_PROJECT_STORAGE_KEY);
    const boqCompRaw = window.localStorage.getItem(BOQFLOW_COMPANY_STORAGE_KEY);
    if (boqProjRaw || boqCompRaw) {
      const proj = boqProjRaw ? (JSON.parse(boqProjRaw) as Record<string, unknown>) : null;
      const comp = boqCompRaw ? (JSON.parse(boqCompRaw) as Record<string, unknown>) : null;
      const logoObj = comp?.logo && typeof comp.logo === 'object' ? (comp.logo as Record<string, unknown>) : null;
      return mergeBoqFlowSettings(createDefaultProjectSettings(), {
        project: proj,
        brand: comp
          ? {
              company: strVal(comp.companyName),
              website: strVal(comp.website),
              logo: strVal(logoObj?.base64 ?? ''),
              logoWhite: strVal(logoObj?.whiteLogo ?? ''),
              logoIsLight: Boolean(logoObj?.isLight),
              logoWidth: typeof logoObj?.width === 'number' ? logoObj.width : undefined,
              logoHeight: typeof logoObj?.height === 'number' ? logoObj.height : undefined,
              accentColor: strVal(comp.accentColor),
              secondaryColor: strVal(comp.secondaryColor),
            }
          : null,
      });
    }
  } catch {
    // ignore
  }

  return createDefaultProjectSettings();
}

export function saveProjectSettings(state: ProjectSettingsState): ProjectSettingsState {
  const normalized = normalizeProjectSettings(state);
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(DB_PROJECT_SETTINGS_STORAGE_KEY, JSON.stringify(normalized));
    } catch {
      // Storage quota full — try saving without oversized data URLs if needed
      try {
        window.localStorage.setItem(
          DB_PROJECT_SETTINGS_STORAGE_KEY,
          JSON.stringify({ ...normalized, companyLogoWhite: '' }),
        );
      } catch {
        // ignore
      }
    }
  }
  return normalized;
}

export function clearProjectSettingsStorage(): ProjectSettingsState {
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.removeItem(DB_PROJECT_SETTINGS_STORAGE_KEY);
    } catch {
      // ignore
    }
  }
  return createDefaultProjectSettings();
}

export function computeProjectSettingsMeta(s: ProjectSettingsState): ProjectSettingsSummaryMeta {
  const filled = ALL_TRACKED_KEYS.filter((k) => String(s[k] ?? '').trim().length > 0).length;
  const coreFilled = CORE_KEYS.filter((k) => String(s[k] ?? '').trim().length > 0).length;
  const pct = Math.round((filled / ALL_TRACKED_KEYS.length) * 100);
  const hasName = Boolean(s.projectName.trim());
  const hasClient = Boolean(s.clientName.trim());
  return {
    filled,
    total: ALL_TRACKED_KEYS.length,
    coreFilled,
    coreTotal: CORE_KEYS.length,
    pct,
    hasName,
    hasClient,
    hasBasics: hasName && hasClient,
    hasCompanyLogo: Boolean(s.companyLogo.trim()),
    hasClientLogo: Boolean(s.clientLogo.trim()),
    displayLabel: s.projectName.trim() || s.clientName.trim() || '',
  };
}

/** Export settings (with logos) as a portable JSON package compatible with BOQ v2 & Design & Build. */
export function buildSettingsExportPayload(state: ProjectSettingsState): string {
  return JSON.stringify(
    {
      schema: 'boqflow-designbuild-project-settings-v1',
      exportedAt: new Date().toISOString(),
      brand: {
        company: state.company,
        website: state.companyWebsite,
        logo: state.companyLogo || null,
        logoWhite: state.companyLogoWhite || null,
        logoIsLight: state.companyLogoIsLight,
        logoWidth: state.companyLogoWidth,
        logoHeight: state.companyLogoHeight,
        accentColor: state.accentColor,
        secondaryColor: state.secondaryColor,
      },
      project: {
        projectName: state.projectName,
        projectNumber: state.projectNumber,
        clientName: state.clientName,
        clientLogo: state.clientLogo,
        locationZone: state.locationZone,
        projectLocation: state.locationZone,
        issueDate: state.issueDate,
        revision: state.revision,
        issueStatus: state.issueStatus,
        vatPercent: state.vatPercent,
        currency: state.currency,
        contractor: state.contractor,
        consultant: state.consultant,
        includeContractor: state.includeContractor,
        includeConsultant: state.includeConsultant,
        projectManager: state.projectManager,
        siteEngineer: state.siteEngineer,
        originatorName: state.originatorName,
        originatorDesignation: state.originatorDesignation,
        clientRepName: state.clientRepName,
        clientRepDesignation: state.clientRepDesignation,
        masReference: state.masReference,
        mirReference: state.mirReference,
        wirReference: state.wirReference,
        dnReference: state.dnReference,
        contractDurationDays: state.contractDurationDays,
        brand: state.brand,
        brandOrigin: state.brandOrigin,
        unitOfMeasure: state.unitOfMeasure,
      },
    },
    null,
    2,
  );
}

/** Parse a JSON string exported from either BOQ v2 or Design & Build and merge onto current settings. */
export function importSettingsFromJson(
  jsonText: string,
  current: ProjectSettingsState,
): ProjectSettingsState {
  const parsed = JSON.parse(jsonText) as Record<string, unknown>;
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('Invalid project settings JSON file.');
  }
  if (parsed.project || parsed.brand) {
    return mergeBoqFlowSettings(current, {
      project: (parsed.project as Record<string, unknown>) ?? null,
      brand: (parsed.brand as BoqFlowBrandingBundle['brand']) ?? null,
    });
  }
  return mergeBoqFlowSettings(current, {
    project: parsed,
    brand: {
      company: strVal(parsed.company ?? parsed.companyName),
      website: strVal(parsed.companyWebsite ?? parsed.website),
      logo: imgVal(parsed.companyLogo, '') || null,
      logoWhite: imgVal(parsed.companyLogoWhite, '') || null,
      logoIsLight: Boolean(parsed.companyLogoIsLight),
      accentColor: strVal(parsed.accentColor),
      secondaryColor: strVal(parsed.secondaryColor),
    },
  });
}

/**
 * Resize an uploaded image file cleanly onto an offscreen canvas (max 720px),
 * preserve transparency as PNG, detect whether the logo is predominantly light,
 * and generate a pure-white silhouette variant for dark header banners (matching BOQ v2).
 */
export function processUploadedLogoFile(file: File): Promise<ProcessedLogoAsset> {
  return new Promise((resolve, reject) => {
    if (!file || !file.type.startsWith('image/')) {
      reject(new Error('Please select a PNG, JPG, WebP, or SVG image file.'));
      return;
    }
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Could not read the selected image file.'));
    reader.onload = () => {
      const rawUrl = String(reader.result || '');
      const img = new Image();
      img.onerror = () => reject(new Error('Could not decode the selected logo image.'));
      img.onload = () => {
        const maxDim = 720;
        const natW = Math.max(1, img.naturalWidth || img.width || 300);
        const natH = Math.max(1, img.naturalHeight || img.height || 100);
        const scale = Math.min(1, maxDim / Math.max(natW, natH));
        const w = Math.max(1, Math.round(natW * scale));
        const h = Math.max(1, Math.round(natH * scale));

        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve({ dataUrl: rawUrl, whiteDataUrl: '', width: w, height: h, isLight: false });
          return;
        }
        ctx.clearRect(0, 0, w, h);
        ctx.drawImage(img, 0, 0, w, h);
        const dataUrl = canvas.toDataURL('image/png');

        let isLight = false;
        let whiteDataUrl = '';
        try {
          const imgData = ctx.getImageData(0, 0, w, h);
          const d = imgData.data;
          let lumSum = 0;
          let count = 0;
          for (let i = 0; i < d.length; i += 4) {
            if ((d[i + 3] ?? 0) > 48) {
              lumSum += 0.299 * (d[i] ?? 0) + 0.587 * (d[i + 1] ?? 0) + 0.114 * (d[i + 2] ?? 0);
              count++;
            }
          }
          isLight = count > 0 && lumSum / count > 205;

          // Build white silhouette version for dark header bands
          const wCanvas = document.createElement('canvas');
          wCanvas.width = w;
          wCanvas.height = h;
          const wCtx = wCanvas.getContext('2d');
          if (wCtx) {
            wCtx.drawImage(canvas, 0, 0);
            const wData = wCtx.getImageData(0, 0, w, h);
            const wd = wData.data;
            for (let i = 0; i < wd.length; i += 4) {
              if ((wd[i + 3] ?? 0) > 20) {
                wd[i] = 255;
                wd[i + 1] = 255;
                wd[i + 2] = 255;
              }
            }
            wCtx.putImageData(wData, 0, 0);
            whiteDataUrl = wCanvas.toDataURL('image/png');
          }
        } catch {
          // ignore canvas readback errors
        }

        resolve({ dataUrl, whiteDataUrl, width: w, height: h, isLight });
      };
      img.src = rawUrl;
    };
    reader.readAsDataURL(file);
  });
}
