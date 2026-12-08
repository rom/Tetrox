# Tetrox build helpers.
VERSION ?= $(shell git describe --tags --always --dirty 2>/dev/null || echo dev)
GOFLAGS  := -trimpath
LDFLAGS  := -s -w -X main.version=$(VERSION)
BIN      := bin/tetrox

.PHONY: all build run test test-go test-js vet fmt cross clean certs install

all: test build

# CGO must be disabled: the sandbox uses syscall.AllThreadsSyscall, which is
# unavailable in cgo binaries. This also yields a fully static binary.
build:
	CGO_ENABLED=0 go build $(GOFLAGS) -ldflags '$(LDFLAGS)' -o $(BIN) ./cmd/tetrox

run: build
	./$(BIN) -config configs/tetrox.dev.json

test: vet test-go test-js

test-go:
	go test -race ./...

test-js:
	node --test tests/js/*.test.mjs

vet:
	go vet ./...
	@test -z "$$(gofmt -l .)" || (gofmt -l . && exit 1)

fmt:
	gofmt -w .

cross:
	CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build $(GOFLAGS) -ldflags '$(LDFLAGS)' -o bin/tetrox-linux-amd64 ./cmd/tetrox
	CGO_ENABLED=0 GOOS=linux GOARCH=arm64 go build $(GOFLAGS) -ldflags '$(LDFLAGS)' -o bin/tetrox-linux-arm64 ./cmd/tetrox

certs:
	./scripts/gen-selfsigned.sh -d localhost -i 127.0.0.1 -o ./tls

install: build
	sudo ./scripts/install.sh $(BIN)

clean:
	rm -f bin/tetrox bin/tetrox-linux-amd64 bin/tetrox-linux-arm64
