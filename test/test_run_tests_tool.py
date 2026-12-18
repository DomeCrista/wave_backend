import importlib.util
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('run_tests_tool', ROOT / 'tools' / 'run_tests.py')
tool = importlib.util.module_from_spec(spec)
spec.loader.exec_module(tool)

T = tool.TEST_DIR
F = tool.FRONT_DIR
PY = [T / 'test_refuels.py', T / 'test_share.py', T / 'test_auth.py']
JS = [F / 'car208.test.cjs', F / 'next.test.cjs']
BODY = {
    PY[0]: 'from backend.costs.refuels import RefuelService',
    PY[1]: 'from backend.web import share_links',
    PY[2]: 'from backend.web.auth import X',
    JS[0]: "require('../../gui/wave/src/car208.js')",
    JS[1]: "require('./harness.cjs')",
}


def pick(*files):
    return tool.select(list(files), PY, JS, reader=lambda p: BODY[p])


class SelectTest(unittest.TestCase):
    def test_module_name(self):
        self.assertEqual('backend.costs.refuels', tool.module_name('backend/costs/refuels.py'))
        self.assertEqual('backend.web', tool.module_name('backend/web/__init__.py'))

    def test_backend_module_selects_importing_tests(self):
        py, js = pick('backend/costs/refuels.py')
        self.assertEqual([PY[0]], sorted(py))
        self.assertEqual({}, js)

    def test_from_package_import_module(self):
        py, _ = pick('backend/web/share_links.py')
        self.assertEqual([PY[1]], sorted(py))

    def test_wide_file_selects_everything_python(self):
        py, _ = pick('backend/core/storage.py')
        self.assertEqual(sorted(PY), sorted(py))
        py, _ = pick('backend/web/api.py')
        self.assertEqual(sorted(PY), sorted(py))

    def test_frontend_source_selects_loading_node_tests(self):
        py, js = pick('gui/wave/src/car208.js')
        self.assertEqual({}, py)
        self.assertEqual([JS[0]], sorted(js))

    def test_test_file_selects_itself_and_docs_select_nothing(self):
        py, _ = pick('test/test_share.py')
        self.assertEqual([PY[1]], sorted(py))
        self.assertEqual(({}, {}), pick('docs/project-context/CHANGELOG.md', 'deprecated/x.py'))


if __name__ == '__main__':
    unittest.main()
