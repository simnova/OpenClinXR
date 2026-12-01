// Certificate issuance for Lane 72B direct-IP pinning.
//
// A bootstrap viewer may load from a separate trustworthy local origin and
// pin the transport leaf: the server advertises only the certificate
// fingerprint (SHA-256), never private material. Certificates are ECDSA
// P-256, carry IP SANs (localhost / loopback by default), and live at most
// MaxCertDays (13) days per the lane brief.
package wt72b

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/hex"
	"encoding/pem"
	"errors"
	"fmt"
	"math/big"
	"net"
	"os"
	"time"
)

// MaxCertDays is the hard ceiling on leaf lifetime (brief: <= 13 days).
const MaxCertDays = 13

// DefaultCertDays is the default leaf lifetime used by the generator.
const DefaultCertDays = 7

// CertOptions configures leaf issuance. IPs defaults to 127.0.0.1 and ::1.
type CertOptions struct {
	IPs      []net.IP
	DNSNames []string
	Org      string
	Days     int
	CertFile string
	KeyFile  string
}

// CertInfo describes an issued leaf and its public fingerprints.
type CertInfo struct {
	CertFile   string
	KeyFile    string
	NotAfter   time.Time
	IPSANs     []net.IP
	FprintDER  string // hex SHA-256 of DER cert: use with serverCertificateHashes
	FprintSPKI string // hex SHA-256 of SubjectPublicKeyInfo
}

// GenerateCert issues a self-signed ECDSA P-256 leaf per CertOptions and
// writes PEM cert/key files. Days must be within [1, MaxCertDays].
func GenerateCert(o CertOptions) (*CertInfo, error) {
	days := o.Days
	if days == 0 {
		days = DefaultCertDays
	}
	if days < 1 || days > MaxCertDays {
		return nil, fmt.Errorf("wt72b: cert lifetime %d days outside [1,%d]", o.Days, MaxCertDays)
	}
	if o.CertFile == "" || o.KeyFile == "" {
		return nil, errors.New("wt72b: cert and key output paths required")
	}
	ips := o.IPs
	if len(ips) == 0 {
		ips = []net.IP{net.ParseIP("127.0.0.1"), net.ParseIP("::1")}
	}
	for _, ip := range ips {
		if ip == nil {
			return nil, errors.New("wt72b: unparsable IP SAN")
		}
	}
	org := o.Org
	if org == "" {
		org = "lane72b-direct-ip"
	}
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		return nil, err
	}
	serial, err := rand.Int(rand.Reader, new(big.Int).Lsh(big.NewInt(1), 128))
	if err != nil {
		return nil, err
	}
	now := time.Now()
	tmpl := &x509.Certificate{
		SerialNumber: serial,
		Subject:      pkix.Name{Organization: []string{org}, CommonName: "lane72b-direct-ip"},
		NotBefore:    now.Add(-5 * time.Minute),
		NotAfter:     now.Add(time.Duration(days) * 24 * time.Hour),
		KeyUsage:     x509.KeyUsageDigitalSignature,
		ExtKeyUsage:  []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
		IPAddresses:  ips,
		DNSNames:     o.DNSNames,
	}
	der, err := x509.CreateCertificate(rand.Reader, tmpl, tmpl, &key.PublicKey, key)
	if err != nil {
		return nil, err
	}
	leaf, err := x509.ParseCertificate(der)
	if err != nil {
		return nil, err
	}
	certPEM := pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der})
	keyDER, err := x509.MarshalECPrivateKey(key)
	if err != nil {
		return nil, err
	}
	keyPEM := pem.EncodeToMemory(&pem.Block{Type: "EC PRIVATE KEY", Bytes: keyDER})
	if err := os.WriteFile(o.CertFile, certPEM, 0o600); err != nil {
		return nil, err
	}
	if err := os.WriteFile(o.KeyFile, keyPEM, 0o600); err != nil {
		return nil, err
	}
	return &CertInfo{
		CertFile:   o.CertFile,
		KeyFile:    o.KeyFile,
		NotAfter:   leaf.NotAfter,
		IPSANs:     ips,
		FprintDER:  FingerprintDER(der),
		FprintSPKI: FingerprintSPKI(leaf),
	}, nil
}

// FingerprintDER returns the hex SHA-256 of the DER certificate, the value a
// WebTransport client pins via serverCertificateHashes.
func FingerprintDER(der []byte) string {
	sum := sha256.Sum256(der)
	return hex.EncodeToString(sum[:])
}

// FingerprintSPKI returns the hex SHA-256 of the leaf public key.
func FingerprintSPKI(leaf *x509.Certificate) string {
	sum := sha256.Sum256(leaf.RawSubjectPublicKeyInfo)
	return hex.EncodeToString(sum[:])
}

// LoadServerTLS loads the leaf for the HTTP/3 server.
func LoadServerTLS(certFile, keyFile string) (tls.Certificate, error) {
	return tls.LoadX509KeyPair(certFile, keyFile)
}
