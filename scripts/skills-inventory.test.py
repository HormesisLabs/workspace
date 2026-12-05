"""Run: python3 scripts/skills-inventory.test.py"""
import importlib.util
from pathlib import Path
import tempfile
import unittest

spec = importlib.util.spec_from_file_location('inventory', Path(__file__).with_name('skills-inventory.py'))
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


class InventoryTests(unittest.TestCase):
    def test_direct_links_and_broken_links_are_reported_without_mutation(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            source = root / 'source' / 'good'
            source.mkdir(parents=True)
            skill = source / 'SKILL.md'
            skill.write_text('---\nname: good\ndescription: Specific workflow\n---\nBody')
            exposed = root / 'exposed'
            exposed.mkdir()
            (exposed / 'good').symlink_to(source, target_is_directory=True)
            (exposed / 'gone').symlink_to(root / 'absent', target_is_directory=True)
            before = skill.read_bytes()
            report = module.scan_root(exposed)
            self.assertEqual(report['issueCounts'], {'broken-symlink': 1})
            self.assertEqual([s.get('name') for s in report['skills'] if not s['issues']], ['good'])
            self.assertEqual(skill.read_bytes(), before)
            self.assertTrue((exposed / 'gone').is_symlink())

    def test_source_walk_skips_worktrees_and_does_not_follow_cycles(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            (root / 'worktrees').mkdir()
            (root / 'worktrees/SKILL.md').write_text('hidden')
            (root / 'loop').symlink_to(root, target_is_directory=True)
            self.assertEqual(module.scan_root(root, recursive=True)['skills'], [])

    def test_missing_frontmatter_and_nonportable_names(self):
        with tempfile.TemporaryDirectory() as temp:
            folder = Path(temp) / 'railway'
            folder.mkdir()
            skill = folder / 'SKILL.md'
            skill.write_text('# Just prose')
            self.assertIn('missing-frontmatter', module.inspect_skill(folder)['issues'])
            skill.write_text('---\nname: Railway CLI Management\ndescription: Deploy\n---\n')
            self.assertIn('invalid-portable-name', module.inspect_skill(folder)['issues'])


if __name__ == '__main__':
    unittest.main()
