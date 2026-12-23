// Nebula branding for the FilmCraft and WordCraft sources that Margin Videoshoot and Margin Word are built from
// (both MIT OR Apache-2.0). Applied to a clean checkout of the pinned tag by craft-build.mjs before compiling:
//  1. removes the upstream community links from the editors: the Discord buttons, the Community section, the
//     website/GitHub items in the Help menu and the About panel, and the update checker;
//  2. renames the product in user-visible text (string literals and the translation tables) to the Margin name.
// Licence texts and NOTICE files are untouched and still ship with each add-on (craft-build copies them).
// Every structural edit must match exactly as often as stated (once by default), so an upstream change fails the build instead of slipping through.
import {readFile, readdir, writeFile} from 'node:fs/promises';
import {join, relative} from 'node:path';

export const craftApps = Object.freeze({
  filmcraft: {name: 'FilmCraft', margin: 'Margin Videoshoot', web: 'apps/filmcraft-web'},
  wordcraft: {name: 'WordCraft', margin: 'Margin Word', web: 'apps/wordcraft-web'}
});

async function edit(dir, path, changes) {
  const file = join(dir, path), raw = await readFile(file, 'utf8'), crlf = raw.includes('\r\n');
  let text = crlf ? raw.replaceAll('\r\n', '\n') : raw;
  for (const [from, to, count = 1] of changes) {
    if (from instanceof RegExp) {
      const hits = text.match(new RegExp(from.source, from.flags.includes('g') ? from.flags : from.flags + 'g'))?.length || 0;
      if (hits !== count) throw Error(`${path}: expected ${count} match(es) for ${from}, found ${hits}`);
      text = text.replace(from, to);
    } else {
      const hits = text.split(from).length - 1;
      if (hits !== count) throw Error(`${path}: expected ${count} match(es) for ${JSON.stringify(from.slice(0, 70))}, found ${hits}`);
      text = text.replaceAll(from, () => to);
    }
  }
  await writeFile(file, crlf ? text.replaceAll('\n', '\r\n') : text);
}

const structural = {
  filmcraft: [
    ['crates/ui-egui/src/header.rs', [
      // The Discord pill left of the workspace name; the sequence title still centres in the space left of it.
      [/    \/\/ Community: a labelled Discord button, always one click away\.\n    \{\n[\s\S]*?ui\.painter\(\)\.galley\(pos2\(r\.min\.x \+ 25\.0[^\n]*\n/,
        '    {\n        let r = Rect::from_min_size(pos2(wr.min.x - 2.0, rect.center().y - 12.0), vec2(0.0, 24.0));\n'],
      ['\n        if resp.clicked() {\n            crate::links::open(app, ui.ctx(), crate::links::DISCORD);\n        }\n    }\n', '\n    }\n']
    ]],
    ['crates/ui-egui/src/links.rs', [
      [/pub const ALL: \[\(&str, &str, &str\); 5\] = \[[\s\S]*?\n\];/, 'pub const ALL: [(&str, &str, &str); 0] = [];'],
      // The upstream community, website and repository addresses (only upstream tests still name the constants).
      [/pub const (DISCORD|WEBSITE|APP_PAGE|GITHUB|ISSUES): &str = "[^"]*";/g, 'pub const $1: &str = "";', 5]
    ]],
    ['crates/ui-egui/src/menus.rs', [
      ['    uic!("help.discord", "Join the ArtCraft Discord…", ["Help"], None),\n', ''],
      ['    uic!("help.website", "ArtCraft Website", ["Help"], None),\n', ''],
      ['    uic!("help.appPage", "FilmCraft on getartcraft.com", ["Help"], None),\n', ''],
      ['    uic!("help.github", "FilmCraft on GitHub", ["Help"], None),\n', ''],
      ['    uic!("help.reportIssue", "Report an Issue…", ["Help"], None),\n', ''],
      ['    uic!("app.checkForUpdates", "Check for Updates…", ["Help"], None),\n', '']
    ]],
    ['crates/ui-egui/src/panels/keyboard.rs', [
      ['    uic!("help.filmcraftHelp", "FilmCraft Help…", ["Help"], Some("F1")),\n', ''],
      // The help command (still callable by id) opens nothing: its page is the upstream repository's docs.
      ['pub const HELP_URL: &str = "https://github.com/storytold/filmcraft/tree/main/docs";', 'pub const HELP_URL: &str = "";'],
      ['            crate::links::open(app, ctx, HELP_URL);\n', '']
    ]],
    ['crates/ui-egui/src/panels/import_mode.rs', [
      // Recent projects stay; the wordmark, "Community" title and link buttons below them go.
      [/    let y = recent\(app, ui, rect, 90\.0 \+ 150\.0 \+ 36\.0\);\n    \/\/ Community and project links\.\n[\s\S]*?\n        x = r\.max\.x \+ 12\.0;\n    \}\n/,
        '    let _ = recent(app, ui, rect, 90.0 + 150.0 + 36.0);\n']
    ]],
    ['crates/ui-egui/src/panels/settings.rs', [
      [/            if button\(app, ui, "settings\.help", tl!\("Help"\), false\) \{\n[^\n]*links::GITHUB[^\n]*\n            \}\n/, '']
    ]],
    ['crates/ui-egui/src/panels/dialogs.rs', [
      // About: name, version and licence line only.
      [/    \/\/ ArtCraft wordmark \(first-party trademark, docs\/brand\/\)\.\n[\s\S]*?\n    link\(ui, "reportIssue"[^\n]*\n/,
        '    let _ = (&t, links::ALL.len(), Icon::Chat, icons::paint as fn(&egui::Painter, egui::Rect, Icon, egui::Color32));\n' +
        '    ui.heading(crate::os_window::name());\n    ui.label(tlf!("Version {version}", version = crate::os_window::display_version()));\n']
    ]]
  ],
  wordcraft: [
    // The community button in the title bar and the backstage foot is off and cannot be turned on.
    ['crates/ui-egui/src/prefs.rs', [[/            show_discord: true,\n/, '            show_discord: false,\n']]],
    ['crates/ui-egui/src/chrome/title_bar.rs', [['    if app.ui.show_discord {\n', '    if false && app.ui.show_discord {\n']]],
    ['crates/ui-egui/src/backstage.rs', [['    let show_discord = app.ui.show_discord;\n', '    let show_discord = false && app.ui.show_discord;\n']]],
    ['crates/ui-egui/src/options.rs', [[/\n[^\n]*b\("general\.showCommunity", tl!\("Show the community button in the title bar"\), app\.ui\.show_discord\),/, '']]],
    ['crates/ui-egui/src/app/commands.rs', [
      ['            "ui.discord" => {\n                self.canvas.open_url = Some("https://discord.gg/artcraft".into());\n                json!({})\n            }\n',
        '            "ui.discord" => json!({}),\n']
    ]],
    ['crates/ui-egui/src/ribbon/review.rs', [
      [/        Button::command\(CommandRef::new\("ui\.checkForUpdates"\)\)\n[\s\S]*?        Button::command\(CommandRef::new\("ui\.discord"\)\)\n[\s\S]*?            \.show\(ui\);\n/, '']
    ]],
    ['crates/ui-egui/src/keytips.rs', [[', c("Community Discord", "ui.discord")', '']]],
    // About: name, blurb and version; no outside links.
    ['crates/ui-egui/src/credits.rs', [
      [/\.links\(\[\n\s*AboutLink::new\("getartcraft\.com\/apps\/wordcraft"[\s\S]*?\]\)\n\s*\.built_with\("MIT OR Apache-2\.0\. Copyright \(c\) 2026 ArtCraft Team and the WordCraft contributors\."\.to_string\(\)\);/,
        '.built_with("MIT OR Apache-2.0".to_string());'],
      [/\.links\(\[\n\s*AboutLink::new\(tl!\("getartcraft\.com\/apps\/wordcraft"\)[\s\S]*?\]\)\n\s*\.built_with\(tl!\("MIT OR Apache-2\.0\. Copyright \(c\) 2026 ArtCraft Team and the WordCraft contributors\."\)\.to_string\(\)\)/,
        '.built_with("MIT OR Apache-2.0".to_string())'],
      ['\\nPart of the Crafting Apps from the ArtCraft team.', '', 2]
    ]],
    // The sample document's link pointed at the upstream website.
    ['crates/engine/src/sample.rs', [['link: Some("https://getartcraft.com/".into())', 'link: Some("https://example.com/".into())']]]
  ]
};

// craft-libs (shared by both editors): the LaTeX writer's header comment names the upstream app and site.
export const libsStructural = [
  ['crates/latex/src/export.rs', [['    o.push_str("% Written by WordCraft (https://getartcraft.com/apps/wordcraft).\\n");\n', '']]],
  // A built-in colour theme carries the upstream suite's name in the theme picker; its id stays for saved settings.
  ['crates/theme/themes/artcraft.json', [['"name": "ArtCraft",', '"name": "Nebula",']]]
];

/** Translation tables: rows (and comment lines) for the removed community, website and update links go entirely. */
export const scrubTsv = text => text.split(/(?<=\n)/).filter(line => !/discord|getartcraft|storytold|artcraft/i.test(line)).join('');

const named = /(FilmCraft|WordCraft|ArtCraft)/;
// Rust tokens that can hold a quote: comments, raw strings r"…" / r#"…"#, strings "…" and char literals ('"', '\'').
// Scanning them in one pass keeps the scanner in step; only the string literals are renamed (isString).
const literal = /\/\/[^\n]*|\/\*[\s\S]*?\*\/|r(#*)"[\s\S]*?"\1|b?"(?:[^"\\]|\\[\s\S])*"|b?'(?:[^'\\\n]|\\(?:x[0-9a-fA-F]{2}|u\{[0-9a-fA-F]{1,6}\}|.))'/g;
const isString = token => /^(r#*"|b?")/.test(token);
const skipDir = name => ['target', 'tests', 'benches', 'examples', 'testkit', '.git', 'node_modules', 'docs', 'corpus'].includes(name);
const skipFile = name => /(^|_)tests?\.rs$|_test\.rs$/.test(name);

async function* files(dir, root = dir) {
  for (const entry of await readdir(dir, {withFileTypes: true})) {
    if (entry.isDirectory()) { if (!skipDir(entry.name)) yield* files(join(dir, entry.name), root); }
    else if (/\.(rs|tsv)$/.test(entry.name) && !skipFile(entry.name)) yield relative(root, join(dir, entry.name));
  }
}

/** The display renames: FilmCraft/WordCraft become the Margin name; ArtCraft leftovers become Nebula. */
export function renameText(text, app) {
  const {name, margin} = craftApps[app];
  return text.replaceAll(name, margin).replaceAll('ArtCraft', 'Nebula');
}

/** Rename the product inside Rust string literals only (identifiers, comments and file-format ids stay). */
export function renameRust(source, app) {
  return source.replace(literal, lit => isString(lit) && named.test(lit) ? renameText(lit, app) : lit);
}

export async function applyBrand(dir, app) {
  if (!craftApps[app]) throw Error('Unknown Craft app: ' + app);
  for (const [path, changes] of structural[app]) await edit(dir, path, changes);
  let renamed = 0;
  for (const top of ['crates', craftApps[app].web]) for await (const path of files(join(dir, top), dir)) {
    const file = join(dir, path), before = await readFile(file, 'utf8');
    const after = path.endsWith('.tsv') ? renameText(scrubTsv(before), app) : renameRust(before, app);
    if (after !== before) { await writeFile(file, after); renamed++; }
  }
  return {structural: structural[app].length, renamed};
}

/** The same for a craft-libs checkout, which both editors share: either product name becomes its Margin name. */
export async function applyLibsBrand(dir) {
  for (const [path, changes] of libsStructural) await edit(dir, path, changes);
  const rename = text => text.replaceAll('FilmCraft', 'Margin Videoshoot').replaceAll('WordCraft', 'Margin Word').replaceAll('ArtCraft', 'Nebula');
  let renamed = 0;
  for await (const path of files(join(dir, 'crates'), dir)) {
    const file = join(dir, path), before = await readFile(file, 'utf8');
    const after = path.endsWith('.tsv') ? rename(scrubTsv(before)) : before.replace(literal, lit => isString(lit) && named.test(lit) ? rename(lit) : lit);
    if (after !== before) { await writeFile(file, after); renamed++; }
  }
  return {structural: libsStructural.length, renamed};
}

if (process.argv[1]?.endsWith('craft-brand.mjs')) {
  const [dir, app] = process.argv.slice(2);
  console.log(await applyBrand(dir, app));
}
