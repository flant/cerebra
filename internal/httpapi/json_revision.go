package httpapi

import (
	"bytes"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"io"
)

func decodeJSONWithNumbers(r io.Reader, target any) error {
	decoder := json.NewDecoder(r)
	decoder.UseNumber()
	return decoder.Decode(target)
}

func jsonRevision(data []byte) (string, error) {
	var value any
	if err := decodeJSONWithNumbers(bytes.NewReader(data), &value); err != nil {
		return "", err
	}
	canonical, err := json.Marshal(value)
	if err != nil {
		return "", err
	}
	return fmt.Sprintf("%x", sha256.Sum256(canonical)), nil
}
