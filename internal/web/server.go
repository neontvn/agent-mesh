/*
Copyright 2026.

Licensed under the Apache License, Version 2.0 (the "License");
you may not use this file except in compliance with the License.
You may obtain a copy of the License at

    http://www.apache.org/licenses/LICENSE-2.0
*/

package web

import (
	"context"
	"embed"
	"encoding/json"
	"io/fs"
	"log"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/gorilla/websocket"

	"github.com/neontvn/agent-mesh/internal/events"
)

//go:embed all:static
var embeddedFS embed.FS

// upgrader transitions an HTTP connection to a WebSocket. CheckOrigin is
// permissive because the UI is intended for local development; production
// deployment would tighten this.
var upgrader = websocket.Upgrader{
	CheckOrigin: func(r *http.Request) bool { return true },
}

// Server hosts the visualization UI (static files) and the live event stream
// (WebSocket).
type Server struct {
	Bus     *EventBus
	Store   events.Store
	Invoker DemoInvoker
}

// DemoInvoker executes an operator-triggered capability request through the
// same control-plane selection and data-plane transport used by sidecars.
type DemoInvoker interface {
	Invoke(ctx context.Context, capability string, payload []byte, caller string) ([]byte, error)
}

// NewServer constructs a Server backed by the given event bus.
func NewServer(bus *EventBus, store events.Store) *Server {
	return &Server{Bus: bus, Store: store}
}

// WithDemoInvoker enables the dashboard's demo invocation endpoint.
func (s *Server) WithDemoInvoker(invoker DemoInvoker) *Server {
	s.Invoker = invoker
	return s
}

// Handler returns the HTTP handler. Static files are served at "/", the
// WebSocket endpoint at "/ws".
func (s *Server) Handler() http.Handler {
	mux := http.NewServeMux()

	staticFS, err := fs.Sub(embeddedFS, "static")
	if err != nil {
		log.Fatalf("embed sub: %v", err)
	}
	mux.Handle("/", noCache(http.FileServer(http.FS(staticFS))))

	mux.HandleFunc("/ws", s.handleWS)
	mux.HandleFunc("/api/events", s.handleEventsAPI)
	mux.HandleFunc("/api/invocations", s.handleInvocationsAPI)
	mux.HandleFunc("/api/demo/invoke", s.handleDemoInvokeAPI)
	return mux
}

type demoInvokeRequest struct {
	Capability string          `json:"capability"`
	Payload    json.RawMessage `json:"payload"`
	Caller     string          `json:"caller"`
}

func (s *Server) handleDemoInvokeAPI(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/json")
	if r.Method != http.MethodPost {
		w.WriteHeader(http.StatusMethodNotAllowed)
		_ = json.NewEncoder(w).Encode(map[string]any{"ok": false, "error": "method not allowed"})
		return
	}
	if s.Invoker == nil {
		w.WriteHeader(http.StatusServiceUnavailable)
		_ = json.NewEncoder(w).Encode(map[string]any{"ok": false, "error": "demo invocation is not configured"})
		return
	}

	r.Body = http.MaxBytesReader(w, r.Body, 64<<10)
	decoder := json.NewDecoder(r.Body)
	decoder.DisallowUnknownFields()
	var request demoInvokeRequest
	if err := decoder.Decode(&request); err != nil {
		w.WriteHeader(http.StatusBadRequest)
		_ = json.NewEncoder(w).Encode(map[string]any{"ok": false, "error": "request must contain valid JSON"})
		return
	}

	request.Capability = strings.TrimSpace(request.Capability)
	request.Caller = strings.TrimSpace(request.Caller)
	if request.Capability == "" || len(request.Capability) > 128 {
		w.WriteHeader(http.StatusBadRequest)
		_ = json.NewEncoder(w).Encode(map[string]any{"ok": false, "error": "capability is required and must be 128 characters or fewer"})
		return
	}
	if len(request.Payload) == 0 || string(request.Payload) == "null" {
		w.WriteHeader(http.StatusBadRequest)
		_ = json.NewEncoder(w).Encode(map[string]any{"ok": false, "error": "payload is required"})
		return
	}
	if request.Caller == "" {
		request.Caller = "dashboard-demo"
	}
	if len(request.Caller) > 128 {
		w.WriteHeader(http.StatusBadRequest)
		_ = json.NewEncoder(w).Encode(map[string]any{"ok": false, "error": "caller must be 128 characters or fewer"})
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), 45*time.Second)
	defer cancel()
	started := time.Now()
	output, err := s.Invoker.Invoke(ctx, request.Capability, request.Payload, request.Caller)
	duration := time.Since(started).Milliseconds()
	if err != nil {
		log.Printf("demo invocation failed: %v", err)
		w.WriteHeader(http.StatusBadGateway)
		_ = json.NewEncoder(w).Encode(map[string]any{
			"ok": false, "error": err.Error(), "duration_ms": duration,
		})
		return
	}

	var result any
	if err := json.Unmarshal(output, &result); err != nil {
		result = string(output)
	}
	if err := json.NewEncoder(w).Encode(map[string]any{
		"ok": true, "capability": request.Capability, "caller": request.Caller,
		"duration_ms": duration, "result": result,
	}); err != nil {
		log.Printf("demo invocation encode failed: %v", err)
	}
}

func (s *Server) handleInvocationsAPI(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	limit := 100
	if raw := r.URL.Query().Get("limit"); raw != "" {
		parsed, err := strconv.Atoi(raw)
		if err != nil {
			http.Error(w, "invalid limit", http.StatusBadRequest)
			return
		}
		limit = parsed
	}
	result, err := s.Store.ListInvocations(r.Context(), events.InvocationListOptions{Limit: limit})
	if err != nil {
		log.Printf("invocations query failed: %v", err)
		http.Error(w, "invocations unavailable", http.StatusInternalServerError)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	if err := json.NewEncoder(w).Encode(map[string]any{"invocations": result}); err != nil {
		log.Printf("invocations encode failed: %v", err)
	}
}

func noCache(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		next.ServeHTTP(w, r)
	})
}

func (s *Server) handleEventsAPI(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	limit := 100
	if raw := r.URL.Query().Get("limit"); raw != "" {
		parsed, err := strconv.Atoi(raw)
		if err != nil {
			http.Error(w, "invalid limit", http.StatusBadRequest)
			return
		}
		limit = parsed
	}
	result, err := s.Store.ListRecent(r.Context(), events.ListOptions{
		Limit: limit,
		Type:  r.URL.Query().Get("type"),
	})
	if err != nil {
		log.Printf("events query failed: %v", err)
		http.Error(w, "events unavailable", http.StatusInternalServerError)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	if err := json.NewEncoder(w).Encode(map[string]any{"events": result}); err != nil {
		log.Printf("events encode failed: %v", err)
	}
}

// handleWS upgrades to a WebSocket and forwards every event published on
// the bus until the client disconnects.
func (s *Server) handleWS(w http.ResponseWriter, r *http.Request) {
	conn, err := upgrader.Upgrade(w, r, nil)
	if err != nil {
		log.Printf("ws upgrade failed: %v", err)
		return
	}
	defer conn.Close()

	sub := s.Bus.Subscribe()
	defer s.Bus.Unsubscribe(sub)

	for event := range sub {
		data, err := json.Marshal(event)
		if err != nil {
			log.Printf("event encode: %v", err)
			continue
		}
		if err := conn.WriteMessage(websocket.TextMessage, data); err != nil {
			return
		}
	}
}
