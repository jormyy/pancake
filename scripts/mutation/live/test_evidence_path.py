import subprocess
import tempfile
import unittest
from pathlib import Path

from run import require_external_evidence


class ExternalEvidenceTest(unittest.TestCase):
    def test_repository_evidence_is_refused(self):
        with tempfile.TemporaryDirectory() as directory:
            repository = Path(directory) / 'repo'
            repository.mkdir()
            with self.assertRaises(SystemExit):
                require_external_evidence(repository / 'evidence', repository)
            with self.assertRaises(SystemExit):
                require_external_evidence(repository, repository)

    def test_external_evidence_is_accepted(self):
        with tempfile.TemporaryDirectory() as directory:
            repository = Path(directory) / 'repo'
            repository.mkdir()
            evidence = Path(directory) / 'evidence'
            self.assertEqual(require_external_evidence(evidence, repository), evidence.resolve())


if __name__ == '__main__':
    unittest.main()
