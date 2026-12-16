package main

import (
	"bytes"
	"strings"
	"testing"

	"golang.org/x/crypto/bcrypt"
)

func TestHashPasswordStdin(t *testing.T) {
	var stdout, stderr bytes.Buffer
	err := runHashPassword([]string{"-cost", "4"}, strings.NewReader("correct-horse-battery\r\n"), &stdout, &stderr, false, nil)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	hash := strings.TrimSpace(stdout.String())
	if err := bcrypt.CompareHashAndPassword([]byte(hash), []byte("correct-horse-battery")); err != nil {
		t.Fatalf("hash does not match password: %v", err)
	}
	cost, err := bcrypt.Cost([]byte(hash))
	if err != nil || cost != 4 {
		t.Fatalf("got cost=%d err=%v, want 4", cost, err)
	}
}

func TestHashPasswordInteractive(t *testing.T) {
	var stdout, stderr bytes.Buffer
	var prompts []string
	answers := [][]byte{[]byte("secret-pass"), []byte("secret-pass")}
	read := func(prompt string) ([]byte, error) {
		prompts = append(prompts, prompt)
		ans := answers[0]
		answers = answers[1:]
		return append([]byte(nil), ans...), nil
	}
	if err := runHashPassword([]string{"-cost", "4"}, nil, &stdout, &stderr, true, read); err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if len(prompts) != 2 {
		t.Fatalf("got %d prompts, want 2", len(prompts))
	}
	hash := strings.TrimSpace(stdout.String())
	if err := bcrypt.CompareHashAndPassword([]byte(hash), []byte("secret-pass")); err != nil {
		t.Fatalf("hash does not match password: %v", err)
	}
}

func TestHashPasswordValidation(t *testing.T) {
	for _, tc := range []struct {
		name  string
		args  []string
		stdin string
		tty   bool
		reply [][]byte
		want  string
	}{
		{name: "positional arg", args: []string{"mysecret"}, want: "command-line argument"},
		{name: "cost too low", args: []string{"-cost", "3"}, stdin: "abc", want: "cost must be between"},
		{name: "cost too high", args: []string{"-cost", "32"}, stdin: "abc", want: "cost must be between"},
		{name: "empty stdin", args: []string{"-cost", "4"}, stdin: "\n", want: "must not be empty"},
		{name: "too long", args: []string{"-cost", "4"}, stdin: strings.Repeat("a", 73), want: "72-byte"},
		{name: "huge stdin", args: []string{"-cost", "4"}, stdin: strings.Repeat("a", 2048), want: "72-byte"},
		{
			name:  "mismatch",
			args:  []string{"-cost", "4"},
			tty:   true,
			reply: [][]byte{[]byte("one"), []byte("two")},
			want:  "do not match",
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var stdout, stderr bytes.Buffer
			replies := tc.reply
			read := func(_ string) ([]byte, error) {
				ans := replies[0]
				replies = replies[1:]
				return append([]byte(nil), ans...), nil
			}
			err := runHashPassword(tc.args, strings.NewReader(tc.stdin), &stdout, &stderr, tc.tty, read)
			if err == nil || !strings.Contains(err.Error(), tc.want) {
				t.Fatalf("got err=%v, want substring %q", err, tc.want)
			}
			if stdout.Len() != 0 {
				t.Fatalf("expected empty stdout on error, got %q", stdout.String())
			}
		})
	}
}
