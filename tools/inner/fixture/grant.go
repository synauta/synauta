// SPDX-License-Identifier: AGPL-3.0-only
package fixture

import (
	"encoding/hex"
	"encoding/json"
	"synauta/inner"
)

// Keep the original bytes for authenticated comparison, including all fields
// outside the two leaf pins. Only the protected issuer supplies this value.
func Grant(b []byte) (inner.Grant, error) {
	var fields struct{ Viewer, Broker string }
	g := inner.Grant{Binding: b}
	if len(b) > 4096 || json.Unmarshal(b, &fields) != nil || len(fields.Viewer) != 64 || len(fields.Broker) != 64 {
		return inner.Grant{}, inner.ErrClosed
	}
	if _, err := hex.Decode(g.Viewer[:], []byte(fields.Viewer)); err != nil {
		return inner.Grant{}, inner.ErrClosed
	}
	if _, err := hex.Decode(g.Broker[:], []byte(fields.Broker)); err != nil {
		return inner.Grant{}, inner.ErrClosed
	}
	return g, nil
}
