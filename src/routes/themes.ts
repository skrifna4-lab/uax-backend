import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Hono } from 'hono';

export interface ThemeDescriptor {
  id: string;
  name: string;
  tagline: string;
  swatches: [string, string, string];
  modes: Array<'light' | 'dark'>;
  defaultMode: 'light' | 'dark';
  supportsWallpaper: boolean;
  defaultWallpaperUrl: string | null;
  wallpaperPresets: Array<{ id: string; label: string; value: string }>;
  cssFile: string | null;
  version: string;
}

const DEFAULT_TETO_WALLPAPER =
  'https://i.pinimg.com/736x/63/29/2c/63292c855c2395d8738fc117a79b897e.jpg';

const GLASS_PRESETS: Array<{ id: string; label: string; value: string }> = [
  { id: 'teto', label: 'Teto Cherry (Original)', value: `url("${DEFAULT_TETO_WALLPAPER}")` },
  {
    id: 'crimson-silk',
    label: 'Seda Carmesí',
    value:
      'radial-gradient(circle at 22% 18%, #e04c4e 0%, #6b1422 46%, #13050a 100%)',
  },
  {
    id: 'sakura-dusk',
    label: 'Atardecer Sakura',
    value:
      'linear-gradient(155deg, #2d0b1a 0%, #9e2a45 48%, #f4777f 100%)',
  },
  {
    id: 'midnight-violet',
    label: 'Noche Violeta',
    value:
      'radial-gradient(circle at 80% 18%, #6366f1 0%, #1e1b4b 52%, #05050f 100%)',
  },
];

export const THEME_CATALOG: ThemeDescriptor[] = [
  {
    id: 'default',
    name: 'UAX Clásico',
    tagline: 'Diseño original azul profundo de UAX',
    swatches: ['#090E1C', '#2C6AF6', '#4952E6'],
    modes: ['dark'],
    defaultMode: 'dark',
    supportsWallpaper: false,
    defaultWallpaperUrl: null,
    wallpaperPresets: [],
    cssFile: null,
    version: '1.0',
  },
  {
    id: 'v1-manga-teto',
    name: 'Manga Teto',
    tagline: 'Bordes tinta negra, papel crema y acento carmesí',
    swatches: ['#FAF8F5', '#E04C4E', '#141418'],
    modes: ['light', 'dark'],
    defaultMode: 'light',
    supportsWallpaper: false,
    defaultWallpaperUrl: null,
    wallpaperPresets: [],
    cssFile: 'v1-manga-teto.css',
    version: '2.3',
  },
  {
    id: 'v2-teto-editorial',
    name: 'Teto Editorial',
    tagline: 'Tipografía condensada de revista con crema y coral',
    swatches: ['#0C0C12', '#E04C4E', '#FAEDB7'],
    modes: ['dark', 'light'],
    defaultMode: 'dark',
    supportsWallpaper: false,
    defaultWallpaperUrl: null,
    wallpaperPresets: [],
    cssFile: 'v2-teto-editorial.css',
    version: '2.3',
  },
  {
    id: 'v3-glass-teto',
    name: 'Glass Teto',
    tagline: 'Cristal translúcido sobre fondo personalizable',
    swatches: ['#E6646A', '#FFF2F1', '#261419'],
    modes: ['dark', 'light'],
    defaultMode: 'dark',
    supportsWallpaper: true,
    defaultWallpaperUrl: DEFAULT_TETO_WALLPAPER,
    wallpaperPresets: GLASS_PRESETS,
    cssFile: 'v3-glass-teto.css',
    version: '2.3',
  },
  {
    id: 'v4-liquid-glass-teto',
    name: 'Liquid Glass',
    tagline: 'Vidrio líquido oscuro 3D con bisel y wallpaper libre',
    swatches: ['#050204', '#F0858A', '#FFD8D6'],
    modes: ['dark'],
    defaultMode: 'dark',
    supportsWallpaper: true,
    defaultWallpaperUrl: DEFAULT_TETO_WALLPAPER,
    wallpaperPresets: GLASS_PRESETS,
    cssFile: 'v4-liquid-glass-teto.css',
    version: '2.3',
  },
  {
    id: 'v5-linear-vercel',
    name: 'Linear × Vercel',
    tagline: 'Grafito OLED minimalista de alto contraste',
    swatches: ['#09090B', '#5E6AD2', '#FAFAFA'],
    modes: ['dark'],
    defaultMode: 'dark',
    supportsWallpaper: false,
    defaultWallpaperUrl: null,
    wallpaperPresets: [],
    cssFile: 'v5-linear-vercel.css',
    version: '2.3',
  },
  {
    id: 'v6-bento-modular',
    name: 'Bento Modular',
    tagline: 'Estilo Apple × Notion en tarjetas aireadas sky y teal',
    swatches: ['#F3F4F7', '#0284C7', '#0D9488'],
    modes: ['light', 'dark'],
    defaultMode: 'light',
    supportsWallpaper: false,
    defaultWallpaperUrl: null,
    wallpaperPresets: [],
    cssFile: 'v6-bento-modular.css',
    version: '2.3',
  },
  {
    id: 'v7-midnight-gold',
    name: 'Midnight & Gold',
    tagline: 'Azul universitario nocturno con acentos dorado y cristal',
    swatches: ['#0B1120', '#38BDF8', '#EAB308'],
    modes: ['dark', 'light'],
    defaultMode: 'dark',
    supportsWallpaper: false,
    defaultWallpaperUrl: null,
    wallpaperPresets: [],
    cssFile: 'v7-midnight-gold.css',
    version: '2.3',
  },
];

function getThemesDir(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  return resolve(here, '..', '..', 'public', 'themes');
}

const cssMemoryCache = new Map<string, string>();
const THEME_FILE_MAP = new Map(
  THEME_CATALOG.filter((t) => t.cssFile).map((t) => [t.cssFile!, t]),
);

export const themesRoutes = new Hono();

themesRoutes.get('/', (c) => {
  const dir = getThemesDir();
  const themes = THEME_CATALOG.map((t) => {
    let sizeBytes = 0;
    if (t.cssFile) {
      const fullPath = join(dir, t.cssFile);
      if (existsSync(fullPath)) {
        try {
          sizeBytes = statSync(fullPath).size;
        } catch {
          sizeBytes = 0;
        }
      }
    }
    return {
      id: t.id,
      name: t.name,
      tagline: t.tagline,
      swatches: t.swatches,
      modes: t.modes,
      defaultMode: t.defaultMode,
      supportsWallpaper: t.supportsWallpaper,
      defaultWallpaperUrl: t.defaultWallpaperUrl,
      wallpaperPresets: t.wallpaperPresets,
      cssUrl: t.cssFile ? `/api/v1/themes/${t.cssFile}` : null,
      version: t.version,
      sizeBytes,
    };
  });

  return c.json({ ok: true, count: themes.length, themes });
});

themesRoutes.get('/:file', (c) => {
  const file = String(c.req.param('file') || '').trim();
  const descriptor = THEME_FILE_MAP.get(file);
  if (!descriptor) {
    return c.json({ ok: false, error: 'Tema no encontrado en catálogo' }, 404);
  }

  let css = cssMemoryCache.get(file);
  if (!css) {
    const fullPath = join(getThemesDir(), file);
    if (!existsSync(fullPath)) {
      return c.json({ ok: false, error: 'Archivo CSS del tema no disponible' }, 404);
    }
    css = readFileSync(fullPath, 'utf8');
    cssMemoryCache.set(file, css);
  }

  return new Response(css, {
    status: 200,
    headers: {
      'Content-Type': 'text/css; charset=utf-8',
      'Cache-Control': 'public, max-age=3600',
    },
  });
});
