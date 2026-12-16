import { createHash } from 'node:crypto';
import * as cheerio from 'cheerio';
import { mapConcurrent } from '../lib/http-pool.ts';
import { resolveCustomCover } from './pinterest.service.ts';

const UAC_WEB_BASE = 'https://uandina.edu.pe';
const UAC_API_BASE = 'https://apiwww.uandina.edu.pe/api/uandina/sections/bolsa-laboral';
const UAC_TOKEN_TTL_MS = 10 * 60 * 1000;
const BOLSA_PAGE_TTL_MS = 15 * 60 * 1000;
const BOLSA_MONITOR_INTERVAL_MS = 30 * 60 * 1000;
const MANUAL_REFRESH_COOLDOWN_MS = 60 * 1000;

interface UacUpstreamEvent {
  id: number;
  name: string;
  description?: string | null;
  slug: string;
  published_date?: string | null;
  organizer?: string | null;
  long_description?: string | null;
  body_html?: string | null;
  addressed_to?: string | null;
  is_featured?: boolean | number;
  is_private?: boolean | number;
  imgPrimary?: { url?: string | null } | string | null;
  imgBannerDesktop?: { url?: string | null } | string | null;
  imgBannerMobile?: { url?: string | null } | string | null;
}

interface UacPagination {
  from: number;
  to: number;
  page: number;
  per_page: number;
  total: number;
  last_page: number;
}

export interface BolsaJobSummary {
  id: number;
  slug: string;
  title: string;
  company: string;
  summary: string;
  published_date: string;
  published_label: string;
  is_private: boolean;
  open_to_all: boolean;
  careers: string[];
  study_level: 'Pregrado' | 'Posgrado' | 'Pregrado / Posgrado' | 'Todos';
  cover_image: string | null;
  cover_query: string;
  logo_url: string | null;
  location: string | null;
  salary: string | null;
  deadline: string | null;
  official_url: string;
}

export interface BolsaJobDetail extends BolsaJobSummary {
  requirements: string[];
  functions: string[];
  benefits: string[];
  emails: string[];
  phones: string[];
  apply_links: string[];
  plain_body: string;
}

const CAREER_RULES: Array<{ career: string; patterns: RegExp[] }> = [
  {
    career: 'Ingeniería de Sistemas',
    patterns: [
      /ingenier[ia]+ de sistemas/,
      /sistemas e informatica/,
      /ciencias de la computacion/,
      /desarrollador|programador|software|ti\b|tecnologias de la informacion|redes|ciberseguridad|base de datos|soporte tecnico/,
    ],
  },
  {
    career: 'Ingeniería Industrial',
    patterns: [
      /ingenier[ia]+ industrial/,
      /agroindustrial|planta de produccion|gestion de calidad|logistica y operaciones|seguridad industrial|sst\b|manufactura/,
    ],
  },
  {
    career: 'Ingeniería Civil',
    patterns: [
      /ingenier[ia]+ civil/,
      /costos y presupuestos.*obra|residente de obra|estructuras civil|topografia|construccion civil|infraestructura vial/,
    ],
  },
  {
    career: 'Ingeniería Ambiental',
    patterns: [
      /ingenier[ia]+ ambiental/,
      /gestion ambiental|medio ambiente|impacto ambiental|residuos solidos|ssoma/,
    ],
  },
  {
    career: 'Arquitectura',
    patterns: [/\barquitectura\b/, /diseno arquitectonico|autocad|revit|urbanismo/],
  },
  {
    career: 'Administración',
    patterns: [
      /\badministracion\b(?!.*negocios internacionales)/,
      /administracion de empresas|gestion administrativa|talento humano|recursos humanos/,
    ],
  },
  {
    career: 'Administración de Negocios Internacionales',
    patterns: [/negocios internacionales|comercio exterior|aduanas/],
  },
  {
    career: 'Contabilidad',
    patterns: [/\bcontabilidad\b|contador|contable|tributacion|auditoria contable/],
  },
  {
    career: 'Economía',
    patterns: [/\beconomia\b|economista|analisis economico/],
  },
  {
    career: 'Finanzas',
    patterns: [/\bfinanzas\b|sector financiero|evaluacion crediticia|tesoreria|banca|microfinanzas|negocios.*banco/],
  },
  {
    career: 'Marketing',
    patterns: [/\bmarketing\b|mercadotecnia|publicidad digital|community manager|ventas comerciales/],
  },
  {
    career: 'Derecho',
    patterns: [
      /\bderecho\b|\babogad[oa]\b|ciencias juridicas|legal|juridico|jurisdiccional|secretario judicial|poder judicial|notaria/,
    ],
  },
  {
    career: 'Enfermería',
    patterns: [/\benfermeria\b|enfermer[oa]\b/],
  },
  {
    career: 'Estomatología',
    patterns: [/\bestomatologia\b|odontolog[ia]+\b|dental/],
  },
  {
    career: 'Medicina Humana',
    patterns: [/medicina humana|\bmedic[oa] cirujan[oa]\b/],
  },
  {
    career: 'Obstetricia',
    patterns: [/\bobstetricia\b|\bobstetra\b/],
  },
  {
    career: 'Psicología',
    patterns: [/\bpsicologia\b|\bpsicolog[oa]\b|bienestar universitario/],
  },
  {
    career: 'Tecnología Médica',
    patterns: [
      /tecnologia medica|tecnologo medico|fisioterapia|terapia fisica|rehabilitacion|laboratorio clinico|radiologia/,
    ],
  },
  {
    career: 'Educación',
    patterns: [/\beducacion\b|docencia inicial|primaria|secundaria|pedagogia/],
  },
  {
    career: 'Turismo',
    patterns: [
      /\bturismo\b|hoteleria|alimentos y bebidas|gastronomia|agencia de viajes|guiado turistico/,
    ],
  },
];

const JOB_QUERY_STOP_WORDS = new Set([
  'practicante',
  'practicantes',
  'profesional',
  'preprofesional',
  'pre',
  'produccion',
  'ayudante',
  'asistente',
  'auxiliar',
  'supervisor',
  'supervisora',
  'asesor',
  'asesora',
  'convocatoria',
  'programa',
  'escuela',
  'jefe',
  'jefa',
  'tecnico',
  'tecnica',
  'coordinador',
  'coordinadora',
  'analista',
  'especialista',
  'operario',
  'operaria',
  'encargado',
  'encargada',
  'personal',
  'busqueda',
  'oportunidad',
  'laboral',
  'empresa',
  'peruana',
  'privada',
  'entidad',
  'encuentra',
  'incorporar',
  'equipo',
  'puesto',
  'area',
  'para',
  'como',
  'desde',
  'hasta',
  'todo',
  'toda',
  'todos',
  'todas',
  'sac',
  'srl',
  'eirl',
  'sa',
  'cusco',
  'peru',
  'espinar',
  'sicuani',
  'anta',
  'cachimayo',
  'san',
  'jeronimo',
  'plaza',
  'armas',
  'oct2026',
  'nov2026',
  'dic2026',
  '2025',
  '2026',
  '2027',
  'del',
  'las',
  'los',
  'una',
  'uno',
  'con',
  'sin',
  'por',
]);

const PINTEREST_ACTIVITY_REWRITES: Array<{ match: RegExp; query: string }> = [
  { match: /ceramic|porcelan|marmol|listel/, query: 'ceramica artesanal taller produccion' },
  { match: /fisioterap|rehabilitacion|terapia fisica/, query: 'fisioterapia rehabilitacion clinica' },
  { match: /mibanco|finanzas|creditici|financiero|banca|procasa/, query: 'finanzas oficina corporativa moderna' },
  { match: /belmond|alimentos|bebidas|hotel|restaurante/, query: 'hotel gastronomia restaurante elegante' },
  { match: /contabil|tribut|granjas/, query: 'contabilidad escritorio auditoria financiera' },
  { match: /souvenir|tiendas|artesani|ventas/, query: 'tienda boutique artesanias andinas' },
  { match: /psicolog|bienestar/, query: 'psicologia consulta terapia oficina' },
  { match: /agroindustrial|agro|cafe|planta/, query: 'industria agroindustrial cafe laboratorio' },
  { match: /judicial|jurisdiccional|secretario|derecho|abogad/, query: 'derecho justicia oficina libros' },
  { match: /costos|presupuestos|onix|arquitect|civil|obra/, query: 'arquitectura construccion planos ingenieria' },
  { match: /sistemas|software|programador|informatic/, query: 'programacion desarrollo software tecnologia' },
  { match: /enfermer|clinic|hospital|salud|medic/, query: 'hospital medicina salud moderna' },
];

function norm(raw: string): string {
  return String(raw || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

function stripHtmlClean(html?: string | null): string {
  if (!html) return '';
  return cheerio
    .load(String(html))
    .text()
    .replace(/\s+/g, ' ')
    .trim();
}

export function extractTargetCareers(
  title: string,
  description = '',
  bodyText = '',
): {
  careers: string[];
  open_to_all: boolean;
  study_level: 'Pregrado' | 'Posgrado' | 'Pregrado / Posgrado' | 'Todos';
} {
  const haystack = norm(`${title} ${description} ${bodyText}`);
  const matched: string[] = [];

  for (const rule of CAREER_RULES) {
    if (rule.patterns.some((rx) => rx.test(haystack))) {
      matched.push(rule.career);
    }
  }

  const hasPosgrado = /\bposgrado\b|\bmaestria\b|\bdoctorado\b|\bespecialidad\b/.test(haystack);
  const hasPregrado =
    /\bpregrado\b|\bestudiantes\b|\begresados\b|\bbachiller\b|\btitulados\b/.test(haystack);
  const studyLevel: 'Pregrado' | 'Posgrado' | 'Pregrado / Posgrado' | 'Todos' =
    hasPosgrado && hasPregrado
      ? 'Pregrado / Posgrado'
      : hasPosgrado
        ? 'Posgrado'
        : hasPregrado
          ? 'Pregrado'
          : matched.length > 0
            ? 'Pregrado'
            : 'Todos';

  if (matched.length === 0) {
    return {
      careers: ['Apto para todas las carreras'],
      open_to_all: true,
      study_level: studyLevel,
    };
  }

  return {
    careers: Array.from(new Set(matched)).slice(0, 6),
    open_to_all: false,
    study_level: studyLevel,
  };
}

export function buildJobPinterestQuery(
  title: string,
  company = '',
  description = '',
): { queryKey: string; query: string; keywords: string[] } {
  const combinedNorm = norm(`${title} ${company} ${description}`);

  for (const rw of PINTEREST_ACTIVITY_REWRITES) {
    if (rw.match.test(combinedNorm)) {
      const slugPart = combinedNorm
        .replace(/[^a-z0-9\s]/g, ' ')
        .trim()
        .split(/\s+/)
        .filter((w) => w.length >= 3 && !JOB_QUERY_STOP_WORDS.has(w))
        .slice(0, 4);
      const uniqueHint = slugPart.join(' ') || rw.query;
      const digest = createHash('sha1').update(`${rw.query}|${uniqueHint}`).digest('hex').slice(0, 10);
      return {
        queryKey: `bolsa_${digest}`,
        query: rw.query,
        keywords: rw.query.split(' '),
      };
    }
  }

  const tokens = combinedNorm
    .replace(/s\.a\.c\.?|s\.r\.l\.?|e\.i\.r\.l\.?|s\.a\.?/g, ' ')
    .replace(/[^a-z\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 4 && !JOB_QUERY_STOP_WORDS.has(w));

  const keywords: string[] = [];
  for (const t of tokens) {
    if (!keywords.includes(t)) keywords.push(t);
    if (keywords.length >= 3) break;
  }

  const base = keywords.length > 0 ? keywords.join(' ') : 'trabajo oficina profesional';
  const query = `${base} fotografia estetica`;
  const digest = createHash('sha1').update(query).digest('hex').slice(0, 10);

  return {
    queryKey: `bolsa_${digest}`,
    query,
    keywords,
  };
}

function formatPublishedLabel(rawDate?: string | null): string {
  const raw = String(rawDate || '').trim();
  if (!raw) return 'Reciente';
  const m = raw.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return raw;
  const months = ['Ene', 'Feb', 'Mar', 'Abr', 'May', 'Jun', 'Jul', 'Ago', 'Sep', 'Oct', 'Nov', 'Dic'];
  const monthIdx = Math.max(0, Math.min(11, Number(m[2]) - 1));
  return `${Number(m[3])} ${months[monthIdx]} ${m[1]}`;
}

function extractSectionsFromHtml(
  longDescHtml?: string | null,
  bodyHtml?: string | null,
): {
  company: string;
  logo_url: string | null;
  requirements: string[];
  functions: string[];
  benefits: string[];
  salary: string | null;
  location: string | null;
  deadline: string | null;
  emails: string[];
  phones: string[];
  apply_links: string[];
  plain_body: string;
} {
  let company = '';
  let logoUrl: string | null = null;

  if (longDescHtml) {
    const $ld = cheerio.load(String(longDescHtml));
    const imgSrc = $ld('img').first().attr('src');
    if (imgSrc) logoUrl = imgSrc.trim();
    const strongTxt = $ld('strong').first().text().replace(/\s+/g, ' ').trim();
    if (strongTxt && strongTxt.length <= 80) company = strongTxt;
  }

  const $ = cheerio.load(String(bodyHtml || ''));
  const requirements: string[] = [];
  const functions: string[] = [];
  const benefits: string[] = [];

  $('h2, h3, h4, strong, p').each((_, el) => {
    const heading = norm($(el).text());
    let bucket: string[] | null = null;
    if (/^requisitos/.test(heading)) bucket = requirements;
    else if (/^funciones|^responsabilidades/.test(heading)) bucket = functions;
    else if (/^beneficios|^ofrecemos/.test(heading)) bucket = benefits;
    if (!bucket) return;

    const nextUl = $(el).nextAll('ul, ol').first();
    if (nextUl.length) {
      nextUl.find('li').each((__, li) => {
        const line = $(li).text().replace(/\s+/g, ' ').trim();
        if (line && !bucket!.includes(line)) bucket!.push(line);
      });
    }
  });

  const applyLinks: string[] = [];
  $('a[href]').each((_, a) => {
    const href = String($(a).attr('href') || '').trim();
    if (/^https?:\/\//i.test(href) && !applyLinks.includes(href)) {
      applyLinks.push(href);
    }
  });

  const longText = stripHtmlClean(longDescHtml);
  const bodyText = stripHtmlClean(bodyHtml);
  const fullText = [longText, bodyText].filter(Boolean).join('\n\n');

  const emails = Array.from(
    new Set(fullText.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g) || []),
  );
  const phones = Array.from(
    new Set(fullText.match(/\b9\d{2}[\s-]?\d{3}[\s-]?\d{3}\b/g) || []),
  ).map((p) => p.replace(/\s+/g, ' ').trim());

  const salaryMatch = fullText.match(/S\/\s*[\d,]+(?:\.\d{1,2})?/i);
  const salary = salaryMatch ? salaryMatch[0].replace(/\s+/g, ' ') : null;

  const deadlineMatch = fullText.match(
    /(?:hasta\s+el|hasta|cierre|postulaci[oó]n(?:\s*\(?\s*hasta)?[^:]*:)\s*([^\n.;)]+)/i,
  );
  const rawDeadline = deadlineMatch ? deadlineMatch[1]!.replace(/[()]/g, '').trim() : '';
  const cleanedDeadline = rawDeadline
    .split(/\s+(?:los interesados|para postular|enviar\s+cv|remitir\s+su|vacantes?)\b/i)[0]!
    .trim();
  const deadline = cleanedDeadline && cleanedDeadline.length <= 45 ? cleanedDeadline : cleanedDeadline.slice(0, 45).trim() || null;

  const locMatch = fullText.match(
    /(?:ubicad[oa] en|lugar[^:]*:|sede[^:]*:)\s*([^\n.;]{4,60})/i,
  );
  const location = locMatch ? locMatch[1]!.trim() : null;

  return {
    company,
    logo_url: logoUrl,
    requirements,
    functions,
    benefits,
    salary,
    location,
    deadline,
    emails,
    phones,
    apply_links: applyLinks,
    plain_body: fullText,
  };
}

export function parseBolsaUpstreamEvent(ev: UacUpstreamEvent): BolsaJobDetail {
  const title = String(ev.name || '').replace(/\s+/g, ' ').trim();
  const rawSummary = stripHtmlClean(ev.description) || stripHtmlClean(ev.long_description);
  const parsed = extractSectionsFromHtml(ev.long_description, ev.body_html);

  let company = parsed.company;
  if (!company && title.includes(' - ')) {
    company = title.split(' - ').slice(1).join(' - ').trim();
  } else if (!company && title.includes('–')) {
    company = title.split('–').slice(1).join('–').trim();
  }

  const careerInfo = extractTargetCareers(title, rawSummary, parsed.plain_body);
  const pin = buildJobPinterestQuery(title, company, rawSummary);

  return {
    id: Number(ev.id),
    slug: String(ev.slug || ev.id),
    title,
    company: company || 'Convocatoria UAC',
    summary: rawSummary.slice(0, 260),
    published_date: String(ev.published_date || ''),
    published_label: formatPublishedLabel(ev.published_date),
    is_private: Boolean(ev.is_private),
    open_to_all: careerInfo.open_to_all,
    careers: careerInfo.careers,
    study_level: careerInfo.study_level,
    cover_image: null,
    cover_query: pin.query,
    logo_url: parsed.logo_url,
    location: parsed.location,
    salary: parsed.salary,
    deadline: parsed.deadline,
    official_url: `${UAC_WEB_BASE}/noticias/${ev.slug}`,
    requirements: parsed.requirements,
    functions: parsed.functions,
    benefits: parsed.benefits,
    emails: parsed.emails,
    phones: parsed.phones,
    apply_links: parsed.apply_links,
    plain_body: parsed.plain_body,
  };
}

let cachedUacToken: { token: string; fetchedAt: number } | null = null;
const cachedPages = new Map<
  string,
  { fetchedAt: number; items: BolsaJobDetail[]; pagination: UacPagination }
>();
const userRefreshTimestamps = new Map<string, number>();
let bolsaMonitorTimer: ReturnType<typeof setInterval> | null = null;

async function fetchUacPublicToken(force = false): Promise<string> {
  if (!force && cachedUacToken && Date.now() - cachedUacToken.fetchedAt < UAC_TOKEN_TTL_MS) {
    return cachedUacToken.token;
  }
  const res = await fetch(`${UAC_WEB_BASE}/api/get-token`, {
    headers: { Accept: 'application/json' },
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) {
    throw new Error(`No se pudo obtener token público UAC (HTTP ${res.status})`);
  }
  const json = (await res.json()) as { token?: string };
  if (!json?.token) {
    throw new Error('Token público UAC vacío.');
  }
  cachedUacToken = { token: json.token, fetchedAt: Date.now() };
  return json.token;
}

async function fetchBolsaPageUpstream(
  page: number,
  search = '',
): Promise<{ items: BolsaJobDetail[]; pagination: UacPagination }> {
  const safePage = Math.max(1, Math.min(25, Math.trunc(page || 1)));
  const cleanSearch = search.trim();
  const qs = new URLSearchParams({
    page: String(safePage),
    search: cleanSearch,
    id_menu_item: 'servicios',
    direction: 'future',
    all_month: 'false',
  });
  const url = `${UAC_API_BASE}?${qs.toString()}`;

  let token = await fetchUacPublicToken(false);
  let res = await fetch(url, {
    headers: {
      Authorization: `Bearer ${token}`,
      Origin: UAC_WEB_BASE,
      Referer: `${UAC_WEB_BASE}/`,
      Accept: 'application/json',
    },
    signal: AbortSignal.timeout(12_000),
  });

  if (res.status === 401) {
    token = await fetchUacPublicToken(true);
    res = await fetch(url, {
      headers: {
        Authorization: `Bearer ${token}`,
        Origin: UAC_WEB_BASE,
        Referer: `${UAC_WEB_BASE}/`,
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(12_000),
    });
  }

  if (!res.ok) {
    throw new Error(`Bolsa Laboral UAC respondió HTTP ${res.status}`);
  }

  const payload = (await res.json()) as {
    data?: {
      sections?: Array<{
        type?: { key_name?: string };
        data?: { events?: UacUpstreamEvent[]; pagination?: UacPagination };
      }>;
    };
  };

  const sec = (payload?.data?.sections || []).find((s) => s?.type?.key_name === 'noticias');
  const rawEvents = Array.isArray(sec?.data?.events) ? sec!.data!.events! : [];
  const pagination: UacPagination = sec?.data?.pagination || {
    from: 1,
    to: rawEvents.length,
    page: safePage,
    per_page: 10,
    total: rawEvents.length,
    last_page: 1,
  };

  const items = rawEvents.map(parseBolsaUpstreamEvent);

  // Resolver portadas Pinterest inteligentes sin repetir imágenes dentro de la misma página
  const usedCovers = new Set<string>();
  const coverResolution = mapConcurrent(items, 3, async (item) => {
    const keySuffix = createHash('sha1').update(item.slug).digest('hex').slice(0, 6);
    const pin = buildJobPinterestQuery(item.title, item.company, item.summary);
    const cover = await resolveCustomCover(`${pin.queryKey}_${keySuffix}`, pin.query, usedCovers).catch(
      () => null,
    );
    if (cover) {
      usedCovers.add(cover);
      item.cover_image = cover;
    }
  });

  await Promise.race([
    coverResolution,
    new Promise<void>((resolve) => setTimeout(resolve, 4_500)),
  ]);

  return { items, pagination };
}

function toSummary(item: BolsaJobDetail): BolsaJobSummary {
  const { requirements: _r, functions: _f, benefits: _b, emails: _e, phones: _p, apply_links: _a, plain_body: _pb, ...summary } = item;
  return summary;
}

export async function listBolsaLaboral(
  idUser: string,
  options?: {
    page?: number;
    limit?: number;
    search?: string;
    career?: string;
    refresh?: boolean;
  },
) {
  const page = Math.max(1, Math.trunc(options?.page || 1));
  const limit = Math.max(1, Math.min(10, Math.trunc(options?.limit || 6)));
  const search = (options?.search || '').trim();
  const careerFilter = norm(options?.career || '');
  const wantRefresh = options?.refresh === true;

  const cacheKey = `${page}:${norm(search)}`;
  const cached = cachedPages.get(cacheKey);
  const now = Date.now();
  let cooldownRemaining = 0;

  let shouldFetch = !cached || now - cached.fetchedAt >= BOLSA_PAGE_TTL_MS;
  if (wantRefresh) {
    const lastManual = userRefreshTimestamps.get(idUser) || 0;
    const elapsed = now - lastManual;
    if (elapsed < MANUAL_REFRESH_COOLDOWN_MS && cached) {
      cooldownRemaining = Math.ceil((MANUAL_REFRESH_COOLDOWN_MS - elapsed) / 1000);
      shouldFetch = false;
    } else {
      userRefreshTimestamps.set(idUser, now);
      shouldFetch = true;
    }
  }

  let data = cached;
  if (shouldFetch || !data) {
    try {
      const fresh = await fetchBolsaPageUpstream(page, search);
      data = { fetchedAt: Date.now(), ...fresh };
      cachedPages.set(cacheKey, data);
    } catch (err) {
      if (!data) throw err;
    }
  }

  let items = data.items;
  if (careerFilter && careerFilter !== 'todas') {
    items = items.filter(
      (it) =>
        it.open_to_all ||
        it.careers.some((c) => norm(c).includes(careerFilter) || careerFilter.includes(norm(c))),
    );
  }

  const sliced = items.slice(0, limit).map(toSummary);
  const hasMore = page < Number(data.pagination.last_page || 1);

  return {
    items: sliced,
    page,
    per_page: limit,
    total: Number(data.pagination.total || items.length),
    last_page: Number(data.pagination.last_page || 1),
    has_more: hasMore,
    next_page: hasMore ? page + 1 : null,
    cached_at: new Date(data.fetchedAt).toISOString(),
    cooldown_remaining_seconds: cooldownRemaining,
  };
}

export async function getBolsaLaboralDetail(slugInput: string): Promise<BolsaJobDetail> {
  const slug = String(slugInput || '').trim().replace(/^\/+|\/+$/g, '');
  if (!slug || /[^a-zA-Z0-9_-]/.test(slug)) {
    throw new Error('Identificador de convocatoria inválido.');
  }

  for (const pageEntry of cachedPages.values()) {
    const match = pageEntry.items.find((it) => it.slug === slug);
    if (match) return match;
  }

  // Fallback SSR directo a uandina.edu.pe/noticias/<slug>
  const res = await fetch(`${UAC_WEB_BASE}/noticias/${encodeURIComponent(slug)}`, {
    headers: { Accept: 'text/html' },
    signal: AbortSignal.timeout(12_000),
  });
  if (!res.ok) {
    throw new Error(`No se pudo cargar la convocatoria (HTTP ${res.status})`);
  }
  const html = await res.text();
  const $ = cheerio.load(html);
  $('header, nav, footer, script, style').remove();
  const title = $('h1, h2').first().text().replace(/\s+/g, ' ').trim() || slug;
  const bodyText = $('main, article, body').first().text().replace(/\s+/g, ' ').trim();
  const careerInfo = extractTargetCareers(title, '', bodyText);
  const pin = buildJobPinterestQuery(title, '', bodyText);
  const keySuffix = createHash('sha1').update(slug).digest('hex').slice(0, 6);
  const cover = await resolveCustomCover(`${pin.queryKey}_${keySuffix}`, pin.query).catch(() => null);

  const emails = Array.from(
    new Set(bodyText.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g) || []),
  );
  const phones = Array.from(
    new Set(bodyText.match(/\b9\d{2}[\s-]?\d{3}[\s-]?\d{3}\b/g) || []),
  ).map((p) => p.replace(/\s+/g, ' ').trim());

  return {
    id: 0,
    slug,
    title,
    company: title.includes(' - ') ? title.split(' - ').slice(1).join(' - ').trim() : 'Convocatoria UAC',
    summary: bodyText.slice(0, 260),
    published_date: '',
    published_label: 'Convocatoria UAC',
    is_private: /inicia sesi[oó]n con tu correo institucional/i.test(bodyText),
    open_to_all: careerInfo.open_to_all,
    careers: careerInfo.careers,
    study_level: careerInfo.study_level,
    cover_image: cover,
    cover_query: pin.query,
    logo_url: null,
    location: null,
    salary: null,
    deadline: null,
    official_url: `${UAC_WEB_BASE}/noticias/${slug}`,
    requirements: [],
    functions: [],
    benefits: [],
    emails,
    phones,
    apply_links: [],
    plain_body: bodyText.slice(0, 4000),
  };
}

export function startBolsaMonitorScheduler(): void {
  if (bolsaMonitorTimer) return;
  bolsaMonitorTimer = setInterval(() => {
    void fetchBolsaPageUpstream(1, '')
      .then((fresh) => {
        cachedPages.set('1:', { fetchedAt: Date.now(), ...fresh });
      })
      .catch(() => {});
  }, BOLSA_MONITOR_INTERVAL_MS);
}

export function stopBolsaMonitorScheduler(): void {
  if (bolsaMonitorTimer) {
    clearInterval(bolsaMonitorTimer);
    bolsaMonitorTimer = null;
  }
}
