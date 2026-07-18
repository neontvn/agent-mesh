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
	"encoding/json"
	"fmt"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

const schemaSQL = `
CREATE TABLE IF NOT EXISTS mesh_events (
  id BIGSERIAL PRIMARY KEY,
  type TEXT NOT NULL,
  occurred_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),

  invocation_id TEXT,
  request_id TEXT,
  trace_id TEXT,

  source TEXT,
  destination TEXT,
  agent_id TEXT,
  capability TEXT,
  method TEXT,
  state TEXT,
  status TEXT,
  latency_ms BIGINT,
  payload_bytes BIGINT,

  data JSONB NOT NULL
);

ALTER TABLE mesh_events ADD COLUMN IF NOT EXISTS invocation_id TEXT;

CREATE TABLE IF NOT EXISTS mesh_invocations (
  invocation_id TEXT PRIMARY KEY,
  started_at TIMESTAMPTZ NOT NULL,
  completed_at TIMESTAMPTZ,
  request_id TEXT,
  trace_id TEXT,
  caller TEXT NOT NULL,
  callee TEXT NOT NULL,
  capability TEXT NOT NULL,
  method TEXT,
  status TEXT NOT NULL,
  latency_ms BIGINT,
  payload_bytes BIGINT
);

CREATE INDEX IF NOT EXISTS idx_mesh_events_occurred_at ON mesh_events (occurred_at DESC);
CREATE INDEX IF NOT EXISTS idx_mesh_events_type ON mesh_events (type);
CREATE INDEX IF NOT EXISTS idx_mesh_events_invocation_id ON mesh_events (invocation_id);
CREATE INDEX IF NOT EXISTS idx_mesh_events_request_id ON mesh_events (request_id);
CREATE INDEX IF NOT EXISTS idx_mesh_events_trace_id ON mesh_events (trace_id);
CREATE INDEX IF NOT EXISTS idx_mesh_events_agent_id ON mesh_events (agent_id);
CREATE INDEX IF NOT EXISTS idx_mesh_events_capability ON mesh_events (capability);
CREATE INDEX IF NOT EXISTS idx_mesh_invocations_started_at ON mesh_invocations (started_at DESC);
CREATE INDEX IF NOT EXISTS idx_mesh_invocations_status ON mesh_invocations (status);
`

type PostgresStore struct {
	pool *pgxpool.Pool
}

func NewPostgresStore(ctx context.Context, dsn string) (*PostgresStore, error) {
	pool, err := pgxpool.New(ctx, dsn)
	if err != nil {
		return nil, fmt.Errorf("create postgres pool: %w", err)
	}
	store := &PostgresStore{pool: pool}
	if err := store.pingAndInit(ctx); err != nil {
		pool.Close()
		return nil, err
	}
	return store, nil
}

func (s *PostgresStore) pingAndInit(ctx context.Context) error {
	if err := s.pool.Ping(ctx); err != nil {
		return fmt.Errorf("ping postgres: %w", err)
	}
	if _, err := s.pool.Exec(ctx, schemaSQL); err != nil {
		return fmt.Errorf("initialize event schema: %w", err)
	}
	return nil
}

func (s *PostgresStore) Save(ctx context.Context, event Event) (Event, error) {
	data, err := json.Marshal(event.Data)
	if err != nil {
		return Event{}, fmt.Errorf("marshal event data: %w", err)
	}

	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return Event{}, fmt.Errorf("begin event transaction: %w", err)
	}
	defer func() { _ = tx.Rollback(ctx) }()

	err = tx.QueryRow(ctx, `
INSERT INTO mesh_events (
  type, occurred_at, invocation_id, request_id, trace_id, source, destination, agent_id,
  capability, method, state, status, latency_ms, payload_bytes, data
) VALUES (
  $1, $2, nullif($3, ''), nullif($4, ''), nullif($5, ''), nullif($6, ''),
  nullif($7, ''), nullif($8, ''), nullif($9, ''), nullif($10, ''),
  nullif($11, ''), nullif($12, ''), $13, $14, $15
)
RETURNING id`,
		event.Type,
		event.OccurredAt,
		event.InvocationID,
		event.RequestID,
		event.TraceID,
		event.Source,
		event.Destination,
		event.AgentID,
		event.Capability,
		event.Method,
		event.State,
		event.Status,
		event.LatencyMs,
		event.PayloadBytes,
		data,
	).Scan(&event.ID)
	if err != nil {
		return Event{}, fmt.Errorf("insert event: %w", err)
	}
	if err := upsertInvocation(ctx, tx, event); err != nil {
		return Event{}, err
	}
	if err := tx.Commit(ctx); err != nil {
		return Event{}, fmt.Errorf("commit event transaction: %w", err)
	}
	return event, nil
}

func upsertInvocation(ctx context.Context, tx pgx.Tx, event Event) error {
	if event.InvocationID == "" || (event.Type != TypeInvokeStarted && event.Type != TypeInvokeCompleted) {
		return nil
	}
	if event.Type == TypeInvokeStarted {
		_, err := tx.Exec(ctx, `
INSERT INTO mesh_invocations (
  invocation_id, started_at, request_id, trace_id, caller, callee, capability,
  method, status, payload_bytes
) VALUES ($1, $2, nullif($3, ''), nullif($4, ''), $5, $6, $7, nullif($8, ''), $9, $10)
ON CONFLICT (invocation_id) DO NOTHING`,
			event.InvocationID, event.OccurredAt, event.RequestID, event.TraceID,
			event.Source, event.Destination, event.Capability, event.Method,
			event.Status, event.PayloadBytes,
		)
		if err != nil {
			return fmt.Errorf("insert invocation: %w", err)
		}
		return nil
	}

	_, err := tx.Exec(ctx, `
INSERT INTO mesh_invocations (
  invocation_id, started_at, completed_at, request_id, trace_id, caller, callee,
  capability, method, status, latency_ms, payload_bytes
) VALUES ($1, $2, $2, nullif($3, ''), nullif($4, ''), $5, $6, $7, nullif($8, ''), $9, $10, $11)
ON CONFLICT (invocation_id) DO UPDATE SET
  completed_at = EXCLUDED.completed_at,
  status = EXCLUDED.status,
  latency_ms = EXCLUDED.latency_ms,
  payload_bytes = EXCLUDED.payload_bytes,
  method = COALESCE(EXCLUDED.method, mesh_invocations.method)`,
		event.InvocationID, event.OccurredAt, event.RequestID, event.TraceID,
		event.Source, event.Destination, event.Capability, event.Method,
		event.Status, event.LatencyMs, event.PayloadBytes,
	)
	if err != nil {
		return fmt.Errorf("complete invocation: %w", err)
	}
	return nil
}

func (s *PostgresStore) ListRecent(ctx context.Context, opts ListOptions) ([]Event, error) {
	limit := opts.Limit
	if limit <= 0 {
		limit = 100
	}
	if limit > 500 {
		limit = 500
	}

	var (
		rows pgxRows
		err  error
	)
	if opts.Type != "" {
		rows, err = s.pool.Query(ctx, listRecentByTypeSQL, opts.Type, limit)
	} else {
		rows, err = s.pool.Query(ctx, listRecentSQL, limit)
	}
	if err != nil {
		return nil, fmt.Errorf("query events: %w", err)
	}
	defer rows.Close()

	var events []Event
	for rows.Next() {
		event, err := scanEvent(rows)
		if err != nil {
			return nil, err
		}
		events = append(events, event)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("read events: %w", err)
	}
	return events, nil
}

func (s *PostgresStore) ListInvocations(ctx context.Context, opts InvocationListOptions) ([]Invocation, error) {
	limit := opts.Limit
	if limit <= 0 {
		limit = 100
	}
	if limit > 500 {
		limit = 500
	}
	rows, err := s.pool.Query(ctx, listInvocationsSQL, limit)
	if err != nil {
		return nil, fmt.Errorf("query invocations: %w", err)
	}
	defer rows.Close()

	var invocations []Invocation
	for rows.Next() {
		var invocation Invocation
		if err := rows.Scan(
			&invocation.InvocationID, &invocation.StartedAt, &invocation.CompletedAt,
			&invocation.RequestID, &invocation.TraceID, &invocation.Caller,
			&invocation.Callee, &invocation.Capability, &invocation.Method,
			&invocation.Status, &invocation.LatencyMs, &invocation.PayloadBytes,
		); err != nil {
			return nil, fmt.Errorf("scan invocation: %w", err)
		}
		invocations = append(invocations, invocation)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("read invocations: %w", err)
	}
	return invocations, nil
}

func (s *PostgresStore) Close() {
	s.pool.Close()
}

const listRecentSQL = `
SELECT id, type, occurred_at, coalesce(invocation_id, ''), coalesce(request_id, ''), coalesce(trace_id, ''),
       coalesce(source, ''), coalesce(destination, ''), coalesce(agent_id, ''),
       coalesce(capability, ''), coalesce(method, ''), coalesce(state, ''),
       coalesce(status, ''), latency_ms, payload_bytes, data
FROM mesh_events
ORDER BY occurred_at DESC, id DESC
LIMIT $1`

const listRecentByTypeSQL = `
SELECT id, type, occurred_at, coalesce(invocation_id, ''), coalesce(request_id, ''), coalesce(trace_id, ''),
       coalesce(source, ''), coalesce(destination, ''), coalesce(agent_id, ''),
       coalesce(capability, ''), coalesce(method, ''), coalesce(state, ''),
       coalesce(status, ''), latency_ms, payload_bytes, data
FROM mesh_events
WHERE type = $1
ORDER BY occurred_at DESC, id DESC
LIMIT $2`

const listInvocationsSQL = `
SELECT invocation_id, started_at, completed_at, coalesce(request_id, ''),
       coalesce(trace_id, ''), caller, callee, capability, coalesce(method, ''),
       status, latency_ms, payload_bytes
FROM mesh_invocations
ORDER BY started_at DESC
LIMIT $1`

type pgxRows interface {
	Close()
	Err() error
	Next() bool
	Scan(dest ...any) error
}

func scanEvent(rows pgxRows) (Event, error) {
	var (
		event Event
		data  []byte
	)
	if err := rows.Scan(
		&event.ID,
		&event.Type,
		&event.OccurredAt,
		&event.InvocationID,
		&event.RequestID,
		&event.TraceID,
		&event.Source,
		&event.Destination,
		&event.AgentID,
		&event.Capability,
		&event.Method,
		&event.State,
		&event.Status,
		&event.LatencyMs,
		&event.PayloadBytes,
		&data,
	); err != nil {
		return Event{}, fmt.Errorf("scan event: %w", err)
	}
	if err := json.Unmarshal(data, &event.Data); err != nil {
		return Event{}, fmt.Errorf("unmarshal event data: %w", err)
	}
	return event, nil
}
