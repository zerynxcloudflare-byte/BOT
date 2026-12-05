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
  validate=getattr(RADAR,"valid_host",None) or getattr(RADAR,"valid_worker_host")
  self.assertTrue(validate("bot.example.workers.dev"))
  for value in ("","https://example.com","127.0.0.1","bad_host.example","single-label","example.com:443"):
   with self.subTest(value=value):self.assertFalse(validate(value))
 def test_health_path_validation(self):
  validate=getattr(RADAR,"valid_path",None) or getattr(RADAR,"valid_health_path")
  self.assertTrue(validate("/"))
  self.assertTrue(validate("/api/health/live"))
  for value in ("","api/health","/a b","/x\r\ny"):
   with self.subTest(value=value):self.assertFalse(validate(value))
 def test_only_supported_tls_ports_are_scanned(self):
  self.assertTrue(all(RADAR.supported_port(p) for p in (443,8443,2053,2083,2087,2096)))
  self.assertFalse(any(RADAR.supported_port(p) for p in (80,8080,22,53,444)))
 def test_source_networks_are_ipv4_only_and_valid(self):
  parse=getattr(RADAR,"parse_networks",None) or getattr(RADAR,"parse_cidr_lines")
  rows=parse("104.16.0.0/20\n2001:db8::/32\nnot-a-cidr")
  self.assertEqual(len(rows),1)
  self.assertEqual(rows[0],ipaddress.ip_network("104.16.0.0/20"))
 def test_seed_ips_are_public_ipv4(self):
  parse=getattr(RADAR,"parse_ips",None) or getattr(RADAR,"parse_ip_lines")
  rows=parse("104.16.0.1\n8.8.8.8\n10.0.0.1\n2001:db8::1")
  self.assertEqual(rows,["104.16.0.1","8.8.8.8"])

 def test_only_official_cloudflare_ipv4_edges_are_probed(self):
  self.assertTrue(RADAR.is_cloudflare_edge_ip("104.16.0.1"))
  self.assertFalse(RADAR.is_cloudflare_edge_ip("8.8.8.8"))
  networks=RADAR.parse_networks("104.16.0.0/20")
  self.assertTrue(networks)
  sampled=RADAR.sample_ips(networks,32)
  self.assertTrue(sampled)
  self.assertTrue(all(RADAR.is_cloudflare_edge_ip(ip) for ip in sampled))
if __name__=="__main__":unittest.main()
