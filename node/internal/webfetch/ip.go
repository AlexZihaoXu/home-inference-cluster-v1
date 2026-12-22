// Package webfetch is the node's optional web proxy: a small fetcher service that makes one outgoing HTTP
// request for the web server (search calls and page reads) and returns the raw reply, and the node's client for
// it. The fetcher never trusts its caller: it allows http and https to public addresses only, checks the address
// it actually connects to (so DNS rebinding can't get around the check), re-checks every redirect, and caps size
// and time. See docs/node-api.md ("Web proxy") and docs/running-the-node.md.
//
// The address and URL rules mirror the web server's (web/server/src/web/ip.ts and safe-fetch.ts); both test
// suites read the same cases (web/server/test/address-cases.json).
package webfetch

import (
	"net/netip"
	"strings"
)

type ipRange struct {
	p   netip.Prefix
	why string
}

func r(s, why string) ipRange { return ipRange{netip.MustParsePrefix(s), why} }

// IANA IPv4 Special-Purpose Address Registry, plus multicast and the reserved block (same list as ip.ts).
var v4Blocked = []ipRange{
	r("0.0.0.0/8", "this network"),
	r("10.0.0.0/8", "private"),
	r("100.64.0.0/10", "shared address space (CGNAT, Tailscale)"),
	r("127.0.0.0/8", "loopback"),
	r("169.254.0.0/16", "link-local"),
	r("172.16.0.0/12", "private"),
	r("192.0.0.0/24", "IETF protocol assignments"),
	r("192.0.2.0/24", "documentation"),
	r("192.31.196.0/24", "AS112"),
	r("192.52.193.0/24", "AMT"),
	r("192.88.99.0/24", "6to4 relay anycast"),
	r("192.168.0.0/16", "private"),
	r("192.175.48.0/24", "AS112"),
	r("198.18.0.0/15", "benchmarking"),
	r("198.51.100.0/24", "documentation"),
	r("203.0.113.0/24", "documentation"),
	r("224.0.0.0/4", "multicast"),
	r("240.0.0.0/4", "reserved"), // includes 255.255.255.255
}

// IPv6: only global unicast (2000::/3) may pass, minus the special blocks inside it. That leaves out loopback,
// unspecified, IPv4-compatible, NAT64 (64:ff9b::/96 and 64:ff9b:1::/48), discard, unique local, link-local,
// site-local and multicast. IPv4-mapped addresses are judged by the IPv4 address inside.
var (
	v6Global  = netip.MustParsePrefix("2000::/3")
	v6Blocked = []ipRange{
		r("2001::/23", "IETF protocol assignments (Teredo, ORCHID, …)"),
		r("2001:db8::/32", "documentation"),
		r("2002::/16", "6to4"),
		r("3fff::/20", "documentation"),
	}
)

// ParseIP parses a literal IP address: dotted-decimal IPv4 (no leading zeros, no short or hex forms) or IPv6,
// optionally in brackets. Zones ("fe80::1%eth0") are refused.
func ParseIP(s string) (netip.Addr, bool) {
	s = strings.TrimSuffix(strings.TrimPrefix(s, "["), "]")
	if s == "" || strings.Contains(s, "%") {
		return netip.Addr{}, false
	}
	a, err := netip.ParseAddr(s)
	if err != nil {
		return netip.Addr{}, false
	}
	return a, true
}

// BlockedReason says why an address may not be used, or "" when it is public.
func BlockedReason(a netip.Addr) string {
	if !a.IsValid() || a.Zone() != "" {
		return "not an IP address"
	}
	if a.Is4() {
		for _, b := range v4Blocked {
			if b.p.Contains(a) {
				return b.why
			}
		}
		return ""
	}
	if a.Is4In6() {
		if why := BlockedReason(a.Unmap()); why != "" {
			return "IPv4-mapped " + why
		}
		return ""
	}
	if !v6Global.Contains(a) {
		return "not global unicast IPv6 (loopback, link-local, unique local, multicast, mapped or reserved)"
	}
	for _, b := range v6Blocked {
		if b.p.Contains(a) {
			return b.why
		}
	}
	return ""
}

// BlockedReasonText is BlockedReason for text; anything that is not a literal IP address is refused.
func BlockedReasonText(s string) string {
	a, ok := ParseIP(s)
	if !ok {
		return "not an IP address"
	}
	return BlockedReason(a)
}
