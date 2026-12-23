const readable = role => role.replaceAll('_', ' ');
const short = (text, limit) => { const line = String(text ?? '').replace(/\s*\n\s*/g, ' ⏎ ').trim(); return line.length > limit ? line.slice(0, limit) + '…' : line; };
const field = entry => entry?.status === 'present' ? entry.value : undefined;
const textRoles = new Set(['text', 'entry', 'password_text', 'document_text', 'editbar']);
const listRoles = new Set(['table_cell', 'list_item', 'tree_item', 'icon']);
const skippedRoles = new Set(['file_chooser', 'table_column_header', 'filler', 'panel']);

/** Two clicks open files and select words. On a button or menu the second click undoes the first, so those get one. */
export const clicksFor = (element, count) => !element || listRoles.has(element.role) || textRoles.has(element.role) || element.role === 'terminal' ? count : 1;

/**
 * Turns the desktop accessibility outline from NOCA into numbered controls with exact positions, so a model can pick
 * "Mousepad" by number instead of estimating where it is in the picture.
 * Only controls that can be reached with a click are listed: those of the panels, open menus and the active window.
 */
export function vmElements(outline, { width, height, limit = 90 }) {
  const byRef = new Map(outline.map(node => [node.ref, node]));
  const windowOf = node => {
    for (let at = node; at; at = byRef.get(at.parent_ref)) if (byRef.get(at.parent_ref)?.role === 'application') return at;
  };
  const windows = outline.filter(node => byRef.get(node.parent_ref)?.role === 'application' && node.bounds?.width > 10 && node.visible)
    .map(node => ({ ref: node.ref, app: field(byRef.get(node.parent_ref).name), title: field(node.name) || '', active: node.states.includes('active'),
      // GTK 4 apps such as Pluto report positions relative to their own window, which always looks like the corner.
      placed: node.bounds.x !== 0 || node.bounds.y !== 0 }));
  const isPanel = window => window.app === 'xfce4-panel';
  const apps = windows.filter(window => window.title && !isPanel(window) && window.app !== 'xfdesktop');
  const someActive = apps.some(window => window.active);
  const reachable = new Set(windows.filter(window => window.app !== 'xfdesktop' &&
    (isPanel(window) || (window.placed && (!window.title || window.active || !someActive)))).map(window => window.ref));

  const elements = [];
  let printed = '';
  for (const node of outline) {
    const { bounds, states } = node;
    const role = node.role === 'toggle_button' ? 'button' : node.role;
    if (skippedRoles.has(role)) continue;
    if (!bounds || bounds.width < 4 || bounds.height < 4 || !states.includes('showing')) continue;
    const isText = textRoles.has(role);
    if (!isText && !listRoles.has(role) && !node.actions.some(action => action !== 'focus')) continue;
    const name = short(field(node.name) || field(node.description), 60);
    // The small icons inside a text field, such as "dialog-error-symbolic", are part of that field.
    if (!name && !isText || role === 'icon' && name.endsWith('-symbolic')) continue;
    const x = Math.round(bounds.x + bounds.width / 2), y = Math.round(bounds.y + bounds.height / 2);
    if (x < 0 || y < 0 || x >= width || y >= height || !reachable.has(windowOf(node)?.ref)) continue;
    // One entry per table row: its first cell with a name, such as the file name without its size and date.
    if (role === 'table_cell' && elements.at(-1)?.role === role && elements.at(-1).y === y) continue;
    const flags = [node.focused && 'focused', ...['checked', 'selected', 'expanded'].filter(state => states.includes(state)), !node.enabled && 'disabled'].filter(Boolean);
    const content = isText && !node.protected ? short(field(node.text) ?? field(node.value), 300) : '';
    elements.push({ role, x, y, line: readable(role) + (name ? ' "' + name + '"' : '') + (isText ? ' containing "' + content + '"' : '') +
      (flags.length ? ' (' + flags.join(', ') + ')' : '') });
    // What a terminal shows is listed on its own, line by line, so that columns and file names stay exact.
    if (role === 'terminal') printed ||= (field(node.text) ?? '').trimEnd().slice(-1200);
    if (elements.length === limit) break;
  }
  const active = apps.find(window => window.active);
  const lines = [];
  if (active) lines.push('Active window: "' + short(active.title, 80) + '"');
  const others = apps.filter(window => window !== active).map(window => '"' + short(window.title, 60) + '"');
  if (others.length) lines.push((active ? 'Other open windows: ' : 'Open windows: ') + others.join(', '));
  if (elements.length) lines.push('Controls you can click by number:', ...elements.map(({ line }, index) => '[' + (index + 1) + '] ' + line));
  if (printed) lines.push('Text in the terminal window, newest at the bottom:', printed);
  return { elements, text: lines.join('\n') };
}

// Runs inside the VM. NOCA's own listing ends after 200 controls, counts closed menus among them and so can miss an
// open dialog. This one skips whatever is not showing. The nodes have the shape of NOCA's outline.
const reader = `import json, os, subprocess
os.environ.setdefault('DISPLAY', ':0')
os.environ.setdefault('DBUS_SESSION_BUS_ADDRESS', 'unix:path=/run/user/%d/bus' % os.getuid())
import gi
gi.require_version('Atspi', '2.0')
from gi.repository import Atspi
Atspi.set_timeout(800, 800)
S = Atspi.StateType
states = {name: getattr(S, name.upper()) for name in ('showing', 'active', 'checked', 'selected', 'expanded', 'focused')}
roles = {'push button': 'button', 'table cell': 'table_cell', 'frame': 'window'}
out = []
def present(value): return {'status': 'present', 'value': value}
def walk(item, parent, depth):
    if depth > 40 or len(out) >= 3000: return
    held = item.get_state_set()
    found = [name for name, state in states.items() if held.contains(state)]
    if depth and 'showing' not in found: return
    role = item.get_role_name()
    node = {'ref': len(out) + 1, 'parent_ref': parent, 'role': roles.get(role, role.replace(' ', '_')), 'name': present(item.get_name()),
        'description': present(item.get_description()), 'states': found, 'focused': 'focused' in found, 'visible': 'showing' in found,
        'enabled': held.contains(S.SENSITIVE), 'protected': role == 'password text',
        'actions': [item.get_action_name(i) or 'press' for i in range(item.get_n_actions())] if item.get_action_iface() else []}
    if item.get_component_iface():
        box = item.get_extents(Atspi.CoordType.SCREEN)
        node['bounds'] = {'x': box.x, 'y': box.y, 'width': box.width, 'height': box.height}
    if role in ('text', 'entry', 'terminal') and item.get_text_iface():
        size = Atspi.Text.get_character_count(item)
        node['text'] = present(Atspi.Text.get_text(item, max(0, size - 1200) if role == 'terminal' else 0, size if role == 'terminal' else min(size, 1200)))
    out.append(node)
    ref = node['ref']
    for i in range(min(item.get_child_count(), 300)):
        try:
            child = item.get_child_at_index(i)
            if child: walk(child, ref, depth + 1)
        except Exception: pass
desktop = Atspi.get_desktop(0)
for i in range(desktop.get_child_count()):
    try: walk(desktop.get_child_at_index(i), None, 0)
    except Exception: pass
# Programs such as xterm expose nothing here. Name the active window anyway, so the listing does not hide it.
try:
    title = subprocess.run(['xdotool', 'getactivewindow', 'getwindowname'], capture_output=True, text=True, timeout=2).stdout.strip()
    if title and not any('active' in node['states'] and node.get('bounds', {}).get('width', 0) > 10 for node in out):
        app = len(out) + 1
        out.append({'ref': app, 'parent_ref': None, 'role': 'application', 'name': present(''), 'states': [], 'actions': []})
        out.append({'ref': app + 1, 'parent_ref': app, 'role': 'window', 'name': present(title), 'states': ['showing', 'active'],
            'visible': True, 'enabled': True, 'actions': [], 'bounds': {'x': 1, 'y': 1, 'width': 100, 'height': 100}})
except Exception: pass
print(json.dumps(out))`;
export const readerCommand = "python3 - 2>/dev/null <<'NEBULA'\n" + reader + '\nNEBULA';

/** The outline printed by readerCommand, or null when the VM could not produce one. */
export function parseOutline(output) {
  try {
    const nodes = JSON.parse(output);
    return Array.isArray(nodes) && nodes.length ? nodes : null;
  } catch { return null; }
}
