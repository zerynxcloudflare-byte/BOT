import importlib.util
from pathlib import Path
import ipaddress,random,unittest
SCRIPT=Path(__file__).resolve().parents[1]/"scripts"/"route-radar.py"
SPEC=importlib.util.spec_from_file_location("zerynx_route_radar",SCRIPT)
RADAR=importlib.util.module_from_spec(SPEC);SPEC.loader.exec_module(RADAR)
class RadarTests(unittest.TestCase):
 def test_host_validation(self):
  self.assertTrue(RADAR.valid_worker_host("bot.example.workers.dev"))
  for value in ("","https://example.com","127.0.0.1","bad_host.example","single-label","example.com:443"):
   self.assertFalse(RADAR.valid_worker_host(value))
 def test_candidate_sampling_is_bounded_and_unique(self):
  nets=[ipaddress.ip_network("104.16.0.0/20"),ipaddress.ip_network("172.64.0.0/20")]
  rows=RADAR.candidates(nets,80,random.Random(7))
  self.assertLessEqual(len(rows),80);self.assertEqual(len(rows),len(set(rows)))
  self.assertTrue(all(any(ipaddress.ip_address(row) in net for net in nets) for row in rows))
 def test_quality_requires_two_successes_and_rewards_stability(self):
  self.assertIsNone(RADAR.score_candidate([30]))
  stable=RADAR.score_candidate([40,41,42]);jitter=RADAR.score_candidate([20,90,150]);partial=RADAR.score_candidate([40,41])
  self.assertGreater(stable["score"],jitter["score"]);self.assertGreater(stable["score"],partial["score"])
  self.assertEqual(stable["jitter_ms"],2)
if __name__=="__main__":unittest.main()
