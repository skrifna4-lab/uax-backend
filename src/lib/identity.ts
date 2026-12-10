/**
 * Utilidades de normalización y coincidencia de identidad entre ERP y Aula Virtual.
 */

export type IdentityMatchTipo =
  | 'codigo_y_nombre'
  | 'codigo'
  | 'nombre'
  | 'pendiente'
  | 'no_coincide';

export function normalizeNameKey(raw?: string | null): string {
  if (!raw) return '';
  const clean = raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
  const tokens = clean.match(/[a-z0-9]+/g) || [];
  if (tokens.length === 0) return '';
  return tokens.sort().join('-');
}

export function splitErpFullName(rawAlumno: string): {
  nombres: string;
  apellidos: string;
} {
  const trimmed = rawAlumno.trim();
  if (!trimmed) return { nombres: '', apellidos: '' };

  if (trimmed.includes(',')) {
    const [ap, nom] = trimmed.split(',', 2);
    return {
      apellidos: (ap || '').trim().replace(/\s+/g, ' '),
      nombres: (nom || '').trim().replace(/\s+/g, ' '),
    };
  }

  if (/\s{2,}/.test(trimmed)) {
    const parts = trimmed
      .split(/\s{2,}/)
      .map((p) => p.trim())
      .filter(Boolean);
    if (parts.length >= 2) {
      return {
        apellidos: parts[0]!.replace(/\s+/g, ' '),
        nombres: parts.slice(1).join(' ').replace(/\s+/g, ' '),
      };
    }
  }

  const words = trimmed.split(/\s+/);
  if (words.length >= 3) {
    return {
      apellidos: words.slice(0, 2).join(' '),
      nombres: words.slice(2).join(' '),
    };
  }
  if (words.length === 2) {
    return { apellidos: words[0]!, nombres: words[1]! };
  }
  return { apellidos: '', nombres: trimmed };
}

function slugPart(raw?: string | null): string {
  if (!raw) return '';
  return raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

export function buildCustomIdentityId(
  codigo: string,
  apellidos?: string | null,
  nombres?: string | null,
): string {
  const codeSlug = slugPart(codigo);
  const apSlug = slugPart(apellidos);
  const nomSlug = slugPart(nombres);
  if (apSlug) return `uax-${codeSlug}-${apSlug}`;
  if (nomSlug) return `uax-${codeSlug}-${nomSlug}`;
  return `uax-${codeSlug}`;
}

export function extractCodigoFromUsername(raw?: string | null): string {
  if (!raw) return '';
  return raw.trim().toLowerCase().split('@')[0] ?? '';
}

export function evaluateIdentityMatch(params: {
  erpCodigo?: string | null;
  aulaCodigo?: string | null;
  erpNameKey?: string | null;
  aulaNameKey?: string | null;
}): { verified: boolean; tipo: IdentityMatchTipo } {
  const hasErp = Boolean(params.erpCodigo || params.erpNameKey);
  const hasAula = Boolean(params.aulaCodigo || params.aulaNameKey);

  if (!hasErp || !hasAula) {
    return { verified: false, tipo: 'pendiente' };
  }

  const codeMatch =
    Boolean(params.erpCodigo && params.aulaCodigo) &&
    extractCodigoFromUsername(params.erpCodigo) ===
      extractCodigoFromUsername(params.aulaCodigo);

  const nameMatch =
    Boolean(params.erpNameKey && params.aulaNameKey) &&
    params.erpNameKey === params.aulaNameKey;

  if (codeMatch && nameMatch) return { verified: true, tipo: 'codigo_y_nombre' };
  if (codeMatch) return { verified: true, tipo: 'codigo' };
  if (nameMatch) return { verified: true, tipo: 'nombre' };
  return { verified: false, tipo: 'no_coincide' };
}
