import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

interface ModeTokens {
  stage: string;
  screenBg: string;
  screenImage?: string;
  screenSize?: string;
  ink: string;
  soft: string;
  faint: string;
  onBgInk: string;
  onBgSoft: string;
  onBgShadow: string;
  card: string;
  cardStrong: string;
  tile: string;
  tileHover: string;
  dock: string;
  dockItem: string;
  dockActiveBg: string;
  dockActiveInk: string;
  topbarBg: string;
  border: string;
  borderStrong: string;
  shadow: string;
  dockShadow: string;
  accent: string;
  accentInk: string;
  accentSoft: string;
  accentBorder: string;
  highlightInk: string;
  highlightSoft: string;
  btnBg: string;
  btnInk: string;
  btnBorder: string;
  btnShadow: string;
  ghostBg: string;
  ghostInk: string;
  ghostBorder: string;
  okInk: string;
  okBg: string;
  okBorder: string;
  warnInk: string;
  warnBg: string;
  warnBorder: string;
  dangerInk: string;
  dangerBg: string;
  dangerBorder: string;
  infoInk: string;
  infoBg: string;
  infoBorder: string;
  backdropBlur?: string;
  backdropStrongBlur?: string;
  backdropDockBlur?: string;
  wallpaperVeil?: string;
  wallpaperFilter?: string;
  radiusCard: string;
  radiusTile: string;
  radiusBtn: string;
  radiusDock: string;
  patternOpacity: string;
}

interface ThemeSpec {
  id: string;
  label: string;
  fontImport?: string;
  fontBody?: string;
  fontDisplay?: string;
  supportsWallpaper?: boolean;
  defaultWallpaperUrl?: string;
  defaultMode: 'light' | 'dark';
  modes: Partial<Record<'light' | 'dark', ModeTokens>>;
  extraCss?: string;
}

const DEFAULT_TETO_WALLPAPER =
  'https://i.pinimg.com/736x/63/29/2c/63292c855c2395d8738fc117a79b897e.jpg';

const V4_WALLPAPER_IMG = `url("${DEFAULT_TETO_WALLPAPER}")`;

function tokenBlock(m: ModeTokens): string {
  return `
  --t-stage: ${m.stage};
  --t-screen-bg: ${m.screenBg};
  --t-screen-img: ${m.screenImage || 'none'};
  --t-screen-size: ${m.screenSize || 'auto'};
  --t-ink: ${m.ink};
  --t-soft: ${m.soft};
  --t-faint: ${m.faint};
  --t-on-bg-ink: ${m.onBgInk};
  --t-on-bg-soft: ${m.onBgSoft};
  --t-on-bg-shadow: ${m.onBgShadow};
  --t-card: ${m.card};
  --t-card-strong: ${m.cardStrong};
  --t-tile: ${m.tile};
  --t-tile-hover: ${m.tileHover};
  --t-dock: ${m.dock};
  --t-dock-item: ${m.dockItem};
  --t-dock-active-bg: ${m.dockActiveBg};
  --t-dock-active-ink: ${m.dockActiveInk};
  --t-topbar-bg: ${m.topbarBg};
  --t-border: ${m.border};
  --t-border-strong: ${m.borderStrong};
  --t-shadow: ${m.shadow};
  --t-dock-shadow: ${m.dockShadow};
  --t-accent: ${m.accent};
  --t-accent-ink: ${m.accentInk};
  --t-accent-soft: ${m.accentSoft};
  --t-accent-border: ${m.accentBorder};
  --t-hi-ink: ${m.highlightInk};
  --t-hi-soft: ${m.highlightSoft};
  --t-btn-bg: ${m.btnBg};
  --t-btn-ink: ${m.btnInk};
  --t-btn-border: ${m.btnBorder};
  --t-btn-shadow: ${m.btnShadow};
  --t-ghost-bg: ${m.ghostBg};
  --t-ghost-ink: ${m.ghostInk};
  --t-ghost-border: ${m.ghostBorder};
  --t-ok-ink: ${m.okInk};
  --t-ok-bg: ${m.okBg};
  --t-ok-border: ${m.okBorder};
  --t-warn-ink: ${m.warnInk};
  --t-warn-bg: ${m.warnBg};
  --t-warn-border: ${m.warnBorder};
  --t-danger-ink: ${m.dangerInk};
  --t-danger-bg: ${m.dangerBg};
  --t-danger-border: ${m.dangerBorder};
  --t-info-ink: ${m.infoInk};
  --t-info-bg: ${m.infoBg};
  --t-info-border: ${m.infoBorder};
  --t-blur: ${m.backdropBlur || 'none'};
  --t-blur-strong: ${m.backdropStrongBlur || 'none'};
  --t-blur-dock: ${m.backdropDockBlur || 'none'};
  --t-veil: ${m.wallpaperVeil || 'transparent'};
  --t-wp-filter: ${m.wallpaperFilter || 'none'};
  --t-radius-card: ${m.radiusCard};
  --t-radius-tile: ${m.radiusTile};
  --t-radius-btn: ${m.radiusBtn};
  --t-radius-dock: ${m.radiusDock};
  --t-pattern-op: ${m.patternOpacity};`;
}

function compileThemeCss(spec: ThemeSpec): string {
  const id = spec.id;
  const s = (sub: string) => `:is(html[data-uax-theme="${id}"], .uax-preview-stage[data-uax-theme="${id}"]) ${sub}`;
  const defaultTokens = spec.modes[spec.defaultMode]!;
  const altMode: 'light' | 'dark' = spec.defaultMode === 'dark' ? 'light' : 'dark';
  const altTokens = spec.modes[altMode];

  const lines: string[] = [];
  lines.push(`/* ${spec.label} — UAX Theme Engine v2.0 (All-Pages Unified Pack) */`);
  if (spec.fontImport) {
    lines.push(spec.fontImport);
  }

  lines.push(`
:is(html[data-uax-theme="${id}"], .uax-preview-stage[data-uax-theme="${id}"]) {${tokenBlock(defaultTokens)}
  --t-font-body: ${spec.fontBody || "'Plus Jakarta Sans', 'Inter', system-ui, sans-serif"};
  --t-font-display: ${spec.fontDisplay || "'Plus Jakarta Sans', 'Inter', system-ui, sans-serif"};
}`);

  if (altTokens) {
    lines.push(`
:is(html[data-uax-theme="${id}"][data-uax-mode="${altMode}"], .uax-preview-stage[data-uax-theme="${id}"][data-uax-mode="${altMode}"]) {${tokenBlock(altTokens)}
}`);
  }

  lines.push(`
html[data-uax-theme="${id}"] body,
.uax-preview-stage[data-uax-theme="${id}"] {
  background-color: var(--t-screen-bg) !important;
  background-image: var(--t-screen-img) !important;
  background-size: var(--t-screen-size) !important;
  color: var(--t-ink) !important;
  font-family: var(--t-font-body) !important;
}
html[data-uax-theme="${id}"] {
  background-color: var(--t-stage) !important;
  color: var(--t-ink) !important;
}`);

  if (spec.supportsWallpaper) {
    lines.push(`
html[data-uax-theme="${id}"] #uax-theme-wallpaper {
  display: block !important;
  background-image: var(--uax-wallpaper-url, ${V4_WALLPAPER_IMG}) !important;
  filter: var(--t-wp-filter) !important;
}
html[data-uax-theme="${id}"] #uax-theme-wallpaper::after {
  content: '';
  position: fixed;
  inset: 0;
  background: var(--t-veil);
  pointer-events: none;
}
.uax-preview-stage[data-uax-theme="${id}"] .uax-preview-wallpaper {
  display: block !important;
  background-image: var(--uax-wallpaper-url, ${V4_WALLPAPER_IMG}) !important;
  filter: var(--t-wp-filter) !important;
}
.uax-preview-stage[data-uax-theme="${id}"] .uax-preview-wallpaper::after {
  content: '';
  position: absolute;
  inset: 0;
  background: var(--t-veil);
  pointer-events: none;
}
${s('.app-shell')} {
  background: transparent !important;
  position: relative;
  z-index: 2;
}`);
  } else {
    lines.push(`
html[data-uax-theme="${id}"] #uax-theme-wallpaper,
.uax-preview-stage[data-uax-theme="${id}"] .uax-preview-wallpaper {
  display: none !important;
}
${s('.app-shell')} {
  background: transparent !important;
  color: var(--t-ink) !important;
  position: relative;
  z-index: 2;
}`);
  }

  lines.push(`
/* ===== HEADERS & TOPBARS (Siempre estáticos, jamás fixed sobre status bar) ===== */
${s('.app-header')} {
  position: relative !important;
  padding: 10px 13px !important;
  border-radius: var(--t-radius-card) !important;
  background: var(--t-card) !important;
  backdrop-filter: var(--t-blur) !important;
  -webkit-backdrop-filter: var(--t-blur) !important;
  border: var(--t-border) !important;
  box-shadow: var(--t-shadow) !important;
  color: var(--t-ink) !important;
}
${s(':is(.course-topbar, .act-topbar, .module-head)')} {
  position: relative !important;
  top: auto !important;
  background: var(--t-topbar-bg) !important;
  backdrop-filter: var(--t-blur) !important;
  -webkit-backdrop-filter: var(--t-blur) !important;
  border-radius: var(--t-radius-card) !important;
  padding: 10px 12px !important;
  margin-bottom: 12px !important;
  border: ${spec.supportsWallpaper ? '1px solid rgba(255, 255, 255, 0.14)' : 'var(--t-border)'} !important;
}
${s('.module-head')} {
  background: transparent !important;
  border: none !important;
  backdrop-filter: none !important;
  -webkit-backdrop-filter: none !important;
  padding: 0 !important;
  border-radius: 0 !important;
}
${s('.app-header__sub')},
${s('.course-topbar__eyebrow')},
${s('.act-topbar__eyebrow')} {
  color: var(--t-accent-ink) !important;
  font-weight: 800 !important;
}
${s('.app-header__name')},
${s('.course-topbar__name')},
${s('.act-topbar__name')} {
  font-family: var(--t-font-display) !important;
  color: var(--t-ink) !important;
  text-shadow: none !important;
}
${s('.module-head__title')} {
  font-family: var(--t-font-display) !important;
  color: ${spec.supportsWallpaper ? 'var(--t-on-bg-ink)' : 'var(--t-ink)'} !important;
  ${spec.supportsWallpaper ? 'text-shadow: var(--t-on-bg-shadow) !important;' : ''}
}
${s('.module-head__sub')} {
  color: ${spec.supportsWallpaper ? 'var(--t-on-bg-soft)' : 'var(--t-soft)'} !important;
  ${spec.supportsWallpaper ? 'text-shadow: var(--t-on-bg-shadow) !important;' : ''}
}
${s('.app-header__avatar-wrap')},
${s('.mp-avatar-ring')} {
  background: var(--t-btn-bg) !important;
}
${s(':is(.app-header__icon-btn--bell, .app-header__icon-btn--cfg, .course-topbar__back, .act-topbar__back, .act-refresh-btn, .ct-icon-btn, .module-head__back)')} {
  background: var(--t-tile) !important;
  border: var(--t-border) !important;
  color: var(--t-ink) !important;
}
${s(':is(.app-header__icon-btn--live, .ct-icon-btn--live)')} {
  background: var(--t-btn-bg) !important;
  border: var(--t-btn-border) !important;
  color: var(--t-btn-ink) !important;
  box-shadow: var(--t-btn-shadow) !important;
}
${s(':is(.app-header__icon-btn svg, .course-topbar__back svg, .act-topbar__back svg, .act-refresh-btn svg, .ct-icon-btn svg, .module-head__back svg)')} {
  color: inherit !important;
  stroke: currentColor !important;
}

/* ===== SUPERFICIES MAESTRAS DE TARJETA (TODAS LAS PÁGINAS) ===== */
${s(`:is(
  .next-class-card, .urgent-banner, .activity-card, .update-banner, .task-card,
  .courses-search, .course-card, .course-card--blue, .course-card--purple, .course-card--emerald, .course-card--charcoal,
  .course-hero, .course-hero--emerald, .course-hero--blue, .course-hero--purple, .course-hero--charcoal,
  .course-urgent, .ct-gen-card, .ct-unit-card, .ct-cat-card, .ct-user-grade-card, .ct-grade-item, .ct-search, .ct-part-card, .ct-comp-item, .ct-skeleton,
  .act-loading, .act-hero, .act-hero--resource, .act-hero--rubric, .act-hero--reference, .act-hero--upload,
  .act-card, .act-table-card, .act-existing-card, .act-viewer-card, .act-dl-prompt, .act-watch-live-card, .act-rubric-card,
  .schedule-card,
  .mp-hero-card, .mp-update-card, .mp-stat-card, .mp-shortcut,
  .cfg-update-card, .cfg-moodle-card, .cfg-row, .cfg-cat-card, .cfg-account-card, .cfg-quick-tile, .avp-card, .profile-modern,
  .grades-summary, .grade-card, .att-card, .watches-box, .task-row-card, .notes-card, .notes-item,
  .survey-card, .sv-teacher, .sv-q-card, .ai-hero, .ai-msg--bot,
  .upd-status-card, .upd-release-card, .upd-settings-card,
  .bl-card, .bl-search, .pf-wizard-bar
)`)} {
  background: var(--t-card) !important;
  background-color: transparent !important;
  background-image: none !important;
  backdrop-filter: var(--t-blur) !important;
  -webkit-backdrop-filter: var(--t-blur) !important;
  border: var(--t-border) !important;
  box-shadow: var(--t-shadow) !important;
  color: var(--t-ink) !important;
  border-radius: var(--t-radius-card) !important;
}
/* Reaplicar background completo con !important (porque background-image:none arriba resetearía degradados en var(--t-card)) */
${s(`:is(
  .next-class-card, .urgent-banner, .activity-card, .update-banner, .task-card,
  .courses-search, .course-card, .course-card--blue, .course-card--purple, .course-card--emerald, .course-card--charcoal,
  .course-hero, .course-hero--emerald, .course-hero--blue, .course-hero--purple, .course-hero--charcoal,
  .course-urgent, .ct-gen-card, .ct-unit-card, .ct-cat-card, .ct-user-grade-card, .ct-grade-item, .ct-search, .ct-part-card, .ct-comp-item, .ct-skeleton,
  .act-loading, .act-hero, .act-hero--resource, .act-hero--rubric, .act-hero--reference, .act-hero--upload,
  .act-card, .act-table-card, .act-existing-card, .act-viewer-card, .act-dl-prompt, .act-watch-live-card, .act-rubric-card,
  .schedule-card,
  .mp-hero-card, .mp-update-card, .mp-stat-card, .mp-shortcut,
  .cfg-update-card, .cfg-moodle-card, .cfg-row, .cfg-cat-card, .cfg-account-card, .cfg-quick-tile, .avp-card, .profile-modern,
  .grades-summary, .grade-card, .att-card, .watches-box, .task-row-card, .notes-card, .notes-item,
  .survey-card, .sv-teacher, .sv-q-card, .ai-hero, .ai-msg--bot,
  .upd-status-card, .upd-release-card, .upd-settings-card,
  .bl-card, .bl-search, .pf-wizard-bar
)`)} {
  background: var(--t-card) !important;
}
${s(':is(.uax-sheet, .cfg-sheet, .upd-modal-card, .wp-crop-modal, .avp-preview-sheet, .urgent-sheet, .notif-sheet, .fab-menu-arc, .bl-detail-sheet, .imgpdf-modal)')} {
  background: var(--t-card-strong) !important;
  backdrop-filter: var(--t-blur-strong) !important;
  -webkit-backdrop-filter: var(--t-blur-strong) !important;
  border: var(--t-border-strong) !important;
  box-shadow: var(--t-shadow) !important;
  color: var(--t-ink) !important;
  border-radius: var(--t-radius-card) !important;
}
${s(':is(.course-card__pattern, .course-hero__pattern, .activity-card__watermark)')} {
  opacity: var(--t-pattern-op) !important;
}

/* ===== SUB-BLOQUES INTERIORES / TILES ANIDADOS ===== */
${s(`:is(
  .course-hero__teacher-card, .ct-act-row, .ct-act-empty, .ct-unit-num, .ct-user-avg-box,
  .act-date-box, .act-status-strip, .act-ref-file, .act-file-badge, .act-grade-box, .act-grader-box,
  .act-file-row, .act-dropzone, .act-edit-hint, .act-viewer-bar, .act-dl-prompt__badge, .act-watch-status-box,
  .act-rubric-crit, .act-rubric-level, .act-rubric-remark,
  .cfg-tile, .cfg-db-metric, .cfg-mcp-pre, .cfg-cookie-item, .cfg-moodle-cookie-row input, .cfg-moodle-trace, .cfg-cat-row__icon,
  .upd-modal-compare, .avp-slider-box, .avp-pin-row,
  .grade-ap-cell, .watch-row, .notes-card textarea, .sv-mode, .sv-q-select, .ai-input-bar input,
  .pf-control, .pf-locked-field, .pf-preview-box, .upd-toggle-row, .upd-portal-row, .avp-toggle-row, .avp-select, .avp-mode-wrap,
  .fab-menu-item, .imgpdf-box, .imgpdf-item
)`)} {
  background: var(--t-tile) !important;
  border: var(--t-border) !important;
  color: var(--t-ink) !important;
  border-radius: var(--t-radius-tile) !important;
}
${s('.act-dropzone')} {
  border-style: dashed !important;
}
${s('.act-btn')} {
  min-height: 48px !important;
  padding: 12px 18px !important;
  line-height: 1.25 !important;
}
${s('.act-watch-live-pill, .act-rubric-level.is-checked')} {
  background: var(--t-ok-bg) !important;
  color: var(--t-ok-ink) !important;
  border: 1px solid var(--t-ok-border) !important;
}
${s('.act-watch-source-pill')} {
  background: var(--t-accent-soft) !important;
  color: var(--t-accent-ink) !important;
  border: 1px solid var(--t-accent-border) !important;
}
${s('.cfg-moodle-trace summary')} {
  color: var(--t-accent-ink) !important;
}
${s('input[type="checkbox"], input[type="radio"], input[type="range"]')} {
  accent-color: var(--t-accent) !important;
}
${s('.avp-mini-link, .upd-modal-arrow, .upd-modal-new-ver')} {
  color: var(--t-accent-ink) !important;
}
${s('.upd-modal-icon')} {
  background: var(--t-accent-soft) !important;
  border-color: var(--t-accent-border) !important;
  color: var(--t-accent-ink) !important;
}
${s('.upd-modal-bar span')} {
  background: var(--t-accent) !important;
}
${s('.task-card__due-badge')} {
  white-space: nowrap !important;
  padding: 5px 11px !important;
  line-height: 1.15 !important;
  flex-shrink: 0 !important;
}
${s('.task-card__type')} {
  padding: 5px 10px !important;
  line-height: 1.2 !important;
}
${s('.urgent-banner__btn')} {
  white-space: nowrap !important;
  padding: 9px 14px !important;
  flex-shrink: 0 !important;
}
${s(':is(.cfg-moodle-btn, .cfg-upd-btn)')} {
  padding: 10px 14px !important;
  line-height: 1.25 !important;
}
${s('.cfg-cat-group-label')} {
  color: ${spec.supportsWallpaper ? 'var(--t-on-bg-soft)' : 'var(--t-faint)'} !important;
  ${spec.supportsWallpaper ? 'text-shadow: var(--t-on-bg-shadow) !important;' : ''}
}
${s('.cfg-cat-row')} {
  border-bottom: var(--t-border) !important;
}
${s('.cfg-cat-row:last-child')} {
  border-bottom: none !important;
}

/* ===== TEXTOS Y JERARQUÍA DE CONTRASTE (ADIÓS BLANCO SOBRE BLANCO) ===== */
${s(`:is(
  .course-card__name, .course-hero__title, .ch-teacher-info strong, .cu-text h2, .ct-section-head h2, .ct-gen-mid strong, .ct-unit-head-text h3,
  .ct-act-left strong, .ct-cat-info strong, .ct-cat-item__top strong, .ct-user-grade-info strong, .ct-user-avg-box strong,
  .ct-grade-item__left h3, .ct-part-mid strong, .ct-comp-item,
  .act-hero__title, .act-card h3, .act-card__eyebrow, .act-date-box strong, .act-status-strip strong,
  .act-ref-file__meta strong, .act-grade-head h3, .act-grade-box strong, .act-grader-info strong,
  .act-table-head h3, .act-divide-row strong, .act-file-row__info strong, .act-upload-head h3,
  .act-dropzone strong, .act-dl-prompt h4, .act-dl-prompt__name, .act-dl-status-bar strong,
  .schedule-card__info strong,
  .mp-fullname, .mp-update-card__info strong, .mp-stat-card strong, .mp-shortcut strong,
  .cfg-update-card__title-row strong, .cfg-moodle-card__head strong, .cfg-tile strong, .cfg-row strong, .cfg-db-metric strong,
  .cfg-cat-row strong, .cfg-quick-tile span, .cfg-account-name, .cfg-sheet-title, .upd-modal-title, .upd-modal-ver strong, .wp-crop-title,
  .avp-head h3, .avp-toggle-row strong, .avp-label, .profile-modern__title, .pf-label,
  .grades-summary strong, .grade-card h2, .grade-ap-cell__prom, .att-card__head h2,
  .task-row-card h2, .survey-card h2, .sv-teacher strong, .sv-q-card p, .ai-msg--bot,
  .upd-status-card__meta strong, .upd-release-card__head h2, .upd-toggle-row strong,
  .task-sheet__title, .urgent-banner__title, .next-class-card__course, .activity-card__title, .task-card__footer strong, .cs-sec__title
)`)} {
  color: var(--t-ink) !important;
}

${s(`:is(
  .course-card__prof, .course-card__hours, .courses-search, .courses-search input::placeholder,
  .ch-teacher-info span, .ch-progress-head, .cu-text p, .ct-gen-mid span, .ct-act-left span, .ct-cat-info span, .ct-cat-item small,
  .ct-cat-item__foot, .ct-user-grade-info span, .ct-user-avg-box span, .ct-grade-score small, .ct-grade-item__foot, .ct-part-mail, .ct-unit-chev,
  .act-loading, .act-chip-muted, .act-date-box span, .act-status-strip span, .act-sublabel, .act-instructions,
  .act-ref-file__meta span, .act-grade-box span, .act-grader-info span, .act-grader-info small, .act-table-head span,
  .act-divide-row span, .act-file-row__info small, .act-upload-head p, .act-dropzone span, .act-edit-hint,
  .act-dl-prompt__sub, .act-dl-status-bar small, .act-viewer-bar,
  .sch-meta, .schedule-card, .schedule-card__info span,
  .mp-email, .mp-update-card__info p, .mp-stat-card span, .mp-shortcut span,
  .cfg-update-card__info p, .cfg-moodle-card__head p, .cfg-tile span, .cfg-row span, .cfg-db-metric span, .cfg-moodle-meta, .cfg-moodle-trace,
  .cfg-cat-row p, .cfg-account-kicker, .upd-modal-sub, .upd-modal-ver span, .upd-modal-stats, .avp-slider-lbl, .wp-crop-hint,
  .avp-sub, .avp-toggle-row span, .avp-mode-single, .profile-modern__sub, .pf-preview-box__text,
  .grades-summary p, .grade-card__teacher, .grade-card__score-lbl, .grade-ap-cell__title, .grade-ap-cell__pa, .grade-card__foot, .grade-formula,
  .att-card__sub, .tasks-summary, .task-row-card p, .survey-card p, .sv-teacher p, .upd-checked, .upd-release-card__date, .upd-release-card__size, .upd-changelog, .upd-toggle-row p,
  .urgent-banner__due, .urgent-banner__meta, .urgent-banner__format, .next-class-card__label, .activity-card__meta-top, .task-card__date, .uax-muted, .notif-sheet__item p
)`)} {
  color: var(--t-soft) !important;
}

${s(`:is(
  .section-head__title, .ct-section-head span, .act-hero__top, .sch-meta
)`)} {
  color: ${spec.supportsWallpaper ? 'var(--t-on-bg-ink)' : 'var(--t-ink)'} !important;
  ${spec.supportsWallpaper ? 'text-shadow: var(--t-on-bg-shadow) !important;' : ''}
}
${s(':is(.section-head__link, .ct-link-btn)')} {
  color: ${spec.supportsWallpaper ? 'var(--t-on-bg-ink)' : 'var(--t-accent-ink)'} !important;
  ${spec.supportsWallpaper ? 'text-shadow: var(--t-on-bg-shadow) !important;' : ''}
}
${s('.courses-search input')},
${s('.ct-search input')},
${s('.ai-input-bar input')},
${s(':is(.grades-sem-select, .att-sem-select)')} {
  color: var(--t-ink) !important;
  background: transparent !important;
}
${s(':is(.grades-sem-select, .att-sem-select)')} {
  background: var(--t-card) !important;
  border: var(--t-border) !important;
}
${s('.courses-search svg')},
${s('.ct-search svg')},
${s('.course-card__prof svg')},
${s('.mp-shortcut svg')},
${s('.mp-update-card__icon svg')},
${s('.act-hero__icon svg')},
${s('.ct-gen-icon svg')},
${s('.ct-cat-icon svg')} {
  color: var(--t-accent-ink) !important;
  stroke: currentColor !important;
}

/* ===== BADGES, PILLS & CHIPS ===== */
${s(`:is(
  .course-card__pct, .ch-pill--sec, .ch-teacher-avatar, .ch-progress-pill,
  .ct-unit-tag, .ct-gen-ver, .course-card__ver, .ct-mod-pill, .ct-user-circle,
  .act-badge, .act-chip-muted, .act-upload-count,
  .schedule-card__time, .mp-code-pill, .cfg-version-pill, .cfg-moodle-pill, .avp-pill, .module-head__badge,
  .grade-card__code, .att-card__code, .task-row-card__course, .survey-card__tag, .upd-pill, .upd-release-card__tag,
  .urgent-banner__badge, .cu-badge, .activity-chip, .task-card__course-pill
)`)} {
  background: var(--t-accent-soft) !important;
  border: 1px solid var(--t-accent-border) !important;
  color: var(--t-accent-ink) !important;
}
${s(':is(.course-hero__school, .act-hero__kicker, .cu-format)')} {
  background: transparent !important;
  border: none !important;
  color: var(--t-accent-ink) !important;
}
${s(':is(.course-card__badge, .act-hero__icon, .ct-gen-icon, .ct-cat-icon, .mp-update-card__icon, .upd-status-card__icon, .next-class-card__icon)')} {
  background: var(--t-tile) !important;
  border: var(--t-border) !important;
  color: var(--t-accent-ink) !important;
}
${s(':is(.ch-pill--live, .mp-conn-pill.is-ok, .cfg-moodle-pill.is-ok, .act-pill-saved, .act-pill-dl-ok, .upd-pill--ok, .ct-cat-status.is-ok)')} {
  background: var(--t-ok-bg) !important;
  border: 1px solid var(--t-ok-border) !important;
  color: var(--t-ok-ink) !important;
}
${s('.schedule-card__day')} {
  background: transparent !important;
  border: none !important;
  padding: 0 !important;
  color: var(--t-ok-ink) !important;
}
${s(':is(.act-date-box strong.is-amber, .att-risk-pill.is-warn, .upd-pill--warn, .grade-card__score.is-warn)')} {
  background: var(--t-warn-bg) !important;
  color: var(--t-warn-ink) !important;
}
${s(':is(.act-pill-remove, .att-risk-pill.is-danger, .cu-due, .urgent-banner__badge)')} {
  background: var(--t-danger-bg) !important;
  color: var(--t-danger-ink) !important;
}
${s('.course-card__bar')},
${s('.ch-progress-bar')},
${s('.cfg-db-bar')},
${s('.upd-progress-bar')} {
  background: var(--t-tile) !important;
}
${s('.course-card__bar-fill')},
${s('.ch-progress-bar__fill')},
${s('.cfg-db-bar__fill')},
${s('.upd-progress-bar span')} {
  background: var(--t-accent) !important;
}

/* ===== BOTONES PRIMARIOS, SECUNDARIOS Y TABS (SIN AZUL DEFECTO DESENTONANDO) ===== */
${s(`:is(
  .urgent-banner__btn, .cu-btn, .ch-btn--primary, .act-btn--primary, .fp-btn--primary,
  .mp-btn--primary, .mp-update-card__cta.is-hot, .cfg-upd-btn, .avp-btn-primary, .pf-submit, .upd-btn--primary, .upd-btn--emerald,
  .upd-modal-primary, .wp-crop-apply, .avp-pin-search-btn,
  .survey-card__btn, .task-row-card__action:not(.task-row-card__action--ghost):not(.task-row-card__action--watch),
  .notes-card button, .ai-input-bar button, .task-card__cta, .next-class-card__room, .schedule-card__room,
  .course-tab.is-active, .sch-day.is-active, .tasks-chip.is-active, .ct-chip.is-active, .sv-mode.is-active, .avp-mode-btn.is-active,
  .ai-msg--user, .bl-chip.is-active, .bl-detail-btn, .imgpdf-generate-btn, .pf-next-btn, .avp-step-next
)`)} {
  background: var(--t-btn-bg) !important;
  color: var(--t-btn-ink) !important;
  border: var(--t-btn-border) !important;
  box-shadow: var(--t-btn-shadow) !important;
  border-radius: var(--t-radius-btn) !important;
}
${s(`:is(
  .ch-btn--ghost, .act-btn--ghost, .fp-btn--ghost, .mp-btn--ghost, .mp-update-card__cta:not(.is-hot), .avp-btn-secondary, .avp-btn-test,
  .cfg-moodle-btn:not(.cfg-moodle-btn--danger), .cfg-moodle-cookie-row button, .cfg-cookie-all-btn,
  .panel-sync-btn, .grades-refresh, .tasks-refresh, .sch-refresh, .att-toolbar button, .survey-bar button,
  .course-tab:not(.is-active), .sch-day:not(.is-active), .tasks-chip:not(.is-active), .ct-chip:not(.is-active),
  .act-zoom-group button, .act-fs-btn, .act-file-row button, .act-ref-file__btns button,
  .task-row-card__action--ghost, .upd-btn--secondary, .upd-portal-row a, .ai-chips button,
  .upd-modal-later, .upd-modal-cancel, .wp-crop-cancel, .cfg-account-edit, .cfg-sheet-close,
  .fab-menu-close, .bl-chip:not(.is-active), .bl-load-more, .avp-step-nav button:not(.avp-step-next)
)`)} {
  background: var(--t-ghost-bg) !important;
  color: var(--t-ghost-ink) !important;
  border: var(--t-ghost-border) !important;
  border-radius: var(--t-radius-btn) !important;
}
${s('.fab-menu-close')} {
  border-radius: 9999px !important;
}
${s(':is(.avp-step-pill, .bl-career-pill)')} {
  background: var(--t-accent-soft) !important;
  color: var(--t-accent-ink) !important;
  border: 1px solid var(--t-accent-border) !important;
}
${s('.bl-career-pill--match')} {
  background: var(--t-ok-bg) !important;
  color: var(--t-ok-ink) !important;
  border: 1px solid var(--t-ok-border) !important;
}
${s(':is(.act-btn--danger, .act-btn--danger-outline, .cfg-moodle-btn--danger, .cfg-row--danger)')} {
  background: var(--t-danger-bg) !important;
  color: var(--t-danger-ink) !important;
  border: 1px solid var(--t-danger-border) !important;
}

/* ===== SELECTOR DE TEMA Y CARÁTULA TAREAS ===== */
${s('.avp-swatch-btn')} {
  background: var(--t-tile) !important;
  border: var(--t-border) !important;
  color: var(--t-ink) !important;
}
${s('.avp-swatch-btn.is-selected')} {
  border-color: var(--t-accent) !important;
  background: var(--t-accent-soft) !important;
}
${s('.avp-swatch-btn span')} {
  color: var(--t-ink) !important;
}
${s('.avp-wp-chip')} {
  background: var(--t-tile) !important;
  border: var(--t-border) !important;
  color: var(--t-ink) !important;
}
${s('.avp-wp-chip.is-selected')} {
  border-color: var(--t-accent) !important;
  background: var(--t-accent-soft) !important;
}
${s('.task-card__media .task-card__title')},
${s('.task-card__media .task-card__top-badges span:not(.task-card__due-badge)')} {
  color: #FFFFFF !important;
  text-shadow: 0 2px 10px rgba(0, 0, 0, 0.72) !important;
}
${s('.task-card__footer')} {
  background: var(--t-card) !important;
}

/* ===== DOCK INFERIOR ADAPTADO CON MUESCA SVG ===== */
${s('.bottom-nav')} {
  background: transparent !important;
  backdrop-filter: none !important;
  -webkit-backdrop-filter: none !important;
  border: none !important;
  box-shadow: none !important;
}
${s('.bottom-nav__surface')} {
  background: var(--t-dock) !important;
  backdrop-filter: var(--t-blur-dock) !important;
  -webkit-backdrop-filter: var(--t-blur-dock) !important;
}
${s('.bottom-nav__rim path')} {
  stroke: var(--t-accent-border) !important;
}
${s('.bottom-nav__item')} {
  color: var(--t-dock-item) !important;
}
${s('.bottom-nav__item.is-active')} {
  background: var(--t-dock-active-bg) !important;
  color: var(--t-dock-active-ink) !important;
  border-radius: 12px !important;
  padding: 3px 8px !important;
  height: 40px !important;
}
${s('.bottom-nav__fab')} {
  background: var(--t-btn-bg) !important;
  color: var(--t-btn-ink) !important;
  border: var(--t-btn-border) !important;
  box-shadow: var(--t-btn-shadow) !important;
}
${s('.bottom-nav__fab svg, .bottom-nav__fab path')} {
  stroke: var(--t-btn-ink) !important;
  color: var(--t-btn-ink) !important;
  filter: none !important;
}
${s('.fab-menu-item')} {
  background: var(--t-card-strong) !important;
  border: var(--t-border-strong) !important;
  color: var(--t-ink) !important;
}
`);

  if (spec.extraCss) {
    lines.push(spec.extraCss);
  }

  return lines.join('\n');
}

const THEMES: ThemeSpec[] = [
  {
    id: 'v1-manga-teto',
    label: 'UAX v1 — Manga Teto',
    fontImport: "@import url('https://fonts.googleapis.com/css2?family=Inter:wght@500;600;700;800;900&display=swap');",
    fontBody: "'Inter', system-ui, sans-serif",
    fontDisplay: "'Inter', system-ui, sans-serif",
    defaultMode: 'light',
    modes: {
      light: {
        stage: '#EFEAE4',
        screenBg: '#FAF8F5',
        screenImage: 'radial-gradient(rgba(20, 20, 24, 0.065) 1px, transparent 1px)',
        screenSize: '18px 18px',
        ink: '#141418',
        soft: '#555562',
        faint: '#767685',
        onBgInk: '#141418',
        onBgSoft: '#555562',
        onBgShadow: 'none',
        card: '#FFFFFF',
        cardStrong: '#FFFFFF',
        tile: '#F3EFEA',
        tileHover: '#EAE3DA',
        dock: 'rgba(255, 255, 255, 0.96)',
        dockItem: '#555562',
        dockActiveBg: '#FDE8E8',
        dockActiveInk: '#C8282B',
        topbarBg: '#FFFFFF',
        border: '1.5px solid #141418',
        borderStrong: '2px solid #141418',
        shadow: '3px 3px 0px #141418',
        dockShadow: '4px 4px 0px #141418',
        accent: '#E04C4E',
        accentInk: '#C8282B',
        accentSoft: '#FAEDB7',
        accentBorder: '#141418',
        highlightInk: '#141418',
        highlightSoft: '#FAEDB7',
        btnBg: '#E04C4E',
        btnInk: '#FFFFFF',
        btnBorder: '1.5px solid #141418',
        btnShadow: '2px 2px 0px #141418',
        ghostBg: '#F3EFEA',
        ghostInk: '#141418',
        ghostBorder: '1.5px solid #141418',
        okInk: '#065F46',
        okBg: '#D1FAE5',
        okBorder: '#141418',
        warnInk: '#92400E',
        warnBg: '#FEF3C7',
        warnBorder: '#141418',
        dangerInk: '#991B1B',
        dangerBg: '#FEE2E2',
        dangerBorder: '#141418',
        infoInk: '#1E40AF',
        infoBg: '#DBEAFE',
        infoBorder: '#141418',
        radiusCard: '20px',
        radiusTile: '14px',
        radiusBtn: '12px',
        radiusDock: '24px',
        patternOpacity: '0.03',
      },
      dark: {
        stage: '#09090D',
        screenBg: '#0D0D12',
        screenImage: 'radial-gradient(rgba(255, 255, 255, 0.045) 1px, transparent 1px)',
        screenSize: '18px 18px',
        ink: '#FAF8F5',
        soft: '#A6A6B8',
        faint: '#7E7E90',
        onBgInk: '#FAF8F5',
        onBgSoft: '#A6A6B8',
        onBgShadow: 'none',
        card: '#16161F',
        cardStrong: '#1B1B26',
        tile: '#20202D',
        tileHover: '#282838',
        dock: 'rgba(22, 22, 31, 0.96)',
        dockItem: '#9A9AAB',
        dockActiveBg: 'rgba(224, 76, 78, 0.20)',
        dockActiveInk: '#FCA5A5',
        topbarBg: '#16161F',
        border: '1px solid rgba(255, 255, 255, 0.11)',
        borderStrong: '1.5px solid rgba(224, 76, 78, 0.45)',
        shadow: '0 8px 22px rgba(0, 0, 0, 0.36)',
        dockShadow: '0 14px 32px rgba(0, 0, 0, 0.65)',
        accent: '#E04C4E',
        accentInk: '#FCA5A5',
        accentSoft: 'rgba(224, 76, 78, 0.18)',
        accentBorder: 'rgba(244, 119, 127, 0.36)',
        highlightInk: '#FAEDB7',
        highlightSoft: 'rgba(250, 237, 183, 0.14)',
        btnBg: '#E04C4E',
        btnInk: '#FFFFFF',
        btnBorder: '1px solid rgba(255, 255, 255, 0.16)',
        btnShadow: '0 4px 14px rgba(224, 76, 78, 0.34)',
        ghostBg: '#222230',
        ghostInk: '#FAF8F5',
        ghostBorder: '1px solid rgba(255, 255, 255, 0.12)',
        okInk: '#6EE7B7',
        okBg: 'rgba(16, 185, 129, 0.18)',
        okBorder: 'rgba(110, 231, 183, 0.35)',
        warnInk: '#FDE68A',
        warnBg: 'rgba(245, 158, 11, 0.18)',
        warnBorder: 'rgba(253, 230, 138, 0.35)',
        dangerInk: '#FCA5A5',
        dangerBg: 'rgba(224, 76, 78, 0.22)',
        dangerBorder: 'rgba(252, 165, 165, 0.38)',
        infoInk: '#FAEDB7',
        infoBg: 'rgba(250, 237, 183, 0.14)',
        infoBorder: 'rgba(250, 237, 183, 0.32)',
        radiusCard: '20px',
        radiusTile: '14px',
        radiusBtn: '12px',
        radiusDock: '24px',
        patternOpacity: '0.08',
      },
    },
  },
  {
    id: 'v2-teto-editorial',
    label: 'UAX v2 — Teto Editorial',
    fontImport: "@import url('https://fonts.googleapis.com/css2?family=Barlow+Condensed:wght@700;800&family=Plus+Jakarta+Sans:wght@500;600;700;800&display=swap');",
    fontBody: "'Plus Jakarta Sans', system-ui, sans-serif",
    fontDisplay: "'Barlow Condensed', 'Plus Jakarta Sans', sans-serif",
    defaultMode: 'dark',
    modes: {
      dark: {
        stage: '#060609',
        screenBg: '#0C0C12',
        ink: '#F8F5F1',
        soft: '#A5A3B8',
        faint: '#78768C',
        onBgInk: '#F8F5F1',
        onBgSoft: '#A5A3B8',
        onBgShadow: 'none',
        card: '#15151F',
        cardStrong: '#1A1A27',
        tile: '#1D1D2A',
        tileHover: '#252536',
        dock: 'rgba(21, 21, 31, 0.94)',
        dockItem: '#9694A8',
        dockActiveBg: 'rgba(224, 76, 78, 0.18)',
        dockActiveInk: '#FAEDB7',
        topbarBg: '#15151F',
        border: '1px solid rgba(255, 255, 255, 0.08)',
        borderStrong: '1px solid rgba(224, 76, 78, 0.36)',
        shadow: '0 10px 26px rgba(0, 0, 0, 0.34)',
        dockShadow: '0 18px 38px rgba(0, 0, 0, 0.65)',
        accent: '#E04C4E',
        accentInk: '#F4777F',
        accentSoft: 'rgba(224, 76, 78, 0.16)',
        accentBorder: 'rgba(244, 119, 127, 0.32)',
        highlightInk: '#FAEDB7',
        highlightSoft: 'rgba(250, 237, 183, 0.14)',
        btnBg: '#E04C4E',
        btnInk: '#FFFFFF',
        btnBorder: '1px solid rgba(255, 255, 255, 0.14)',
        btnShadow: '0 6px 18px rgba(224, 76, 78, 0.34)',
        ghostBg: '#1D1D2A',
        ghostInk: '#F8F5F1',
        ghostBorder: '1px solid rgba(255, 255, 255, 0.10)',
        okInk: '#6EE7B7',
        okBg: 'rgba(16, 185, 129, 0.16)',
        okBorder: 'rgba(110, 231, 183, 0.30)',
        warnInk: '#FDE68A',
        warnBg: 'rgba(245, 158, 11, 0.18)',
        warnBorder: 'rgba(253, 230, 138, 0.30)',
        dangerInk: '#FCA5A5',
        dangerBg: 'rgba(224, 76, 78, 0.22)',
        dangerBorder: 'rgba(252, 165, 165, 0.35)',
        infoInk: '#FAEDB7',
        infoBg: 'rgba(250, 237, 183, 0.15)',
        infoBorder: 'rgba(250, 237, 183, 0.30)',
        backdropDockBlur: 'blur(14px)',
        radiusCard: '20px',
        radiusTile: '14px',
        radiusBtn: '12px',
        radiusDock: '24px',
        patternOpacity: '0.07',
      },
      light: {
        stage: '#EAE4DC',
        screenBg: '#F7F3EE',
        ink: '#15141A',
        soft: '#5D5A68',
        faint: '#7E7A8A',
        onBgInk: '#15141A',
        onBgSoft: '#5D5A68',
        onBgShadow: 'none',
        card: '#FFFFFF',
        cardStrong: '#FFFFFF',
        tile: '#F2ECE5',
        tileHover: '#EAE1D7',
        dock: 'rgba(255, 255, 255, 0.94)',
        dockItem: '#5D5A68',
        dockActiveBg: 'rgba(224, 76, 78, 0.12)',
        dockActiveInk: '#B91C1C',
        topbarBg: '#FFFFFF',
        border: '1px solid rgba(21, 20, 26, 0.09)',
        borderStrong: '1px solid rgba(224, 76, 78, 0.30)',
        shadow: '0 8px 24px rgba(21, 20, 26, 0.07)',
        dockShadow: '0 14px 34px rgba(21, 20, 26, 0.14)',
        accent: '#E04C4E',
        accentInk: '#B91C1C',
        accentSoft: 'rgba(224, 76, 78, 0.12)',
        accentBorder: 'rgba(224, 76, 78, 0.28)',
        highlightInk: '#92400E',
        highlightSoft: '#FEF3C7',
        btnBg: '#E04C4E',
        btnInk: '#FFFFFF',
        btnBorder: '1px solid rgba(185, 28, 28, 0.25)',
        btnShadow: '0 6px 16px rgba(224, 76, 78, 0.25)',
        ghostBg: '#F2ECE5',
        ghostInk: '#15141A',
        ghostBorder: '1px solid rgba(21, 20, 26, 0.10)',
        okInk: '#065F46',
        okBg: '#D1FAE5',
        okBorder: 'rgba(6, 95, 70, 0.25)',
        warnInk: '#92400E',
        warnBg: '#FEF3C7',
        warnBorder: 'rgba(146, 64, 14, 0.25)',
        dangerInk: '#991B1B',
        dangerBg: '#FEE2E2',
        dangerBorder: 'rgba(153, 27, 27, 0.28)',
        infoInk: '#1E40AF',
        infoBg: '#DBEAFE',
        infoBorder: 'rgba(30, 64, 175, 0.22)',
        backdropDockBlur: 'blur(14px)',
        radiusCard: '20px',
        radiusTile: '14px',
        radiusBtn: '12px',
        radiusDock: '24px',
        patternOpacity: '0.03',
      },
    },
  },
  {
    id: 'v3-glass-teto',
    label: 'UAX v3 — Glass Teto',
    fontImport: "@import url('https://fonts.googleapis.com/css2?family=Outfit:wght@600;700;800&family=Plus+Jakarta+Sans:wght@500;600;700;800&display=swap');",
    fontBody: "'Plus Jakarta Sans', system-ui, sans-serif",
    fontDisplay: "'Outfit', 'Plus Jakarta Sans', sans-serif",
    supportsWallpaper: true,
    defaultWallpaperUrl: DEFAULT_TETO_WALLPAPER,
    defaultMode: 'dark',
    modes: {
      dark: {
        stage: '#0A0608',
        screenBg: 'transparent',
        ink: '#FFFDFC',
        soft: 'rgba(255, 245, 248, 0.90)',
        faint: 'rgba(255, 236, 242, 0.78)',
        onBgInk: '#FFFDFC',
        onBgSoft: 'rgba(255, 245, 248, 0.92)',
        onBgShadow: '0 2px 12px rgba(6, 4, 10, 0.85), 0 1px 3px rgba(0, 0, 0, 0.70)',
        card: 'linear-gradient(135deg, rgba(var(--uax-dyn-ambient-rgb, 108, 36, 48), calc(0.22 * var(--uax-glass-alpha-scale, 1))) 0%, rgba(var(--uax-dyn-ambient-deep-rgb, 38, 14, 22), calc(0.28 * var(--uax-glass-alpha-scale, 1))) 100%)',
        cardStrong: 'linear-gradient(135deg, rgba(var(--uax-dyn-ambient-rgb, 124, 42, 56), 0.44) 0%, rgba(var(--uax-dyn-ambient-deep-rgb, 38, 14, 22), 0.60) 100%)',
        tile: 'rgba(255, 244, 246, 0.12)',
        tileHover: 'rgba(var(--uax-dyn-accent-rgb, 230, 100, 106), 0.20)',
        dock: 'linear-gradient(135deg, rgba(var(--uax-dyn-ambient-rgb, 96, 32, 44), calc(0.42 * var(--uax-glass-alpha-scale, 1))) 0%, rgba(var(--uax-dyn-ambient-deep-rgb, 32, 12, 19), calc(0.58 * var(--uax-glass-alpha-scale, 1))) 100%)',
        dockItem: 'rgba(255, 248, 250, 0.86)',
        dockActiveBg: 'rgba(var(--uax-dyn-accent-rgb, 240, 133, 138), 0.28)',
        dockActiveInk: '#FFFFFF',
        topbarBg: 'linear-gradient(135deg, rgba(var(--uax-dyn-ambient-rgb, 108, 36, 48), 0.22) 0%, rgba(var(--uax-dyn-ambient-deep-rgb, 38, 14, 22), 0.28) 100%)',
        border: '1px solid rgba(255, 245, 248, 0.24)',
        borderStrong: '1px solid rgba(255, 248, 250, 0.34)',
        shadow: '0 12px 30px rgba(8, 6, 12, 0.34), inset 0 1px 0 rgba(255, 255, 255, 0.28)',
        dockShadow: '0 -8px 26px rgba(6, 4, 10, 0.48), inset 0 1px 0 rgba(255, 255, 255, 0.28)',
        accent: 'rgb(var(--uax-dyn-accent-rgb, 230, 100, 106))',
        accentInk: 'var(--uax-dyn-accent-ink, #FFD5D3)',
        accentSoft: 'rgba(var(--uax-dyn-accent-rgb, 232, 100, 108), 0.26)',
        accentBorder: 'rgba(var(--uax-dyn-accent-light-rgb, 255, 213, 211), 0.36)',
        highlightInk: '#FFF3C4',
        highlightSoft: 'rgba(255, 243, 196, 0.18)',
        btnBg: 'linear-gradient(135deg, rgba(var(--uax-dyn-accent-light-rgb, 232, 92, 100), 0.92), rgba(var(--uax-dyn-accent-deep-rgb, 176, 40, 52), 0.94))',
        btnInk: 'var(--uax-dyn-btn-ink, #FFFFFF)',
        btnBorder: '1px solid var(--uax-dyn-btn-border, rgba(255, 235, 235, 0.42))',
        btnShadow: '0 6px 18px rgba(var(--uax-dyn-accent-deep-rgb, 176, 40, 52), 0.38)',
        ghostBg: 'rgba(255, 248, 250, 0.14)',
        ghostInk: '#FFFDFC',
        ghostBorder: '1px solid rgba(255, 245, 248, 0.24)',
        okInk: '#A7F3D0',
        okBg: 'rgba(16, 185, 129, 0.24)',
        okBorder: 'rgba(167, 243, 208, 0.35)',
        warnInk: '#FDE68A',
        warnBg: 'rgba(245, 158, 11, 0.24)',
        warnBorder: 'rgba(253, 230, 138, 0.35)',
        dangerInk: '#FECACA',
        dangerBg: 'rgba(239, 68, 68, 0.28)',
        dangerBorder: 'rgba(254, 202, 202, 0.38)',
        infoInk: '#BAE6FD',
        infoBg: 'rgba(56, 189, 248, 0.24)',
        infoBorder: 'rgba(186, 230, 253, 0.34)',
        backdropBlur: 'blur(var(--uax-glass-blur-px, 8px)) saturate(140%)',
        backdropStrongBlur: 'blur(calc(var(--uax-glass-blur-px, 8px) + 4px)) saturate(150%)',
        backdropDockBlur: 'blur(calc(var(--uax-glass-blur-px, 8px) + 2px)) saturate(145%)',
        wallpaperVeil: 'linear-gradient(180deg, rgba(var(--uax-dyn-ambient-deep-rgb, 28, 10, 16), calc(0.28 * var(--uax-glass-alpha-scale, 1))) 0%, rgba(var(--uax-dyn-ambient-deep-rgb, 20, 8, 12), calc(0.20 * var(--uax-glass-alpha-scale, 1))) 48%, rgba(var(--uax-dyn-ambient-deep-rgb, 22, 8, 14), calc(0.40 * var(--uax-glass-alpha-scale, 1))) 100%)',
        wallpaperFilter: 'brightness(0.76) contrast(1.06)',
        radiusCard: '24px',
        radiusTile: '16px',
        radiusBtn: '14px',
        radiusDock: '16px 16px 0 0',
        patternOpacity: '0.02',
      },
      light: {
        stage: '#261419',
        screenBg: 'transparent',
        ink: '#2A0E16',
        soft: 'rgba(34, 24, 36, 0.86)',
        faint: 'rgba(54, 38, 56, 0.78)',
        onBgInk: '#FFFDFD',
        onBgSoft: 'rgba(255, 245, 245, 0.94)',
        onBgShadow: '0 2px 12px rgba(24, 14, 26, 0.65), 0 1px 3px rgba(16, 8, 14, 0.50)',
        card: 'linear-gradient(135deg, rgba(255, 252, 254, 0.68) 0%, rgba(var(--uax-dyn-accent-light-rgb, 252, 232, 234), 0.46) 100%)',
        cardStrong: 'linear-gradient(135deg, rgba(255, 252, 254, 0.82) 0%, rgba(var(--uax-dyn-accent-light-rgb, 250, 226, 228), 0.62) 100%)',
        tile: 'rgba(255, 252, 252, 0.58)',
        tileHover: 'rgba(255, 252, 252, 0.76)',
        dock: 'linear-gradient(135deg, rgba(255, 252, 254, 0.74) 0%, rgba(var(--uax-dyn-accent-light-rgb, 250, 224, 226), 0.54) 100%)',
        dockItem: '#262030',
        dockActiveBg: 'rgba(var(--uax-dyn-accent-rgb, 196, 44, 58), 0.18)',
        dockActiveInk: 'var(--uax-dyn-accent-ink-light, #8C1B28)',
        topbarBg: 'linear-gradient(135deg, rgba(255, 252, 254, 0.64) 0%, rgba(var(--uax-dyn-accent-light-rgb, 252, 232, 234), 0.44) 100%)',
        border: '1px solid rgba(255, 255, 255, 0.66)',
        borderStrong: '1px solid rgba(255, 255, 255, 0.82)',
        shadow: '0 10px 26px rgba(18, 20, 30, 0.14), inset 0 1px 0 rgba(255, 255, 255, 0.78)',
        dockShadow: '0 -8px 26px rgba(18, 20, 30, 0.18), inset 0 1px 0 rgba(255, 255, 255, 0.78)',
        accent: 'rgb(var(--uax-dyn-accent-rgb, 196, 44, 58))',
        accentInk: 'var(--uax-dyn-accent-ink-light, #9E1E2B)',
        accentSoft: 'rgba(var(--uax-dyn-accent-rgb, 196, 44, 58), 0.16)',
        accentBorder: 'rgba(var(--uax-dyn-accent-rgb, 196, 44, 58), 0.32)',
        highlightInk: 'var(--uax-dyn-accent-ink-light, #8C1B28)',
        highlightSoft: 'rgba(var(--uax-dyn-accent-rgb, 196, 44, 58), 0.14)',
        btnBg: 'linear-gradient(135deg, rgb(var(--uax-dyn-accent-light-rgb, 214, 62, 75)), rgb(var(--uax-dyn-accent-deep-rgb, 158, 30, 43)))',
        btnInk: 'var(--uax-dyn-btn-ink, #FFFFFF)',
        btnBorder: '1px solid var(--uax-dyn-btn-border, rgba(255, 255, 255, 0.55))',
        btnShadow: '0 6px 16px rgba(var(--uax-dyn-accent-deep-rgb, 158, 30, 43), 0.28)',
        ghostBg: 'rgba(255, 252, 252, 0.62)',
        ghostInk: '#1E1B24',
        ghostBorder: '1px solid rgba(var(--uax-dyn-accent-rgb, 158, 30, 43), 0.22)',
        okInk: '#065F46',
        okBg: 'rgba(16, 185, 129, 0.20)',
        okBorder: 'rgba(6, 95, 70, 0.30)',
        warnInk: '#92400E',
        warnBg: 'rgba(245, 158, 11, 0.22)',
        warnBorder: 'rgba(146, 64, 14, 0.30)',
        dangerInk: '#991B1B',
        dangerBg: 'rgba(225, 29, 72, 0.18)',
        dangerBorder: 'rgba(153, 27, 27, 0.30)',
        infoInk: '#1E40AF',
        infoBg: 'rgba(59, 130, 246, 0.18)',
        infoBorder: 'rgba(30, 64, 175, 0.26)',
        backdropBlur: 'blur(8px) saturate(140%)',
        backdropStrongBlur: 'blur(12px) saturate(150%)',
        backdropDockBlur: 'blur(10px) saturate(145%)',
        wallpaperVeil: 'linear-gradient(180deg, rgba(255, 244, 246, 0.20) 0%, rgba(250, 232, 236, 0.12) 50%, rgba(242, 210, 218, 0.24) 100%)',
        wallpaperFilter: 'brightness(0.92) saturate(1.06)',
        radiusCard: '24px',
        radiusTile: '16px',
        radiusBtn: '14px',
        radiusDock: '16px 16px 0 0',
        patternOpacity: '0.02',
      },
    },
  },
  {
    id: 'v4-liquid-glass-teto',
    label: 'UAX v4 — Liquid Glass Teto',
    fontImport: "@import url('https://fonts.googleapis.com/css2?family=JetBrains+Mono:wght@500;600;700&family=Outfit:wght@600;700;800&family=Plus+Jakarta+Sans:wght@400;500;600;700;800&display=swap');",
    fontBody: "'Plus Jakarta Sans', system-ui, sans-serif",
    fontDisplay: "'Outfit', 'Plus Jakarta Sans', sans-serif",
    supportsWallpaper: true,
    defaultWallpaperUrl: DEFAULT_TETO_WALLPAPER,
    defaultMode: 'dark',
    modes: {
      dark: {
        stage: '#050204',
        screenBg: 'transparent',
        ink: '#FFFFFF',
        soft: 'rgba(255, 248, 250, 0.92)',
        faint: 'rgba(255, 236, 242, 0.78)',
        onBgInk: '#FFFFFF',
        onBgSoft: 'rgba(255, 246, 248, 0.92)',
        onBgShadow: '0 2px 16px rgba(4, 2, 6, 0.92), 0 1px 4px rgba(0, 0, 0, 0.80)',
        card: `radial-gradient(120% 54% at 50% -22%, rgba(255, 255, 255, calc(0.17 * var(--uax-glass-alpha-scale, 1))) 0%, rgba(255, 255, 255, 0.03) 48%, transparent 66%), radial-gradient(85% 32% at 50% 114%, rgba(var(--uax-dyn-accent-rgb, 240, 133, 138), calc(0.14 * var(--uax-glass-alpha-scale, 1))) 0%, transparent 66%), linear-gradient(158deg, rgba(255, 252, 254, calc(0.15 * var(--uax-glass-alpha-scale, 1))) 0%, rgba(var(--uax-dyn-ambient-rgb, 96, 24, 38), calc(0.14 * var(--uax-glass-alpha-scale, 1))) 44%, rgba(var(--uax-dyn-ambient-deep-rgb, 22, 6, 12), calc(0.24 * var(--uax-glass-alpha-scale, 1))) 100%)`,
        cardStrong: `linear-gradient(155deg, rgba(var(--uax-dyn-ambient-rgb, 148, 42, 58), 0.46) 0%, rgba(var(--uax-dyn-ambient-deep-rgb, 34, 10, 18), 0.72) 50%, rgba(var(--uax-dyn-ambient-rgb, 102, 26, 40), 0.46) 100%)`,
        tile: `linear-gradient(155deg, rgba(255, 252, 254, 0.13) 0%, rgba(var(--uax-dyn-accent-rgb, 255, 220, 224), 0.08) 100%)`,
        tileHover: `linear-gradient(155deg, rgba(255, 252, 254, 0.22) 0%, rgba(var(--uax-dyn-accent-rgb, 240, 133, 138), 0.16) 100%)`,
        dock: `linear-gradient(162deg, rgba(var(--uax-dyn-ambient-rgb, 108, 36, 48), calc(0.32 * var(--uax-glass-alpha-scale, 1))) 0%, rgba(var(--uax-dyn-ambient-deep-rgb, 32, 10, 18), calc(0.52 * var(--uax-glass-alpha-scale, 1))) 52%, rgba(var(--uax-dyn-ambient-rgb, 108, 36, 48), calc(0.26 * var(--uax-glass-alpha-scale, 1))) 100%)`,
        dockItem: 'rgba(255, 248, 250, 0.86)',
        dockActiveBg: 'linear-gradient(160deg, rgba(255, 255, 255, 0.24) 0%, rgba(var(--uax-dyn-accent-rgb, 240, 133, 138), 0.26) 55%, rgba(255, 255, 255, 0.12) 100%)',
        dockActiveInk: '#FFFFFF',
        topbarBg: 'transparent',
        border: '1px solid rgba(255, 248, 250, 0.22)',
        borderStrong: '1px solid rgba(255, 250, 252, 0.32)',
        shadow: '0 16px 34px rgba(3, 1, 6, 0.48), 0 4px 12px rgba(3, 1, 6, 0.28), inset 0 1px 4px rgba(255, 255, 255, 0.22), inset 0 -6px 14px rgba(var(--uax-dyn-accent-rgb, 240, 133, 138), 0.14), inset 1px 0 4px rgba(255, 255, 255, 0.10)',
        dockShadow: '0 -10px 30px rgba(4, 2, 8, 0.48), inset 0 1px 4px rgba(255, 255, 255, 0.24), inset 0 -4px 10px rgba(var(--uax-dyn-accent-rgb, 240, 133, 138), 0.14)',
        accent: 'rgb(var(--uax-dyn-accent-rgb, 240, 133, 138))',
        accentInk: 'var(--uax-dyn-accent-ink, #FFD8D6)',
        accentSoft: 'rgba(var(--uax-dyn-accent-rgb, 235, 92, 102), 0.26)',
        accentBorder: 'rgba(var(--uax-dyn-accent-light-rgb, 255, 216, 214), 0.34)',
        highlightInk: '#FFF4C8',
        highlightSoft: 'rgba(250, 237, 183, 0.18)',
        btnBg: 'radial-gradient(76% 42% at 50% 6%, rgba(255, 255, 255, 0.28) 0%, rgba(255, 255, 255, 0) 100%), linear-gradient(155deg, rgba(var(--uax-dyn-accent-light-rgb, 242, 92, 98), 0.90) 0%, rgba(var(--uax-dyn-accent-deep-rgb, 168, 34, 46), 0.92) 62%, rgba(var(--uax-dyn-accent-rgb, 224, 76, 78), 0.88) 100%)',
        btnInk: 'var(--uax-dyn-btn-ink, #FFFFFF)',
        btnBorder: '1px solid var(--uax-dyn-btn-border, rgba(255, 240, 240, 0.44))',
        btnShadow: '0 10px 24px rgba(var(--uax-dyn-accent-deep-rgb, 178, 36, 48), 0.40), inset 0 1.5px 3px rgba(255, 255, 255, 0.34), inset 0 -3px 6px rgba(10, 10, 18, 0.24)',
        ghostBg: 'linear-gradient(155deg, rgba(255, 252, 254, 0.15) 0%, rgba(var(--uax-dyn-ambient-rgb, 96, 24, 38), 0.14) 100%)',
        ghostInk: '#FFFFFF',
        ghostBorder: '1px solid rgba(255, 248, 250, 0.24)',
        okInk: '#A7F3D0',
        okBg: 'rgba(16, 185, 129, 0.24)',
        okBorder: 'rgba(167, 243, 208, 0.36)',
        warnInk: '#FDE68A',
        warnBg: 'rgba(245, 158, 11, 0.26)',
        warnBorder: 'rgba(253, 230, 138, 0.36)',
        dangerInk: '#FECACA',
        dangerBg: 'rgba(239, 68, 68, 0.28)',
        dangerBorder: 'rgba(254, 202, 202, 0.40)',
        infoInk: '#BAE6FD',
        infoBg: 'rgba(56, 189, 248, 0.24)',
        infoBorder: 'rgba(186, 230, 253, 0.34)',
        backdropBlur: 'blur(var(--uax-glass-blur-px, 3.5px)) saturate(210%) contrast(1.05) brightness(1.08)',
        backdropStrongBlur: 'blur(calc(var(--uax-glass-blur-px, 3.5px) + 5px)) saturate(210%) brightness(1.05)',
        backdropDockBlur: 'blur(calc(var(--uax-glass-blur-px, 3.5px) + 3px)) saturate(210%) brightness(1.08)',
        wallpaperVeil: 'linear-gradient(180deg, rgba(var(--uax-dyn-ambient-deep-rgb, 12, 3, 7), calc(0.44 * var(--uax-glass-alpha-scale, 1))) 0%, rgba(var(--uax-dyn-ambient-deep-rgb, 9, 2, 6), calc(0.30 * var(--uax-glass-alpha-scale, 1))) 48%, rgba(var(--uax-dyn-ambient-deep-rgb, 12, 3, 8), calc(0.56 * var(--uax-glass-alpha-scale, 1))) 100%)',
        wallpaperFilter: 'blur(0px) brightness(0.64) contrast(1.08) saturate(1.12)',
        radiusCard: '28px',
        radiusTile: '20px',
        radiusBtn: '9999px',
        radiusDock: '16px 16px 0 0',
        patternOpacity: '0.02',
      },
    },
    extraCss: `
/* Header, dock y botones Liquid Glass adaptables por píxeles del fondo */
:is(html[data-uax-theme="v4-liquid-glass-teto"], .uax-preview-stage[data-uax-theme="v4-liquid-glass-teto"]) .app-header {
  border-radius: 9999px !important;
  backdrop-filter: blur(5px) saturate(205%) brightness(1.06) !important;
  -webkit-backdrop-filter: blur(5px) saturate(205%) brightness(1.06) !important;
}
:is(html[data-uax-theme="v4-liquid-glass-teto"], .uax-preview-stage[data-uax-theme="v4-liquid-glass-teto"]) :is(.course-topbar, .act-topbar) {
  background: transparent !important;
  backdrop-filter: none !important;
  -webkit-backdrop-filter: none !important;
  border: none !important;
  padding: 2px 2px 6px !important;
  box-shadow: none !important;
}
:is(html[data-uax-theme="v4-liquid-glass-teto"], .uax-preview-stage[data-uax-theme="v4-liquid-glass-teto"]) :is(.course-topbar__name, .act-topbar__name) {
  color: var(--t-on-bg-ink) !important;
  text-shadow: var(--t-on-bg-shadow) !important;
}
:is(html[data-uax-theme="v4-liquid-glass-teto"], .uax-preview-stage[data-uax-theme="v4-liquid-glass-teto"]) :is(.course-topbar__back, .act-topbar__back, .act-refresh-btn, .ct-icon-btn:not(.ct-icon-btn--live), .module-head__back, .app-header__icon-btn--bell, .app-header__icon-btn--cfg) {
  border-radius: 9999px !important;
  background: radial-gradient(120% 54% at 50% -22%, rgba(255, 255, 255, 0.17) 0%, transparent 66%), linear-gradient(158deg, rgba(255, 252, 254, 0.15) 0%, rgba(var(--uax-dyn-ambient-rgb, 96, 24, 38), 0.14) 44%, rgba(var(--uax-dyn-ambient-deep-rgb, 22, 6, 12), 0.24) 100%) !important;
  backdrop-filter: blur(4px) saturate(205%) contrast(1.05) brightness(1.07) !important;
  -webkit-backdrop-filter: blur(4px) saturate(205%) contrast(1.05) brightness(1.07) !important;
  border: 1px solid rgba(255, 248, 250, 0.26) !important;
  box-shadow: inset 0 1px 3px rgba(255, 255, 255, 0.22), 0 8px 18px rgba(3, 1, 6, 0.36) !important;
}
:is(html[data-uax-theme="v4-liquid-glass-teto"], .uax-preview-stage[data-uax-theme="v4-liquid-glass-teto"]) :is(.courses-search, .ct-search) {
  border-radius: 9999px !important;
}

/* Tareas Recientes con portada Pinterest sutil y translúcida sobre Liquid Glass */
:is(html[data-uax-theme="v4-liquid-glass-teto"], .uax-preview-stage[data-uax-theme="v4-liquid-glass-teto"]) .task-card {
  border-radius: 30px !important;
  background: var(--t-card) !important;
  backdrop-filter: var(--t-blur) !important;
  -webkit-backdrop-filter: var(--t-blur) !important;
}
:is(html[data-uax-theme="v4-liquid-glass-teto"], .uax-preview-stage[data-uax-theme="v4-liquid-glass-teto"]) .task-card__img {
  display: block !important;
  opacity: calc(0.36 * var(--uax-glass-alpha-scale, 1)) !important;
  filter: saturate(1.1) brightness(0.84) !important;
}
:is(html[data-uax-theme="v4-liquid-glass-teto"], .uax-preview-stage[data-uax-theme="v4-liquid-glass-teto"]) .task-card__scrim {
  background: linear-gradient(180deg, rgba(var(--uax-dyn-ambient-deep-rgb, 12, 4, 8), 0.14) 0%, rgba(var(--uax-dyn-ambient-deep-rgb, 12, 4, 8), 0.42) 100%) !important;
  background-image: linear-gradient(180deg, rgba(var(--uax-dyn-ambient-deep-rgb, 12, 4, 8), 0.14) 0%, rgba(var(--uax-dyn-ambient-deep-rgb, 12, 4, 8), 0.42) 100%) !important;
}
:is(html[data-uax-theme="v4-liquid-glass-teto"], .uax-preview-stage[data-uax-theme="v4-liquid-glass-teto"]) :is(.task-card__media, .task-card__footer) {
  background: transparent !important;
  background-image: none !important;
  border-top: none !important;
}
:is(html[data-uax-theme="v4-liquid-glass-teto"], .uax-preview-stage[data-uax-theme="v4-liquid-glass-teto"]) :is(.task-card__type, .task-card__course-pill) {
  border-radius: 9999px !important;
  background: rgba(var(--uax-dyn-accent-rgb, 240, 133, 138), 0.20) !important;
  border: 1px solid rgba(var(--uax-dyn-accent-light-rgb, 255, 240, 242), 0.28) !important;
  color: #FFFFFF !important;
}
:is(html[data-uax-theme="v4-liquid-glass-teto"], .uax-preview-stage[data-uax-theme="v4-liquid-glass-teto"]) .task-card__due-badge {
  border-radius: 9999px !important;
  background: var(--t-btn-bg) !important;
  border: var(--t-btn-border) !important;
  color: var(--t-btn-ink) !important;
}

/* Actividades en Home */
:is(html[data-uax-theme="v4-liquid-glass-teto"], .uax-preview-stage[data-uax-theme="v4-liquid-glass-teto"]) .activity-card__accent {
  display: none !important;
}
:is(html[data-uax-theme="v4-liquid-glass-teto"], .uax-preview-stage[data-uax-theme="v4-liquid-glass-teto"]) .activity-card__check {
  border-radius: 9999px !important;
  background: rgba(255, 248, 250, 0.14) !important;
  border: 1px solid rgba(255, 248, 250, 0.28) !important;
}

/* Mis Cursos, Detalle de Curso, Horario, Notas, Asistencia, Perfil */
:is(html[data-uax-theme="v4-liquid-glass-teto"], .uax-preview-stage[data-uax-theme="v4-liquid-glass-teto"]) .course-card__badge {
  border-radius: 18px !important;
  background: linear-gradient(155deg, rgba(var(--uax-dyn-accent-light-rgb, 240, 104, 110), 0.78), rgba(var(--uax-dyn-accent-deep-rgb, 168, 36, 48), 0.84)) !important;
  border: var(--t-btn-border) !important;
  color: var(--t-btn-ink) !important;
}
:is(html[data-uax-theme="v4-liquid-glass-teto"], .uax-preview-stage[data-uax-theme="v4-liquid-glass-teto"]) :is(.course-card__bar-fill, .ch-progress-bar__fill, .cfg-db-bar__fill) {
  background: linear-gradient(90deg, rgb(var(--uax-dyn-accent-deep-rgb, 224, 76, 78)) 0%, rgb(var(--uax-dyn-accent-rgb, 244, 119, 127)) 55%, rgb(var(--uax-dyn-accent-light-rgb, 250, 237, 183)) 100%) !important;
}
:is(html[data-uax-theme="v4-liquid-glass-teto"], .uax-preview-stage[data-uax-theme="v4-liquid-glass-teto"]) :is(.course-card__hours, .ch-progress-pill) {
  background: rgba(16, 185, 129, 0.24) !important;
  border: 1px solid rgba(167, 243, 208, 0.30) !important;
  color: #A7F3D0 !important;
  border-radius: 9999px !important;
  padding: 3px 10px !important;
  font-weight: 700 !important;
}
:is(html[data-uax-theme="v4-liquid-glass-teto"], .uax-preview-stage[data-uax-theme="v4-liquid-glass-teto"]) :is(.course-card__ver, .ct-gen-ver) {
  background: transparent !important;
  border: none !important;
  color: #FFFFFF !important;
  font-weight: 700 !important;
  padding: 2px 4px !important;
}
:is(html[data-uax-theme="v4-liquid-glass-teto"], .uax-preview-stage[data-uax-theme="v4-liquid-glass-teto"]) :is(.ct-gen-icon, .ct-cat-icon, .mp-update-card__icon) {
  border-radius: 9999px !important;
}
:is(html[data-uax-theme="v4-liquid-glass-teto"], .uax-preview-stage[data-uax-theme="v4-liquid-glass-teto"]) .ch-teacher-avatar {
  border-radius: 9999px !important;
  background: linear-gradient(155deg, rgba(var(--uax-dyn-accent-light-rgb, 240, 104, 110), 0.78), rgba(var(--uax-dyn-accent-deep-rgb, 168, 36, 48), 0.84)) !important;
  border: var(--t-btn-border) !important;
  color: var(--t-btn-ink) !important;
}
:is(html[data-uax-theme="v4-liquid-glass-teto"], .uax-preview-stage[data-uax-theme="v4-liquid-glass-teto"]) .grade-card__score {
  border-radius: 9999px !important;
  min-width: 48px !important;
  height: 48px !important;
  display: inline-flex !important;
  align-items: center !important;
  justify-content: center !important;
  background: rgba(var(--uax-dyn-accent-rgb, 240, 104, 110), 0.24) !important;
  border: 1px solid rgba(var(--uax-dyn-accent-light-rgb, 255, 216, 214), 0.28) !important;
  color: #FFFFFF !important;
}
:is(html[data-uax-theme="v4-liquid-glass-teto"], .uax-preview-stage[data-uax-theme="v4-liquid-glass-teto"]) .grade-needed {
  background: rgba(245, 158, 11, 0.26) !important;
  color: #FDE68A !important;
  border-radius: 9999px !important;
  padding: 4px 12px !important;
  border: 1px solid rgba(253, 230, 138, 0.34) !important;
}
:is(html[data-uax-theme="v4-liquid-glass-teto"], .uax-preview-stage[data-uax-theme="v4-liquid-glass-teto"]) :is(.grade-card__code, .att-card__code) {
  background: transparent !important;
  border: none !important;
  padding: 0 !important;
  color: var(--t-accent-ink) !important;
}
:is(html[data-uax-theme="v4-liquid-glass-teto"], .uax-preview-stage[data-uax-theme="v4-liquid-glass-teto"]) :is(.grades-sem-select, .att-sem-select) {
  border-radius: 9999px !important;
}
:is(html[data-uax-theme="v4-liquid-glass-teto"], .uax-preview-stage[data-uax-theme="v4-liquid-glass-teto"]) .att-toolbar button {
  background: var(--t-btn-bg) !important;
  color: var(--t-btn-ink) !important;
  border: var(--t-btn-border) !important;
  box-shadow: var(--t-btn-shadow) !important;
  border-radius: 9999px !important;
}
:is(html[data-uax-theme="v4-liquid-glass-teto"], .uax-preview-stage[data-uax-theme="v4-liquid-glass-teto"]) .att-card__head span {
  background: transparent !important;
  border: none !important;
  color: #FFFFFF !important;
}
:is(html[data-uax-theme="v4-liquid-glass-teto"], .uax-preview-stage[data-uax-theme="v4-liquid-glass-teto"]) :is(.att-chip, .att-risk-pill) {
  border-radius: 9999px !important;
}
:is(html[data-uax-theme="v4-liquid-glass-teto"], .uax-preview-stage[data-uax-theme="v4-liquid-glass-teto"]) .schedule-card__time {
  border-radius: 9999px !important;
  background: rgba(var(--uax-dyn-accent-rgb, 240, 133, 138), 0.16) !important;
  border: 1px solid rgba(var(--uax-dyn-accent-light-rgb, 255, 240, 242), 0.24) !important;
  color: #FFFFFF !important;
}
:is(html[data-uax-theme="v4-liquid-glass-teto"], .uax-preview-stage[data-uax-theme="v4-liquid-glass-teto"]) .mp-stat-card {
  border-radius: 26px !important;
}
:is(html[data-uax-theme="v4-liquid-glass-teto"], .uax-preview-stage[data-uax-theme="v4-liquid-glass-teto"]) .mp-update-card {
  border-radius: 30px !important;
}

/* Dock curvo con muesca central SVG + burbuja activa + esfera 3D flotante adaptable */
:is(html[data-uax-theme="v4-liquid-glass-teto"], .uax-preview-stage[data-uax-theme="v4-liquid-glass-teto"]) .bottom-nav {
  background: transparent !important;
  backdrop-filter: none !important;
  -webkit-backdrop-filter: none !important;
  border: none !important;
  box-shadow: none !important;
}
:is(html[data-uax-theme="v4-liquid-glass-teto"], .uax-preview-stage[data-uax-theme="v4-liquid-glass-teto"]) .bottom-nav__surface {
  backdrop-filter: blur(calc(var(--uax-glass-blur-px, 3.5px) + 3px)) saturate(210%) brightness(1.08) !important;
  -webkit-backdrop-filter: blur(calc(var(--uax-glass-blur-px, 3.5px) + 3px)) saturate(210%) brightness(1.08) !important;
}
:is(html[data-uax-theme="v4-liquid-glass-teto"], .uax-preview-stage[data-uax-theme="v4-liquid-glass-teto"]) .bottom-nav__rim path {
  stroke: rgba(var(--uax-dyn-accent-light-rgb, 255, 240, 242), 0.34) !important;
}
:is(html[data-uax-theme="v4-liquid-glass-teto"], .uax-preview-stage[data-uax-theme="v4-liquid-glass-teto"]) .bottom-nav__item.is-active {
  border-radius: 12px !important;
  box-shadow: inset 0 1px 3px rgba(255, 255, 255, 0.36), inset 0 -2px 5px rgba(var(--uax-dyn-accent-rgb, 224, 76, 78), 0.22), 0 4px 12px rgba(var(--uax-dyn-accent-deep-rgb, 178, 36, 48), 0.24) !important;
}
:is(html[data-uax-theme="v4-liquid-glass-teto"], .uax-preview-stage[data-uax-theme="v4-liquid-glass-teto"]) .bottom-nav__fab {
  width: 52px !important;
  height: 52px !important;
  margin-top: -26px !important;
  border-radius: 9999px !important;
  background: radial-gradient(circle at 30% 22%, rgba(var(--uax-dyn-accent-light-rgb, 255, 232, 232), 0.96) 0%, rgba(var(--uax-dyn-accent-rgb, 232, 82, 86), 0.92) 40%, rgba(var(--uax-dyn-accent-deep-rgb, 128, 22, 34), 0.96) 100%) !important;
  border: 1.5px solid var(--uax-dyn-fab-rim, rgba(255, 245, 244, 0.72)) !important;
  box-shadow: 0 12px 24px rgba(var(--uax-dyn-accent-deep-rgb, 208, 46, 56), 0.50), inset 0 2px 3px rgba(255, 255, 255, 0.65), inset 0 -4px 8px rgba(10, 12, 20, 0.42) !important;
}
`,
  },
  {
    id: 'v5-linear-vercel',
    label: 'UAX v5 — Linear × Vercel × Raycast',
    fontImport: "@import url('https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&display=swap');",
    fontBody: "'Inter', -apple-system, BlinkMacSystemFont, sans-serif",
    fontDisplay: "'Inter', -apple-system, BlinkMacSystemFont, sans-serif",
    defaultMode: 'dark',
    modes: {
      dark: {
        stage: '#050507',
        screenBg: '#09090B',
        screenImage: 'radial-gradient(ellipse 80% 40% at 50% 0%, rgba(94, 106, 210, 0.14), transparent 70%)',
        ink: '#FAFAFA',
        soft: '#A1A1AA',
        faint: '#71717A',
        onBgInk: '#FAFAFA',
        onBgSoft: '#A1A1AA',
        onBgShadow: 'none',
        card: '#111114',
        cardStrong: '#16161B',
        tile: '#16161B',
        tileHover: '#1E1E25',
        dock: 'rgba(17, 17, 20, 0.92)',
        dockItem: '#A1A1AA',
        dockActiveBg: 'rgba(94, 106, 210, 0.18)',
        dockActiveInk: '#FAFAFA',
        topbarBg: '#111114',
        border: '1px solid rgba(255, 255, 255, 0.08)',
        borderStrong: '1px solid rgba(255, 255, 255, 0.16)',
        shadow: 'inset 0 1px 0 rgba(255, 255, 255, 0.065), 0 8px 24px rgba(0, 0, 0, 0.45)',
        dockShadow: '0 16px 38px rgba(0, 0, 0, 0.72), inset 0 1px 0 rgba(255, 255, 255, 0.08)',
        accent: '#5E6AD2',
        accentInk: '#A5B4FC',
        accentSoft: 'rgba(94, 106, 210, 0.16)',
        accentBorder: 'rgba(129, 140, 248, 0.30)',
        highlightInk: '#FAFAFA',
        highlightSoft: 'rgba(255, 255, 255, 0.08)',
        btnBg: '#FAFAFA',
        btnInk: '#09090B',
        btnBorder: '1px solid #FFFFFF',
        btnShadow: '0 2px 10px rgba(255, 255, 255, 0.12)',
        ghostBg: '#1E1E25',
        ghostInk: '#FAFAFA',
        ghostBorder: '1px solid rgba(255, 255, 255, 0.10)',
        okInk: '#34D399',
        okBg: 'rgba(52, 211, 153, 0.14)',
        okBorder: 'rgba(52, 211, 153, 0.30)',
        warnInk: '#F5B942',
        warnBg: 'rgba(245, 185, 66, 0.14)',
        warnBorder: 'rgba(245, 185, 66, 0.30)',
        dangerInk: '#FF6363',
        dangerBg: 'rgba(255, 99, 99, 0.15)',
        dangerBorder: 'rgba(255, 99, 99, 0.32)',
        infoInk: '#38BDF8',
        infoBg: 'rgba(56, 189, 248, 0.14)',
        infoBorder: 'rgba(56, 189, 248, 0.30)',
        backdropDockBlur: 'blur(16px)',
        radiusCard: '16px',
        radiusTile: '12px',
        radiusBtn: '10px',
        radiusDock: '20px',
        patternOpacity: '0.03',
      },
    },
  },
  {
    id: 'v6-bento-modular',
    label: 'UAX v6 — Bento Modular (Apple × Notion)',
    fontImport: "@import url('https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800&display=swap');",
    fontBody: "'Inter', -apple-system, BlinkMacSystemFont, sans-serif",
    fontDisplay: "'Inter', -apple-system, BlinkMacSystemFont, sans-serif",
    defaultMode: 'light',
    modes: {
      light: {
        stage: '#E6E9EE',
        screenBg: '#F3F4F7',
        ink: '#111827',
        soft: '#4B5563',
        faint: '#6B7280',
        onBgInk: '#111827',
        onBgSoft: '#4B5563',
        onBgShadow: 'none',
        card: '#FFFFFF',
        cardStrong: '#FFFFFF',
        tile: '#F5F7FA',
        tileHover: '#EBEEF3',
        dock: 'rgba(255, 255, 255, 0.90)',
        dockItem: '#4B5563',
        dockActiveBg: 'rgba(2, 132, 199, 0.12)',
        dockActiveInk: '#0284C7',
        topbarBg: 'rgba(255, 255, 255, 0.88)',
        border: '1px solid rgba(15, 23, 42, 0.075)',
        borderStrong: '1px solid rgba(15, 23, 42, 0.13)',
        shadow: '0 2px 10px rgba(15, 23, 42, 0.05), 0 1px 2px rgba(15, 23, 42, 0.03)',
        dockShadow: '0 12px 32px rgba(15, 23, 42, 0.12), 0 1px 3px rgba(15, 23, 42, 0.06)',
        accent: '#0284C7',
        accentInk: '#0369A1',
        accentSoft: 'rgba(14, 165, 233, 0.12)',
        accentBorder: 'rgba(2, 132, 199, 0.24)',
        highlightInk: '#0D9488',
        highlightSoft: 'rgba(20, 184, 166, 0.12)',
        btnBg: '#0284C7',
        btnInk: '#FFFFFF',
        btnBorder: '1px solid #0284C7',
        btnShadow: '0 4px 12px rgba(2, 132, 199, 0.25)',
        ghostBg: '#F1F5F9',
        ghostInk: '#111827',
        ghostBorder: '1px solid rgba(15, 23, 42, 0.09)',
        okInk: '#0F766E',
        okBg: 'rgba(20, 184, 166, 0.13)',
        okBorder: 'rgba(13, 148, 136, 0.25)',
        warnInk: '#B45309',
        warnBg: 'rgba(217, 119, 6, 0.12)',
        warnBorder: 'rgba(217, 119, 6, 0.25)',
        dangerInk: '#BE123C',
        dangerBg: 'rgba(225, 29, 72, 0.11)',
        dangerBorder: 'rgba(225, 29, 72, 0.25)',
        infoInk: '#0369A1',
        infoBg: 'rgba(14, 165, 233, 0.12)',
        infoBorder: 'rgba(2, 132, 199, 0.24)',
        backdropDockBlur: 'blur(14px)',
        radiusCard: '20px',
        radiusTile: '14px',
        radiusBtn: '12px',
        radiusDock: '24px',
        patternOpacity: '0.02',
      },
      dark: {
        stage: '#07090C',
        screenBg: '#0F1216',
        ink: '#F3F4F6',
        soft: '#9CA3AF',
        faint: '#6B7280',
        onBgInk: '#F3F4F6',
        onBgSoft: '#9CA3AF',
        onBgShadow: 'none',
        card: '#171C22',
        cardStrong: '#1D242C',
        tile: '#1F262F',
        tileHover: '#27303C',
        dock: 'rgba(23, 28, 34, 0.90)',
        dockItem: '#9CA3AF',
        dockActiveBg: 'rgba(56, 189, 248, 0.16)',
        dockActiveInk: '#38BDF8',
        topbarBg: 'rgba(23, 28, 34, 0.88)',
        border: '1px solid rgba(255, 255, 255, 0.08)',
        borderStrong: '1px solid rgba(255, 255, 255, 0.15)',
        shadow: '0 4px 16px rgba(0, 0, 0, 0.30)',
        dockShadow: '0 16px 38px rgba(0, 0, 0, 0.62)',
        accent: '#38BDF8',
        accentInk: '#7DD3FC',
        accentSoft: 'rgba(56, 189, 248, 0.14)',
        accentBorder: 'rgba(56, 189, 248, 0.30)',
        highlightInk: '#2DD4BF',
        highlightSoft: 'rgba(45, 212, 191, 0.14)',
        btnBg: '#0284C7',
        btnInk: '#FFFFFF',
        btnBorder: '1px solid rgba(56, 189, 248, 0.35)',
        btnShadow: '0 6px 16px rgba(2, 132, 199, 0.34)',
        ghostBg: '#1F262F',
        ghostInk: '#F3F4F6',
        ghostBorder: '1px solid rgba(255, 255, 255, 0.10)',
        okInk: '#2DD4BF',
        okBg: 'rgba(45, 212, 191, 0.14)',
        okBorder: 'rgba(45, 212, 191, 0.30)',
        warnInk: '#FBBF24',
        warnBg: 'rgba(251, 191, 36, 0.15)',
        warnBorder: 'rgba(251, 191, 36, 0.30)',
        dangerInk: '#FB7185',
        dangerBg: 'rgba(251, 113, 133, 0.16)',
        dangerBorder: 'rgba(251, 113, 133, 0.32)',
        infoInk: '#7DD3FC',
        infoBg: 'rgba(56, 189, 248, 0.14)',
        infoBorder: 'rgba(56, 189, 248, 0.28)',
        backdropDockBlur: 'blur(14px)',
        radiusCard: '20px',
        radiusTile: '14px',
        radiusBtn: '12px',
        radiusDock: '24px',
        patternOpacity: '0.05',
      },
    },
  },
  {
    id: 'v7-midnight-gold',
    label: 'UAX v7 — UAC Midnight & Gold',
    fontImport: "@import url('https://fonts.googleapis.com/css2?family=Plus+Jakarta+Sans:wght@500;600;700;800&display=swap');",
    fontBody: "'Plus Jakarta Sans', -apple-system, BlinkMacSystemFont, sans-serif",
    fontDisplay: "'Plus Jakarta Sans', -apple-system, BlinkMacSystemFont, sans-serif",
    defaultMode: 'dark',
    modes: {
      dark: {
        stage: '#050914',
        screenBg: '#0B1120',
        screenImage: 'radial-gradient(ellipse 75% 45% at 50% 0%, rgba(56, 189, 248, 0.10), transparent 70%)',
        ink: '#F1F5F9',
        soft: '#94A3B8',
        faint: '#64748B',
        onBgInk: '#F1F5F9',
        onBgSoft: '#94A3B8',
        onBgShadow: 'none',
        card: '#131C31',
        cardStrong: '#17223B',
        tile: '#1A2540',
        tileHover: '#223052',
        dock: 'rgba(19, 28, 49, 0.92)',
        dockItem: '#94A3B8',
        dockActiveBg: 'rgba(234, 179, 8, 0.18)',
        dockActiveInk: '#FDE047',
        topbarBg: 'rgba(19, 28, 49, 0.88)',
        border: '1px solid rgba(148, 163, 184, 0.14)',
        borderStrong: '1px solid rgba(56, 189, 248, 0.28)',
        shadow: '0 10px 28px rgba(3, 7, 18, 0.42)',
        dockShadow: '0 18px 42px rgba(2, 6, 18, 0.72)',
        accent: '#EAB308',
        accentInk: '#FDE047',
        accentSoft: 'rgba(234, 179, 8, 0.15)',
        accentBorder: 'rgba(234, 179, 8, 0.34)',
        highlightInk: '#38BDF8',
        highlightSoft: 'rgba(56, 189, 248, 0.14)',
        btnBg: 'linear-gradient(135deg, #38BDF8, #0284C7)',
        btnInk: '#FFFFFF',
        btnBorder: '1px solid rgba(56, 189, 248, 0.40)',
        btnShadow: '0 6px 18px rgba(2, 132, 199, 0.35)',
        ghostBg: '#1A2540',
        ghostInk: '#F1F5F9',
        ghostBorder: '1px solid rgba(148, 163, 184, 0.18)',
        okInk: '#34D399',
        okBg: 'rgba(52, 211, 153, 0.14)',
        okBorder: 'rgba(52, 211, 153, 0.30)',
        warnInk: '#FDE047',
        warnBg: 'rgba(234, 179, 8, 0.16)',
        warnBorder: 'rgba(234, 179, 8, 0.32)',
        dangerInk: '#FB7185',
        dangerBg: 'rgba(251, 113, 133, 0.16)',
        dangerBorder: 'rgba(251, 113, 133, 0.32)',
        infoInk: '#38BDF8',
        infoBg: 'rgba(56, 189, 248, 0.14)',
        infoBorder: 'rgba(56, 189, 248, 0.30)',
        backdropDockBlur: 'blur(14px)',
        radiusCard: '20px',
        radiusTile: '14px',
        radiusBtn: '12px',
        radiusDock: '24px',
        patternOpacity: '0.06',
      },
      light: {
        stage: '#E2E8F0',
        screenBg: '#F4F7FB',
        ink: '#0F172A',
        soft: '#475569',
        faint: '#64748B',
        onBgInk: '#0F172A',
        onBgSoft: '#475569',
        onBgShadow: 'none',
        card: '#FFFFFF',
        cardStrong: '#FFFFFF',
        tile: '#EDF2F8',
        tileHover: '#E2EBF5',
        dock: 'rgba(255, 255, 255, 0.92)',
        dockItem: '#475569',
        dockActiveBg: 'rgba(2, 132, 199, 0.12)',
        dockActiveInk: '#0284C7',
        topbarBg: 'rgba(255, 255, 255, 0.90)',
        border: '1px solid rgba(15, 23, 42, 0.08)',
        borderStrong: '1px solid rgba(2, 132, 199, 0.25)',
        shadow: '0 4px 16px rgba(11, 17, 32, 0.06)',
        dockShadow: '0 14px 34px rgba(11, 17, 32, 0.14)',
        accent: '#0284C7',
        accentInk: '#0369A1',
        accentSoft: 'rgba(14, 165, 233, 0.12)',
        accentBorder: 'rgba(2, 132, 199, 0.26)',
        highlightInk: '#B45309',
        highlightSoft: 'rgba(234, 179, 8, 0.16)',
        btnBg: '#0284C7',
        btnInk: '#FFFFFF',
        btnBorder: '1px solid #0284C7',
        btnShadow: '0 4px 14px rgba(2, 132, 199, 0.26)',
        ghostBg: '#EDF2F8',
        ghostInk: '#0F172A',
        ghostBorder: '1px solid rgba(15, 23, 42, 0.10)',
        okInk: '#047857',
        okBg: 'rgba(16, 185, 129, 0.13)',
        okBorder: 'rgba(4, 120, 87, 0.26)',
        warnInk: '#B45309',
        warnBg: 'rgba(234, 179, 8, 0.16)',
        warnBorder: 'rgba(180, 83, 9, 0.28)',
        dangerInk: '#BE123C',
        dangerBg: 'rgba(225, 29, 72, 0.12)',
        dangerBorder: 'rgba(190, 18, 60, 0.28)',
        infoInk: '#0369A1',
        infoBg: 'rgba(14, 165, 233, 0.12)',
        infoBorder: 'rgba(2, 132, 199, 0.26)',
        backdropDockBlur: 'blur(14px)',
        radiusCard: '20px',
        radiusTile: '14px',
        radiusBtn: '12px',
        radiusDock: '24px',
        patternOpacity: '0.02',
      },
    },
  },
];

const outDir = resolve(join(import.meta.dir, '..', 'public', 'themes'));
mkdirSync(outDir, { recursive: true });

for (const theme of THEMES) {
  const css = compileThemeCss(theme);
  const outPath = join(outDir, `${theme.id}.css`);
  writeFileSync(outPath, css, 'utf8');
  console.log(`Generated ${theme.id}.css (${Buffer.byteLength(css, 'utf8')} bytes)`);
}
