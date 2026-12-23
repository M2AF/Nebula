"""Build a discovery snapshot from explicit roots; no installation or model calls."""
import argparse
import re
from pathlib import Path


def category(name):
    groups = [
        ('Wii and reverse engineering', r'^(wii-|brawl-)'),
        ('Blockchain and cryptocurrency', r'wallet|blockchain|cardano|solana|evm-|eutxo|crypto-|onchain-|pumpfun|^monad$'),
        ('3D graphics and games', r'threejs|blender|sprite-sheet'),
        ('Creative and media', r'image|nft-|photo-|video-|art-themes|pet|anonymous-region'),
        ('Web and infrastructure', r'cloudflare|workers|wrangler|sandbox|durable|agents-sdk|turnstile|web-perf|nextjs|supabase|foundry|deploy-model|capacity|preset|customize|finetuning'),
        ('Documents, design, and publishing', r'canva|pages|sites|document|spreadsheet|excel|presentation|pdf|blog-post|template-creator|artifact-template|visualize|write-page|space|schedule'),
        ('Software engineering', r'^coding-|fullstack|debug|architecture-review|github|playwright|visual-iteration|zip-project'),
        ('Agent and workflow management', r'.*'),
    ]
    return next(title for title, pattern in groups if re.search(pattern, name, re.I))


def metadata(text):
    match = re.match(r'^---\r?\n(.*?)\r?\n---', text, re.S)
    fields = {}
    if not match:
        return fields
    lines = match[1].splitlines()
    for index, line in enumerate(lines):
        field = re.match(r'^([\w-]+):\s*(.*)', line)
        if not field:
            continue
        key, value = field.groups()
        if re.fullmatch(r'[>|][+-]?', value):
            parts = []
            for following in lines[index + 1:]:
                if following and not following[0].isspace():
                    break
                parts.append(following.strip())
            value = ' '.join(parts)
        fields[key] = value.strip().strip('\"\'')
    return fields


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--root', action='append', required=True, metavar='LABEL=PATH',
                        help='Repeat for each host/provider. Recursively finds SKILL.md; use trusted, narrow roots.')
    parser.add_argument('--output', type=Path, default=Path(__file__).resolve().parents[1] / 'references' / 'catalog.md')
    args = parser.parse_args()
    records = {}
    for spec in args.root:
        label, separator, directory = spec.partition('=')
        if not separator or not label or not directory:
            parser.error('--root must be LABEL=PATH')
        root = Path(directory)
        if not root.is_dir():
            parser.error(f'Root does not exist: {root}')
        for path in sorted(root.rglob('SKILL.md')):
            if any(p in {'node_modules', '.git', '__pycache__'} for p in path.relative_to(root).parts):
                continue
            fields = metadata(path.read_text(encoding='utf-8-sig'))
            # Nebula resolves by folder slug; frontmatter may contain a human title.
            name = re.sub(r'[^a-z0-9-]+', '-', path.parent.name.lower()).strip('-')
            if name == 'skill-library':
                continue
            description = ' '.join(fields.get('description', '').split())
            if not description:
                raise ValueError(f'Missing description: {path}')
            key = (name, description)
            records.setdefault(key, set()).add(label)
    lines = ['# Skill discovery catalog', '',
             'Generated snapshot of installed skill metadata. Host labels identify where a variant was found,',
             'not guaranteed availability in this session. Match the live catalog, then read the selected SKILL.md.',
             'Different descriptions for the same name are preserved as runtime variants. Plugin names may be',
             'namespaced differently by the host. This reference is loaded only when needed.', '']
    grouped = {}
    for (name, description), hosts in sorted(records.items()):
        grouped.setdefault(category(name), []).append((name, description, hosts))
    for title, entries in sorted(grouped.items()):
        slug = re.sub(r'[^a-z0-9]+', '-', title.lower()).strip('-')
        filename = slug + '.md'
        lines.extend([f'- [{title}]({filename}) ({len(entries)} metadata variants)'])
        detail = [f'# {title}', '', 'Match the live host catalog before loading these skills.', '']
        for name, description, hosts in entries:
            detail.append(f'- **{name}** [{", ".join(sorted(hosts))}]: {description}')
        args.output.parent.mkdir(parents=True, exist_ok=True)
        (args.output.parent / filename).write_text('\n'.join(detail) + '\n', encoding='utf-8')
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text('\n'.join(lines), encoding='utf-8')
    print(f'{len(records)} metadata variants, {len({name for name, _ in records})} skill names -> {args.output}')


if __name__ == '__main__':
    main()
