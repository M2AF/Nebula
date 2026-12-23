// Stroke icons (24×24) for Margin E-Books, matching the other Margin apps.
const paths = {
  library: '<path d="M4 4h4v16H4zM10 4h4v16h-4z"/><path d="m16.5 4.6 3.9 1 -3.9 15-3.9-1z"/>',
  folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"/>',
  book: '<path d="M4 18.5v-13A2.5 2.5 0 0 1 6.5 3H20v18H6.5a2.5 2.5 0 0 1 0-5H20"/><path d="M8.5 7.5h7"/>',
  contents: '<path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/>',
  bookmark: '<path d="M6 3h12v18l-6-4-6 4Z"/>',
  bookmarked: '<path d="M6 3h12v18l-6-4-6 4Z" fill="currentColor"/>',
  type: '<path d="M4 20 9 6l5 14M5.8 15h6.4M15 20l3.2-8 3.2 8M16 17.6h4.4"/>',
  play: '<path d="M7 4.5v15l12-7.5Z"/>',
  pause: '<path d="M7 4h3.5v16H7zM13.5 4H17v16h-3.5z"/>',
  stop: '<rect x="5.5" y="5.5" width="13" height="13" rx="1.5"/>',
  back: '<path d="M11 6 5 12l6 6M19 6l-6 6 6 6"/>',
  forward: '<path d="m13 6 6 6-6 6M5 6l6 6-6 6"/>',
  left: '<path d="m15 5-7 7 7 7"/>',
  right: '<path d="m9 5 7 7-7 7"/>',
  search: '<circle cx="11" cy="11" r="6.5"/><path d="m16 16 4.5 4.5"/>',
  trash: '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/>',
  voice: '<path d="M11 5 6 9H3v6h3l5 4Z"/><path d="M15.5 8.5a5 5 0 0 1 0 7M18.5 5.5a9 9 0 0 1 0 13"/>',
  minimize: '<path d="M5 12h14"/>',
  expand: '<path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7"/>',
  restore: '<path d="M4 14h6v6M20 10h-6V4M14 10l7-7M3 21l7-7"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>',
};
export function icon(name, size = 18) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[name] || ''}</svg>`;
}
