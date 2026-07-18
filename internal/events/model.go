/*
Copyright 2026.

Licensed under the Apache License, Version 2.0 (the "License");
you may not use this file except in compliance with the License.
You may obtain a copy of the License at

    http://www.apache.org/licenses/LICENSE-2.0
*/

package events

import (
	"context"
	"time"
)

const (
	TypeAgentRegistered    = "agent_registered"
	TypeAgentUnregistered  = "agent_unregistered"
	TypeAgentHeartbeat     = "agent_heartbeat"
	TypeAgentHealthChanged = "agent_health_changed"
	TypeInvokeStarted      = "invoke_started"
	TypeInvokeCompleted    = "invoke_completed"
	TypeTaskUpdated        = "task_updated"
)

// Event is the canonical backend representation persisted to Postgres and
// broadcast to dashboard subscribers.
type Event struct {
	ID           int64          `json:"id,omitempty"`
	Type         string         `json:"type"`
	OccurredAt   time.Time      `json:"occurred_at"`
	InvocationID string         `json:"invocation_id,omitempty"`
	RequestID    string         `json:"request_id,omitempty"`
	TraceID      string         `json:"trace_id,omitempty"`
	Source       string         `json:"source,omitempty"`
	Destination  string         `json:"destination,omitempty"`
	AgentID      string         `json:"agent_id,omitempty"`
	Capability   string         `json:"capability,omitempty"`
	Method       string         `json:"method,omitempty"`
	State        string         `json:"state,omitempty"`
	Status       string         `json:"status,omitempty"`
	LatencyMs    *int64         `json:"latency_ms,omitempty"`
	PayloadBytes *int64         `json:"payload_bytes,omitempty"`
	Data         map[string]any `json:"data"`
}

// Invocation is the durable, consolidated view of one sidecar-to-sidecar
// invocation attempt. The raw lifecycle events remain available separately.
type Invocation struct {
	InvocationID string     `json:"invocation_id"`
	StartedAt    time.Time  `json:"started_at"`
	CompletedAt  *time.Time `json:"completed_at,omitempty"`
	RequestID    string     `json:"request_id,omitempty"`
	TraceID      string     `json:"trace_id,omitempty"`
	Caller       string     `json:"caller"`
	Callee       string     `json:"callee"`
	Capability   string     `json:"capability"`
	Method       string     `json:"method"`
	Status       string     `json:"status"`
	LatencyMs    *int64     `json:"latency_ms,omitempty"`
	PayloadBytes *int64     `json:"payload_bytes,omitempty"`
}

// Timestamp preserves compatibility with older WebSocket consumers that read
// "timestamp" instead of "occurred_at".
func (e Event) Timestamp() time.Time {
	return e.OccurredAt
}

// Store persists and queries mesh events.
type Store interface {
	Save(context.Context, Event) (Event, error)
	ListRecent(context.Context, ListOptions) ([]Event, error)
	ListInvocations(context.Context, InvocationListOptions) ([]Invocation, error)
	Close()
}

type ListOptions struct {
	Limit int
	Type  string
}

type InvocationListOptions struct {
	Limit int
}

// Publisher broadcasts already-persisted events to live subscribers.
type Publisher interface {
	PublishEvent(Event)
}

// Recorder normalizes event payloads, persists them, then broadcasts the saved
// event. Heartbeats are intentionally not persisted.
type Recorder struct {
	store     Store
	publisher Publisher
}

func NewRecorder(store Store, publisher Publisher) *Recorder {
	return &Recorder{store: store, publisher: publisher}
}

func (r *Recorder) Record(ctx context.Context, eventType string, data map[string]any) (Event, error) {
	if eventType == TypeAgentHeartbeat {
		return Event{}, nil
	}
	event := Normalize(eventType, data)
	saved, err := r.store.Save(ctx, event)
	if err != nil {
		return Event{}, err
	}
	if r.publisher != nil {
		r.publisher.PublishEvent(saved)
	}
	return saved, nil
}
