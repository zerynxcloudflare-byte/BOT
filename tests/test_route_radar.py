import importlib.util
from pathlib import Path
import ipaddress
import unittest

SCRIPT=Path(__file__).resolve().parents[1]/"scripts"/"route-radar.py"
SPEC=importlib.util.spec_from_file_location("zerynx_route_radar",SCRIPT)
RADAR=importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(RADAR)

class RadarTests(unittest.TestCase):
 def test_worker_host_validation(self):
  self.assertTrue(RADAR.valid_host("bot.example.workers.dev"))
  for value in ("","https://example.com","127.0.0.1","bad_host.example","single-label","example.com:443"):
   with self.subTest(value=value):self.assertFalse(RADAR.valid_host(value))
 def test_health_path_validation(self):
  self.assertTrue(RADAR.valid_path("/"))
  self.assertTrue(RADAR.valid_path("/api/health/live"))
  for value in ("","api/health","/a b","/x\\r\\ny"):
   with self.subTest(value=value):self.assertFalse(RADAR.valid_path(value))
 def test_only_supported_tls_ports_are_scanned(self):
  self.assertTrue(RADAR.supported_port(443))
  self.assertTrue(RADAR.supported_port(8443))
  self.assertFalse(RADAR.supported_port(80))
  self.assertFalse(RADAR.supported_port("not-a-port"))
 def test_source_networks_are_ipv4_only_and_valid(self):
  rows=RADAR.parse_networks("104.16.0.0/20\\n2001:db8::/32\\nnot-a-cidr")
  self.assertEqual(len(rows),1)
  self.assertEqual(rows[0],ipaddress.ip_network("104.16.0.0/20"))
 def test_seed_ips_are_public_ipv4(self):
  rows=RADAR.parse_ips("104.16.0.1\\n8.8.8.8\\n10.0.0.1\\n2001:db8::1")
  self.assertEqual(rows,["104.16.0.1","8.8.8.8"])

if __name__=="__main__":unittest.main()
