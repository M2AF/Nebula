import Ajv from 'ajv';
import { workspaceTools, workspaceWriteTools } from './workspace-tools.mjs';
import { shellTool } from './shell-tool.mjs';
import { githubTool } from './github-tool.mjs';

const ajv = new Ajv();

const definitions = [
  ['browser_observe', 'Read the current page (or another tab by tabId) and optionally see its screenshot. Automatically includes any user text highlights, annotations, or selected text on the page.', {
    visual: { type: 'boolean' },
    tabId: { type: 'string', minLength: 1, maxLength: 40 }
  }, ['visual']],
  ['browser_click_control', 'Click a visible control by exact accessible role and label.', {

    role: { type: 'string', enum: ['button', 'link', 'checkbox', 'tab', 'menuitem'] },
    label: { type: 'string', minLength: 1, maxLength: 256 }
  }],
  ['browser_click_point', 'Click within the last screenshot in normalized coordinates. Top left (0,0), bottom right (999,999).', {

    x: { type: 'integer', minimum: 0, maximum: 999 },
    y: { type: 'integer', minimum: 0, maximum: 999 }
  }],
  ['browser_scroll', 'Scroll vertically in viewport pixels (positive is down).', {

    dy: { type: 'integer', minimum: -1500, maximum: 1500 }
  }]
];

const extended = [
  ['browser_follow_link', 'Follow the exact URL of a link from the last browser_observe result. Prefer this over a screenshot click for links.', {
    url: { type: 'string', pattern: '^https?://', maxLength: 2048 }
  }],
  ['browser_read', 'Read the active page (or another tab by tabId) main text in sections. Start at offset 0, then use nextOffset if you need more.', {
    offset: { type: 'integer', minimum: 0, maximum: 50000 },
    tabId: { type: 'string', minLength: 1, maxLength: 40 }
  }, ['offset']],
  ['browser_open', 'Open a public HTTP(S) link or URL when needed for the user task. Read the resulting page with browser_observe.', {
    url: { type: 'string', pattern: '^https?://', maxLength: 2048 }
  }],
  ['browser_search', 'Search the public web and return matching result URLs. Next, call browser_open on the relevant result URLs, then call browser_observe or browser_read on each opened page before answering. Do not repeat browser_search with slightly different queries once you have results.', {
    query: { type: 'string', minLength: 1, maxLength: 350 }
  }],
  ['browser_click', 'Click an interactive element by its [number] from the latest browser_observe. Preferred way to click buttons, links, tabs, and checkboxes.', {
    element: { type: 'integer', minimum: 0, maximum: 500 }
  }],
  ['browser_type', 'Type text into a text field by its [number] from the latest browser_observe. Replaces the current value unless clear is false. Set submit to true to press Enter afterwards (for example to run a search).', {
    element: { type: 'integer', minimum: 0, maximum: 500 },
    text: { type: 'string', maxLength: 5000 },
    submit: { type: 'boolean' },
    clear: { type: 'boolean' }
  }, ['element', 'text']],
  ['browser_select', 'Choose an option in a dropdown (select element) by its [number] and the option text.', {
    element: { type: 'integer', minimum: 0, maximum: 500 },
    option: { type: 'string', minLength: 1, maxLength: 200 }
  }],
  ['browser_press', 'Press a key in the page, for example Enter to submit, Escape to close a dialog, or Tab to move focus.', {
    key: { type: 'string', enum: ['Enter', 'Escape', 'Tab', 'Backspace', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'PageUp', 'PageDown', 'Home', 'End', 'Space'] }
  }],
  ['browser_tabs', 'List all open browser tabs with their tabId, title, URL, active flag, and loading status.', {}],
  ['browser_new_tab', 'Open a new browser tab (optionally loading a public HTTP(S) URL immediately). Set active to false to open in the background without switching away.', {
    url: { type: 'string', pattern: '^https?://', maxLength: 2048 },
    active: { type: 'boolean' }
  }, []],
  ['browser_switch_tab', 'Switch the active browser tab by its tabId from browser_tabs.', {
    tabId: { type: 'string', minLength: 1, maxLength: 40 }
  }],
  ['browser_close_tab', 'Close a browser tab by its tabId from browser_tabs.', {
    tabId: { type: 'string', minLength: 1, maxLength: 40 }
  }],
  ['browser_annotations', 'Read the user\'s text highlights, current selected text, drawn boxes/arrows, and pinned notes on the active tab (or specified tabId).', {
    tabId: { type: 'string', minLength: 1, maxLength: 40 }
  }, []],
  ['browser_highlight', 'Highlight a specific visible passage of text on the current page (or tabId) so the user can see what you are referencing.', {
    text: { type: 'string', minLength: 2, maxLength: 300 },
    color: { type: 'string', enum: ['yellow', 'cyan', 'pink', 'green'] },
    note: { type: 'string', maxLength: 200 },
    tabId: { type: 'string', minLength: 1, maxLength: 40 }
  }, ['text']]
];
function toTool([name, description, properties, required = Object.keys(properties)]) {
  return {
    type: 'function', function: {
      name, description, parameters: {
        type: 'object', properties, required, additionalProperties: false
      }
    }
  };
}
export const browserTools = definitions.map(toTool);
export const desktopBrowserTools = [...browserTools, ...extended.map(toTool)];

const validators = new Map([...desktopBrowserTools, githubTool, ...workspaceTools, ...workspaceWriteTools, shellTool].map(({ function: tool }) => [
  tool.name, ajv.compile(tool.parameters)
]));

export function validateCall(name, args) {
  const check = validators.get(name);
  if (!check) throw new Error('Tool is unavailable.');
  if (!check(args)) throw new Error('Invalid tool arguments. ' + ajv.errorsText(check.errors));
}
