// The harness theme for the Agent Office tab: the user's background, surface and accent colours, as the office page's
// own colour variables. The office opened on its own in a browser keeps its own look; only the tab inside the harness
// follows the harness. Light and dark, and the text on the accent, are worked out the way appearance.js does.

const hex = value => typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value);

/** Relative luminance of a #rrggbb colour (WCAG). */
export function luminance(color) {
  return color.slice(1).match(/../g).reduce((total, part, index) => {
    const channel = Number.parseInt(part, 16) / 255;
    const linear = channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
    return total + linear * [0.2126, 0.7152, 0.0722][index];
  }, 0);
}

/**
 * CSS for the office page in the harness: its colour variables set from the harness theme. `html:root` outranks the
 * office's own `:root` rules, wherever this sheet lands. Returns '' for colours it can't use, which leaves the office's
 * own look in place.
 * @param {{background: string, surface: string, accent: string}} colors
 */
export function officeThemeCss(colors) {
  if (!colors || !hex(colors.background) || !hex(colors.surface) || !hex(colors.accent)) return '';
  const background = colors.background.toLowerCase();
  const accent = colors.accent.toLowerCase();
  const light = luminance(background) > 0.179;
  const ink = light ? '#15171c' : '#eef1f5';
  // A surface too close to the text to read on falls back to the background, as in the harness.
  const surfaceLuminance = luminance(colors.surface);
  const contrast = light ? (surfaceLuminance + 0.05) / 0.05 : 1.05 / (surfaceLuminance + 0.05);
  const surface = contrast < 4.5 ? background : colors.surface.toLowerCase();
  const mix = (a, b, percent) => `color-mix(in srgb, ${a}, ${b} ${percent}%)`;
  const variables = {
    '--bg': background,
    '--surface': surface,
    '--surface-2': mix(surface, ink, 7),
    '--line': mix(background, ink, 22),
    '--control-line': mix(background, ink, 40),
    '--text': ink,
    '--muted': mix(ink, background, 35),
    '--accent': accent,
    '--accent-hover': mix(accent, ink, 14),
    // Accent-coloured text must stay readable on the background, so it leans toward the text colour.
    '--accent-text': mix(accent, ink, light ? 30 : 25),
    '--accent-soft': mix(background, accent, 18),
    '--accent-line': mix(accent, background, 25),
    '--accent-ink': luminance(accent) > 0.179 ? '#000' : '#fff',
    '--user-bubble': mix(background, accent, light ? 14 : 22),
    '--chosen-soft': mix(background, accent, light ? 16 : 24),
    '--tag-bg': mix(surface, ink, 12),
    '--title-text': mix(accent, ink, light ? 30 : 45),
    '--info-text-2': mix(ink, background, 30),
    // The office's status colours are made for dark panels; on a light theme they need deeper shades to read.
    ...(light ? {
      '--warn-text': '#8a5300', '--warn-soft': '#fbeed4',
      '--danger-text': '#b42318', '--danger-soft': '#fde4e1',
      '--ok-text': '#24753a', '--info-text': '#1f5fae', '--caution-text': '#8a6400', '--good': '#2e9d4a', '--bad': '#c62828',
      '--code-bg': mix(surface, ink, 5),
    } : {}),
  };
  const rules = [`html:root { ${Object.entries(variables).map(([name, value]) => `${name}: ${value};`).join(' ')} color-scheme: ${light ? 'light' : 'dark'}; }`];
  // The 3D room is always a dark night-time scene, so with a light theme its name tags, status key and view
  // controls keep dark-theme text and panels (with the theme's accent) to stay readable on it.
  if (light) rules.push('html:root .stage { --text: #eef1f5; --muted: #a1adbd; --surface: #141b24; --surface-2: #1d2733; --line: #354252; --control-line: #71829b; ' +
    `--accent-text: ${mix(accent, '#eef1f5', 35)}; color-scheme: dark; color: var(--text); }`);
  return rules.join('\n');
}
