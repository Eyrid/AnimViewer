/**
 * Crisp, OS-independent inline studio SVG icons (`14x14` / `16x16`, `stroke="currentColor"`).
 * Eliminates all platform-dependent emojis (`🩻`, `🪡`, `🫧`, `🪞`, `🩹`, etc.) so Windows 10,
 * macOS, and Linux render zero missing-glyph tofu boxes (`□`).
 */

function svg16(inner: string, cls = 'ui-svg-icon'): string {
  return `<svg class="${cls}" width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${inner}</svg>`;
}

function svg14(inner: string, cls = 'ui-svg-icon ui-svg-sm'): string {
  return `<svg class="${cls}" width="13.5" height="13.5" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${inner}</svg>`;
}

export const ICONS = {
  bone: svg16(
    '<path d="M4.2 3.2a1.7 1.7 0 1 0-1 3l6.6 6.6a1.7 1.7 0 1 0 3-1 1.7 1.7 0 1 0-1-3L5.2 2.2a1.7 1.7 0 0 0-1 1Z"/>',
  ),
  inspector: svg16(
    '<line x1="2.5" y1="4" x2="13.5" y2="4"/><circle cx="6" cy="4" r="1.5"/><line x1="2.5" y1="8" x2="13.5" y2="8"/><circle cx="10.5" cy="8" r="1.5"/><line x1="2.5" y1="12" x2="13.5" y2="12"/><circle cx="5" cy="12" r="1.5"/>',
  ),
  proportion: svg16(
    '<path d="M3 13V3l10 10H3Z"/><path d="M5.6 10.4h3.2V7.2"/>',
  ),
  xray: svg16(
    '<rect x="2.2" y="2.2" width="11.6" height="11.6" rx="2"/><path d="M5.2 5.5h5.6M6 8h4M5.2 10.5h5.6"/><line x1="8" y1="3.8" x2="8" y2="12.2"/>',
  ),
  gizmo: svg16(
    '<circle cx="8" cy="8" r="5.2"/><circle cx="8" cy="8" r="1.4"/><line x1="8" y1="1.4" x2="8" y2="3.4"/><line x1="8" y1="12.6" x2="8" y2="14.6"/><line x1="1.4" y1="8" x2="3.4" y2="8"/><line x1="12.6" y1="8" x2="14.6" y2="8"/>',
  ),
  theme: svg16(
    '<circle cx="8" cy="8" r="5.8"/><path d="M8 2.2a5.8 5.8 0 0 1 0 11.6V2.2Z" fill="currentColor" fill-opacity="0.24"/>',
  ),
  play: svg14(
    '<polygon points="4.5,2.8 12.8,8 4.5,13.2" fill="currentColor" stroke="none"/>',
  ),
  pause: svg14(
    '<rect x="4" y="3" width="2.7" height="10" rx="0.6" fill="currentColor" stroke="none"/><rect x="9.3" y="3" width="2.7" height="10" rx="0.6" fill="currentColor" stroke="none"/>',
  ),
  stepPrev: svg14(
    '<line x1="3.5" y1="3.5" x2="3.5" y2="12.5"/><polygon points="12,3.5 6,8 12,12.5" fill="currentColor" stroke="none"/>',
  ),
  stepNext: svg14(
    '<line x1="12.5" y1="3.5" x2="12.5" y2="12.5"/><polygon points="4,3.5 10,8 4,12.5" fill="currentColor" stroke="none"/>',
  ),
  loop: svg14(
    '<path d="M11.8 4.5H5.2A2.7 2.7 0 0 0 2.5 7.2v.6"/><polyline points="10 2.7 12 4.5 10 6.3"/><path d="M4.2 11.5h6.6a2.7 2.7 0 0 0 2.7-2.7v-.6"/><polyline points="6 9.7 4 11.5 6 13.3"/>',
  ),
  copy: svg14(
    '<rect x="5.5" y="5.5" width="8" height="8" rx="1.4"/><path d="M10.5 5.5V3.7A1.2 1.2 0 0 0 9.3 2.5H3.7A1.2 1.2 0 0 0 2.5 3.7v5.6a1.2 1.2 0 0 0 1.2 1.2h1.8"/>',
  ),
  check: svg14('<polyline points="3 8.5 6.4 11.8 13 4.5"/>'),
  refresh: svg14(
    '<path d="M13 8a5 5 0 1 1-1.4-3.5"/><polyline points="13 2.6 13 5.4 10.2 5.4"/>',
  ),
  plus: svg14('<line x1="8" y1="3.2" x2="8" y2="12.8"/><line x1="3.2" y1="8" x2="12.8" y2="8"/>'),
  folder: svg14(
    '<path d="M2.2 4.4A1.4 1.4 0 0 1 3.6 3h2.8l1.4 1.6h4.6a1.4 1.4 0 0 1 1.4 1.4v5.6a1.4 1.4 0 0 1-1.4 1.4H3.6a1.4 1.4 0 0 1-1.4-1.4V4.4Z"/>',
  ),
  chevronLeft: svg16('<polyline points="10.2 3.5 5.5 8 10.2 12.5"/>'),
  chevronRight: svg16('<polyline points="5.8 3.5 10.5 8 5.8 12.5"/>'),
  chevronDoubleRight: svg14(
    '<polyline points="4.2 4 8.2 8 4.2 12"/><polyline points="8.5 4 12.5 8 8.5 12"/>',
  ),
  caretRight: svg14('<polyline points="6 4 10.2 8 6 12"/>'),
  globe: svg14(
    '<circle cx="8" cy="8" r="5.5"/><ellipse cx="8" cy="8" rx="2.5" ry="5.5"/><line x1="2.7" y1="8" x2="13.3" y2="8"/>',
  ),
  diamond: svg14(
    '<polygon points="8,2.4 13.6,8 8,13.6 2.4,8"/>',
  ),
  trash: svg14(
    '<polyline points="3.2 4.5 12.8 4.5"/><path d="M5.8 4.5V3.2a.9.9 0 0 1 .9-.9h2.6a.9.9 0 0 1 .9.9v1.3M4.5 4.5l.6 8.3a1.1 1.1 0 0 0 1.1 1h3.6a1.1 1.1 0 0 0 1.1-1l.6-8.3"/>',
  ),
  anchor: svg14(
    '<circle cx="8" cy="4" r="1.4"/><line x1="8" y1="5.4" x2="8" y2="13.2"/><line x1="5.5" y1="7.4" x2="10.5" y2="7.4"/><path d="M3.5 9.8a4.5 4.5 0 0 0 9 0"/>',
  ),
  eye: svg14(
    '<path d="M1.8 8s2.3-4.2 6.2-4.2S14.2 8 14.2 8s-2.3 4.2-6.2 4.2S1.8 8 1.8 8Z"/><circle cx="8" cy="8" r="1.8"/>',
  ),
  eyeOff: svg14(
    '<path d="M2.2 2.2 13.8 13.8"/><path d="M6.5 4.1A6.3 6.3 0 0 1 8 3.8c3.9 0 6.2 4.2 6.2 4.2a10.6 10.6 0 0 1-2.1 2.7"/><path d="M4.1 5.4A10.4 10.4 0 0 0 1.8 8s2.3 4.2 6.2 4.2c1.1 0 2.1-.3 3-.8"/>',
  ),
  cube: svg16(
    '<polygon points="8,2 13.6,5.2 13.6,10.8 8,14 2.4,10.8 2.4,5.2"/><polyline points="2.4 5.2 8 8.4 13.6 5.2"/><line x1="8" y1="8.4" x2="8" y2="14"/>',
  ),
  rotate90: svg14(
    '<path d="M12.6 8a4.6 4.6 0 1 1-1.4-3.3L13 6.4"/><polyline points="13 3.4 13 6.4 10 6.4"/>',
  ),
  reset: svg14(
    '<path d="M3.2 8a4.8 4.8 0 1 0 1.4-3.4L3 6.2"/><polyline points="3 3.2 3 6.2 6 6.2"/>',
  ),
  undo: svg14(
    '<polyline points="5.5 4.5 2.5 7.5 5.5 10.5"/><path d="M2.8 7.5h6.4a4 4 0 0 1 0 8H7.5"/>',
  ),
  mirror: svg14(
    '<line x1="8" y1="2.2" x2="8" y2="13.8" stroke-dasharray="1.8 1.8"/><polygon points="2.5,5 6,8 2.5,11"/><polygon points="13.5,5 10,8 13.5,11"/>',
  ),
  shield: svg14(
    '<path d="M8 2.2 13 4.2v3.6c0 3.1-2.1 5.2-5 6.2-2.9-1-5-3.1-5-6.2V4.2L8 2.2Z"/>',
  ),
  footGround: svg14(
    '<line x1="2.2" y1="13.2" x2="13.8" y2="13.2"/><path d="M5.5 3.2v5.2l-1.5 1.5a1.2 1.2 0 0 0 .8 2h5.7a1.3 1.3 0 0 0 0-2.6H8.8L7.8 7.8V3.2"/>',
  ),
  capsule: svg14(
    '<rect x="4.5" y="2" width="7" height="12" rx="3.5"/><line x1="4.5" y1="8" x2="11.5" y2="8"/>',
  ),
  search: svg14(
    '<circle cx="7.2" cy="7.2" r="4.3"/><line x1="10.4" y1="10.4" x2="13.6" y2="13.6"/>',
  ),
  doubleSide: svg14(
    '<polygon points="8,2.5 13.5,5.5 8,8.5 2.5,5.5"/><polyline points="2.5 8.8 8 11.8 13.5 8.8"/><polyline points="2.5 11.5 8 14.2 13.5 11.5"/>',
  ),
  seamStitch: svg14(
    '<line x1="8" y1="2.2" x2="8" y2="13.8"/><line x1="4.5" y1="4.8" x2="11.5" y2="4.8"/><line x1="4.5" y1="8" x2="11.5" y2="8"/><line x1="4.5" y1="11.2" x2="11.5" y2="11.2"/>',
  ),
  seamLink: svg14(
    '<path d="M6.6 9.4a2.8 2.8 0 0 0 4 0l2-2a2.8 2.8 0 0 0-4-4L7.5 4.5"/><path d="M9.4 6.6a2.8 2.8 0 0 0-4 0l-2 2a2.8 2.8 0 0 0 4 4l1.1-1.1"/>',
  ),
  holePatch: svg14(
    '<rect x="2.6" y="2.6" width="10.8" height="10.8" rx="2"/><line x1="2.6" y1="8" x2="13.4" y2="8"/><line x1="8" y1="2.6" x2="8" y2="13.4"/>',
  ),
  surfacePolish: svg14(
    '<path d="M2.2 11.2c2.2-2.4 4.4-2.4 5.8-1s3.6 1.4 5.8-1"/><path d="M8 2.4l.8 2 2 .8-2 .8-.8 2-.8-2-2-.8 2-.8.8-2Z"/>',
  ),
  cleanSweep: svg14(
    '<path d="M3 12.8h10"/><path d="M5.2 12.8 6.4 7h3.2l1.2 5.8"/><line x1="8" y1="2.5" x2="8" y2="7"/>',
  ),
  smoothWave: svg14(
    '<path d="M2 8.5c1.8-3.2 3.8-3.2 6 0s4.2 3.2 6 0"/>',
  ),
  download: svg16(
    '<path d="M8 2.4v7.8"/><polyline points="4.8 7.4 8 10.6 11.2 7.4"/><path d="M2.8 11.6v1.2a1.2 1.2 0 0 0 1.2 1.2h8a1.2 1.2 0 0 0 1.2-1.2v-1.2"/>',
  ),
  spinner: svg16(
    '<path d="M8 2.2a5.8 5.8 0 1 0 5.8 5.8"/>',
    'ui-svg-icon ui-svg-spin',
  ),
  optimize: svg14(
    '<polygon points="8.8,2 3.5,9 7.8,9 7.2,14 12.5,7 8.2,7"/>',
  ),
  armExpand: svg14(
    '<polyline points="4.8 5.2 2.2 8 4.8 10.8"/><polyline points="11.2 5.2 13.8 8 11.2 10.8"/><line x1="2.4" y1="8" x2="13.6" y2="8"/>',
  ),
} as const;

export function escapeText(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** Renders an inline SVG icon + escaped text label neatly aligned inside buttons & headings. */
export function iconText(svgHtml: string, label: string): string {
  return `${svgHtml}<span class="ui-icon-label">${escapeText(label)}</span>`;
}
