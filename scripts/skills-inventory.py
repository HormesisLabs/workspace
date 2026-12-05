#!/usr/bin/env python3
"""Read-only skill inventory. Requires PyYAML; prints JSON, never installs/updates.

Usage: python3 scripts/skills-inventory.py [--home PATH] [--project PATH]
Presence on disk is not proof a running agent discovered or loaded a skill.
"""
import argparse
from collections import Counter, defaultdict
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import re

import yaml

SKIP = {'.git', 'node_modules', 'worktrees', '__pycache__'}


def inspect_skill(folder):
    result = {'path': str(folder), 'symlink': folder.is_symlink(), 'issues': []}
    try:
        result['resolvedPath'] = str(folder.resolve(strict=True))
        path = folder / 'SKILL.md'
        if not path.is_file():
            result['issues'].append('missing-skill-file')
            return result
        if path.stat().st_size > 2 * 1024 * 1024:
            result['issues'].append('skill-file-over-2mb')
            return result
        raw = path.read_bytes()
        text = raw.decode('utf-8-sig')
        result.update(sha256=hashlib.sha256(raw).hexdigest(), lines=len(text.splitlines()))
        header = re.match(r'\A---\s*\r?\n(.*?)\r?\n---(?:\r?\n|$)', text, re.S)
        if not header:
            result['issues'].append('missing-frontmatter')
            return result
        data = yaml.safe_load(header.group(1))
        if not isinstance(data, dict):
            result['issues'].append('invalid-frontmatter')
            return result
        name, description = data.get('name'), data.get('description')
        result['name'] = name if isinstance(name, str) else None
        if not isinstance(name, str) or not re.fullmatch(r'[a-z0-9]+(?:-[a-z0-9]+)*', name) or len(name) > 64:
            result['issues'].append('invalid-portable-name')
        elif name != folder.name:
            result['issues'].append('folder-name-differs')
        if not isinstance(description, str) or not description.strip():
            result['issues'].append('missing-description')
        else:
            result['descriptionChars'] = len(description)
            if len(description) > 1024:
                result['issues'].append('description-over-1024')
        result['providerFields'] = sorted(str(k) for k in data if k in {
            'allowed-tools', 'context', 'agent', 'hooks', 'disable-model-invocation', 'user-invocable',
        })
        result['openaiMetadata'] = (folder / 'agents' / 'openai.yaml').is_file()
    except FileNotFoundError:
        result['issues'].append('broken-symlink' if folder.is_symlink() else 'missing-path')
    except (OSError, RuntimeError, UnicodeError, yaml.YAMLError) as exc:
        result['issues'].append('unreadable-or-invalid')
        result['errorType'] = type(exc).__name__
    return result


def scan_root(root, recursive=False):
    report = {'root': str(root), 'exists': root.is_dir(), 'mode': 'cached-or-source' if recursive else 'direct', 'skills': []}
    if not root.is_dir():
        return report
    if recursive:
        # Do not follow directory symlinks here: direct exposure is inventoried
        # separately, and arbitrary links can cycle or leave the source tree.
        for current, dirs, files in os.walk(root, followlinks=False):
            dirs[:] = sorted(d for d in dirs if d not in SKIP)
            if 'SKILL.md' in files:
                report['skills'].append(inspect_skill(Path(current)))
    else:
        for child in sorted(root.iterdir()):
            if child.name.startswith('.'):
                continue
            if child.is_file():
                continue  # standalone command/instruction files are not skill folders
            if child.is_symlink() or (child / 'SKILL.md').is_file():
                report['skills'].append(inspect_skill(child))
    report['issueCounts'] = dict(Counter(issue for s in report['skills'] for issue in s['issues']))
    return report


def inventory(home, project):
    roots = [
        scan_root(home / '.claude/skills'), scan_root(home / '.agents/skills'),
        scan_root(home / '.codex/skills'), scan_root(home / '.codex/skills/.system', True),
        scan_root(project / '.claude/skills'), scan_root(project / '.agents/skills'),
        scan_root(home / '.claude/skills', True),
        scan_root(home / '.claude/plugins/cache', True),
        scan_root(home / '.codex/plugins/cache', True),
    ]
    names = defaultdict(set)
    for root in roots:
        for skill in root['skills']:
            if skill.get('name') and skill.get('resolvedPath'):
                names[skill['name']].add(skill['resolvedPath'])
    return {
        'generatedAt': datetime.now(timezone.utc).isoformat(),
        'limits': 'Disk inventory and portable metadata checks only; not runtime activation, dependency, license or behavior validation. Cache entries may be inactive. Default home paths; custom CLI roots and ancestor-project discovery need separate inspection.',
        'roots': roots,
        'duplicateNamesAtDistinctPaths': {name: sorted(paths) for name, paths in sorted(names.items()) if len(paths) > 1},
    }


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--home', type=Path, default=Path.home())
    parser.add_argument('--project', type=Path, default=Path.cwd())
    args = parser.parse_args()
    print(json.dumps(inventory(args.home.resolve(), args.project.resolve()), indent=2))
