package main

import (
	"bufio"
	"bytes"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"os/signal"
	"syscall"

	"golang.org/x/crypto/bcrypt"
	"golang.org/x/sys/unix"
)

const (
	defaultBcryptCost = 12
	maxBcryptBytes    = 72
	maxPasswordInput  = 1024
)

func runHashPassword(args []string, stdin io.Reader, stdout, stderr io.Writer, isTerminal bool, readHidden func(prompt string) ([]byte, error)) error {
	fs := flag.NewFlagSet("hash-password", flag.ContinueOnError)
	fs.SetOutput(stderr)
	cost := fs.Int("cost", defaultBcryptCost, "bcrypt cost factor (4-31)")
	if err := fs.Parse(args); err != nil {
		return err
	}
	if fs.NArg() > 0 {
		return errors.New("pass the password via stdin or interactive prompt, not as a command-line argument")
	}
	if *cost < bcrypt.MinCost || *cost > bcrypt.MaxCost {
		return fmt.Errorf("cost must be between %d and %d", bcrypt.MinCost, bcrypt.MaxCost)
	}

	var password []byte
	var err error
	if isTerminal {
		password, err = readHidden("Password: ")
		if err != nil {
			return err
		}
		confirm, err := readHidden("Confirm password: ")
		if err != nil {
			clear(password)
			return err
		}
		match := bytes.Equal(password, confirm)
		clear(confirm)
		if !match {
			clear(password)
			return errors.New("passwords do not match")
		}
	} else {
		password, err = readPasswordStdin(stdin)
		if err != nil {
			return err
		}
	}
	defer clear(password)

	if len(password) == 0 {
		return errors.New("password must not be empty")
	}
	if len(password) > maxBcryptBytes {
		return fmt.Errorf("password exceeds %d-byte bcrypt limit", maxBcryptBytes)
	}

	hash, err := bcrypt.GenerateFromPassword(password, *cost)
	if err != nil {
		return err
	}
	_, err = fmt.Fprintln(stdout, string(hash))
	return err
}

func readPasswordStdin(r io.Reader) ([]byte, error) {
	data, err := io.ReadAll(io.LimitReader(r, maxPasswordInput+1))
	if err != nil {
		return nil, err
	}
	if len(data) > maxPasswordInput {
		clear(data)
		return nil, fmt.Errorf("password exceeds %d-byte bcrypt limit", maxBcryptBytes)
	}
	data = bytes.TrimSuffix(data, []byte("\n"))
	data = bytes.TrimSuffix(data, []byte("\r"))
	return data, nil
}

func isTerminalFD(fd int) bool {
	_, err := unix.IoctlGetTermios(fd, ioctlReadTermios)
	return err == nil
}

func readPasswordTTY(in *os.File, stderr io.Writer, prompt string) ([]byte, error) {
	fd := int(in.Fd())
	orig, err := unix.IoctlGetTermios(fd, ioctlReadTermios)
	if err != nil {
		return nil, err
	}
	noEcho := *orig
	noEcho.Lflag &^= unix.ECHO
	noEcho.Lflag |= unix.ICANON | unix.ISIG
	if err := unix.IoctlSetTermios(fd, ioctlWriteTermios, &noEcho); err != nil {
		return nil, err
	}

	// Restore echo even when the user aborts at the prompt with Ctrl+C.
	restore := func() {
		_ = unix.IoctlSetTermios(fd, ioctlWriteTermios, orig)
	}
	defer restore()

	sigCh := make(chan os.Signal, 1)
	signal.Notify(sigCh, syscall.SIGINT, syscall.SIGTERM)
	defer signal.Stop(sigCh)
	done := make(chan struct{})
	defer close(done)
	go func() {
		select {
		case <-sigCh:
			restore()
			_, _ = fmt.Fprintln(stderr)
			os.Exit(130)
		case <-done:
		}
	}()

	if _, err := fmt.Fprint(stderr, prompt); err != nil {
		return nil, err
	}
	line, err := bufio.NewReader(io.LimitReader(in, maxPasswordInput+1)).ReadBytes('\n')
	_, _ = fmt.Fprintln(stderr)
	if err != nil && !errors.Is(err, io.EOF) {
		clear(line)
		return nil, err
	}
	line = bytes.TrimSuffix(line, []byte("\n"))
	line = bytes.TrimSuffix(line, []byte("\r"))
	return line, nil
}
